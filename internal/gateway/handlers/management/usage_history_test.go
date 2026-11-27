package management

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/MoeForge/moego/json"
	"github.com/gin-gonic/gin"
	"xinugate/internal/usagehistory"
)

func withManagementUsageHistory(t *testing.T) *usagehistory.Store {
	t.Helper()
	previous := usagehistory.Global()
	store := usagehistory.NewStore(filepath.Join(t.TempDir(), "usage-history.json"), 0)
	usagehistory.SetGlobal(store)
	t.Cleanup(func() {
		usagehistory.SetGlobal(previous)
		if errClose := store.Close(); errClose != nil {
			t.Errorf("close usage history store: %v", errClose)
		}
	})
	return store
}

func getUsageHistory(t *testing.T) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	ginCtx, _ := gin.CreateTestContext(rec)
	ginCtx.Request = httptest.NewRequest(http.MethodGet, "/v0/management/usage-history", nil)
	(&Handler{}).GetUsageHistory(ginCtx)
	return rec
}

func deleteUsageHistory(t *testing.T) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	ginCtx, _ := gin.CreateTestContext(rec)
	ginCtx.Request = httptest.NewRequest(http.MethodDelete, "/v0/management/usage-history", nil)
	(&Handler{}).DeleteUsageHistory(ginCtx)
	return rec
}

func decodeUsageHistory(t *testing.T, rec *httptest.ResponseRecorder) usageHistoryResponse {
	t.Helper()
	var payload usageHistoryResponse
	if errUnmarshal := json.Unmarshal(rec.Body.Bytes(), &payload); errUnmarshal != nil {
		t.Fatalf("unmarshal usage history: %v; body=%s", errUnmarshal, rec.Body.String())
	}
	return payload
}

func TestGetUsageHistoryDisabledReturnsEmptyArrays(t *testing.T) {
	previous := usagehistory.Global()
	usagehistory.SetGlobal(nil)
	t.Cleanup(func() { usagehistory.SetGlobal(previous) })

	rec := getUsageHistory(t)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d body=%s", rec.Code, http.StatusOK, rec.Body.String())
	}
	payload := decodeUsageHistory(t, rec)
	if payload.Enabled || len(payload.ByModel) != 0 || len(payload.Timeline) != 0 {
		t.Fatalf("disabled payload = %+v, want enabled=false with empty arrays", payload)
	}
	if payload.ByModel == nil || payload.Timeline == nil {
		t.Fatalf("arrays must serialize as [] not null: %s", rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"by_model":[]`) || !strings.Contains(rec.Body.String(), `"timeline":[]`) {
		t.Fatalf("expected empty JSON arrays, got %s", rec.Body.String())
	}
}

func TestGetUsageHistoryAggregatesByModelAndHour(t *testing.T) {
	store := withManagementUsageHistory(t)
	hour := time.Now().UTC().Truncate(time.Hour)
	store.Add(usagehistory.Sample{
		Timestamp: hour, Provider: "openai-compatibility", Model: "model-a",
		UncachedInput: 10, OutputTokens: 5, TotalTokens: 15,
	})
	store.Add(usagehistory.Sample{
		Timestamp: hour, Provider: "openai-compatibility", Model: "model-a",
		Failed: true,
	})
	store.Add(usagehistory.Sample{
		Timestamp: hour, Provider: "openai-compatibility", Model: "model-b",
		UncachedInput: 20, OutputTokens: 10, TotalTokens: 30,
	})
	store.Add(usagehistory.Sample{
		Timestamp: hour, Provider: "claude", Model: "model-c",
		TotalTokens: 100,
	})

	rec := getUsageHistory(t)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d body=%s", rec.Code, http.StatusOK, rec.Body.String())
	}
	payload := decodeUsageHistory(t, rec)
	if !payload.Enabled {
		t.Fatal("enabled = false, want true when store is configured")
	}
	wantTotals := usageHistoryTotals{Requests: 4, Failed: 1, InputTokens: 30, OutputTokens: 15, TotalTokens: 145}
	if payload.Totals != wantTotals {
		t.Fatalf("totals = %+v, want %+v", payload.Totals, wantTotals)
	}

	if len(payload.ByModel) != 3 {
		t.Fatalf("by_model = %d rows, want 3", len(payload.ByModel))
	}
	if payload.ByModel[0].Model != "model-c" || payload.ByModel[0].TotalTokens != 100 ||
		payload.ByModel[1].Model != "model-b" || payload.ByModel[2].Model != "model-a" ||
		payload.ByModel[2].Requests != 2 || payload.ByModel[2].Failed != 1 {
		t.Fatalf("by_model = %+v, want token-descending aggregation with failed count", payload.ByModel)
	}

	// No ?period= means "all": one UTC-day bucket for the whole day.
	if payload.Period != "all" || payload.Granularity != "daily" {
		t.Fatalf("period = %q granularity = %q, want all/daily by default", payload.Period, payload.Granularity)
	}
	dayStart := hour.Unix() - hour.Unix()%86400
	if len(payload.Timeline) != 1 {
		t.Fatalf("timeline = %d points, want 1 daily point", len(payload.Timeline))
	}
	if payload.Timeline[0].Hour != dayStart || payload.Timeline[0].Requests != 4 {
		t.Fatalf("timeline = %+v, want one daily point at %d with 4 requests", payload.Timeline, dayStart)
	}
}

func TestDeleteUsageHistoryClearsStore(t *testing.T) {
	store := withManagementUsageHistory(t)
	store.Add(usagehistory.Sample{
		Timestamp: time.Now(), Provider: "openai-compatibility", Model: "model-a", TotalTokens: 10,
	})

	rec := deleteUsageHistory(t)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d body=%s", rec.Code, http.StatusOK, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"cleared"`) {
		t.Fatalf("delete body = %s, want cleared status", rec.Body.String())
	}

	after := decodeUsageHistory(t, getUsageHistory(t))
	if after.Totals.Requests != 0 || len(after.ByModel) != 0 || len(after.Timeline) != 0 {
		t.Fatalf("payload after delete = %+v, want empty history", after)
	}
}

func TestDeleteUsageHistoryDisabled(t *testing.T) {
	previous := usagehistory.Global()
	usagehistory.SetGlobal(nil)
	t.Cleanup(func() { usagehistory.SetGlobal(previous) })

	rec := deleteUsageHistory(t)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"disabled"`) {
		t.Fatalf("status = %d body = %s, want disabled status", rec.Code, rec.Body.String())
	}
}

func getUsageHistoryWithPeriod(t *testing.T, period string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	ginCtx, _ := gin.CreateTestContext(rec)
	ginCtx.Request = httptest.NewRequest(http.MethodGet, "/v0/management/usage-history?period="+period, nil)
	(&Handler{}).GetUsageHistory(ginCtx)
	return rec
}

func seedUsageHistoryPeriods(t *testing.T) {
	t.Helper()
	store := withManagementUsageHistory(t)
	now := time.Now().UTC().Truncate(time.Hour)
	add := func(at time.Time, model string, tokens int64) {
		store.Add(usagehistory.Sample{
			Timestamp: at, Provider: "p", Model: model,
			UncachedInput: tokens, OutputTokens: tokens / 10, TotalTokens: tokens + tokens/10,
		})
	}
	// Recent (inside 24h), 26h ago (inside 7d), 8d ago (inside 30d), 40d ago (all only).
	add(now, "tencent/hy4-flash:free", 100)
	add(now.Add(-26*time.Hour), "qwen/qwen4-max:free", 200)
	add(now.Add(-8*24*time.Hour), "big-pickle", 300)
	add(now.Add(-40*24*time.Hour), "beam-free", 400)
}

func TestGetUsageHistoryPeriodFiltersTotalsAndRows(t *testing.T) {
	seedUsageHistoryPeriods(t)

	cases := []struct {
		period   string
		requests int64
		tokens   int64
		gran     string
	}{
		{"24h", 1, 110, "hourly"},
		{"7d", 2, 330, "daily"},
		{"30d", 3, 660, "daily"},
		{"all", 4, 1100, "daily"},
	}
	for _, tc := range cases {
		rec := getUsageHistoryWithPeriod(t, tc.period)
		if rec.Code != http.StatusOK {
			t.Fatalf("period %s: status = %d, want %d body=%s", tc.period, rec.Code, http.StatusOK, rec.Body.String())
		}
		payload := decodeUsageHistory(t, rec)
		if payload.Period != tc.period {
			t.Fatalf("period %s: echoed period = %q, want %q", tc.period, payload.Period, tc.period)
		}
		if payload.Granularity != tc.gran {
			t.Fatalf("period %s: granularity = %q, want %q", tc.period, payload.Granularity, tc.gran)
		}
		if payload.RetentionDays != 365 {
			t.Fatalf("period %s: retention_days = %d, want 365", tc.period, payload.RetentionDays)
		}
		if payload.Totals.Requests != tc.requests || payload.Totals.TotalTokens != tc.tokens {
			t.Fatalf("period %s: totals = %+v, want requests=%d tokens=%d", tc.period, payload.Totals, tc.requests, tc.tokens)
		}
		if int64(len(payload.ByModel)) != tc.requests {
			t.Fatalf("period %s: by_model = %d rows, want %d", tc.period, len(payload.ByModel), tc.requests)
		}
	}
}

func TestGetUsageHistoryInvalidPeriodFallsBackToAll(t *testing.T) {
	seedUsageHistoryPeriods(t)
	rec := getUsageHistoryWithPeriod(t, "banana")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	payload := decodeUsageHistory(t, rec)
	if payload.Period != "all" || payload.Totals.Requests != 4 || payload.Totals.TotalTokens != 1100 {
		t.Fatalf("invalid period payload = %+v, want period=all with all-time totals", payload)
	}
}

func TestGetUsageHistoryTimelineFamiliesAndDailyBucketing(t *testing.T) {
	store := withManagementUsageHistory(t)
	now := time.Now().UTC().Truncate(time.Hour)
	store.Add(usagehistory.Sample{
		Timestamp: now, Provider: "p", Model: "tencent/hy4-flash:free",
		UncachedInput: 100, OutputTokens: 10, TotalTokens: 110,
	})
	store.Add(usagehistory.Sample{
		Timestamp: now, Provider: "p", Model: "qwen/qwen4-max:free",
		UncachedInput: 200, OutputTokens: 20, TotalTokens: 220,
	})
	// Same UTC day, different hour: must fold into one daily point for 7d.
	store.Add(usagehistory.Sample{
		Timestamp: now.Add(-3 * time.Hour), Provider: "p", Model: "big-pickle",
		UncachedInput: 30, OutputTokens: 3, TotalTokens: 33,
	})

	rec := getUsageHistoryWithPeriod(t, "24h")
	payload := decodeUsageHistory(t, rec)
	if payload.Granularity != "hourly" || len(payload.Timeline) != 2 {
		t.Fatalf("24h timeline = %d points (granularity %q), want 2 hourly points", len(payload.Timeline), payload.Granularity)
	}
	var current *usageHistoryTimePoint
	for i := range payload.Timeline {
		if payload.Timeline[i].Hour == now.Unix() {
			current = &payload.Timeline[i]
		}
	}
	if current == nil {
		t.Fatalf("24h timeline has no point for the current hour: %+v", payload.Timeline)
	}
	if len(current.Families) != 2 || current.Families[0].Family != "qwen4" || current.Families[0].Tokens != 220 ||
		current.Families[1].Family != "hy4" || current.Families[1].Tokens != 110 {
		t.Fatalf("families = %+v, want [{qwen4 220} {hy4 110}] sorted by tokens desc", current.Families)
	}

	rec = getUsageHistoryWithPeriod(t, "7d")
	payload = decodeUsageHistory(t, rec)
	if payload.Granularity != "daily" || len(payload.Timeline) != 1 {
		t.Fatalf("7d timeline = %d points (granularity %q), want 1 daily point", len(payload.Timeline), payload.Granularity)
	}
	if payload.Timeline[0].TotalTokens != 363 || payload.Timeline[0].Requests != 3 {
		t.Fatalf("7d daily point = %+v, want 3 requests / 363 tokens", payload.Timeline[0])
	}
	if len(payload.Timeline[0].Families) != 3 {
		t.Fatalf("7d daily families = %+v, want 3 families", payload.Timeline[0].Families)
	}
}

func TestModelFamilyName(t *testing.T) {
	cases := map[string]string{
		"tencent/hy4-flash:free":          "hy4",
		"qwen/qwen4-max:free":             "qwen4",
		"models/gemini-3.8-flash":         "gemini",
		"claude-opus-4-6-thinking":        "claude",
		"muse-spark-1.2-contributor-free": "muse",
		"big-pickle":                      "big",
		"stepfun/step-3.7-flash:free":     "step",
		"":                                "other",
		"  ":                              "other",
	}
	for model, want := range cases {
		if got := modelFamilyName(model); got != want {
			t.Fatalf("modelFamilyName(%q) = %q, want %q", model, got, want)
		}
	}
}
