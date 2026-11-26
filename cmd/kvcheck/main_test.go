package main

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"

	"go.etcd.io/bbolt"
)

func makeBoltDB(t *testing.T, path string) {
	t.Helper()
	db, err := bbolt.Open(path, 0o600, nil)
	if err != nil {
		t.Fatalf("open test db: %v", err)
	}
	defer db.Close()
	if err := db.Update(func(tx *bbolt.Tx) error {
		bucket, err := tx.CreateBucketIfNotExists([]byte("cpa_kv"))
		if err != nil {
			return err
		}
		for i := 0; i < 10; i++ {
			if err := bucket.Put([]byte{byte('a' + i)}, bytes.Repeat([]byte{byte(i)}, 64)); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatalf("fill test db: %v", err)
	}
}

func TestBackupProducesValidCopyWithSameData(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "src.db")
	makeBoltDB(t, src)
	dst := filepath.Join(dir, "dst.db")
	if err := backupFile(src, dst); err != nil {
		t.Fatalf("backupFile: %v", err)
	}
	if err := checkFile(dst); err != nil {
		t.Fatalf("checkFile(dst): %v", err)
	}
	// Data survived the round-trip.
	db, err := bbolt.Open(dst, 0o600, &bbolt.Options{ReadOnly: true})
	if err != nil {
		t.Fatalf("open copy: %v", err)
	}
	defer db.Close()
	if err := db.View(func(tx *bbolt.Tx) error {
		bucket := tx.Bucket([]byte("cpa_kv"))
		if bucket == nil {
			t.Fatal("bucket cpa_kv missing in copy")
		}
		if got := bucket.Get([]byte("a")); !bytes.Equal(got, bytes.Repeat([]byte{0}, 64)) {
			t.Fatalf("key a = %v, want 64 zero bytes", got)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestCheckRejectsCorruptCopies(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "src.db")
	makeBoltDB(t, src)
	raw, err := os.ReadFile(src)
	if err != nil {
		t.Fatalf("read src: %v", err)
	}

	cases := map[string]func([]byte) []byte{
		// BoltDB keeps two redundant meta pages (page 0 and page 1, 4096
		// bytes each on this platform); corrupting only one still leaves a
		// valid database, so both magics must be damaged for the open to fail.
		"bad magic": func(b []byte) []byte {
			corrupt := append([]byte(nil), b...)
			corrupt[16] ^= 0xff
			corrupt[4096+16] ^= 0xff
			return corrupt
		},
		"truncated": func(b []byte) []byte {
			return b[:100]
		},
		"garbage": func(b []byte) []byte {
			return bytes.Repeat([]byte{0xAA}, 4096)
		},
		"empty": func(b []byte) []byte {
			return []byte{}
		},
	}
	for name, corrupt := range cases {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(dir, name+".db")
			if err := os.WriteFile(path, corrupt(raw), 0o600); err != nil {
				t.Fatalf("write corrupt copy: %v", err)
			}
			if err := checkFile(path); err == nil {
				t.Fatalf("checkFile accepted a %s copy, want an error", name)
			}
		})
	}
}

func TestBackupRejectsCorruptSource(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "src.db")
	if err := os.WriteFile(src, bytes.Repeat([]byte{0xAA}, 4096), 0o600); err != nil {
		t.Fatalf("write corrupt src: %v", err)
	}
	dst := filepath.Join(dir, "dst.db")
	if err := backupFile(src, dst); err == nil {
		t.Fatal("backupFile with corrupt source returned nil, want an error")
	}
	if _, err := os.Stat(dst); !os.IsNotExist(err) {
		t.Fatalf("dst exists after failed backup (stat err = %v), want it removed", err)
	}
}

func TestBackupRejectsMissingSource(t *testing.T) {
	if err := backupFile(filepath.Join(t.TempDir(), "nope.db"), filepath.Join(t.TempDir(), "dst.db")); err == nil {
		t.Fatal("backupFile with missing source returned nil, want an error")
	}
}

func TestRunUsage(t *testing.T) {
	if got := run(nil); got != 2 {
		t.Errorf("run(nil) = %d, want 2", got)
	}
	if got := run([]string{"bogus"}); got != 2 {
		t.Errorf("run([bogus]) = %d, want 2", got)
	}
}
