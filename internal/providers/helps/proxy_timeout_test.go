package helps

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"xinugate/internal/config"
	xinugateauth "xinugate/sdk/xinugate/auth"
)

func TestUpstreamClientTimeoutDefaultsToBounded(t *testing.T) {
	t.Parallel()

	cfg := &config.Config{}
	auth := &xinugateauth.Auth{}
	clients := map[string]*http.Client{
		"proxy-aware": NewProxyAwareHTTPClient(context.Background(), cfg, auth, 0),
		"opencode":    NewOpencodeHTTPClient(context.Background(), cfg, auth, 0),
		"devin":       NewDevinHTTPClient(context.Background(), cfg, auth, 0),
		"utls":        NewUtlsHTTPClient(context.Background(), cfg, auth, 0),
	}
	for name, client := range clients {
		if client == nil {
			t.Fatalf("%s: client is nil", name)
		}
		if client.Timeout != defaultUpstreamClientTimeout {
			t.Errorf("%s: Timeout = %v, want %v (a zero timeout must no longer mean unbounded)", name, client.Timeout, defaultUpstreamClientTimeout)
		}
	}
	if defaultUpstreamClientTimeout != 15*time.Minute {
		t.Errorf("defaultUpstreamClientTimeout = %v, want 15m", defaultUpstreamClientTimeout)
	}
}

func TestUpstreamClientTimeoutExplicitWins(t *testing.T) {
	t.Parallel()

	client := NewProxyAwareHTTPClient(context.Background(), &config.Config{}, &xinugateauth.Auth{}, 30*time.Second)
	if client.Timeout != 30*time.Second {
		t.Errorf("Timeout = %v, want 30s", client.Timeout)
	}
}

func TestUpstreamClientTimeoutAbortsHungUpstream(t *testing.T) {
	// No t.Parallel here: this test uses t.Setenv, which cannot run in parallel.

	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(2 * time.Second)
		w.WriteHeader(http.StatusOK)
	}))
	defer slow.Close()

	// Keep the request direct: a proxy env var would route localhost away
	// and the failure would no longer prove the client timeout fired.
	t.Setenv("HTTP_PROXY", "")
	t.Setenv("http_proxy", "")
	t.Setenv("HTTPS_PROXY", "")
	t.Setenv("https_proxy", "")
	t.Setenv("NO_PROXY", "*")

	client := NewProxyAwareHTTPClient(context.Background(), &config.Config{}, &xinugateauth.Auth{}, 100*time.Millisecond)
	start := time.Now()
	_, err := client.Get(slow.URL)
	elapsed := time.Since(start)
	if err == nil {
		t.Fatal("Get returned nil error, want a timeout error")
	}
	// The timeout must fire promptly, not after the upstream finally answers
	// (the 2s test runtime is httptest Server.Close waiting out the handler).
	if elapsed > time.Second {
		t.Fatalf("Get took %v, want the 100ms timeout to fire well under 1s", elapsed)
	}
	if !strings.Contains(err.Error(), "Client.Timeout") && !strings.Contains(err.Error(), "timeout") {
		t.Fatalf("Get error = %v, want a client timeout error", err)
	}
}
