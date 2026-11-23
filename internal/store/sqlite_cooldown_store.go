// Package store implements persistence for auth state.
package store

import (
	"context"
	"database/sql"
	"fmt"
	"sync"
	"time"

	"github.com/MoeForge/moego/json"
	_ "modernc.org/sqlite"
	xinugateauth "xinugate/sdk/xinugate/auth"
)

var _ xinugateauth.CooldownStateStore = (*SQLiteCooldownStateStore)(nil)

const sqliteCooldownTable = "cooldown_state"

// SQLiteCooldownStateStore persists model cooldown records in a local sqlite file.
// It implements xinugateauth.CooldownStateStore so the manager can restore
// cooldown deadlines across restarts without bbolt.
type SQLiteCooldownStateStore struct {
	db *sql.DB
	mu sync.Mutex
}

// NewSQLiteCooldownStateStore opens (or creates) the sqlite cooldown database.
func NewSQLiteCooldownStateStore(path string) (*SQLiteCooldownStateStore, error) {
	if path == "" {
		return nil, fmt.Errorf("sqlite cooldown store: empty path")
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, fmt.Errorf("sqlite cooldown store: open: %w", err)
	}
	if _, err = db.Exec(`CREATE TABLE IF NOT EXISTS ` + sqliteCooldownTable + ` (
		auth_id TEXT NOT NULL,
		model TEXT NOT NULL,
		content TEXT NOT NULL,
		deleted INTEGER NOT NULL DEFAULT 0,
		created_at TEXT NOT NULL,
		updated_at TEXT NOT NULL,
		PRIMARY KEY (auth_id, model)
	)`); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("sqlite cooldown store: create table: %w", err)
	}
	return &SQLiteCooldownStateStore{db: db}, nil
}

// Close closes the underlying sqlite database.
func (s *SQLiteCooldownStateStore) Close() error {
	if s == nil || s.db == nil {
		return nil
	}
	return s.db.Close()
}

// Load returns all live cooldown records.
func (s *SQLiteCooldownStateStore) Load(ctx context.Context) ([]xinugateauth.CooldownStateRecord, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("sqlite cooldown store: not initialized")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	rows, err := s.db.QueryContext(ctx, "SELECT content FROM "+sqliteCooldownTable+" WHERE deleted = 0")
	if err != nil {
		return nil, fmt.Errorf("sqlite cooldown store: query state: %w", err)
	}
	defer rows.Close()

	var records []xinugateauth.CooldownStateRecord
	for rows.Next() {
		var content string
		if errScan := rows.Scan(&content); errScan != nil {
			return nil, fmt.Errorf("sqlite cooldown store: scan record: %w", errScan)
		}
		var record xinugateauth.CooldownStateRecord
		if errJSON := json.Unmarshal([]byte(content), &record); errJSON == nil {
			records = append(records, record)
		}
	}
	return records, rows.Err()
}

// Save upserts the given cooldown records. Records with no retry deadline and
// no status are tombstoned (deleted = 1) so they no longer affect availability.
func (s *SQLiteCooldownStateStore) Save(ctx context.Context, records []xinugateauth.CooldownStateRecord) error {
	if s == nil || s.db == nil {
		return fmt.Errorf("sqlite cooldown store: not initialized")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("sqlite cooldown store: begin tx: %w", err)
	}
	defer tx.Rollback()

	now := time.Now().UTC().Format(time.RFC3339)
	stmt, err := tx.PrepareContext(ctx, `INSERT INTO `+sqliteCooldownTable+` (auth_id, model, content, deleted, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(auth_id, model) DO UPDATE SET content = excluded.content, deleted = excluded.deleted, updated_at = excluded.updated_at`)
	if err != nil {
		return fmt.Errorf("sqlite cooldown store: prepare statement: %w", err)
	}
	defer stmt.Close()

	for _, rec := range records {
		if rec.AuthID == "" {
			continue
		}
		raw, errMarshal := json.Marshal(rec)
		if errMarshal != nil {
			continue
		}
		deleted := 0
		if rec.NextRetryAfter.IsZero() && rec.Status == "" {
			deleted = 1
		}
		if _, errExec := stmt.ExecContext(ctx, rec.AuthID, rec.Model, string(raw), deleted, now, now); errExec != nil {
			return fmt.Errorf("sqlite cooldown store: exec upsert: %w", errExec)
		}
	}
	return tx.Commit()
}
