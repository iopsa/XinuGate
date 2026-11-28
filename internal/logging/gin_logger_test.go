package logging

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
	logtest "github.com/sirupsen/logrus/hooks/test"
)

func TestGinLogrusRecoveryRepanicsErrAbortHandler(t *testing.T) {
	gin.SetMode(gin.TestMode)

	engine := gin.New()
	engine.Use(GinLogrusRecovery())
	engine.GET("/abort", func(c *gin.Context) {
		panic(http.ErrAbortHandler)
	})

	req := httptest.NewRequest(http.MethodGet, "/abort", nil)
	recorder := httptest.NewRecorder()

	defer func() {
		recovered := recover()
		if recovered == nil {
			t.Fatalf("expected panic, got nil")
		}
		err, ok := recovered.(error)
		if !ok {
			t.Fatalf("expected error panic, got %T", recovered)
		}
		if !errors.Is(err, http.ErrAbortHandler) {
			t.Fatalf("expected ErrAbortHandler, got %v", err)
		}
		if err != http.ErrAbortHandler {
			t.Fatalf("expected exact ErrAbortHandler sentinel, got %v", err)
		}
	}()

	engine.ServeHTTP(recorder, req)
}

func TestGinLogrusRecoveryHandlesRegularPanic(t *testing.T) {
	gin.SetMode(gin.TestMode)

	engine := gin.New()
	engine.Use(GinLogrusRecovery())
	engine.GET("/panic", func(c *gin.Context) {
		panic("boom")
	})

	req := httptest.NewRequest(http.MethodGet, "/panic", nil)
	recorder := httptest.NewRecorder()

	engine.ServeHTTP(recorder, req)
	if recorder.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500, got %d", recorder.Code)
	}
}

func TestIsAIAPIPathIncludesPublicAPIGroups(t *testing.T) {
	for _, path := range []string{
		"/v1",
		"/v1/models",
		"/v1/alpha/search",
		"/v1beta/interactions",
		"/openai/v1/videos",
		"/backend-api/codex/responses",
		"/muse-code/models",
	} {
		if !isAIAPIPath(path) {
			t.Fatalf("expected %s to be treated as AI API path", path)
		}
	}
	for _, path := range []string{
		"/v0/management/config",
		"/v10/models",
		"/openai/v10/videos",
		"/backend-api/codex-status",
		"/muse-code-status",
	} {
		if isAIAPIPath(path) {
			t.Fatalf("expected %s not to be treated as AI API path", path)
		}
	}
}

func TestIsAIAPIPathIncludesImages(t *testing.T) {
	if !isAIAPIPath("/v1/images/generations") {
		t.Fatalf("expected /v1/images/generations to be treated as AI API path")
	}
	if !isAIAPIPath("/v1/images/edits") {
		t.Fatalf("expected /v1/images/edits to be treated as AI API path")
	}
	if !isAIAPIPath("/v1/videos") {
		t.Fatalf("expected /v1/videos to be treated as AI API path")
	}
	if !isAIAPIPath("/v1/videos/video_123") {
		t.Fatalf("expected /v1/videos/video_123 to be treated as AI API path")
	}
	if !isAIAPIPath("/openai/v1/videos") {
		t.Fatalf("expected /openai/v1/videos to be treated as AI API path")
	}
	if !isAIAPIPath("/openai/v1/videos/video_123/content") {
		t.Fatalf("expected /openai/v1/videos/video_123/content to be treated as AI API path")
	}
}

func TestIsAIAPIPathIncludesCodexBackend(t *testing.T) {
	paths := []string{
		"/backend-api/codex/responses",
		"/backend-api/codex/responses/compact",
	}
	for _, path := range paths {
		if !isAIAPIPath(path) {
			t.Fatalf("expected %s to be treated as AI API path", path)
		}
	}
	if isAIAPIPath("/backend-api/codex-status") {
		t.Fatalf("expected /backend-api/codex-status not to be treated as AI API path")
	}
}

func TestGinLogrusLoggerAddsRequestIDForCodexBackend(t *testing.T) {
	gin.SetMode(gin.TestMode)

	engine := gin.New()
	engine.Use(GinLogrusLogger())

	var requestIDFromContext string
	var requestIDFromGin string
	engine.POST("/backend-api/codex/responses", func(c *gin.Context) {
		requestIDFromContext = GetRequestID(c.Request.Context())
		requestIDFromGin = GetGinRequestID(c)
		c.Status(http.StatusOK)
	})

	req := httptest.NewRequest(http.MethodPost, "/backend-api/codex/responses", nil)
	recorder := httptest.NewRecorder()
	engine.ServeHTTP(recorder, req)

	if recorder.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", recorder.Code)
	}
	if requestIDFromContext == "" {
		t.Fatalf("expected request ID in request context")
	}
	if requestIDFromGin != requestIDFromContext {
		t.Fatalf("expected Gin request ID %q to match context request ID %q", requestIDFromGin, requestIDFromContext)
	}
}

func TestGinLogrusLoggerEscapesEncodedNewlineInPath(t *testing.T) {
	gin.SetMode(gin.TestMode)
	logger := log.StandardLogger()
	previousHooks := logger.ReplaceHooks(make(log.LevelHooks))
	previousLevel := logger.GetLevel()
	hook := logtest.NewLocal(logger)
	logger.SetLevel(log.InfoLevel)
	t.Cleanup(func() { logger.ReplaceHooks(previousHooks); logger.SetLevel(previousLevel) })

	engine := gin.New()
	engine.Use(GinLogrusLogger())

	recorder := httptest.NewRecorder()
	engine.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/x%0A200%20forged", nil))
	if recorder.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusNotFound)
	}
	entries := hook.AllEntries()
	if len(entries) != 1 {
		t.Fatalf("log entries = %d, want 1", len(entries))
	}
	message := entries[0].Message
	if strings.ContainsAny(message, "\r\n") {
		t.Errorf("access log message contains a line break: %q", message)
	}
	if !strings.HasSuffix(message, `GET     "/x\n200 forged"`) {
		t.Errorf("access log message = %q, want suffix %q", message, `GET     "/x\n200 forged"`)
	}
}

func TestGinLogrusLoggerKeepsMaskedQueryReadable(t *testing.T) {
	gin.SetMode(gin.TestMode)
	logger := log.StandardLogger()
	previousHooks := logger.ReplaceHooks(make(log.LevelHooks))
	previousLevel := logger.GetLevel()
	hook := logtest.NewLocal(logger)
	logger.SetLevel(log.InfoLevel)
	t.Cleanup(func() { logger.ReplaceHooks(previousHooks); logger.SetLevel(previousLevel) })

	engine := gin.New()
	engine.Use(GinLogrusLogger())
	engine.GET("/v1/models", func(c *gin.Context) { c.Status(http.StatusOK) })

	recorder := httptest.NewRecorder()
	engine.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/v1/models?key=sk-0123456789cdef&limit=5", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusOK)
	}
	entries := hook.AllEntries()
	if len(entries) != 1 {
		t.Fatalf("log entries = %d, want 1", len(entries))
	}
	message := entries[0].Message
	wantSuffix := `GET     "/v1/models?key=sk-0...cdef&limit=5"`
	if !strings.HasSuffix(message, wantSuffix) {
		t.Errorf("access log message = %q, want suffix %q", message, wantSuffix)
	}
}

func TestGinLogrusLoggerRedactsV8OAuthQueries(t *testing.T) {
	logger := log.StandardLogger()
	previousHooks := logger.ReplaceHooks(make(log.LevelHooks))
	previousLevel := logger.GetLevel()
	hook := logtest.NewLocal(logger)
	logger.SetLevel(log.InfoLevel)
	t.Cleanup(func() { logger.ReplaceHooks(previousHooks); logger.SetLevel(previousLevel) })
	engine := gin.New()
	engine.Use(GinLogrusLogger())
	for _, path := range []string{"/v8/management/oauth/callback", "/v8/management/oauth/status", "/v8/management/oauth/session"} {
		engine.GET(path, func(c *gin.Context) { c.Status(http.StatusBadRequest) })
		hook.Reset()
		recorder := httptest.NewRecorder()
		engine.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, path+"?state=secret-state&code=secret-code&client_id=issued-secret&error=secret-error", nil))
		entries := hook.AllEntries()
		if len(entries) != 1 || !strings.Contains(entries[0].Message, path) {
			t.Fatal("expected access log for OAuth path")
		}
		if strings.Contains(entries[0].Message, "secret") || strings.Contains(entries[0].Message, "?") {
			t.Fatal("OAuth callback or state leaked into access log")
		}
	}
}

func TestGinLogrusLoggerHealthProbeStatus(t *testing.T) {
	gin.SetMode(gin.TestMode)
	logger := log.StandardLogger()
	previousHooks := logger.ReplaceHooks(make(log.LevelHooks))
	previousLevel := logger.GetLevel()
	hook := logtest.NewLocal(logger)
	logger.SetLevel(log.InfoLevel)
	t.Cleanup(func() { logger.ReplaceHooks(previousHooks); logger.SetLevel(previousLevel) })
	for _, tc := range []struct {
		name, method, path string
		status             int
		wantLog            bool
	}{
		{"get_ok", "GET", "/healthz", 200, false},
		{"head_ok", "HEAD", "/healthz", 200, false},
		{"success_boundary", "GET", "/healthz", 299, false},
		{"redirect", "GET", "/healthz", 300, true},
		{"client_error", "GET", "/healthz", 400, true},
		{"server_error", "HEAD", "/healthz", 503, true},
		{"similar_path", "GET", "/healthz-extra", 200, true},
		{"other_method", "POST", "/healthz", 200, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			engine := gin.New()
			engine.Use(GinLogrusLogger())
			// Simulate an early global middleware response before route handlers run.
			engine.Use(func(c *gin.Context) { c.AbortWithStatus(tc.status) })
			engine.Handle(tc.method, tc.path, func(c *gin.Context) { t.Error("aborted request reached route handler") })
			hook.Reset()
			recorder := httptest.NewRecorder()
			engine.ServeHTTP(recorder, httptest.NewRequest(tc.method, tc.path, nil))
			if recorder.Code != tc.status {
				t.Fatalf("status = %d, want %d", recorder.Code, tc.status)
			}
			if got := len(hook.AllEntries()) > 0; got != tc.wantLog {
				t.Errorf("access log present = %v, want %v", got, tc.wantLog)
			}
		})
	}
}

func TestGinLogrusLoggerSkipsInternalDashboardReads(t *testing.T) {
	gin.SetMode(gin.TestMode)
	logger := log.StandardLogger()
	previousHooks := logger.ReplaceHooks(make(log.LevelHooks))
	previousLevel := logger.GetLevel()
	hook := logtest.NewLocal(logger)
	logger.SetLevel(log.InfoLevel)
	t.Cleanup(func() { logger.ReplaceHooks(previousHooks); logger.SetLevel(previousLevel) })
	for _, tc := range []struct {
		name, method, path string
		wantLog            bool
	}{
		{"console_history_get", http.MethodGet, "/v0/management/console-logs", false},
		{"console_level_get", http.MethodGet, "/v0/management/console-logs/level", false},
		{"daily_usage_poll", http.MethodGet, "/v0/management/daily-usage", false},
		{"usage_history_poll", http.MethodGet, "/v0/management/usage-history", false},
		{"request_logs_poll", http.MethodGet, "/v8/management/observability/request-logs", false},
		{"console_clear_delete_silent", http.MethodDelete, "/v0/management/console-logs", false},
		{"console_level_put", http.MethodPut, "/v0/management/console-logs/level", true},
		{"config_get", http.MethodGet, "/v0/management/config", false},
		{"request_log_detail_get", http.MethodGet, "/v8/management/observability/request-logs/550e8400-e29b-41d4-a716-446655440000", false},
		{"request_log_export_get", http.MethodGet, "/v8/management/observability/request-logs/export", true},
		{"other_management_read", http.MethodGet, "/v1/models", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			engine := gin.New()
			engine.Use(GinLogrusLogger())
			engine.Handle(tc.method, tc.path, func(c *gin.Context) { c.Status(http.StatusOK) })
			hook.Reset()
			recorder := httptest.NewRecorder()
			engine.ServeHTTP(recorder, httptest.NewRequest(tc.method, tc.path+"?limit=5", nil))
			if recorder.Code != http.StatusOK {
				t.Fatalf("status = %d, want %d", recorder.Code, http.StatusOK)
			}
			if got := len(hook.AllEntries()) > 0; got != tc.wantLog {
				t.Errorf("access log present = %v, want %v", got, tc.wantLog)
			}
		})
	}
}

func TestIsInternalDashboardRead(t *testing.T) {
	skip := []string{
		"/v0/management/console-logs",
		"/v0/management/console-logs/level",
		"/v0/management/daily-usage",
		"/v0/management/usage-history",
		"/v8/management/observability/request-logs",
		"/v0/management/config",
		"/v0/management/config.yaml",
		"/v0/management/settings",
		"/v0/management/auth-files",
		"/v0/management/auth-files/models",
		"/v0/management/oauth-excluded-models",
		"/v0/management/oauth-model-alias",
		"/v0/management/api-key-usage",
		"/v0/management/api-keys",
		"/v0/management/usage-analytics",
		"/v0/management/usage-requests-by-provider-date",
		"/v0/management/vertex-api-key",
		"/v0/management/openai-compatibility",
		"/v0/management/meta-api-key",
		"/v0/management/plugins",
		"/v0/management/plugin-store",
		"/v0/management/get-auth-status",
		"/v8/management/config.yaml",
		"/v8/management/config-ownership",
		"/v8/management/observability/request-logs/filters",
		// Parameterized reads.
		"/v8/management/observability/request-logs/550e8400-e29b-41d4-a716-446655440000",
		"/v0/management/model-definitions/openai-compatible-nous",
		"/v0/management/plugins/some-plugin/config",
		"/v0/management/plugins/some-plugin/quota",
	}
	for _, path := range skip {
		if !isInternalDashboardRead(http.MethodGet, path) {
			t.Errorf("expected GET %s to be skipped", path)
		}
		if isInternalDashboardRead(http.MethodPut, path) || isInternalDashboardRead(http.MethodPost, path) || isInternalDashboardRead(http.MethodDelete, path) {
			t.Errorf("expected non-GET %s to be logged", path)
		}
	}
	logged := []string{
		"/v0/management/api-call",
		"/v1/models",
		"/v0/management/config.yaml/",
		"/v8/management/observability/request-logs/export",
		"/v0/management/auth-files/download",
		"/v0/management/settings/export",
		"/v0/management/request-log-by-id/123",
		"/v8/management/config",
		"/v8/management/credentials",
		"/v0/management/plugins/some-plugin/enabled",
		"/v0/management/plugins/some-plugin",
		"/v0/management/model-definitions/",
		"/v0/management/does-not-exist",
	}
	for _, path := range logged {
		if isInternalDashboardRead(http.MethodGet, path) {
			t.Errorf("expected GET %s to be logged", path)
		}
	}
	if isInternalDashboardRead(http.MethodPut, "/v0/management/config") {
		t.Errorf("expected PUT /v0/management/config to be logged")
	}
}

func TestGinLogrusLoggerSkipsSwJs404Only(t *testing.T) {
	gin.SetMode(gin.TestMode)
	logger := log.StandardLogger()
	previousHooks := logger.ReplaceHooks(make(log.LevelHooks))
	previousLevel := logger.GetLevel()
	hook := logtest.NewLocal(logger)
	logger.SetLevel(log.InfoLevel)
	t.Cleanup(func() { logger.ReplaceHooks(previousHooks); logger.SetLevel(previousLevel) })
	for _, tc := range []struct {
		name, method, path string
		status             int
		wantLog            bool
	}{
		{"sw_js_404", http.MethodGet, "/sw.js", http.StatusNotFound, false},
		{"sw_js_200", http.MethodGet, "/sw.js", http.StatusOK, true},
		{"other_404", http.MethodGet, "/definitely-not-a-route", http.StatusNotFound, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			engine := gin.New()
			engine.Use(GinLogrusLogger())
			engine.Handle(tc.method, tc.path, func(c *gin.Context) { c.Status(tc.status) })
			hook.Reset()
			recorder := httptest.NewRecorder()
			engine.ServeHTTP(recorder, httptest.NewRequest(tc.method, tc.path, nil))
			if recorder.Code != tc.status {
				t.Fatalf("status = %d, want %d", recorder.Code, tc.status)
			}
			if got := len(hook.AllEntries()) > 0; got != tc.wantLog {
				t.Errorf("access log present = %v, want %v", got, tc.wantLog)
			}
		})
	}
}
