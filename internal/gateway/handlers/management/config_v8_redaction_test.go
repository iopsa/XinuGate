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

	// A client sending the redacted document back must not erase or inject secrets.
	var uploaded yaml.Node
	if err := yaml.Unmarshal([]byte(redacted), &uploaded); err != nil {
		t.Fatalf("Unmarshal(redacted) error = %v", err)
	}
	if management := configV8Node(uploaded.Content[0], []string{"management"}); management != nil {
		management.Content = append(management.Content,
			&yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: "secret-key"},
			&yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: "injected"})
	} else {
		uploaded.Content[0].Content = append(uploaded.Content[0].Content,
			&yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: "management"},
			&yaml.Node{Kind: yaml.MappingNode, Tag: "!!map", Content: []*yaml.Node{
				{Kind: yaml.ScalarNode, Tag: "!!str", Value: "secret-key"},
				{Kind: yaml.ScalarNode, Tag: "!!str", Value: "injected"},
			}})
	}
	restoreConfigV8Secrets(uploaded.Content[0], before)
	var restored bytes.Buffer
	restoredEncoder := yaml.NewEncoder(&restored)
	restoredEncoder.SetIndent(2)
	if err := restoredEncoder.Encode(&uploaded); err != nil {
		t.Fatalf("Encode(restored) error = %v", err)
	}
	_ = restoredEncoder.Close()
	result := restored.String()
	for _, secret := range []string{"server-hash", "client-key-alpha", "client-key-beta", "github-secret", "turn-user", "turn-secret"} {
		if !strings.Contains(result, secret) {
			t.Fatalf("restored document lost %q:\n%s", secret, result)
		}
	}
	if strings.Contains(result, "injected") {
		t.Fatalf("restored document kept injected secret:\n%s", result)
	}
}
