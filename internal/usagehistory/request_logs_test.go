package usagehistory

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"xinugate/internal/logging"
	coreusage "xinugate/sdk/xinugate/usage"
)

func newRequestLogTestStore(t *testing.T) (*Store, string) {
	t.Helper()
	dir := t.TempDir()
	store := NewStore(filepath.Join(dir, "usage-history.sqlite"), 7)
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Errorf("store close: %v", err)
		}
	})
	return store, dir
}

func testRequestLogRow(id, trace string, publishedAt time.Time) *RequestLog {
	handlerStart := publishedAt.Add(-1250 * time.Millisecond)
	requestedAt := publishedAt.Add(-1000 * time.Millisecond)
	return &RequestLog{
		ID:             id,
		Timestamp:      requestedAt.UnixMilli(),
		Method:         "POST",
		Path:           "/v1/chat/completions",
		Model:          "hy4-flash",
		RequestedModel: "hy4-flash",
		Provider:       "nous",
		AuthID:         "auth-1",
		DurationMS:     1200,
		TokensIn:       100,
		TokensOut:      50,
		CacheRead:      10,
		CacheCreation:  5,
		Reasoning:      0,
		TTFTMS:         300,
		APIKeyID:       "key_0123456789ab",
		APIKeyName:     "sk-t…7890",
		CorrelationID:  trace,
		DetailState:    "pending",
		publishedAt:    publishedAt,
		requestedAt:    requestedAt,
		handlerStart:   handlerStart,
		latencyMS:      1000,
	}
}

func finalizeTestRow(t *testing.T, store *Store, row *RequestLog, status int) {
	t.Helper()
	store.AddRequestLogPending(row)
	n := store.FinalizePendingRequestLogs(row.CorrelationID, RequestLogFinalize{
		Method: row.Method,
		Path:   row.Path,
		Status: status,
		ArtifactInput: &RequestLogArtifactInput{
			ClientRequestBody:  []byte(`{"model":"hy4-flash","messages":[{"role":"user","content":"hi"}]}`),
			ClientResponseBody: []byte(`{"id":"chatcmpl-1","choices":[{"message":{"role":"assistant","content":"hello"}}]}`),
		},
	})
	if n != 1 {
		t.Fatalf("expected 1 finalized row, got %d", n)
	}
	if err := store.Flush(); err != nil {
		t.Fatalf("flush: %v", err)
	}
}

func TestRequestLogsAddFinalizeFlushList(t *testing.T) {
	store, _ := newRequestLogTestStore(t)
	now := time.Now()
	finalizeTestRow(t, store, testRequestLogRow("req-1", "trace-1", now), 200)
	finalizeTestRow(t, store, testRequestLogRow("req-2", "trace-2", now.Add(time.Second)), 200)

	rows, next, total, err := store.ListRequestLogs(RequestLogFilter{Limit: 50})
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if next != "" {
		t.Errorf("expected no next cursor, got %q", next)
	}
	if total != 2 {
		t.Errorf("expected total 2, got %d", total)
	}
	if len(rows) != 2 {
		t.Fatalf("expected 2 rows, got %d", len(rows))
	}
	// Newest first.
	if rows[0].ID != "req-2" || rows[1].ID != "req-1" {
		t.Errorf("unexpected order: %s, %s", rows[0].ID, rows[1].ID)
	}
	row := rows[1]
	if row.Status != 200 || row.Provider != "nous" || row.Model != "hy4-flash" {
		t.Errorf("unexpected row fields: %+v", row)
	}
	if row.TokensIn != 100 || row.TokensOut != 50 || row.CacheRead != 10 || row.CacheCreation != 5 {
		t.Errorf("unexpected tokens: in=%d out=%d read=%d write=%d", row.TokensIn, row.TokensOut, row.CacheRead, row.CacheCreation)
	}
	if row.DetailState != "ready" {
		t.Errorf("expected detail_state ready, got %q", row.DetailState)
	}
	if row.ArtifactRelpath == "" || row.ArtifactChecksum == "" || row.ArtifactSize == 0 {
		t.Errorf("expected artifact fields, got relpath=%q checksum=%q size=%d", row.ArtifactRelpath, row.ArtifactChecksum, row.ArtifactSize)
	}
	if !row.HasRequestBody || !row.HasResponseBody {
		t.Errorf("expected body flags set")
	}
	// Single-attempt duration covers handler start to publish.
	if row.DurationMS < 1200 || row.DurationMS > 1300 {
		t.Errorf("unexpected duration_ms %d (want ~1250 handler-start duration)", row.DurationMS)
	}
	if row.QueueWaitMS < 240 || row.QueueWaitMS > 260 {
		t.Errorf("unexpected queue_wait_ms %d (want ~250)", row.QueueWaitMS)
	}
	// Artifact round-trips and verifies.
	data, state := store.ReadRequestLogArtifact(row)
	if state != "ready" {
		t.Errorf("expected artifact state ready, got %q", state)
	}
	if !strings.Contains(string(data), `"schemaVersion":5`) {
		t.Errorf("artifact missing schemaVersion 5: %.200s", string(data))
	}
	if !strings.Contains(string(data), `"content":"hi"`) {
		t.Errorf("artifact missing request body: %.300s", string(data))
	}

	total2, running, success, failed, keys, err := store.RequestLogStats()
	if err != nil {
		t.Fatalf("stats: %v", err)
	}
	if total2 != 2 || running != 0 || success != 2 || failed != 0 || keys != 1 {
		t.Errorf("unexpected stats: total=%d running=%d success=%d failed=%d keys=%d",
			total2, running, success, failed, keys)
	}
}

func TestRequestLogsFinalizeBeforeRowArrives(t *testing.T) {
	store, _ := newRequestLogTestStore(t)
	now := time.Now()
	// Middleware Finalize runs before the async usage dispatcher delivers
	// the record: the finalization must be retained, not dropped.
	n := store.FinalizePendingRequestLogs("trace-early", RequestLogFinalize{
		Method: "POST", Path: "/v1/chat/completions", Status: 200,
		TTFTClientMS: 42,
		ArtifactInput: &RequestLogArtifactInput{
			ClientRequestBody: []byte(`{"model":"hy4-flash"}`),
		},
	})
	if n != 0 {
		t.Fatalf("expected 0 finalized rows (none pending yet), got %d", n)
	}
	row := testRequestLogRow("req-early", "trace-early", now)
	store.AddRequestLogPending(row)
	if store.RequestLogPendingCount() != 0 {
		t.Errorf("expected row finalized immediately on add, still pending")
	}
	if err := store.Flush(); err != nil {
		t.Fatalf("flush: %v", err)
	}
	rows, _, total, err := store.ListRequestLogs(RequestLogFilter{Limit: 50})
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if total != 1 || len(rows) != 1 {
		t.Fatalf("expected 1 row, got total=%d len=%d", total, len(rows))
	}
	if rows[0].Status != 200 {
		t.Errorf("expected status 200, got %d", rows[0].Status)
	}
	if rows[0].TTFTMS != 42 || rows[0].TTFTProvenance != "client" {
		t.Errorf("expected client TTFT 42, got %d/%q", rows[0].TTFTMS, rows[0].TTFTProvenance)
	}
	if rows[0].DetailState != "ready" {
		t.Errorf("expected detail_state ready, got %q", rows[0].DetailState)
	}
}

func TestRequestLogsSweeperCompletesStaleRows(t *testing.T) {
	store, _ := newRequestLogTestStore(t)
	now := time.Now()
	row := testRequestLogRow("req-stale", "trace-stale", now.Add(-6*time.Minute))
	row.failStatus = 429
	row.failBody = "rate limit exceeded"
	row.failed = true
	store.AddRequestLogPending(row)
	if err := store.Flush(); err != nil {
		t.Fatalf("flush: %v", err)
	}
	rows, _, total, err := store.ListRequestLogs(RequestLogFilter{Limit: 50})
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if total != 1 || len(rows) != 1 {
		t.Fatalf("expected 1 swept row, got total=%d len=%d", total, len(rows))
	}
	if rows[0].Status != 429 {
		t.Errorf("expected swept status 429, got %d", rows[0].Status)
	}
	if rows[0].ErrorType != "rate_limited" {
		t.Errorf("expected error_type rate_limited, got %q", rows[0].ErrorType)
	}
	if rows[0].DetailState != "missing" {
		t.Errorf("expected detail_state missing, got %q", rows[0].DetailState)
	}
	if rows[0].UsageProvenance != "usage-record:incomplete" {
		t.Errorf("unexpected provenance %q", rows[0].UsageProvenance)
	}
}

func TestRequestLogsCursorPagingNoDupesOrGaps(t *testing.T) {
	store, _ := newRequestLogTestStore(t)
	now := time.Now()
	for i := 0; i < 5; i++ {
		finalizeTestRow(t, store, testRequestLogRow(
			"req-page-"+string(rune('a'+i)), "trace-page-"+string(rune('a'+i)),
			now.Add(time.Duration(i)*time.Second)), 200)
	}
	seen := map[string]bool{}
	cursor := ""
	pages := 0
	for {
		rows, next, total, err := store.ListRequestLogs(RequestLogFilter{Limit: 2, Cursor: cursor})
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		if total != 5 {
			t.Fatalf("expected total 5, got %d", total)
		}
		for _, row := range rows {
			if seen[row.ID] {
				t.Errorf("duplicate row %s across pages", row.ID)
			}
			seen[row.ID] = true
		}
		pages++
		if next == "" {
			break
		}
		cursor = next
		if pages > 10 {
			t.Fatalf("paging loop did not terminate")
		}
	}
	if len(seen) != 5 {
		t.Errorf("expected 5 distinct rows across pages, got %d", len(seen))
	}
	if pages != 3 {
		t.Errorf("expected 3 pages of 2, got %d", pages)
	}
}

func TestRequestLogsFilters(t *testing.T) {
	store, _ := newRequestLogTestStore(t)
	now := time.Now()
	finalizeTestRow(t, store, testRequestLogRow("req-ok", "trace-ok", now), 200)
	bad := testRequestLogRow("req-bad", "trace-bad", now.Add(time.Second))
	bad.Provider = "anthropic"
	bad.Model = "claude-x"
	finalizeTestRow(t, store, bad, 404)

	rows, _, total, err := store.ListRequestLogs(RequestLogFilter{Status: "error", Limit: 50})
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if total != 1 || len(rows) != 1 || rows[0].ID != "req-bad" {
		t.Errorf("status=error filter: total=%d rows=%v", total, rows)
	}
	rows, _, total, err = store.ListRequestLogs(RequestLogFilter{Provider: "nous", Limit: 50})
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if total != 1 || rows[0].ID != "req-ok" {
		t.Errorf("provider filter: total=%d rows=%v", total, rows)
	}
	rows, _, total, err = store.ListRequestLogs(RequestLogFilter{Text: "claude-x", Limit: 50})
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if total != 1 || rows[0].ID != "req-bad" {
		t.Errorf("text search: total=%d rows=%v", total, rows)
	}
	rows, _, total, err = store.ListRequestLogs(RequestLogFilter{Text: "trace-ok", Limit: 50})
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if total != 1 || rows[0].ID != "req-ok" {
		t.Errorf("correlation search: total=%d rows=%v", total, rows)
	}
	if _, _, _, err := store.ListRequestLogs(RequestLogFilter{Cursor: "not-a-cursor!!"}); err == nil {
		t.Errorf("expected error for malformed cursor")
	}
}

func TestRequestLogsPurgeDeletesRowsAndArtifacts(t *testing.T) {
	store, dir := newRequestLogTestStore(t)
	now := time.Now()
	old := testRequestLogRow("req-old", "trace-old", now.Add(-366*24*time.Hour))
	// Add + finalize without flushing: the artifact is written at finalize
	// time, the row is still only in the flush queue.
	store.AddRequestLogPending(old)
	n := store.FinalizePendingRequestLogs(old.CorrelationID, RequestLogFinalize{
		Method: old.Method,
		Path:   old.Path,
		Status: 200,
		ArtifactInput: &RequestLogArtifactInput{
			ClientRequestBody: []byte(`{"model":"hy4-flash"}`),
		},
	})
	if n != 1 {
		t.Fatalf("expected 1 finalized row, got %d", n)
	}
	artifactPath := filepath.Join(dir, "request-artifacts", "req-old.json")
	if _, err := os.Stat(artifactPath); err != nil {
		t.Fatalf("expected artifact file: %v", err)
	}
	// Flush inserts the row, then the retention purge removes it (366 days
	// old, past the 365-day row window) together with its artifact file.
	if err := store.Flush(); err != nil {
		t.Fatalf("flush: %v", err)
	}
	rows, _, total, err := store.ListRequestLogs(RequestLogFilter{Limit: 50})
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if total != 0 || len(rows) != 0 {
		t.Errorf("expected old row purged, got total=%d", total)
	}
	if _, err := os.Stat(artifactPath); !os.IsNotExist(err) {
		t.Errorf("expected artifact file removed by purge")
	}
}

func TestRequestLogsArtifactPurgeKeepsRow(t *testing.T) {
	store, dir := newRequestLogTestStore(t)
	now := time.Now()
	old := testRequestLogRow("req-old-art", "trace-old-art", now.Add(-31*24*time.Hour))
	store.AddRequestLogPending(old)
	n := store.FinalizePendingRequestLogs(old.CorrelationID, RequestLogFinalize{
		Method: old.Method,
		Path:   old.Path,
		Status: 200,
		ArtifactInput: &RequestLogArtifactInput{
			ClientRequestBody: []byte(`{"model":"hy4-flash"}`),
		},
	})
	if n != 1 {
		t.Fatalf("expected 1 finalized row, got %d", n)
	}
	artifactPath := filepath.Join(dir, "request-artifacts", "req-old-art.json")
	if _, err := os.Stat(artifactPath); err != nil {
		t.Fatalf("expected artifact file: %v", err)
	}
	// Flush inserts the row; the artifact purge (31 days old, past the
	// 30-day artifact window) removes the file but keeps the row.
	if err := store.Flush(); err != nil {
		t.Fatalf("flush: %v", err)
	}
	rows, _, total, err := store.ListRequestLogs(RequestLogFilter{Limit: 50})
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if total != 1 || len(rows) != 1 {
		t.Fatalf("expected row kept, got total=%d", total)
	}
	if _, err := os.Stat(artifactPath); !os.IsNotExist(err) {
		t.Errorf("expected artifact file removed by purge")
	}
	// The stored state is flipped to "missing", so the list view agrees
	// with the detail endpoint (which reports "missing" for an absent file).
	if rows[0].DetailState != "missing" {
		t.Errorf("expected listed detail_state missing, got %q", rows[0].DetailState)
	}
	entry, err := store.GetRequestLog("req-old-art")
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if entry.DetailState != "missing" {
		t.Errorf("expected detail_state missing, got %q", entry.DetailState)
	}
}

func TestRequestLogsRecentRowKeepsArtifact(t *testing.T) {
	store, dir := newRequestLogTestStore(t)
	now := time.Now()
	recent := testRequestLogRow("req-recent", "trace-recent", now.Add(-10*24*time.Hour))
	store.AddRequestLogPending(recent)
	n := store.FinalizePendingRequestLogs(recent.CorrelationID, RequestLogFinalize{
		Method: recent.Method,
		Path:   recent.Path,
		Status: 200,
		ArtifactInput: &RequestLogArtifactInput{
			ClientRequestBody: []byte(`{"model":"hy4-flash"}`),
		},
	})
	if n != 1 {
		t.Fatalf("expected 1 finalized row, got %d", n)
	}
	artifactPath := filepath.Join(dir, "request-artifacts", "req-recent.json")
	if _, err := os.Stat(artifactPath); err != nil {
		t.Fatalf("expected artifact file: %v", err)
	}
	// Flush: 10 days old is inside both windows, so the row and its
	// artifact survive with detail_state "ready".
	if err := store.Flush(); err != nil {
		t.Fatalf("flush: %v", err)
	}
	rows, _, total, err := store.ListRequestLogs(RequestLogFilter{Limit: 50})
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if total != 1 || len(rows) != 1 {
		t.Fatalf("expected row kept, got total=%d", total)
	}
	if _, err := os.Stat(artifactPath); err != nil {
		t.Errorf("expected artifact file kept: %v", err)
	}
	if rows[0].DetailState != "ready" {
		t.Errorf("expected detail_state ready, got %q", rows[0].DetailState)
	}
}

func TestBuildRequestLogFromRecord(t *testing.T) {
	five := int64(5)
	now := time.Now()
	ctx := logging.WithRequestStartTime(context.Background(), now.Add(-250*time.Millisecond))
	record := coreusage.Record{
		RequestID: "attempt-uuid-1",
		TraceID:   "trace-req-1",
		// "openai" has Subset token semantics, so the flat counters map
		// deterministically into the v2 breakdown.
		Provider:        "openai",
		Model:           "hy4-flash",
		Alias:           "my-alias",
		APIKey:          "sk-test-abcdefgh12345678",
		AuthID:          "auth-9",
		ReasoningEffort: "high",
		ResponseModel:   "hy4-flash-2",
		RequestedAt:     now.Add(-200 * time.Millisecond),
		Latency:         900 * time.Millisecond,
		TTFT:            250 * time.Millisecond,
		Detail: coreusage.Detail{
			InputTokens:           100,
			OutputTokens:          50,
			CacheReadTokens:       10,
			CacheCreationTokens:   5,
			TotalTokens:           150,
			CacheCreation5mTokens: &five,
		},
	}
	row := BuildRequestLogFromRecord(ctx, record)
	if row.ID != "attempt-uuid-1" {
		t.Errorf("id: got %q", row.ID)
	}
	if row.CorrelationID != "trace-req-1" {
		t.Errorf("correlation: got %q", row.CorrelationID)
	}
	if row.RequestedModel != "my-alias" {
		t.Errorf("requested model: got %q", row.RequestedModel)
	}
	if row.Model != "hy4-flash" {
		t.Errorf("model: got %q", row.Model)
	}
	if row.TokensIn != 100 || row.TokensOut != 50 {
		t.Errorf("tokens: in=%d out=%d", row.TokensIn, row.TokensOut)
	}
	if row.CacheRead != 10 || row.CacheCreation != 5 {
		t.Errorf("cache: read=%d write=%d", row.CacheRead, row.CacheCreation)
	}
	if row.CacheTierStatus != "5m:5,30m:0,1h:0,12h:0" {
		t.Errorf("cache tier status: got %q", row.CacheTierStatus)
	}
	if row.DurationMS != 900 {
		t.Errorf("duration: got %d", row.DurationMS)
	}
	if row.TTFTMS != 250 {
		t.Errorf("ttft: got %d", row.TTFTMS)
	}
	if row.APIKeyID == "" || !strings.HasPrefix(row.APIKeyID, "key_") {
		t.Errorf("api key id: got %q", row.APIKeyID)
	}
	if strings.Contains(row.APIKeyName, "abcdefgh") {
		t.Errorf("api key name leaks key material: %q", row.APIKeyName)
	}
	if row.ReasoningEffort != "high" || row.ResponseModel != "hy4-flash-2" {
		t.Errorf("reasoning/response model: %q/%q", row.ReasoningEffort, row.ResponseModel)
	}
	if row.UsageProvenance != "usage-record" {
		t.Errorf("provenance: got %q", row.UsageProvenance)
	}
	if row.handlerStart.IsZero() {
		t.Errorf("handler start missing from ctx")
	}

	failed := record
	failed.Failed = true
	failed.Fail = coreusage.Failure{StatusCode: 429, Body: "rate limit exceeded"}
	failedRow := BuildRequestLogFromRecord(context.Background(), failed)
	if failedRow.ErrorSummary != "rate limit exceeded" {
		t.Errorf("error summary: got %q", failedRow.ErrorSummary)
	}
	if failedRow.failStatus != 429 {
		t.Errorf("fail status: got %d", failedRow.failStatus)
	}

	// Unknown providers (e.g. "nous" with no executor type) get an
	// unclassified breakdown: buckets stay 0, the total is preserved as
	// unclassified, and the evidence says so instead of "empty".
	unknown := record
	unknown.Provider = "nous"
	unknownRow := BuildRequestLogFromRecord(context.Background(), unknown)
	if unknownRow.TokensIn != 0 || unknownRow.TokensOut != 0 {
		t.Errorf("unclassified tokens: in=%d out=%d", unknownRow.TokensIn, unknownRow.TokensOut)
	}
	if unknownRow.UsageEvidence != "breakdown:unclassified" {
		t.Errorf("unclassified evidence: got %q", unknownRow.UsageEvidence)
	}
}

func TestRequestLogKeyHelpers(t *testing.T) {
	if got := FNV1aChecksum(nil); got != "811c9dc5" {
		t.Errorf("fnv empty: got %q", got)
	}
	if got := FNV1aChecksum([]byte("hello")); got != "4f9f2cab" {
		t.Errorf("fnv hello: got %q", got)
	}
	fp := APIKeyFingerprint("sk-test-abcdefgh12345678")
	if len(fp) != 16 || !strings.HasPrefix(fp, "key_") {
		t.Errorf("fingerprint: got %q", fp)
	}
	if APIKeyFingerprint("sk-test-abcdefgh12345678") != fp {
		t.Errorf("fingerprint not deterministic")
	}
	if APIKeyFingerprint("") != "" {
		t.Errorf("empty key fingerprint should be empty")
	}
	if got := MaskAPIKey("sk-test-abcdefgh12345678"); got != "sk-t…5678" {
		t.Errorf("mask: got %q", got)
	}
	if MaskAPIKey("short") != "s…" {
		t.Errorf("short key mask: got %q", MaskAPIKey("short"))
	}
}

func TestRequestLogArtifactStates(t *testing.T) {
	store, dir := newRequestLogTestStore(t)
	row := testRequestLogRow("req-art", "trace-art", time.Now())
	input := RequestLogArtifactInput{
		Row:                row,
		ClientRequestBody:  []byte(`{"model":"hy4-flash"}`),
		ClientResponseBody: []byte(`not json, plain text`),
	}
	artifact, err := store.WriteRequestLogArtifact(input)
	if err != nil {
		t.Fatalf("write artifact: %v", err)
	}
	if artifact == nil {
		t.Fatalf("expected artifact")
	}
	row.ArtifactRelpath = artifact.Relpath
	row.ArtifactChecksum = artifact.Checksum
	data, state := store.ReadRequestLogArtifact(row)
	if state != "ready" {
		t.Fatalf("expected ready, got %q", state)
	}
	if !strings.Contains(string(data), `"model":"hy4-flash"`) {
		t.Errorf("artifact missing request body: %.200s", string(data))
	}
	// Corrupt the file: checksum must catch it.
	full := filepath.Join(dir, artifact.Relpath)
	if err := os.WriteFile(full, []byte(`{"corrupt":true}`), 0o600); err != nil {
		t.Fatalf("corrupt artifact: %v", err)
	}
	if _, state := store.ReadRequestLogArtifact(row); state != "corrupt" {
		t.Errorf("expected corrupt, got %q", state)
	}
	if err := os.Remove(full); err != nil {
		t.Fatalf("remove artifact: %v", err)
	}
	if _, state := store.ReadRequestLogArtifact(row); state != "missing" {
		t.Errorf("expected missing, got %q", state)
	}
}

// TestRecordRejectedRequestLog (P1-1): a pre-routing 400 model_not_found
// lands as one finalized row with error_type model_not_found, even though
// no usage record (and therefore no pending row) ever existed for it.
func TestRecordRejectedRequestLog(t *testing.T) {
	store, _ := newRequestLogTestStore(t)
	now := time.Now()
	start := now.Add(-250 * time.Millisecond)
	fin := RequestLogFinalize{
		Method: "POST",
		Path:   "/v1/chat/completions",
		Status: 400,
		ArtifactInput: &RequestLogArtifactInput{
			ClientRequestBody:  []byte(`{"model":"no-such-model","messages":[{"role":"user","content":"hi"}]}`),
			ClientResponseBody: []byte(`{"error":{"message":"unknown provider for model no-such-model","type":"invalid_request_error","code":"model_not_found","param":"model"}}`),
		},
	}
	if ok := store.RecordRejectedRequestLog("trace-rejected", fin, "no-such-model", "unknown provider for model no-such-model", start); !ok {
		t.Fatalf("RecordRejectedRequestLog() = false, want true")
	}
	if err := store.Flush(); err != nil {
		t.Fatalf("flush: %v", err)
	}
	rows, _, total, err := store.ListRequestLogs(RequestLogFilter{Limit: 50})
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if total != 1 || len(rows) != 1 {
		t.Fatalf("total = %d rows = %d, want 1", total, len(rows))
	}
	row := rows[0]
	if row.Status != 400 || row.Model != "no-such-model" || row.RequestedModel != "no-such-model" {
		t.Errorf("unexpected row fields: %+v", row)
	}
	if row.CorrelationID != "trace-rejected" {
		t.Errorf("correlation_id = %q, want trace-rejected", row.CorrelationID)
	}
	if row.ErrorType != "model_not_found" {
		t.Errorf("error_type = %q, want model_not_found", row.ErrorType)
	}
	if row.UsageProvenance != "pre-routing-rejection" {
		t.Errorf("usage_provenance = %q, want pre-routing-rejection", row.UsageProvenance)
	}
	if row.DetailState != "ready" {
		t.Errorf("detail_state = %q, want ready", row.DetailState)
	}
	if !row.HasRequestBody || !row.HasResponseBody {
		t.Errorf("expected body flags set")
	}
	if row.DurationMS < 200 || row.DurationMS > 2000 {
		t.Errorf("duration_ms = %d, want ~250 handler-start duration", row.DurationMS)
	}

	// Without bodies the row still lands, with detail_state missing.
	if ok := store.RecordRejectedRequestLog("trace-rejected-2", RequestLogFinalize{Method: "POST", Path: "/v1/completions", Status: 400}, "ghost-model", "unknown provider for model ghost-model", now); !ok {
		t.Fatalf("RecordRejectedRequestLog() without artifact = false, want true")
	}
	if err := store.Flush(); err != nil {
		t.Fatalf("flush: %v", err)
	}
	rows, _, total, err = store.ListRequestLogs(RequestLogFilter{Limit: 50})
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if total != 2 {
		t.Fatalf("total = %d, want 2", total)
	}
	if rows[0].DetailState != "missing" {
		t.Errorf("second row detail_state = %q, want missing", rows[0].DetailState)
	}
	if rows[0].ErrorType != "model_not_found" {
		t.Errorf("second row error_type = %q, want model_not_found", rows[0].ErrorType)
	}

	// Empty trace id is refused.
	if ok := store.RecordRejectedRequestLog("", fin, "m", "e", now); ok {
		t.Errorf("RecordRejectedRequestLog with empty trace = true, want false")
	}
}
