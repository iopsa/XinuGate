package appenv

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/MoeForge/moego/json"
	"gopkg.in/yaml.v3"
)

type legacyConfig struct {
	Port                   int       `yaml:"port"`
	Host                   string    `yaml:"host"`
	AuthDir                string    `yaml:"auth-dir"`
	Debug                  bool      `yaml:"debug"`
	RequestRetry           int       `yaml:"request-retry"`
	DisableCooling         bool      `yaml:"disable-cooling"`
	UsageStatisticsEnabled bool      `yaml:"usage-statistics-enabled"`
	PublicModelsEndpoint   bool      `yaml:"public-models-endpoint"`
	ShutdownTimeoutSeconds int       `yaml:"shutdown-timeout"`
	APIKeys                yaml.Node `yaml:"api-keys"`
	RemoteManagement       struct {
		SecretKey              string `yaml:"secret-key"`
		AllowRemote            bool   `yaml:"allow-remote"`
		DisableControlPanel    bool   `yaml:"disable-control-panel"`
		DisableAutoUpdatePanel bool   `yaml:"disable-auto-update-panel"`
	} `yaml:"remote-management"`
	Management struct {
		SecretKey              string `yaml:"secret-key"`
		AllowRemote            bool   `yaml:"allow-remote"`
		DisableControlPanel    bool   `yaml:"disable-control-panel"`
		DisableAutoUpdatePanel bool   `yaml:"disable-auto-update-panel"`
	} `yaml:"management"`
	OpenAICompatibility []struct {
		Name          string `yaml:"name"`
		BaseURL       string `yaml:"base-url"`
		Disabled      bool   `yaml:"disabled"`
		APIKeyEntries []struct {
			APIKey   string `yaml:"api-key"`
			ProxyURL string `yaml:"proxy-url"`
		} `yaml:"api-key-entries"`
	} `yaml:"openai-compatibility"`
}

// MigrateLegacy imports a legacy config.yaml and auths/ folder into the new
// database. It is idempotent, backs up every source file first and never
// deletes old data.
func MigrateLegacy(ctx context.Context, store *Store, s *Settings, legacyDir string) (string, error) {
	marker := filepath.Join(s.DataDir, "MIGRATED.txt")
	if _, err := os.Stat(marker); err == nil {
		return "legacy data already migrated", nil
	}
	if strings.TrimSpace(legacyDir) == "" {
		legacyDir, _ = os.Getwd()
	}
	configPath := filepath.Join(legacyDir, "config.yaml")
	authDir := filepath.Join(legacyDir, "auths")
	configInfo, configErr := os.Stat(configPath)
	authInfo, authErr := os.Stat(authDir)
	if configErr != nil && authErr != nil {
		return "", nil
	}

	backup := filepath.Join(s.DataDir, "backup-migration-"+time.Now().UTC().Format("20060102-150405"))
	if err := os.MkdirAll(backup, 0o700); err != nil {
		return "", fmt.Errorf("create backup directory: %w", err)
	}
	var copied []string
	if configErr == nil && !configInfo.IsDir() {
		if err := copyFile(configPath, filepath.Join(backup, "config.yaml")); err != nil {
			return "", fmt.Errorf("back up config.yaml: %w", err)
		}
		copied = append(copied, "config.yaml")
	}
	if authErr == nil && authInfo.IsDir() {
		if err := copyDir(authDir, filepath.Join(backup, "auths")); err != nil {
			return "", fmt.Errorf("back up auths/: %w", err)
		}
		copied = append(copied, "auths/")
	}

	var legacy legacyConfig
	var summary []string
	if configErr == nil {
		data, err := os.ReadFile(configPath)
		if err != nil {
			return "", fmt.Errorf("read legacy config: %w", err)
		}
		if err = yaml.Unmarshal(data, &legacy); err != nil {
			return "", fmt.Errorf("parse legacy config: %w", err)
		}
		// Import every setting that has a slot in the new schema. Values that
		// have no equivalent (routing tables, model lists, custom headers)
		// remain in the backup for manual review.
		importedSettings := map[string]string{
			"debug":                                strconv.FormatBool(legacy.Debug),
			"request_retry":                        strconv.Itoa(legacy.RequestRetry),
			"disable_cooling":                      strconv.FormatBool(legacy.DisableCooling),
			"usage_statistics_enabled":             strconv.FormatBool(legacy.UsageStatisticsEnabled),
			"public_models_endpoint":               strconv.FormatBool(legacy.PublicModelsEndpoint),
			"shutdown_timeout_seconds":             strconv.Itoa(legacy.ShutdownTimeoutSeconds),
			"auth_dir":                             legacy.AuthDir,
			"management_allow_remote":              strconv.FormatBool(legacy.RemoteManagement.AllowRemote || legacy.Management.AllowRemote),
			"management_disable_control_panel":     strconv.FormatBool(legacy.RemoteManagement.DisableControlPanel || legacy.Management.DisableControlPanel),
			"management_disable_auto_update_panel": strconv.FormatBool(legacy.RemoteManagement.DisableAutoUpdatePanel || legacy.Management.DisableAutoUpdatePanel),
		}
		settingCount := 0
		for key, value := range importedSettings {
			if value == "" || value == "0" || value == "false" {
				continue
			}
			if err = store.SetSetting(ctx, key, value); err != nil {
				return "", fmt.Errorf("import setting %s: %w", key, err)
			}
			settingCount++
		}
		if settingCount > 0 {
			summary = append(summary, fmt.Sprintf("%d setting(s)", settingCount))
		}
		apiKeys := collectLegacyAPIKeys(&legacy.APIKeys, true)
		for i, key := range apiKeys {
			if strings.TrimSpace(key) == "" {
				continue
			}
			id := fmt.Sprintf("legacy-api-key-%d", i+1)
			if err = store.AddAPIKey(ctx, id, fmt.Sprintf("Imported key %d", i+1), HashSecret(key), key[:min(8, len(key))], true); err != nil {
				return "", fmt.Errorf("import API key: %w", err)
			}
		}
		if len(apiKeys) > 0 {
			summary = append(summary, fmt.Sprintf("%d API key(s)", len(apiKeys)))
		}
		secret := legacy.RemoteManagement.SecretKey
		if secret == "" {
			secret = legacy.Management.SecretKey
		}
		if strings.TrimSpace(secret) != "" {
			if err = store.SetSetting(ctx, "legacy_secret_key_hash", HashSecret(secret)); err != nil {
				return "", fmt.Errorf("import management secret: %w", err)
			}
			summary = append(summary, "management secret (hashed)")
		}
		for i, provider := range legacy.OpenAICompatibility {
			if provider.Disabled || strings.TrimSpace(provider.Name) == "" {
				continue
			}
			cred := map[string]any{"base_url": provider.BaseURL}
			var keys []string
			for _, entry := range provider.APIKeyEntries {
				if strings.TrimSpace(entry.APIKey) != "" {
					keys = append(keys, entry.APIKey)
				}
			}
			cred["api_keys"] = keys
			credJSON, errJSON := marshalLegacy(cred)
			if errJSON != nil {
				return "", errJSON
			}
			id := fmt.Sprintf("legacy-provider-%d", i+1)
			proxyURL := ""
			for _, entry := range provider.APIKeyEntries {
				if entry.ProxyURL != "" {
					proxyURL = entry.ProxyURL
					break
				}
			}
			if err = store.AddProviderConnection(ctx, id, provider.Name, "apikey", provider.Name, credJSON, proxyURL, true); err != nil {
				return "", fmt.Errorf("import provider %s: %w", provider.Name, err)
			}
		}
		if len(legacy.OpenAICompatibility) > 0 {
			summary = append(summary, fmt.Sprintf("%d provider connection(s)", len(legacy.OpenAICompatibility)))
		}
	}

	var oauthCount int
	if authErr == nil && authInfo.IsDir() {
		entries, err := os.ReadDir(authDir)
		if err != nil {
			return "", fmt.Errorf("read auths/: %w", err)
		}
		for _, entry := range entries {
			if entry.IsDir() || !strings.HasSuffix(strings.ToLower(entry.Name()), ".json") {
				continue
			}
			data, err := os.ReadFile(filepath.Join(authDir, entry.Name()))
			if err != nil {
				return "", fmt.Errorf("read credential: %w", err)
			}
			id := "legacy-oauth-" + strings.TrimSuffix(entry.Name(), filepath.Ext(entry.Name()))
			if err = store.AddProviderConnection(ctx, id, "oauth", "oauth", strings.TrimSuffix(entry.Name(), filepath.Ext(entry.Name())), string(data), "", true); err != nil {
				return "", fmt.Errorf("import OAuth credential: %w", err)
			}
			oauthCount++
		}
	}
	if oauthCount > 0 {
		summary = append(summary, fmt.Sprintf("%d OAuth account(s)", oauthCount))
	}

	if len(summary) == 0 {
		summary = append(summary, "no credentials found")
	}
	text := "XinuGate legacy migration\n\nBacked up to: " + backup + "\nImported: " + strings.Join(summary, ", ") + "\nOld files were kept unchanged.\n\n" +
		"Note: settings without a slot in the new schema (routing tables, model lists, custom headers, quotas) were NOT imported. " +
		"Review the backed-up config.yaml and re-apply any of those values from the Web UI if needed.\n"
	if err := os.WriteFile(marker, []byte(text), 0o600); err != nil {
		return "", fmt.Errorf("write migration summary: %w", err)
	}
	return strings.Join(summary, ", "), nil
}

// collectLegacyAPIKeys walks the legacy api-keys node. Both the old flat list
// and the newer nested layout (provider -> scalar key, or provider -> entries
// with api-key fields) are supported. When direct is true, scalar values of
// the current mapping are themselves keys.
func collectLegacyAPIKeys(node *yaml.Node, direct bool) []string {
	var out []string
	if node == nil {
		return out
	}
	switch node.Kind {
	case yaml.ScalarNode:
		if direct {
			if value := strings.TrimSpace(node.Value); value != "" {
				out = append(out, value)
			}
		}
	case yaml.SequenceNode:
		for _, child := range node.Content {
			if child.Kind == yaml.ScalarNode && direct {
				if value := strings.TrimSpace(child.Value); value != "" {
					out = append(out, value)
				}
				continue
			}
			out = append(out, collectLegacyAPIKeys(child, false)...)
		}
	case yaml.MappingNode:
		for i := 0; i+1 < len(node.Content); i += 2 {
			key, value := node.Content[i], node.Content[i+1]
			name := strings.ToLower(strings.TrimSpace(key.Value))
			if name == "api-key" || name == "api_key" || name == "key" {
				out = append(out, collectLegacyAPIKeys(value, true)...)
				continue
			}
			if direct {
				if value.Kind == yaml.ScalarNode {
					out = append(out, collectLegacyAPIKeys(value, true)...)
					continue
				}
				out = append(out, collectLegacyAPIKeys(value, false)...)
				continue
			}
			if value.Kind == yaml.MappingNode || value.Kind == yaml.SequenceNode {
				out = append(out, collectLegacyAPIKeys(value, false)...)
			}
		}
	}
	return out
}

func marshalLegacy(value any) (string, error) {
	data, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	return string(data), nil
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer func() { _ = out.Close() }()
	_, err = io.Copy(out, in)
	return err
}

func copyDir(src, dst string) error {
	if err := os.MkdirAll(dst, 0o700); err != nil {
		return err
	}
	entries, err := os.ReadDir(src)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		srcPath := filepath.Join(src, entry.Name())
		dstPath := filepath.Join(dst, entry.Name())
		if entry.IsDir() {
			if err = copyDir(srcPath, dstPath); err != nil {
				return err
			}
			continue
		}
		if err = copyFile(srcPath, dstPath); err != nil {
			return err
		}
	}
	return nil
}
