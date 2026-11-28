package management

import (
	"fmt"
	"net/http"
	"sort"
	"time"

	"github.com/gin-gonic/gin"
	"xinugate/internal/usagehistory"
)

// WIB is a fixed UTC+7 zone. Western Indonesia Time has no daylight saving,
// so a fixed offset is exact and needs no tzdata at runtime.
var wibLocation = time.FixedZone("WIB", 7*3600)

const (
	// dailyUsageTimezone is the IANA name reported to clients; the day
	// boundary is computed in the fixed WIB zone above.
	dailyUsageTimezone = "Asia/Jakarta"
	dailyUsageHours    = 24
)

// dailyUsageBucket is one hour of a WIB calendar day.
type dailyUsageBucket struct {
	Hour    int    `json:"hour"`  // 0-23, WIB hour of day
	Label   string `json:"label"` // "HH:00", WIB
	Success int64  `json:"success"`
	Failed  int64  `json:"failed"`
	// P1-27: token/cost totals for the hour, from usage_history buckets.
	InputTokens  int64   `json:"input_tokens"`
	OutputTokens int64   `json:"output_tokens"`
	TotalTokens  int64   `json:"total_tokens"`
	CostUSD      float64 `json:"cost_usd"`
}

type dailyUsageProvider struct {
	ID      string `json:"id"`
	Success int64  `json:"success"`
	Failed  int64  `json:"failed"`
	Total   int64  `json:"total"`
	// P1-27: token/cost totals for the provider today.
	InputTokens  int64              `json:"input_tokens"`
	OutputTokens int64              `json:"output_tokens"`
	TotalTokens  int64              `json:"total_tokens"`
	CostUSD      float64            `json:"cost_usd"`
	Buckets      []dailyUsageBucket `json:"buckets"` // always 24, WIB hours 0-23
}

type dailyUsageResponse struct {
	Enabled      bool   `json:"enabled"`
	Date         string `json:"date"`     // YYYY-MM-DD, WIB calendar day
	Timezone     string `json:"timezone"` // "Asia/Jakarta"
	TotalSuccess int64  `json:"total_success"`
	TotalFailed  int64  `json:"total_failed"`
	Total        int64  `json:"total"`
	// P1-27: token/cost totals for the day (same WIB calendar day as above).
	TotalInputTokens  int64                `json:"total_input_tokens"`
	TotalOutputTokens int64                `json:"total_output_tokens"`
	TotalTokens       int64                `json:"total_tokens"`
	TotalCostUSD      float64              `json:"total_cost_usd"`
	Buckets           []dailyUsageBucket   `json:"buckets"`   // always 24
	Providers         []dailyUsageProvider `json:"providers"` // never null
}

// dailyUsageDayStartUnix returns the Unix timestamp (seconds) of 00:00 WIB on
// the day containing now. usage_history hour values are Unix timestamps
// truncated to the hour (usagehistory.Store.Add truncates the sample timestamp
// in UTC), so one WIB day spans [start, start+24h): 17:00 UTC the previous
// day through 16:00 UTC.
func dailyUsageDayStartUnix(now time.Time) int64 {
	wibNow := now.In(wibLocation)
	midnight := time.Date(wibNow.Year(), wibNow.Month(), wibNow.Day(), 0, 0, 0, 0, wibLocation)
	return midnight.Unix()
}

func emptyDailyUsageBuckets() []dailyUsageBucket {
	buckets := make([]dailyUsageBucket, dailyUsageHours)
	for hour := 0; hour < dailyUsageHours; hour++ {
		buckets[hour] = dailyUsageBucket{Hour: hour, Label: fmt.Sprintf("%02d:00", hour)}
	}
	return buckets
}

// aggregateDailyUsage folds usage-history buckets into one WIB calendar day.
// Buckets outside today (WIB) are ignored. Success is requests minus failed:
// the store counts every sample in Requests and the failed subset in Failed.
func aggregateDailyUsage(buckets []usagehistory.Bucket, now time.Time) dailyUsageResponse {
	wibNow := now.In(wibLocation)
	startUnix := dailyUsageDayStartUnix(now)
	outBuckets := emptyDailyUsageBuckets()
	providerMap := make(map[string]*dailyUsageProvider)
	var totalSuccess, totalFailed int64
	var totalInputTokens, totalOutputTokens, totalTokens int64
	var totalCostUSD float64

	for _, b := range buckets {
		if b.Hour < startUnix || b.Hour >= startUnix+int64(dailyUsageHours*3600) {
			continue
		}
		index := int((b.Hour - startUnix) / 3600)
		success := b.Requests - b.Failed
		if success < 0 {
			success = 0
		}
		outBuckets[index].Success += success
		outBuckets[index].Failed += b.Failed
		outBuckets[index].InputTokens += b.InputTokens
		outBuckets[index].OutputTokens += b.OutputTokens
		outBuckets[index].TotalTokens += b.TotalTokens
		outBuckets[index].CostUSD += b.CostUSD
		totalSuccess += success
		totalFailed += b.Failed
		totalInputTokens += b.InputTokens
		totalOutputTokens += b.OutputTokens
		totalTokens += b.TotalTokens
		totalCostUSD += b.CostUSD

		provider, ok := providerMap[b.Provider]
		if !ok {
			provider = &dailyUsageProvider{ID: b.Provider, Buckets: emptyDailyUsageBuckets()}
			providerMap[b.Provider] = provider
		}
		provider.Buckets[index].Success += success
		provider.Buckets[index].Failed += b.Failed
		provider.Buckets[index].InputTokens += b.InputTokens
		provider.Buckets[index].OutputTokens += b.OutputTokens
		provider.Buckets[index].TotalTokens += b.TotalTokens
		provider.Buckets[index].CostUSD += b.CostUSD
		provider.Success += success
		provider.Failed += b.Failed
		provider.Total += b.Requests
		provider.InputTokens += b.InputTokens
		provider.OutputTokens += b.OutputTokens
		provider.TotalTokens += b.TotalTokens
		provider.CostUSD += b.CostUSD
	}

	providers := make([]dailyUsageProvider, 0, len(providerMap))
	for _, provider := range providerMap {
		providers = append(providers, *provider)
	}
	sort.Slice(providers, func(i, j int) bool {
		if providers[i].Total != providers[j].Total {
			return providers[i].Total > providers[j].Total
		}
		return providers[i].ID < providers[j].ID
	})

	return dailyUsageResponse{
		Enabled:           true,
		Date:              wibNow.Format("2006-01-02"),
		Timezone:          dailyUsageTimezone,
		TotalSuccess:      totalSuccess,
		TotalFailed:       totalFailed,
		Total:             totalSuccess + totalFailed,
		TotalInputTokens:  totalInputTokens,
		TotalOutputTokens: totalOutputTokens,
		TotalTokens:       totalTokens,
		TotalCostUSD:      totalCostUSD,
		Buckets:           outBuckets,
		Providers:         providers,
	}
}

// GetDailyUsage returns todays (WIB calendar day) request aggregates from the
// persistent usage history: 24 hourly buckets plus a per-provider breakdown.
// An empty day returns 24 zero buckets, not an error. When the history store
// is disabled it returns enabled=false with the same zero-filled shape.
func (h *Handler) GetDailyUsage(c *gin.Context) {
	if h == nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "handler unavailable"})
		return
	}
	now := time.Now()
	wibNow := now.In(wibLocation)
	store := usagehistory.Global()
	if store == nil {
		c.JSON(http.StatusOK, dailyUsageResponse{
			Enabled:   false,
			Date:      wibNow.Format("2006-01-02"),
			Timezone:  dailyUsageTimezone,
			Buckets:   emptyDailyUsageBuckets(),
			Providers: []dailyUsageProvider{},
		})
		return
	}
	c.JSON(http.StatusOK, aggregateDailyUsage(store.Snapshot(), now))
}
