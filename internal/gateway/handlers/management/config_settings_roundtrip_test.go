package management

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"xinugate/internal/config"
	"xinugate/internal/config/appenv"
	"xinugate/internal/configsource"
)

const settingsRoundTripDoc = `config-version: 8
server:
  port: 20128
observability:
  logs:
    debug: false
    logging-to-file: false
  usage:
    usage-statistics-enabled: false
routing:
  retry:
    request-retry: 3
`

func newSettingsRoundTripHandler(t *testing.T, doc string, settings map[string]string) (*Handler, *appenv.Store, configsource.Source) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	store, err := appenv.Open(t.TempDir()+"/data.sqlite", "")
	if err != nil {
		t.Fatalf("appenv.Open() error = %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	ctx := context.Background()
	for key, value := range settings {
		if err := store.SetSetting(ctx, key, value); err != nil {
			t.Fatalf("SetSetting(%s) error = %v", key, err)
		}
	}
	if err := store.SetConfigDocument(ctx, []byte(doc)); err != nil {
		t.Fatalf("SetConfigDocument() error = %v", err)
	}
	src := configsource.NewSQLite(store)
	cfg, err := configsource.Load(src, false)
	if err != nil {
		t.Fatalf("configsource.Load() error = %v", err)
	}
	// Mirror boot: settings win over the document.
	if err := appenv.ApplyToConfig(ctx, store, cfg); err != nil {
		t.Fatalf("ApplyToConfig() error = %v", err)
	}
	return &Handler{cfg: cfg, configSource: src}, store, src
}

func putTestJSON(t *testing.T, h *Handler, method, target, body string, fn func(*Handler, *gin.Context)) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(method, target, strings.NewReader(body))
	c.Request.Header.Set("Content-Type", "application/json")
	fn(h, c)
	return w
}

// reloadAndApply mirrors the watcher reload: re-read the document, then let
// the settings table overwrite the fields it owns.
func reloadAndApply(t *testing.T, store *appenv.Store, src configsource.Source) *config.Config {
	t.Helper()
	ctx := context.Background()
	reloaded, err := configsource.Load(src, false)
	if err != nil {
		t.Fatalf("configsource.Load() error = %v", err)
	}
	if err := appenv.ApplyToConfig(ctx, store, reloaded); err != nil {
		t.Fatalf("ApplyToConfig() error = %v", err)
	}
	return reloaded
}

func settingValue(t *testing.T, store *appenv.Store, key string) (string, bool) {
	t.Helper()
	value, ok, err := store.GetSetting(context.Background(), key)
	if err != nil {
		t.Fatalf("GetSetting(%s) error = %v", key, err)
	}
	return value, ok
}

func docText(t *testing.T, src configsource.Source) string {
	t.Helper()
	data, err := src.Read()
	if err != nil {
		t.Fatalf("src.Read() error = %v", err)
	}
	return string(data)
}

func TestPutUsageStatisticsEnabledRoundTrip(t *testing.T) {
	h, store, src := newSettingsRoundTripHandler(t, settingsRoundTripDoc, map[string]string{
		"usage_statistics_enabled": "false",
		"debug":                    "false",
		"request_retry":            "3",
	})
	if h.cfg.UsageStatisticsEnabled {
		t.Fatal("boot value = true, want false (settings win)")
	}

	// PUT true: both stores must flip, and the value must survive a reload.
	w := putTestJSON(t, h, http.MethodPut, "/v0/management/usage-statistics-enabled", `{"value":true}`, (*Handler).PutUsageStatisticsEnabled)
	if w.Code != http.StatusOK {
		t.Fatalf("PUT true status = %d, body = %s", w.Code, w.Body.String())
	}
	if value, ok := settingValue(t, store, "usage_statistics_enabled"); !ok || value != "true" {
		t.Fatalf("settings usage_statistics_enabled = %q (present=%v), want true", value, ok)
	}
	if text := docText(t, src); !strings.Contains(text, "usage-statistics-enabled: true") {
		t.Fatalf("document missing usage-statistics-enabled: true:\n%s", text)
	}
	reloaded := reloadAndApply(t, store, src)
	if !reloaded.UsageStatisticsEnabled {
		t.Fatal("after reload UsageStatisticsEnabled = false, want true")
	}
	h.SetConfig(reloaded)
	w = putTestJSON(t, h, http.MethodGet, "/v0/management/usage-statistics-enabled", "", (*Handler).GetUsageStatisticsEnabled)
	var got map[string]bool
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || !got["usage-statistics-enabled"] {
		t.Fatalf("GET after reload = %s, want usage-statistics-enabled true", w.Body.String())
	}

	// PUT false: both stores must flip back, and the value must survive a reload.
	w = putTestJSON(t, h, http.MethodPut, "/v0/management/usage-statistics-enabled", `{"value":false}`, (*Handler).PutUsageStatisticsEnabled)
	if w.Code != http.StatusOK {
		t.Fatalf("PUT false status = %d, body = %s", w.Code, w.Body.String())
	}
	if value, _ := settingValue(t, store, "usage_statistics_enabled"); value != "false" {
		t.Fatalf("settings usage_statistics_enabled = %q, want false", value)
	}
	if text := docText(t, src); !strings.Contains(text, "usage-statistics-enabled: false") {
		t.Fatalf("document missing usage-statistics-enabled: false:\n%s", text)
	}
	if reloaded := reloadAndApply(t, store, src); reloaded.UsageStatisticsEnabled {
		t.Fatal("after reload UsageStatisticsEnabled = true, want false")
	}
}

func TestPutDebugAndRequestRetryRoundTrip(t *testing.T) {
	h, store, src := newSettingsRoundTripHandler(t, settingsRoundTripDoc, map[string]string{
		"usage_statistics_enabled": "false",
		"debug":                    "false",
		"request_retry":            "3",
	})

	w := putTestJSON(t, h, http.MethodPut, "/v0/management/debug", `{"value":true}`, (*Handler).PutDebug)
	if w.Code != http.StatusOK {
		t.Fatalf("PUT debug status = %d, body = %s", w.Code, w.Body.String())
	}
	if value, _ := settingValue(t, store, "debug"); value != "true" {
		t.Fatalf("settings debug = %q, want true", value)
	}
	if reloaded := reloadAndApply(t, store, src); !reloaded.Debug {
		t.Fatal("after reload Debug = false, want true")
	}

	w = putTestJSON(t, h, http.MethodPut, "/v0/management/request-retry", `{"value":5}`, (*Handler).PutRequestRetry)
	if w.Code != http.StatusOK {
		t.Fatalf("PUT request-retry status = %d, body = %s", w.Code, w.Body.String())
	}
	if value, _ := settingValue(t, store, "request_retry"); value != "5" {
		t.Fatalf("settings request_retry = %q, want 5", value)
	}
	if reloaded := reloadAndApply(t, store, src); reloaded.RequestRetry != 5 {
		t.Fatalf("after reload RequestRetry = %d, want 5", reloaded.RequestRetry)
	}
}

func TestDocOnlyFieldDoesNotTouchSettings(t *testing.T) {
	h, store, src := newSettingsRoundTripHandler(t, settingsRoundTripDoc, map[string]string{
		"usage_statistics_enabled": "false",
		"debug":                    "false",
		"request_retry":            "3",
	})

	w := putTestJSON(t, h, http.MethodPut, "/v0/management/logging-to-file", `{"value":true}`, (*Handler).PutLoggingToFile)
	if w.Code != http.StatusOK {
		t.Fatalf("PUT logging-to-file status = %d, body = %s", w.Code, w.Body.String())
	}
	if _, ok := settingValue(t, store, "logging-to-file"); ok {
		t.Fatal("doc-only field logging-to-file leaked into the settings table")
	}
	if text := docText(t, src); !strings.Contains(text, "logging-to-file: true") {
		t.Fatalf("document missing logging-to-file: true:\n%s", text)
	}
	if reloaded := reloadAndApply(t, store, src); !reloaded.LoggingToFile {
		t.Fatal("after reload LoggingToFile = false, want true")
	}
}

func TestBootDisagreementSettingsWins(t *testing.T) {
	docTrue := strings.Replace(settingsRoundTripDoc, "usage-statistics-enabled: false", "usage-statistics-enabled: true", 1)
	h, _, _ := newSettingsRoundTripHandler(t, docTrue, map[string]string{
		"usage_statistics_enabled": "false",
		"debug":                    "false",
		"request_retry":            "3",
	})
	if h.cfg.UsageStatisticsEnabled {
		t.Fatal("doc=true + settings=false booted true, want false (settings win)")
	}

	h2, _, _ := newSettingsRoundTripHandler(t, settingsRoundTripDoc, map[string]string{
		"usage_statistics_enabled": "true",
		"debug":                    "false",
		"request_retry":            "3",
	})
	if !h2.cfg.UsageStatisticsEnabled {
		t.Fatal("doc=false + settings=true booted false, want true (settings win)")
	}
}

func TestPutConfigYAMLMirrorsSettings(t *testing.T) {
	h, store, src := newSettingsRoundTripHandler(t, settingsRoundTripDoc, map[string]string{
		"usage_statistics_enabled": "false",
		"debug":                    "false",
		"request_retry":            "3",
	})
	yamlDoc := strings.Replace(settingsRoundTripDoc, "usage-statistics-enabled: false", "usage-statistics-enabled: true", 1)
	yamlDoc = strings.Replace(yamlDoc, "debug: false", "debug: true", 1)

	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodPut, "/v0/management/config", strings.NewReader(yamlDoc))
	c.Request.Header.Set("Content-Type", "application/yaml")
	h.PutConfigYAML(c)
	if w.Code != http.StatusOK {
		t.Fatalf("PUT YAML status = %d, body = %s", w.Code, w.Body.String())
	}
	if value, _ := settingValue(t, store, "usage_statistics_enabled"); value != "true" {
		t.Fatalf("settings usage_statistics_enabled = %q, want true", value)
	}
	if value, _ := settingValue(t, store, "debug"); value != "true" {
		t.Fatalf("settings debug = %q, want true", value)
	}
	if reloaded := reloadAndApply(t, store, src); !reloaded.UsageStatisticsEnabled || !reloaded.Debug {
		t.Fatalf("after reload UsageStatisticsEnabled=%v Debug=%v, want true/true", reloaded.UsageStatisticsEnabled, reloaded.Debug)
	}
}

// configV8PanelDoc mirrors settingsRoundTripDoc with the control-panel flag,
// the field whose v8-only restore was broken before ConfigV8 synced the
// settings table (LOW #2).
const configV8PanelDoc = `config-version: 8
server:
  port: 20128
management:
  disable-control-panel: false
observability:
  logs:
    debug: false
    logging-to-file: false
  usage:
    usage-statistics-enabled: false
routing:
  retry:
    request-retry: 3
`

func TestConfigV8MirrorsSettings(t *testing.T) {
	h, store, src := newSettingsRoundTripHandler(t, configV8PanelDoc, map[string]string{
		"management_disable_control_panel": "false",
		"usage_statistics_enabled":         "false",
		"debug":                            "false",
		"request_retry":                    "3",
	})
	router := gin.New()
	router.PUT("/v8/management/config.yaml", h.ConfigV8)
	putYAML := func(doc string) *httptest.ResponseRecorder {
		t.Helper()
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPut, "/v8/management/config.yaml", strings.NewReader(doc))
		req.Header.Set("Content-Type", "application/yaml")
		router.ServeHTTP(w, req)
		return w
	}

	// Disable via v8: the settings table must follow, and the value must
	// survive a reload (settings win on reload, so a stale "false" would
	// have reverted the document).
	disabled := strings.Replace(configV8PanelDoc, "disable-control-panel: false", "disable-control-panel: true", 1)
	if w := putYAML(disabled); w.Code != http.StatusOK {
		t.Fatalf("PUT v8 disable status = %d, body = %s", w.Code, w.Body.String())
	}
	if value, _ := settingValue(t, store, "management_disable_control_panel"); value != "true" {
		t.Fatalf("settings management_disable_control_panel = %q, want true", value)
	}
	if reloaded := reloadAndApply(t, store, src); !reloaded.RemoteManagement.DisableControlPanel {
		t.Fatal("after reload DisableControlPanel = false, want true")
	}

	// Restore via v8 only (the previously broken direction): no v0 call.
	enabled := configV8PanelDoc
	if w := putYAML(enabled); w.Code != http.StatusOK {
		t.Fatalf("PUT v8 restore status = %d, body = %s", w.Code, w.Body.String())
	}
	if value, _ := settingValue(t, store, "management_disable_control_panel"); value != "false" {
		t.Fatalf("settings management_disable_control_panel = %q, want false", value)
	}
	if reloaded := reloadAndApply(t, store, src); reloaded.RemoteManagement.DisableControlPanel {
		t.Fatal("after reload DisableControlPanel = true, want false")
	}
}
