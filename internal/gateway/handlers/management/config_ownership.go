package management

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"xinugate/internal/config"
	"xinugate/internal/config/appenv"
)

// configOwnedField describes a setting that is stored in SQLite, together with
// the config document path it replaces. The Web UI uses this map to lock the
// source view for those paths and to route edits to the settings API instead.
type configOwnedField struct {
	Key   string `json:"key"`
	Path  string `json:"path"`
	Type  string `json:"type"`
	Value string `json:"value,omitempty"`
}

type configEnvField struct {
	Key  string `json:"key"`
	Path string `json:"path"`
}

type configTab struct {
	ID    string   `json:"id"`
	Label string   `json:"label"`
	Paths []string `json:"paths"`
}

type configFieldMeta struct {
	Path  string `json:"path"`
	Type  string `json:"type"`
	Label string `json:"label"`
	Tab   string `json:"tab"`
	Group string `json:"group"`
}

type configOwnership struct {
	SQLite  []configOwnedField `json:"sqlite"`
	EnvOnly []configEnvField   `json:"env_only"`
	Hidden  []string           `json:"hidden"`
	Tabs    []configTab        `json:"tabs"`
	Fields  []configFieldMeta  `json:"fields"`
}

// sqliteConfigPaths maps SQLite setting keys to their config document counterparts.
// A key absent from this map has no YAML representation and is settings-only.
var sqliteConfigPaths = map[string]string{
	"debug":                                "observability.logs.debug",
	"request_retry":                        "routing.retry.request-retry",
	"disable_cooling":                      "routing.cooldown.disable-cooling",
	"usage_statistics_enabled":             "observability.usage.usage-statistics-enabled",
	"public_models_endpoint":               "access.public-models-endpoint",
	"shutdown_timeout_seconds":             "server.shutdown-timeout",
	"auth_dir":                             "oauth.auth-dir",
	"management_allow_remote":              "management.allow-remote",
	"management_disable_control_panel":     "management.disable-control-panel",
	"management_disable_auto_update_panel": "management.disable-auto-update-panel",
}

var envConfigPaths = map[string]string{
	"port":             "server.port",
	"data_dir":         "server.data-dir",
	"db_path":          "server.db-path",
	"initial_password": "management.secret-key",
	"encryption_key":   "management.encryption-key",
}

// hiddenConfigPaths are never exposed by the advanced YAML editor. Provider
// credentials and the management secret live in other parts of the panel, and
// bootstrap hashes must not reach the browser at all.
var hiddenConfigPaths = []string{
	"management.secret-key",
	"management.encryption-key",
	"access.api-keys",
	"api-keys",
	"api_keys",
	"server.github-token",
}

// configOwnershipTabs mirrors the Management Center tab layout. Paths that do
// not exist in a given deployment simply render as an empty section.
var configOwnershipTabs = []configTab{
	{
		ID: "common", Label: "Common",
		Paths: []string{
			"config-version", "server.host", "server.port", "server.shutdown-timeout",
			"server.tls.enable", "server.tls.cert", "server.tls.key",
			"server.discovery.service-type", "server.discovery.subtypes",
		},
	},
	{
		ID: "connectivity", Label: "Connectivity",
		Paths: []string{
			"management.allow-remote", "management.disable-control-panel",
			"management.disable-auto-update-panel", "management.panel-github-repository",
			"server.trusted-proxies", "oauth.auth-dir", "access.public-models-endpoint",
		},
	},
	{
		ID: "network", Label: "Network",
		Paths: []string{
			"routing.retry.request-retry", "routing.cooldown.disable-cooling",
			"routing.force-model-prefix", "requests.proxy-url",
		},
	},
	{
		ID: "logging", Label: "Logging",
		Paths: []string{
			"observability.logs.debug", "observability.logs.logging-to-file",
			"observability.usage.usage-statistics-enabled",
			"observability.usage.redis-usage-queue-retention-seconds",
		},
	},
	{
		ID: "streaming", Label: "Streaming",
		Paths: []string{
			"credentials.in-flight.snapshot-interval", "credentials.in-flight.stale-after",
			"credentials.in-flight.max-details", "credentials.in-flight.staging-retention",
		},
	},
	{
		ID: "payload", Label: "Payload",
		Paths: []string{"oauth.providers.aistudio.ws-auth", "oauth.excluded-models"},
	},
	{
		ID: "advanced", Label: "Advanced",
		Paths: []string{
			"credentials.concurrency.cpa-heartbeat-timeout", "credentials.concurrency.reclaim-grace",
			"credentials.concurrency.cleanup-interval", "credentials.concurrency.max-limit",
		},
	},
}

func buildConfigOwnership(values map[string]string) configOwnership {
	owned := configOwnership{
		Hidden: append([]string(nil), hiddenConfigPaths...),
		Tabs:   append([]configTab(nil), configOwnershipTabs...),
	}
	for _, key := range []string{
		"debug", "request_retry", "disable_cooling", "usage_statistics_enabled",
		"public_models_endpoint", "shutdown_timeout_seconds", "auth_dir",
		"management_allow_remote", "management_disable_control_panel",
		"management_disable_auto_update_panel",
	} {
		def, ok := appenv.KnownSettings[key]
		if !ok {
			continue
		}
		owned.SQLite = append(owned.SQLite, configOwnedField{
			Key: key, Path: sqliteConfigPaths[key], Type: def.Type, Value: values[key],
		})
	}
	for _, key := range []string{
		"port", "data_dir", "db_path", "initial_password", "encryption_key",
	} {
		owned.EnvOnly = append(owned.EnvOnly, configEnvField{Key: key, Path: envConfigPaths[key]})
	}
	hidden := make(map[string]struct{}, len(hiddenConfigPaths))
	for _, path := range hiddenConfigPaths {
		hidden[path] = struct{}{}
	}
	for _, field := range config.ConfigV8Fields() {
		if _, skip := hidden[field.Path]; skip {
			continue
		}
		owned.Fields = append(owned.Fields, configFieldMeta{
			Path: field.Path, Type: field.Type, Label: field.Label,
			Tab: field.Tab, Group: field.Group,
		})
	}
	return owned
}

// GetConfigOwnership exposes the SQLite/document field ownership map to the
// advanced Config editor. It contains no secrets: credential paths are listed
// in hidden so the UI can skip them, and ENV-only values are never returned.
func (h *Handler) GetConfigOwnership(c *gin.Context) {
	values := map[string]string{}
	if store := appenv.Default(); store != nil {
		if stored, err := store.AllSettings(c.Request.Context()); err == nil {
			values = stored
		}
	}
	c.JSON(http.StatusOK, buildConfigOwnership(values))
}
