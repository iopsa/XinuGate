package helps

import (
	"xinugate/internal/config"
	xinugateauth "xinugate/sdk/xinugate/auth"
)

// Pooling is configured per api-key credential, so tests opt in through the auth
// override instead of a global config block.
func poolEnabled() *xinugateauth.ProxyConnectionPoolOverride {
	enabled := true
	return &xinugateauth.ProxyConnectionPoolOverride{Enabled: &enabled}
}

func poolOptInAuth(id string) *xinugateauth.Auth {
	return &xinugateauth.Auth{ID: id, ProxyConnectionPool: poolEnabled()}
}

func poolAuth(id string, override *xinugateauth.ProxyConnectionPoolOverride) *xinugateauth.Auth {
	return &xinugateauth.Auth{ID: id, ProxyConnectionPool: override}
}

// poolBlock is the block with no fields: the opt-in that uses the defaults.
func poolBlock() *xinugateauth.ProxyConnectionPoolOverride {
	return &xinugateauth.ProxyConnectionPoolOverride{}
}

func testConfig() *config.Config { return &config.Config{} }
