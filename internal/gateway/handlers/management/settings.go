package management

import (
	"context"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"xinugate/internal/config/appenv"
)

// envOnlyKeys are bootstrap settings that can only be changed via ENV and a restart.
var envOnlyKeys = []string{"port", "host", "bind_addr", "data_dir", "db_path", "log_level", "auto_update", "initial_password", "http_proxy", "https_proxy", "trust_proxy", "trusted_proxies", "encryption_key"}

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
	if err := store.SetSetting(context.Background(), req.Key, req.Value); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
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
	for key, value := range values {
		if err := store.SetSetting(context.Background(), key, value); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "imported": len(values)})
}
