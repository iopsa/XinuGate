// Package logging provides Gin middleware for HTTP request logging and panic recovery.
// It integrates Gin web framework with logrus for structured logging of HTTP requests,
// responses, and error handling with panic recovery capabilities.
package logging

import (
	"errors"
	"fmt"
	"net/http"
	"runtime/debug"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
	"xinugate/internal/gateway/clientip"
	"xinugate/internal/util"
)

// aiAPIPrefixes defines path prefixes for AI API requests that should have request ID tracking.
var aiAPIPrefixes = []string{
	"/v1",
	"/v1beta",
	"/openai/v1",
	"/backend-api/codex",
	"/muse-code",
}

// internalDashboardReadPaths lists read-only management endpoints the dashboard
// itself reads to render: the daily-usage poll (every 10s), the usage-history
// poll, the console history fetch, the request-logs list poll, and every other
// GET the dashboard fires when a menu or tab opens (config, auth files,
// provider keys, usage analytics, plugin lists, ...). Logging their access
// lines would make the console grow from being viewed — opening a menu writes
// the menu's own data fetches into the log the console shows, and the
// console-logs fetch even logs itself. Writes on these paths (PUT/DELETE/POST)
// are still logged, as are all other management reads.
//
// Deliberately NOT skipped, even though the dashboard calls some of them:
//   - POST /v0/management/api-call and GET /v1/models: not pure dashboard
//     reads (api-call proxies a model call; /v1/models is also used by API
//     clients), so they stay logged.
//   - GETs that download or export data on an explicit user action
//     (/v0/management/auth-files/download, /v0/management/settings/export,
//     /v8/management/observability/request-logs/export, error-log downloads):
//     exporting data is audit-relevant and stays logged.
//   - GETs the web dashboard never calls (TUI-only v8 routes such as
//     /v8/management/config and /v8/management/credentials, legacy v0 routes
//     such as /v0/management/request-log-by-id/:id): left logged on purpose.
//
// The list is explicit on purpose: a prefix such as GET /v0/management/*
// would also silence management-API reads by external clients.
var internalDashboardReadPaths = map[string]bool{
	"/v0/management/api-key-usage":                      true,
	"/v0/management/api-keys":                           true,
	"/v0/management/auth-files":                         true,
	"/v0/management/auth-files/models":                  true,
	"/v0/management/config":                             true,
	"/v0/management/config.yaml":                        true,
	"/v0/management/console-logs":                       true,
	"/v0/management/console-logs/level":                 true,
	"/v0/management/daily-usage":                        true,
	"/v0/management/get-auth-status":                    true,
	"/v0/management/meta-api-key":                       true,
	"/v0/management/oauth-excluded-models":              true,
	"/v0/management/oauth-model-alias":                  true,
	"/v0/management/openai-compatibility":               true,
	"/v0/management/plugin-store":                       true,
	"/v0/management/plugins":                            true,
	"/v0/management/settings":                           true,
	"/v0/management/usage-analytics":                    true,
	"/v0/management/usage-history":                      true,
	"/v0/management/usage-requests-by-provider-date":    true,
	"/v0/management/vertex-api-key":                     true,
	"/v8/management/config-ownership":                   true,
	"/v8/management/config.yaml":                        true,
	"/v8/management/observability/request-logs":         true,
	"/v8/management/observability/request-logs/filters": true,
}

// internalDashboardReadPrefixes lists parameterized dashboard reads: a GET
// whose path starts with one of these prefixes and has exactly one more path
// segment is a dashboard self-read (request-log detail by id, model
// definitions by channel).
var internalDashboardReadPrefixes = []string{
	"/v8/management/observability/request-logs/",
	"/v0/management/model-definitions/",
}

// isInternalDashboardRead reports whether a request is a read the dashboard
// performs for its own display, whose access line would only be noise.
func isInternalDashboardRead(method, path string) bool {
	if method != http.MethodGet {
		return false
	}
	if internalDashboardReadPaths[path] {
		return true
	}
	for _, prefix := range internalDashboardReadPrefixes {
		rest, ok := strings.CutPrefix(path, prefix)
		if !ok || rest == "" || strings.Contains(rest, "/") {
			continue
		}
		// The literal "export" segment is an explicit data-export action and
		// stays logged (see internalDashboardReadPaths); "filters" is already
		// in the exact-match map above.
		if rest == "export" {
			continue
		}
		return true
	}
	// GET /v0/management/plugins/:id/config and /:id/quota: the Plugins page
	// reads a plugin's config (and quota) when it is opened.
	if rest, ok := strings.CutPrefix(path, "/v0/management/plugins/"); ok {
		parts := strings.Split(rest, "/")
		if len(parts) == 2 && parts[0] != "" && (parts[1] == "config" || parts[1] == "quota") {
			return true
		}
	}
	return false
}

const (
	skipGinLogKey  = "__gin_skip_request_logging__"
	creditsUsedKey = "__antigravity_credits_used__"
)

// GinLogrusLogger returns a Gin middleware handler that logs HTTP requests and responses
// using logrus. It captures request details including method, path, status code, latency,
// client IP, and any error messages. Request ID is only added for AI API requests.
//
// Output format (AI API): [2025-12-23 20:14:10] [info ] | a1b2c3d4 | 200 |       23.559s | ...
// Output format (others): [2025-12-23 20:14:10] [info ] | -------- | 200 |       23.559s | ...
//
// Returns:
//   - gin.HandlerFunc: A middleware handler for request logging
func GinLogrusLogger() gin.HandlerFunc {
	return func(c *gin.Context) {
		start := time.Now()
		path := c.Request.URL.Path
		raw := util.MaskSensitiveQuery(c.Request.URL.RawQuery)
		// OAuth state is a callback capability; authorization codes and issued
		// client IDs must not be included in management access logs either.
		if strings.HasPrefix(path, "/v8/management/oauth/") {
			raw = ""
		}

		// Dashboard self-reads (polls and history fetches) must not write an
		// access line into the console they feed.
		if isInternalDashboardRead(c.Request.Method, path) {
			SkipGinRequestLogging(c)
		}

		// DELETE /v0/management/console-logs truncates the console history
		// file, and the gin access line is written after the handler runs,
		// so without this skip a clear would always leave exactly one
		// DELETE line behind. Silent clear is user-approved; Purge
		// (request logs) and every other DELETE stay logged.
		if c.Request.Method == http.MethodDelete && path == "/v0/management/console-logs" {
			SkipGinRequestLogging(c)
		}

		// Only generate request ID for AI API paths
		var requestID string
		if isAIAPIPath(path) {
			generatedID, errGenerate := GenerateRequestID()
			if errGenerate != nil {
				log.WithError(errGenerate).Error("failed to generate request ID")
			} else {
				requestID = generatedID
				SetGinRequestID(c, requestID)
				ctx := WithRequestID(c.Request.Context(), requestID)
				// Handler start: queue + translation time is measured from
				// here by usage sinks (request logs), not from executor start.
				ctx = WithRequestStartTime(ctx, start)
				c.Request = c.Request.WithContext(ctx)
			}
		}

		c.Next()

		// Keep failed health probes visible, including responses from global middleware.
		if path == "/healthz" && (c.Request.Method == http.MethodGet || c.Request.Method == http.MethodHead) &&
			c.Writer.Status() >= http.StatusOK && c.Writer.Status() < http.StatusMultipleChoices {
			return
		}

		// A stale service-worker registration in a browser profile probes
		// /sw.js on every page load (and rechecks every ~5 min); XinuGate
		// never shipped or registered a service worker, so the 404 is pure
		// noise. Only the 404 is silenced: any other status for /sw.js
		// stays logged, as do 404s for every other path. (Serving a no-op
		// sw.js instead would register a service worker on the origin —
		// an unrequested side effect.)
		if path == "/sw.js" && c.Writer.Status() == http.StatusNotFound {
			return
		}

		if shouldSkipGinRequestLogging(c) {
			return
		}

		if raw != "" {
			path = path + "?" + raw
		}

		latency := time.Since(start)
		if latency > time.Minute {
			latency = latency.Truncate(time.Second)
		} else {
			latency = latency.Truncate(time.Millisecond)
		}

		statusCode := c.Writer.Status()
		clientIP := clientip.ClientIP(c)
		method := c.Request.Method
		errorMessage := c.Errors.ByType(gin.ErrorTypePrivate).String()

		if requestID == "" {
			requestID = "--------"
		}
		logLine := fmt.Sprintf("%3d | %13v | %15s | %-7s %q", statusCode, latency, clientIP, method, path)
		if creditsUsed(c) {
			logLine += " [credits]"
		}
		if errorMessage != "" {
			logLine = logLine + " | " + errorMessage
		}

		entry := log.WithField("request_id", requestID)

		switch {
		case statusCode >= http.StatusInternalServerError:
			entry.Error(logLine)
		case statusCode >= http.StatusBadRequest:
			entry.Warn(logLine)
		default:
			entry.Info(logLine)
		}
	}
}

// isAIAPIPath checks if the given path is an AI API endpoint that should have request ID tracking.
func isAIAPIPath(path string) bool {
	for _, prefix := range aiAPIPrefixes {
		if path == prefix || strings.HasPrefix(path, prefix+"/") {
			return true
		}
	}
	return false
}

// GinLogrusRecovery returns a Gin middleware handler that recovers from panics and logs
// them using logrus. When a panic occurs, it captures the panic value, stack trace,
// and request path, then returns a 500 Internal Server Error response to the client.
//
// Returns:
//   - gin.HandlerFunc: A middleware handler for panic recovery
func GinLogrusRecovery() gin.HandlerFunc {
	return gin.CustomRecovery(func(c *gin.Context, recovered interface{}) {
		if err, ok := recovered.(error); ok && errors.Is(err, http.ErrAbortHandler) {
			// Let net/http handle ErrAbortHandler so the connection is aborted without noisy stack logs.
			panic(http.ErrAbortHandler)
		}

		log.WithFields(log.Fields{
			"panic": recovered,
			"stack": string(debug.Stack()),
			"path":  c.Request.URL.Path,
		}).Error("recovered from panic")

		c.AbortWithStatus(http.StatusInternalServerError)
	})
}

// SkipGinRequestLogging marks the provided Gin context so that GinLogrusLogger
// will skip emitting a log line for the associated request.
func SkipGinRequestLogging(c *gin.Context) {
	if c == nil {
		return
	}
	c.Set(skipGinLogKey, true)
}

func shouldSkipGinRequestLogging(c *gin.Context) bool {
	if c == nil {
		return false
	}
	val, exists := c.Get(skipGinLogKey)
	if !exists {
		return false
	}
	flag, ok := val.(bool)
	return ok && flag
}

func creditsUsed(c *gin.Context) bool {
	if c == nil {
		return false
	}
	val, exists := c.Get(creditsUsedKey)
	if !exists {
		return false
	}
	flag, ok := val.(bool)
	return ok && flag
}
