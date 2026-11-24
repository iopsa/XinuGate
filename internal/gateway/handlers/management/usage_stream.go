package management

import (
	"fmt"
	"io"
	"time"

	"github.com/MoeForge/moego/json"
	"github.com/gin-gonic/gin"
	"xinugate/internal/liveusage"
	"xinugate/internal/logging"
)

const usagePingInterval = 25 * time.Second

// StreamUsage pushes in-flight providers and recent completions to the
// dashboard as Server-Sent Events, matching XRoute's /api/usage/stream feed.
func (h *Handler) StreamUsage(c *gin.Context) {
	logging.SkipGinRequestLogging(c)

	c.Writer.Header().Set("Content-Type", "text/event-stream")
	c.Writer.Header().Set("Cache-Control", "no-cache, no-transform")
	c.Writer.Header().Set("Connection", "keep-alive")
	c.Writer.Header().Set("X-Accel-Buffering", "no")
	c.Writer.Flush()

	ch, cancel := liveusage.Default().Subscribe()
	defer cancel()

	send := func(snapshot liveusage.Snapshot) bool {
		data, err := json.Marshal(snapshot)
		if err != nil {
			return false
		}
		if _, errWrite := fmt.Fprintf(c.Writer, "data: %s\n\n", data); errWrite != nil {
			return false
		}
		c.Writer.Flush()
		return true
	}

	ping := time.NewTicker(usagePingInterval)
	defer ping.Stop()

	ctx := c.Request.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case snapshot, ok := <-ch:
			if !ok || !send(snapshot) {
				return
			}
		case <-ping.C:
			if _, err := io.WriteString(c.Writer, ": ping\n\n"); err != nil {
				return
			}
			c.Writer.Flush()
		}
	}
}
