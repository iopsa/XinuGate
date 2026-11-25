package api

import (
	"crypto/tls"
	"fmt"
	"os"
	"sync"
)

// tlsCertCache reloads a certificate only when its files change. This lets
// cert/key rotation take effect on new TLS handshakes without restarting the
// server, while avoiding a disk read on every connection.
type tlsCertCache struct {
	mu        sync.Mutex
	signature string
	cert      *tls.Certificate
}

func (c *tlsCertCache) certificate(certPath, keyPath string) (*tls.Certificate, error) {
	certInfo, errCert := os.Stat(certPath)
	if errCert != nil {
		return nil, fmt.Errorf("stat tls certificate: %w", errCert)
	}
	keyInfo, errKey := os.Stat(keyPath)
	if errKey != nil {
		return nil, fmt.Errorf("stat tls key: %w", errKey)
	}

	signature := fmt.Sprintf("%s|%d|%d|%s|%d|%d",
		certPath, certInfo.ModTime().UnixNano(), certInfo.Size(),
		keyPath, keyInfo.ModTime().UnixNano(), keyInfo.Size())

	c.mu.Lock()
	defer c.mu.Unlock()
	if c.cert != nil && c.signature == signature {
		return c.cert, nil
	}

	pair, errLoad := tls.LoadX509KeyPair(certPath, keyPath)
	if errLoad != nil {
		return nil, fmt.Errorf("load tls key pair: %w", errLoad)
	}
	c.cert = &pair
	c.signature = signature
	return c.cert, nil
}
