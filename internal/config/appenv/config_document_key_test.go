package appenv

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
)

func TestConfigDocumentReportsEncryptionKeyProblems(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "db", "data.sqlite")
	const plain = "config-version: 8\naccess:\n  public-models-endpoint: true\n"

	writer, errOpen := Open(dbPath, "original-key")
	if errOpen != nil {
		t.Fatalf("Open() error = %v", errOpen)
	}
	if errSet := writer.SetConfigDocument(ctx, []byte(plain)); errSet != nil {
		t.Fatalf("SetConfigDocument() error = %v", errSet)
	}
	if errClose := writer.Close(); errClose != nil {
		t.Fatalf("Close() error = %v", errClose)
	}

	cases := []struct {
		name string
		key  string
		want string
	}{
		{name: "missing key", key: "", want: "ENCRYPTION_KEY is not set"},
		{name: "wrong key", key: "replacement-key", want: "current ENCRYPTION_KEY"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			store, errOpen := Open(dbPath, tc.key)
			if errOpen != nil {
				t.Fatalf("Open() error = %v", errOpen)
			}
			defer func() { _ = store.Close() }()

			_, _, _, errRead := store.ConfigDocument(ctx)
			if errRead == nil {
				t.Fatal("ConfigDocument() error = nil, want an actionable ENCRYPTION_KEY error")
			}
			if !strings.Contains(errRead.Error(), tc.want) {
				t.Fatalf("ConfigDocument() error = %q, want it to contain %q", errRead, tc.want)
			}
		})
	}

	restored, errOpen := Open(dbPath, "original-key")
	if errOpen != nil {
		t.Fatalf("Open() error = %v", errOpen)
	}
	defer func() { _ = restored.Close() }()
	data, _, ok, errRead := restored.ConfigDocument(ctx)
	if errRead != nil || !ok {
		t.Fatalf("ConfigDocument() = ok %t, error %v, want ok with original key", ok, errRead)
	}
	if string(data) != plain {
		t.Fatalf("restored document = %q, want %q", data, plain)
	}
}

func TestConfigDocumentAcceptsLegacyPlaintextWithoutKey(t *testing.T) {
	ctx := context.Background()
	store, errOpen := Open(filepath.Join(t.TempDir(), "db", "data.sqlite"), "")
	if errOpen != nil {
		t.Fatalf("Open() error = %v", errOpen)
	}
	defer func() { _ = store.Close() }()

	const plain = "config-version: 8\nserver:\n  port: 20128\n"
	if errSet := store.SetConfigDocument(ctx, []byte(plain)); errSet != nil {
		t.Fatalf("SetConfigDocument() error = %v", errSet)
	}
	data, _, ok, errRead := store.ConfigDocument(ctx)
	if errRead != nil || !ok {
		t.Fatalf("ConfigDocument() = ok %t, error %v", ok, errRead)
	}
	if string(data) != plain {
		t.Fatalf("document = %q, want %q", data, plain)
	}
}
