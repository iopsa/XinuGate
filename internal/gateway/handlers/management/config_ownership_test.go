package management

import (
	"strings"
	"testing"
)

func TestBuildConfigOwnershipMapsSQLiteKeysToYAMLPaths(t *testing.T) {
	values := map[string]string{"debug": "true", "request_retry": "5"}
	owned := buildConfigOwnership(values)

	if len(owned.SQLite) != len(sqliteConfigPaths) {
		t.Fatalf("expected %d mapped SQLite fields, got %d", len(sqliteConfigPaths), len(owned.SQLite))
	}
	byKey := make(map[string]configOwnedField, len(owned.SQLite))
	for _, field := range owned.SQLite {
		byKey[field.Key] = field
		if field.Path == "" {
			t.Errorf("SQLite field %q has no YAML path", field.Key)
		}
	}
	if got := byKey["debug"].Value; got != "true" {
		t.Errorf("debug value = %q, want true", got)
	}
	if got := byKey["request_retry"].Path; got != "routing.retry.request-retry" {
		t.Errorf("request_retry path = %q", got)
	}
	if _, ok := byKey["credentials_encryption"]; ok {
		t.Error("credentials_encryption is bootstrap state and must not be owned by the YAML editor")
	}
}

func TestBuildConfigOwnershipNeverExposesSecrets(t *testing.T) {
	owned := buildConfigOwnership(map[string]string{
		"debug":                 "false",
		"initial_password_hash": "hash-must-not-leak",
	})

	for _, field := range owned.SQLite {
		if strings.Contains(strings.ToLower(field.Key), "secret") ||
			strings.Contains(strings.ToLower(field.Path), "secret") {
			t.Errorf("secret-like SQLite field leaked: %+v", field)
		}
		if strings.Contains(field.Value, "hash-must-not-leak") {
			t.Errorf("internal hash leaked through %q", field.Key)
		}
	}
	found := false
	for _, hidden := range owned.Hidden {
		if hidden == "management.secret-key" {
			found = true
		}
	}
	if !found {
		t.Error("management.secret-key must be listed as hidden")
	}
}

func TestBuildConfigOwnershipExposesGeneratedFields(t *testing.T) {
	owned := buildConfigOwnership(nil)
	if len(owned.Fields) < 50 {
		t.Fatalf("expected broad generated field list, got %d", len(owned.Fields))
	}
	byPath := make(map[string]configFieldMeta, len(owned.Fields))
	for _, field := range owned.Fields {
		byPath[field.Path] = field
	}
	if field, ok := byPath["observability.logs.debug"]; !ok || field.Type != "bool" {
		t.Fatalf("debug field = %+v, ok=%t", field, ok)
	}
	if _, ok := byPath["management.secret-key"]; ok {
		t.Error("management.secret-key must not be exposed as an editable field")
	}
}

func TestBuildConfigOwnershipTabsCoverKnownPaths(t *testing.T) {
	owned := buildConfigOwnership(nil)
	ids := make(map[string]bool, len(owned.Tabs))
	for _, tab := range owned.Tabs {
		if ids[tab.ID] {
			t.Errorf("duplicate tab id %q", tab.ID)
		}
		ids[tab.ID] = true
		if len(tab.Paths) == 0 {
			t.Errorf("tab %q has no paths", tab.ID)
		}
	}
	for _, id := range []string{"common", "connectivity", "network", "logging", "streaming", "payload", "advanced"} {
		if !ids[id] {
			t.Errorf("missing Management Center tab %q", id)
		}
	}
}
