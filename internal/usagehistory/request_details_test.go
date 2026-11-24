package usagehistory

import (
	"fmt"
	"path/filepath"
	"testing"
	"time"
)

func TestRecentDetailsRingOrderAndCap(t *testing.T) {
	store := NewStore(filepath.Join(t.TempDir(), "usage.json"), 0)
	base := time.Date(2026, 11, 24, 10, 0, 0, 0, time.UTC)
	store.nowFunc = fixedClock(base)

	for i := 0; i < requestDetailRingCap+5; i++ {
		store.AddDetail(RequestDetail{
			Timestamp:    base.Add(time.Duration(i) * time.Second).Format(time.RFC3339),
			Provider:     "nous",
			Model:        fmt.Sprintf("model-%02d", i),
			PromptTokens: int64(i),
			Status:       "success",
		})
	}

	details := store.RecentDetails(3)
	if len(details) != 3 {
		t.Fatalf("expected 3 details, got %d", len(details))
	}
	if details[0].Model != "model-54" || details[2].Model != "model-52" {
		t.Fatalf("unexpected newest-first order: %+v", details)
	}
	if details[0].PromptTokens != 54 {
		t.Errorf("unexpected prompt tokens: %d", details[0].PromptTokens)
	}
	if all := store.RecentDetails(0); len(all) != requestDetailRingCap {
		t.Errorf("expected ring cap %d, got %d", requestDetailRingCap, len(all))
	}
}

func TestActiveRequestsWindow(t *testing.T) {
	store := NewStore(filepath.Join(t.TempDir(), "usage.json"), 0)
	base := time.Date(2026, 11, 24, 10, 0, 0, 0, time.UTC)
	store.nowFunc = fixedClock(base)

	store.AddDetail(RequestDetail{
		Timestamp: base.Format(time.RFC3339),
		Provider:  "Nous",
		Model:     "big-pickle",
		Status:    "success",
	})

	active := store.ActiveRequests(base.Add(5 * time.Second))
	if len(active) != 1 || active[0].Provider != "nous" || active[0].Count != 1 {
		t.Fatalf("expected one active nous provider, got %+v", active)
	}
	if stale := store.ActiveRequests(base.Add(activeWindow + time.Second)); len(stale) != 0 {
		t.Fatalf("expected no active providers after the window, got %+v", stale)
	}
}

func TestRequestDetailsPersistInSQLiteAndClear(t *testing.T) {
	path := filepath.Join(t.TempDir(), "usage.sqlite")
	base := time.Date(2026, 11, 24, 10, 0, 0, 0, time.UTC)

	store := NewStore(path, 0)
	store.nowFunc = fixedClock(base)
	store.AddDetail(RequestDetail{
		Timestamp:        base.Format(time.RFC3339),
		Provider:         "antigravity",
		Model:            "gemini-4-carbon",
		PromptTokens:     5125,
		CompletionTokens: 23,
		Status:           "success",
	})
	if err := store.Close(); err != nil {
		t.Fatalf("close store: %v", err)
	}

	reopened := NewStore(path, 0)
	reopened.nowFunc = fixedClock(base)
	defer reopened.Close()
	details := reopened.RecentDetails(5)
	if len(details) != 1 || details[0].Model != "gemini-4-carbon" || details[0].PromptTokens != 5125 {
		t.Fatalf("expected persisted detail, got %+v", details)
	}

	if err := reopened.Clear(); err != nil {
		t.Fatalf("clear store: %v", err)
	}
	if got := reopened.RecentDetails(5); len(got) != 0 {
		t.Fatalf("expected details cleared, got %+v", got)
	}
}
