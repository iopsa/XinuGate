package management

import (
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/MoeForge/moego/json"
	"github.com/gin-gonic/gin"
	"xinugate/internal/usagehistory"
)

// Request-log management endpoints (v8 observability).
//
// The list endpoint returns attempt GROUPS, not flat rows: one group per
// inbound request (correlationId = TraceID), with the latest attempt first
// and older attempts (retries) after it. Pagination still counts attempts
// (PAGE_SIZE 50 rows per page), so a group can span pages; the UI merges
// groups by correlationId across pages. groupStatus is healed when the
// latest attempt succeeded after earlier failures, failed when the latest
// attempt failed, running while the latest attempt is still pending, and
// success otherwise.
//
// Account names are resolved at read time: the stored account column holds
// the AuthID, and the handler replaces it with the auth label, OAuth email,
// or masked API key when the auth is known.

const requestLogsDefaultPageSize = 50
const requestLogsMaxPageSize = 500
const requestLogsExportDefaultLimit = 10000
const requestLogsExportMaxLimit = 50000

type requestLogStatsResponse struct {
	Total   int64 `json:"total"`
	Running int64 `json:"running"`
	Success int64 `json:"success"`
	Error   int64 `json:"error"`
	Keys    int64 `json:"keys"`
}

type requestLogGroup struct {
	CorrelationID string                     `json:"correlationId"`
	Latest        *usagehistory.RequestLog   `json:"latest"`
	Attempts      []*usagehistory.RequestLog `json:"attempts"`
	AttemptCount  int                        `json:"attemptCount"`
	GroupStatus   string                     `json:"groupStatus"`
}

type requestLogListResponse struct {
	Success    bool                    `json:"success"`
	Logs       []requestLogGroup       `json:"logs"`
	NextCursor string                  `json:"nextCursor"`
	Total      int64                   `json:"total"`
	Stats      requestLogStatsResponse `json:"stats"`
}

type requestLogAccountFilter struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type requestLogFiltersResponse struct {
	Success   bool                                  `json:"success"`
	Providers []string                              `json:"providers"`
	Models    []string                              `json:"models"`
	Accounts  []requestLogAccountFilter             `json:"accounts"`
	APIKeys   []usagehistory.RequestLogAPIKeyFilter `json:"apiKeys"`
}

type requestLogDetailResponse struct {
	Success     bool                       `json:"success"`
	Log         *usagehistory.RequestLog   `json:"log"`
	Attempts    []*usagehistory.RequestLog `json:"attempts"`
	Artifact    any                        `json:"artifact"`
	DetailState string                     `json:"detailState"`
	GroupStatus string                     `json:"groupStatus"`
}

type requestLogExportResponse struct {
	Success   bool                       `json:"success"`
	Range     string                     `json:"range"`
	Count     int                        `json:"count"`
	Truncated bool                       `json:"truncated"`
	Logs      []*usagehistory.RequestLog `json:"logs"`
}

type requestLogDeleteResponse struct {
	Success bool  `json:"success"`
	Deleted int64 `json:"deleted"`
}

// ListRequestLogs returns one page of request-log groups with the header
// badge stats. Query params: q (14-field text search), status
// (all/success/error/pending), correlationId, provider, model, account
// (AuthID or display name), apiKey (id or masked name), limit (default 50,
// clamp 500), cursor (opaque page cursor).
func (h *Handler) ListRequestLogs(c *gin.Context) {
	status := strings.ToLower(strings.TrimSpace(c.Query("status")))
	if status == "" {
		status = "all"
	}
	switch status {
	case "all", "success", "error", "pending":
	default:
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid status: want all, success, error or pending"})
		return
	}
	limit := requestLogsDefaultPageSize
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
	if limit > requestLogsMaxPageSize {
		limit = requestLogsMaxPageSize
	}
	filter := usagehistory.RequestLogFilter{
		Text:          strings.TrimSpace(c.Query("q")),
		Status:        status,
		CorrelationID: strings.TrimSpace(c.Query("correlationId")),
		Provider:      strings.TrimSpace(c.Query("provider")),
		Model:         strings.TrimSpace(c.Query("model")),
		Account:       strings.TrimSpace(c.Query("account")),
		APIKey:        strings.TrimSpace(c.Query("apiKey")),
		Cursor:        strings.TrimSpace(c.Query("cursor")),
		Limit:         limit,
	}
	if status == "all" {
		filter.Status = ""
	}

	store := usagehistory.Global()
	if store == nil {
		c.JSON(http.StatusOK, requestLogListResponse{
			Success: true,
			Logs:    []requestLogGroup{},
		})
		return
	}
	rows, nextCursor, total, err := store.ListRequestLogs(filter)
	if err != nil {
		if errors.Is(err, usagehistory.ErrRequestLogCursor) {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": fmt.Sprintf("failed to list request logs: %v", err)})
		return
	}
	names := h.requestLogAccountNames()
	for _, row := range rows {
		h.resolveRequestLogAccount(row, names)
	}
	totalRows, running, success, failed, keys, err := store.RequestLogStats()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": fmt.Sprintf("failed to read request-log stats: %v", err)})
		return
	}
	c.JSON(http.StatusOK, requestLogListResponse{
		Success:    true,
		Logs:       groupRequestLogs(rows),
		NextCursor: nextCursor,
		Total:      total,
		Stats: requestLogStatsResponse{
			Total:   totalRows,
			Running: running,
			Success: success,
			Error:   failed,
			Keys:    keys,
		},
	})
}

// groupRequestLogs folds newest-first attempt rows into correlation groups.
// Rows of one trace are adjacent in practice (retries land within
// milliseconds), but grouping uses a map so interleaved rows still merge.
func groupRequestLogs(rows []*usagehistory.RequestLog) []requestLogGroup {
	groups := []requestLogGroup{}
	byCorrelation := make(map[string]int, len(rows))
	for _, row := range rows {
		if row == nil {
			continue
		}
		index, ok := byCorrelation[row.CorrelationID]
		if !ok {
			index = len(groups)
			byCorrelation[row.CorrelationID] = index
			groups = append(groups, requestLogGroup{
				CorrelationID: row.CorrelationID,
				Attempts:      []*usagehistory.RequestLog{},
			})
		}
		groups[index].Attempts = append(groups[index].Attempts, row)
	}
	for i := range groups {
		groups[i].Latest = groups[i].Attempts[0]
		groups[i].AttemptCount = len(groups[i].Attempts)
		groups[i].GroupStatus = requestLogGroupStatus(groups[i].Attempts)
	}
	return groups
}

// requestLogGroupStatus derives the group state from the newest-first
// attempts: running while the latest is pending, failed when the latest
// failed, healed when the latest succeeded after earlier failures.
func requestLogGroupStatus(attempts []*usagehistory.RequestLog) string {
	if len(attempts) == 0 {
		return "success"
	}
	latest := attempts[0]
	if latest.DetailState == "pending" {
		return "running"
	}
	if latest.Status >= 400 || latest.Status == 0 {
		return "failed"
	}
	for _, attempt := range attempts[1:] {
		if attempt.Status >= 400 || attempt.Status == 0 {
			return "healed"
		}
	}
	return "success"
}

// GetRequestLogFilters returns the DISTINCT filter values for the Logs page
// dropdowns. Accounts resolve AuthIDs to display names.
func (h *Handler) GetRequestLogFilters(c *gin.Context) {
	store := usagehistory.Global()
	if store == nil {
		c.JSON(http.StatusOK, requestLogFiltersResponse{
			Success:   true,
			Providers: []string{},
			Models:    []string{},
			Accounts:  []requestLogAccountFilter{},
			APIKeys:   []usagehistory.RequestLogAPIKeyFilter{},
		})
		return
	}
	providers, models, accounts, _, err := store.RequestLogFilters()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": fmt.Sprintf("failed to read request-log filters: %v", err)})
		return
	}
	apiKeys, err := store.RequestLogAPIKeyFilters()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": fmt.Sprintf("failed to read request-log key filters: %v", err)})
		return
	}
	names := h.requestLogAccountNames()
	resolved := make([]requestLogAccountFilter, 0, len(accounts))
	for _, id := range accounts {
		name := names[id]
		if name == "" {
			name = id
		}
		resolved = append(resolved, requestLogAccountFilter{ID: id, Name: name})
	}
	if providers == nil {
		providers = []string{}
	}
	if models == nil {
		models = []string{}
	}
	if apiKeys == nil {
		apiKeys = []usagehistory.RequestLogAPIKeyFilter{}
	}
	c.JSON(http.StatusOK, requestLogFiltersResponse{
		Success:   true,
		Providers: providers,
		Models:    models,
		Accounts:  resolved,
		APIKeys:   apiKeys,
	})
}

// GetRequestLogDetail returns one attempt, all attempts of its correlation
// group, and its parsed artifact (null when detail_state is missing or
// corrupt). The id comes from the path or the ?id= query (deep link).
func (h *Handler) GetRequestLogDetail(c *gin.Context) {
	id := strings.TrimSpace(c.Param("id"))
	if id == "" {
		id = strings.TrimSpace(c.Query("id"))
	}
	if id == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "missing request log id"})
		return
	}
	store := usagehistory.Global()
	if store == nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "request log not found"})
		return
	}
	row, err := store.GetRequestLog(id)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			c.JSON(http.StatusNotFound, gin.H{"error": "request log not found"})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": fmt.Sprintf("failed to read request log: %v", err)})
		return
	}
	attempts, _, _, err := store.ListRequestLogs(usagehistory.RequestLogFilter{
		CorrelationID: row.CorrelationID,
		Limit:         requestLogsMaxPageSize,
	})
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": fmt.Sprintf("failed to list related requests: %v", err)})
		return
	}
	names := h.requestLogAccountNames()
	h.resolveRequestLogAccount(row, names)
	for _, attempt := range attempts {
		h.resolveRequestLogAccount(attempt, names)
	}
	var artifact any
	if data, state := store.ReadRequestLogArtifact(row); state == "ready" {
		var parsed any
		if err := json.Unmarshal(data, &parsed); err == nil {
			artifact = parsed
		}
	}
	c.JSON(http.StatusOK, requestLogDetailResponse{
		Success:     true,
		Log:         row,
		Attempts:    attempts,
		Artifact:    artifact,
		DetailState: row.DetailState,
		GroupStatus: requestLogGroupStatus(attempts),
	})
}

// ExportRequestLogs returns flat attempt rows in the requested range as
// JSON. Query params: range (1h/6h/12h/24h, default 24h), limit (default
// 10000, clamp 50000). The frontend triggers a file download from this
// payload.
func (h *Handler) ExportRequestLogs(c *gin.Context) {
	rng := strings.ToLower(strings.TrimSpace(c.Query("range")))
	if rng == "" {
		rng = "24h"
	}
	var window time.Duration
	switch rng {
	case "1h":
		window = time.Hour
	case "6h":
		window = 6 * time.Hour
	case "12h":
		window = 12 * time.Hour
	case "24h":
		window = 24 * time.Hour
	default:
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid range: want 1h, 6h, 12h or 24h"})
		return
	}
	limit := requestLogsExportDefaultLimit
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
	if limit > requestLogsExportMaxLimit {
		limit = requestLogsExportMaxLimit
	}
	store := usagehistory.Global()
	if store == nil {
		c.JSON(http.StatusOK, requestLogExportResponse{
			Success: true,
			Range:   rng,
			Logs:    []*usagehistory.RequestLog{},
		})
		return
	}
	since := time.Now().Add(-window).UnixMilli()
	rows, err := store.ExportRequestLogs(since, limit+1)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": fmt.Sprintf("failed to export request logs: %v", err)})
		return
	}
	truncated := false
	if len(rows) > limit {
		truncated = true
		rows = rows[:limit]
	}
	if rows == nil {
		rows = []*usagehistory.RequestLog{}
	}
	names := h.requestLogAccountNames()
	for _, row := range rows {
		h.resolveRequestLogAccount(row, names)
	}
	c.JSON(http.StatusOK, requestLogExportResponse{
		Success:   true,
		Range:     rng,
		Count:     len(rows),
		Truncated: truncated,
		Logs:      rows,
	})
}

// DeleteRequestLogs purges rows older than olderThanHours (default 168 =
// 7 days, the retention window) with their artifact files. all=true
// deletes every row.
func (h *Handler) DeleteRequestLogs(c *gin.Context) {
	hours := 168
	if raw := strings.TrimSpace(c.Query("olderThanHours")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid olderThanHours: want a non-negative integer"})
			return
		}
		hours = parsed
	}
	before := time.Now().Add(-time.Duration(hours) * time.Hour)
	if strings.EqualFold(strings.TrimSpace(c.Query("all")), "true") {
		before = time.Now()
	}
	store := usagehistory.Global()
	if store == nil {
		c.JSON(http.StatusOK, requestLogDeleteResponse{Success: true})
		return
	}
	deleted, err := store.DeleteRequestLogsOlderThan(before)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": fmt.Sprintf("failed to delete request logs: %v", err)})
		return
	}
	c.JSON(http.StatusOK, requestLogDeleteResponse{Success: true, Deleted: deleted})
}

// requestLogAccountNames builds one AuthID -> display name map per request
// from the auth manager: label first, then OAuth email, then the masked
// API key. Unknown AuthIDs keep their raw id.
func (h *Handler) requestLogAccountNames() map[string]string {
	names := make(map[string]string)
	if h == nil || h.authManager == nil {
		return names
	}
	for _, auth := range h.authManager.List() {
		if auth == nil || strings.TrimSpace(auth.ID) == "" {
			continue
		}
		name := strings.TrimSpace(auth.Label)
		if name == "" {
			kind, info := auth.AccountInfo()
			info = strings.TrimSpace(info)
			if kind == "api_key" {
				info = usagehistory.MaskAPIKey(info)
			}
			name = info
		}
		if name != "" {
			names[auth.ID] = name
		}
	}
	return names
}

// resolveRequestLogAccount replaces a row's stored AuthID account with its
// display name when known.
func (h *Handler) resolveRequestLogAccount(row *usagehistory.RequestLog, names map[string]string) {
	if row == nil {
		return
	}
	if name, ok := names[row.AuthID]; ok && name != "" {
		row.Account = name
	}
}
