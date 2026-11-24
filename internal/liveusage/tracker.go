// Package liveusage tracks in-flight provider requests and recent completions
// for the dashboard's real-time usage feed. It mirrors XRoute's usagetracker:
// subscribers receive a full snapshot whenever the feed changes.
package liveusage

import (
	"context"
	"sync"
	"time"
)

const recentCap = 50

type ActiveRequest struct {
	Model    string `json:"model"`
	Provider string `json:"provider"`
	Account  string `json:"account"`
	Count    int    `json:"count"`
}

type RecentRequest struct {
	Timestamp        string `json:"timestamp"`
	Model            string `json:"model"`
	Provider         string `json:"provider"`
	PromptTokens     int64  `json:"promptTokens"`
	CompletionTokens int64  `json:"completionTokens"`
	CachedTokens     int64  `json:"cachedTokens"`
	Status           string `json:"status"`
}

type Snapshot struct {
	ActiveRequests []ActiveRequest `json:"activeRequests"`
	RecentRequests []RecentRequest `json:"recentRequests"`
	ErrorProvider  string          `json:"errorProvider"`
}

type inflightKey struct {
	provider string
	model    string
	account  string
}

type Tracker struct {
	mu            sync.Mutex
	inflight      map[inflightKey]int
	recent        []RecentRequest
	errorProvider string
	subscribers   map[chan Snapshot]struct{}
}

func NewTracker() *Tracker {
	return &Tracker{
		inflight:    make(map[inflightKey]int),
		subscribers: make(map[chan Snapshot]struct{}),
	}
}

var defaultTracker = NewTracker()

func Default() *Tracker { return defaultTracker }

func (t *Tracker) Begin(provider, model, account string) {
	t.mu.Lock()
	key := inflightKey{provider: provider, model: model, account: account}
	t.inflight[key]++
	t.mu.Unlock()
	t.broadcast()
}

func (t *Tracker) End(provider, model, account string) {
	t.mu.Lock()
	key := inflightKey{provider: provider, model: model, account: account}
	if count := t.inflight[key]; count > 0 {
		t.inflight[key] = count - 1
		if t.inflight[key] == 0 {
			delete(t.inflight, key)
		}
	}
	t.mu.Unlock()
	t.broadcast()
}

func (t *Tracker) PushRecent(detail RecentRequest) {
	t.mu.Lock()
	t.recent = append(t.recent, detail)
	if len(t.recent) > recentCap {
		t.recent = append([]RecentRequest(nil), t.recent[len(t.recent)-recentCap:]...)
	}
	if detail.Status == "ok" || detail.Status == "success" {
		// A later success from the same provider clears the error marker;
		// otherwise a single old failure would tint the node red forever.
		if t.errorProvider == detail.Provider {
			t.errorProvider = ""
		}
	} else {
		t.errorProvider = detail.Provider
	}
	t.mu.Unlock()
	t.broadcast()
}

func (t *Tracker) Snapshot() Snapshot {
	t.mu.Lock()
	defer t.mu.Unlock()

	active := make([]ActiveRequest, 0, len(t.inflight))
	for key, count := range t.inflight {
		active = append(active, ActiveRequest{
			Provider: key.provider,
			Model:    key.model,
			Account:  key.account,
			Count:    count,
		})
	}
	recent := make([]RecentRequest, len(t.recent))
	copy(recent, t.recent)
	for i, j := 0, len(recent)-1; i < j; i, j = i+1, j-1 {
		recent[i], recent[j] = recent[j], recent[i]
	}
	return Snapshot{
		ActiveRequests: active,
		RecentRequests: recent,
		ErrorProvider:  t.errorProvider,
	}
}

func (t *Tracker) Subscribe() (<-chan Snapshot, func()) {
	ch := make(chan Snapshot, 1)
	t.mu.Lock()
	t.subscribers[ch] = struct{}{}
	t.mu.Unlock()

	ch <- t.Snapshot()
	return ch, func() {
		t.mu.Lock()
		if _, ok := t.subscribers[ch]; ok {
			delete(t.subscribers, ch)
			close(ch)
		}
		t.mu.Unlock()
	}
}

func (t *Tracker) broadcast() {
	snapshot := t.Snapshot()
	t.mu.Lock()
	for ch := range t.subscribers {
		select {
		case ch <- snapshot:
		default:
			// Keep only the newest snapshot when a slow subscriber lags.
			select {
			case <-ch:
			default:
			}
			select {
			case ch <- snapshot:
			default:
			}
		}
	}
	t.mu.Unlock()
}

// Scope carries the identity of one in-flight request from the API handler
// (where it starts and ends) down to the conductor (where the provider is
// selected). A pointer is used so the conductor can fill it without replacing
// the immutable context held by the caller.
type Scope struct {
	mu       sync.Mutex
	provider string
	model    string
	account  string
	started  bool
}

type scopeKey struct{}

func WithScope(ctx context.Context, scope *Scope) context.Context {
	return context.WithValue(ctx, scopeKey{}, scope)
}

func ScopeFrom(ctx context.Context) *Scope {
	scope, _ := ctx.Value(scopeKey{}).(*Scope)
	return scope
}

func (s *Scope) Begin(provider, model, account string) {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.provider, s.model, s.account = provider, model, account
	s.started = true
	s.mu.Unlock()
	Default().Begin(provider, model, account)
}

func (s *Scope) End() {
	if s == nil {
		return
	}
	s.mu.Lock()
	if !s.started {
		s.mu.Unlock()
		return
	}
	s.started = false
	provider, model, account := s.provider, s.model, s.account
	s.mu.Unlock()
	Default().End(provider, model, account)
}

// Now is kept for tests that need a stable clock around feed timestamps.
var Now = time.Now
