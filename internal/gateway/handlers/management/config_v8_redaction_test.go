package management

import (
	"bytes"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

func TestConfigV8SecretRedactionRoundTrip(t *testing.T) {
	raw := []byte(`config-version: 8
management:
  secret-key: server-hash
  allow-remote: false
access:
  api-keys:
    - client-key-alpha
    - client-key-beta
server:
  github-token: github-secret
  port: 20128
oauth:
  providers:
    codex:
      live-media-relay:
        ice-servers:
          - urls: [stun:example.com]
            username: turn-user
            credential: turn-secret
`)
	var doc yaml.Node
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("Unmarshal() error = %v", err)
	}
	before := cloneConfigV8Node(doc.Content[0])

	redactConfigV8Secrets(doc.Content[0])
	var safe bytes.Buffer
	encoder := yaml.NewEncoder(&safe)
	encoder.SetIndent(2)
	if err := encoder.Encode(&doc); err != nil {
		t.Fatalf("Encode() error = %v", err)
	}
	_ = encoder.Close()
	redacted := safe.String()
	for _, secret := range []string{"server-hash", "client-key-alpha", "client-key-beta", "github-secret", "turn-user", "turn-secret"} {
		if strings.Contains(redacted, secret) {
			t.Fatalf("redacted document still contains %q:\n%s", secret, redacted)
		}
	}
	if !strings.Contains(redacted, maskedAPIKeyPrefix+"1:client-k") ||
		!strings.Contains(redacted, maskedAPIKeyPrefix+"2:client-k") {
		t.Fatalf("redacted API keys lost their masked placeholders:\n%s", redacted)
	}
	if !strings.Contains(redacted, "port: 20128") {
		t.Fatalf("redaction removed ordinary fields:\n%s", redacted)
	}

	// A client sending the redacted document back must not lose secrets.
	// P0-3 contract: an absent or empty secret keeps the stored value; a
	// non-empty value is a deliberate rotation typed by the user and is kept.
	restore := func(t *testing.T, mutate func(root *yaml.Node)) string {
		t.Helper()
		var uploaded yaml.Node
		if err := yaml.Unmarshal([]byte(redacted), &uploaded); err != nil {
			t.Fatalf("Unmarshal(redacted) error = %v", err)
		}
		if mutate != nil {
			mutate(uploaded.Content[0])
		}
		restoreConfigV8Secrets(uploaded.Content[0], before)
		var buf bytes.Buffer
		encoder := yaml.NewEncoder(&buf)
		encoder.SetIndent(2)
		if err := encoder.Encode(&uploaded); err != nil {
			t.Fatalf("Encode(restored) error = %v", err)
		}
		_ = encoder.Close()
		return buf.String()
	}
	setSecretKey := func(root *yaml.Node, value string) {
		management := configV8Node(root, []string{"management"})
		if management == nil {
			return
		}
		management.Content = append(management.Content,
			&yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: "secret-key"},
			&yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: value})
	}

	unchanged := restore(t, nil)
	for _, secret := range []string{"server-hash", "client-key-alpha", "client-key-beta", "github-secret", "turn-user", "turn-secret"} {
		if !strings.Contains(unchanged, secret) {
			t.Fatalf("restored document lost %q:\n%s", secret, unchanged)
		}
	}

	// A non-empty secret-key is a deliberate rotation: it must be kept.
	rotated := restore(t, func(root *yaml.Node) { setSecretKey(root, "rotated-key") })
	if !strings.Contains(rotated, "rotated-key") {
		t.Fatalf("restored document lost rotated secret-key:\n%s", rotated)
	}
	if strings.Contains(rotated, "server-hash") {
		t.Fatalf("restored document kept the old secret-key after rotation:\n%s", rotated)
	}
	for _, secret := range []string{"client-key-alpha", "client-key-beta", "github-secret", "turn-user", "turn-secret"} {
		if !strings.Contains(rotated, secret) {
			t.Fatalf("rotation lost unrelated secret %q:\n%s", secret, rotated)
		}
	}

	// An empty secret-key keeps the stored value (empty = unchanged).
	emptied := restore(t, func(root *yaml.Node) { setSecretKey(root, "") })
	if !strings.Contains(emptied, "server-hash") {
		t.Fatalf("empty secret-key did not restore the stored value:\n%s", emptied)
	}
}
