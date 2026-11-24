package appenv

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

// Store is the SQLite-backed settings store. All migrations are additive:
// CREATE TABLE IF NOT EXISTS and ALTER TABLE ADD COLUMN only.
type Store struct {
	db            *sql.DB
	encryptionKey []byte
}

// Open opens (or creates) the SQLite database and applies additive migrations.
func Open(dbPath, encryptionKey string) (*Store, error) {
	if strings.TrimSpace(dbPath) == "" {
		return nil, errors.New("empty database path")
	}
	if err := os.MkdirAll(filepath.Dir(dbPath), 0o700); err != nil {
		return nil, fmt.Errorf("create database directory: %w", err)
	}
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}
	db.SetMaxOpenConns(1)
	if _, err = db.Exec(`PRAGMA journal_mode=WAL`); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("enable WAL: %w", err)
	}
	if _, err = db.Exec(`PRAGMA busy_timeout=5000`); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("set busy timeout: %w", err)
	}
	store := &Store{db: db}
	if strings.TrimSpace(encryptionKey) != "" {
		sum := sha256.Sum256([]byte(encryptionKey))
		store.encryptionKey = sum[:]
	}
	if err = store.Migrate(context.Background()); err != nil {
		_ = db.Close()
		return nil, err
	}
	return store, nil
}

// Close closes the database.
func (s *Store) Close() error { return s.db.Close() }

// DB exposes the underlying database for read-only integrations.
func (s *Store) DB() *sql.DB { return s.db }

var schemaStatements = []string{
	`CREATE TABLE IF NOT EXISTS settings (
		key TEXT PRIMARY KEY,
		value TEXT NOT NULL,
		updated_at TEXT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS provider_connections (
		id TEXT PRIMARY KEY,
		provider TEXT NOT NULL,
		kind TEXT NOT NULL,
		label TEXT NOT NULL DEFAULT '',
		credentials TEXT NOT NULL DEFAULT '',
		proxy_url TEXT NOT NULL DEFAULT '',
		enabled INTEGER NOT NULL DEFAULT 1,
		last_used_at TEXT NOT NULL DEFAULT '',
		created_at TEXT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS api_keys (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		key_hash TEXT NOT NULL,
		key_prefix TEXT NOT NULL,
		enabled INTEGER NOT NULL DEFAULT 1,
		created_at TEXT NOT NULL,
		last_used_at TEXT NOT NULL DEFAULT ''
	)`,
	`CREATE TABLE IF NOT EXISTS model_settings (
		model_id TEXT PRIMARY KEY,
		enabled INTEGER NOT NULL DEFAULT 1,
		alias TEXT NOT NULL DEFAULT ''
	)`,
	`CREATE TABLE IF NOT EXISTS usage_logs (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		ts TEXT NOT NULL,
		provider TEXT NOT NULL DEFAULT '',
		model TEXT NOT NULL DEFAULT '',
		account_id TEXT NOT NULL DEFAULT '',
		prompt_tokens INTEGER NOT NULL DEFAULT 0,
		completion_tokens INTEGER NOT NULL DEFAULT 0,
		cost_usd REAL NOT NULL DEFAULT 0,
		status TEXT NOT NULL DEFAULT '',
		latency_ms INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE TABLE IF NOT EXISTS usage_daily (
		date TEXT NOT NULL,
		provider TEXT NOT NULL,
		model TEXT NOT NULL,
		requests INTEGER NOT NULL DEFAULT 0,
		prompt_tokens INTEGER NOT NULL DEFAULT 0,
		completion_tokens INTEGER NOT NULL DEFAULT 0,
		cost_usd REAL NOT NULL DEFAULT 0,
		PRIMARY KEY (date, provider, model)
	)`,
	`CREATE TABLE IF NOT EXISTS auth_sessions (
		id TEXT PRIMARY KEY,
		principal TEXT NOT NULL DEFAULT '',
		created_at TEXT NOT NULL,
		expires_at TEXT NOT NULL DEFAULT '',
		data TEXT NOT NULL DEFAULT ''
	)`,
	`CREATE TABLE IF NOT EXISTS config_documents (
		id INTEGER PRIMARY KEY CHECK (id = 1),
		data TEXT NOT NULL,
		revision INTEGER NOT NULL DEFAULT 1,
		updated_at TEXT NOT NULL
	)`,
	// Bump the revision when tools edit the document directly in SQLite. The
	// trigger only changes revision/updated_at, so it cannot recurse.
	`CREATE TRIGGER IF NOT EXISTS config_documents_bump_revision
		AFTER UPDATE OF data ON config_documents
		BEGIN
			UPDATE config_documents
				SET revision = OLD.revision + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
				WHERE id = NEW.id;
		END`,
	// External GUI tools often rewrite rows with INSERT OR REPLACE, which fires
	// INSERT rather than UPDATE. Bump the revision there too so the watcher does
	// not miss the edit.
	`CREATE TRIGGER IF NOT EXISTS config_documents_bump_revision_insert
		AFTER INSERT ON config_documents
		BEGIN
			UPDATE config_documents
				SET revision = NEW.revision + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
				WHERE id = NEW.id;
		END`,
	// Settings are also part of the authoritative runtime configuration. Bump the
	// document revision when tools edit settings rows directly so the config
	// watcher notices them without an application restart.
	`CREATE TRIGGER IF NOT EXISTS settings_bump_config_revision_insert
		AFTER INSERT ON settings
		BEGIN
			UPDATE config_documents
				SET revision = revision + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
				WHERE id = 1;
		END`,
	`CREATE TRIGGER IF NOT EXISTS settings_bump_config_revision_update
		AFTER UPDATE ON settings
		BEGIN
			UPDATE config_documents
				SET revision = revision + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
				WHERE id = 1;
		END`,
	`CREATE TRIGGER IF NOT EXISTS settings_bump_config_revision_delete
		AFTER DELETE ON settings
		BEGIN
			UPDATE config_documents
				SET revision = revision + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
				WHERE id = 1;
		END`,
}

// additionalColumns lists columns added by later releases. Never remove or
// retype a column: old databases must keep working after an upgrade.
var additionalColumns = map[string][][2]string{
	"provider_connections": {{"label", "TEXT NOT NULL DEFAULT ''"}, {"credentials", "TEXT NOT NULL DEFAULT ''"}, {"proxy_url", "TEXT NOT NULL DEFAULT ''"}},
}

// Migrate creates missing tables and adds missing columns.
func (s *Store) Migrate(ctx context.Context) error {
	for _, stmt := range schemaStatements {
		if _, err := s.db.ExecContext(ctx, stmt); err != nil {
			return fmt.Errorf("create table: %w", err)
		}
	}
	for table, columns := range additionalColumns {
		rows, err := s.db.QueryContext(ctx, "PRAGMA table_info("+table+")")
		if err != nil {
			return fmt.Errorf("inspect table %s: %w", table, err)
		}
		present := make(map[string]bool)
		for rows.Next() {
			var cid, notNull, pk int
			var name, typ string
			var dflt any
			if errScan := rows.Scan(&cid, &name, &typ, &notNull, &dflt, &pk); errScan != nil {
				_ = rows.Close()
				return fmt.Errorf("read table info: %w", errScan)
			}
			present[name] = true
		}
		_ = rows.Close()
		for _, col := range columns {
			if !present[col[0]] {
				if _, err := s.db.ExecContext(ctx, "ALTER TABLE "+table+" ADD COLUMN "+col[0]+" "+col[1]); err != nil {
					return fmt.Errorf("add column %s.%s: %w", table, col[0], err)
				}
			}
		}
	}
	return nil
}

// GetSetting returns a setting value.
func (s *Store) GetSetting(ctx context.Context, key string) (string, bool, error) {
	var value string
	err := s.db.QueryRowContext(ctx, `SELECT value FROM settings WHERE key = ?`, key).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return value, true, nil
}

// SetSetting writes a setting value.
func (s *Store) SetSetting(ctx context.Context, key, value string) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
		key, value, time.Now().UTC().Format(time.RFC3339))
	return err
}

// SetSettingIfMissing writes a setting only when the key is absent. Bootstrap
// metadata should not overwrite values a user may have edited in SQLite.
func (s *Store) SetSettingIfMissing(ctx context.Context, key, value string) error {
	if _, ok, err := s.GetSetting(ctx, key); err != nil {
		return err
	} else if ok {
		return nil
	}
	return s.SetSetting(ctx, key, value)
}

// AllSettings returns every setting as a map.
func (s *Store) AllSettings(ctx context.Context) (map[string]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT key, value FROM settings`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := make(map[string]string)
	for rows.Next() {
		var key, value string
		if errScan := rows.Scan(&key, &value); errScan != nil {
			return nil, errScan
		}
		out[key] = value
	}
	return out, rows.Err()
}

// AddProviderConnection inserts an OAuth/API-key provider connection.
func (s *Store) AddProviderConnection(ctx context.Context, id, provider, kind, label, credentials, proxyURL string, enabled bool) error {
	cred, err := s.Encrypt(credentials)
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, `INSERT INTO provider_connections
		(id, provider, kind, label, credentials, proxy_url, enabled, created_at)
		VALUES(?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET provider=excluded.provider, kind=excluded.kind,
		label=excluded.label, credentials=excluded.credentials, proxy_url=excluded.proxy_url,
		enabled=excluded.enabled`,
		id, provider, kind, label, cred, proxyURL, enabled, time.Now().UTC().Format(time.RFC3339))
	return err
}

// ProviderConnection is one row of provider_connections.
type ProviderConnection struct {
	ID          string
	Provider    string
	Kind        string
	Label       string
	Credentials string
	ProxyURL    string
	Enabled     bool
}

// ListProviderConnections returns all provider connections.
func (s *Store) ListProviderConnections(ctx context.Context) ([]ProviderConnection, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, provider, kind, label, credentials, proxy_url, enabled FROM provider_connections ORDER BY created_at`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []ProviderConnection
	for rows.Next() {
		var pc ProviderConnection
		var cred string
		var enabled int
		if errScan := rows.Scan(&pc.ID, &pc.Provider, &pc.Kind, &pc.Label, &cred, &pc.ProxyURL, &enabled); errScan != nil {
			return nil, errScan
		}
		pc.Enabled = enabled != 0
		pc.Credentials, err = s.Decrypt(cred)
		if err != nil {
			return nil, err
		}
		out = append(out, pc)
	}
	return out, rows.Err()
}

// AddAPIKey stores a hashed client API key.
func (s *Store) AddAPIKey(ctx context.Context, id, name, keyHash, prefix string, enabled bool) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO api_keys(id, name, key_hash, key_prefix, enabled, created_at)
		VALUES(?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,
		key_hash=excluded.key_hash, key_prefix=excluded.key_prefix, enabled=excluded.enabled`,
		id, name, keyHash, prefix, enabled, time.Now().UTC().Format(time.RFC3339))
	return err
}

// ListAPIKeys returns the client API keys.
func (s *Store) ListAPIKeys(ctx context.Context) ([]APIKey, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, name, key_hash, key_prefix, enabled FROM api_keys ORDER BY created_at`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []APIKey
	for rows.Next() {
		var key APIKey
		var enabled int
		if errScan := rows.Scan(&key.ID, &key.Name, &key.Hash, &key.Prefix, &enabled); errScan != nil {
			return nil, errScan
		}
		key.Enabled = enabled != 0
		out = append(out, key)
	}
	return out, rows.Err()
}

// APIKey is one row of api_keys.
type APIKey struct {
	ID      string
	Name    string
	Hash    string
	Prefix  string
	Enabled bool
}

// RecordUsage appends one usage log and updates the daily aggregate.
func (s *Store) RecordUsage(ctx context.Context, ts, provider, model, accountID string, promptTokens, completionTokens int, costUSD float64, status string, latencyMS int) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err = tx.ExecContext(ctx, `INSERT INTO usage_logs(ts, provider, model, account_id, prompt_tokens,
		completion_tokens, cost_usd, status, latency_ms) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		ts, provider, model, accountID, promptTokens, completionTokens, costUSD, status, latencyMS); err != nil {
		return err
	}
	date := ts
	if len(date) > 10 {
		date = date[:10]
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO usage_daily(date, provider, model, requests, prompt_tokens,
		completion_tokens, cost_usd) VALUES(?, ?, ?, 1, ?, ?, ?)
		ON CONFLICT(date, provider, model) DO UPDATE SET requests = requests + 1,
		prompt_tokens = prompt_tokens + excluded.prompt_tokens,
		completion_tokens = completion_tokens + excluded.completion_tokens,
		cost_usd = cost_usd + excluded.cost_usd`,
		date, provider, model, promptTokens, completionTokens, costUSD); err != nil {
		return err
	}
	return tx.Commit()
}

// Encrypt returns plaintext when no encryption key is configured. With a key,
// it returns base64-encoded AES-GCM ciphertext (nonce included).
func (s *Store) Encrypt(plaintext string) (string, error) {
	if len(s.encryptionKey) == 0 || plaintext == "" {
		return plaintext, nil
	}
	block, err := aes.NewCipher(s.encryptionKey)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err = rand.Read(nonce); err != nil {
		return "", err
	}
	sealed := gcm.Seal(nonce, nonce, []byte(plaintext), nil)
	return hex.EncodeToString(sealed), nil
}

// Decrypt reverses Encrypt. Hex strings that are not valid ciphertext are
// returned unchanged so legacy plaintext credentials keep working.
func (s *Store) Decrypt(value string) (string, error) {
	if len(s.encryptionKey) == 0 || value == "" {
		return value, nil
	}
	raw, err := hex.DecodeString(value)
	if err != nil {
		return value, nil
	}
	block, err := aes.NewCipher(s.encryptionKey)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	if len(raw) < gcm.NonceSize() {
		return value, nil
	}
	plain, err := gcm.Open(nil, raw[:gcm.NonceSize()], raw[gcm.NonceSize():], nil)
	if err != nil {
		return value, nil
	}
	return string(plain), nil
}
