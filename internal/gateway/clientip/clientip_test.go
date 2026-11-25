package clientip

import (
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestParseTrustedProxiesIgnoresInvalidEntries(t *testing.T) {
	networks := ParseTrustedProxies([]string{"192.0.2.0/24", "not-a-cidr", "", "2001:db8::/32"})
	if len(networks) != 2 {
		t.Fatalf("ParseTrustedProxies() = %d networks, want 2", len(networks))
	}
}

func TestClientIPUsesLiveTrustedProxySnapshot(t *testing.T) {
	gin.SetMode(gin.TestMode)
	t.Cleanup(func() { SetTrustedProxies(nil) })

	newContext := func(remote, forwarded string) *gin.Context {
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		req := httptest.NewRequest("GET", "/", nil)
		req.RemoteAddr = remote
		if forwarded != "" {
			req.Header.Set("X-Forwarded-For", forwarded)
		}
		c.Request = req
		return c
	}

	SetTrustedProxies([]string{"192.0.2.0/24"})
	trusted := newContext("192.0.2.10:43123", "203.0.113.5, 198.51.100.9")
	if got := ClientIP(trusted); got != "203.0.113.5" {
		t.Fatalf("trusted peer ClientIP = %q, want 203.0.113.5", got)
	}

	untrusted := newContext("198.51.100.20:43123", "203.0.113.5")
	if got := ClientIP(untrusted); got != "198.51.100.20" {
		t.Fatalf("untrusted peer ClientIP = %q, want direct peer", got)
	}

	// A config reload must take effect without rebuilding the gin engine.
	SetTrustedProxies([]string{"198.51.100.0/24"})
	if got := ClientIP(untrusted); got != "203.0.113.5" {
		t.Fatalf("ClientIP after live snapshot change = %q, want 203.0.113.5", got)
	}
	if got := ClientIP(trusted); got != "192.0.2.10" {
		t.Fatalf("ClientIP for now-untrusted peer = %q, want direct peer", got)
	}
}
