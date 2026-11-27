package usagehistory

import "testing"

func TestClassifyRequestLogError(t *testing.T) {
	cases := []struct {
		name     string
		status   int
		text     string
		provider string
		failCode string
		want     string
	}{
		{"success is empty", 200, "", "", "", ""},
		{"no status no text is empty", 0, "", "", "", ""},
		{"rate limited", 429, "rate limit exceeded", "", "", "rate_limited"},
		{"429 daily quota wins", 429, "today's quota is exhausted", "", "", "quota_exhausted"},
		{"429 quota text stays rate limited", 429, "insufficient_quota", "", "", "rate_limited"},
		{"404 is model not found", 404, "model does not exist", "", "", "model_not_found"},
		{"410 is model not found", 410, "model retired", "", "", "model_not_found"},
		{"401 plain", 401, "invalid api key", "", "", "unauthorized"},
		{"401 oauth invalid token", 401, "invalid_token", "", "", "oauth_invalid_token"},
		{"401 expired token", 401, "token expired", "", "", "oauth_invalid_token"},
		{"401 account deactivated", 401, "your account has been suspended", "", "", "account_deactivated"},
		{"402 is quota", 402, "", "", "", "quota_exhausted"},
		{"402 payment required text", 402, "payment required", "", "", "quota_exhausted"},
		{"403 unmatched is forbidden", 403, "access denied", "", "", "forbidden"},
		{"403 fingerprint", 403, "browser_signature_banned", "", "", "fingerprint_rejection"},
		{"403 account deactivated", 403, "account has been deactivated", "", "", "account_deactivated"},
		{"403 geo blocked", 403, "region is not supported", "", "", "geo_blocked"},
		{"403 project route", 403, "service_disabled", "", "", "project_route_error"},
		{"403 antigravity provider", 403, "permission denied", "antigravity", "", "project_route_error"},
		{"403 claude request rejected", 403, "request not allowed", "claude", "", "request_rejected"},
		{"403 safety refusal", 403, "misalignment_policy_violation", "", "", "provider_safety_refusal"},
		{"400 safety refusal", 400, "misalignment_policy_violation", "", "", "provider_safety_refusal"},
		{"400 context overflow", 400, "maximum context length exceeded", "", "", "context_overflow"},
		{"400 model unavailable", 400, "model foo is not supported", "", "", "model_not_found"},
		{"400 unmatched is unknown", 400, "bad request", "", "", "unknown"},
		{"500 is server error", 500, "internal error", "", "", "server_error"},
		{"502 is server error", 502, "bad gateway", "", "", "server_error"},
		{"422 gcp project", 422, "gcp_project_required", "", "", "gcp_project_required"},
		{"stream truncated no status", 0, "", "", "stream_truncated", "server_error"},
		{"status 0 with text is unknown", 0, "connection reset", "", "", "unknown"},
		{"quota text on 400", 400, "insufficient_quota", "", "", "quota_exhausted"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := ClassifyRequestLogError(tc.status, tc.text, tc.provider, tc.failCode); got != tc.want {
				t.Errorf("ClassifyRequestLogError(%d, %q, %q, %q) = %q, want %q",
					tc.status, tc.text, tc.provider, tc.failCode, got, tc.want)
			}
		})
	}
}
