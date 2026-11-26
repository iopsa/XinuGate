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

func TestRecentUsageEventsEmptyWhenNoEvents(t *testing.T) {
	store := newStreamTestStore(t)
	if got := store.RecentUsageEvents(); len(got) != 0 {
		t.Errorf("RecentUsageEvents = %d events, want 0", len(got))
	}
}

func TestRecentUsageEventsBuffersWithoutSubscribers(t *testing.T) {
	store := newStreamTestStore(t)
	// "Today" is fixed to 2026-11-26 WIB so the test does not depend on the
	// real clock; Add uses the sample timestamp, so nowFunc only affects
	// the today-filter inside RecentUsageEvents.
	store.nowFunc = func() time.Time {
		return time.Date(2026, 11, 26, 12, 0, 0, 0, time.FixedZone("WIB", 7*3600))
	}
	base := time.Date(2026, 11, 26, 5, 0, 0, 0, time.UTC) // 12:00 WIB
	for i := 1; i <= 3; i++ {
		store.Add(Sample{
			Timestamp:     base.Add(time.Duration(i) * time.Minute),
			Provider:      "nous",
			Model:         "m",
			UncachedInput: int64(i),
			TotalTokens:   int64(i),
		})
	}
	got := store.RecentUsageEvents()
	if len(got) != 3 {
		t.Fatalf("RecentUsageEvents = %d events, want 3", len(got))
	}
	for i, ev := range got {
		if ev.Seq != int64(i+1) {
			t.Errorf("event %d seq = %d, want %d", i, ev.Seq, i+1)
		}
		if ev.Type != "event" {
			t.Errorf("event %d type = %q, want event (re-typing to replay is the handler's job)", i, ev.Type)
		}
		if ev.InputTokens != int64(i+1) {
			t.Errorf("event %d input tokens = %d, want %d", i, ev.InputTokens, i+1)
		}
	}
}

func TestRecentUsageEventsCapsAt100(t *testing.T) {
	store := newStreamTestStore(t)
	store.nowFunc = func() time.Time {
		return time.Date(2026, 11, 26, 12, 0, 0, 0, time.FixedZone("WIB", 7*3600))
	}
	base := time.Date(2026, 11, 26, 5, 0, 0, 0, time.UTC) // 12:00 WIB
	for i := 1; i <= maxUsageStreamRecentEvents+5; i++ {
		store.Add(Sample{
			Timestamp:     base.Add(time.Duration(i) * time.Second),
			Provider:      "nous",
			Model:         "m",
			UncachedInput: int64(i),
			TotalTokens:   int64(i),
		})
	}
	got := store.RecentUsageEvents()
	if len(got) != maxUsageStreamRecentEvents {
		t.Fatalf("RecentUsageEvents = %d events, want %d", len(got), maxUsageStreamRecentEvents)
	}
	if got[0].Seq != 6 || got[len(got)-1].Seq != int64(maxUsageStreamRecentEvents+5) {
		t.Errorf("buffer seqs = %d..%d, want 6..%d", got[0].Seq, got[len(got)-1].Seq, maxUsageStreamRecentEvents+5)
	}
}

func TestRecentUsageEventsResetsOnWIBDayChange(t *testing.T) {
	store := newStreamTestStore(t)
	store.nowFunc = func() time.Time {
		return time.Date(2026, 11, 26, 0, 30, 0, 0, time.FixedZone("WIB", 7*3600))
	}
	// 23:30 WIB Nov 25 (16:30 UTC), then 00:30 WIB Nov 26 (17:30 UTC Nov 25).
	store.Add(Sample{Timestamp: time.Date(2026, 11, 25, 16, 30, 0, 0, time.UTC), Provider: "nous", Model: "m", UncachedInput: 1, TotalTokens: 1})
	store.Add(Sample{Timestamp: time.Date(2026, 11, 25, 17, 30, 0, 0, time.UTC), Provider: "nous", Model: "m", UncachedInput: 2, TotalTokens: 2})
	got := store.RecentUsageEvents()
	if len(got) != 1 {
		t.Fatalf("RecentUsageEvents = %d events, want 1 (only the new-day event)", len(got))
	}
	if got[0].Seq != 2 || got[0].InputTokens != 2 {
		t.Errorf("buffered event = seq %d in %d, want seq 2 in 2", got[0].Seq, got[0].InputTokens)
	}
}

func TestRecentUsageEventsFiltersOutEarlierDay(t *testing.T) {
	store := newStreamTestStore(t)
	// One event on Nov 25 WIB; "today" is already Nov 26 WIB and no new-day
	// event has arrived yet to reset the buffer — the safety net in
	// RecentUsageEvents must still hide yesterday's rows.
	store.Add(Sample{Timestamp: time.Date(2026, 11, 25, 16, 30, 0, 0, time.UTC), Provider: "nous", Model: "m", UncachedInput: 1, TotalTokens: 1})
	store.nowFunc = func() time.Time {
		return time.Date(2026, 11, 26, 0, 30, 0, 0, time.FixedZone("WIB", 7*3600))
	}
	if got := store.RecentUsageEvents(); len(got) != 0 {
		t.Errorf("RecentUsageEvents = %d events, want 0 (yesterday's events must not replay)", len(got))
	}
}

func TestRecentUsageEventsReturnsCopy(t *testing.T) {
	store := newStreamTestStore(t)
	store.nowFunc = func() time.Time {
		return time.Date(2026, 11, 26, 12, 0, 0, 0, time.FixedZone("WIB", 7*3600))
	}
	store.Add(Sample{Timestamp: time.Date(2026, 11, 26, 5, 0, 0, 0, time.UTC), Provider: "nous", Model: "m", UncachedInput: 7, TotalTokens: 7})
	got := store.RecentUsageEvents()
	if len(got) != 1 {
		t.Fatalf("RecentUsageEvents = %d events, want 1", len(got))
	}
	got[0].InputTokens = 999
	if again := store.RecentUsageEvents(); len(again) != 1 || again[0].InputTokens != 7 {
		t.Errorf("mutating the returned slice changed the buffer: %v", again)
	}
}
