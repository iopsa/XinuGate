package appenv

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// ReencryptStoredCredentials encrypts stored credential values that are
// still plaintext now that an encryption key is configured.
//
// Without a key it is a no-op returning 0. It is idempotent: values that
// already look like AES-GCM ciphertext (see looksLikeEncryptedValue) are
// left untouched, so a second call re-encrypts nothing and a hex-looking
// plaintext value is never double-encrypted (it is encrypted on its next
// normal save instead, because Encrypt runs on every write). All updates
// run in one transaction; any error rolls everything back.
//
// Covered: the config document (config_documents.data) and provider
// connection credentials (provider_connections.credentials). Client API
// keys store only hashes and settings store only hashes, so there is
// nothing else to re-encrypt in this database. OAuth tokens in the
// separate BoltDB kv.db are NOT covered: encrypting those needs kvstore
// plumbing and is out of scope for this pass.
func (s *Store) ReencryptStoredCredentials(ctx context.Context) (int, error) {
	if s == nil || s.db == nil {
		return 0, errors.New("settings store is not open")
	}
	if len(s.encryptionKey) == 0 {
		return 0, nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("begin re-encryption: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	reencrypted := 0
	now := time.Now().UTC().Format(time.RFC3339Nano)
	var storedDoc string
	err = tx.QueryRowContext(ctx, `SELECT data FROM config_documents WHERE id = 1`).Scan(&storedDoc)
	switch {
	case err == nil:
		if storedDoc != "" && !looksLikeEncryptedValue(storedDoc) {
			encrypted, errEnc := s.Encrypt(storedDoc)
			if errEnc != nil {
				return 0, fmt.Errorf("encrypt config document: %w", errEnc)
			}
			if _, errExec := tx.ExecContext(ctx, `UPDATE config_documents SET data = ?, updated_at = ? WHERE id = 1`, encrypted, now); errExec != nil {
				return 0, fmt.Errorf("write config document: %w", errExec)
			}
			reencrypted++
		}
	case errors.Is(err, sql.ErrNoRows):
		// No document yet; nothing to do.
	default:
		return 0, fmt.Errorf("read config document: %w", err)
	}

	rows, err := tx.QueryContext(ctx, `SELECT id, credentials FROM provider_connections`)
	if err != nil {
		return 0, fmt.Errorf("read provider connections: %w", err)
	}
	type pendingUpdate struct {
		id          string
		credentials string
	}
	var updates []pendingUpdate
	for rows.Next() {
		var id, cred string
		if errScan := rows.Scan(&id, &cred); errScan != nil {
			_ = rows.Close()
			return 0, fmt.Errorf("read provider connection: %w", errScan)
		}
		if cred == "" || looksLikeEncryptedValue(cred) {
			continue
		}
		encrypted, errEnc := s.Encrypt(cred)
		if errEnc != nil {
			_ = rows.Close()
			return 0, fmt.Errorf("encrypt provider connection %s: %w", id, errEnc)
		}
		updates = append(updates, pendingUpdate{id, encrypted})
	}
	if errRows := rows.Err(); errRows != nil {
		_ = rows.Close()
		return 0, fmt.Errorf("read provider connections: %w", errRows)
	}
	_ = rows.Close()
	for _, u := range updates {
		if _, errExec := tx.ExecContext(ctx, `UPDATE provider_connections SET credentials = ? WHERE id = ?`, u.credentials, u.id); errExec != nil {
			return 0, fmt.Errorf("write provider connection %s: %w", u.id, errExec)
		}
		reencrypted++
	}
	if errCommit := tx.Commit(); errCommit != nil {
		return 0, fmt.Errorf("commit re-encryption: %w", errCommit)
	}
	return reencrypted, nil
}
