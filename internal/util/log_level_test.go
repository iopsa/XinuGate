package util

import "testing"

// TestNormalizeLogLevel (P0-9): canonical spellings for the persisted
// console log level. Unknown or empty values mean "no explicit level".
func TestNormalizeLogLevel(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"debug", "debug"},
		{"DEBUG", "debug"},
		{"info", "info"},
		{"warn", "warn"},
		{"warning", "warn"},
		{"error", "error"},
		{"err", "error"},
		{"  info  ", "info"},
		{"", ""},
		{"bogus", ""},
		{"trace", ""},
	}
	for _, tc := range cases {
		if got := NormalizeLogLevel(tc.in); got != tc.want {
			t.Errorf("NormalizeLogLevel(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}
