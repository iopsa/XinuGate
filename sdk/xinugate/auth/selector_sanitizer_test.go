package auth

import "testing"

func TestSanitizeUpstreamErrorSummaryRedactsPrefixedKeys(t *testing.T) {
	tests := []struct {
		name string
		in   string
		want string
	}{
		{
			name: "xg prefixed key",
			in:   "upstream rejected xg-AbCdEf123456 for model m",
			want: "upstream rejected xg-[REDACTED] for model m",
		},
		{
			name: "sk prefixed key",
			in:   "upstream rejected sk-AbCdEf123456 for model m",
			want: "upstream rejected sk-[REDACTED] for model m",
		},
		{
			name: "github token",
			in:   "upstream rejected ghp_AbCdEf123456 for model m",
			want: "upstream rejected ghp_[REDACTED] for model m",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := SanitizeUpstreamErrorSummary(tc.in); got != tc.want {
				t.Fatalf("SanitizeUpstreamErrorSummary(%q) = %q, want %q", tc.in, got, tc.want)
			}
		})
	}
}
