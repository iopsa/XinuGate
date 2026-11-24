package appenv

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBootstrapQuarantinesImportedLegacyConfig(t *testing.T) {
	s := testSettings(t)
	legacyPath := filepath.Join(s.DataDir, "config.yaml")
	if errWrite := os.WriteFile(legacyPath, []byte("port: 20128\n"), 0o600); errWrite != nil {
		t.Fatalf("WriteFile() error = %v", errWrite)
	}

	store, _, err := Bootstrap(s, s.DataDir, true)
	if err != nil {
		t.Fatalf("Bootstrap() error = %v", err)
	}
	defer func() {
		_ = store.Close()
	}()

	if _, errStat := os.Stat(legacyPath); !os.IsNotExist(errStat) {
		t.Fatalf("legacy config still exists after import: %v", errStat)
	}
	if _, errStat := os.Stat(legacyPath + ".imported"); errStat != nil {
		t.Fatalf("legacy config was not quarantined: %v", errStat)
	}
}

func TestConfigDocumentRevisionTracksDirectEdits(t *testing.T) {
	store, err := Open(t.TempDir()+"/data.sqlite", "")
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	defer func() {
		_ = store.Close()
	}()
	ctx := context.Background()

	if errSet := store.SetConfigDocument(ctx, []byte("port: 20128\n")); errSet != nil {
		t.Fatalf("SetConfigDocument() error = %v", errSet)
	}
	before, err := store.ConfigDocumentRevision(ctx)
	if err != nil {
		t.Fatalf("ConfigDocumentRevision() error = %v", err)
	}

	db := store.DB()
	if _, errExec := db.ExecContext(ctx, `UPDATE config_documents SET data = ? WHERE id = 1`, "port: 20129\n"); errExec != nil {
		t.Fatalf("direct UPDATE error = %v", errExec)
	}
	afterUpdate, err := store.ConfigDocumentRevision(ctx)
	if err != nil {
		t.Fatalf("ConfigDocumentRevision() after UPDATE error = %v", err)
	}
	if afterUpdate <= before {
		t.Fatalf("revision after direct UPDATE = %d, want > %d", afterUpdate, before)
	}

	// GUI tools commonly rewrite a row with INSERT OR REPLACE; that must not be
	// invisible to the watcher either.
	if _, errExec := db.ExecContext(ctx, `INSERT OR REPLACE INTO config_documents(id, data, revision, updated_at) VALUES(1, ?, 1, '2026-01-01T00:00:00Z')`, "port: 20130\n"); errExec != nil {
		t.Fatalf("INSERT OR REPLACE error = %v", errExec)
	}
	afterReplace, err := store.ConfigDocumentRevision(ctx)
	if err != nil {
		t.Fatalf("ConfigDocumentRevision() after REPLACE error = %v", err)
	}
	if afterReplace <= 1 {
		t.Fatalf("revision after REPLACE = %d, want > 1", afterReplace)
	}
}

func TestSettingsEditsAdvanceConfigRevisionAndFingerprint(t *testing.T) {
	store, err := Open(t.TempDir()+"/data.sqlite", "")
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	defer func() {
		_ = store.Close()
	}()
	ctx := context.Background()

	if errSet := store.SetConfigDocument(ctx, []byte("{}\n")); errSet != nil {
		t.Fatalf("SetConfigDocument() error = %v", errSet)
	}
	beforeRevision, err := store.ConfigDocumentRevision(ctx)
	if err != nil {
		t.Fatalf("ConfigDocumentRevision() error = %v", err)
	}
	beforeFingerprint, err := store.SettingsFingerprint(ctx)
	if err != nil {
		t.Fatalf("SettingsFingerprint() error = %v", err)
	}

	if errSet := store.SetSetting(ctx, "debug", "true"); errSet != nil {
		t.Fatalf("SetSetting() error = %v", errSet)
	}
	afterRevision, err := store.ConfigDocumentRevision(ctx)
	if err != nil {
		t.Fatalf("ConfigDocumentRevision() after setting error = %v", err)
	}
	if afterRevision <= beforeRevision {
		t.Fatalf("revision after setting write = %d, want > %d", afterRevision, beforeRevision)
	}
	afterFingerprint, err := store.SettingsFingerprint(ctx)
	if err != nil {
		t.Fatalf("SettingsFingerprint() after setting error = %v", err)
	}
	if afterFingerprint == beforeFingerprint {
		t.Fatal("settings fingerprint did not change")
	}

	// Bootstrap seeding must not overwrite a value the user already edited.
	if errSet := store.SetSettingIfMissing(ctx, "debug", "false"); errSet != nil {
		t.Fatalf("SetSettingIfMissing() error = %v", errSet)
	}
	value, _, errGet := store.GetSetting(ctx, "debug")
	if errGet != nil {
		t.Fatalf("GetSetting() error = %v", errGet)
	}
	if !strings.EqualFold(value, "true") {
		t.Fatalf("debug = %q, want true", value)
	}
}
