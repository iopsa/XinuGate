package usagehistory

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"xinugate/internal/logging"
	coreusage "xinugate/sdk/xinugate/usage"
)

// requestLogErrorSummaryMax bounds the error text stored on the row.
const requestLogErrorSummaryMax = 500

// BuildRequestLogFromRecord converts one usage record into a pending
// request-log row. Fields only the response path knows (method, path,
// client status, client TTFT, artifact) are filled later by
// FinalizePendingRequestLogs; the flush sweeper completes rows whose
// middleware finalization never arrives.
//
// Mapping notes (verified against the record producer):
//   - RequestID is per attempt; TraceID is the inbound request ID and is
//     stable across retries, so it is the correlation/grouping key.
//   - Alias is the client-requested model alias (RequestedModelAliasFrom
//     context, falling back to the model); Model is the executed model.
//   - Latency is executor time (reporter creation to publish), not handler
//     time; the handler-start duration is applied at finalize time.
//   - TTFT is upstream first-token time; the client TTFT replaces it at
//     finalize time when the middleware measured one.
//   - Account display name is resolved lazily at read time (the plugin has
//     no auth manager); the row stores AuthID only.
func BuildRequestLogFromRecord(ctx context.Context, record coreusage.Record) *RequestLog {
	now := time.Now()
	requestedAt := record.RequestedAt
	if requestedAt.IsZero() {
		requestedAt = now
	}
	id := strings.TrimSpace(record.RequestID)
	if id == "" {
		id = uuid.NewString()
	}
	correlationID := strings.TrimSpace(record.TraceID)
	if correlationID == "" {
		correlationID = id
	}

	detail := coreusage.EnsureTokenBreakdownForProvider(record.Detail, record.Provider, record.ExecutorType)
	breakdown := detail.TokenBreakdown

	row := &RequestLog{
		ID:             id,
		Timestamp:      requestedAt.UnixMilli(),
		Model:          strings.TrimSpace(record.Model),
		RequestedModel: strings.TrimSpace(record.Alias),
		Provider:       strings.TrimSpace(record.Provider),
		// The account column stores the AuthID; the management handler
		// replaces it with the display name (label/email/masked key) at
		// read time when the auth is known.
		Account:         strings.TrimSpace(record.AuthID),
		AuthID:          strings.TrimSpace(record.AuthID),
		DurationMS:      record.Latency.Milliseconds(),
		TokensIn:        breakdown.Input.TotalTokens,
		TokensOut:       breakdown.Output.TotalTokens,
		CacheRead:       breakdown.Input.CacheReadTokens,
		CacheCreation:   breakdown.Input.CacheWriteTokens,
		Reasoning:       breakdown.Output.ReasoningTokens,
		TTFTMS:          record.TTFT.Milliseconds(),
		APIKeyID:        APIKeyFingerprint(record.APIKey),
		APIKeyName:      MaskAPIKey(record.APIKey),
		CorrelationID:   correlationID,
		DetailState:     "pending",
		ReasoningEffort: strings.TrimSpace(record.ReasoningEffort),
		ResponseModel:   strings.TrimSpace(record.ResponseModel),
		UsageProvenance: "usage-record",
		UsageEvidence:   "breakdown:" + string(breakdown.Quality),
		CacheTierStatus: cacheCreationTierStatus(detail),
		publishedAt:     now,
		requestedAt:     requestedAt,
		latencyMS:       record.Latency.Milliseconds(),
		failStatus:      record.Fail.StatusCode,
		failBody:        record.Fail.Body,
		failCode:        record.Fail.Code,
		failed:          record.Failed,
	}
	if start, ok := logging.RequestStartTimeFromContext(ctx); ok {
		row.handlerStart = start
	}
	if record.Failed || strings.TrimSpace(record.Fail.Body) != "" {
		row.ErrorSummary = truncateRequestLogText(record.Fail.Body, requestLogErrorSummaryMax)
	}
	if breakdown.TotalTokens == 0 {
		row.UsageEvidence = "breakdown:empty"
	}
	row.RequestSummary = fmt.Sprintf("%s/%s", row.Provider, row.Model)
	if row.RequestedModel != "" && row.RequestedModel != row.Model {
		row.RequestSummary = fmt.Sprintf("%s/%s (requested %s)", row.Provider, row.Model, row.RequestedModel)
	}
	return row
}

// cacheCreationTierStatus renders the per-TTL cache-write breakdown
// (5m/30m/1h/12h, richer than Omniroute) as a compact string, or "none"
// when the upstream reported no cache-write tiers at all.
func cacheCreationTierStatus(detail coreusage.Detail) string {
	if detail.CacheCreation5mTokens == nil && detail.CacheCreation30mTokens == nil &&
		detail.CacheCreation1hTokens == nil && detail.CacheCreation12hTokens == nil {
		return "none"
	}
	tier := func(p *int64) int64 {
		if p == nil {
			return 0
		}
		return *p
	}
	return fmt.Sprintf("5m:%d,30m:%d,1h:%d,12h:%d",
		tier(detail.CacheCreation5mTokens),
		tier(detail.CacheCreation30mTokens),
		tier(detail.CacheCreation1hTokens),
		tier(detail.CacheCreation12hTokens),
	)
}

// truncateRequestLogText shortens text to max runes, marking truncation.
func truncateRequestLogText(text string, max int) string {
	text = strings.TrimSpace(text)
	if max <= 0 || len([]rune(text)) <= max {
		return text
	}
	return string([]rune(text)[:max]) + "…"
}
