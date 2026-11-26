package management

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"xinugate/internal/config"
	"xinugate/internal/usagehistory"
)

const testUsageStreamSecret = "test-stream-secret-please-ignore"

// newUsageStreamServer builds a real HTTP server serving only the usage
// stream behind the production management middleware.
func newUsageStreamServer(t *testing.T) *httptest.Server {
	t.Helper()
	t.Setenv("MANAGEMENT_PASSWORD", testUsageStreamSecret)
	h := NewHandlerWithoutConfigFilePath(&config.Config{}, nil)
	engine := gin.New()
	engine.GET("/v0/management/usage-stream", h.Middleware(), h.StreamUsageHistory)
	srv := httptest.NewServer(engine)
	t.Cleanup(srv.Close)
	return srv
}

// sseFrameReader reads an SSE stream line by line until the context ends.
type sseFrameReader struct {
	reader *bufio.Reader
	cancel context.CancelFunc
	resp   *http.Response
}

func openUsageStream(t *testing.T, srv *httptest.Server, key string) *sseFrameReader {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/v0/management/usage-stream?period=all", nil)
	if err != nil {
		t.Fatalf("build stream request: %v", err)
	}
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		cancel()
		t.Fatalf("open stream: %v", err)
	}
	return &sseFrameReader{reader: bufio.NewReader(resp.Body), cancel: cancel, resp: resp}
}

func (r *sseFrameReader) close() {
	_ = r.resp.Body.Close()
	r.cancel()
}

// nextDataFrame returns the next "data: {...}" payload, skipping heartbeat
// comment lines. It fails the test on timeout or EOF.
func (r *sseFrameReader) nextDataFrame(t *testing.T) string {
	t.Helper()
	for {
		line, err := r.reader.ReadString('\n')
		if err != nil {
			if err == io.EOF {
				t.Fatal("stream closed before a data frame arrived")
			}
			t.Fatalf("read stream frame: %v", err)
		}
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "data: ") {
			return strings.TrimSpace(strings.TrimPrefix(trimmed, "data: "))
		}
		// Heartbeat comments (": ...") and blank lines are skipped here.
	}
}

// nextHeartbeat waits for a ": heartbeat" comment line.
func (r *sseFrameReader) nextHeartbeat(t *testing.T) {
	t.Helper()
	for {
		line, err := r.reader.ReadString('\n')
		if err != nil {
			t.Fatalf("read stream for heartbeat: %v", err)
		}
		if strings.TrimSpace(line) == ": heartbeat" {
			return
		}
	}
}

func TestUsageStreamRequiresManagementAuth(t *testing.T) {
	store := withManagementUsageHistory(t)
	_ = store
	srv := newUsageStreamServer(t)

	for _, tc := range []struct {
		name string
		key  string
	}{
		{"no key", ""},
		{"wrong key", "not-the-secret"},
		{"client key style", "xg-test"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req, err := http.NewRequest(http.MethodGet, srv.URL+"/v0/management/usage-stream", nil)
			if err != nil {
				t.Fatalf("build request: %v", err)
			}
			if tc.key != "" {
				req.Header.Set("Authorization", "Bearer "+tc.key)
			}
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatalf("do request: %v", err)
			}
			defer resp.Body.Close()
			if resp.StatusCode != http.StatusUnauthorized {
				t.Errorf("status = %d, want 401", resp.StatusCode)
			}
		})
	}
}

func TestUsageStreamSnapshotThenLiveEvent(t *testing.T) {
	store := withManagementUsageHistory(t)
	base := time.Date(2026, 11, 25, 10, 15, 0, 0, time.UTC)
	store.Add(usagehistory.Sample{
		Timestamp:     base,
		Provider:      "openai-compatible-nous",
		Model:         "nous/deepseek-v3.2",
		UncachedInput: 1000,
		OutputTokens:  500,
		TotalTokens:   1500,
	})
	srv := newUsageStreamServer(t)

	stream := openUsageStream(t, srv, testUsageStreamSecret)
	defer stream.close()
	if ct := stream.resp.Header.Get("Content-Type"); ct != "text/event-stream" {
		t.Fatalf("Content-Type = %q, want text/event-stream", ct)
	}

	// Frame 1: snapshot with the pre-existing request in its totals.
	var snapshot struct {
		Type   string `json:"type"`
		Seq    int64  `json:"seq"`
		Totals struct {
			Requests    int64 `json:"requests"`
			InputTokens int64 `json:"input_tokens"`
		} `json:"totals"`
	}
	if err := json.Unmarshal([]byte(stream.nextDataFrame(t)), &snapshot); err != nil {
		t.Fatalf("decode snapshot frame: %v", err)
	}
	if snapshot.Type != "snapshot" {
		t.Fatalf("first frame type = %q, want snapshot", snapshot.Type)
	}
	if snapshot.Totals.Requests != 1 || snapshot.Totals.InputTokens != 1000 {
		t.Errorf("snapshot totals = %+v, want 1 request / 1000 input tokens", snapshot.Totals)
	}
	snapshotSeq := snapshot.Seq

	// A new request after connect arrives as a live event, well before any
	// 30s flush could have persisted it.
	eventTime := base.Add(30 * time.Minute)
	store.Add(usagehistory.Sample{
		Timestamp:     eventTime,
		Provider:      "openai-compatible-nous",
		Model:         "nous/deepseek-v3.2",
		UncachedInput: 2000,
		CacheRead:     500,
		OutputTokens:  250,
		CachedTokens:  500,
		TotalTokens:   2750,
	})
	var event usagehistory.UsageStreamEvent
	if err := json.Unmarshal([]byte(stream.nextDataFrame(t)), &event); err != nil {
		t.Fatalf("decode event frame: %v", err)
	}
	if event.Type != "event" {
		t.Errorf("event type = %q, want event", event.Type)
	}
	if event.Seq <= snapshotSeq {
		t.Errorf("event seq %d <= snapshot seq %d, want strictly greater", event.Seq, snapshotSeq)
	}
	if event.Timestamp != eventTime.Unix() {
		t.Errorf("event timestamp = %d, want %d", event.Timestamp, eventTime.Unix())
	}
	if event.Provider != "nous" {
		t.Errorf("event provider = %q, want nous", event.Provider)
	}
	if event.Model != "nous/deepseek-v3.2" || event.Family != "deepseek" {
		t.Errorf("event model/family = %q/%q, want nous/deepseek-v3.2/deepseek", event.Model, event.Family)
	}
	if event.Requests != 1 || event.Failed != 0 {
		t.Errorf("event requests/failed = %d/%d, want 1/0", event.Requests, event.Failed)
	}
	if event.InputTokens != 2500 || event.OutputTokens != 250 || event.CachedTokens != 500 || event.TotalTokens != 2750 {
		t.Errorf("event tokens = in %d out %d cached %d total %d, want 2500/250/500/2750",
			event.InputTokens, event.OutputTokens, event.CachedTokens, event.TotalTokens)
	}
	if event.CostUSD <= 0 {
		t.Errorf("event cost = %v, want > 0 for a priced model", event.CostUSD)
	}
}

func TestUsageStreamTwoSubscribersBothReceive(t *testing.T) {
	store := withManagementUsageHistory(t)
	srv := newUsageStreamServer(t)

	first := openUsageStream(t, srv, testUsageStreamSecret)
	defer first.close()
	second := openUsageStream(t, srv, testUsageStreamSecret)
	defer second.close()

	// Consume both snapshots.
	first.nextDataFrame(t)
	second.nextDataFrame(t)

	store.Add(usagehistory.Sample{
		Timestamp:     time.Now(),
		Provider:      "nous",
		Model:         "nous/deepseek-v3.2",
		UncachedInput: 10,
		OutputTokens:  5,
		TotalTokens:   15,
	})
	for name, stream := range map[string]*sseFrameReader{"first": first, "second": second} {
		var event usagehistory.UsageStreamEvent
		if err := json.Unmarshal([]byte(stream.nextDataFrame(t)), &event); err != nil {
			t.Fatalf("%s subscriber: decode event: %v", name, err)
		}
		if event.Type != "event" || event.Requests != 1 {
			t.Errorf("%s subscriber: event = %+v, want a single-request event", name, event)
		}
	}
}

func TestUsageStreamHeartbeat(t *testing.T) {
	previous := usageStreamHeartbeatInterval
	usageStreamHeartbeatInterval = 100 * time.Millisecond
	defer func() { usageStreamHeartbeatInterval = previous }()

	_ = withManagementUsageHistory(t)
	srv := newUsageStreamServer(t)
	stream := openUsageStream(t, srv, testUsageStreamSecret)
	defer stream.close()

	// Skip the snapshot frame, then a heartbeat comment must arrive.
	stream.nextDataFrame(t)
	stream.nextHeartbeat(t)
}

func TestUsageStreamDisabledReturns503(t *testing.T) {
	previous := usagehistory.Global()
	usagehistory.SetGlobal(nil)
	t.Cleanup(func() { usagehistory.SetGlobal(previous) })

	srv := newUsageStreamServer(t)
	req, err := http.NewRequest(http.MethodGet, srv.URL+"/v0/management/usage-stream", nil)
	if err != nil {
		t.Fatalf("build request: %v", err)
	}
	req.Header.Set("Authorization", "Bearer "+testUsageStreamSecret)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("do request: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusServiceUnavailable {
		t.Errorf("status = %d, want 503", resp.StatusCode)
	}
}
