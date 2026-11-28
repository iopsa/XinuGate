package management

import (
	"errors"
	"fmt"
	"github.com/MoeForge/moego/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
	"xinugate/internal/config/appenv"
	"xinugate/internal/logging"
)

const consolePingInterval = 25 * time.Second

// GetConsoleLogs returns console log entries.
//
// Two sources, one shape:
//   - File history (console.jsonl, durable across restarts) when logging to
//     file is enabled and a history file exists. Query params: level (all /
//     debug / info / warn / error threshold), range (1h / 24h / 7d / all),
//     component (substring), limit (default 500, clamped to 2000), cursor
//     (opaque page cursor). The response carries nextCursor + truncated in
//     the body and in X-Console-Next-Cursor / X-Console-Truncated headers.
//     Invalid queries are 400; a cursor whose history rotated away or was
//     truncated is 410.
//   - The in-memory ring buffer otherwise, with the same filters applied.
//
// The server log level (PUT /console-logs/level) is deliberately separate
// from the display threshold here: changing what the server records is a
// server-side decision, while level/range/component only filter what this
// call returns.
func (h *Handler) GetConsoleLogs(c *gin.Context) {
	level := strings.ToLower(strings.TrimSpace(c.Query("level")))
	if level == "" {
		level = "all"
	}
	switch level {
	case "all", "debug", "info", "warn", "error":
	default:
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid level: want all, debug, info, warn or error"})
		return
	}

	rng := strings.ToLower(strings.TrimSpace(c.Query("range")))
	if rng == "" {
		rng = "24h"
	}
	var since time.Time
	switch rng {
	case "all":
	case "1h":
		since = time.Now().Add(-time.Hour)
	case "24h":
		since = time.Now().Add(-24 * time.Hour)
	case "7d":
		since = time.Now().Add(-7 * 24 * time.Hour)
	default:
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid range: want 1h, 24h, 7d or all"})
		return
	}

	limit := 500
	if raw := strings.TrimSpace(c.Query("limit")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid limit: want a non-negative integer"})
			return
		}
		if parsed > 0 {
			limit = parsed
		}
	}
	if limit > 2000 {
		limit = 2000
	}

	cursor := strings.TrimSpace(c.Query("cursor"))
	component := strings.TrimSpace(c.Query("component"))

	if h != nil && h.cfg != nil && h.cfg.LoggingToFile {
		page, err := h.consoleLogsFromFile(level, since, component, limit, cursor)
		if err == nil {
			c.Header("X-Console-Next-Cursor", page.NextCursor)
			c.Header("X-Console-Truncated", strconv.FormatBool(page.Truncated))
			dropped, writeErrors, _ := logging.ConsoleJSONLStats()
			c.JSON(http.StatusOK, gin.H{
				"success":       true,
				"logs":          page.Entries,
				"nextCursor":    page.NextCursor,
				"truncated":     page.Truncated,
				"dropped_lines": dropped,
				"write_errors":  writeErrors,
			})
			return
		}
		if errors.Is(err, logging.ErrConsoleHistoryEmpty) {
			// No history file yet: fall through to the live buffer below.
		} else if errors.Is(err, logging.ErrConsoleHistoryStale) {
			c.JSON(http.StatusGone, gin.H{"error": "console history changed since cursor was issued; reload from the latest page"})
			return
		} else if errors.Is(err, logging.ErrConsoleHistoryCursor) {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		} else {
			c.JSON(http.StatusInternalServerError, gin.H{"error": fmt.Sprintf("failed to read console history: %v", err)})
			return
		}
	}

	entries := logging.GetConsoleBuffer()
	entries = filterConsoleBuffer(entries, level, since, component)
	if len(entries) > limit {
		entries = entries[len(entries)-limit:]
	}
	c.Header("X-Console-Next-Cursor", "")
	c.Header("X-Console-Truncated", "false")
	dropped, writeErrors, _ := logging.ConsoleJSONLStats()
	c.JSON(http.StatusOK, gin.H{
		"success":       true,
		"logs":          entries,
		"nextCursor":    "",
		"truncated":     false,
		"dropped_lines": dropped,
		"write_errors":  writeErrors,
	})
}

// consoleLogsFromFile reads one history page from console.jsonl and maps it
// onto the console buffer entry shape the UI already renders.
func (h *Handler) consoleLogsFromFile(level string, since time.Time, component string, limit int, cursor string) (consoleFilePage, error) {
	logDir := h.logDirectory()
	if strings.TrimSpace(logDir) == "" {
		return consoleFilePage{}, logging.ErrConsoleHistoryEmpty
	}
	page, err := logging.ReadConsoleHistory(logDir, logging.ConsoleHistoryQuery{
		LevelThreshold: level,
		Since:          since,
		Component:      component,
		Limit:          limit,
		Cursor:         cursor,
	})
	if err != nil {
		return consoleFilePage{}, err
	}
	entries := make([]logging.ConsoleEntry, 0, len(page.Entries))
	for _, item := range page.Entries {
		entries = append(entries, logging.ConsoleEntry{
			Time:      logging.ConsoleEntryTime(item),
			Level:     item.Level,
			Line:      item.Message,
			RequestID: item.CorrelationID,
			Caller:    item.Caller,
			Message:   item.Message,
			Component: item.Component,
		})
	}
	return consoleFilePage{Entries: entries, NextCursor: page.NextCursor, Truncated: page.Truncated}, nil
}

type consoleFilePage struct {
	Entries    []logging.ConsoleEntry
	NextCursor string
	Truncated  bool
}

// filterConsoleBuffer applies the same level/range/component filters to
// in-memory entries.
func filterConsoleBuffer(entries []logging.ConsoleEntry, level string, since time.Time, component string) []logging.ConsoleEntry {
	out := make([]logging.ConsoleEntry, 0, len(entries))
	for _, entry := range entries {
		if !consoleBufferLevelPass(entry.Level, level) {
			continue
		}
		if !since.IsZero() && entry.Time.Before(since) {
			continue
		}
		if component != "" {
			componentName := entry.Component
			if componentName == "" {
				componentName = logging.ComponentFromCaller(entry.Caller)
			}
			if !strings.Contains(strings.ToLower(componentName), strings.ToLower(component)) {
				continue
			}
		}
		out = append(out, entry)
	}
	return out
}

func consoleBufferLevelPass(level, threshold string) bool {
	if threshold == "" || threshold == "all" {
		return true
	}
	rank := map[string]int{"debug": 0, "info": 1, "warn": 2, "error": 3}
	entryRank, ok := rank[strings.ToLower(strings.TrimSpace(level))]
	if !ok {
		return true
	}
	thresholdRank, ok := rank[threshold]
	if !ok {
		return true
	}
	return entryRank >= thresholdRank
}

// DeleteConsoleLogs clears all buffered console logs and notifies subscribers.
// It also truncates the JSONL history file and removes its rotated siblings;
// main.log is untouched (DELETE /logs owns that).
func (h *Handler) DeleteConsoleLogs(c *gin.Context) {
	logging.ClearConsoleBuffer()
	if h != nil {
		logging.ClearConsoleJSONL(h.logDirectory())
	}
	c.JSON(http.StatusOK, gin.H{"success": true})
}

// GetConsoleLogLevel returns the current runtime server log level.
func (h *Handler) GetConsoleLogLevel(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"level":   logging.GetRuntimeLogLevel(),
	})
}

// PutConsoleLogLevel updates the server log level at runtime without restarting.
// Body: {"level": "debug"|"info"|"warn"|"error"}
func (h *Handler) PutConsoleLogLevel(c *gin.Context) {
	var req struct {
		Level string `json:"level"`
	}

	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Level) == "" {
		// Fallback to query param or form value if JSON body is missing
		req.Level = c.Query("level")
	}

	if strings.TrimSpace(req.Level) == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "missing log level parameter"})
		return
	}

	newLevel, err := logging.SetRuntimeLogLevel(req.Level)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	// Persist the choice in settings so it survives restarts (P0-9).
	// Best-effort: the runtime change above already succeeded, so a store
	// failure must not fail the request. A missing store (file-backed
	// deployments without SQLite) simply means runtime-only.
	if store := appenv.Default(); store != nil {
		if err := store.SetSetting(c.Request.Context(), "log_level", newLevel); err != nil {
			log.WithError(err).Warn("management: failed to persist console log level")
		}
	}
	// Keep the in-memory snapshot in sync, so a reload cloned from h.cfg
	// cannot re-apply the previous persisted level before the watcher
	// reloads from the store. LogLevel never enters the config document
	// (yaml:"-"), so this cannot disturb the secret-restore contract.
	if h.cfg != nil {
		h.mu.Lock()
		h.cfg.LogLevel = newLevel
		h.mu.Unlock()
	}

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"level":   newLevel,
	})
}

// StreamConsoleLogs streams real-time console log entries via Server-Sent Events (SSE).
func (h *Handler) StreamConsoleLogs(c *gin.Context) {
	logging.SkipGinRequestLogging(c)

	c.Writer.Header().Set("Content-Type", "text/event-stream")
	c.Writer.Header().Set("Cache-Control", "no-cache, no-transform")
	c.Writer.Header().Set("Connection", "keep-alive")
	c.Writer.Header().Set("X-Accel-Buffering", "no")
	c.Writer.Flush()

	send := func(ev logging.ConsoleEvent) bool {
		data, err := json.Marshal(ev)
		if err != nil {
			return false
		}
		if _, err := fmt.Fprintf(c.Writer, "data: %s\n\n", data); err != nil {
			return false
		}
		c.Writer.Flush()
		return true
	}

	// 1. Send initial buffered entries
	buffered := logging.GetConsoleBuffer()
	if !send(logging.ConsoleEvent{Type: "init", Entries: buffered}) {
		return
	}

	// 2. Subscribe to live stream
	ch, cancel := logging.SubscribeConsoleLogs()
	defer cancel()

	ping := time.NewTicker(consolePingInterval)
	defer ping.Stop()

	ctx := c.Request.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case ev, ok := <-ch:
			if !ok {
				return
			}
			if !send(ev) {
				return
			}
		case <-ping.C:
			if _, err := io.WriteString(c.Writer, ": ping\n\n"); err != nil {
				return
			}
			c.Writer.Flush()
		}
	}
}
