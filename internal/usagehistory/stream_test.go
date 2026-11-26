package usagehistory

import (
	"path/filepath"
	"testing"
	"time"
)

func TestCanonicalProviderID(t *testing.T) {
	cases := []struct{ in, want string }{
		{"openai-compatible-nous", "nous"},
		{"OpenAI-Compatible-Nous", "nous"},
		{"openai-compatible-openai-compatible-x", "openai-compatible-x"},
		{"nous", "nous"},
		{"antigravity", "antigravity"},
		{"  openai-compatible-kimi  ", "kimi"},
		{"", ""},
	}
	for _, tc := range cases {
		if got := CanonicalProviderID(tc.in); got != tc.want {
			t.Errorf("CanonicalProviderID(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestModelFamily(t *testing.T) {
	cases := []struct{ in, want string }{
		{"tencent/hy4-flash:free", "hy4"},
		{"qwen/qwen4-max:free", "qwen4"},
		{"gemini-3.7-flash-high", "gemini"},
		{"gpt-4o", "gpt"},
		{"", "other"},
	}
	for _, tc := range cases {
		if got := ModelFamily(tc.in); got != tc.want {
			t.Errorf("ModelFamily(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func newStreamTestStore(t *testing.T) *Store {
	t.Helper()
	return NewStore(filepath.Join(t.TempDir(), "usage-history.json"), 0)
}

func TestStoreAddPublishesUsageEvent(t *testing.T) {
	store := newStreamTestStore(t)
	ch, cancel, err := store.SubscribeUsageStream()
	if err != nil {
		t.Fatalf("SubscribeUsageStream: %v", err)
	}
	defer cancel()

	base := time.Date(2026, 11, 25, 10, 15, 0, 0, time.UTC)
	store.Add(Sample{
		Timestamp:     base,
		Provider:      "OpenAI-Compatible-Nous",
		Model:         "nous/deepseek-v3.2",
		UncachedInput: 1000,
		CacheRead:     200,
		CacheWrite:    50,
		CachedTokens:  200,
		OutputTokens:  500,
		TotalTokens:   1750,
	})

	select {
	case ev := <-ch:
		if ev.Type != "event" {
			t.Errorf("event type = %q, want event", ev.Type)
		}
		if ev.Seq != 1 {
			t.Errorf("event seq = %d, want 1", ev.Seq)
		}
		if ev.Timestamp != base.Unix() {
			t.Errorf("event timestamp = %d, want %d", ev.Timestamp, base.Unix())
		}
		if ev.Provider != "nous" {
			t.Errorf("event provider = %q, want nous (canonical)", ev.Provider)
		}
		if ev.Model != "nous/deepseek-v3.2" {
			t.Errorf("event model = %q, want nous/deepseek-v3.2", ev.Model)
		}
		if ev.Family != "deepseek" {
			t.Errorf("event family = %q, want deepseek", ev.Family)
		}
		if ev.Requests != 1 || ev.Failed != 0 {
			t.Errorf("event requests/failed = %d/%d, want 1/0", ev.Requests, ev.Failed)
		}
		if ev.InputTokens != 1250 {
			t.Errorf("event input tokens = %d, want 1250 (uncached+cacheRead+cacheWrite)", ev.InputTokens)
		}
		if ev.OutputTokens != 500 || ev.CachedTokens != 200 || ev.TotalTokens != 1750 {
			t.Errorf("event tokens = out %d cached %d total %d, want 500/200/1750",
				ev.OutputTokens, ev.CachedTokens, ev.TotalTokens)
		}
		// deepseek has a known rate (0.27 in / 1.1 out per 1M), so the
		// event must carry the same cost the aggregate stores.
		if ev.CostUSD <= 0 {
			t.Errorf("event cost = %v, want > 0 for a priced model", ev.CostUSD)
		}
		if got := store.Snapshot(); len(got) != 1 || got[0].CostUSD != ev.CostUSD {
			t.Errorf("aggregate cost %v != event cost %v", got[0].CostUSD, ev.CostUSD)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for usage stream event")
	}

	// A failed request publishes failed=1 and still counts the request.
	store.Add(Sample{
		Timestamp:     base.Add(time.Minute),
		Provider:      "nous",
		Model:         "nous/deepseek-v3.2",
		Failed:        true,
		UncachedInput: 10,
		OutputTokens:  0,
		TotalTokens:   10,
	})
	select {
	case ev := <-ch:
		if ev.Failed != 1 || ev.Requests != 1 {
			t.Errorf("failed event requests/failed = %d/%d, want 1/1", ev.Requests, ev.Failed)
		}
		if ev.Seq != 2 {
			t.Errorf("second event seq = %d, want 2", ev.Seq)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for failed usage stream event")
	}
}

func TestStoreAddPublishesFreeModelAtZeroCost(t *testing.T) {
	store := newStreamTestStore(t)
	ch, cancel, err := store.SubscribeUsageStream()
	if err != nil {
		t.Fatalf("SubscribeUsageStream: %v", err)
	}
	defer cancel()

	store.Add(Sample{
		Timestamp:     time.Date(2026, 11, 25, 10, 15, 0, 0, time.UTC),
		Provider:      "opencodeFree",
		Model:         "oc/big-pickle",
		UncachedInput: 100,
		OutputTokens:  50,
		TotalTokens:   150,
	})
	select {
	case ev := <-ch:
		if ev.CostUSD != 0 {
			t.Errorf("free model event cost = %v, want 0", ev.CostUSD)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for usage stream event")
	}
}

func TestUsageStreamSequenceAdvancesWithoutSubscribers(t *testing.T) {
	store := newStreamTestStore(t)
	store.Add(Sample{Timestamp: time.Now(), Provider: "nous", Model: "m", UncachedInput: 1, TotalTokens: 1})
	store.Add(Sample{Timestamp: time.Now(), Provider: "nous", Model: "m", UncachedInput: 1, TotalTokens: 1})
	if seq := store.LastUsageEventSeq(); seq != 2 {
		t.Errorf("LastUsageEventSeq = %d, want 2", seq)
	}
	// A subscriber joining later starts at the current watermark.
	ch, cancel, err := store.SubscribeUsageStream()
	if err != nil {
		t.Fatalf("SubscribeUsageStream: %v", err)
	}
	defer cancel()
	store.Add(Sample{Timestamp: time.Now(), Provider: "nous", Model: "m", UncachedInput: 1, TotalTokens: 1})
	select {
	case ev := <-ch:
		if ev.Seq != 3 {
			t.Errorf("event seq after late subscribe = %d, want 3", ev.Seq)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for usage stream event")
	}
}

func TestUsageStreamSlowSubscriberIsDroppedWithoutBlocking(t *testing.T) {
	store := newStreamTestStore(t)
	ch, cancel, err := store.SubscribeUsageStream()
	if err != nil {
		t.Fatalf("SubscribeUsageStream: %v", err)
	}
	defer cancel()

	// Flood the subscriber without ever reading: publish must return
	// promptly every time (never block the request path) and the slow
	// subscriber must eventually be dropped.
	done := make(chan struct{})
	go func() {
		defer close(done)
		for i := 0; i < usageStreamSubscriberBuffer+10; i++ {
			store.Add(Sample{Timestamp: time.Now(), Provider: "nous", Model: "m", UncachedInput: 1, TotalTokens: 1})
		}
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("publishing blocked on a slow subscriber")
	}

	// The buffer held 64 events, then the subscriber was dropped and its
	// channel closed. Drain what was buffered and confirm the close.
	drained := 0
	for range ch {
		drained++
		if drained > usageStreamSubscriberBuffer {
			t.Fatalf("drained %d events, more than the %d buffer", drained, usageStreamSubscriberBuffer)
		}
	}
	if drained != usageStreamSubscriberBuffer {
		t.Errorf("drained %d buffered events, want %d", drained, usageStreamSubscriberBuffer)
	}
	if got := store.UsageStreamSubscriberCount(); got != 0 {
		t.Errorf("subscriber count after drop = %d, want 0", got)
	}
	if seq := store.LastUsageEventSeq(); seq != int64(usageStreamSubscriberBuffer+10) {
		t.Errorf("LastUsageEventSeq = %d, want %d", seq, usageStreamSubscriberBuffer+10)
	}
}

func TestUsageStreamSubscriberCap(t *testing.T) {
	store := newStreamTestStore(t)
	cancels := make([]func(), 0, MaxUsageStreamSubscribers)
	for i := 0; i < MaxUsageStreamSubscribers; i++ {
		_, cancel, err := store.SubscribeUsageStream()
		if err != nil {
			t.Fatalf("subscribe %d: %v", i, err)
		}
		cancels = append(cancels, cancel)
	}
	if _, _, err := store.SubscribeUsageStream(); err == nil {
		t.Errorf("subscribe past cap %d succeeded, want an error", MaxUsageStreamSubscribers)
	}
	// Freeing one slot admits a new subscriber.
	cancels[0]()
	if _, cancel, err := store.SubscribeUsageStream(); err != nil {
		t.Errorf("subscribe after a cancel failed: %v", err)
	} else {
		cancels = append(cancels, cancel)
	}
	for _, cancel := range cancels {
		cancel()
	}
	if got := store.UsageStreamSubscriberCount(); got != 0 {
		t.Errorf("subscriber count after all cancels = %d, want 0", got)
	}
}

func TestUsageStreamUnsubscribe(t *testing.T) {
	store := newStreamTestStore(t)
	ch, cancel, err := store.SubscribeUsageStream()
	if err != nil {
		t.Fatalf("SubscribeUsageStream: %v", err)
	}
	cancel()
	if got := store.UsageStreamSubscriberCount(); got != 0 {
		t.Errorf("subscriber count after cancel = %d, want 0", got)
	}
	// The channel is closed on cancel, so a range over it ends.
	if _, ok := <-ch; ok {
		t.Errorf("cancelled subscriber channel still open")
	}
	// Publishing after every subscriber left is a no-op and never blocks.
	store.Add(Sample{Timestamp: time.Now(), Provider: "nous", Model: "m", UncachedInput: 1, TotalTokens: 1})
}
