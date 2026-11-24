package config

import "testing"

func TestConfigV8FieldsCoversCanonicalLeaves(t *testing.T) {
	fields := ConfigV8Fields()
	byPath := make(map[string]ConfigV8Field, len(fields))
	for _, field := range fields {
		byPath[field.Path] = field
	}
	cases := map[string]string{
		"observability.logs.debug": "bool",
		"server.port":              "number",
		"oauth.auth-dir":           "text",
	}
	for path, wantType := range cases {
		field, ok := byPath[path]
		if !ok {
			t.Errorf("generated fields missing %q", path)
			continue
		}
		if field.Type != wantType {
			t.Errorf("%s type = %q, want %q", path, field.Type, wantType)
		}
		if field.Label == "" || field.Tab == "" || field.Group == "" {
			t.Errorf("%q has incomplete metadata: %+v", path, field)
		}
	}
	if len(fields) < 50 {
		t.Fatalf("generated only %d fields, expected broad schema coverage", len(fields))
	}
}
