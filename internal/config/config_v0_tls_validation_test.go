package config

import (
	"strings"
	"testing"
)

// FASE 1 (audit P0 28 Nov 2026): ValidateTLSConfig is the TLS-only half of
// ValidateV8Config, used by the legacy v0 raw-YAML path. It must reject
// TLS-on-without-cert/key in any layout (including the legacy top-level
// tls: alias) while accepting documents the v8 validator would reject for
// non-TLS reasons, such as legacy fields.
func TestValidateTLSConfig(t *testing.T) {
	cases := []struct {
		name    string
		doc     string
		wantErr bool
	}{
		{
			name:    "tls on without cert and key",
			doc:     "config-version: 8\nserver:\n  host: 127.0.0.1\n  port: 20128\n  tls:\n    enable: true\n",
			wantErr: true,
		},
		{
			name:    "tls on with cert and key",
			doc:     "config-version: 8\nserver:\n  host: 127.0.0.1\n  port: 20128\n  tls:\n    enable: true\n    cert: /tmp/cert.pem\n    key: /tmp/key.pem\n",
			wantErr: false,
		},
		{
			name:    "legacy top-level tls alias on without cert and key",
			doc:     "tls:\n  enable: true\n",
			wantErr: true,
		},
		{
			name:    "legacy doc without tls section passes the tls-only check",
			doc:     "codex: {response-steering: true}\n",
			wantErr: false,
		},
		{
			name:    "legacy doc with tls off passes the tls-only check",
			doc:     "codex: {response-steering: true}\nserver:\n  tls:\n    enable: false\n",
			wantErr: false,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := ValidateTLSConfig([]byte(tc.doc))
			if tc.wantErr && err == nil {
				t.Fatalf("ValidateTLSConfig() = nil, want error for:\n%s", tc.doc)
			}
			if !tc.wantErr && err != nil {
				t.Fatalf("ValidateTLSConfig() = %v, want nil for:\n%s", err, tc.doc)
			}
			if tc.wantErr && err != nil && !strings.Contains(err.Error(), "tls") {
				t.Fatalf("ValidateTLSConfig() error = %v, want it to mention tls", err)
			}
		})
	}
}
