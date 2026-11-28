package management

import (
	"time"

	log "github.com/sirupsen/logrus"
)

// authFailureLogCooldown bounds how often one IP can produce an auth-failure
// log line. Unauthenticated clients can hit the management API repeatedly
// without a key (a stale dashboard tab, a monitoring check, a script); without
// a cooldown each of those requests would write a line. Ban events are always
// logged, and attempts made while an IP is banned are logged once per ban
// (see attemptInfo.banNotified).
const authFailureLogCooldown = time.Minute

// loginValidationHeader marks the single request the login page uses to
// validate a management key (GET /v0/management/config). The header is
// only ever sent by that validation call; an ordinary dashboard config
// read carries no header and stays skip-logged.
const loginValidationHeader = "X-XG-Login-Validation"

// logManagementAuthWarn emits one management-auth audit line. It lives in this
// file so the console log derives the component "management_auth" from the
// caller file name (see logging.ComponentFromCaller). The key itself is never
// logged, in whole or in part: callers pass only a reason and an IP.
func logManagementAuthWarn(format string, args ...any) {
	log.Warnf(format, args...)
}

// logManagementAuthInfo emits one management-auth audit line at info level
// (the login-success marker). Same caller-file rule as logManagementAuthWarn.
func logManagementAuthInfo(format string, args ...any) {
	log.Infof(format, args...)
}
