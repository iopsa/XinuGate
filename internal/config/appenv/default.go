package appenv

import "sync"

var (
	defaultMu    sync.RWMutex
	defaultStore *Store
	defaultEnv   *Settings
)

// SetDefault registers the process-wide settings store and bootstrap settings.
func SetDefault(store *Store, settings *Settings) {
	defaultMu.Lock()
	defer defaultMu.Unlock()
	defaultStore, defaultEnv = store, settings
}

// Default returns the process-wide settings store, or nil before bootstrap.
func Default() *Store {
	defaultMu.RLock()
	defer defaultMu.RUnlock()
	return defaultStore
}

// DefaultSettings returns the bootstrap settings used by this process.
func DefaultSettings() *Settings {
	defaultMu.RLock()
	defer defaultMu.RUnlock()
	return defaultEnv
}
