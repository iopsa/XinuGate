// Package appenv implements XinuGate's ENV-first configuration and the SQLite
// settings store. Environment variables are the bootstrap source of truth;
// Web UI-editable values live in SQLite.
package appenv

import (
	"bufio"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
)

// Settings holds the bootstrap configuration read from the environment.
type Settings struct {
	Port            int
	PortSet         bool
	Host            string
	BindAddr        string
	DataDir         string
	DBPath          string
	InitialPassword string
	APIKey          string
	AutoUpdate      bool
	HTTPProxy       string
	HTTPSProxy      string
	TrustProxy      bool
	TrustedProxies  string
	LogLevel        string
	LogLevelSet     bool
	EncryptionKey   string
}

// DefaultDataDir returns the platform default data directory.
func DefaultDataDir() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		home = "."
	}
	if runtime.GOOS == "windows" {
		if appData := os.Getenv("APPDATA"); appData != "" {
			return filepath.Join(appData, "xinugate")
		}
		return filepath.Join(home, "AppData", "Roaming", "xinugate")
	}
	return filepath.Join(home, "xinugate")
}

// Load reads ENV and the .env file in the data directory. Process environment
// wins over the file; for aliased variables the unprefixed name wins over the
// XINUGATE_ prefixed name.
func Load() (*Settings, error) {
	base := DefaultDataDir()
	if v, ok := envValue("DATA_DIR", base); ok && strings.TrimSpace(v) != "" {
		base = strings.TrimSpace(v)
	}
	fileVars, err := parseEnvFile(filepath.Join(base, ".env"))
	if err != nil {
		return nil, fmt.Errorf("parse .env: %w", err)
	}
	dataDir := base
	if v, ok := value("DATA_DIR", fileVars); ok && strings.TrimSpace(v) != "" {
		dataDir = strings.TrimSpace(v)
	}
	if dataDir != base {
		extra, errExtra := parseEnvFile(filepath.Join(dataDir, ".env"))
		if errExtra != nil {
			return nil, fmt.Errorf("parse .env in DATA_DIR: %w", errExtra)
		}
		for k, v := range extra {
			if _, exists := fileVars[k]; !exists {
				fileVars[k] = v
			}
		}
	}

	_, portSet := value("PORT", fileVars)
	_, logLevelSet := value("LOG_LEVEL", fileVars)
	settings := &Settings{
		Port:            envInt(valueOrDefault("PORT", fileVars, "20128")),
		PortSet:         portSet,
		Host:            valueOrDefault("HOST", fileVars, ""),
		BindAddr:        valueOrDefault("BIND_ADDR", fileVars, ""),
		DataDir:         dataDir,
		InitialPassword: valueOrDefault("INITIAL_PASSWORD", fileVars, ""),
		APIKey:          valueOrDefault("API_KEY", fileVars, ""),
		AutoUpdate:      envBool(valueOrDefault("AUTO_UPDATE", fileVars, "false")),
		HTTPProxy:       valueOrDefault("HTTP_PROXY", fileVars, ""),
		HTTPSProxy:      valueOrDefault("HTTPS_PROXY", fileVars, ""),
		TrustProxy:      envBool(valueOrDefault("TRUST_PROXY", fileVars, "false")),
		TrustedProxies:  valueOrDefault("TRUSTED_PROXIES", fileVars, ""),
		LogLevel:        strings.ToLower(valueOrDefault("LOG_LEVEL", fileVars, "info")),
		LogLevelSet:     logLevelSet,
		EncryptionKey:   valueOrDefault("ENCRYPTION_KEY", fileVars, ""),
	}
	if settings.Port <= 0 || settings.Port > 65535 {
		return nil, fmt.Errorf("invalid PORT %d", settings.Port)
	}
	switch settings.LogLevel {
	case "err", "error", "warn", "warning", "info", "debug":
	default:
		return nil, fmt.Errorf("invalid LOG_LEVEL %q (want err, warn, info or debug)", settings.LogLevel)
	}
	settings.DBPath = valueOrDefault("DB_PATH", fileVars, filepath.Join(dataDir, "db", "data.sqlite"))
	return settings, nil
}

// Address returns the host:port listen address. An empty host means all interfaces.
func (s *Settings) Address() string {
	host := strings.TrimSpace(s.Host)
	if host == "" {
		host = strings.TrimSpace(s.BindAddr)
	}
	return fmt.Sprintf("%s:%d", host, s.Port)
}

// DashboardURL returns the local dashboard URL for the configured port.
func (s *Settings) DashboardURL() string {
	return fmt.Sprintf("http://127.0.0.1:%d/", s.Port)
}

// value returns a setting from the process environment or the .env file.
// The unprefixed name takes precedence over XINUGATE_NAME.
func value(name string, fileVars map[string]string) (string, bool) {
	if v, ok := envValue(name, ""); ok {
		return v, true
	}
	if v, ok := fileVars[name]; ok {
		return v, true
	}
	if v, ok := envValue("XINUGATE_"+name, ""); ok {
		return v, true
	}
	if v, ok := fileVars["XINUGATE_"+name]; ok {
		return v, true
	}
	return "", false
}

// valueOrDefault looks up name with aliases and falls back to def.
func valueOrDefault(name string, fileVars map[string]string, def string) string {
	if v, ok := value(name, fileVars); ok && strings.TrimSpace(v) != "" {
		return strings.TrimSpace(v)
	}
	return def
}

func envValue(name, def string) (string, bool) {
	v, ok := os.LookupEnv(name)
	if !ok {
		return def, false
	}
	return v, true
}

func envInt(raw string) int {
	n, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil {
		return 0
	}
	return n
}

func envBool(raw string) bool {
	b, err := strconv.ParseBool(strings.TrimSpace(raw))
	if err != nil {
		return false
	}
	return b
}

// parseEnvFile implements the small .env subset used by XinuGate: KEY=VALUE
// lines, # comments and optional surrounding quotes. No shell expansion.
func parseEnvFile(path string) (map[string]string, error) {
	vars := make(map[string]string)
	f, err := os.Open(path)
	if err != nil {
		if os.IsNotExist(err) {
			return vars, nil
		}
		return nil, err
	}
	defer func() {
		if errClose := f.Close(); errClose != nil {
			_, _ = fmt.Fprintf(os.Stderr, "warning: close .env: %v\n", errClose)
		}
	}()
	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		line = strings.TrimPrefix(line, "export ")
		key, val, found := strings.Cut(line, "=")
		if !found {
			continue
		}
		key = strings.TrimSpace(key)
		val = strings.Trim(strings.TrimSpace(val), `"'`)
		if key != "" {
			vars[key] = val
		}
	}
	if errScan := scanner.Err(); errScan != nil {
		return nil, errScan
	}
	return vars, nil
}
