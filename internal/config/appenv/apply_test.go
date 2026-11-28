package appenv

import (
	"context"
	"testing"

	"xinugate/internal/config"
)

func TestApplyToConfigUsesSQLiteValues(t *testing.T) {
	s := testSettings(t)
	store, err := Open(s.DBPath, "")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()
	ctx := context.Background()
	if err = SeedDefaults(ctx, store); err != nil {
		t.Fatal(err)
	}
	values := map[string]string{
		"debug":                   "true",
		"request_retry":           "7",
		"disable_cooling":         "true",
		"public_models_endpoint":  "true",
		"management_allow_remote": "true",
		"nonexistent_setting_key": "ignored",
	}
	for key, value := range values {
		if err = store.SetSetting(ctx, key, value); err != nil {
			t.Fatal(err)
		}
	}
	cfg := &config.Config{}
	if err = ApplyToConfig(ctx, store, cfg); err != nil {
		t.Fatal(err)
	}
	if !cfg.Debug || cfg.RequestRetry != 7 || !cfg.DisableCooling || !cfg.PublicModelsEndpoint || !cfg.RemoteManagement.AllowRemote {
		t.Fatalf("config not applied: %+v", cfg)
	}
}

// TestApplyToConfigLogLevel (P0-9): the persisted console level flows into
// cfg.LogLevel, canonicalized; unknown values and a missing row leave it
// empty ("follow the debug toggle").
func TestApplyToConfigLogLevel(t *testing.T) {
	ctx := context.Background()

	seeded := func(t *testing.T, value string) *config.Config {
		t.Helper()
		s := testSettings(t)
		store, err := Open(s.DBPath, "")
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = store.Close() }()
		if err = SeedDefaults(ctx, store); err != nil {
			t.Fatal(err)
		}
		if err = store.SetSetting(ctx, "log_level", value); err != nil {
			t.Fatal(err)
		}
		cfg := &config.Config{}
		if err = ApplyToConfig(ctx, store, cfg); err != nil {
			t.Fatal(err)
		}
		return cfg
	}

	cases := []struct {
		in   string
		want string
	}{
		{"warn", "warn"},
		{"warning", "warn"},
		{"err", "error"},
		{"DEBUG", "debug"},
		{"bogus", ""},
		{"", ""},
	}
	for _, tc := range cases {
		if got := seeded(t, tc.in).LogLevel; got != tc.want {
			t.Errorf("log_level %q -> cfg.LogLevel %q, want %q", tc.in, got, tc.want)
		}
	}

	// A store without the key at all leaves LogLevel untouched.
	s := testSettings(t)
	store, err := Open(s.DBPath, "")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()
	cfg := &config.Config{LogLevel: "keep-me"}
	if err = ApplyToConfig(ctx, store, cfg); err != nil {
		t.Fatal(err)
	}
	if cfg.LogLevel != "keep-me" {
		t.Fatalf("missing log_level row changed cfg.LogLevel to %q", cfg.LogLevel)
	}
}
