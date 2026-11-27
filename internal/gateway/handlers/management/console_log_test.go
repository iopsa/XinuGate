package management

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
	"xinugate/internal/config"
	"xinugate/internal/logging"
)

func init() {
	gin.SetMode(gin.TestMode)
}

func TestConsoleLogHandlers(t *testing.T) {
	logging.RegisterConsoleLogHook()
	logging.ClearConsoleBuffer()

	h := NewHandlerWithoutConfigFilePath(&config.Config{}, nil)

	// 1. Initially empty
	{
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Request = httptest.NewRequest(http.MethodGet, "/console-logs", nil)
		h.GetConsoleLogs(c)

		if rec.Code != http.StatusOK {
			t.Fatalf("GetConsoleLogs status = %d, want 200", rec.Code)
		}
		var resp struct {
			Success bool                   `json:"success"`
			Logs    []logging.ConsoleEntry `json:"logs"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("failed to decode response: %v", err)
		}
		if !resp.Success {
			t.Fatal("expected success true")
		}
		if len(resp.Logs) != 0 {
			t.Fatalf("expected 0 logs, got %d", len(resp.Logs))
		}
	}

	// 2. Emit a log and verify it is captured
	log.WithField("request_id", "test-req-1").Info("Hello from test console log")

	{
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Request = httptest.NewRequest(http.MethodGet, "/console-logs", nil)
		h.GetConsoleLogs(c)

		if rec.Code != http.StatusOK {
			t.Fatalf("GetConsoleLogs status = %d, want 200", rec.Code)
		}
		var resp struct {
			Success bool                   `json:"success"`
			Logs    []logging.ConsoleEntry `json:"logs"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("failed to decode response: %v", err)
		}
		if len(resp.Logs) == 0 {
			t.Fatal("expected at least 1 log entry")
		}
		latest := resp.Logs[len(resp.Logs)-1]
		if latest.RequestID != "test-req-1" {
			t.Fatalf("expected request_id test-req-1, got %q", latest.RequestID)
		}
	}

	// 3. Clear logs
	{
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Request = httptest.NewRequest(http.MethodDelete, "/console-logs", nil)
		h.DeleteConsoleLogs(c)

		if rec.Code != http.StatusOK {
			t.Fatalf("DeleteConsoleLogs status = %d, want 200", rec.Code)
		}
		if len(logging.GetConsoleBuffer()) != 0 {
			t.Fatal("expected buffer to be empty after delete")
		}
	}

	// 4. Test Log Level GET & PUT
	{
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Request = httptest.NewRequest(http.MethodGet, "/console-logs/level", nil)
		h.GetConsoleLogLevel(c)

		if rec.Code != http.StatusOK {
			t.Fatalf("GetConsoleLogLevel status = %d, want 200", rec.Code)
		}

		// Change level to debug
		putBody := bytes.NewBufferString(`{"level": "debug"}`)
		recPut := httptest.NewRecorder()
		cPut, _ := gin.CreateTestContext(recPut)
		cPut.Request = httptest.NewRequest(http.MethodPut, "/console-logs/level", putBody)
		cPut.Request.Header.Set("Content-Type", "application/json")
		h.PutConsoleLogLevel(cPut)

		if recPut.Code != http.StatusOK {
			t.Fatalf("PutConsoleLogLevel status = %d, want 200, body: %s", recPut.Code, recPut.Body.String())
		}
		var lvlResp struct {
			Success bool   `json:"success"`
			Level   string `json:"level"`
		}
		if err := json.Unmarshal(recPut.Body.Bytes(), &lvlResp); err != nil {
			t.Fatalf("failed to decode put level response: %v", err)
		}
		if lvlResp.Level != "debug" {
			t.Fatalf("expected level debug, got %s", lvlResp.Level)
		}

		// Invalid level should return 400
		badBody := bytes.NewBufferString(`{"level": "non_existent_level"}`)
		recBad := httptest.NewRecorder()
		cBad, _ := gin.CreateTestContext(recBad)
		cBad.Request = httptest.NewRequest(http.MethodPut, "/console-logs/level", badBody)
		cBad.Request.Header.Set("Content-Type", "application/json")
		h.PutConsoleLogLevel(cBad)

		if recBad.Code != http.StatusBadRequest {
			t.Fatalf("expected status 400 for bad log level, got %d", recBad.Code)
		}
	}
}

func TestStreamConsoleLogsInitialBuffer(t *testing.T) {
	logging.RegisterConsoleLogHook()
	logging.ClearConsoleBuffer()

	h := NewHandlerWithoutConfigFilePath(&config.Config{}, nil)

	log.WithField("request_id", "stream-test-1").Info("Line for streaming test")

	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)

	// Context with fast cancellation so stream exits cleanly
	req := httptest.NewRequest(http.MethodGet, "/console-logs/stream", nil)
	ctx, cancel := req.Context(), func() {}
	c.Request = req.WithContext(ctx)

	// Run stream in goroutine and abort request context after reading init event
	go func() {
		time.Sleep(50 * time.Millisecond)
		c.Request.Context().Done()
	}()

	done := make(chan struct{})
	go func() {
		h.StreamConsoleLogs(c)
		close(done)
	}()

	select {
	case <-done:
	case <-time.After(2 * time.Second):
		cancel()
	}

	body := rec.Body.String()
	if !bytes.Contains([]byte(body), []byte("stream-test-1")) {
		t.Fatalf("expected stream to contain initial buffer with stream-test-1, got body: %s", body)
	}
}

func TestGetConsoleLogsQueryParams(t *testing.T) {
	logging.RegisterConsoleLogHook()
	logging.ClearConsoleBuffer()

	dir := t.TempDir()
	cfg := &config.Config{}
	cfg.LoggingToFile = true
	h := NewHandlerWithoutConfigFilePath(cfg, nil)
	h.SetLogDirectory(dir)

	// Seed a JSONL history file: 6 info + 2 error rows, two components.
	now := time.Now()
	writeTestConsoleJSONL(t, dir, now)

	get := func(query string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Request = httptest.NewRequest(http.MethodGet, "/console-logs"+query, nil)
		h.GetConsoleLogs(c)
		return rec
	}

	decode := func(t *testing.T, rec *httptest.ResponseRecorder) consoleLogsTestResponse {
		t.Helper()
		var resp consoleLogsTestResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("decode: %v (body %s)", err, rec.Body.String())
		}
		return resp
	}

	// Default: range 24h, limit 500 -> all 8 rows, chronological.
	rec := get("")
	if rec.Code != http.StatusOK {
		t.Fatalf("default status = %d, body %s", rec.Code, rec.Body.String())
	}
	if resp := decode(t, rec); len(resp.Logs) != 8 {
		t.Fatalf("default rows = %d, want 8", len(resp.Logs))
	} else if resp.Logs[0].Level == "" {
		t.Fatal("expected level on rows")
	}

	// Level threshold error -> 2 rows.
	rec = get("?level=error")
	if resp := decode(t, rec); len(resp.Logs) != 2 {
		t.Fatalf("error rows = %d, want 2", len(resp.Logs))
	}

	// Component substring.
	rec = get("?component=server")
	if resp := decode(t, rec); len(resp.Logs) != 3 {
		t.Fatalf("server rows = %d, want 3", len(resp.Logs))
	}

	// Limit + cursor paging: 3 + 3 + 2, no duplicates.
	rec = get("?limit=3")
	resp := decode(t, rec)
	if len(resp.Logs) != 3 || !resp.Truncated || resp.NextCursor == "" {
		t.Fatalf("page1 = %+v", resp)
	}
	if rec.Header().Get("X-Console-Truncated") != "true" {
		t.Fatalf("missing X-Console-Truncated header: %q", rec.Header().Get("X-Console-Truncated"))
	}
	seen := map[string]bool{}
	for _, l := range resp.Logs {
		seen[l.Line] = true
	}
	for page := 2; page <= 3; page++ {
		rec = get("?limit=3&cursor=" + resp.NextCursor)
		if rec.Code != http.StatusOK {
			t.Fatalf("page %d status = %d", page, rec.Code)
		}
		resp = decode(t, rec)
		for _, l := range resp.Logs {
			if seen[l.Line] {
				t.Fatalf("duplicate line %q on page %d", l.Line, page)
			}
			seen[l.Line] = true
		}
	}
	if len(seen) != 8 {
		t.Fatalf("total unique rows = %d, want 8", len(seen))
	}

	// Invalid queries are 400.
	for _, q := range []string{"?level=verbose", "?range=30d", "?limit=abc", "?limit=-1", "?cursor=!!!not-base64!!!"} {
		if rec := get(q); rec.Code != http.StatusBadRequest {
			t.Fatalf("query %q status = %d, want 400 (body %s)", q, rec.Code, rec.Body.String())
		}
	}

	// Stale cursor after truncation is 410.
	rec = get("?limit=3")
	resp = decode(t, rec)
	if err := os.Truncate(filepath.Join(dir, "console.jsonl"), 0); err != nil {
		t.Fatalf("truncate: %v", err)
	}
	if rec := get("?limit=3&cursor=" + resp.NextCursor); rec.Code != http.StatusGone {
		t.Fatalf("stale cursor status = %d, want 410", rec.Code)
	}
}

type consoleLogsTestResponse struct {
	Success    bool                   `json:"success"`
	Logs       []logging.ConsoleEntry `json:"logs"`
	NextCursor string                 `json:"nextCursor"`
	Truncated  bool                   `json:"truncated"`
}

func writeTestConsoleJSONL(t *testing.T, dir string, now time.Time) {
	t.Helper()
	entries := []logging.ConsoleJSONLEntry{
		{Timestamp: now.Add(-50 * time.Minute).UTC().Format(time.RFC3339Nano), Level: "info", Component: "server", Message: "seed-0"},
		{Timestamp: now.Add(-40 * time.Minute).UTC().Format(time.RFC3339Nano), Level: "info", Component: "usage_helpers", Message: "seed-1"},
		{Timestamp: now.Add(-30 * time.Minute).UTC().Format(time.RFC3339Nano), Level: "error", Component: "server", Message: "seed-2"},
		{Timestamp: now.Add(-20 * time.Minute).UTC().Format(time.RFC3339Nano), Level: "info", Component: "usage_helpers", Message: "seed-3"},
		{Timestamp: now.Add(-10 * time.Minute).UTC().Format(time.RFC3339Nano), Level: "info", Component: "server", Message: "seed-4"},
		{Timestamp: now.Add(-9 * time.Minute).UTC().Format(time.RFC3339Nano), Level: "info", Component: "usage_helpers", Message: "seed-5"},
		{Timestamp: now.Add(-8 * time.Minute).UTC().Format(time.RFC3339Nano), Level: "error", Component: "usage_helpers", Message: "seed-6"},
		{Timestamp: now.Add(-7 * time.Minute).UTC().Format(time.RFC3339Nano), Level: "info", Component: "usage_helpers", Message: "seed-7"},
	}
	path := filepath.Join(dir, "console.jsonl")
	f, err := os.Create(path)
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	defer f.Close()
	for _, entry := range entries {
		data, err := json.Marshal(entry)
		if err != nil {
			t.Fatalf("marshal: %v", err)
		}
		if _, err := f.Write(append(data, '\n')); err != nil {
			t.Fatalf("write: %v", err)
		}
	}
}
