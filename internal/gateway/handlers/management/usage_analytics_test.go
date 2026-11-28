package management

import (
	"math"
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

// approxCost reports whether two computed costs agree within rounding
// noise (estimateCost sums inexact binary fractions, so bit equality
// with a decimal literal is not guaranteed).
func approxCost(a, b float64) bool { return math.Abs(a-b) < 1e-9 }

func withAnalyticsStore(t *testing.T) *usagehistory.Store {
	t.Helper()
	clearUsageAnalyticsCache()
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

func getUsageAnalytics(t *testing.T, query string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	ginCtx, _ := gin.CreateTestContext(rec)
	ginCtx.Request = httptest.NewRequest(http.MethodGet, "/v0/management/usage-analytics"+query, nil)
	(&Handler{}).GetUsageAnalytics(ginCtx)
	return rec
}

func getProviderDate(t *testing.T, query string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	ginCtx, _ := gin.CreateTestContext(rec)
	ginCtx.Request = httptest.NewRequest(http.MethodGet, "/v0/management/usage-requests-by-provider-date"+query, nil)
	(&Handler{}).GetUsageRequestsByProviderDate(ginCtx)
	return rec
}

func decodeUsageAnalytics(t *testing.T, rec *httptest.ResponseRecorder) usageAnalyticsResponse {
	t.Helper()
	var payload usageAnalyticsResponse
	if errUnmarshal := json.Unmarshal(rec.Body.Bytes(), &payload); errUnmarshal != nil {
		t.Fatalf("unmarshal usage analytics: %v; body=%s", errUnmarshal, rec.Body.String())
	}
	return payload
}

func decodeProviderDate(t *testing.T, rec *httptest.ResponseRecorder) usageRequestsByProviderDateResponse {
	t.Helper()
	var payload usageRequestsByProviderDateResponse
	if errUnmarshal := json.Unmarshal(rec.Body.Bytes(), &payload); errUnmarshal != nil {
		t.Fatalf("unmarshal provider-date: %v; body=%s", errUnmarshal, rec.Body.String())
	}
	return payload
}

func TestResolveAnalyticsWindow(t *testing.T) {
	now := time.Date(2026, 11, 27, 19, 0, 0, 0, time.Local)

	win, err := resolveAnalyticsWindow("", "", "", now)
	if err != nil || win.Range != "30d" {
		t.Fatalf("empty range = %+v err %v, want 30d", win, err)
	}
	if !win.Start.Equal(now.UTC().Truncate(time.Hour).Add(-30*24*time.Hour)) || !win.End.Equal(now) {
		t.Fatalf("30d window = [%v, %v), want truncated-hour cutoff", win.Start, win.End)
	}

	win, err = resolveAnalyticsWindow("1d", "", "", now)
	if err != nil || !win.Start.Equal(now.UTC().Truncate(time.Hour).Add(-24*time.Hour)) {
		t.Fatalf("1d window start = %v err %v", win.Start, err)
	}

	win, err = resolveAnalyticsWindow("ytd", "", "", now)
	if err != nil || !win.Start.Equal(time.Date(2026, time.January, 1, 0, 0, 0, 0, time.Local)) {
		t.Fatalf("ytd window start = %v err %v", win.Start, err)
	}

	win, err = resolveAnalyticsWindow("all", "", "", now)
	if err != nil || !win.Start.Equal(now.Add(-365*24*time.Hour)) {
		t.Fatalf("all window start = %v err %v", win.Start, err)
	}
	// The "all" window spans exactly 365x24h, but starting at 19:00
	// local it touches 366 local calendar days (the start date and
	// today). That is the window definition, not an off-by-one: totals
	// still cover exactly the retained 365 days.
	if n := len(localDaysInWindow(win)); n != 366 {
		t.Fatalf("all window covers %d local days, want 366", n)
	}

	win, err = resolveAnalyticsWindow("custom", "2026-11-24", "2026-11-25", now)
	if err != nil {
		t.Fatalf("custom: %v", err)
	}
	if !win.Start.Equal(time.Date(2026, 11, 24, 0, 0, 0, 0, time.Local)) ||
		!win.End.Equal(time.Date(2026, 11, 26, 0, 0, 0, 0, time.Local)) {
		t.Fatalf("custom window = [%v, %v), want [24 Nov, 26 Nov) local (end day inclusive)", win.Start, win.End)
	}

	for _, tc := range []struct{ name, r, s, e string }{
		{"unknown range", "banana", "", ""},
		{"custom missing end", "custom", "2026-11-24", ""},
		{"custom missing start", "custom", "", "2026-11-25"},
		{"custom invalid start", "custom", "2026-13-40", "2026-11-25"},
		{"custom invalid end", "custom", "2026-11-24", "kemarin"},
		{"custom end before start", "custom", "2026-11-25", "2026-11-24"},
	} {
		if _, err := resolveAnalyticsWindow(tc.r, tc.s, tc.e, now); err == nil {
			t.Fatalf("%s: want error, got none", tc.name)
		}
	}

	// A date-only custom range with equal start/end dates is a valid
	// one-day window (the end day is inclusive).
	win, err = resolveAnalyticsWindow("custom", "2026-11-25", "2026-11-25", now)
	if err != nil {
		t.Fatalf("custom same-day: %v", err)
	}
	if !win.Start.Equal(time.Date(2026, 11, 25, 0, 0, 0, 0, time.Local)) ||
		!win.End.Equal(time.Date(2026, 11, 26, 0, 0, 0, 0, time.Local)) {
		t.Fatalf("custom same-day window = [%v, %v), want [25 Nov, 26 Nov)", win.Start, win.End)
	}
}

// TestLocalDaysInWindowMidnightEnd (P2-12): the -1s step in
// localDaysInWindow applies only when End is exactly server-local
// midnight. Server local time is WIB here (as in the other tests).
// A UTC-midnight RFC3339 end is 07:00 WIB, so the end day is still
// covered — that is why whole-day selections must be sent date-only.
func TestLocalDaysInWindowMidnightEnd(t *testing.T) {
	now := time.Date(2026, 11, 27, 19, 0, 0, 0, time.Local)

	// Yesterday as picked by a UTC browser: 26 Nov 00:00Z .. 27 Nov 00:00Z.
	win, err := resolveAnalyticsWindow("custom", "2026-11-26T00:00:00Z", "2026-11-27T00:00:00Z", now)
	if err != nil {
		t.Fatalf("custom RFC3339: %v", err)
	}
	if days := localDaysInWindow(win); len(days) != 2 {
		t.Fatalf("RFC3339 UTC-midnight window covers %v, want [2026-11-26 2026-11-27]", days)
	}

	// The same selection sent date-only (what the frontend now does):
	// exactly one local day.
	win, err = resolveAnalyticsWindow("custom", "2026-11-26", "2026-11-26", now)
	if err != nil {
		t.Fatalf("custom date-only: %v", err)
	}
	if days := localDaysInWindow(win); len(days) != 1 || days[0] != "2026-11-26" {
		t.Fatalf("date-only window covers %v, want [2026-11-26]", days)
	}

	// Two whole days date-only: exactly two local days.
	win, err = resolveAnalyticsWindow("custom", "2026-11-25", "2026-11-26", now)
	if err != nil {
		t.Fatalf("custom date-only 2d: %v", err)
	}
	if days := localDaysInWindow(win); len(days) != 2 {
		t.Fatalf("date-only 2-day window covers %v, want 2 days", days)
	}
}

func TestAggregateUsageAnalyticsBuckets(t *testing.T) {
	now := time.Now()
	day0 := localMidnight(now)
	d1 := day0.AddDate(0, 0, -1)
	d7 := day0.AddDate(0, 0, -7)
	buckets := []usagehistory.Bucket{
		{Hour: d1.Add(10 * time.Hour).Unix(), Provider: "openai-compatible-nous", Model: "tencent/hy4-flash:free", Requests: 10, Failed: 3, InputTokens: 1000, OutputTokens: 100, CachedTokens: 600, TotalTokens: 1100},
		{Hour: d1.Add(11 * time.Hour).Unix(), Provider: "openai-compatible-nous", Model: "qwen/qwen4-max:free", Requests: 5, InputTokens: 500, OutputTokens: 50, CachedTokens: 100, TotalTokens: 550},
		{Hour: d7.Add(9 * time.Hour).Unix(), Provider: "nous", Model: "tencent/hy4-flash:free", Requests: 2, InputTokens: 200, OutputTokens: 20, TotalTokens: 220},
	}
	win := analyticsWindow{Range: "custom", Start: d7, End: day0.AddDate(0, 0, 1)}
	resp := aggregateUsageAnalytics(buckets, nil, win, nil, nil, 365)

	s := resp.Summary
	if s.TotalRequests != 17 || s.FailedRequests != 3 || s.PromptTokens != 1700 || s.CompletionTokens != 170 ||
		s.TotalTokens != 1870 || s.TotalCachedInputTokens != 700 || s.TotalCost != 0 {
		t.Fatalf("summary = %+v, want 17 req / 3 failed / 1700 in / 170 out / 1870 total / 700 cached / $0", s)
	}
	if s.UniqueModels != 2 || s.UniqueAccounts != 0 || s.UniqueApiKeys != 0 {
		t.Fatalf("uniques = models %d accounts %d keys %d, want 2/0/0", s.UniqueModels, s.UniqueAccounts, s.UniqueApiKeys)
	}
	if s.StandardRequests != 17 || s.FastRequests != 0 || s.FlexRequests != 0 || s.StandardCost != 0 {
		t.Fatalf("tier summary = %+v, want all-standard 17 req", s)
	}
	if !s.TotalCachedInputTokensComplete || s.Estimated || s.UnknownEvidence {
		t.Fatalf("summary flags = complete %v estimated %v unknown %v, want true/false/false", s.TotalCachedInputTokensComplete, s.Estimated, s.UnknownEvidence)
	}
	if s.FirstRequest != d7.Add(9*time.Hour).Format(time.RFC3339) || s.LastRequest != d1.Add(11*time.Hour).Format(time.RFC3339) {
		t.Fatalf("first/last = %q/%q, want %q/%q", s.FirstRequest, s.LastRequest,
			d7.Add(9*time.Hour).Format(time.RFC3339), d1.Add(11*time.Hour).Format(time.RFC3339))
	}

	// Daily trend covers every local day d7..today (8 days).
	if len(resp.DailyTrend) != 8 {
		t.Fatalf("daily_trend = %d days, want 8", len(resp.DailyTrend))
	}
	byDay := map[string]usageAnalyticsDailyPoint{}
	for _, p := range resp.DailyTrend {
		byDay[p.Date] = p
	}
	if byDay[localDay(d1)].Requests != 15 || byDay[localDay(d1)].TotalTokens() != 1650 {
		t.Fatalf("trend d1 = %+v, want 15 req / 1650 tokens", byDay[localDay(d1)])
	}
	if byDay[localDay(d7)].Requests != 2 {
		t.Fatalf("trend d7 = %+v, want 2 req", byDay[localDay(d7)])
	}
	if byDay[localDay(day0)].Requests != 0 {
		t.Fatalf("trend today = %+v, want 0 req", byDay[localDay(day0)])
	}

	// Daily by model uses short names.
	if len(resp.ModelNames) != 2 || resp.ModelNames[0] != "hy4-flash:free" || resp.ModelNames[1] != "qwen4-max:free" {
		t.Fatalf("model_names = %v, want [hy4-flash:free qwen4-max:free]", resp.ModelNames)
	}
	// Daily by model uses short names. Days are d7..today, so yesterday
	// (d1) is index 6.
	if resp.DailyByModel[6]["hy4-flash:free"] != int64(1100) || resp.DailyByModel[6]["qwen4-max:free"] != int64(550) {
		t.Fatalf("daily_by_model d1 = %v, want hy4 1100 / qwen 550", resp.DailyByModel[6])
	}

	// By model: token-desc, provider splits the same model id.
	if len(resp.ByModel) != 3 {
		t.Fatalf("by_model = %d rows, want 3", len(resp.ByModel))
	}
	if resp.ByModel[0].TotalTokens != 1100 || resp.ByModel[0].Model != "tencent/hy4-flash:free" || resp.ByModel[0].Provider != "openai-compatible-nous" {
		t.Fatalf("by_model[0] = %+v, want hy4 1100 (openai-compatible-nous)", resp.ByModel[0])
	}
	if resp.ByModel[1].TotalTokens != 550 || resp.ByModel[2].TotalTokens != 220 {
		t.Fatalf("by_model order = %+v, want 1100/550/220", resp.ByModel)
	}
	if resp.ByModel[0].Pct != 58.8 {
		t.Fatalf("by_model[0].pct = %v, want 58.8 (1100/1870)", resp.ByModel[0].Pct)
	}
	// Cached tokens ride along per model for the Model table cache sub-row.
	if resp.ByModel[0].CachedTokens != 600 || resp.ByModel[1].CachedTokens != 100 || resp.ByModel[2].CachedTokens != 0 {
		t.Fatalf("by_model cached = %d/%d/%d, want 600/100/0", resp.ByModel[0].CachedTokens, resp.ByModel[1].CachedTokens, resp.ByModel[2].CachedTokens)
	}

	// By provider is lowercased.
	if len(resp.ByProvider) != 2 || resp.ByProvider[0].Provider != "openai-compatible-nous" ||
		resp.ByProvider[0].TotalTokens != 1650 || resp.ByProvider[1].Provider != "nous" {
		t.Fatalf("by_provider = %+v, want openai-compatible-nous 1650 / nous 220", resp.ByProvider)
	}

	// By account / by API key are empty: no request-log rows.
	if len(resp.ByAccount) != 0 || len(resp.ByAPIKey) != 0 {
		t.Fatalf("by_account/by_api_key = %d/%d, want 0/0 without request logs", len(resp.ByAccount), len(resp.ByAPIKey))
	}

	// Tier convention: exactly one standard row.
	if len(resp.ByServiceTier) != 1 || resp.ByServiceTier[0].ServiceTier != "standard" ||
		resp.ByServiceTier[0].Requests != 17 || resp.ByServiceTier[0].TotalTokens != 1870 {
		t.Fatalf("by_service_tier = %+v, want one standard row 17 req / 1870 tokens", resp.ByServiceTier)
	}

	// Activity map: 365 local days, known day valued, today 0.
	if len(resp.ActivityMap) != 365 {
		t.Fatalf("activity_map = %d days, want 365", len(resp.ActivityMap))
	}
	if resp.ActivityMap[localDay(d1)] != 1650 || resp.ActivityMap[localDay(day0)] != 0 {
		t.Fatalf("activity_map d1/today = %d/%d, want 1650/0", resp.ActivityMap[localDay(d1)], resp.ActivityMap[localDay(day0)])
	}

	// Weekly pattern: SQL definition avg = total / distinct dates.
	weekday := map[string]usageAnalyticsWeekdayRow{}
	for _, w := range resp.WeeklyPattern {
		weekday[w.Day] = w
	}
	if len(resp.WeeklyPattern) != 7 {
		t.Fatalf("weekly_pattern = %d rows, want 7", len(resp.WeeklyPattern))
	}
	wdToday := d7.Weekday().String()[:3]
	if weekday[wdToday].TotalTokens != 220 || weekday[wdToday].AvgTokens != 220 {
		t.Fatalf("weekly %s = %+v, want total 220 avg 220 (1 date)", wdToday, weekday[wdToday])
	}
	wdD1 := d1.Weekday().String()[:3]
	if weekday[wdD1].TotalTokens != 1650 || weekday[wdD1].AvgTokens != 1650 {
		t.Fatalf("weekly %s = %+v, want total 1650 avg 1650 (1 date)", wdD1, weekday[wdD1])
	}
}

// TotalTokens is a convenience for the trend-point assertions.
func (p usageAnalyticsDailyPoint) TotalTokens() int64 {
	return p.PromptTokens + p.CompletionTokens
}

func testAnalyticsLogs(t *testing.T) ([]*usagehistory.RequestLog, []usagehistory.Bucket) {
	t.Helper()
	now := time.Now()
	day0 := localMidnight(now)
	ts1 := day0.Add(12 * time.Hour).UnixMilli()
	ts2 := day0.Add(13 * time.Hour).UnixMilli()
	logs := []*usagehistory.RequestLog{
		{ID: "r1", Timestamp: ts1, Status: 500, Provider: "nous", Model: "claude-sonnet-4", AuthID: "auth-1", ConnectionID: "c1",
			TokensIn: 1_000_000, TokensOut: 100_000, CacheRead: 200_000,
			APIKeyID: "fp-key-a", APIKeyName: "sk-…aaaa",
			UsageProvenance: "usage-record", UsageEvidence: "breakdown:complete"},
		{ID: "r2", Timestamp: ts2, Status: 200, Provider: "nous", Model: "claude-sonnet-4", AuthID: "auth-2", ConnectionID: "c2",
			TokensIn: 500_000, TokensOut: 50_000,
			APIKeyID: "fp-key-b", APIKeyName: "sk-…bbbb",
			UsageProvenance: "estimated", UsageEvidence: ""},
		{ID: "r3", Timestamp: ts2, Provider: "nous", Model: "tencent/hy4-flash:free", AuthID: "auth-1",
			TokensIn: 100, TokensOut: 10,
			APIKeyID: "fp-key-a", APIKeyName: "sk-…aaaa",
			UsageProvenance: "usage-record", UsageEvidence: `{"source":"estimated"}`},
	}
	buckets := []usagehistory.Bucket{
		// Matches r1+r2: uncached 1.3M, cache-read 0.2M, output 0.15M
		// -> 1.3*3.0 + 0.2*0.3 + 0.15*15.0 = 6.21.
		{Hour: day0.Add(12 * time.Hour).Unix(), Provider: "nous", Model: "claude-sonnet-4",
			Requests: 2, InputTokens: 1_500_000, OutputTokens: 150_000, CachedTokens: 200_000, TotalTokens: 1_650_000, CostUSD: 6.21},
		{Hour: day0.Add(13 * time.Hour).Unix(), Provider: "nous", Model: "tencent/hy4-flash:free",
			Requests: 1, InputTokens: 100, OutputTokens: 10, TotalTokens: 110},
	}
	return logs, buckets
}

func TestAggregateUsageAnalyticsRequestLogs(t *testing.T) {
	logs, buckets := testAnalyticsLogs(t)
	day0 := localMidnight(time.Now())
	win := analyticsWindow{Range: "custom", Start: day0, End: day0.AddDate(0, 0, 1)}
	names := map[string]string{"auth-1": "main", "auth-2": "second"}
	resp := aggregateUsageAnalytics(buckets, logs, win, nil, names, 365)

	s := resp.Summary
	if s.TotalRequests != 3 || s.PromptTokens != 1_500_100 || s.CompletionTokens != 150_010 ||
		s.TotalTokens != 1_650_110 || s.TotalCachedInputTokens != 200_000 || s.TotalCost != 6.21 {
		t.Fatalf("summary = %+v, want 3 req / 1500100 in / 150010 out / 1650110 total / 200000 cached / $6.21", s)
	}
	// Unfiltered mode counts failures from buckets (which carry none
	// here); the r1 log row's HTTP 500 does not leak in.
	if s.FailedRequests != 0 {
		t.Fatalf("unfiltered failed_requests = %d, want 0 (bucket mode)", s.FailedRequests)
	}
	if s.UniqueModels != 2 || s.UniqueAccounts != 2 || s.UniqueApiKeys != 2 {
		t.Fatalf("uniques = %d/%d/%d, want 2/2/2", s.UniqueModels, s.UniqueAccounts, s.UniqueApiKeys)
	}
	if !s.Estimated || !s.UnknownEvidence {
		t.Fatalf("estimated/unknown = %v/%v, want true/true", s.Estimated, s.UnknownEvidence)
	}

	if len(resp.ByAccount) != 2 || resp.ByAccount[0].Account != "main" ||
		resp.ByAccount[0].TotalTokens != 1_100_110 || resp.ByAccount[0].Requests != 2 ||
		!approxCost(resp.ByAccount[0].Cost, 3.96) {
		t.Fatalf("by_account = %+v, want main first: 2 req / 1100110 tokens / $3.96", resp.ByAccount)
	}
	if resp.ByAccount[1].Account != "second" || !approxCost(resp.ByAccount[1].Cost, 2.25) {
		t.Fatalf("by_account[1] = %+v, want second / $2.25", resp.ByAccount[1])
	}
	if len(resp.ByAPIKey) != 2 || resp.ByAPIKey[0].APIKeyID != "fp-key-a" ||
		resp.ByAPIKey[0].TotalTokens != 1_100_110 || resp.ByAPIKey[0].APIKeyName != "sk-…aaaa" {
		t.Fatalf("by_api_key = %+v, want fp-key-a first: 1100110 tokens", resp.ByAPIKey)
	}
	if resp.ByAPIKey[1].APIKeyID != "fp-key-b" || !approxCost(resp.ByAPIKey[1].Cost, 2.25) {
		t.Fatalf("by_api_key[1] = %+v, want fp-key-b / $2.25", resp.ByAPIKey[1])
	}
}

func TestAggregateUsageAnalyticsAPIKeyFilter(t *testing.T) {
	logs, buckets := testAnalyticsLogs(t)
	day0 := localMidnight(time.Now())
	win := analyticsWindow{Range: "custom", Start: day0, End: day0.AddDate(0, 0, 1)}
	names := map[string]string{"auth-1": "main", "auth-2": "second"}
	resp := aggregateUsageAnalytics(buckets, logs, win, []string{"fp-key-a"}, names, 365)

	s := resp.Summary
	// Only r1+r3 (key fp-key-a): cost recomputed from rows (3.96 + 0).
	if s.TotalRequests != 2 || s.PromptTokens != 1_000_100 || s.CompletionTokens != 100_010 ||
		s.TotalTokens != 1_100_110 || !approxCost(s.TotalCost, 3.96) || s.TotalCachedInputTokens != 200_000 {
		t.Fatalf("filtered summary = %+v, want 2 req / 1000100 in / 100010 out / 1100110 total / $3.96 / 200000 cached", s)
	}
	// Key-filtered mode counts failures from log rows: r1 has HTTP 500.
	if s.FailedRequests != 1 {
		t.Fatalf("filtered failed_requests = %d, want 1 (r1 status 500)", s.FailedRequests)
	}
	if s.UniqueModels != 2 || s.UniqueAccounts != 1 || s.UniqueApiKeys != 1 {
		t.Fatalf("filtered uniques = %d/%d/%d, want 2/1/1", s.UniqueModels, s.UniqueAccounts, s.UniqueApiKeys)
	}
	if !s.Estimated || s.UnknownEvidence {
		t.Fatalf("filtered estimated/unknown = %v/%v, want true/false (only r3 evidence is estimated, none empty)", s.Estimated, s.UnknownEvidence)
	}
	if len(resp.ByAccount) != 1 || resp.ByAccount[0].Account != "main" {
		t.Fatalf("filtered by_account = %+v, want only main", resp.ByAccount)
	}
	if len(resp.ByAPIKey) != 1 || resp.ByAPIKey[0].APIKeyID != "fp-key-a" {
		t.Fatalf("filtered by_api_key = %+v, want only fp-key-a", resp.ByAPIKey)
	}
	if len(resp.ByModel) != 2 || resp.ByModel[0].Model != "claude-sonnet-4" || resp.ByModel[0].TotalTokens != 1_100_000 {
		t.Fatalf("filtered by_model = %+v, want claude 1100000 first", resp.ByModel)
	}
	if len(resp.ByProvider) != 1 || resp.ByProvider[0].TotalTokens != 1_100_110 {
		t.Fatalf("filtered by_provider = %+v, want nous 1100110", resp.ByProvider)
	}
	if len(resp.DailyTrend) != 1 || resp.DailyTrend[0].Requests != 2 {
		t.Fatalf("filtered daily_trend = %+v, want 1 day / 2 req", resp.DailyTrend)
	}
	// Activity map ignores the key filter (buckets, 365 days).
	if resp.ActivityMap[localDay(day0)] != 1_650_110 {
		t.Fatalf("activity_map today = %d, want 1650110 (unfiltered buckets)", resp.ActivityMap[localDay(day0)])
	}
}

func TestAggregateUsageAnalyticsWeeklyPatternAveragesOverDates(t *testing.T) {
	now := time.Now()
	day0 := localMidnight(now)
	d7 := day0.AddDate(0, 0, -7)
	d14 := day0.AddDate(0, 0, -14)
	buckets := []usagehistory.Bucket{
		{Hour: d7.Add(9 * time.Hour).Unix(), Provider: "nous", Model: "m", Requests: 1, InputTokens: 100, OutputTokens: 0, TotalTokens: 100},
		{Hour: d14.Add(9 * time.Hour).Unix(), Provider: "nous", Model: "m", Requests: 1, InputTokens: 300, OutputTokens: 0, TotalTokens: 300},
	}
	win := analyticsWindow{Range: "custom", Start: d14, End: day0.AddDate(0, 0, 1)}
	resp := aggregateUsageAnalytics(buckets, nil, win, nil, nil, 365)
	wd := d7.Weekday().String()[:3]
	var found *usageAnalyticsWeekdayRow
	for i := range resp.WeeklyPattern {
		if resp.WeeklyPattern[i].Day == wd {
			found = &resp.WeeklyPattern[i]
		}
	}
	if found == nil {
		t.Fatalf("weekly pattern has no %s row: %+v", wd, resp.WeeklyPattern)
	}
	// SQL definition: avg = (100+300) / 2 distinct dates = 200 (not /2 requests:
	// same here by construction, but the denominator is dates).
	if found.TotalTokens != 400 || found.AvgTokens != 200 {
		t.Fatalf("weekly %s = %+v, want total 400 avg 200 (2 dates)", wd, *found)
	}
}

func TestGetUsageAnalyticsHTTP(t *testing.T) {
	store := withAnalyticsStore(t)
	hour := time.Now().UTC().Truncate(time.Hour)
	store.Add(usagehistory.Sample{
		Timestamp: hour, Provider: "nous", Model: "tencent/hy4-flash:free",
		UncachedInput: 100, OutputTokens: 10, TotalTokens: 110,
	})

	rec := getUsageAnalytics(t, "?range=7d")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 body=%s", rec.Code, rec.Body.String())
	}
	payload := decodeUsageAnalytics(t, rec)
	if payload.Summary.TotalRequests != 1 || payload.Summary.TotalTokens != 110 {
		t.Fatalf("summary = %+v, want 1 req / 110 tokens", payload.Summary)
	}
	if payload.Range != "7d" || payload.RetentionDays != 365 || !payload.Enabled {
		t.Fatalf("meta = range %q retention %d enabled %v, want 7d/365/true", payload.Range, payload.RetentionDays, payload.Enabled)
	}
	if len(payload.ActivityMap) != 365 {
		t.Fatalf("activity_map = %d days, want 365", len(payload.ActivityMap))
	}
	if !strings.Contains(payload.Summary.FirstRequest, "T") {
		t.Fatalf("first_request = %q, want RFC3339", payload.Summary.FirstRequest)
	}

	for _, q := range []string{"?range=nope", "?range=custom&startDate=2026-13-40&endDate=2026-11-27", "?range=custom&startDate=2026-11-24"} {
		rec := getUsageAnalytics(t, q)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("query %s: status = %d, want 400 body=%s", q, rec.Code, rec.Body.String())
		}
	}

	// The 60s cache: an identical second call returns the identical body.
	rec1 := getUsageAnalytics(t, "?range=30d")
	rec2 := getUsageAnalytics(t, "?range=30d")
	if rec1.Body.String() != rec2.Body.String() {
		t.Fatal("cached second response differs from the first")
	}
}

func TestGetUsageAnalyticsDisabled(t *testing.T) {
	clearUsageAnalyticsCache()
	previous := usagehistory.Global()
	usagehistory.SetGlobal(nil)
	t.Cleanup(func() { usagehistory.SetGlobal(previous) })

	rec := getUsageAnalytics(t, "?range=7d")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 body=%s", rec.Code, rec.Body.String())
	}
	payload := decodeUsageAnalytics(t, rec)
	if payload.Enabled || len(payload.ByModel) != 0 || len(payload.DailyTrend) != 0 {
		t.Fatalf("disabled payload = %+v, want enabled=false with empty arrays", payload)
	}
	if len(payload.ActivityMap) != 0 {
		t.Fatalf("disabled activity_map = %d entries, want 0", len(payload.ActivityMap))
	}
}

func TestGetUsageRequestsByProviderDateHTTP(t *testing.T) {
	store := withAnalyticsStore(t)
	day0 := localMidnight(time.Now())
	d1 := day0.AddDate(0, 0, -1)
	store.Add(usagehistory.Sample{
		Timestamp: d1.Add(10 * time.Hour), Provider: "OpenAI-Compatible-Nous", Model: "tencent/hy4-flash:free",
		UncachedInput: 100, OutputTokens: 10, TotalTokens: 110,
	})
	store.Add(usagehistory.Sample{
		Timestamp: d1.Add(11 * time.Hour), Provider: "nous", Model: "qwen/qwen4-max:free",
		UncachedInput: 200, OutputTokens: 20, TotalTokens: 220,
	})
	store.Add(usagehistory.Sample{
		Timestamp: day0.Add(9 * time.Hour), Provider: "nous", Model: "tencent/hy4-flash:free",
		UncachedInput: 50, OutputTokens: 5, TotalTokens: 55,
	})

	rec := getProviderDate(t, "?range=7d")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 body=%s", rec.Code, rec.Body.String())
	}
	payload := decodeProviderDate(t, rec)
	if len(payload.Rows) != 3 {
		t.Fatalf("rows = %+v, want 3 (2 days x providers)", payload.Rows)
	}
	// Date desc, then requests desc. Today first.
	if payload.Rows[0].Date != localDay(day0) || payload.Rows[0].Provider != "nous" || payload.Rows[0].Requests != 1 {
		t.Fatalf("rows[0] = %+v, want today/nous/1 req", payload.Rows[0])
	}
	// Yesterday: 1 req each; provider asc breaks the tie.
	if payload.Rows[1].Date != localDay(d1) || payload.Rows[1].Provider != "nous" ||
		payload.Rows[2].Provider != "openai-compatible-nous" {
		t.Fatalf("rows[1..2] = %+v, want yesterday nous then openai-compatible-nous (lowercased)", payload.Rows[1:])
	}
	if payload.Rows[2].TotalTokens != 110 || payload.Rows[2].PromptTokens != 100 {
		t.Fatalf("rows[2] = %+v, want 110 total / 100 prompt", payload.Rows[2])
	}

	// ?date= replaces the range: only today's row.
	rec = getProviderDate(t, "?date="+localDay(day0))
	payload = decodeProviderDate(t, rec)
	if len(payload.Rows) != 1 || payload.Rows[0].Date != localDay(day0) {
		t.Fatalf("date filter rows = %+v, want only today", payload.Rows)
	}

	// Custom range with dates follows the page range (yesterday only).
	rec = getProviderDate(t, "?range=custom&startDate="+localDay(d1)+"&endDate="+localDay(d1))
	if rec.Code != http.StatusOK {
		t.Fatalf("custom range status = %d, want 200 body=%s", rec.Code, rec.Body.String())
	}
	payload = decodeProviderDate(t, rec)
	if len(payload.Rows) != 2 {
		t.Fatalf("custom range rows = %+v, want 2 (yesterday only)", payload.Rows)
	}

	for _, q := range []string{"?range=nope", "?date=not-a-date", "?date=2026-13-01", "?range=custom"} {
		rec := getProviderDate(t, q)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("query %s: status = %d, want 400 body=%s", q, rec.Code, rec.Body.String())
		}
	}
}

func TestAggregateProviderDateRowsOrdering(t *testing.T) {
	now := time.Now()
	day0 := localMidnight(now)
	d1 := day0.AddDate(0, 0, -1)
	buckets := []usagehistory.Bucket{
		{Hour: d1.Add(10 * time.Hour).Unix(), Provider: "b-prov", Model: "m", Requests: 5, InputTokens: 50, TotalTokens: 50},
		{Hour: d1.Add(11 * time.Hour).Unix(), Provider: "a-prov", Model: "m", Requests: 9, InputTokens: 90, TotalTokens: 90},
		{Hour: day0.Add(9 * time.Hour).Unix(), Provider: "a-prov", Model: "m", Requests: 1, InputTokens: 10, TotalTokens: 10},
	}
	win := analyticsWindow{Range: "custom", Start: d1, End: day0.AddDate(0, 0, 1)}
	rows := aggregateProviderDateRows(buckets, win)
	if len(rows) != 3 || rows[0].Date != localDay(day0) ||
		rows[1].Provider != "a-prov" || rows[1].Requests != 9 ||
		rows[2].Provider != "b-prov" || rows[2].Requests != 5 {
		t.Fatalf("rows = %+v, want date desc then requests desc", rows)
	}
}
