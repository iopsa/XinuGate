// config_reload.go implements debounced configuration hot reload.
// It detects material changes and reloads clients when the config changes.
package watcher

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"reflect"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
	"xinugate/internal/config"
	"xinugate/internal/config/appenv"
	"xinugate/internal/configsource"
	"xinugate/internal/logging"
	"xinugate/internal/util"
	"xinugate/internal/watcher/diff"

	log "github.com/sirupsen/logrus"
)

var loadConfigFileFunc = config.LoadConfig

func (w *Watcher) stopConfigReloadTimer() {
	w.configReloadMu.Lock()
	if w.configReloadTimer != nil {
		w.configReloadTimer.Stop()
		w.configReloadTimer = nil
	}
	w.configReloadMu.Unlock()
}

func (w *Watcher) scheduleConfigReload() {
	w.configReloadMu.Lock()
	defer w.configReloadMu.Unlock()
	if w.configReloadTimer != nil {
		w.configReloadTimer.Stop()
	}
	w.configReloadTimer = time.AfterFunc(configReloadDebounce, func() {
		w.configReloadMu.Lock()
		w.configReloadTimer = nil
		w.configReloadMu.Unlock()
		w.reloadConfigIfChanged()
	})
}

// configFingerprint combines the config document bytes with the SQLite settings
// digest, so a settings-only edit is treated as a real configuration change.
func (w *Watcher) configFingerprint(src configsource.Source) (string, error) {
	data, err := src.Read()
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(data)
	hash := hex.EncodeToString(sum[:])
	if sqliteSource, ok := src.(*configsource.SQLite); ok && sqliteSource.Store != nil {
		settingsHash, errSettings := sqliteSource.Store.SettingsFingerprint(context.Background())
		if errSettings != nil {
			return "", errSettings
		}
		combined := sha256.Sum256([]byte(hash + "|" + settingsHash))
		hash = hex.EncodeToString(combined[:])
	}
	return hash, nil
}

// ReloadConfigIfChanged runs the same config reload path used by filesystem events.
func (w *Watcher) ReloadConfigIfChanged() bool {
	if w == nil {
		return false
	}
	return w.reloadConfigIfChanged()
}

func (w *Watcher) reloadConfigIfChanged() bool {
	// File events and post-save reloads may arrive together; an older read must
	// not apply after a newer one.
	w.configApplyMu.Lock()
	defer w.configApplyMu.Unlock()

	src := w.source()
	if src == nil {
		return false
	}
	newHash, err := w.configFingerprint(src)
	if err != nil {
		log.Errorf("failed to fingerprint config source: %v", err)
		return false
	}

	w.clientsMutex.RLock()
	currentHash := w.lastConfigHash
	w.clientsMutex.RUnlock()

	if currentHash != "" && currentHash == newHash {
		log.Debugf("config content unchanged (hash match), skipping reload")
		return true
	}
	log.Infof("config changed, reloading: %s", w.configPath)
	if !w.reloadConfig() {
		return false
	}
	// Record the fingerprint that was actually applied. A failed reload leaves
	// the old hash in place so the poller can retry the same revision.
	w.clientsMutex.Lock()
	appliedHash := newHash
	if w.config != nil && w.config.SourceHash != "" && src.Kind() == configsource.KindFile {
		appliedHash = w.config.SourceHash
	}
	w.lastConfigHash = appliedHash
	w.clientsMutex.Unlock()
	w.persistConfigAsync()
	return true
}

func (w *Watcher) reloadConfig() bool {
	log.Debug("=========================== CONFIG RELOAD ============================")
	log.Debugf("starting config reload from: %s", w.configPath)

	src := w.source()
	var newConfig *config.Config
	var errLoadConfig error
	if src != nil && src.Kind() != configsource.KindFile {
		newConfig, errLoadConfig = configsource.Load(src, false)
	} else {
		newConfig, errLoadConfig = loadConfigFileFunc(w.configPath)
	}
	if errLoadConfig != nil {
		log.Errorf("failed to reload config: %v", errLoadConfig)
		return false
	}

	// SQLite-backed settings are source of truth for the fields they own. Apply
	// them on every reload so settings edits take effect like direct document
	// edits, instead of only at startup.
	if sqliteSource, ok := src.(*configsource.SQLite); ok && sqliteSource.Store != nil {
		if errApply := appenv.ApplyToConfig(context.Background(), sqliteSource.Store, newConfig); errApply != nil {
			log.Errorf("failed to apply SQLite settings during config reload: %v", errApply)
		}
	}

	resolvedNewAuthDir := ""
	if w.mirroredAuthDir != "" {
		newConfig.AuthDir = w.mirroredAuthDir
		resolvedNewAuthDir = w.mirroredAuthDir
	} else {
		if resolvedAuthDir, errResolveAuthDir := util.ResolveAuthDir(newConfig.AuthDir); errResolveAuthDir != nil {
			log.Errorf("failed to resolve auth directory from config: %v", errResolveAuthDir)
		} else {
			newConfig.AuthDir = resolvedAuthDir
			resolvedNewAuthDir = resolvedAuthDir
		}
	}

	w.authRescanMu.Lock()
	w.clientsMutex.Lock()
	var oldConfig *config.Config
	_ = yaml.Unmarshal(w.oldConfigYaml, &oldConfig)
	prevAuthDir := w.authDir
	w.oldConfigYaml, _ = yaml.Marshal(newConfig)
	w.config = newConfig
	if strings.TrimSpace(resolvedNewAuthDir) != "" {
		w.authDir = resolvedNewAuthDir
	}
	curAuthDir := w.authDir
	w.clientsMutex.Unlock()
	w.authRescanMu.Unlock()

	var affectedOAuthProviders []string
	if oldConfig != nil {
		_, affectedOAuthProviders = diff.DiffOAuthExcludedModelChanges(oldConfig.OAuthExcludedModels, newConfig.OAuthExcludedModels)
	}

	util.SetLogLevel(newConfig)
	if oldConfig != nil && oldConfig.Debug != newConfig.Debug {
		log.Debugf("log level updated - debug mode changed from %t to %t", oldConfig.Debug, newConfig.Debug)
	}
	// A persisted console level (chosen in the panel) still wins over the
	// debug-derived level after a reload; LOG_LEVEL env, when set at boot,
	// keeps winning.
	if s := appenv.DefaultSettings(); s == nil || !s.LogLevelSet {
		logging.ApplyPersistedLogLevel(newConfig.LogLevel)
	}

	if oldConfig != nil {
		details := diff.BuildConfigChangeDetails(oldConfig, newConfig)
		if len(details) > 0 {
			log.Info("config changes detected:")
			for _, d := range details {
				log.Infof("  %s", d)
			}
		} else {
			log.Debugf("no material config field changes detected")
		}
	}

	authDirChanged := oldConfig == nil || oldConfig.AuthDir != newConfig.AuthDir || prevAuthDir != curAuthDir
	if authDirChanged {
		w.syncAuthDirWatch()
	}
	retryConfigChanged := oldConfig != nil && (oldConfig.RequestRetry != newConfig.RequestRetry || oldConfig.MaxRetryInterval != newConfig.MaxRetryInterval || oldConfig.MaxRetryCredentials != newConfig.MaxRetryCredentials)
	forceAuthRefresh := oldConfig != nil && (oldConfig.ForceModelPrefix != newConfig.ForceModelPrefix || !reflect.DeepEqual(oldConfig.OAuthModelAlias, newConfig.OAuthModelAlias) || !reflect.DeepEqual(oldConfig.OAuthSettings, newConfig.OAuthSettings) || retryConfigChanged)

	log.Infof("config successfully reloaded, triggering client reload")
	w.reloadClients(authDirChanged, affectedOAuthProviders, forceAuthRefresh)
	return true
}
