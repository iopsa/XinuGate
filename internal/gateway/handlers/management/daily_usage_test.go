package management

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/MoeForge/moego/json"
	"github.com/gin-gonic/gin"
	"xinugate/internal/usagehistory"
)

// dailyUsageFixedNow is 2026-11-25 15:30 WIB, i.e. 08:30 UTC.
func dailyUsageFixedNow() time.Time {
	return time.Date(2026, 11, 25, 8, 30, 0, 0, time.UTC)
}

func utcHourUnix(year, month, day, hour int) int64 {
	return time.Date(year, time.Month(month), day, hour, 0, 0, 0, time.UTC).Unix()
}

func TestDailyUsageDayStartUnix(t *testing.T) {
	// 2026-11-25 00:00 WIB is 2026-11-24 17:00 UTC.
	if got, want := dailyUsageDayStartUnix(dailyUsageFixedNow()), utcHourUnix(2026, 11, 24, 17); got != want {
		t.Fatalf("day start unix = %d, want %d", got, want)
	}
	// 2026-11-24 16:59 UTC is 23:59 WIB on Nov 24, so the day still starts
	// at 2026-11-23 17:00 UTC.
	before := time.Date(2026, 11, 24, 16, 59, 0, 0, time.UTC)
	if got, want := dailyUsageDayStartUnix(before), utcHourUnix(2026, 11, 23, 17); got != want {
		t.Fatalf("day start unix before midnight = %d, want %d", got, want)
	}
	// 2026-11-24 17:00 UTC is exactly 00:00 WIB on Nov 25.
	at := time.Date(2026, 11, 24, 17, 0, 0, 0, time.UTC)
	if got, want := dailyUsageDayStartUnix(at), utcHourUnix(2026, 11, 24, 17); got != want {
		t.Fatalf("day start unix at midnight = %d, want %d", got, want)
	}
}

func TestAggregateDailyUsageWIBBoundary(t *testing.T) {
	now := dailyUsageFixedNow() // 2026-11-25 15:30 WIB
	buckets := []usagehistory.Bucket{
		// Yesterday 23:00 WIB (Nov 24 16:00 UTC): outside today.
		{Hour: utcHourUnix(2026, 11, 24, 16), Provider: "openai-compatible-nous", Model: "m", Requests: 100, Failed: 0},
		// Today 00:00 WIB (Nov 24 17:00 UTC): hour 0.
		{Hour: utcHourUnix(2026, 11, 24, 17), Provider: "openai-compatible-nous", Model: "m", Requests: 10, Failed: 3, InputTokens: 1000, OutputTokens: 200, TotalTokens: 1200, CostUSD: 0.01},
		// Today 08:00 WIB (Nov 25 01:00 UTC): hour 8.
		{Hour: utcHourUnix(2026, 11, 25, 1), Provider: "openai-compatible-nous", Model: "m", Requests: 50, Failed: 5, InputTokens: 5000, OutputTokens: 1000, TotalTokens: 6000, CostUSD: 0.05},
		// Today 15:00 WIB (Nov 25 08:00 UTC): hour 15, other provider, all failed.
		{Hour: utcHourUnix(2026, 11, 25, 8), Provider: "opencodefree", Model: "m", Requests: 7, Failed: 7, InputTokens: 700, OutputTokens: 70, TotalTokens: 770},
		// Today 23:00 WIB (Nov 25 16:00 UTC): hour 23.
		{Hour: utcHourUnix(2026, 11, 25, 16), Provider: "openai-compatible-nous", Model: "m", Requests: 20, Failed: 0, InputTokens: 2000, OutputTokens: 400, TotalTokens: 2400, CostUSD: 0.02},
		// Tomorrow 00:00 WIB (Nov 25 17:00 UTC): outside today.
		{Hour: utcHourUnix(2026, 11, 25, 17), Provider: "openai-compatible-nous", Model: "m", Requests: 999, Failed: 0},
	}

	resp := aggregateDailyUsage(buckets, now)
	if !resp.Enabled {
		t.Fatalf("enabled = false, want true")
	}
	if resp.Date != "2026-11-25" {
		t.Fatalf("date = %q, want %q", resp.Date, "2026-11-25")
	}
	if resp.Timezone != "Asia/Jakarta" {
		t.Fatalf("timezone = %q, want %q", resp.Timezone, "Asia/Jakarta")
	}
	if len(resp.Buckets) != 24 {
		t.Fatalf("buckets = %d, want 24", len(resp.Buckets))
	}
	// In-day requests: 10 + 50 + 7 + 20 = 87; failed: 3 + 5 + 7 + 0 = 15.
	if resp.Total != 87 || resp.TotalFailed != 15 || resp.TotalSuccess != 72 {
		t.Fatalf("totals = %+v, want total 87 failed 15 success 72", resp)
	}
	// P1-27: token/cost totals are the sum of the in-day buckets only.
	// Input 1000+5000+700+2000 = 8700; output 200+1000+70+400 = 1670;
	// total 1200+6000+770+2400 = 10370; cost 0.01+0.05+0+0.02 = 0.08.
	if resp.TotalInputTokens != 8700 || resp.TotalOutputTokens != 1670 || resp.TotalTokens != 10370 || resp.TotalCostUSD != 0.08 {
		t.Fatalf("token/cost totals = in %d out %d total %d cost %v, want 8700/1670/10370/0.08", resp.TotalInputTokens, resp.TotalOutputTokens, resp.TotalTokens, resp.TotalCostUSD)
	}
	if b0 := resp.Buckets[0]; b0.InputTokens != 1000 || b0.OutputTokens != 200 || b0.TotalTokens != 1200 || b0.CostUSD != 0.01 {
		t.Fatalf("bucket 0 tokens = %+v, want 1000/200/1200/0.01", b0)
	}
	checkBucket := func(hour int, success, failed int64) {
		t.Helper()
		got := resp.Buckets[hour]
		if got.Hour != hour || got.Label != time.Date(0, 1, 1, hour, 0, 0, 0, time.UTC).Format("15:04") {
			t.Fatalf("bucket %d = %+v, want hour %d with label %02d:00", hour, got, hour, hour)
		}
		if got.Success != success || got.Failed != failed {
			t.Fatalf("bucket %d = success %d failed %d, want success %d failed %d", hour, got.Success, got.Failed, success, failed)
		}
	}
	checkBucket(0, 7, 3)
	checkBucket(8, 45, 5)
	checkBucket(15, 0, 7)
	checkBucket(23, 20, 0)
	checkBucket(1, 0, 0)
	checkBucket(16, 0, 0)

	if len(resp.Providers) != 2 {
		t.Fatalf("providers = %d, want 2", len(resp.Providers))
	}
	nous := resp.Providers[0]
	if nous.ID != "openai-compatible-nous" || nous.Total != 80 || nous.Success != 72 || nous.Failed != 8 {
		t.Fatalf("first provider = %+v, want nous total 80 success 72 failed 8", nous)
	}
	if nous.InputTokens != 8000 || nous.OutputTokens != 1600 || nous.TotalTokens != 9600 || nous.CostUSD != 0.08 {
		t.Fatalf("nous tokens = in %d out %d total %d cost %v, want 8000/1600/9600/0.08", nous.InputTokens, nous.OutputTokens, nous.TotalTokens, nous.CostUSD)
	}
	if len(nous.Buckets) != 24 {
		t.Fatalf("nous buckets = %d, want 24", len(nous.Buckets))
	}
	if nous.Buckets[0].Success != 7 || nous.Buckets[0].Failed != 3 {
		t.Fatalf("nous bucket 0 = %+v, want success 7 failed 3", nous.Buckets[0])
	}
	if nous.Buckets[23].Success != 20 || nous.Buckets[23].Failed != 0 {
		t.Fatalf("nous bucket 23 = %+v, want success 20 failed 0", nous.Buckets[23])
	}
	oc := resp.Providers[1]
	if oc.ID != "opencodefree" || oc.Total != 7 || oc.Success != 0 || oc.Failed != 7 {
		t.Fatalf("second provider = %+v, want opencodefree total 7 success 0 failed 7", oc)
	}
	if oc.InputTokens != 700 || oc.OutputTokens != 70 || oc.TotalTokens != 770 || oc.CostUSD != 0 {
		t.Fatalf("opencodefree tokens = in %d out %d total %d cost %v, want 700/70/770/0", oc.InputTokens, oc.OutputTokens, oc.TotalTokens, oc.CostUSD)
	}
	if oc.Buckets[15].Success != 0 || oc.Buckets[15].Failed != 7 {
		t.Fatalf("opencodefree bucket 15 = %+v, want success 0 failed 7", oc.Buckets[15])
	}
}

func TestAggregateDailyUsageEmptyDay(t *testing.T) {
	resp := aggregateDailyUsage(nil, dailyUsageFixedNow())
	if !resp.Enabled || resp.Date != "2026-11-25" {
		t.Fatalf("empty day header = enabled %v date %q", resp.Enabled, resp.Date)
	}
	if resp.Total != 0 || resp.TotalSuccess != 0 || resp.TotalFailed != 0 {
		t.Fatalf("empty day totals = %+v, want all zero", resp)
	}
	if len(resp.Buckets) != 24 {
		t.Fatalf("empty day buckets = %d, want 24", len(resp.Buckets))
	}
	for hour, bucket := range resp.Buckets {
		if bucket.Hour != hour || bucket.Success != 0 || bucket.Failed != 0 {
			t.Fatalf("empty day bucket %d = %+v, want zeros", hour, bucket)
		}
	}
	if resp.Providers == nil || len(resp.Providers) != 0 {
		t.Fatalf("empty day providers = %v, want empty non-nil slice", resp.Providers)
	}
}

func getDailyUsage(t *testing.T) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	ginCtx, _ := gin.CreateTestContext(rec)
	ginCtx.Request = httptest.NewRequest(http.MethodGet, "/v0/management/daily-usage", nil)
	(&Handler{}).GetDailyUsage(ginCtx)
	return rec
}

func decodeDailyUsage(t *testing.T, rec *httptest.ResponseRecorder) dailyUsageResponse {
	t.Helper()
	var payload dailyUsageResponse
	if errUnmarshal := json.Unmarshal(rec.Body.Bytes(), &payload); errUnmarshal != nil {
		t.Fatalf("unmarshal daily usage: %v; body=%s", errUnmarshal, rec.Body.String())
	}
	return payload
}

func TestGetDailyUsageDisabledReturnsZeroFilledShape(t *testing.T) {
	previous := usagehistory.Global()
	usagehistory.SetGlobal(nil)
	t.Cleanup(func() { usagehistory.SetGlobal(previous) })

	rec := getDailyUsage(t)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d body=%s", rec.Code, http.StatusOK, rec.Body.String())
	}
	payload := decodeDailyUsage(t, rec)
	if payload.Enabled {
		t.Fatalf("enabled = true, want false")
	}
	if len(payload.Buckets) != 24 {
		t.Fatalf("disabled buckets = %d, want 24", len(payload.Buckets))
	}
	if payload.Total != 0 {
		t.Fatalf("disabled total = %d, want 0", payload.Total)
	}
	if payload.Providers == nil {
		t.Fatalf("providers must serialize as [] not null: %s", rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"providers":[]`) {
		t.Fatalf("expected empty providers array, got %s", rec.Body.String())
	}
}

func TestGetDailyUsageHandlerAggregatesLiveSamples(t *testing.T) {
	store := withManagementUsageHistory(t)
	now := time.Now()
	sampleTime := now.UTC().Truncate(time.Hour)
	for i := 0; i < 3; i++ {
		store.Add(usagehistory.Sample{Timestamp: sampleTime, Provider: "test-provider", Model: "m"})
	}
	store.Add(usagehistory.Sample{Timestamp: sampleTime, Provider: "test-provider", Model: "m", Failed: true})

	rec := getDailyUsage(t)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d body=%s", rec.Code, http.StatusOK, rec.Body.String())
	}
	payload := decodeDailyUsage(t, rec)
	if !payload.Enabled {
		t.Fatalf("enabled = false, want true")
	}
	if payload.Total != 4 || payload.TotalFailed != 1 || payload.TotalSuccess != 3 {
		t.Fatalf("totals = total %d failed %d success %d, want 4/1/3", payload.Total, payload.TotalFailed, payload.TotalSuccess)
	}
	if len(payload.Buckets) != 24 {
		t.Fatalf("buckets = %d, want 24", len(payload.Buckets))
	}
	wibHour := now.In(wibLocation).Hour()
	bucket := payload.Buckets[wibHour]
	if bucket.Success != 3 || bucket.Failed != 1 {
		t.Fatalf("bucket for current WIB hour %d = %+v, want success 3 failed 1", wibHour, bucket)
	}
	if len(payload.Providers) != 1 || payload.Providers[0].ID != "test-provider" {
		t.Fatalf("providers = %+v, want single test-provider", payload.Providers)
	}
}
