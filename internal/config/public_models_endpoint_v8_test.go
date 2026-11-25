package config

import (
	"strings"
	"testing"
)

func TestPublicModelsEndpointSurvivesV8Normalization(t *testing.T) {
	raw := []byte("config-version: 8\naccess:\n  public-models-endpoint: true\n")

	out, _, _, err := NormalizeConfigLayoutSilent(raw, true)
	if err != nil {
		t.Fatalf("NormalizeConfigLayoutSilent() error = %v", err)
	}
	if strings.Contains(string(out), "# access.public-models-endpoint") {
		t.Fatalf("public-models-endpoint was commented out during normalization:\n%s", out)
	}
	if !strings.Contains(string(out), "public-models-endpoint: true") {
		t.Fatalf("public-models-endpoint missing after normalization:\n%s", out)
	}

	cfg, errParse := ParseConfigBytes(out)
	if errParse != nil {
		t.Fatalf("ParseConfigBytes() error = %v", errParse)
	}
	if !cfg.PublicModelsEndpoint {
		t.Fatal("PublicModelsEndpoint = false, want true")
	}
}

func TestPublicModelsEndpointMigratesToV8AccessPath(t *testing.T) {
	out, _, _, err := NormalizeConfigLayoutSilent([]byte("public-models-endpoint: true\n"), true)
	if err != nil {
		t.Fatalf("NormalizeConfigLayoutSilent() error = %v", err)
	}
	if !strings.Contains(string(out), "access:") ||
		!strings.Contains(string(out), "public-models-endpoint: true") {
		t.Fatalf("legacy public-models-endpoint not migrated to access path:\n%s", out)
	}
}
