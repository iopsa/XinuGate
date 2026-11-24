package usagehistory

import (
	"fmt"
	"strings"
	"time"
)

const (
	// requestDetailRingCap is the number of recent completions kept in memory.
	requestDetailRingCap = 50
	// requestDetailStoreLimit bounds the persisted table (disk hygiene).
	requestDetailStoreLimit = 200
	// requestDetailRetention bounds how long detail rows are kept.
	requestDetailRetention = 24 * time.Hour
	// activeWindow is how long a completion keeps its provider "active" on the
	// topology map. It stands in for the in-flight set XRoute receives live.
	activeWindow = 15 * time.Second
)

// RequestDetail is one completed request as consumed by the dashboard's
// Recent Requests table. Field names match the XRoute dashboard payload.
type RequestDetail struct {
	Timestamp        string `json:"timestamp"`
	Model            string `json:"model"`
	Provider         string `json:"provider"`
	PromptTokens     int64  `json:"promptTokens"`
	CompletionTokens int64  `json:"completionTokens"`
	CachedTokens     int64  `json:"cachedTokens"`
	Status           string `json:"status"`
}

// ActiveRequest is a provider with completions inside the active window.
type ActiveRequest struct {
	Provider string `json:"provider"`
	Count    int    `json:"count"`
}

func (s *Store) initRequestDetailSchema() error {
	if s.sqliteDB == nil {
		return nil
	}
	schema := `
	CREATE TABLE IF NOT EXISTS usage_request_details (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		timestamp INTEGER NOT NULL,
		provider TEXT NOT NULL,
		model TEXT NOT NULL,
		prompt_tokens INTEGER NOT NULL DEFAULT 0,
		completion_tokens INTEGER NOT NULL DEFAULT 0,
		cached_tokens INTEGER NOT NULL DEFAULT 0,
		status TEXT NOT NULL
	);
	CREATE INDEX IF NOT EXISTS idx_usage_request_details_ts ON usage_request_details(timestamp);
	`
	_, err := s.sqliteDB.Exec(schema)
	return err
}

// loadRecentDetails restores the in-memory ring from SQLite on startup.
func (s *Store) loadRecentDetails() {
	if s.sqliteDB == nil {
		return
	}
	rows, err := s.sqliteDB.Query(`SELECT timestamp, provider, model, prompt_tokens, completion_tokens, cached_tokens, status
		FROM usage_request_details ORDER BY id DESC LIMIT ?`, requestDetailRingCap)
	if err != nil {
		return
	}
	defer rows.Close()

	loaded := make([]RequestDetail, 0, requestDetailRingCap)
	for rows.Next() {
		var (
			detail       RequestDetail
			ts           int64
			status       string
			promptTokens int64
			completion   int64
			cachedTokens int64
		)
		if errScan := rows.Scan(&ts, &detail.Provider, &detail.Model, &promptTokens, &completion, &cachedTokens, &status); errScan != nil {
			continue
		}
		detail.Timestamp = time.UnixMilli(ts).UTC().Format(time.RFC3339)
		detail.PromptTokens = promptTokens
		detail.CompletionTokens = completion
		detail.CachedTokens = cachedTokens
		detail.Status = status
		loaded = append(loaded, detail)
	}
	if len(loaded) == 0 {
		return
	}
	// Rows are newest-first; the ring is oldest-first.
	for left, right := 0, len(loaded)-1; left < right; left, right = left+1, right-1 {
		loaded[left], loaded[right] = loaded[right], loaded[left]
	}
	s.detailsMu.Lock()
	s.recentDetails = loaded
	s.detailsMu.Unlock()
}

// AddDetail records a completed request. It is safe for concurrent use and
// keeps both an in-memory ring and a bounded SQLite table.
func (s *Store) AddDetail(detail RequestDetail) {
	if s == nil {
		return
	}
	detail.Provider = strings.TrimSpace(detail.Provider)
	detail.Model = strings.TrimSpace(detail.Model)
	if detail.Provider == "" {
		detail.Provider = "unknown"
	}
	if detail.Model == "" {
		detail.Model = "unknown"
	}
	if detail.Status == "" {
		detail.Status = "success"
	}
	if detail.Timestamp == "" {
		detail.Timestamp = s.now().UTC().Format(time.RFC3339)
	}
	if detail.PromptTokens < 0 {
		detail.PromptTokens = 0
	}
	if detail.CompletionTokens < 0 {
		detail.CompletionTokens = 0
	}
	if detail.CachedTokens < 0 {
		detail.CachedTokens = 0
	}

	s.detailsMu.Lock()
	s.recentDetails = append(s.recentDetails, detail)
	if len(s.recentDetails) > requestDetailRingCap {
		s.recentDetails = append([]RequestDetail(nil), s.recentDetails[len(s.recentDetails)-requestDetailRingCap:]...)
	}
	s.detailsMu.Unlock()

	if s.sqliteDB == nil {
		return
	}
	parsed, err := time.Parse(time.RFC3339, detail.Timestamp)
	if err != nil {
		parsed = s.now()
	}
	if errInsert := s.insertRequestDetail(parsed.UnixMilli(), detail); errInsert != nil {
		// Details are best effort; never break request accounting for them.
		return
	}
	s.pruneRequestDetails()
}

func (s *Store) insertRequestDetail(ts int64, detail RequestDetail) error {
	_, err := s.sqliteDB.Exec(`INSERT INTO usage_request_details
		(timestamp, provider, model, prompt_tokens, completion_tokens, cached_tokens, status)
		VALUES (?, ?, ?, ?, ?, ?, ?)`,
		ts, detail.Provider, detail.Model, detail.PromptTokens,
		detail.CompletionTokens, detail.CachedTokens, detail.Status)
	if err != nil {
		return fmt.Errorf("insert request detail: %w", err)
	}
	return nil
}

func (s *Store) pruneRequestDetails() {
	cutoff := s.now().UTC().Add(-requestDetailRetention).UnixMilli()
	_, _ = s.sqliteDB.Exec(`DELETE FROM usage_request_details WHERE timestamp < ?`, cutoff)
	_, _ = s.sqliteDB.Exec(`DELETE FROM usage_request_details WHERE id NOT IN
		(SELECT id FROM usage_request_details ORDER BY id DESC LIMIT ?)`, requestDetailStoreLimit)
}

// RecentDetails returns the newest completed requests, oldest first.
func (s *Store) RecentDetails(limit int) []RequestDetail {
	if s == nil {
		return nil
	}
	if limit <= 0 {
		limit = requestDetailRingCap
	}
	s.detailsMu.Lock()
	defer s.detailsMu.Unlock()
	if len(s.recentDetails) == 0 {
		return []RequestDetail{}
	}
	start := len(s.recentDetails) - limit
	if start < 0 {
		start = 0
	}
	out := make([]RequestDetail, len(s.recentDetails)-start)
	copy(out, s.recentDetails[start:])
	// Newest first, matching XRoute's recentRequests payload.
	for left, right := 0, len(out)-1; left < right; left, right = left+1, right-1 {
		out[left], out[right] = out[right], out[left]
	}
	return out
}

// ActiveRequests returns providers with completions inside the active window.
func (s *Store) ActiveRequests(now time.Time) []ActiveRequest {
	if s == nil {
		return nil
	}
	counts := make(map[string]int)
	s.detailsMu.Lock()
	cutoffMs := now.UTC().Add(-activeWindow).UnixMilli()
	for _, detail := range s.recentDetails {
		parsed, err := time.Parse(time.RFC3339, detail.Timestamp)
		if err != nil || parsed.UnixMilli() < cutoffMs {
			continue
		}
		counts[strings.ToLower(strings.TrimSpace(detail.Provider))]++
	}
	s.detailsMu.Unlock()

	out := make([]ActiveRequest, 0, len(counts))
	for provider, count := range counts {
		if provider == "" {
			continue
		}
		out = append(out, ActiveRequest{Provider: provider, Count: count})
	}
	return out
}

func (s *Store) clearRequestDetails() {
	s.detailsMu.Lock()
	s.recentDetails = nil
	s.detailsMu.Unlock()
	if s.sqliteDB != nil {
		_, _ = s.sqliteDB.Exec("DELETE FROM usage_request_details")
	}
}
