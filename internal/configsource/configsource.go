// Package configsource provides a storage-agnostic interface for the full
// configuration document. File-backed sources preserve the legacy deployment,
// while SQLite-backed sources make the database the authoritative source of
// truth and remove the runtime config.yaml requirement.
package configsource

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"

	"xinugate/internal/config"
	"xinugate/internal/config/appenv"
)

// Source kind identifiers used by watchers and logs.
const (
	KindFile   = "file"
	KindSQLite = "sqlite"
)

// ErrNotFound indicates that the source has no configuration document yet.
var ErrNotFound = errors.New("config document not found")

// Source reads and writes the complete configuration document.
type Source interface {
	Read() ([]byte, error)
	Write([]byte) error
	Revision() (int64, error)
	Kind() string
}

// File is a traditional config.yaml source.
type File struct {
	Path string
}

// NewFile returns a file-backed config source.
func NewFile(path string) *File { return &File{Path: path} }

// Read returns the file bytes.
func (f *File) Read() ([]byte, error) {
	if f == nil || f.Path == "" {
		return nil, ErrNotFound
	}
	data, err := os.ReadFile(f.Path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, fmt.Errorf("%w: %s", ErrNotFound, f.Path)
		}
		return nil, err
	}
	return data, nil
}

// Write replaces the file contents with mode 0600.
func (f *File) Write(data []byte) error {
	if f == nil || f.Path == "" {
		return ErrNotFound
	}
	return os.WriteFile(f.Path, data, 0o600)
}

// Revision uses the file modification time as a cheap change detector.
func (f *File) Revision() (int64, error) {
	if f == nil || f.Path == "" {
		return 0, ErrNotFound
	}
	info, err := os.Stat(f.Path)
	if err != nil {
		if os.IsNotExist(err) {
			return 0, fmt.Errorf("%w: %s", ErrNotFound, f.Path)
		}
		return 0, err
	}
	return info.ModTime().UnixNano(), nil
}

// Kind identifies the source type in logs.
func (f *File) Kind() string { return KindFile }

// SQLite stores the full configuration document in the settings database.
type SQLite struct {
	Store *appenv.Store
}

// NewSQLite returns a SQLite-backed config source.
func NewSQLite(store *appenv.Store) *SQLite { return &SQLite{Store: store} }

// Read returns the decrypted document bytes.
func (s *SQLite) Read() ([]byte, error) {
	if s == nil || s.Store == nil {
		return nil, errors.New("sqlite config source has no store")
	}
	data, _, ok, err := s.Store.ConfigDocument(context.Background())
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, ErrNotFound
	}
	return data, nil
}

// Write persists a new document revision.
func (s *SQLite) Write(data []byte) error {
	if s == nil || s.Store == nil {
		return errors.New("sqlite config source has no store")
	}
	return s.Store.SetConfigDocument(context.Background(), data)
}

// Revision returns the monotonically increasing document revision.
func (s *SQLite) Revision() (int64, error) {
	if s == nil || s.Store == nil {
		return 0, errors.New("sqlite config source has no store")
	}
	return s.Store.ConfigDocumentRevision(context.Background())
}

// Kind identifies the source type in logs.
func (s *SQLite) Kind() string { return KindSQLite }

// Load parses the source document into a runtime config.
func Load(src Source, optional bool) (*config.Config, error) {
	data, err := src.Read()
	if err != nil {
		if optional && errors.Is(err, ErrNotFound) {
			return config.LoadConfigBytes(nil, true, nil)
		}
		return nil, err
	}
	return config.LoadConfigBytes(data, optional, src.Write)
}

// Save merges cfg into the source document while preserving comments.
func Save(src Source, cfg *config.Config, migrateV8 bool) error {
	data, err := src.Read()
	if err != nil {
		if !errors.Is(err, ErrNotFound) {
			return err
		}
		data = []byte("{}\n")
	}
	saved, err := config.SaveConfigPreserveCommentsBytes(data, cfg, migrateV8)
	if err != nil {
		return err
	}
	return src.Write(saved)
}

// Write validates and normalizes a raw document before persisting it.
func Write(src Source, data []byte) error {
	normalized, _, err := config.NormalizeConfigData(data)
	if err != nil {
		return err
	}
	return src.Write(normalized)
}

// Validate parses a raw document without persisting normalization side effects.
func Validate(data []byte) (*config.Config, error) {
	return config.LoadConfigBytes(data, false, nil)
}

// UpdateNestedScalar applies a targeted nested scalar edit to the stored
// document while preserving comments and ordering.
func UpdateNestedScalar(src Source, path []string, value string) error {
	data, err := readForUpdate(src)
	if err != nil {
		return err
	}
	documentPath := config.ResolveDocumentPath(data, strings.Join(path, "."))
	updated, err := config.UpdateNestedScalarYAML(data, documentPath, value)
	if err != nil {
		return err
	}
	return src.Write(updated)
}

// UpdateNestedList applies a targeted nested string-list edit to the stored
// document. Paths are canonical v8 paths and are translated for legacy documents.
func UpdateNestedList(src Source, path []string, values []string) error {
	data, err := readForUpdate(src)
	if err != nil {
		return err
	}
	documentPath := config.ResolveDocumentPath(data, strings.Join(path, "."))
	updated, err := config.UpdateNestedListYAML(data, documentPath, values)
	if err != nil {
		return err
	}
	return src.Write(updated)
}

func readForUpdate(src Source) ([]byte, error) {
	data, err := src.Read()
	if err != nil {
		if !errors.Is(err, ErrNotFound) {
			return nil, err
		}
		return []byte("{}\n"), nil
	}
	return data, nil
}
