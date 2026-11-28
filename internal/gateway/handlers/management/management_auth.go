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

// logManagementAuthWarn emits one management-auth audit line. It lives in this
// file so the console log derives the component "management_auth" from the
// caller file name (see logging.ComponentFromCaller). The key itself is never
// logged, in whole or in part: callers pass only a reason and an IP.
func logManagementAuthWarn(format string, args ...any) {
	log.Warnf(format, args...)
}
