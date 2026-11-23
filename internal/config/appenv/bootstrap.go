package appenv

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

// Info describes the credentials produced during first-run bootstrap.
type Info struct {
	FirstRun  bool
	LoginKey  string
	APIKey    string
	Migration string
}

// Bootstrap creates the data directory and database, seeds settings and
// credentials, imports a legacy configuration when present, and returns the
// information needed for the one-time first-run message.
func Bootstrap(s *Settings, legacyDir string) (*Store, *Info, error) {
	if err := os.MkdirAll(filepath.Join(s.DataDir, "db"), 0o700); err != nil {
		return nil, nil, fmt.Errorf("create data directory: %w", err)
	}
	store, err := Open(s.DBPath, s.EncryptionKey)
	if err != nil {
		return nil, nil, err
	}
	ctx := context.Background()
	info := &Info{}
	if _, ok, errGet := store.GetSetting(ctx, "bootstrapped_at"); errGet != nil {
		_ = store.Close()
		return nil, nil, errGet
	} else {
		info.FirstRun = !ok
	}

	// Import before seeding credentials so migrated keys are preserved.
	summary, errMigrate := MigrateLegacy(ctx, store, s, legacyDir)
	if errMigrate != nil {
		_ = store.Close()
		return nil, nil, errMigrate
	}
	info.Migration = summary

	// Keep a minimal config file for the legacy file watcher on a fresh install.
	legacyPath := filepath.Join(s.DataDir, "config.yaml")
	if _, statErr := os.Stat(legacyPath); os.IsNotExist(statErr) {
		content := fmt.Sprintf("port: %d\nauth-dir: %s\n", s.Port, filepath.Join(s.DataDir, "auths"))
		if errWrite := os.WriteFile(legacyPath, []byte(content), 0o600); errWrite != nil {
			_ = store.Close()
			return nil, nil, fmt.Errorf("create initial config: %w", errWrite)
		}
	}

	seeded := map[string]string{
		"port":                   fmt.Sprintf("%d", s.Port),
		"host":                   s.Host,
		"bind_addr":              s.BindAddr,
		"data_dir":               s.DataDir,
		"db_path":                s.DBPath,
		"log_level":              s.LogLevel,
		"auto_update":            fmt.Sprintf("%t", s.AutoUpdate),
		"credentials_encryption": "none",
	}
	if store.encryptionKey != nil {
		seeded["credentials_encryption"] = "aes-gcm"
	}
	for key, value := range seeded {
		if errSet := store.SetSetting(ctx, key, value); errSet != nil {
			_ = store.Close()
			return nil, nil, fmt.Errorf("seed setting %s: %w", key, errSet)
		}
	}
	if err = SeedDefaults(ctx, store); err != nil {
		_ = store.Close()
		return nil, nil, fmt.Errorf("seed editable settings: %w", err)
	}

	// Only produce a login key on first run (or when INITIAL_PASSWORD is set).
	// Later runs must not rotate the key: the bcrypt hash persisted in the
	// config file is the credential that keeps working across restarts.
	if info.FirstRun || s.InitialPassword != "" {
		info.LoginKey = s.InitialPassword
		if info.LoginKey == "" {
			info.LoginKey, err = RandomToken()
			if err != nil {
				_ = store.Close()
				return nil, nil, err
			}
		}
		if err = store.SetSetting(ctx, "initial_password_hash", HashSecret(info.LoginKey)); err != nil {
			_ = store.Close()
			return nil, nil, err
		}
	}

	keys, err := store.ListAPIKeys(ctx)
	if err != nil {
		_ = store.Close()
		return nil, nil, err
	}
	if len(keys) == 0 {
		info.APIKey = s.APIKey
		if info.APIKey == "" {
			info.APIKey, err = RandomToken()
			if err != nil {
				_ = store.Close()
				return nil, nil, err
			}
		}
		if err = store.AddAPIKey(ctx, "default", "Default client key", HashSecret(info.APIKey), info.APIKey[:8], true); err != nil {
			_ = store.Close()
			return nil, nil, err
		}
	}
	if err = store.SetSetting(ctx, "bootstrapped_at", time.Now().UTC().Format(time.RFC3339)); err != nil {
		_ = store.Close()
		return nil, nil, err
	}
	return store, info, nil
}

// RandomToken returns a 32-byte random hex token.
func RandomToken() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("generate token: %w", err)
	}
	return hex.EncodeToString(buf), nil
}

// HashSecret returns a SHA-256 hex digest used for key fingerprints.
func HashSecret(secret string) string {
	sum := sha256.Sum256([]byte(secret))
	return hex.EncodeToString(sum[:])
}

// PrintFirstRun prints the one-time first-run information to stdout.
func PrintFirstRun(s *Settings, info *Info) {
	if info == nil || !info.FirstRun {
		return
	}
	fmt.Println("XinuGate is ready.")
	fmt.Printf("Dashboard: %s\n", s.DashboardURL())
	fmt.Printf("Login key: %s\n", info.LoginKey)
	if info.APIKey != "" {
		fmt.Printf("Client API key: %s\n", info.APIKey)
	}
	if info.Migration != "" {
		fmt.Printf("Migration: %s\n", info.Migration)
	}
	fmt.Println("Save these values now. They are shown only on first run.")
}
