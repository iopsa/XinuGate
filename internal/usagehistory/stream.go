// Live usage stream: a per-request event feed broadcast to SSE subscribers.
//
// The usage store only flushes hourly aggregates to SQLite every 30s, so a
// client polling the aggregates can never see a request sooner than that.
// The stream taps the sample BEFORE aggregation (Store.Add) and pushes one
// small event per completed request, so the Usage page can update live.
//
// Broadcast must never slow the chat path: fan-out is non-blocking, each
// subscriber has a bounded buffer, and a subscriber whose buffer is full is
// dropped (its channel is closed) instead of stalling the publisher. The
// subscriber set itself is capped so a burst of dashboard tabs cannot grow
// memory without bound.
package usagehistory

import (
	"errors"
	"strings"
)

// MaxUsageStreamSubscribers caps concurrent SSE subscribers to the usage
// stream. Dashboards are the only consumer; 32 leaves ample headroom for
// several open tabs while bounding per-subscriber buffer memory.
const MaxUsageStreamSubscribers = 32

// usageStreamSubscriberBuffer bounds how many events one slow subscriber may
// lag behind before it is dropped. At the observed traffic (~1 request per
// few seconds worst case) this is minutes of slack; a client that cannot keep
// up reconnects and re-syncs from the snapshot event instead.
const usageStreamSubscriberBuffer = 64

// UsageStreamEvent is one completed request, pushed to stream subscribers as
// soon as it is folded into the hourly rollup. It carries no credential, no
// request/response content and no client key material — only the counters the
// aggregates themselves store.
type UsageStreamEvent struct {
	// Type is "event" for a single request. Snapshots use a different
	// envelope built by the management handler.
	Type string `json:"type"`
	// Seq is a per-process monotonic sequence number. Clients use it to
	// drop stream deltas that a later poll snapshot already contains, so a
	// delta is never counted twice.
	Seq int64 `json:"seq"`
	// Timestamp is the request time as Unix seconds (UTC).
	Timestamp int64 `json:"timestamp"`
	// Provider is the canonical provider id (same canonicalisation as the
	// dashboard's daily provider merge: lowercase, one
	// "openai-compatible-" prefix stripped).
	Provider string `json:"provider"`
	Model    string `json:"model"`
	// Family is the chart family of the model (same reduction as the
	// usage-history timeline: provider prefix stripped, ":variant"
	// dropped, first hyphen segment).
	Family string `json:"family"`
	// Requests is always 1: the event is one completed request.
	Requests int64 `json:"requests"`
	// Failed is 1 when the request failed, 0 otherwise.
	Failed int `json:"failed"`
	// InputTokens is uncached + cache-read + cache-write input tokens,
	// matching the aggregate's input_tokens column.
	InputTokens  int64   `json:"input_tokens"`
	OutputTokens int64   `json:"output_tokens"`
	CachedTokens int64   `json:"cached_tokens"`
	TotalTokens  int64   `json:"total_tokens"`
	CostUSD      float64 `json:"cost_usd"`
}

// CanonicalProviderID reduces a raw provider id to the id the dashboard
// merges on: lowercase, with one leading "openai-compatible-" prefix
// stripped. Mirrors canonicalProviderId in the dashboard (dailyTraffic.ts,
// usageView.ts) — keep the three in sync.
func CanonicalProviderID(id string) string {
	lower := strings.ToLower(strings.TrimSpace(id))
	return strings.TrimPrefix(lower, "openai-compatible-")
}

// ModelFamily reduces a model id to its chart family: strip a provider
// prefix (after the last "/"), drop a trailing ":..." variant suffix, and
// keep the first hyphen segment, lowercased. Mirrors modelFamilyName in the
// management handlers — keep the two in sync.
func ModelFamily(model string) string {
	raw := strings.TrimSpace(model)
	if raw == "" {
		return "other"
	}
	if i := strings.LastIndex(raw, "/"); i >= 0 {
		raw = raw[i+1:]
	}
	if i := strings.Index(raw, ":"); i >= 0 {
		raw = raw[:i]
	}
	first := strings.SplitN(strings.ToLower(raw), "-", 2)[0]
	if first == "" {
		return "other"
	}
	return first
}

// SubscribeUsageStream registers a live event channel. The caller must invoke
// the returned cancel function on disconnect. It returns an error when the
// subscriber cap is reached.
func (s *Store) SubscribeUsageStream() (<-chan UsageStreamEvent, func(), error) {
	if s == nil {
		return nil, nil, errors.New("usagehistory: store is nil")
	}
	s.streamMu.Lock()
	defer s.streamMu.Unlock()
	if s.streamSubs == nil {
		s.streamSubs = make(map[int]chan UsageStreamEvent)
	}
	if len(s.streamSubs) >= MaxUsageStreamSubscribers {
		return nil, nil, errors.New("usagehistory: too many usage stream subscribers")
	}
	id := s.streamNext
	s.streamNext++
	ch := make(chan UsageStreamEvent, usageStreamSubscriberBuffer)
	s.streamSubs[id] = ch
	cancel := func() {
		s.streamMu.Lock()
		defer s.streamMu.Unlock()
		if existing, ok := s.streamSubs[id]; ok {
			delete(s.streamSubs, id)
			close(existing)
		}
	}
	return ch, cancel, nil
}

// UsageStreamSubscriberCount reports how many live subscribers exist.
func (s *Store) UsageStreamSubscriberCount() int {
	if s == nil {
		return 0
	}
	s.streamMu.Lock()
	defer s.streamMu.Unlock()
	return len(s.streamSubs)
}

// LastUsageEventSeq reports the sequence number of the most recently
// published event (0 when nothing was published yet). Poll snapshots carry
// this value so clients can tell which stream deltas the snapshot already
// contains.
func (s *Store) LastUsageEventSeq() int64 {
	if s == nil {
		return 0
	}
	s.streamMu.Lock()
	defer s.streamMu.Unlock()
	return s.streamSeq
}

// publishUsageEvent fans one event out to all subscribers without blocking.
// A subscriber whose buffer is full is dropped (its channel is closed and it
// is removed) so a slow reader can never stall request handling. Called from
// Store.Add, on the request path — it must stay cheap: with no subscribers
// it is a single lock acquisition and a length check.
func (s *Store) publishUsageEvent(event UsageStreamEvent) {
	s.streamMu.Lock()
	// The sequence advances for every event folded into the store, even
	// with no subscribers, so LastUsageEventSeq is always a true watermark
	// of what a poll snapshot contains.
	s.streamSeq++
	event.Seq = s.streamSeq
	if len(s.streamSubs) == 0 {
		s.streamMu.Unlock()
		return
	}
	drop := make([]int, 0, 2)
	for id, ch := range s.streamSubs {
		select {
		case ch <- event:
		default:
			drop = append(drop, id)
		}
	}
	for _, id := range drop {
		if ch, ok := s.streamSubs[id]; ok {
			delete(s.streamSubs, id)
			close(ch)
		}
	}
	s.streamMu.Unlock()
}
