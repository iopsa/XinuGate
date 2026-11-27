package usagehistory

import (
	"strings"

	"github.com/MoeForge/moego/regexp"
)

// Error-type classifier for request_logs.error_type.
//
// This mirrors Omniroute's ERROR_TYPE_CONTRACT (PROVIDER_ERROR_TYPES +
// "unknown", frozen in open-sse/services/errorClassifier.ts) and its
// classifyCallLogError / classifyProviderError decision order, so the
// persisted vocabulary is identical. Values:
//
//	rate_limited, unauthorized, account_deactivated, forbidden,
//	server_error, quota_exhausted, project_route_error, context_overflow,
//	oauth_invalid_token, empty_content, model_not_found,
//	fingerprint_rejection, geo_blocked, gcp_project_required,
//	request_rejected, provider_safety_refusal, unknown
//
// Two deliberate deviations, both documented where they occur:
//   - Omniroute returns null (unclassified) for an unmatched 403 from an
//     API-key provider; XinuGate has no provider-category registry at this
//     layer, so an unmatched 403 is "forbidden".
//   - A locally synthesized stream_truncated failure with no client status
//     is "server_error" here (Omniroute would say "unknown"): a stream that
//     ends without its terminal frame is an upstream server failure.

const (
	// ErrorTypeUnknown is the explicit value for a failure the classifier
	// cannot place. NULL keeps meaning "not a failure".
	ErrorTypeUnknown = "unknown"
)

var modelUnavailablePattern = regexp.MustCompile(`(?i)\bmodel\b[^\n]{0,80}\bis not supported\b`)

var creditsExhaustedSignals = []string{
	"insufficient_quota",
	"billing_hard_limit_reached",
	"exceeded your current quota",
	"exceeded your current usage quota",
	"credit_balance_too_low",
	"your credit balance is too low",
	"credits exhausted",
	"out of credits",
	"payment required",
	"free tier of the model has been exhausted",
	"tier has been exhausted",
	"insufficient balance",
	"insufficient_balance",
	"insufficient account balance",
	"insufficient credit balance",
	"insufficient credits",
	"insufficient credit",
	"exhausted all your credits",
	"insufficient_user_quota",
	"out of funds",
	"credit_balance_exhausted",
	"余额不足",
	"无可用资源包",
	"[1113]",
}

var accountDeactivatedSignals = []string{
	"account_deactivated",
	"account has been deactivated",
	"account has been disabled",
	"your account has been suspended",
	"this account is deactivated",
	"this service has been disabled in this account for violation",
	"this service has been disabled in this account",
}

var oauthInvalidTokenSignals = []string{
	"invalid authentication credentials",
	"oauth 2",
	"login cookie",
	"valid authentication credential",
	"invalid credentials",
	"re-authenticate your cline account",
	"invalid_token",
	"token expired",
	"expired token",
	"invalid_grant",
}

var dailyQuotaSignals = []string{
	"today's quota",
	"daily quota",
	"try again tomorrow",
	"tpd rate limit",
}

var contextOverflowSignals = []string{
	"context overflow",
	"prompt too large",
	"context window",
	"maximum context",
	"exceeds context",
	"input too long",
	"token limit",
	"too many tokens",
	"context length",
	"messages exceed",
}

var geoBlockSignals = []string{
	"user location is not supported",
	"location is not supported",
	"not supported for the api use",
	"region is not supported",
	"unsupported location",
	"not available in your location",
	"not available in your region",
}

var projectRoute403Signals = []string{
	"has not been used in project",
	"service_disabled",
	"accessnotconfigured",
	"permission_denied",
	"it is disabled",
}

func containsAnySignal(lower string, signals []string) bool {
	for _, signal := range signals {
		if strings.Contains(lower, signal) {
			return true
		}
	}
	return false
}

func isContextOverflowText(lower string) bool {
	if containsAnySignal(lower, contextOverflowSignals) {
		return true
	}
	// CONTEXT_OVERFLOW_SIGNALS also carries the pattern "exceed.*context".
	return strings.Contains(lower, "exceed") && strings.Contains(lower, "context")
}

func containsModelUnavailableMessage(text string) bool {
	return modelUnavailablePattern.MatchString(text)
}

// ClassifyRequestLogError maps a client status + upstream error text to one
// ERROR_TYPE_CONTRACT value, or "" when the row is not a failure. It follows
// Omniroute's classifyCallLogError: successes are "", status 0 without error
// text is "", a failure the classifier cannot place is "unknown".
func ClassifyRequestLogError(status int, errorText, provider, failCode string) string {
	text := strings.TrimSpace(errorText)
	lower := strings.ToLower(text)
	// A locally synthesized truncated stream with no client status is an
	// upstream server failure, not an unclassifiable one. This check comes
	// before the empty-input early return: a truncated stream carries no
	// error text of its own, only the fail code.
	if status == 0 && failCode == "stream_truncated" {
		return "server_error"
	}
	if status == 0 && text == "" {
		return ""
	}
	if status > 0 && status < 400 {
		return ""
	}

	creditsExhausted := containsAnySignal(lower, creditsExhaustedSignals)
	accountDeactivated := containsAnySignal(lower, accountDeactivatedSignals)
	oauthInvalid := containsAnySignal(lower, oauthInvalidTokenSignals)
	dailyQuota := containsAnySignal(lower, dailyQuotaSignals)

	if (status == 400 || status == 403) && strings.Contains(lower, "misalignment_policy_violation") {
		return "provider_safety_refusal"
	}

	if (creditsExhausted || dailyQuota) && (status == 400 || status == 401 || status == 402 || status == 403) {
		return "quota_exhausted"
	}

	if status == 429 {
		if dailyQuota {
			return "quota_exhausted"
		}
		return "rate_limited"
	}

	if status == 404 {
		return "model_not_found"
	}

	if status == 401 {
		if oauthInvalid {
			return "oauth_invalid_token"
		}
		if containsModelUnavailableMessage(text) {
			return "model_not_found"
		}
		if accountDeactivated {
			return "account_deactivated"
		}
		return "unauthorized"
	}

	if status == 402 {
		return "quota_exhausted"
	}

	if (status == 400 || status == 403) && containsAnySignal(lower, geoBlockSignals) {
		return "geo_blocked"
	}

	if status == 403 {
		if strings.Contains(lower, "browser_signature_banned") ||
			strings.Contains(lower, "fingerprint_rejection") ||
			(strings.Contains(lower, "1010") && strings.Contains(lower, "cloudflare")) {
			return "fingerprint_rejection"
		}
		if accountDeactivated {
			return "account_deactivated"
		}
		if strings.Contains(lower, "verify your account to continue") {
			return "project_route_error"
		}
		providerLower := strings.ToLower(strings.TrimSpace(provider))
		if (strings.Contains(providerLower, "claude") || strings.Contains(providerLower, "anthropic")) &&
			strings.Contains(lower, "request not allowed") {
			return "request_rejected"
		}
		if containsAnySignal(lower, projectRoute403Signals) ||
			providerLower == "antigravity" || providerLower == "gemini-cli" ||
			strings.Contains(providerLower, "cloudcode") || strings.Contains(providerLower, "cloud-code") {
			return "project_route_error"
		}
		if strings.Contains(lower, "sentinel_blocked") ||
			strings.Contains(lower, "turnstile required") {
			return "forbidden"
		}
		return "forbidden"
	}

	if status >= 500 {
		return "server_error"
	}

	if status == 422 && strings.Contains(lower, "gcp_project_required") {
		return "gcp_project_required"
	}

	if status == 400 {
		if isContextOverflowText(lower) {
			return "context_overflow"
		}
		if containsModelUnavailableMessage(text) {
			return "model_not_found"
		}
	}

	// Status fallbacks from CALL_LOG_STATUS_FALLBACK.
	if status == 403 {
		return "forbidden"
	}
	if status == 410 {
		return "model_not_found"
	}
	return ErrorTypeUnknown
}
