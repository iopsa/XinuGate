// Package management provides the management API handlers and middleware
// for configuring the server and managing auth files.
package management

import (
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
	"xinugate/internal/buildinfo"
	"xinugate/internal/config"
	"xinugate/internal/configsource"
	"xinugate/internal/gateway/clientip"
	"xinugate/internal/pluginhost"
	"xinugate/internal/pluginstore"
	sdkAuth "xinugate/sdk/auth"
	coreauth "xinugate/sdk/xinugate/auth"
)

type attemptInfo struct {
	count        int
	blockedUntil time.Time
	lastActivity time.Time // track last activity for cleanup
	// lastFailureLog is when the last auth-failure line for this IP was
	// logged. Failure lines are rate-limited per IP (authFailureLogCooldown)
	// so a client hammering the endpoint without a key cannot flood the log.
	lastFailureLog time.Time
	// banNotified is true once an attempt made while this IP is banned has
	// been logged, so a banned client polling the endpoint logs one line per
	// ban instead of one line per request.
	banNotified bool
}

// attemptCleanupInterval controls how often stale IP entries are purged
const attemptCleanupInterval = 1 * time.Hour

// attemptMaxIdleTime controls how long an IP can be idle before cleanup
const attemptMaxIdleTime = 2 * time.Hour

// Handler aggregates config reference, persistence path and helpers.
type Handler struct {
	cfg                     *config.Config
	configFilePath          string
	configSource            configsource.Source
	mu                      sync.Mutex
	authStatusMu            sync.Mutex
	reloadMu                sync.Mutex
	reloadGeneration        uint64
	appliedReloadGeneration uint64
	attemptsMu              sync.Mutex
	failedAttempts          map[string]*attemptInfo // keyed by client IP
	authManager             *coreauth.Manager
	tokenStore              coreauth.Store
	localPassword           string
	allowRemoteOverride     bool
	envSecret               string
	logDir                  string
	postAuthHook            coreauth.PostAuthHook
	postAuthPersistHook     coreauth.PostAuthHook
	pluginHost              *pluginhost.Host
	configReloadHook        func(context.Context, *config.Config)
	pluginStoreRegistryURL  string
	pluginStoreHTTPClient   pluginstore.HTTPDoer
	pluginStoreRateLimiter  *pluginstore.GitHubRateLimiter
	pluginReleases          pluginReleaseCache
	authCache               managementAuthCache
	siwcOAuthFactory        func(*config.Config, string) siwcOAuthService
	siwcCommitMu            sync.Mutex
	v8AuthUploadMu          sync.Mutex
	pluginLoginSaveMu       sync.Mutex
}

type configReloadSnapshot struct {
	cfg        *config.Config
	generation uint64
}

// NewHandler creates a new management handler instance backed by a config file.
func NewHandler(cfg *config.Config, configFilePath string, manager *coreauth.Manager) *Handler {
	return NewHandlerWithSource(cfg, configFilePath, nil, manager)
}

// NewHandlerWithSource creates a management handler backed by an arbitrary
// configuration source. A nil source falls back to configFilePath for
// compatibility with SDK consumers and tests.
func NewHandlerWithSource(cfg *config.Config, configFilePath string, source configsource.Source, manager *coreauth.Manager) *Handler {
	envSecret, _ := os.LookupEnv("MANAGEMENT_PASSWORD")
	envSecret = strings.TrimSpace(envSecret)

	h := &Handler{
		cfg:                 cfg.CloneForRuntime(),
		configFilePath:      configFilePath,
		configSource:        source,
		failedAttempts:      make(map[string]*attemptInfo),
		authManager:         manager,
		tokenStore:          sdkAuth.GetTokenStore(),
		allowRemoteOverride: envSecret != "",
		envSecret:           envSecret,
	}
	h.startAttemptCleanup()
	return h
}

// source returns the configured source, or an implicit file source derived
// from configFilePath. It does not cache the fallback so concurrent callers
// never race on a lazy field write.
func (h *Handler) source() configsource.Source {
	if h == nil {
		return nil
	}
	if h.configSource != nil {
		return h.configSource
	}
	if strings.TrimSpace(h.configFilePath) == "" {
		return nil
	}
	return configsource.NewFile(h.configFilePath)
}

// startAttemptCleanup launches a background goroutine that periodically
// removes stale IP entries from failedAttempts to prevent memory leaks.
func (h *Handler) startAttemptCleanup() {
	go func() {
		ticker := time.NewTicker(attemptCleanupInterval)
		defer ticker.Stop()
		for range ticker.C {
			h.purgeStaleAttempts()
		}
	}()
}

// purgeStaleAttempts removes IP entries that have been idle beyond attemptMaxIdleTime
// and whose ban (if any) has expired.
func (h *Handler) purgeStaleAttempts() {
	now := time.Now()
	h.attemptsMu.Lock()
	defer h.attemptsMu.Unlock()
	for ip, ai := range h.failedAttempts {
		// Skip if still banned
		if !ai.blockedUntil.IsZero() && now.Before(ai.blockedUntil) {
			continue
		}
		// Remove if idle too long
		if now.Sub(ai.lastActivity) > attemptMaxIdleTime {
			delete(h.failedAttempts, ip)
		}
	}
}

// NewHandler creates a new management handler instance.
func NewHandlerWithoutConfigFilePath(cfg *config.Config, manager *coreauth.Manager) *Handler {
	return NewHandler(cfg, "", manager)
}

// SetConfig updates the in-memory config reference when the server hot-reloads.
// A config parsed from an older version of the config file is ignored: a later
// save already changed the file, and the reload for that save publishes it.
func (h *Handler) SetConfig(cfg *config.Config) {
	if h == nil {
		return
	}
	cloned := cfg.CloneForRuntime()
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.isStaleConfigFileSnapshotLocked(cloned) {
		log.Debug("management: ignoring config reload parsed from an older config file version")
		return
	}
	prevSecretHash := ""
	if h.cfg != nil {
		prevSecretHash = h.cfg.RemoteManagement.SecretKey
	}
	h.cfg = cloned
	nextSecretHash := ""
	if cloned != nil {
		nextSecretHash = cloned.RemoteManagement.SecretKey
	}
	if prevSecretHash != nextSecretHash {
		h.authCache.invalidate()
	}
}

// configSnapshot returns an independent copy of h.cfg under h.mu, for code that runs outside the request holding it.
func (h *Handler) configSnapshot() *config.Config {
	if h == nil {
		return nil
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.cfg == nil {
		return nil
	}
	if cloned := h.cfg.CloneForRuntime(); cloned != nil {
		return cloned
	}
	copied := *h.cfg
	return &copied
}

// pluginHostSnapshot reads h.pluginHost under h.mu.
func (h *Handler) pluginHostSnapshot() *pluginhost.Host {
	if h == nil {
		return nil
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.pluginHost
}

// oauthConfigWithProxy returns a configuration snapshot for an OAuth session.
// When proxyURL is non-empty, it returns a cloned config with ProxyURL overridden
// without mutating the shared handler configuration.
func (h *Handler) oauthConfigWithProxy(proxyURL string) *config.Config {
	cfg := h.configSnapshot()
	proxyURL = strings.TrimSpace(proxyURL)
	if proxyURL == "" {
		return cfg
	}
	if cfg == nil {
		return &config.Config{
			SDKConfig: config.SDKConfig{ProxyURL: proxyURL},
		}
	}
	cfg.ProxyURL = proxyURL
	return cfg
}

// isStaleConfigFileSnapshotLocked reports whether cfg was parsed from config file
// bytes that are no longer on disk. Management saves hold h.mu, so none can land
// during the check. Callers must hold h.mu.
func (h *Handler) isStaleConfigFileSnapshotLocked(cfg *config.Config) bool {
	if cfg == nil || cfg.SourceHash == "" {
		return false
	}
	src := h.source()
	if src == nil {
		return false
	}
	data, errRead := src.Read()
	if errRead != nil {
		return false
	}
	return config.ComputeSourceHash(data) != cfg.SourceHash
}

// saveConfig persists h.cfg through the active config source.
func (h *Handler) saveConfig(c *gin.Context) error {
	return configsource.Save(h.source(), h.cfg, c.GetBool(ConfigV8ContextKey))
}

// SetAuthManager updates the auth manager reference used by management endpoints.
func (h *Handler) SetAuthManager(manager *coreauth.Manager) {
	if h == nil {
		return
	}
	h.mu.Lock()
	if h.authManager != manager {
		h.authManager = manager
	}
	h.mu.Unlock()
}

// SetPluginHost updates the plugin host used by plugin-backed management endpoints.
func (h *Handler) SetPluginHost(host *pluginhost.Host) {
	if h == nil {
		return
	}
	h.mu.Lock()
	if h.pluginHost != host {
		h.pluginHost = host
	}
	h.mu.Unlock()
}

// SetConfigReloadHook updates the callback used after management saves config changes.
func (h *Handler) SetConfigReloadHook(hook func(context.Context, *config.Config)) {
	if h == nil {
		return
	}
	h.mu.Lock()
	h.configReloadHook = hook
	h.mu.Unlock()
}

// reloadSnapshotConfigLocked clones the runtime config and assigns a reload generation.
// Callers must hold h.mu.
func (h *Handler) reloadSnapshotConfigLocked() configReloadSnapshot {
	if h == nil || h.cfg == nil {
		return configReloadSnapshot{}
	}
	h.reloadGeneration++
	return configReloadSnapshot{
		cfg:        h.cfg.CloneForRuntime(),
		generation: h.reloadGeneration,
	}
}

// saveConfigAndSnapshotLocked saves h.cfg and returns a full runtime config snapshot.
// Callers must hold h.mu.
func (h *Handler) saveConfigAndSnapshotLocked(c *gin.Context) (configReloadSnapshot, bool) {
	if errSave := h.saveConfig(c); errSave != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": fmt.Sprintf("failed to save config: %v", errSave)})
		return configReloadSnapshot{}, false
	}
	return h.reloadSnapshotConfigLocked(), true
}

// reloadConfigAfterManagementSave reloads from an independent config snapshot.
// Callers must pass a full Config clone captured immediately after a successful save.
func (h *Handler) reloadConfigAfterManagementSave(ctx context.Context, snapshot configReloadSnapshot) {
	if h == nil || snapshot.cfg == nil || snapshot.generation == 0 {
		return
	}
	h.reloadMu.Lock()
	defer h.reloadMu.Unlock()

	h.mu.Lock()
	if snapshot.generation < h.appliedReloadGeneration {
		h.mu.Unlock()
		return
	}
	hook := h.configReloadHook
	host := h.pluginHost
	h.mu.Unlock()
	if hook != nil {
		hook(ctx, snapshot.cfg)
	} else if host != nil {
		host.ApplyConfig(ctx, snapshot.cfg)
	}

	h.mu.Lock()
	if snapshot.generation > h.appliedReloadGeneration {
		h.appliedReloadGeneration = snapshot.generation
	}
	h.mu.Unlock()
}

// reloadConfigAfterManagementSaveAsync reloads from an independent config snapshot.
// Callers must pass a full Config clone captured immediately after a successful save.
func (h *Handler) reloadConfigAfterManagementSaveAsync(ctx context.Context, snapshot configReloadSnapshot) {
	if h == nil || snapshot.cfg == nil || snapshot.generation == 0 {
		return
	}
	reloadCtx := context.Background()
	if ctx != nil {
		reloadCtx = context.WithoutCancel(ctx)
	}
	go func() {
		defer func() {
			if recovered := recover(); recovered != nil {
				log.WithField("panic", recovered).Error("management: async config reload panicked")
			}
		}()
		h.reloadConfigAfterManagementSave(reloadCtx, snapshot)
	}()
}

// SetLocalPassword configures the runtime-local password accepted for localhost requests.
func (h *Handler) SetLocalPassword(password string) { h.localPassword = password }

// SetLogDirectory updates the directory where main.log should be looked up.
func (h *Handler) SetLogDirectory(dir string) {
	if dir == "" {
		return
	}
	if !filepath.IsAbs(dir) {
		if abs, err := filepath.Abs(dir); err == nil {
			dir = abs
		}
	}
	h.logDir = dir
}

// SetPostAuthHook registers a hook to be called after auth record creation but before persistence.
func (h *Handler) SetPostAuthHook(hook coreauth.PostAuthHook) {
	h.postAuthHook = hook
}

// SetPostAuthPersistHook registers a hook to be called after auth persistence.
func (h *Handler) SetPostAuthPersistHook(hook coreauth.PostAuthHook) {
	h.postAuthPersistHook = hook
}

// Middleware enforces access control for management endpoints.
// All requests (local and remote) require a valid management key.
// Additionally, remote access requires allow-remote-management=true.
func (h *Handler) Middleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("X-XG-VERSION", buildinfo.Version)
		c.Header("X-XG-COMMIT", buildinfo.Commit)
		c.Header("X-XG-BUILD-DATE", buildinfo.BuildDate)
		c.Header("X-XG-SUPPORT-PLUGIN", pluginhost.SupportPluginHeaderValue())

		clientIP := clientip.ClientIP(c)
		localClient := clientIP == "127.0.0.1" || clientIP == "::1"

		// Accept either Authorization: Bearer <key> or X-Management-Key
		var provided string
		if ah := c.GetHeader("Authorization"); ah != "" {
			parts := strings.SplitN(ah, " ", 2)
			if len(parts) == 2 && strings.ToLower(parts[0]) == "bearer" {
				provided = parts[1]
			} else {
				provided = ah
			}
		}
		if provided == "" {
			provided = c.GetHeader("X-Management-Key")
		}

		allowed, statusCode, errMsg := h.AuthenticateManagementKey(clientIP, localClient, provided)
		if !allowed {
			c.AbortWithStatusJSON(statusCode, gin.H{"error": errMsg})
			return
		}
		// Login-success marker: the login page validates a key with GET
		// /v0/management/config, which is otherwise skip-logged as a
		// dashboard self-read, so a successful login left no trace. The
		// frontend sends X-XG-Login-Validation: 1 on that request only;
		// log exactly one success line when the header is present and auth
		// passed. Failures are already logged by AuthenticateManagementKey
		// (per-IP cooldown + ban), so nothing is logged here on failure,
		// and an ordinary config read without the header stays silent.
		if c.Request.Method == http.MethodGet && c.Request.URL.Path == "/v0/management/config" &&
			c.GetHeader(loginValidationHeader) == "1" {
			logManagementAuthInfo("management auth: login succeeded from %s", clientIP)
		}
		c.Next()
	}
}

// AuthenticateManagementKey verifies the provided management key for the given client.
// It mirrors the behaviour of Middleware() so non-HTTP callers can reuse the same logic.
func (h *Handler) AuthenticateManagementKey(clientIP string, localClient bool, provided string) (bool, int, string) {
	const maxFailures = 5
	const banDuration = 30 * time.Minute

	if h == nil {
		return false, http.StatusForbidden, "remote management disabled"
	}

	h.mu.Lock()
	cfg := h.cfg
	var (
		allowRemote bool
		secretHash  string
	)
	if cfg != nil {
		allowRemote = cfg.RemoteManagement.AllowRemote
		secretHash = cfg.RemoteManagement.SecretKey
	}
	h.mu.Unlock()
	if h.allowRemoteOverride {
		allowRemote = true
	}
	envSecret := h.envSecret

	now := time.Now()
	h.attemptsMu.Lock()
	ai := h.failedAttempts[clientIP]
	if ai != nil && !ai.blockedUntil.IsZero() {
		if now.Before(ai.blockedUntil) {
			remaining := ai.blockedUntil.Sub(now).Round(time.Second)
			notify := !ai.banNotified
			if notify {
				ai.banNotified = true
			}
			h.attemptsMu.Unlock()
			if notify {
				logManagementAuthWarn("management auth attempt from %s while IP banned (%s remaining)", clientIP, remaining)
			}
			return false, http.StatusForbidden, fmt.Sprintf("IP banned due to too many failed attempts. Try again in %s", remaining)
		}
		// Ban expired, reset state
		ai.blockedUntil = time.Time{}
		ai.count = 0
		ai.banNotified = false
	}
	h.attemptsMu.Unlock()

	if !localClient && !allowRemote {
		return false, http.StatusForbidden, "remote management disabled"
	}

	// fail records one failed authentication attempt for this IP. Auth
	// failures are logged with a per-IP cooldown (authFailureLogCooldown)
	// and a ban is always logged when it is imposed, so a client polling
	// the management API without a key cannot flood the log while a real
	// brute-force episode still leaves a trace.
	fail := func(reason string) {
		now := time.Now()
		h.attemptsMu.Lock()
		aip := h.failedAttempts[clientIP]
		if aip == nil {
			aip = &attemptInfo{}
			h.failedAttempts[clientIP] = aip
		}
		aip.count++
		aip.lastActivity = now
		var (
			banned     bool
			logFailure bool
		)
		if aip.count >= maxFailures {
			aip.blockedUntil = now.Add(banDuration)
			aip.count = 0
			aip.banNotified = false
			banned = true
		} else if now.Sub(aip.lastFailureLog) >= authFailureLogCooldown {
			aip.lastFailureLog = now
			logFailure = true
		}
		h.attemptsMu.Unlock()
		if banned {
			logManagementAuthWarn("management auth: IP %s banned after %d failed attempts", clientIP, maxFailures)
		} else if logFailure {
			logManagementAuthWarn("management auth failed (%s) from %s", reason, clientIP)
		}
	}

	reset := func() {
		h.attemptsMu.Lock()
		if ai := h.failedAttempts[clientIP]; ai != nil {
			ai.count = 0
			ai.blockedUntil = time.Time{}
		}
		h.attemptsMu.Unlock()
	}

	if secretHash == "" && envSecret == "" {
		return false, http.StatusForbidden, "remote management key not set"
	}

	if provided == "" {
		fail("missing management key")
		return false, http.StatusUnauthorized, "missing management key"
	}

	if localClient {
		if lp := h.localPassword; lp != "" {
			if subtle.ConstantTimeCompare([]byte(provided), []byte(lp)) == 1 {
				reset()
				return true, 0, ""
			}
		}
	}

	if envSecret != "" && subtle.ConstantTimeCompare([]byte(provided), []byte(envSecret)) == 1 {
		reset()
		return true, 0, ""
	}

	if secretHash == "" || !h.authCache.verify(secretHash, provided) {
		fail("invalid management key")
		return false, http.StatusUnauthorized, "invalid management key"
	}

	reset()

	return true, 0, ""
}

// persistLocked saves the current in-memory config to disk.
// It expects the caller to hold h.mu.
func (h *Handler) persistLocked(c *gin.Context) bool {
	// Preserve comments when writing to either file or SQLite.
	if err := h.saveConfig(c); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": fmt.Sprintf("failed to save config: %v", err)})
		return false
	}
	h.respondAndReloadLocked(c)
	return true
}

// persistSettingLocked saves the current in-memory config together with one
// SQLite-backed setting, in a single transaction.
//
// The settings table is the source of truth for the fields it owns:
// appenv.ApplyToConfig overwrites the document value from the table on every
// boot and every config reload. A document-only save of such a field is
// reverted within one watcher poll (~1s), so a single-field toggle could
// never stick. Writing both stores atomically keeps them in sync.
// File-backed deployments have no settings table and fall back to the
// document-only save. It expects the caller to hold h.mu.
func (h *Handler) persistSettingLocked(c *gin.Context, settingKey, settingValue string) bool {
	if !writableSettingKey(settingKey) {
		c.JSON(http.StatusInternalServerError, gin.H{"error": fmt.Sprintf("unknown setting: %s", settingKey)})
		return false
	}
	src := h.source()
	sqliteSource, ok := src.(*configsource.SQLite)
	if !ok || sqliteSource.Store == nil {
		return h.persistLocked(c)
	}
	data, err := src.Read()
	if err != nil {
		if !errors.Is(err, configsource.ErrNotFound) {
			c.JSON(http.StatusInternalServerError, gin.H{"error": fmt.Sprintf("failed to read config: %v", err)})
			return false
		}
		data = []byte("{}\n")
	}
	saved, err := config.SaveConfigPreserveCommentsBytes(data, h.cfg, c.GetBool(ConfigV8ContextKey))
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": fmt.Sprintf("failed to save config: %v", err)})
		return false
	}
	reqCtx := context.Background()
	if c != nil && c.Request != nil {
		reqCtx = c.Request.Context()
	}
	if err := sqliteSource.Store.ApplySettingsAndConfigDocument(reqCtx, map[string]string{settingKey: settingValue}, saved); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": fmt.Sprintf("failed to save config: %v", err)})
		return false
	}
	h.respondAndReloadLocked(c)
	return true
}

// respondAndReloadLocked publishes the saved config and triggers the async
// runtime reload. It expects the caller to hold h.mu.
func (h *Handler) respondAndReloadLocked(c *gin.Context) {
	snapshot := h.reloadSnapshotConfigLocked()
	c.JSON(http.StatusOK, gin.H{"status": "ok"})
	var reqCtx context.Context
	if c != nil && c.Request != nil {
		reqCtx = c.Request.Context()
	}
	h.reloadConfigAfterManagementSaveAsync(reqCtx, snapshot)
}

// Helper methods for simple types. The setter and the save run under h.mu, so a
// reload publishing h.cfg cannot replace it between the change and the save.
func (h *Handler) updateBoolField(c *gin.Context, set func(bool), settingKey string) {
	var body struct {
		Value *bool `json:"value"`
	}
	if err := c.ShouldBindJSON(&body); err != nil || body.Value == nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid body"})
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	set(*body.Value)
	if settingKey != "" {
		h.persistSettingLocked(c, settingKey, strconv.FormatBool(*body.Value))
		return
	}
	h.persistLocked(c)
}

func (h *Handler) updateIntField(c *gin.Context, set func(int), settingKey string) {
	var body struct {
		Value *int `json:"value"`
	}
	if err := c.ShouldBindJSON(&body); err != nil || body.Value == nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid body"})
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	set(*body.Value)
	if settingKey != "" {
		h.persistSettingLocked(c, settingKey, strconv.Itoa(*body.Value))
		return
	}
	h.persistLocked(c)
}

func (h *Handler) updateStringField(c *gin.Context, set func(string), settingKey string) {
	var body struct {
		Value *string `json:"value"`
	}
	if err := c.ShouldBindJSON(&body); err != nil || body.Value == nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid body"})
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	set(*body.Value)
	if settingKey != "" {
		h.persistSettingLocked(c, settingKey, *body.Value)
		return
	}
	h.persistLocked(c)
}
