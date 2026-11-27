package management

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/MoeForge/moego/json"
	"github.com/gin-gonic/gin"
	"xinugate/internal/usagehistory"
)

func withRequestLogStore(t *testing.T) *usagehistory.Store {
	t.Helper()
	previous := usagehistory.Global()
	store := usagehistory.NewStore(filepath.Join(t.TempDir(), "usage-history.sqlite"), 7)
	usagehistory.SetGlobal(store)
	t.Cleanup(func() {
		usagehistory.SetGlobal(previous)
		if err := store.Close(); err != nil {
			t.Errorf("close request-log store: %v", err)
		}
	})
	return store
}

// seedRequestLogRow inserts one finalized attempt through the public store
// API. ts is the attempt timestamp; status is the client status.
func seedRequestLogRow(t *testing.T, store *usagehistory.Store, id, trace, provider, model string, status int, ts time.Time, withArtifact bool) {
	t.Helper()
	row := &usagehistory.RequestLog{
		ID:             id,
		Timestamp:      ts.UnixMilli(),
		Model:          model,
		RequestedModel: model,
		Provider:       provider,
		AuthID:         "auth-1",
		Account:        "auth-1",
		APIKeyID:       "key_0123456789ab",
		APIKeyName:     "sk-t…7890",
		DurationMS:     1200,
		TokensIn:       100,
		TokensOut:      50,
		CacheRead:      10,
		CacheCreation:  5,
		CorrelationID:  trace,
	}
	store.AddRequestLogPending(row)
	fin := usagehistory.RequestLogFinalize{
		Method: "POST",
		Path:   "/v1/chat/completions",
		Status: status,
	}
	if withArtifact {
		fin.ArtifactInput = &usagehistory.RequestLogArtifactInput{
			ClientRequestBody:  []byte(`{"model":"` + model + `","messages":[{"role":"user","content":"hi"}]}`),
			ClientResponseBody: []byte(`{"id":"chatcmpl-1","choices":[{"message":{"role":"assistant","content":"hello"}}]}`),
		}
	}
	if n := store.FinalizePendingRequestLogs(trace, fin); n != 1 {
		t.Fatalf("seed %s: finalized %d rows, want 1", id, n)
	}
	if err := store.Flush(); err != nil {
		t.Fatalf("seed %s: flush: %v", id, err)
	}
}

func decodeRequestLogList(t *testing.T, rec *httptest.ResponseRecorder) requestLogListResponse {
	t.Helper()
	var payload requestLogListResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode list: %v (body %s)", err, rec.Body.String())
	}
	return payload
}

func TestListRequestLogsEmpty(t *testing.T) {
	previous := usagehistory.Global()
	usagehistory.SetGlobal(nil)
	t.Cleanup(func() { usagehistory.SetGlobal(previous) })

	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(http.MethodGet, "/observability/request-logs", nil)
	(&Handler{}).ListRequestLogs(c)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body %s)", rec.Code, rec.Body.String())
	}
	payload := decodeRequestLogList(t, rec)
	if !payload.Success || len(payload.Logs) != 0 || payload.Total != 0 {
		t.Fatalf("empty payload = %+v", payload)
	}

	withRequestLogStore(t)
	rec = httptest.NewRecorder()
	c, _ = gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(http.MethodGet, "/observability/request-logs", nil)
	(&Handler{}).ListRequestLogs(c)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body %s)", rec.Code, rec.Body.String())
	}
	payload = decodeRequestLogList(t, rec)
	if len(payload.Logs) != 0 || payload.Stats.Total != 0 {
		t.Fatalf("empty store payload = %+v", payload)
	}
}

func TestListRequestLogsGroupingAndStats(t *testing.T) {
	store := withRequestLogStore(t)
	now := time.Now()
	// One retried request: 500 then 200 (healed), one clean success.
	seedRequestLogRow(t, store, "req-a1", "trace-a", "nous", "hy4-flash", 500, now.Add(-2*time.Second), false)
	seedRequestLogRow(t, store, "req-a2", "trace-a", "nous", "hy4-flash", 200, now.Add(-time.Second), true)
	seedRequestLogRow(t, store, "req-b1", "trace-b", "openai", "gpt-5", 200, now, false)

	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(http.MethodGet, "/observability/request-logs", nil)
	(&Handler{}).ListRequestLogs(c)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d (body %s)", rec.Code, rec.Body.String())
	}
	payload := decodeRequestLogList(t, rec)
	if payload.Total != 3 {
		t.Fatalf("total = %d, want 3", payload.Total)
	}
	if len(payload.Logs) != 2 {
		t.Fatalf("groups = %d, want 2", len(payload.Logs))
	}
	// Newest group first (trace-b), then trace-a.
	if payload.Logs[0].CorrelationID != "trace-b" || payload.Logs[1].CorrelationID != "trace-a" {
		t.Fatalf("group order = %q, %q", payload.Logs[0].CorrelationID, payload.Logs[1].CorrelationID)
	}
	healed := payload.Logs[1]
	if healed.AttemptCount != 2 || len(healed.Attempts) != 2 {
		t.Fatalf("healed attempts = %d, want 2", healed.AttemptCount)
	}
	if healed.Latest.ID != "req-a2" || healed.Latest.Status != 200 {
		t.Fatalf("healed latest = %+v", healed.Latest)
	}
	if healed.GroupStatus != "healed" {
		t.Fatalf("healed groupStatus = %q, want healed", healed.GroupStatus)
	}
	if healed.Attempts[1].ID != "req-a1" || healed.Attempts[1].Status != 500 {
		t.Fatalf("healed older attempt = %+v", healed.Attempts[1])
	}
	if payload.Logs[0].GroupStatus != "success" {
		t.Fatalf("single groupStatus = %q, want success", payload.Logs[0].GroupStatus)
	}
	if payload.Stats.Total != 3 || payload.Stats.Success != 2 || payload.Stats.Error != 1 || payload.Stats.Keys != 1 {
		t.Fatalf("stats = %+v", payload.Stats)
	}
	// The healed row with an artifact is ready; the others are missing.
	if healed.Latest.DetailState != "ready" {
		t.Fatalf("artifact detail_state = %q, want ready", healed.Latest.DetailState)
	}
	if healed.Attempts[1].DetailState != "missing" {
		t.Fatalf("no-artifact detail_state = %q, want missing", healed.Attempts[1].DetailState)
	}
}

func TestListRequestLogsFiltersAndPaging(t *testing.T) {
	store := withRequestLogStore(t)
	now := time.Now()
	seedRequestLogRow(t, store, "req-1", "trace-1", "nous", "hy4-flash", 200, now.Add(-3*time.Second), false)
	seedRequestLogRow(t, store, "req-2", "trace-2", "anthropic", "claude-x", 404, now.Add(-2*time.Second), false)
	seedRequestLogRow(t, store, "req-3", "trace-3", "nous", "hy4-flash", 200, now.Add(-time.Second), false)

	call := func(target string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Request = httptest.NewRequest(http.MethodGet, target, nil)
		(&Handler{}).ListRequestLogs(c)
		return rec
	}

	if rec := call("/observability/request-logs?status=error"); decodeRequestLogList(t, rec).Total != 1 {
		t.Fatalf("status=error total = %d, want 1 (body %s)", decodeRequestLogList(t, rec).Total, rec.Body.String())
	}
	if rec := call("/observability/request-logs?provider=nous"); decodeRequestLogList(t, rec).Total != 2 {
		t.Fatalf("provider=nous total = %d, want 2", decodeRequestLogList(t, rec).Total)
	}
	if rec := call("/observability/request-logs?q=claude-x"); decodeRequestLogList(t, rec).Total != 1 {
		t.Fatalf("q=claude-x total = %d, want 1", decodeRequestLogList(t, rec).Total)
	}
	if rec := call("/observability/request-logs?correlationId=trace-2"); decodeRequestLogList(t, rec).Total != 1 {
		t.Fatalf("correlationId total = %d, want 1", decodeRequestLogList(t, rec).Total)
	}
	if rec := call("/observability/request-logs?model=hy4-flash"); decodeRequestLogList(t, rec).Total != 2 {
		t.Fatalf("model total = %d, want 2", decodeRequestLogList(t, rec).Total)
	}

	// Paging: 2 + 1, no duplicates.
	rec := call("/observability/request-logs?limit=2")
	first := decodeRequestLogList(t, rec)
	if len(first.Logs) != 2 || first.NextCursor == "" {
		t.Fatalf("page 1 = %+v", first)
	}
	seen := map[string]bool{}
	for _, g := range first.Logs {
		seen[g.CorrelationID] = true
	}
	rec = call("/observability/request-logs?limit=2&cursor=" + first.NextCursor)
	second := decodeRequestLogList(t, rec)
	if len(second.Logs) != 1 || second.NextCursor != "" {
		t.Fatalf("page 2 = %+v", second)
	}
	for _, g := range second.Logs {
		if seen[g.CorrelationID] {
			t.Fatalf("duplicate group %q across pages", g.CorrelationID)
		}
	}

	// Invalid queries are 400.
	for _, target := range []string{
		"/observability/request-logs?status=bogus",
		"/observability/request-logs?limit=abc",
		"/observability/request-logs?limit=-1",
	} {
		if rec := call(target); rec.Code != http.StatusBadRequest {
			t.Fatalf("%s status = %d, want 400 (body %s)", target, rec.Code, rec.Body.String())
		}
	}
}

func TestGetRequestLogDetail(t *testing.T) {
	store := withRequestLogStore(t)
	now := time.Now()
	seedRequestLogRow(t, store, "req-d1", "trace-d", "nous", "hy4-flash", 500, now.Add(-time.Second), false)
	seedRequestLogRow(t, store, "req-d2", "trace-d", "nous", "hy4-flash", 200, now, true)

	call := func(id string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Request = httptest.NewRequest(http.MethodGet, "/observability/request-logs/"+id, nil)
		c.Params = gin.Params{{Key: "id", Value: id}}
		(&Handler{}).GetRequestLogDetail(c)
		return rec
	}

	rec := call("req-d2")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d (body %s)", rec.Code, rec.Body.String())
	}
	var payload requestLogDetailResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode detail: %v (body %s)", err, rec.Body.String())
	}
	if !payload.Success || payload.Log == nil || payload.Log.ID != "req-d2" {
		t.Fatalf("detail log = %+v", payload.Log)
	}
	if len(payload.Attempts) != 2 {
		t.Fatalf("attempts = %d, want 2", len(payload.Attempts))
	}
	if payload.DetailState != "ready" {
		t.Fatalf("detailState = %q, want ready", payload.DetailState)
	}
	if payload.GroupStatus != "healed" {
		t.Fatalf("groupStatus = %q, want healed", payload.GroupStatus)
	}
	artifact, ok := payload.Artifact.(map[string]any)
	if !ok {
		t.Fatalf("artifact = %#v, want parsed JSON object", payload.Artifact)
	}
	if artifact["schemaVersion"] != float64(5) {
		t.Fatalf("artifact schemaVersion = %v, want 5", artifact["schemaVersion"])
	}
	reqBody, ok := artifact["requestBody"].(map[string]any)
	if !ok || reqBody["model"] != "hy4-flash" {
		t.Fatalf("artifact requestBody = %#v", artifact["requestBody"])
	}

	if rec := call("req-missing"); rec.Code != http.StatusNotFound {
		t.Fatalf("missing id status = %d, want 404", rec.Code)
	}
	rec = httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(http.MethodGet, "/observability/request-logs/", nil)
	(&Handler{}).GetRequestLogDetail(c)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("empty id status = %d, want 400", rec.Code)
	}
}

func TestGetRequestLogFilters(t *testing.T) {
	store := withRequestLogStore(t)
	now := time.Now()
	seedRequestLogRow(t, store, "req-f1", "trace-f1", "nous", "hy4-flash", 200, now, false)
	seedRequestLogRow(t, store, "req-f2", "trace-f2", "openai", "gpt-5", 200, now, false)

	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(http.MethodGet, "/observability/request-logs/filters", nil)
	(&Handler{}).GetRequestLogFilters(c)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d (body %s)", rec.Code, rec.Body.String())
	}
	var payload requestLogFiltersResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode filters: %v (body %s)", err, rec.Body.String())
	}
	if len(payload.Providers) != 2 || len(payload.Models) != 2 {
		t.Fatalf("filters = %+v", payload)
	}
	if len(payload.Accounts) != 1 || payload.Accounts[0].ID != "auth-1" {
		t.Fatalf("accounts = %+v", payload.Accounts)
	}
	if len(payload.APIKeys) != 1 || payload.APIKeys[0].ID == "" {
		t.Fatalf("apiKeys = %+v", payload.APIKeys)
	}
}

func TestExportAndDeleteRequestLogs(t *testing.T) {
	store := withRequestLogStore(t)
	now := time.Now()
	seedRequestLogRow(t, store, "req-e1", "trace-e1", "nous", "hy4-flash", 200, now.Add(-30*time.Minute), false)
	seedRequestLogRow(t, store, "req-e2", "trace-e2", "nous", "hy4-flash", 200, now, false)

	callExport := func(target string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Request = httptest.NewRequest(http.MethodGet, target, nil)
		(&Handler{}).ExportRequestLogs(c)
		return rec
	}
	rec := callExport("/observability/request-logs/export?range=24h")
	if rec.Code != http.StatusOK {
		t.Fatalf("export status = %d (body %s)", rec.Code, rec.Body.String())
	}
	var exported requestLogExportResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &exported); err != nil {
		t.Fatalf("decode export: %v", err)
	}
	if exported.Count != 2 || len(exported.Logs) != 2 {
		t.Fatalf("export 24h = %+v", exported)
	}
	rec = callExport("/observability/request-logs/export?range=1h&limit=1")
	if err := json.Unmarshal(rec.Body.Bytes(), &exported); err != nil {
		t.Fatalf("decode export: %v", err)
	}
	if exported.Count != 1 || !exported.Truncated {
		t.Fatalf("export limit=1 = %+v", exported)
	}
	if rec := callExport("/observability/request-logs/export?range=30d"); rec.Code != http.StatusBadRequest {
		t.Fatalf("bad range status = %d, want 400", rec.Code)
	}

	callDelete := func(target string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Request = httptest.NewRequest(http.MethodDelete, target, nil)
		(&Handler{}).DeleteRequestLogs(c)
		return rec
	}
	// olderThanHours=1: both rows are newer than 1h, so nothing is deleted.
	rec = callDelete("/observability/request-logs?olderThanHours=1")
	var deleted requestLogDeleteResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &deleted); err != nil {
		t.Fatalf("decode delete: %v", err)
	}
	if deleted.Deleted != 0 {
		t.Fatalf("delete 1h = %+v, want 0", deleted)
	}
	rec = callDelete("/observability/request-logs?all=true")
	if err := json.Unmarshal(rec.Body.Bytes(), &deleted); err != nil {
		t.Fatalf("decode delete: %v", err)
	}
	if deleted.Deleted != 2 {
		t.Fatalf("delete all = %+v, want 2", deleted)
	}
	rows, _, total, err := store.ListRequestLogs(usagehistory.RequestLogFilter{Limit: 50})
	if err != nil {
		t.Fatalf("list after delete: %v", err)
	}
	if total != 0 || len(rows) != 0 {
		t.Fatalf("rows after delete all: total=%d", total)
	}
	if rec := callDelete("/observability/request-logs?olderThanHours=abc"); rec.Code != http.StatusBadRequest {
		t.Fatalf("bad olderThanHours status = %d, want 400", rec.Code)
	}
}

func TestListRequestLogsCursorErrorIs400(t *testing.T) {
	withRequestLogStore(t)
	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(http.MethodGet, "/observability/request-logs?cursor=!!!not-base64", nil)
	(&Handler{}).ListRequestLogs(c)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("bad cursor status = %d, want 400 (body %s)", rec.Code, rec.Body.String())
	}
}
