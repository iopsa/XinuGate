package modelname

import "testing"

func TestResolveDerivesDisplayName(t *testing.T) {
	cases := []struct {
		name    string
		id      string
		current string
		want    string
	}{
		{name: "reflection beam free", id: "reflection/beam-1.0-501b-a23b:free", want: "Beam 1.0"},
		{name: "upstage solar free", id: "upstage/solar-mini4:free", want: "Solar Mini4"},
		{name: "meituan longcat free", id: "meituan/longcat-2.5:free", want: "Longcat 2.5"},
		{name: "stealth crouton alpha", id: "stealth/crouton-alpha", want: "Crouton Alpha"},
		{name: "vendor example beta", id: "vendor/example-beta", want: "Example Beta"},
		{name: "qwen coder free", id: "qwen/qwen3-coder-480b-a35b:free", want: "Qwen 3 Coder"},
		{name: "plain gpt alias", id: "gpt-4o", want: "GPT-4o"},
		{name: "vendor prefix stripped", id: "openai/gpt-4o", want: "GPT-4o"},
		{name: "claude sonnet legacy", id: "claude-sonnet-4-6", want: "Claude Sonnet 4.6"},
		{name: "gemini flash legacy", id: "gemini-2.5-flash", want: "Gemini 2.5 Flash"},
		{name: "kimi legacy", id: "kimi-k3", want: "Kimi K3"},
		{name: "opaque hash stays raw", id: "a3f5c9d1", want: "a3f5c9d1"},
		{name: "explicit label wins", id: "upstage/solar-mini4:free", current: "Upstage Solar", want: "Upstage Solar"},
		{name: "configured fallback equal to id is replaced", id: "grok-latest", current: "grok-latest", want: "Grok"},
		{name: "thinking suffix appended", id: "gemini-3.7-flash-high", current: "Gemini 3.7 Flash", want: "Gemini 3.7 Flash (High)"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := Resolve(tc.id, Root(tc.id), tc.current); got != tc.want {
				t.Fatalf("Resolve(%q, %q, %q) = %q, want %q", tc.id, Root(tc.id), tc.current, got, tc.want)
			}
		})
	}
}

func TestRootStripsVendorPrefix(t *testing.T) {
	cases := map[string]string{
		"upstage/solar-mini4:free": "solar-mini4:free",
		"gpt-4o":                   "gpt-4o",
		"models/gemini-2.5-pro":    "gemini-2.5-pro",
		"":                         "",
	}
	for input, want := range cases {
		if got := Root(input); got != want {
			t.Fatalf("Root(%q) = %q, want %q", input, got, want)
		}
	}
}
