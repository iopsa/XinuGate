package management

import (
	"context"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
	"xinugate/internal/config"
	"xinugate/internal/config/appenv"
	"xinugate/internal/configsource"
	"xinugate/internal/logging"
	"xinugate/internal/util"
)

// envOnlyKeys are the few bootstrap values that must be known before the
// config document can be opened. Everything else is editable in SQLite.
var envOnlyKeys = []string{"port", "data_dir", "db_path", "encryption_key", "initial_password"}

// sqliteDocumentPaths keeps the settings table and the authoritative config
// document aligned. Editing a SQLite setting also updates its document path.
var sqliteDocumentPaths = map[string][]string{
	"debug":                                {"observability", "logs", "debug"},
	"request_retry":                        {"routing", "retry", "request-retry"},
	"disable_cooling":                      {"routing", "cooldown", "disable-cooling"},
	"usage_statistics_enabled":             {"observability", "usage", "usage-statistics-enabled"},
	"public_models_endpoint":               {"access", "public-models-endpoint"},
	"shutdown_timeout_seconds":             {"server", "shutdown-timeout"},
	"auth_dir":                             {"oauth", "auth-dir"},
	"management_allow_remote":              {"management", "allow-remote"},
	"management_disable_control_panel":     {"management", "disable-control-panel"},
	"management_disable_auto_update_panel": {"management", "disable-auto-update-panel"},
}

// writableSettingKey reports whether a key is a genuine Web-UI-editable
// setting. Bootstrap metadata, hashes and unknown keys are rejected so a
// successful write always has a runtime effect.
func writableSettingKey(key string) bool {
	_, ok := appenv.KnownSettings[key]
	return ok
}

func (h *Handler) syncSettingToDocument(key, value string) {
	path, ok := sqliteDocumentPaths[key]
	if !ok {
		return
	}
	src := h.source()
	if src == nil {
		return
	}
	if err := configsource.UpdateNestedScalar(src, path, value); err != nil {
		log.WithError(err).WithField("setting", key).Warn("failed to mirror setting into config document")
	}
}

// syncSettingsFromDocument mirrors the SQLite-owned scalar paths found in the
// given document into the settings table, so a document-only write (e.g. a raw
// YAML upload) cannot leave the two stores disagreeing. Keys absent from the
// document are left untouched.
func syncSettingsFromDocument(ctx context.Context, store *appenv.Store, document []byte) {
	if store == nil {
		return
	}
	for key, path := range sqliteDocumentPaths {
		value, ok := configScalarAtPath(document, config.ResolveDocumentPath(document, strings.Join(path, ".")))
		if !ok {
			continue
		}
		if err := store.SetSetting(ctx, key, value); err != nil {
			log.WithError(err).WithField("setting", key).Warn("failed to mirror document value into setting")
		}
	}
}

// GetSettings returns the SQLite settings together with the effective ENV values.
func (h *Handler) GetSettings(c *gin.Context) {
	store := appenv.Default()
	if store == nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "settings store is not initialized"})
		return
	}
	settings, err := store.AllSettings(c.Request.Context())
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	env := map[string]string{}
	if s := appenv.DefaultSettings(); s != nil {
		env["port"] = strconv.Itoa(s.Port)
		env["host"] = s.Host
		env["bind_addr"] = s.BindAddr
		env["data_dir"] = s.DataDir
		env["db_path"] = s.DBPath
		env["log_level"] = s.LogLevel
		env["auto_update"] = strconv.FormatBool(s.AutoUpdate)
		env["http_proxy"] = s.HTTPProxy
		env["https_proxy"] = s.HTTPSProxy
		env["trusted_proxies"] = s.TrustedProxies
	}
	definitions := make(map[string]appenv.SettingDef, len(appenv.KnownSettings))
	for key, def := range appenv.KnownSettings {
		definitions[key] = def
	}
	c.JSON(http.StatusOK, gin.H{
		"settings":    settings,
		"env":         env,
		"env_only":    envOnlyKeys,
		"definitions": definitions,
		"encrypted":   settings["credentials_encryption"] == "aes-gcm",
	})
}

// PutSetting writes one SQLite-backed setting.
func (h *Handler) PutSetting(c *gin.Context) {
	store := appenv.Default()
	if store == nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "settings store is not initialized"})
		return
	}
	var req struct {
		Key   string `json:"key"`
		Value string `json:"value"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || req.Key == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "key and value are required"})
		return
	}
	if pathKey := strings.TrimSpace(c.Param("key")); pathKey != "" && pathKey != req.Key {
		c.JSON(http.StatusBadRequest, gin.H{"error": "path key and body key differ"})
		return
	}
	if !writableSettingKey(req.Key) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "unknown_or_read_only_setting", "key": req.Key})
		return
	}
	if req.Key == "log_level" {
		// An empty value is allowed: it clears the override and the level
		// follows the debug toggle again. Anything else must be a valid
		// level; store the canonical spelling ("warn", not "warning").
		if strings.TrimSpace(req.Value) != "" {
			normalized := util.NormalizeLogLevel(req.Value)
			if normalized == "" {
				c.JSON(http.StatusBadRequest, gin.H{"error": "invalid log level: want debug, info, warn or error"})
				return
			}
			req.Value = normalized
		}
	}
	if err := store.SetSetting(context.Background(), req.Key, req.Value); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	h.syncSettingToDocument(req.Key, req.Value)
	if req.Key == "log_level" {
		// A successful settings write must have a runtime effect: apply the
		// level now instead of waiting for the next restart or reload.
		if strings.TrimSpace(req.Value) == "" {
			if h.cfg != nil {
				util.SetLogLevel(h.cfg)
			}
		} else if _, err := logging.SetRuntimeLogLevel(req.Value); err != nil {
			log.WithError(err).Warn("failed to apply console log level")
		}
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

// ExportSettings exports all SQLite settings as JSON.
func (h *Handler) ExportSettings(c *gin.Context) {
	store := appenv.Default()
	if store == nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "settings store is not initialized"})
		return
	}
	settings, err := store.AllSettings(c.Request.Context())
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, settings)
}

// ImportSettings imports JSON settings into SQLite.
func (h *Handler) ImportSettings(c *gin.Context) {
	store := appenv.Default()
	if store == nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "settings store is not initialized"})
		return
	}
	var values map[string]string
	if err := c.ShouldBindJSON(&values); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "expected a JSON object of string values"})
		return
	}
	for key := range values {
		if !writableSettingKey(key) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "unknown_or_read_only_setting", "key": key})
			return
		}
	}
	for key, value := range values {
		if err := store.SetSetting(context.Background(), key, value); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		h.syncSettingToDocument(key, value)
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "imported": len(values)})
}
