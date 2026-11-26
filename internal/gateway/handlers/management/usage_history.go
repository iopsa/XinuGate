package management

import (
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"xinugate/internal/usagehistory"
)

// usageHistoryModelRow aggregates totals for a single model.
type usageHistoryModelRow struct {
	Provider     string  `json:"provider"`
	Model        string  `json:"model"`
	Requests     int64   `json:"requests"`
	Failed       int64   `json:"failed"`
	InputTokens  int64   `json:"input_tokens"`
	OutputTokens int64   `json:"output_tokens"`
	CachedTokens int64   `json:"cached_tokens"`
	TotalTokens  int64   `json:"total_tokens"`
	CostUSD      float64 `json:"cost_usd"`
}

// usageHistoryFamily is one model family's share of a timeline point.
type usageHistoryFamily struct {
	Family string  `json:"family"`
	Tokens int64   `json:"tokens"`
	Cost   float64 `json:"cost_usd"`
}

// usageHistoryTimePoint aggregates totals for a single bucket (one hour for
// the 24h window, one UTC day otherwise) across all models.
type usageHistoryTimePoint struct {
	Hour         int64                `json:"hour"`
	Requests     int64                `json:"requests"`
	Failed       int64                `json:"failed"`
	TotalTokens  int64                `json:"total_tokens"`
	InputTokens  int64                `json:"input_tokens"`
	OutputTokens int64                `json:"output_tokens"`
	CostUSD      float64              `json:"cost_usd"`
	Families     []usageHistoryFamily `json:"families,omitempty"`
}

type usageHistoryTotals struct {
	Requests     int64   `json:"requests"`
	Failed       int64   `json:"failed"`
	InputTokens  int64   `json:"input_tokens"`
	OutputTokens int64   `json:"output_tokens"`
	CachedTokens int64   `json:"cached_tokens"`
	TotalTokens  int64   `json:"total_tokens"`
	CostUSD      float64 `json:"cost_usd"`
}

type usageHistoryResponse struct {
	Enabled       bool   `json:"enabled"`
	Period        string `json:"period"`
	Granularity   string `json:"granularity"`
	RetentionDays int    `json:"retention_days"`
	// Seq is the sequence number of the last live usage event folded into
	// the store at read time. Stream clients use it as the watermark: deltas
	// with seq <= Seq are already inside this snapshot and must not be
	// applied again.
	Seq      int64                   `json:"seq"`
	Totals   usageHistoryTotals      `json:"totals"`
	ByModel  []usageHistoryModelRow  `json:"by_model"`
	Timeline []usageHistoryTimePoint `json:"timeline"`
}

// parseUsageHistoryPeriod resolves the ?period= query parameter. Unknown or
// missing values fall back to "all" (no window), matching the historical
// behaviour of returning the full retained history.
func parseUsageHistoryPeriod(raw string) (period string, windowHours int) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "24h":
		return "24h", 24
	case "7d":
		return "7d", 7 * 24
	case "30d":
		return "30d", 30 * 24
	default:
		return "all", 0
	}
}

// modelFamilyName reduces a model id to its chart family. It delegates to
// usagehistory.ModelFamily so the stream events and the timeline agree.
// (tencent/hy4-flash:free -> hy4, qwen/qwen4-max:free -> qwen4,
// gemini-3.7-flash-high -> gemini).
func modelFamilyName(model string) string {
	return usagehistory.ModelFamily(model)
}

// GetUsageHistory returns aggregated token usage and estimated cost, grouped
// by model and by time bucket, for the requested ?period= window (24h, 7d,
// 30d, all; default all). Totals, by-model rows and the timeline are all
// computed from the same filtered window. The 24h window uses hourly buckets;
// longer windows use one UTC-day bucket per day, so the timeline never grows
// past the retention horizon. When the history store is disabled it returns
// an empty, non-error payload with enabled=false.
func (h *Handler) GetUsageHistory(c *gin.Context) {
	if h == nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "handler unavailable"})
		return
	}

	store := usagehistory.Global()
	if store == nil {
		c.JSON(http.StatusOK, usageHistoryResponse{
			Enabled:  false,
			Period:   "all",
			ByModel:  []usageHistoryModelRow{},
			Timeline: []usageHistoryTimePoint{},
		})
		return
	}

	period, _ := parseUsageHistoryPeriod(c.Query("period"))
	c.JSON(http.StatusOK, buildUsageHistoryResponse(store, period))
}

// buildUsageHistoryResponse aggregates the store's in-memory buckets for the
// requested period. It is shared by GET /usage-history and the snapshot frame
// of GET /usage-stream so both always agree.
func buildUsageHistoryResponse(store *usagehistory.Store, period string) usageHistoryResponse {
	_, windowHours := parseUsageHistoryPeriod(period)
	granularity := "daily"
	if period == "24h" {
		granularity = "hourly"
	}

	buckets := store.Snapshot()

	// Window cutoff: the current UTC hour minus the window. "all" keeps
	// everything the store retained (bounded by its retention days).
	var cutoff int64
	if windowHours > 0 {
		cutoff = time.Now().UTC().Truncate(time.Hour).Add(-time.Duration(windowHours) * time.Hour).Unix()
	}

	modelMap := make(map[string]*usageHistoryModelRow)
	pointMap := make(map[int64]*usageHistoryTimePoint)
	familyMap := make(map[int64]map[string]*usageHistoryFamily)
	var totals usageHistoryTotals

	addFamily := func(bucketHour int64, model string, tokens int64, cost float64) {
		families, ok := familyMap[bucketHour]
		if !ok {
			families = make(map[string]*usageHistoryFamily)
			familyMap[bucketHour] = families
		}
		family := modelFamilyName(model)
		entry, ok := families[family]
		if !ok {
			entry = &usageHistoryFamily{Family: family}
			families[family] = entry
		}
		entry.Tokens += tokens
		entry.Cost += cost
	}

	for _, b := range buckets {
		if windowHours > 0 && b.Hour < cutoff {
			continue
		}
		// Daily windows fold hourly buckets into UTC-day buckets.
		bucketHour := b.Hour
		if granularity == "daily" {
			bucketHour = b.Hour - b.Hour%86400
		}

		modelKey := b.Provider + "\x00" + b.Model
		row, ok := modelMap[modelKey]
		if !ok {
			row = &usageHistoryModelRow{Provider: b.Provider, Model: b.Model}
			modelMap[modelKey] = row
		}
		row.Requests += b.Requests
		row.Failed += b.Failed
		row.InputTokens += b.InputTokens
		row.OutputTokens += b.OutputTokens
		row.CachedTokens += b.CachedTokens
		row.TotalTokens += b.TotalTokens
		row.CostUSD += b.CostUSD

		point, ok := pointMap[bucketHour]
		if !ok {
			point = &usageHistoryTimePoint{Hour: bucketHour}
			pointMap[bucketHour] = point
		}
		point.Requests += b.Requests
		point.Failed += b.Failed
		point.TotalTokens += b.TotalTokens
		point.InputTokens += b.InputTokens
		point.OutputTokens += b.OutputTokens
		point.CostUSD += b.CostUSD
		addFamily(bucketHour, b.Model, b.TotalTokens, b.CostUSD)

		totals.Requests += b.Requests
		totals.Failed += b.Failed
		totals.InputTokens += b.InputTokens
		totals.OutputTokens += b.OutputTokens
		totals.CachedTokens += b.CachedTokens
		totals.TotalTokens += b.TotalTokens
		totals.CostUSD += b.CostUSD
	}

	byModel := make([]usageHistoryModelRow, 0, len(modelMap))
	for _, row := range modelMap {
		byModel = append(byModel, *row)
	}
	sort.Slice(byModel, func(i, j int) bool {
		if byModel[i].TotalTokens != byModel[j].TotalTokens {
			return byModel[i].TotalTokens > byModel[j].TotalTokens
		}
		if byModel[i].Provider != byModel[j].Provider {
			return byModel[i].Provider < byModel[j].Provider
		}
		return byModel[i].Model < byModel[j].Model
	})

	timeline := make([]usageHistoryTimePoint, 0, len(pointMap))
	for _, point := range pointMap {
		families := make([]usageHistoryFamily, 0, len(familyMap[point.Hour]))
		for _, entry := range familyMap[point.Hour] {
			if entry.Tokens > 0 {
				families = append(families, *entry)
			}
		}
		sort.Slice(families, func(i, j int) bool {
			if families[i].Tokens != families[j].Tokens {
				return families[i].Tokens > families[j].Tokens
			}
			return families[i].Family < families[j].Family
		})
		point.Families = families
		timeline = append(timeline, *point)
	}
	sort.Slice(timeline, func(i, j int) bool {
		return timeline[i].Hour < timeline[j].Hour
	})

	return usageHistoryResponse{
		Enabled:       true,
		Period:        period,
		Granularity:   granularity,
		RetentionDays: store.RetentionDays(),
		Seq:           store.LastUsageEventSeq(),
		Totals:        totals,
		ByModel:       byModel,
		Timeline:      timeline,
	}
}

// DeleteUsageHistory clears all stored usage history.
func (h *Handler) DeleteUsageHistory(c *gin.Context) {
	if h == nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "handler unavailable"})
		return
	}
	store := usagehistory.Global()
	if store == nil {
		c.JSON(http.StatusOK, gin.H{"status": "disabled"})
		return
	}
	if err := store.Clear(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": strings.TrimSpace(err.Error())})
		return
	}
	c.JSON(http.StatusOK, gin.H{"status": "cleared"})
}
