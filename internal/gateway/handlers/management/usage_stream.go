package management

import (
	"fmt"
	"io"
	"net/http"
	"time"

	"github.com/MoeForge/moego/json"
	"github.com/gin-gonic/gin"
	"xinugate/internal/logging"
	"xinugate/internal/usagehistory"
)

// usageStreamHeartbeatInterval keeps idle SSE connections alive through
// proxies that drop quiet streams. Overridable by tests so a heartbeat can
// be observed without waiting out the production interval.
var usageStreamHeartbeatInterval = 15 * time.Second

// usageStreamSnapshotEvent is the first frame of a usage stream: the same
// aggregated response as GET /usage-history for the requested ?period=, so a
// client (re)connecting starts from a correct baseline and can then apply
// the live delta events that follow it.
type usageStreamSnapshotEvent struct {
	Type string `json:"type"`
	Seq  int64  `json:"seq"`
	usageHistoryResponse
}

// StreamUsageHistory streams live usage events via Server-Sent Events (SSE).
//
// Frame 1 is a "snapshot" event (current totals/by-model/timeline for
// ?period=, default all). Between the snapshot and the live deltas, the
// server replays today's buffered events as "replay" frames (row list only,
// never merged into totals) so a reconnecting dashboard sees the rows it
// missed instead of an empty Live Requests panel. Every completed request
// after that arrives as one "event" frame with its token counts and
// estimated cost, pushed the moment the request is folded into the rollup
// — not after the 30s SQLite flush — so the Usage page updates live. A
// ": heartbeat" comment is sent every 15s so idle connections survive
// proxies.
//
// The endpoint requires the same management auth as every other
// /v0/management route (see Handler.Middleware): the client API key is
// never accepted here. When usage recording is disabled it answers 503;
// when the subscriber cap is reached it answers 503 as well, and the client
// falls back to its 30s poll.
func (h *Handler) StreamUsageHistory(c *gin.Context) {
	if h == nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "handler unavailable"})
		return
	}

	store := usagehistory.Global()
	if store == nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "usage history disabled"})
		return
	}

	period, _ := parseUsageHistoryPeriod(c.Query("period"))

	ch, cancel, err := store.SubscribeUsageStream()
	if err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "too many usage stream subscribers"})
		return
	}
	defer cancel()

	logging.SkipGinRequestLogging(c)

	c.Writer.Header().Set("Content-Type", "text/event-stream")
	c.Writer.Header().Set("Cache-Control", "no-cache, no-transform")
	c.Writer.Header().Set("Connection", "keep-alive")
	c.Writer.Header().Set("X-Accel-Buffering", "no")
	c.Writer.Flush()

	send := func(payload any) bool {
		data, err := json.Marshal(payload)
		if err != nil {
			return false
		}
		if _, err := fmt.Fprintf(c.Writer, "data: %s\n\n", data); err != nil {
			return false
		}
		c.Writer.Flush()
		return true
	}

	// 1. Snapshot baseline for the requested period.
	snapshot := buildUsageHistoryResponse(store, period)
	if !send(usageStreamSnapshotEvent{Type: "snapshot", Seq: snapshot.Seq, usageHistoryResponse: snapshot}) {
		return
	}

	// 1b. Replay today's recent events so a (re)connecting client sees the
	// rows the Live Requests panel shows, not just the aggregates. Replay
	// frames carry type "replay" so clients apply them to the row list
	// only — never to the aggregates. Sending them as "event" would
	// double-count: the snapshot above already contains them, and the
	// Usage page merges every "event" into its totals. The copy is taken
	// after the snapshot, so an event published in between may arrive
	// twice (once here, once as a live delta); clients dedupe by seq.
	for _, ev := range store.RecentUsageEvents() {
		ev.Type = "replay"
		if !send(ev) {
			return
		}
	}

	// 2. Live deltas + heartbeat until the client disconnects.
	ping := time.NewTicker(usageStreamHeartbeatInterval)
	defer ping.Stop()

	ctx := c.Request.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case ev, ok := <-ch:
			if !ok {
				return
			}
			if !send(ev) {
				return
			}
		case <-ping.C:
			if _, err := io.WriteString(c.Writer, ": heartbeat\n\n"); err != nil {
				return
			}
			c.Writer.Flush()
		}
	}
}
