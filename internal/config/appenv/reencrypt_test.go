package appenv

import (
	"context"
	"testing"
)

// TestReencryptStoredCredentials covers the first-time encryption cutover:
// rows written while no key was configured stay plaintext until a key is
// added, then one re-encryption pass encrypts them and a second pass is a
// no-op. Without a key the call is a no-op and plaintext stays plaintext.
func TestReencryptStoredCredentials(t *testing.T) {
	ctx := context.Background()
	doc := "port: 8317\nproxy-url: old\n"
	providerSecret := "provider-secret-value"

	// Seed plaintext rows with no key configured.
	s := testSettings(t)
	plain, err := Open(s.DBPath, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := plain.SetConfigDocument(ctx, []byte(doc)); err != nil {
		t.Fatal(err)
	}
	if err := plain.AddProviderConnection(ctx, "pc1", "openai-compatibility", "api-key", "Nous", providerSecret, "https://example.test/v1", true); err != nil {
		t.Fatal(err)
	}
	rawDoc, rawCred := readStoredCredentials(t, plain)
	if rawDoc != doc || rawCred != providerSecret {
		t.Fatalf("seeded rows are not plaintext: doc=%q cred=%q", rawDoc, rawCred)
	}
	if err := plain.Close(); err != nil {
		t.Fatal(err)
	}

	// Reopen with a key: one pass encrypts both rows, the stored values
	// look encrypted, and the public readers still return the originals.
	keyed, err := Open(s.DBPath, "test-encryption-key")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = keyed.Close() }()
	n, err := keyed.ReencryptStoredCredentials(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if n != 2 {
		t.Fatalf("ReencryptStoredCredentials() = %d, want 2 (document + provider)", n)
	}
	rawDoc, rawCred = readStoredCredentials(t, keyed)
	if !looksLikeEncryptedValue(rawDoc) || !looksLikeEncryptedValue(rawCred) {
		t.Fatalf("stored rows are not encrypted: doc=%q cred=%q", rawDoc, rawCred)
	}
	if got, _, _, err := keyed.ConfigDocument(ctx); err != nil || string(got) != doc {
		t.Fatalf("ConfigDocument() = %q, %v", got, err)
	}
	providers, err := keyed.ListProviderConnections(ctx)
	if err != nil || len(providers) != 1 || providers[0].Credentials != providerSecret {
		t.Fatalf("ListProviderConnections() = %+v, %v", providers, err)
	}

	// A second pass is a no-op: nothing left to encrypt.
	if n, err := keyed.ReencryptStoredCredentials(ctx); err != nil || n != 0 {
		t.Fatalf("second ReencryptStoredCredentials() = %d, %v, want 0, nil", n, err)
	}
}

// TestReencryptStoredCredentialsWithoutKey is a no-op: plaintext rows stay
// plaintext until a key is configured.
func TestReencryptStoredCredentialsWithoutKey(t *testing.T) {
	ctx := context.Background()
	s := testSettings(t)
	store, err := Open(s.DBPath, "")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()
	if err := store.SetConfigDocument(ctx, []byte("port: 8317\n")); err != nil {
		t.Fatal(err)
	}
	if n, err := store.ReencryptStoredCredentials(ctx); err != nil || n != 0 {
		t.Fatalf("ReencryptStoredCredentials() without key = %d, %v, want 0, nil", n, err)
	}
	var stored string
	if err := store.DB().QueryRow(`SELECT data FROM config_documents WHERE id = 1`).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if stored != "port: 8317\n" {
		t.Fatalf("stored document changed without a key: %q", stored)
	}
}

func readStoredCredentials(t *testing.T, store *Store) (doc, cred string) {
	t.Helper()
	if err := store.DB().QueryRow(`SELECT data FROM config_documents WHERE id = 1`).Scan(&doc); err != nil {
		t.Fatal(err)
	}
	if err := store.DB().QueryRow(`SELECT credentials FROM provider_connections WHERE id = ?`, "pc1").Scan(&cred); err != nil {
		t.Fatal(err)
	}
	return doc, cred
}
