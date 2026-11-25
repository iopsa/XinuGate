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

	log "github.com/sirupsen/logrus"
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
// information needed for the one-time first-run message. When quarantineLegacy
// is true, an imported config.yaml is renamed aside so the runtime has no
// config file left in the data directory.
func Bootstrap(s *Settings, legacyDir string, quarantineLegacy ...bool) (*Store, *Info, error) {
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

	// SQLite is the authoritative configuration document. Import an existing
	// legacy config.yaml once, otherwise seed a minimal document. No runtime
	// config file is written anymore.
	if _, _, ok, errGet := store.ConfigDocument(ctx); errGet != nil {
		_ = store.Close()
		return nil, nil, errGet
	} else if !ok {
		legacyPath := filepath.Join(legacyDir, "config.yaml")
		var content []byte
		importedLegacy := false
		if data, errRead := os.ReadFile(legacyPath); errRead == nil {
			content = data
			importedLegacy = true
		} else if !os.IsNotExist(errRead) {
			_ = store.Close()
			return nil, nil, fmt.Errorf("read legacy config: %w", errRead)
		} else {
			content = []byte(fmt.Sprintf("port: %d\nauth-dir: %q\n", s.Port, filepath.Join(s.DataDir, "auths")))
		}
		if errSet := store.SetConfigDocument(ctx, content); errSet != nil {
			_ = store.Close()
			return nil, nil, fmt.Errorf("seed config document: %w", errSet)
		}
		if importedLegacy && len(quarantineLegacy) > 0 && quarantineLegacy[0] {
			quarantineImportedConfig(legacyPath)
		}
	}

	// A key added after data was stored plaintext does not encrypt the
	// existing rows on its own: Encrypt only runs on write. Re-encrypt the
	// stored document and provider credentials once, so the
	// credentials_encryption flag seeded below reflects reality instead of
	// overstating coverage. Without a key this is a no-op; a failure aborts
	// startup loudly instead of silently leaving plaintext behind.
	if reencrypted, errReencrypt := store.ReencryptStoredCredentials(ctx); errReencrypt != nil {
		_ = store.Close()
		return nil, nil, fmt.Errorf("re-encrypt stored credentials: %w", errReencrypt)
	} else if reencrypted > 0 {
		log.Infof("re-encrypted %d stored credential value(s) with ENCRYPTION_KEY", reencrypted)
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
		var errSet error
		if key == "credentials_encryption" {
			errSet = store.SetSetting(ctx, key, value)
		} else {
			errSet = store.SetSettingIfMissing(ctx, key, value)
		}
		if errSet != nil {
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

// quarantineImportedConfig moves an imported config.yaml aside. The original
// is already backed up by MigrateLegacy; renaming is best effort and never
// fails bootstrap, because SQLite is now the authoritative document.
func quarantineImportedConfig(path string) {
	targets := []string{
		path + ".imported",
		path + ".imported-" + time.Now().UTC().Format("20060102-150405"),
	}
	for _, target := range targets {
		if errRename := os.Rename(path, target); errRename == nil {
			log.WithFields(log.Fields{"from": path, "to": target}).Info("legacy config quarantined after SQLite import")
			return
		}
	}
	log.WithField("path", path).Warn("failed to quarantine imported legacy config; SQLite remains authoritative")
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
