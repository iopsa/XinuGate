// Usage-analytics management endpoints (Tahap 2 of the Omniroute Overview
// rebuild): GET /v0/management/usage-analytics and
// GET /v0/management/usage-requests-by-provider-date.
//
// The shape mirrors Omniroute's GET /api/usage/analytics and
// GET /api/usage/requests-by-provider-date, with field names in the
// snake_case convention already used by GET /usage-history.
//
// Timezone (user decision, Tahap 0 no. 2, 27 Nov 2026): every daily
// aggregation uses the SERVER LOCAL time (time.Local), never a hardcoded
// "Asia/Jakarta" and never UTC. Serper's local zone currently IS
// Asia/Jakarta (WIB), so behaviour today matches the existing WIB
// dashboard, but the code stays correct if the server zone ever changes.
// One definition of "day" is used everywhere in this file; mixing UTC and
// local days gave different daily totals (24 Nov: 1.132 req UTC vs 1.505
// req WIB), so do not reintroduce UTC day bucketing here.
//
// Data sources:
//   - usage_history hour buckets (via Store.Snapshot, so the numbers agree
//     with GET /usage-history) feed summary/dailyTrend/dailyByModel/
//     byModel/byProvider/byServiceTier/activityMap/weeklyPattern.
//   - request_logs feed byAccount/byApiKey, the evidence flags
//     (estimated/unknownEvidence) and uniqueAccounts/uniqueApiKeys.
//     They only exist since 27 Nov 2026 ~10:39 WIB, so those dimensions
//     are empty for older windows.
//   - When apiKeyIds is set, ALL aggregation comes from request_logs only
//     (buckets carry no key dimension), except activityMap, which — like
//     Omniroute's heatmap, which reads usage_history directly — always
//     comes from buckets for the last 365 local days and ignores both the
//     range and the key filter.
//
// Documented conventions (not measurements):
//   - Service tier: XinuGate has no service_tier anywhere, so every
//     request counts as "standard" (Omniroute's own default for an empty
//     tier). byServiceTier is therefore always exactly one standard row;
//     fast/flex requests and costs are 0.
//   - Fallback fields are NOT returned at all: XinuGate has no call_logs
//     per upstream attempt, so a fallback rate cannot be computed honestly.
//   - weeklyPattern.avgTokens = totalTokens / number of distinct local
//     dates that have at least one source row for that weekday (the SQL
//     definition from Omniroute's getWeeklyPatternRows). The legacy JS
//     definition (total/requests) differs; Busiest Day is the weekday with
//     the largest avgTokens under the SQL definition.
//   - Cost for request-log rows is recomputed per row via
//     RequestLog.EstimatedCost, which mirrors Store.Add exactly
//     (uncached = tokens_in - cache_read - cache_creation).
package management

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"xinugate/internal/usagehistory"
)

// ---------------------------------------------------------------------------
// Response shapes (snake_case, mirroring /usage-history).
// ---------------------------------------------------------------------------

type usageAnalyticsSummary struct {
	TotalRequests int64 `json:"total_requests"`
	// FailedRequests feeds the retained Success Rate KPI. Bucket mode
	// sums Bucket.Failed (executor-reported failures); key-filtered
	// mode counts request-log rows with HTTP status >= 400 (the only
	// failure signal a log row carries) — the two definitions can differ
	// by a row or two, exactly like the bucket-vs-log totals.
	FailedRequests                 int64   `json:"failed_requests"`
	PromptTokens                   int64   `json:"prompt_tokens"`
	CompletionTokens               int64   `json:"completion_tokens"`
	TotalTokens                    int64   `json:"total_tokens"`
	TotalCost                      float64 `json:"total_cost"`
	UniqueModels                   int     `json:"unique_models"`
	UniqueAccounts                 int     `json:"unique_accounts"`
	UniqueApiKeys                  int     `json:"unique_api_keys"`
	Estimated                      bool    `json:"estimated"`
	UnknownEvidence                bool    `json:"unknown_evidence"`
	TotalCachedInputTokens         int64   `json:"total_cached_input_tokens"`
	TotalCachedInputTokensComplete bool    `json:"total_cached_input_tokens_complete"`
	FirstRequest                   string  `json:"first_request"`
	LastRequest                    string  `json:"last_request"`
	FastRequests                   int64   `json:"fast_requests"`
	StandardRequests               int64   `json:"standard_requests"`
	FlexRequests                   int64   `json:"flex_requests"`
	FastCost                       float64 `json:"fast_cost"`
	StandardCost                   float64 `json:"standard_cost"`
	FlexCost                       float64 `json:"flex_cost"`
	FlexSavings                    float64 `json:"flex_savings"`
	FlexUsageSavingsTokens         int64   `json:"flex_usage_savings_tokens"`
	FastRequestSharePct            float64 `json:"fast_request_share_pct"`
}

type usageAnalyticsDailyPoint struct {
	Date             string  `json:"date"`
	Requests         int64   `json:"requests"`
	PromptTokens     int64   `json:"prompt_tokens"`
	CompletionTokens int64   `json:"completion_tokens"`
	Cost             float64 `json:"cost"`
}

type usageAnalyticsModelRow struct {
	Model            string `json:"model"`
	Provider         string `json:"provider"`
	Requests         int64  `json:"requests"`
	PromptTokens     int64  `json:"prompt_tokens"`
	CompletionTokens int64  `json:"completion_tokens"`
	TotalTokens      int64  `json:"total_tokens"`
	// CachedTokens renders the cache sub-row under the Input column of
	// the Model Breakdown table. It is the bucket cached_tokens (or the
	// request-log cache_read in key-filtered mode), already accumulated
	// for the summary — no extra query.
	CachedTokens int64   `json:"cached_tokens"`
	Cost         float64 `json:"cost"`
	Pct          float64 `json:"pct"`
}

type usageAnalyticsAccountRow struct {
	Account     string  `json:"account"`
	TotalTokens int64   `json:"total_tokens"`
	Requests    int64   `json:"requests"`
	Cost        float64 `json:"cost"`
}

type usageAnalyticsProviderRow struct {
	Provider         string  `json:"provider"`
	Requests         int64   `json:"requests"`
	PromptTokens     int64   `json:"prompt_tokens"`
	CompletionTokens int64   `json:"completion_tokens"`
	TotalTokens      int64   `json:"total_tokens"`
	Cost             float64 `json:"cost"`
}

type usageAnalyticsAPIKeyRow struct {
	APIKey           string  `json:"api_key"`
	APIKeyID         string  `json:"api_key_id"`
	APIKeyName       string  `json:"api_key_name"`
	Requests         int64   `json:"requests"`
	PromptTokens     int64   `json:"prompt_tokens"`
	CompletionTokens int64   `json:"completion_tokens"`
	TotalTokens      int64   `json:"total_tokens"`
	Cost             float64 `json:"cost"`
}

type usageAnalyticsTierRow struct {
	ServiceTier        string  `json:"service_tier"`
	Requests           int64   `json:"requests"`
	TotalTokens        int64   `json:"total_tokens"`
	Cost               float64 `json:"cost"`
	Savings            float64 `json:"savings"`
	UsageSavingsTokens int64   `json:"usage_savings_tokens"`
}

type usageAnalyticsWeekdayRow struct {
	Day         string  `json:"day"`
	AvgTokens   float64 `json:"avg_tokens"`
	TotalTokens int64   `json:"total_tokens"`
}

type usageAnalyticsResponse struct {
	Enabled       bool                       `json:"enabled"`
	Range         string                     `json:"range"`
	RetentionDays int                        `json:"retention_days"`
	Summary       usageAnalyticsSummary      `json:"summary"`
	DailyTrend    []usageAnalyticsDailyPoint `json:"daily_trend"`
	// DailyByModel entries are {"date": "YYYY-MM-DD", "<short model>": tokens}.
	DailyByModel  []map[string]any            `json:"daily_by_model"`
	ModelNames    []string                    `json:"model_names"`
	ByModel       []usageAnalyticsModelRow    `json:"by_model"`
	ByAccount     []usageAnalyticsAccountRow  `json:"by_account"`
	ByProvider    []usageAnalyticsProviderRow `json:"by_provider"`
	ByAPIKey      []usageAnalyticsAPIKeyRow   `json:"by_api_key"`
	ByServiceTier []usageAnalyticsTierRow     `json:"by_service_tier"`
	// ActivityMap always covers the last 365 local days, ignoring the
	// range filter; days without data are present with 0.
	ActivityMap   map[string]int64           `json:"activity_map"`
	WeeklyPattern []usageAnalyticsWeekdayRow `json:"weekly_pattern"`
}

type usageProviderDateRow struct {
	Date             string `json:"date"`
	Provider         string `json:"provider"`
	Requests         int64  `json:"requests"`
	PromptTokens     int64  `json:"prompt_tokens"`
	CompletionTokens int64  `json:"completion_tokens"`
	TotalTokens      int64  `json:"total_tokens"`
}

type usageRequestsByProviderDateResponse struct {
	Rows []usageProviderDateRow `json:"rows"`
}

// ---------------------------------------------------------------------------
// Range windows. All instants are compared as Unix seconds; all calendar
// days are local days (time.Local).
// ---------------------------------------------------------------------------

// analyticsWindow is a half-open [Start, End) instant window.
type analyticsWindow struct {
	Range string
	Start time.Time
	End   time.Time
}

// resolveAnalyticsWindow parses ?range= (1d|7d|30d|90d|ytd|all|custom,
// default 30d when empty) plus ?startDate=/?endDate= for custom.
// Relative ranges mirror GET /usage-history exactly: the cutoff is the
// current UTC hour minus the window, so totals for 1d/7d/30d/90d agree
// with /usage-history for the same period. "all" is capped at 365 days
// (the store retention). Custom dates are ISO dates (YYYY-MM-DD) in
// local time; a full RFC3339 timestamp is also accepted. For a date-only
// endDate the whole end day is included.
func resolveAnalyticsWindow(rangeRaw, startDateRaw, endDateRaw string, now time.Time) (analyticsWindow, error) {
	r := strings.ToLower(strings.TrimSpace(rangeRaw))
	if r == "" {
		r = "30d"
	}
	end := now
	switch r {
	case "1d", "7d", "30d", "90d":
		days := map[string]int{"1d": 1, "7d": 7, "30d": 30, "90d": 90}[r]
		start := now.UTC().Truncate(time.Hour).Add(-time.Duration(days) * 24 * time.Hour)
		return analyticsWindow{Range: r, Start: start, End: end}, nil
	case "ytd":
		start := time.Date(now.Year(), time.January, 1, 0, 0, 0, 0, time.Local)
		return analyticsWindow{Range: r, Start: start, End: end}, nil
	case "all":
		start := now.Add(-365 * 24 * time.Hour)
		return analyticsWindow{Range: r, Start: start, End: end}, nil
	case "custom":
		if strings.TrimSpace(startDateRaw) == "" || strings.TrimSpace(endDateRaw) == "" {
			return analyticsWindow{}, fmt.Errorf("custom range requires startDate and endDate")
		}
		start, _, err := parseAnalyticsDate(startDateRaw)
		if err != nil {
			return analyticsWindow{}, fmt.Errorf("invalid startDate: %v", err)
		}
		endDate, endIsDateOnly, err := parseAnalyticsDate(endDateRaw)
		if err != nil {
			return analyticsWindow{}, fmt.Errorf("invalid endDate: %v", err)
		}
		if endIsDateOnly {
			endDate = endDate.AddDate(0, 0, 1)
		}
		if !endDate.After(start) {
			return analyticsWindow{}, fmt.Errorf("endDate must be after startDate")
		}
		return analyticsWindow{Range: r, Start: start, End: endDate}, nil
	default:
		return analyticsWindow{}, fmt.Errorf("unknown range %q: want 1d, 7d, 30d, 90d, ytd, all or custom", rangeRaw)
	}
}

// parseAnalyticsDate parses an ISO date (YYYY-MM-DD, local midnight) or a
// full RFC3339 timestamp. It reports whether the input was date-only, so
// callers can treat a date-only end as inclusive of the whole day.
func parseAnalyticsDate(raw string) (t time.Time, dateOnly bool, err error) {
	s := strings.TrimSpace(raw)
	if d, errParse := time.ParseInLocation("2006-01-02", s, time.Local); errParse == nil {
		return d, true, nil
	}
	if ts, errParse := time.Parse(time.RFC3339, s); errParse == nil {
		return ts, false, nil
	}
	return time.Time{}, false, fmt.Errorf("want YYYY-MM-DD or RFC3339, got %q", raw)
}

// parseAPIKeyIDs splits the comma-separated ?apiKeyIds= parameter, dropping
// blanks and duplicates (order preserved).
func parseAPIKeyIDs(raw string) []string {
	var out []string
	seen := make(map[string]struct{})
	for _, part := range strings.Split(raw, ",") {
		id := strings.TrimSpace(part)
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	return out
}

// shortModelName is the model id after the last slash
// (tencent/hy4-flash:free -> hy4-flash:free), as Omniroute does for its
// per-model series. Two different full ids can collide on the short name;
// the collision is kept, matching Omniroute.
func shortModelName(model string) string {
	if idx := strings.LastIndex(model, "/"); idx >= 0 {
		return model[idx+1:]
	}
	return model
}

func localDay(t time.Time) string {
	return t.In(time.Local).Format("2006-01-02")
}

func round1(v float64) float64 { return math.Round(v*10) / 10 }
func round2(v float64) float64 { return math.Round(v*100) / 100 }

// ---------------------------------------------------------------------------
// Aggregation core. Pure over the two sources so it is unit-testable
// without a store; the handlers only fetch buckets + request-log rows.
// ---------------------------------------------------------------------------

type analyticsAccum struct {
	Requests   int64
	Prompt     int64
	Completion int64
	Total      int64
	Cost       float64
	Cached     int64
}

func (a *analyticsAccum) add(requests, prompt, completion, total int64, cost float64, cached int64) {
	a.Requests += requests
	a.Prompt += prompt
	a.Completion += completion
	a.Total += total
	a.Cost += cost
	a.Cached += cached
}

// localMidnight returns the local midnight starting the calendar day t
// falls on. (time.Truncate(24h) must not be used here: it truncates to a
// UTC day boundary, which is 07:00 local in WIB.)
func localMidnight(t time.Time) time.Time {
	l := t.In(time.Local)
	return time.Date(l.Year(), l.Month(), l.Day(), 0, 0, 0, 0, time.Local)
}

// localDaysInWindow lists every local calendar day overlapped by the
// window, ascending. A relative window ending "now" ends on today; a
// custom window ending at local midnight ends on the previous day.
//
// The one-day step back applies ONLY when End is exactly server-local
// midnight: that is the date-only custom path (end day inclusive, +1 day
// in resolveAnalyticsWindow). An RFC3339 end that is midnight in some
// other zone is 07:00 local in WIB, not midnight, so it keeps its own
// day — callers that mean whole days must send date-only values (see
// customRangeQueryDates in web/src/features/usage/analyticsView.ts).
func localDaysInWindow(win analyticsWindow) []string {
	first := localMidnight(win.Start)
	end := win.End
	if end.Equal(localMidnight(end)) {
		end = end.Add(-time.Second)
	}
	last := localMidnight(end)
	var days []string
	for d := first; !d.After(last); d = d.AddDate(0, 0, 1) {
		days = append(days, d.Format("2006-01-02"))
	}
	return days
}

// aggregateUsageAnalytics builds the full analytics payload. buckets are
// the store snapshot; logs are the request-log rows in the window
// (unfiltered by key); accountNames maps AuthID -> display name (as
// resolved by requestLogAccountNames). When apiKeyIDs is non-empty, every
// section except activityMap is computed from the key-matching request-log
// rows only.
func aggregateUsageAnalytics(buckets []usagehistory.Bucket, logs []*usagehistory.RequestLog, win analyticsWindow, apiKeyIDs []string, accountNames map[string]string, retentionDays int) usageAnalyticsResponse {
	keyFiltered := len(apiKeyIDs) > 0
	keySet := make(map[string]struct{}, len(apiKeyIDs))
	for _, id := range apiKeyIDs {
		keySet[id] = struct{}{}
	}

	startUnix := win.Start.Unix()
	endUnix := win.End.Unix()
	startMs := win.Start.UnixMilli()
	endMs := win.End.UnixMilli()

	// Buckets inside the window.
	var winBuckets []usagehistory.Bucket
	for _, b := range buckets {
		if b.Hour >= startUnix && b.Hour < endUnix {
			winBuckets = append(winBuckets, b)
		}
	}
	// Request-log rows inside the window, and the key-matching subset.
	var winLogs []*usagehistory.RequestLog
	var keyLogs []*usagehistory.RequestLog
	for _, row := range logs {
		if row == nil || row.Timestamp < startMs || row.Timestamp >= endMs {
			continue
		}
		winLogs = append(winLogs, row)
		if keyFiltered {
			if _, ok := keySet[row.APIKeyID]; ok {
				keyLogs = append(keyLogs, row)
			}
		}
	}
	dimLogs := winLogs
	if keyFiltered {
		dimLogs = keyLogs
	}

	resp := usageAnalyticsResponse{
		Enabled:       true,
		Range:         win.Range,
		RetentionDays: retentionDays,
		DailyTrend:    []usageAnalyticsDailyPoint{},
		DailyByModel:  []map[string]any{},
		ModelNames:    []string{},
		ByModel:       []usageAnalyticsModelRow{},
		ByAccount:     []usageAnalyticsAccountRow{},
		ByProvider:    []usageAnalyticsProviderRow{},
		ByAPIKey:      []usageAnalyticsAPIKeyRow{},
		ByServiceTier: []usageAnalyticsTierRow{},
		ActivityMap:   make(map[string]int64),
		WeeklyPattern: []usageAnalyticsWeekdayRow{},
	}

	// ---- summary + per-model/per-provider/daily accumulators ----
	var totals analyticsAccum
	modelSet := make(map[string]struct{})
	modelAccum := make(map[string]*analyticsAccum)
	modelProvider := make(map[string]string)
	providerAccum := make(map[string]*analyticsAccum)
	dayAccum := make(map[string]*analyticsAccum)
	dayModelAccum := make(map[string]map[string]int64)
	weekdayTotal := make(map[time.Weekday]int64)
	weekdayDates := make(map[time.Weekday]map[string]struct{})
	var firstReq, lastReq time.Time

	addRow := func(day string, weekday time.Weekday, provider, model string, requests, prompt, completion, total int64, cost float64, cached int64) {
		totals.add(requests, prompt, completion, total, cost, cached)
		modelSet[model] = struct{}{}
		mk := provider + "\x00" + model
		ma, ok := modelAccum[mk]
		if !ok {
			ma = &analyticsAccum{}
			modelAccum[mk] = ma
			modelProvider[mk] = provider
		}
		ma.add(requests, prompt, completion, total, cost, cached)
		pk := strings.ToLower(provider)
		pa, ok := providerAccum[pk]
		if !ok {
			pa = &analyticsAccum{}
			providerAccum[pk] = pa
		}
		pa.add(requests, prompt, completion, total, cost, cached)
		da, ok := dayAccum[day]
		if !ok {
			da = &analyticsAccum{}
			dayAccum[day] = da
		}
		da.add(requests, prompt, completion, total, cost, cached)
		short := shortModelName(model)
		dm, ok := dayModelAccum[day]
		if !ok {
			dm = make(map[string]int64)
			dayModelAccum[day] = dm
		}
		dm[short] += total
		weekdayTotal[weekday] += total
		dates, ok := weekdayDates[weekday]
		if !ok {
			dates = make(map[string]struct{})
			weekdayDates[weekday] = dates
		}
		dates[day] = struct{}{}
	}

	// Failed requests, accumulated outside addRow: the two sources carry
	// different failure signals (see FailedRequests on the summary).
	var failed int64

	if keyFiltered {
		for _, row := range keyLogs {
			ts := time.UnixMilli(row.Timestamp).In(time.Local)
			addRow(localDay(ts), ts.Weekday(), row.Provider, row.Model, 1, row.TokensIn, row.TokensOut, row.TokensIn+row.TokensOut, row.EstimatedCost(), row.CacheRead)
			if row.Status >= 400 {
				failed++
			}
			if firstReq.IsZero() || ts.Before(firstReq) {
				firstReq = ts
			}
			if lastReq.IsZero() || ts.After(lastReq) {
				lastReq = ts
			}
		}
	} else {
		for _, b := range winBuckets {
			ts := time.Unix(b.Hour, 0).In(time.Local)
			addRow(localDay(ts), ts.Weekday(), b.Provider, b.Model, b.Requests, b.InputTokens, b.OutputTokens, b.TotalTokens, b.CostUSD, b.CachedTokens)
			failed += b.Failed
			if firstReq.IsZero() || ts.Before(firstReq) {
				firstReq = ts
			}
			if lastReq.IsZero() || ts.After(lastReq) {
				lastReq = ts
			}
		}
	}

	// ---- evidence flags + unique accounts/keys (from request logs) ----
	estimated := false
	unknownEvidence := false
	accountSet := make(map[string]struct{})
	apiKeySet := make(map[string]struct{})
	for _, row := range dimLogs {
		if row.UsageProvenance == "estimated" ||
			strings.Contains(row.UsageEvidence, `"source":"estimated"`) ||
			strings.Contains(row.UsageEvidence, `"source": "estimated"`) {
			estimated = true
		}
		if strings.TrimSpace(row.UsageEvidence) == "" {
			unknownEvidence = true
		}
		if key := strings.TrimSpace(row.AuthID); key != "" {
			accountSet[key] = struct{}{}
		} else if key := strings.TrimSpace(row.ConnectionID); key != "" {
			accountSet[key] = struct{}{}
		}
		if key := strings.TrimSpace(row.APIKeyID); key != "" {
			apiKeySet[key] = struct{}{}
		} else if key := strings.TrimSpace(row.APIKeyName); key != "" {
			apiKeySet[key] = struct{}{}
		}
	}

	summary := usageAnalyticsSummary{
		TotalRequests:                  totals.Requests,
		FailedRequests:                 failed,
		PromptTokens:                   totals.Prompt,
		CompletionTokens:               totals.Completion,
		TotalTokens:                    totals.Total,
		TotalCost:                      totals.Cost,
		UniqueModels:                   len(modelSet),
		UniqueAccounts:                 len(accountSet),
		UniqueApiKeys:                  len(apiKeySet),
		Estimated:                      estimated,
		UnknownEvidence:                unknownEvidence,
		TotalCachedInputTokens:         totals.Cached,
		TotalCachedInputTokensComplete: true, // bucket cached_tokens and request-log cache_read are always populated (never NULL).
		FastRequests:                   0,    // no service_tier in XinuGate: everything is standard (see package comment).
		StandardRequests:               totals.Requests,
		FlexRequests:                   0,
		FastCost:                       0,
		StandardCost:                   totals.Cost,
		FlexCost:                       0,
		FlexSavings:                    0,
		FlexUsageSavingsTokens:         0,
		FastRequestSharePct:            0,
	}
	if !firstReq.IsZero() {
		summary.FirstRequest = firstReq.Format(time.RFC3339)
	}
	if !lastReq.IsZero() {
		summary.LastRequest = lastReq.Format(time.RFC3339)
	}
	resp.Summary = summary

	// ---- daily trend + daily by model (every local day in the window) ----
	shortSet := make(map[string]struct{})
	for _, dm := range dayModelAccum {
		for short := range dm {
			shortSet[short] = struct{}{}
		}
	}
	modelNames := make([]string, 0, len(shortSet))
	for short := range shortSet {
		modelNames = append(modelNames, short)
	}
	sort.Strings(modelNames)
	resp.ModelNames = modelNames
	for _, day := range localDaysInWindow(win) {
		da := dayAccum[day]
		point := usageAnalyticsDailyPoint{Date: day}
		if da != nil {
			point.Requests = da.Requests
			point.PromptTokens = da.Prompt
			point.CompletionTokens = da.Completion
			point.Cost = da.Cost
		}
		resp.DailyTrend = append(resp.DailyTrend, point)
		entry := map[string]any{"date": day}
		for short, tokens := range dayModelAccum[day] {
			entry[short] = tokens
		}
		resp.DailyByModel = append(resp.DailyByModel, entry)
	}

	// ---- by model (full id, token-desc) ----
	for mk, acc := range modelAccum {
		parts := strings.SplitN(mk, "\x00", 2)
		pct := 0.0
		if totals.Total > 0 {
			pct = round1(float64(acc.Total) / float64(totals.Total) * 100)
		}
		resp.ByModel = append(resp.ByModel, usageAnalyticsModelRow{
			Model: parts[1], Provider: modelProvider[mk],
			Requests: acc.Requests, PromptTokens: acc.Prompt, CompletionTokens: acc.Completion,
			TotalTokens: acc.Total, CachedTokens: acc.Cached, Cost: acc.Cost, Pct: pct,
		})
	}
	sort.Slice(resp.ByModel, func(i, j int) bool {
		if resp.ByModel[i].TotalTokens != resp.ByModel[j].TotalTokens {
			return resp.ByModel[i].TotalTokens > resp.ByModel[j].TotalTokens
		}
		if resp.ByModel[i].Provider != resp.ByModel[j].Provider {
			return resp.ByModel[i].Provider < resp.ByModel[j].Provider
		}
		return resp.ByModel[i].Model < resp.ByModel[j].Model
	})

	// ---- by provider (lowercased, token-desc) ----
	for provider, acc := range providerAccum {
		resp.ByProvider = append(resp.ByProvider, usageAnalyticsProviderRow{
			Provider: provider,
			Requests: acc.Requests, PromptTokens: acc.Prompt, CompletionTokens: acc.Completion,
			TotalTokens: acc.Total, Cost: acc.Cost,
		})
	}
	sort.Slice(resp.ByProvider, func(i, j int) bool {
		if resp.ByProvider[i].TotalTokens != resp.ByProvider[j].TotalTokens {
			return resp.ByProvider[i].TotalTokens > resp.ByProvider[j].TotalTokens
		}
		return resp.ByProvider[i].Provider < resp.ByProvider[j].Provider
	})

	// ---- by account (from request logs; label resolved like the
	// request-logs endpoint: AuthID -> display name, else the AuthID /
	// connection id itself, else "unknown") ----
	accountAccum := make(map[string]*analyticsAccum)
	accountLabel := make(map[string]string)
	for _, row := range dimLogs {
		key := strings.TrimSpace(row.AuthID)
		label := key
		if key == "" {
			key = strings.TrimSpace(row.ConnectionID)
			label = key
		}
		if key == "" {
			key = "unknown"
			label = "unknown"
		} else if name, ok := accountNames[key]; ok && strings.TrimSpace(name) != "" {
			label = name
		}
		acc, ok := accountAccum[key]
		if !ok {
			acc = &analyticsAccum{}
			accountAccum[key] = acc
			accountLabel[key] = label
		}
		acc.add(1, row.TokensIn, row.TokensOut, row.TokensIn+row.TokensOut, row.EstimatedCost(), row.CacheRead)
	}
	for key, acc := range accountAccum {
		resp.ByAccount = append(resp.ByAccount, usageAnalyticsAccountRow{
			Account:     accountLabel[key],
			TotalTokens: acc.Total, Requests: acc.Requests, Cost: acc.Cost,
		})
	}
	sort.Slice(resp.ByAccount, func(i, j int) bool {
		if resp.ByAccount[i].TotalTokens != resp.ByAccount[j].TotalTokens {
			return resp.ByAccount[i].TotalTokens > resp.ByAccount[j].TotalTokens
		}
		return resp.ByAccount[i].Account < resp.ByAccount[j].Account
	})

	// ---- by API key (fingerprint + masked name from request_logs;
	// never the raw key — the /api-key-usage endpoint's raw-key map keys
	// are deliberately not used) ----
	apiKeyAccum := make(map[string]*analyticsAccum)
	apiKeyID := make(map[string]string)
	apiKeyName := make(map[string]string)
	apiKeyDisplay := make(map[string]string)
	for _, row := range dimLogs {
		key := strings.TrimSpace(row.APIKeyID)
		display := strings.TrimSpace(row.APIKeyName)
		if key == "" {
			if display != "" {
				key = "name:" + display
			} else {
				key = "(none)"
			}
		}
		if display == "" {
			display = strings.TrimSpace(row.APIKeyID)
		}
		if display == "" {
			display = "(none)"
		}
		acc, ok := apiKeyAccum[key]
		if !ok {
			acc = &analyticsAccum{}
			apiKeyAccum[key] = acc
			apiKeyID[key] = strings.TrimSpace(row.APIKeyID)
			apiKeyName[key] = strings.TrimSpace(row.APIKeyName)
			apiKeyDisplay[key] = display
		}
		acc.add(1, row.TokensIn, row.TokensOut, row.TokensIn+row.TokensOut, row.EstimatedCost(), row.CacheRead)
	}
	for key, acc := range apiKeyAccum {
		resp.ByAPIKey = append(resp.ByAPIKey, usageAnalyticsAPIKeyRow{
			APIKey: apiKeyDisplay[key], APIKeyID: apiKeyID[key], APIKeyName: apiKeyName[key],
			Requests: acc.Requests, PromptTokens: acc.Prompt, CompletionTokens: acc.Completion,
			TotalTokens: acc.Total, Cost: acc.Cost,
		})
	}
	sort.Slice(resp.ByAPIKey, func(i, j int) bool {
		if resp.ByAPIKey[i].TotalTokens != resp.ByAPIKey[j].TotalTokens {
			return resp.ByAPIKey[i].TotalTokens > resp.ByAPIKey[j].TotalTokens
		}
		return resp.ByAPIKey[i].APIKey < resp.ByAPIKey[j].APIKey
	})

	// ---- service tier: convention "everything is standard" ----
	resp.ByServiceTier = append(resp.ByServiceTier, usageAnalyticsTierRow{
		ServiceTier: "standard", Requests: totals.Requests,
		TotalTokens: totals.Total, Cost: totals.Cost,
		Savings: 0, UsageSavingsTokens: 0,
	})

	// ---- activity map: last 365 local days from ALL buckets,
	// ignoring the range and key filters; empty days are 0 ----
	today := localMidnight(time.Now())
	for i := 364; i >= 0; i-- {
		resp.ActivityMap[today.AddDate(0, 0, -i).Format("2006-01-02")] = 0
	}
	for _, b := range buckets {
		resp.ActivityMap[localDay(time.Unix(b.Hour, 0))] += b.TotalTokens
	}

	// ---- weekly pattern: avgTokens = total / distinct local dates
	// represented for that weekday (SQL definition, see package comment) ----
	weekdayNames := []string{"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"}
	for wd := time.Sunday; wd <= time.Saturday; wd++ {
		total := weekdayTotal[wd]
		avg := 0.0
		if n := len(weekdayDates[wd]); n > 0 {
			avg = round2(float64(total) / float64(n))
		}
		resp.WeeklyPattern = append(resp.WeeklyPattern, usageAnalyticsWeekdayRow{
			Day: weekdayNames[wd], AvgTokens: avg, TotalTokens: total,
		})
	}

	return resp
}

// aggregateProviderDateRows groups buckets in the window by local date +
// lowercased provider, newest date first, then most requests first.
func aggregateProviderDateRows(buckets []usagehistory.Bucket, win analyticsWindow) []usageProviderDateRow {
	startUnix := win.Start.Unix()
	endUnix := win.End.Unix()
	accum := make(map[string]*usageProviderDateRow)
	for _, b := range buckets {
		if b.Hour < startUnix || b.Hour >= endUnix {
			continue
		}
		day := localDay(time.Unix(b.Hour, 0))
		provider := strings.ToLower(b.Provider)
		key := day + "\x00" + provider
		row, ok := accum[key]
		if !ok {
			row = &usageProviderDateRow{Date: day, Provider: provider}
			accum[key] = row
		}
		row.Requests += b.Requests
		row.PromptTokens += b.InputTokens
		row.CompletionTokens += b.OutputTokens
		row.TotalTokens += b.TotalTokens
	}
	rows := make([]usageProviderDateRow, 0, len(accum))
	for _, row := range accum {
		rows = append(rows, *row)
	}
	sort.Slice(rows, func(i, j int) bool {
		if rows[i].Date != rows[j].Date {
			return rows[i].Date > rows[j].Date
		}
		if rows[i].Requests != rows[j].Requests {
			return rows[i].Requests > rows[j].Requests
		}
		return rows[i].Provider < rows[j].Provider
	})
	return rows
}

// ---------------------------------------------------------------------------
// Response cache: 60s TTL, max 32 entries, keyed by the raw query string
// (mirrors Omniroute's analytics cache). Only successful responses are
// cached. Aggregation over ~500 buckets is sub-millisecond, so the cache
// exists to absorb repeated polling from the future frontend, not to fix
// a slow query.
// ---------------------------------------------------------------------------

type analyticsCacheEntry struct {
	expires time.Time
	body    []byte
}

var (
	analyticsCacheMu    sync.Mutex
	analyticsCache      = make(map[string]analyticsCacheEntry)
	analyticsCacheOrder []string
)

const (
	analyticsCacheTTL     = 60 * time.Second
	analyticsCacheMaxSize = 32
)

func analyticsCacheGet(key string) ([]byte, bool) {
	analyticsCacheMu.Lock()
	defer analyticsCacheMu.Unlock()
	entry, ok := analyticsCache[key]
	if !ok || time.Now().After(entry.expires) {
		return nil, false
	}
	return entry.body, true
}

func analyticsCachePut(key string, body []byte) {
	analyticsCacheMu.Lock()
	defer analyticsCacheMu.Unlock()
	if _, ok := analyticsCache[key]; !ok {
		analyticsCacheOrder = append(analyticsCacheOrder, key)
		for len(analyticsCacheOrder) > analyticsCacheMaxSize {
			oldest := analyticsCacheOrder[0]
			analyticsCacheOrder = analyticsCacheOrder[1:]
			delete(analyticsCache, oldest)
		}
	}
	analyticsCache[key] = analyticsCacheEntry{expires: time.Now().Add(analyticsCacheTTL), body: body}
}

// clearUsageAnalyticsCache empties the cache. Tests use it so a cached
// response from an earlier case cannot leak into the next one.
func clearUsageAnalyticsCache() {
	analyticsCacheMu.Lock()
	defer analyticsCacheMu.Unlock()
	analyticsCache = make(map[string]analyticsCacheEntry)
	analyticsCacheOrder = nil
}

func emptyUsageAnalyticsResponse(rangeName string, retentionDays int) usageAnalyticsResponse {
	return usageAnalyticsResponse{
		Enabled:       false,
		Range:         rangeName,
		RetentionDays: retentionDays,
		Summary:       usageAnalyticsSummary{TotalCachedInputTokensComplete: true},
		DailyTrend:    []usageAnalyticsDailyPoint{},
		DailyByModel:  []map[string]any{},
		ModelNames:    []string{},
		ByModel:       []usageAnalyticsModelRow{},
		ByAccount:     []usageAnalyticsAccountRow{},
		ByProvider:    []usageAnalyticsProviderRow{},
		ByAPIKey:      []usageAnalyticsAPIKeyRow{},
		ByServiceTier: []usageAnalyticsTierRow{},
		ActivityMap:   make(map[string]int64),
		WeeklyPattern: []usageAnalyticsWeekdayRow{},
	}
}

// GetUsageAnalytics serves GET /v0/management/usage-analytics.
// Query params: range (1d|7d|30d|90d|ytd|all|custom, default 30d; an
// explicit unknown value is a 400), startDate/endDate (ISO, custom only;
// invalid is a 400), apiKeyIds (comma-separated fingerprints; when set,
// all aggregation comes from request_logs only — see package comment).
func (h *Handler) GetUsageAnalytics(c *gin.Context) {
	if h == nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "handler unavailable"})
		return
	}
	win, err := resolveAnalyticsWindow(c.Query("range"), c.Query("startDate"), c.Query("endDate"), time.Now())
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	cacheKey := c.Request.URL.RawQuery
	if body, ok := analyticsCacheGet(cacheKey); ok {
		c.Data(http.StatusOK, "application/json; charset=utf-8", body)
		return
	}
	store := usagehistory.Global()
	if store == nil {
		c.JSON(http.StatusOK, emptyUsageAnalyticsResponse(win.Range, 0))
		return
	}
	buckets := store.Snapshot()
	logs, err := store.AllRequestLogsSince(win.Start.UnixMilli())
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	resp := aggregateUsageAnalytics(buckets, logs, win, parseAPIKeyIDs(c.Query("apiKeyIds")), h.requestLogAccountNames(), store.RetentionDays())
	body, err := json.Marshal(resp)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	analyticsCachePut(cacheKey, body)
	c.Data(http.StatusOK, "application/json; charset=utf-8", body)
}

// GetUsageRequestsByProviderDate serves
// GET /v0/management/usage-requests-by-provider-date.
// Query params: range (same values as the analytics endpoint, default
// 30d; startDate/endDate for custom) OR date (YYYY-MM-DD local; when set
// it replaces the range).
// Response: {rows: [{date, provider, requests, promptTokens,
// completionTokens, totalTokens}]}, date desc, requests desc.
func (h *Handler) GetUsageRequestsByProviderDate(c *gin.Context) {
	if h == nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "handler unavailable"})
		return
	}
	var win analyticsWindow
	if raw := strings.TrimSpace(c.Query("date")); raw != "" {
		day, _, err := parseAnalyticsDate(raw)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("invalid date: %v", err)})
			return
		}
		day = localMidnight(day)
		win = analyticsWindow{Range: "custom", Start: day, End: day.AddDate(0, 0, 1)}
	} else {
		var err error
		// Custom ranges need their dates too: without them a custom
		// range 400s, which would break the provider-date table exactly
		// when the page is on a custom range.
		win, err = resolveAnalyticsWindow(c.Query("range"), c.Query("startDate"), c.Query("endDate"), time.Now())
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
	}
	store := usagehistory.Global()
	if store == nil {
		c.JSON(http.StatusOK, usageRequestsByProviderDateResponse{Rows: []usageProviderDateRow{}})
		return
	}
	c.JSON(http.StatusOK, usageRequestsByProviderDateResponse{Rows: aggregateProviderDateRows(store.Snapshot(), win)})
}
