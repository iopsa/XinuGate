// Package clientip resolves the downstream client address using a live
// trusted-proxy snapshot. Gin's Engine.SetTrustedProxies mutates shared state
// without locking, so it must not be called while requests are in flight.
package clientip

import (
	"net"
	"strings"
	"sync/atomic"

	"github.com/gin-gonic/gin"
)

var trustedCIDRs atomic.Value

func init() {
	trustedCIDRs.Store([]*net.IPNet(nil))
}

// ParseTrustedProxies converts YAML CIDR entries into networks. Invalid
// entries are ignored, matching the previous SetTrustedProxies failure mode
// where forwarded headers would simply not be trusted.
func ParseTrustedProxies(entries []string) []*net.IPNet {
	networks := make([]*net.IPNet, 0, len(entries))
	for _, entry := range entries {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		if _, network, err := net.ParseCIDR(entry); err == nil {
			networks = append(networks, network)
		}
	}
	if len(networks) == 0 {
		return nil
	}
	return networks
}

// SetTrustedProxies publishes a new snapshot for subsequent requests.
func SetTrustedProxies(entries []string) {
	trustedCIDRs.Store(ParseTrustedProxies(entries))
}

// Current returns the active trusted-proxy snapshot.
func Current() []*net.IPNet {
	networks, _ := trustedCIDRs.Load().([]*net.IPNet)
	return networks
}

func isTrusted(ip net.IP, networks []*net.IPNet) bool {
	for _, network := range networks {
		if network.Contains(ip) {
			return true
		}
	}
	return false
}

// ClientIP mirrors gin's Context.ClientIP without reading mutable engine
// state. Forwarded headers are only honored when the immediate peer is a
// trusted proxy in the current snapshot.
func ClientIP(c *gin.Context) string {
	if c == nil || c.Request == nil {
		return ""
	}
	remote := c.RemoteIP()
	ip := net.ParseIP(remote)
	if ip == nil {
		return ""
	}
	if !isTrusted(ip, Current()) {
		return remote
	}
	for _, header := range []string{"X-Forwarded-For", "X-Real-IP"} {
		raw := strings.TrimSpace(c.Request.Header.Get(header))
		if raw == "" {
			continue
		}
		candidate := net.ParseIP(strings.TrimSpace(strings.Split(raw, ",")[0]))
		if candidate != nil {
			return candidate.String()
		}
	}
	return remote
}
