package config

import (
	"strings"
	"testing"
)

func TestResolveDocumentPathTranslatesCanonicalPathForLegacyDocument(t *testing.T) {
	legacy := []byte("port: 1234\ndebug: false\nremote-management:\n  secret-key: hash\n")

	cases := map[string]string{
		"observability.logs.debug": "debug",
		"management.secret-key":    "remote-management.secret-key",
		"oauth.auth-dir":           "auth-dir",
	}
	for canonical, want := range cases {
		got := strings.Join(ResolveDocumentPath(legacy, canonical), ".")
		if got != want {
			t.Errorf("ResolveDocumentPath(%q) = %q, want %q", canonical, got, want)
		}
	}
}

func TestResolveDocumentPathKeepsCanonicalPathForV8Document(t *testing.T) {
	v8 := []byte("config-version: 8\nserver:\n  port: 1234\nmanagement:\n  secret-key: hash\n")

	got := strings.Join(ResolveDocumentPath(v8, "management.secret-key"), ".")
	if got != "management.secret-key" {
		t.Fatalf("ResolveDocumentPath() = %q, want management.secret-key", got)
	}
}
