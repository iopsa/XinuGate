package config

import (
	"strings"
	"testing"
)

// P0-2: a config with TLS enabled but no certificate/key pair cannot boot
// (Server.Start fails), so ValidateV8Config must reject it at save time
// instead of persisting a config that bricks the next restart.
func TestValidateV8ConfigRejectsTLSWithoutCert(t *testing.T) {
	base := `config-version: 8
server:
  host: 127.0.0.1
  port: 20128
  tls:
    enable: true
`
	cases := []struct {
		name    string
		doc     string
		wantErr bool
	}{
		{
			name:    "tls on without cert and key",
			doc:     base,
			wantErr: true,
		},
		{
			name: "tls on with cert but no key",
			doc: base + `    cert: /tmp/cert.pem
`,
			wantErr: true,
		},
		{
			name: "tls on with key but no cert",
			doc: base + `    key: /tmp/key.pem
`,
			wantErr: true,
		},
		{
			name: "tls on with cert and key",
			doc: base + `    cert: /tmp/cert.pem
    key: /tmp/key.pem
`,
			wantErr: false,
		},
		{
			name: "tls off without cert and key",
			doc: `config-version: 8
server:
  host: 127.0.0.1
  port: 20128
  tls:
    enable: false
`,
			wantErr: false,
		},
		{
			name: "no tls section at all",
			doc: `config-version: 8
server:
  host: 127.0.0.1
  port: 20128
`,
			wantErr: false,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := ValidateV8Config([]byte(tc.doc))
			if tc.wantErr && err == nil {
				t.Fatalf("ValidateV8Config() = nil, want error for:\n%s", tc.doc)
			}
			if !tc.wantErr && err != nil {
				t.Fatalf("ValidateV8Config() = %v, want nil for:\n%s", err, tc.doc)
			}
			if tc.wantErr && err != nil && !strings.Contains(err.Error(), "tls") {
				t.Fatalf("ValidateV8Config() error = %v, want it to mention tls", err)
			}
		})
	}
}
