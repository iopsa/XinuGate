package claude

import baseauth "xinugate/internal/accounts"

// ErrClaudeRefreshDeferred indicates Claude OAuth renewal should be deferred and retried later.
var ErrClaudeRefreshDeferred = baseauth.ErrRefreshDeferred
