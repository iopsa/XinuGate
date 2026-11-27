package usagehistory

import (
	"math"
	"path/filepath"
	"testing"
	"time"
)

// TestRequestLogEstimatedCostMirrorsBucketCost proves the request-log cost
// recompute used by the usage-analytics endpoint (apiKeyIds mode) agrees
// with the bucket cost Store.Add computes for the same token split.
func TestRequestLogEstimatedCostMirrorsBucketCost(t *testing.T) {
	store := NewStore(filepath.Join(t.TempDir(), "usage-history.json"), 0)
	hour := time.Now().UTC().Truncate(time.Hour)
	// Priced model: claude-sonnet-4 -> input 3.0, output 15.0 per 1M.
	// estimateCost: 1.0*3.0 + 0.5*0.3 + 0.1*3.0 + 0.2*15.0 = 6.45.
	store.Add(Sample{
		Timestamp: hour, Provider: "anthropic", Model: "claude-sonnet-4",
		UncachedInput: 1_000_000, CacheRead: 500_000, CacheWrite: 100_000,
		CachedTokens: 500_000, OutputTokens: 200_000, TotalTokens: 1_800_000,
	})
	buckets := store.Snapshot()
	if len(buckets) != 1 {
		t.Fatalf("buckets = %d, want 1", len(buckets))
	}
	bucketCost := buckets[0].CostUSD
	if math.Abs(bucketCost-6.45) > 1e-9 {
		t.Fatalf("bucket cost = %v, want 6.45", bucketCost)
	}
	row := &RequestLog{
		Provider: "anthropic", Model: "claude-sonnet-4",
		TokensIn: 1_600_000, TokensOut: 200_000, CacheRead: 500_000, CacheCreation: 100_000,
	}
	if got := row.EstimatedCost(); got != bucketCost {
		t.Fatalf("EstimatedCost = %v, want bucket cost %v", got, bucketCost)
	}

	free := &RequestLog{Provider: "nous", Model: "tencent/hy4-flash:free", TokensIn: 1000, TokensOut: 1000}
	if got := free.EstimatedCost(); got != 0 {
		t.Fatalf("free model EstimatedCost = %v, want 0", got)
	}
	freeProvider := &RequestLog{Provider: "opencodefree", Model: "claude-sonnet-4", TokensIn: 1000, TokensOut: 1000}
	if got := freeProvider.EstimatedCost(); got != 0 {
		t.Fatalf("free provider EstimatedCost = %v, want 0", got)
	}
	unknown := &RequestLog{Provider: "nous", Model: "some-unknown-model-xyz", TokensIn: 1000, TokensOut: 1000}
	if got := unknown.EstimatedCost(); got != 0 {
		t.Fatalf("unknown model EstimatedCost = %v, want 0", got)
	}
	var nilRow *RequestLog
	if got := nilRow.EstimatedCost(); got != 0 {
		t.Fatalf("nil row EstimatedCost = %v, want 0", got)
	}
}

// TestAllRequestLogsSince returns every row at or after the cutoff, oldest
// first, without the 500-row page cap of ListRequestLogs.
func TestAllRequestLogsSince(t *testing.T) {
	store, _ := newRequestLogTestStore(t)
	now := time.Now()
	finalizeTestRow(t, store, testRequestLogRow("r-old", "t-old", now.Add(-72*time.Hour)), 200)
	finalizeTestRow(t, store, testRequestLogRow("r-mid", "t-mid", now.Add(-48*time.Hour)), 200)
	finalizeTestRow(t, store, testRequestLogRow("r-new", "t-new", now.Add(-1*time.Hour)), 200)

	rows, err := store.AllRequestLogsSince(now.Add(-50 * time.Hour).UnixMilli())
	if err != nil {
		t.Fatalf("AllRequestLogsSince: %v", err)
	}
	if len(rows) != 2 {
		t.Fatalf("rows = %d, want 2 (48h and 1h rows)", len(rows))
	}
	if rows[0].ID != "r-mid" || rows[1].ID != "r-new" {
		t.Fatalf("rows = [%s %s], want [r-mid r-new] (oldest first)", rows[0].ID, rows[1].ID)
	}

	rows, err = store.AllRequestLogsSince(now.Add(1 * time.Hour).UnixMilli())
	if err != nil {
		t.Fatalf("AllRequestLogsSince future: %v", err)
	}
	if len(rows) != 0 {
		t.Fatalf("future cutoff rows = %d, want 0", len(rows))
	}

	// A store without SQLite (JSON path) returns no rows, no error.
	jsonStore := NewStore(filepath.Join(t.TempDir(), "usage-history.json"), 0)
	rows, err = jsonStore.AllRequestLogsSince(0)
	if err != nil || len(rows) != 0 {
		t.Fatalf("JSON store rows = %d err = %v, want 0/nil", len(rows), err)
	}
}
