package cmd

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestConfigValueAtPathResolvesLegacyAndV8Documents(t *testing.T) {
	legacy := []byte("port: 20128\ndebug: true\n")
	cases := []struct {
		path string
		want string
	}{
		{"observability.logs.debug", "true"},
		{"server.port", "20128"},
	}
	for _, tc := range cases {
		got, err := configValueAtPath(legacy, tc.path)
		if err != nil {
			t.Errorf("configValueAtPath(%q) error = %v", tc.path, err)
			continue
		}
		if got != tc.want {
			t.Errorf("configValueAtPath(%q) = %q, want %q", tc.path, got, tc.want)
		}
	}

	v8 := []byte("config-version: 8\nserver:\n  port: 20129\n")
	got, err := configValueAtPath(v8, "server.port")
	if err != nil {
		t.Fatalf("configValueAtPath() error = %v", err)
	}
	if got != "20129" {
		t.Fatalf("configValueAtPath() = %q, want 20129", got)
	}
}

// memoryConfigSource is an in-memory configsource.Source for edit tests.
type memoryConfigSource struct {
	data  []byte
	wrote []byte
}

func (m *memoryConfigSource) Read() ([]byte, error)    { return m.data, nil }
func (m *memoryConfigSource) Write(b []byte) error     { m.wrote = append([]byte(nil), b...); return nil }
func (m *memoryConfigSource) Revision() (int64, error) { return 1, nil }
func (m *memoryConfigSource) Kind() string             { return "memory" }

// TestEditConfigDocumentRejectsTLSWithoutCertKey (P1-29): `config edit` must
// refuse to save a document with TLS enabled but cert/key empty, the same
// rule the v0/v8 HTTP paths enforce; a valid TLS document still saves.
func TestEditConfigDocumentRejectsTLSWithoutCertKey(t *testing.T) {
	editorFor := func(t *testing.T, content string) string {
		t.Helper()
		script := filepath.Join(t.TempDir(), "editor.sh")
		body := "#!/bin/sh\ncat > \"$1\" <<'EDITED_EOF'\n" + content + "\nEDITED_EOF\n"
		if err := os.WriteFile(script, []byte(body), 0o755); err != nil {
			t.Fatalf("write editor script: %v", err)
		}
		return "sh " + script
	}

	base := []byte("config-version: 8\nserver:\n  port: 20129\n  tls:\n    enable: false\n")

	t.Run("tls on without cert/key is refused and not written", func(t *testing.T) {
		t.Setenv("EDITOR", editorFor(t, "config-version: 8\nserver:\n  port: 20129\n  tls:\n    enable: true\n    cert: ''\n    key: ''\n"))
		src := &memoryConfigSource{data: base}
		if err := editConfigDocument(src); err == nil {
			t.Fatalf("editConfigDocument() error = nil, want TLS validation error")
		} else if !strings.Contains(err.Error(), "tls is enabled") {
			t.Fatalf("editConfigDocument() error = %v, want it to mention TLS", err)
		}
		if src.wrote != nil {
			t.Fatalf("editConfigDocument() wrote %d bytes, want no write", len(src.wrote))
		}
	})

	t.Run("valid tls document is saved", func(t *testing.T) {
		t.Setenv("EDITOR", editorFor(t, "config-version: 8\nserver:\n  port: 20129\n  tls:\n    enable: true\n    cert: /etc/ssl/cert.pem\n    key: /etc/ssl/key.pem\n"))
		src := &memoryConfigSource{data: base}
		if err := editConfigDocument(src); err != nil {
			t.Fatalf("editConfigDocument() error = %v, want nil", err)
		}
		if !strings.Contains(string(src.wrote), "enable: true") {
			t.Fatalf("editConfigDocument() wrote %q, want the edited TLS document", src.wrote)
		}
	})
}
