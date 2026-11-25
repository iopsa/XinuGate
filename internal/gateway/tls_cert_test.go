package api

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func writeTestKeyPair(t *testing.T, dir, name string, serial int64) (string, string) {
	t.Helper()
	key, errKey := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if errKey != nil {
		t.Fatalf("generate key: %v", errKey)
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(serial),
		Subject:      pkix.Name{CommonName: "localhost"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		DNSNames:     []string{"localhost"},
	}
	der, errCert := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if errCert != nil {
		t.Fatalf("create certificate: %v", errCert)
	}
	keyDER, errMarshal := x509.MarshalECPrivateKey(key)
	if errMarshal != nil {
		t.Fatalf("marshal key: %v", errMarshal)
	}
	certPath := filepath.Join(dir, name+".crt")
	keyPath := filepath.Join(dir, name+".key")
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})
	if errWrite := os.WriteFile(certPath, certPEM, 0o600); errWrite != nil {
		t.Fatalf("write cert: %v", errWrite)
	}
	if errWrite := os.WriteFile(keyPath, keyPEM, 0o600); errWrite != nil {
		t.Fatalf("write key: %v", errWrite)
	}
	return certPath, keyPath
}

func TestTLSCertCacheHotReloadsOnFileChange(t *testing.T) {
	dir := t.TempDir()
	certPath, keyPath := writeTestKeyPair(t, dir, "first", 1)

	cache := &tlsCertCache{}
	first, err := cache.certificate(certPath, keyPath)
	if err != nil {
		t.Fatalf("certificate() error = %v", err)
	}
	cached, err := cache.certificate(certPath, keyPath)
	if err != nil {
		t.Fatalf("certificate() error = %v", err)
	}
	if cached != first {
		t.Fatal("certificate() did not reuse cached pair for unchanged files")
	}

	newCertPath, newKeyPath := writeTestKeyPair(t, dir, "second", 2)
	newCert, err := os.ReadFile(newCertPath)
	if err != nil {
		t.Fatal(err)
	}
	newKey, err := os.ReadFile(newKeyPath)
	if err != nil {
		t.Fatal(err)
	}
	if errWrite := os.WriteFile(certPath, newCert, 0o600); errWrite != nil {
		t.Fatal(errWrite)
	}
	if errWrite := os.WriteFile(keyPath, newKey, 0o600); errWrite != nil {
		t.Fatal(errWrite)
	}
	rotatedTime := time.Now().Add(time.Hour)
	if errTime := os.Chtimes(certPath, rotatedTime, rotatedTime); errTime != nil {
		t.Fatal(errTime)
	}
	if errTime := os.Chtimes(keyPath, rotatedTime, rotatedTime); errTime != nil {
		t.Fatal(errTime)
	}

	second, err := cache.certificate(certPath, keyPath)
	if err != nil {
		t.Fatalf("certificate() after rotation error = %v", err)
	}
	if bytes.Equal(first.Certificate[0], second.Certificate[0]) {
		t.Fatal("certificate() kept stale pair after file rotation")
	}
}
