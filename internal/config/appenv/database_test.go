package appenv

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func testSettings(t *testing.T) *Settings {
	t.Helper()
	dir := t.TempDir()
	return &Settings{
		Port:     20128,
		DataDir:  dir,
		DBPath:   filepath.Join(dir, "db", "data.sqlite"),
		LogLevel: "info",
	}
}

func TestBootstrapSeedsSettingsAndKeys(t *testing.T) {
	s := testSettings(t)
	store, info, err := Bootstrap(s, t.TempDir())
	if err != nil {
		t.Fatalf("Bootstrap: %v", err)
	}
	defer func() { _ = store.Close() }()
	ctx := context.Background()
	if !info.FirstRun || info.LoginKey == "" || info.APIKey == "" {
		t.Fatalf("first-run info incomplete: %+v", info)
	}
	for _, key := range []string{"port", "data_dir", "db_path", "log_level", "bootstrapped_at"} {
		if _, ok, errGet := store.GetSetting(ctx, key); errGet != nil || !ok {
			t.Errorf("setting %q missing (ok=%v, err=%v)", key, ok, errGet)
		}
	}
	keys, err := store.ListAPIKeys(ctx)
	if err != nil || len(keys) != 1 {
		t.Fatalf("ListAPIKeys = %v, %v", keys, err)
	}
	if keys[0].Hash != HashSecret(info.APIKey) {
		t.Error("API key hash does not match generated key")
	}
	_, info2, err := Bootstrap(s, t.TempDir())
	if err != nil {
		t.Fatalf("second Bootstrap: %v", err)
	}
	if info2.FirstRun {
		t.Error("second bootstrap reported first run")
	}
}

func TestSchemaIsAdditiveAndIdempotent(t *testing.T) {
	s := testSettings(t)
	store, _, err := Bootstrap(s, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()
	if err = store.Migrate(context.Background()); err != nil {
		t.Fatalf("second migration: %v", err)
	}
	rows, err := store.DB().Query(`SELECT name FROM sqlite_master WHERE type='table' AND name IN
		('settings','provider_connections','api_keys','model_settings','usage_logs','usage_daily','auth_sessions')`)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	var count int
	for rows.Next() {
		count++
	}
	if count != 7 {
		t.Errorf("found %d tables, want 7", count)
	}
}

func TestEncryptionAtRest(t *testing.T) {
	s := testSettings(t)
	s.EncryptionKey = "test-encryption-key"
	store, err := Open(s.DBPath, s.EncryptionKey)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()
	secret := `{"api_key":"sensitive-value"}`
	encrypted, err := store.Encrypt(secret)
	if err != nil {
		t.Fatal(err)
	}
	if encrypted == secret || strings.Contains(encrypted, "sensitive") {
		t.Fatalf("credentials not encrypted: %q", encrypted)
	}
	decrypted, err := store.Decrypt(encrypted)
	if err != nil || decrypted != secret {
		t.Fatalf("Decrypt = %q, %v", decrypted, err)
	}
}

func TestLegacyMigrationIsIdempotent(t *testing.T) {
	s := testSettings(t)
	legacy := t.TempDir()
	configBody := "port: 8317\napi-keys:\n  - legacy-client-key\nremote-management:\n  secret-key: legacy-secret\nopenai-compatibility:\n  - name: Nous\n    base-url: https://example.test/v1\n    api-key-entries:\n      - api-key: provider-key\n"
	if err := os.WriteFile(filepath.Join(legacy, "config.yaml"), []byte(configBody), 0o600); err != nil {
		t.Fatal(err)
	}
	auths := filepath.Join(legacy, "auths")
	if err := os.MkdirAll(auths, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(auths, "account.json"), []byte(`{"type":"oauth"}`), 0o600); err != nil {
		t.Fatal(err)
	}

	store, err := Open(s.DBPath, "")
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	summary, err := MigrateLegacy(ctx, store, s, legacy)
	if err != nil {
		t.Fatalf("MigrateLegacy: %v", err)
	}
	if !strings.Contains(summary, "API key") || !strings.Contains(summary, "OAuth") {
		t.Errorf("summary = %q", summary)
	}
	keys, _ := store.ListAPIKeys(ctx)
	providers, _ := store.ListProviderConnections(ctx)
	if len(keys) != 1 || len(providers) != 2 {
		t.Fatalf("imported %d keys, %d providers", len(keys), len(providers))
	}
	backupDirs, _ := filepath.Glob(filepath.Join(s.DataDir, "backup-migration-*"))
	if len(backupDirs) != 1 {
		t.Fatalf("backup dirs = %v", backupDirs)
	}
	if _, err = os.Stat(filepath.Join(backupDirs[0], "config.yaml")); err != nil {
		t.Errorf("backup config.yaml missing: %v", err)
	}
	if _, err = os.Stat(filepath.Join(backupDirs[0], "auths", "account.json")); err != nil {
		t.Errorf("backup auths missing: %v", err)
	}
	if _, err = os.Stat(filepath.Join(s.DataDir, "MIGRATED.txt")); err != nil {
		t.Errorf("MIGRATED.txt missing: %v", err)
	}
	second, err := MigrateLegacy(ctx, store, s, legacy)
	if err != nil || second == "" {
		t.Fatalf("second migration = %q, %v", second, err)
	}
	keys2, _ := store.ListAPIKeys(ctx)
	if len(keys2) != len(keys) {
		t.Error("second migration duplicated keys")
	}
	_ = store.Close()
}
