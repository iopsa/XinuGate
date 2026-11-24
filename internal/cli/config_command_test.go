package cmd

import "testing"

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
