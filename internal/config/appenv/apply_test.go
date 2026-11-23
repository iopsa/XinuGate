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
