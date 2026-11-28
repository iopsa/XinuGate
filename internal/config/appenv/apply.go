package appenv

import (
	"context"
	"strconv"
	"strings"

	"xinugate/internal/config"
	"xinugate/internal/util"
)

// SettingDef describes a SQLite-backed setting that the Web UI can edit.
type SettingDef struct {
	Type        string // bool, int or string
	Default     string
	Restart     bool
	Description string
}

// KnownSettings is the authoritative list of editable settings. Keys listed
// here are seeded on bootstrap and applied to the running config on startup,
// making SQLite the source of truth for Web UI-editable values.
var KnownSettings = map[string]SettingDef{
	"debug":                                {"bool", "false", true, "Enable debug logging"},
	"log_level":                            {"string", "", false, "Server log level chosen in Console (debug, info, warn, error); empty follows the debug toggle"},
	"request_retry":                        {"int", "3", true, "Number of upstream retry rounds"},
	"disable_cooling":                      {"bool", "false", true, "Disable provider cooldowns"},
	"usage_statistics_enabled":             {"bool", "false", true, "Send anonymous usage statistics"},
	"public_models_endpoint":               {"bool", "false", true, "Allow /v1/models without an API key"},
	"shutdown_timeout_seconds":             {"int", "30", true, "Graceful shutdown window"},
	"auth_dir":                             {"string", "", true, "Credential directory"},
	"management_allow_remote":              {"bool", "false", true, "Allow management API from remote hosts"},
	"management_disable_control_panel":     {"bool", "false", true, "Do not serve the Web UI"},
	"management_disable_auto_update_panel": {"bool", "true", true, "Disable automatic panel download"},
}

// SeedDefaults inserts missing editable settings into the store.
func SeedDefaults(ctx context.Context, store *Store) error {
	for key, def := range KnownSettings {
		if _, ok, err := store.GetSetting(ctx, key); err != nil {
			return err
		} else if !ok {
			if err = store.SetSetting(ctx, key, def.Default); err != nil {
				return err
			}
		}
	}
	return nil
}

// ApplyToConfig applies SQLite-backed settings to the live configuration.
// ENV-only bootstrap keys (port, host, data_dir, ...) are deliberately skipped:
// they are applied directly by the server entrypoint.
//
// Precedence: when the settings table and the configuration document
// disagree, the settings table wins. It is the only per-field timestamped
// record — a settings row's updated_at changes only when that field is
// written, while the document's updated_at bumps on every document save, so
// document recency cannot prove which value for a single field is newer.
// Writers must therefore keep the two stores in sync (see
// ApplySettingsAndConfigDocument and the management handler's
// persistSettingLocked); readers must never prefer the document.
func ApplyToConfig(ctx context.Context, store *Store, cfg *config.Config) error {
	if store == nil || cfg == nil {
		return nil
	}
	values, err := store.AllSettings(ctx)
	if err != nil {
		return err
	}
	get := func(key string) (string, bool) {
		v, ok := values[key]
		return v, ok
	}
	if v, ok := get("debug"); ok {
		cfg.Debug = parseBool(v, false)
	}
	if v, ok := get("log_level"); ok {
		cfg.LogLevel = util.NormalizeLogLevel(v)
	}
	if v, ok := get("request_retry"); ok {
		cfg.RequestRetry = parseInt(v, cfg.RequestRetry)
	}
	if v, ok := get("disable_cooling"); ok {
		cfg.DisableCooling = parseBool(v, cfg.DisableCooling)
	}
	// Home deployments own this flag; the local SQLite default must not clobber
	// the value supplied by the control plane.
	if v, ok := get("usage_statistics_enabled"); ok && !cfg.Home.Enabled {
		cfg.UsageStatisticsEnabled = parseBool(v, cfg.UsageStatisticsEnabled)
	}
	if v, ok := get("public_models_endpoint"); ok {
		cfg.PublicModelsEndpoint = parseBool(v, cfg.PublicModelsEndpoint)
	}
	if v, ok := get("shutdown_timeout_seconds"); ok {
		cfg.ShutdownTimeoutSeconds = parseInt(v, cfg.ShutdownTimeoutSeconds)
	}
	if v, ok := get("auth_dir"); ok && strings.TrimSpace(v) != "" {
		cfg.AuthDir = strings.TrimSpace(v)
	}
	if v, ok := get("management_allow_remote"); ok {
		cfg.RemoteManagement.AllowRemote = parseBool(v, cfg.RemoteManagement.AllowRemote)
	}
	if v, ok := get("management_disable_control_panel"); ok {
		cfg.RemoteManagement.DisableControlPanel = parseBool(v, cfg.RemoteManagement.DisableControlPanel)
	}
	if v, ok := get("management_disable_auto_update_panel"); ok {
		cfg.RemoteManagement.DisableAutoUpdatePanel = parseBool(v, cfg.RemoteManagement.DisableAutoUpdatePanel)
	}
	return nil
}

func parseBool(raw string, fallback bool) bool {
	v, err := strconv.ParseBool(strings.TrimSpace(raw))
	if err != nil {
		return fallback
	}
	return v
}

func parseInt(raw string, fallback int) int {
	v, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil {
		return fallback
	}
	return v
}
