package config

import (
	"gopkg.in/yaml.v3"
	"strings"
	"testing"
)

// TestV8UnknownRootSectionsPreservedThroughSave covers the fix for the
// v8 migration silently deactivating live settings: unknown top-level
// sections survive normalization as live YAML, are reported for the
// migration warning, still pass validation, and survive a second pass.
func TestV8UnknownRootSectionsPreservedThroughSave(t *testing.T) {
	raw := []byte("config-version: 8\nserver:\n  port: 8317\nfuture-section:\n  enabled: true\n  mode: experimental\n")

	normalized, archived, err := NormalizeConfigData(raw)
	if err != nil {
		t.Fatalf("NormalizeConfigData() error = %v", err)
	}
	if strings.Contains(string(normalized), "# future-section:") {
		t.Fatalf("unknown root section was commented out:\\n%s", normalized)
	}
	var doc yaml.Node
	if err := yaml.Unmarshal(normalized, &doc); err != nil {
		t.Fatal(err)
	}
	if yamlPath(doc.Content[0], "future-section") == nil {
		t.Fatalf("unknown root section did not survive normalization: %s", normalized)
	}
	if len(archived) != 1 || archived[0].Section != "future-section" || !archived[0].Preserved {
		t.Fatalf("archived = %+v, want one Preserved future-section", archived)
	}
	if err = ValidateV8Config(normalized); err != nil {
		t.Fatalf("ValidateV8Config() error = %v", err)
	}
	cfg, err := ParseConfigBytes(normalized)
	if err != nil {
		t.Fatalf("ParseConfigBytes() error = %v", err)
	}
	if cfg.Port != 8317 {
		t.Fatalf("known setting changed: Port = %d, want 8317", cfg.Port)
	}

	// A second normalization must be idempotent: the section stays exactly once.
	again, archivedAgain, err := NormalizeConfigData(normalized)
	if err != nil {
		t.Fatalf("second NormalizeConfigData() error = %v", err)
	}
	if strings.Count(string(again), "future-section:") != 1 {
		t.Fatalf("repeated normalization lost or duplicated the section:\\n%s", again)
	}
	if len(archivedAgain) != 1 || archivedAgain[0].Section != "future-section" {
		t.Fatalf("archivedAgain = %+v, want one future-section", archivedAgain)
	}
}
