package appenv

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoadAliasesAndPrecedence(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("DATA_DIR", dir)
	t.Setenv("PORT", "22000")
	t.Setenv("XINUGATE_PORT", "23000")
	t.Setenv("XINUGATE_LOG_LEVEL", "debug")
	t.Setenv("XINUGATE_INITIAL_PASSWORD", "from-prefixed")
	t.Setenv("INITIAL_PASSWORD", "from-plain")

	s, err := Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if s.Port != 22000 {
		t.Errorf("PORT precedence = %d, want 22000", s.Port)
	}
	if s.LogLevel != "debug" {
		t.Errorf("LOG_LEVEL = %q, want debug", s.LogLevel)
	}
	if s.InitialPassword != "from-plain" {
		t.Errorf("INITIAL_PASSWORD = %q, want from-plain", s.InitialPassword)
	}
	if s.DataDir != dir {
		t.Errorf("DATA_DIR = %q, want %q", s.DataDir, dir)
	}
	if want := filepath.Join(dir, "db", "data.sqlite"); s.DBPath != want {
		t.Errorf("DB_PATH = %q, want %q", s.DBPath, want)
	}
}

func TestLoadEnvFileAndDBPathOverride(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("DATA_DIR", dir)
	envBody := "# XinuGate test\nPORT=20128\nXINUGATE_LOG_LEVEL=warn\nDB_PATH=\"" + filepath.Join(dir, "custom.sqlite") + "\"\nINITIAL_PASSWORD='file-secret'\n"
	if err := os.WriteFile(filepath.Join(dir, ".env"), []byte(envBody), 0o600); err != nil {
		t.Fatal(err)
	}
	s, err := Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if s.LogLevel != "warn" {
		t.Errorf("LOG_LEVEL from .env = %q, want warn", s.LogLevel)
	}
	if s.DBPath != filepath.Join(dir, "custom.sqlite") {
		t.Errorf("DB_PATH = %q", s.DBPath)
	}
	if s.InitialPassword != "file-secret" {
		t.Errorf("INITIAL_PASSWORD = %q", s.InitialPassword)
	}
}

func TestLoadRejectsInvalidValues(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("DATA_DIR", dir)
	t.Setenv("PORT", "not-a-port")
	if _, err := Load(); err == nil {
		t.Fatal("expected invalid PORT error")
	}
	t.Setenv("PORT", "20128")
	t.Setenv("LOG_LEVEL", "loud")
	if _, err := Load(); err == nil {
		t.Fatal("expected invalid LOG_LEVEL error")
	}
}

func TestAddress(t *testing.T) {
	s := &Settings{Port: 20128}
	if got := s.Address(); got != ":20128" {
		t.Errorf("Address() = %q, want :20128", got)
	}
	s.Host = "127.0.0.1"
	if got := s.Address(); got != "127.0.0.1:20128" {
		t.Errorf("Address() = %q", got)
	}
}
