package api

import (
	"testing"
	"time"

	proxyconfig "xinugate/internal/config"
)

func TestNewServerSetsTimeouts(t *testing.T) {
	server := newTestServerWithConfig(t, &proxyconfig.Config{})
	if server.server == nil {
		t.Fatal("server is nil")
	}
	if got := server.server.ReadTimeout; got != gatewayServerReadTimeout {
		t.Errorf("ReadTimeout = %v, want %v", got, gatewayServerReadTimeout)
	}
	if got := server.server.WriteTimeout; got != gatewayServerWriteTimeout {
		t.Errorf("WriteTimeout = %v, want %v", got, gatewayServerWriteTimeout)
	}
	if got := server.server.IdleTimeout; got != gatewayServerIdleTimeout {
		t.Errorf("IdleTimeout = %v, want %v", got, gatewayServerIdleTimeout)
	}
	if got := server.server.ReadHeaderTimeout; got != muxSniffDeadline {
		t.Errorf("ReadHeaderTimeout = %v, want muxSniffDeadline %v", got, muxSniffDeadline)
	}
}

// The timeouts must nest: a request is bounded first by the upstream client
// timeout (15m), then by the server write budget (20m), so a hung upstream
// is cut off by the client timeout and the handler can still answer with a
// clean error instead of having the connection killed mid-write.
func TestServerTimeoutOrdering(t *testing.T) {
	if gatewayServerReadTimeout != 30*time.Second {
		t.Errorf("gatewayServerReadTimeout = %v, want 30s", gatewayServerReadTimeout)
	}
	if gatewayServerWriteTimeout != 20*time.Minute {
		t.Errorf("gatewayServerWriteTimeout = %v, want 20m", gatewayServerWriteTimeout)
	}
	if gatewayServerIdleTimeout != 120*time.Second {
		t.Errorf("gatewayServerIdleTimeout = %v, want 120s", gatewayServerIdleTimeout)
	}
	if gatewayServerWriteTimeout <= gatewayServerReadTimeout {
		t.Errorf("WriteTimeout (%v) must exceed ReadTimeout (%v)", gatewayServerWriteTimeout, gatewayServerReadTimeout)
	}
}
