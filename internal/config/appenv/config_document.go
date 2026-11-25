package appenv

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"time"
)

const (
	gcmNonceSize = 12
	gcmTagSize   = 16
)

// looksLikeEncryptedValue identifies the hex-encoded AES-GCM payload written
// by Encrypt. It is used only to distinguish a wrong/missing key from legacy
// plaintext data; it is not a cryptographic verification.
func looksLikeEncryptedValue(value string) bool {
	raw, err := hex.DecodeString(value)
	return err == nil && len(raw) >= gcmNonceSize+gcmTagSize
}

// ConfigDocument returns the full configuration document stored in SQLite.
// The boolean reports whether a document exists.
func (s *Store) ConfigDocument(ctx context.Context) ([]byte, int64, bool, error) {
	if s == nil || s.db == nil {
		return nil, 0, false, errors.New("settings store is not open")
	}
	var stored string
	var revision int64
	err := s.db.QueryRowContext(ctx, `SELECT data, revision FROM config_documents WHERE id = 1`).Scan(&stored, &revision)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, 0, false, nil
	}
	if err != nil {
		return nil, 0, false, fmt.Errorf("read config document: %w", err)
	}
	plain, err := s.Decrypt(stored)
	if err != nil {
		return nil, 0, false, fmt.Errorf("decrypt config document: %w", err)
	}
	// Decrypt intentionally leaves unparseable values untouched so legacy
	// plaintext settings keep working. For the config document that would
	// surface as a confusing YAML parse error, so report the bootstrap cause.
	if looksLikeEncryptedValue(stored) && plain == stored {
		if len(s.encryptionKey) == 0 {
			return nil, 0, false, errors.New(
				"config document is encrypted but ENCRYPTION_KEY is not set; " +
					"restore the original key before starting (a new key cannot decrypt existing data)")
		}
		return nil, 0, false, errors.New(
			"cannot decrypt config document with current ENCRYPTION_KEY; " +
				"the key changed or the stored data is damaged — restore the original key, do not replace it")
	}
	return []byte(plain), revision, true, nil
}

// SetConfigDocument writes the full configuration document to SQLite. The
// revision is advanced by the schema trigger so direct edits made with an
// external SQLite tool are observed by the config watcher too.
func (s *Store) SetConfigDocument(ctx context.Context, data []byte) error {
	if s == nil || s.db == nil {
		return errors.New("settings store is not open")
	}
	stored, err := s.Encrypt(string(data))
	if err != nil {
		return fmt.Errorf("encrypt config document: %w", err)
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err = s.db.ExecContext(ctx, `INSERT INTO config_documents(id, data, revision, updated_at)
		VALUES(1, ?, 1, ?)
		ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`, stored, now)
	if err != nil {
		return fmt.Errorf("write config document: %w", err)
	}
	return nil
}

// ApplySettingsAndConfigDocument writes settings and the config document in a
// single transaction. A failed write rolls both back, so a save cannot leave
// the settings table and the authoritative document out of sync.
func (s *Store) ApplySettingsAndConfigDocument(ctx context.Context, values map[string]string, data []byte) error {
	if s == nil || s.db == nil {
		return errors.New("settings store is not open")
	}
	stored, err := s.Encrypt(string(data))
	if err != nil {
		return fmt.Errorf("encrypt config document: %w", err)
	}
	tx, errTx := s.db.BeginTx(ctx, nil)
	if errTx != nil {
		return fmt.Errorf("begin config save: %w", errTx)
	}
	defer func() {
		_ = tx.Rollback()
	}()
	now := time.Now().UTC().Format(time.RFC3339Nano)
	for key, value := range values {
		if _, errExec := tx.ExecContext(ctx, `INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?)
			ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
			key, value, now); errExec != nil {
			return fmt.Errorf("write setting %s: %w", key, errExec)
		}
	}
	if _, errExec := tx.ExecContext(ctx, `INSERT INTO config_documents(id, data, revision, updated_at)
		VALUES(1, ?, 1, ?)
		ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`, stored, now); errExec != nil {
		return fmt.Errorf("write config document: %w", errExec)
	}
	if errCommit := tx.Commit(); errCommit != nil {
		return fmt.Errorf("commit config save: %w", errCommit)
	}
	return nil
}

// SettingsFingerprint returns a stable digest of the settings table. The
// watcher combines it with the document hash so settings-only edits are not
// skipped by the reload deduplication.
func (s *Store) SettingsFingerprint(ctx context.Context) (string, error) {
	if s == nil || s.db == nil {
		return "", errors.New("settings store is not open")
	}
	rows, err := s.db.QueryContext(ctx, `SELECT key, value FROM settings ORDER BY key`)
	if err != nil {
		return "", fmt.Errorf("read settings fingerprint: %w", err)
	}
	defer func() {
		_ = rows.Close()
	}()
	digest := sha256.New()
	for rows.Next() {
		var key, value string
		if errScan := rows.Scan(&key, &value); errScan != nil {
			return "", fmt.Errorf("scan settings fingerprint: %w", errScan)
		}
		if _, errWrite := fmt.Fprintf(digest, "%s=%v\n", key, value); errWrite != nil {
			return "", fmt.Errorf("hash settings fingerprint: %w", errWrite)
		}
	}
	if errRows := rows.Err(); errRows != nil {
		return "", fmt.Errorf("iterate settings fingerprint: %w", errRows)
	}
	return hex.EncodeToString(digest.Sum(nil)), nil
}

// ConfigDocumentRevision returns the current document revision without reading
// or decrypting its contents. It is used to poll for external SQLite edits.
func (s *Store) ConfigDocumentRevision(ctx context.Context) (int64, error) {
	if s == nil || s.db == nil {
		return 0, errors.New("settings store is not open")
	}
	var revision int64
	err := s.db.QueryRowContext(ctx, `SELECT revision FROM config_documents WHERE id = 1`).Scan(&revision)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, fmt.Errorf("read config document revision: %w", err)
	}
	return revision, nil
}
