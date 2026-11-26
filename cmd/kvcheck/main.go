// Command xinugate-kvcheck validates and backs up BoltDB (bbolt) database files.
//
// It exists because the nightly backup used to copy kv.db (the auth store)
// with plain cp while the server was running — BoltDB uses mmap, so a raw
// copy can be torn — and then "validated" it with a check that passed for
// any non-empty file (head -c 16 | grep -q .). This tool instead:
//
//   - backup: copies the file, then re-opens the COPY read-only and runs a
//     full consistency check (open validates the meta pages, Tx.Check walks
//     every page). A torn copy fails validation, is discarded, and the copy
//     is retried; after 3 failed attempts the backup FAILS loudly instead
//     of silently keeping a corrupt file.
//   - check: opens a file read-only and runs the same consistency check.
//
// Why copy+validate instead of Tx.WriteTo: BoltDB's online-backup primitive
// only works from inside the process that owns the database. The owner
// holds an exclusive flock for the whole lifetime of its open handle
// (bbolt db.go: flock(db, !db.readOnly, ...) in Open, released only in
// Close), so a second process cannot open the live file read-only at all —
// verified live: opening the running server's kv.db fails with "timeout".
// Copying the bytes and validating the copy is the only offline-safe way
// to back up a live BoltDB file from outside the process.
//
// Exit codes: 0 = valid, 1 = invalid or I/O error, 2 = usage error.
package main

import (
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"go.etcd.io/bbolt"
)

const boltOpenTimeout = 5 * time.Second

func main() {
	os.Exit(run(os.Args[1:]))
}

func run(args []string) int {
	if len(args) == 0 {
		usage(os.Stderr)
		return 2
	}
	switch args[0] {
	case "check":
		if len(args) != 2 {
			usage(os.Stderr)
			return 2
		}
		if err := checkFile(args[1]); err != nil {
			fmt.Fprintf(os.Stderr, "kvcheck: %s: INVALID: %v\n", args[1], err)
			return 1
		}
		fmt.Printf("kvcheck: %s: OK\n", args[1])
		return 0
	case "backup":
		if len(args) != 3 {
			usage(os.Stderr)
			return 2
		}
		if err := backupFile(args[1], args[2]); err != nil {
			fmt.Fprintf(os.Stderr, "kvcheck: backup %s -> %s: FAILED: %v\n", args[1], args[2], err)
			return 1
		}
		fmt.Printf("kvcheck: backup %s -> %s: OK\n", args[1], args[2])
		return 0
	default:
		usage(os.Stderr)
		return 2
	}
}

func usage(w io.Writer) {
	fmt.Fprintln(w, "usage: xinugate-kvcheck check <bolt-db-file>")
	fmt.Fprintln(w, "       xinugate-kvcheck backup <live-bolt-db-file> <destination>")
}

// checkFile opens a BoltDB file read-only and runs a full consistency check:
// opening validates the meta pages (magic + checksums), and Tx.Check walks
// every page for reachability and structural errors.
func checkFile(path string) error {
	db, err := bbolt.Open(path, 0o600, &bbolt.Options{ReadOnly: true, Timeout: boltOpenTimeout})
	if err != nil {
		return fmt.Errorf("open: %w", err)
	}
	defer db.Close()
	return db.View(func(tx *bbolt.Tx) error {
		var errs []string
		for err := range tx.Check() {
			errs = append(errs, err.Error())
		}
		if len(errs) > 0 {
			return fmt.Errorf("consistency check failed: %s", strings.Join(errs, "; "))
		}
		return nil
	})
}

// backupAttempts is how many times a torn copy is retried before the backup
// gives up. A torn copy is transient — it only happens when a server write
// lands exactly mid-copy — so a retry a second later usually yields a clean
// copy. The file is tiny (tens of KB) and writes are rare.
const backupAttempts = 3

// backupFile copies a live BoltDB file and validates the copy. The copy is
// made byte-for-byte (the live file cannot be opened read-only from another
// process, see the package comment), then the copy is opened read-only and
// fully consistency-checked. A copy that fails validation is discarded and
// the copy retried; if every attempt fails, the destination is removed and
// an error returned, so a corrupt backup is never kept silently.
func backupFile(src, dst string) error {
	var lastErr error
	for attempt := 1; attempt <= backupAttempts; attempt++ {
		if err := copyFile(src, dst); err != nil {
			return fmt.Errorf("copy: %w", err)
		}
		if err := checkFile(dst); err != nil {
			lastErr = fmt.Errorf("validate copy (attempt %d/%d): %w", attempt, backupAttempts, err)
			_ = os.Remove(dst)
			if attempt < backupAttempts {
				time.Sleep(time.Second)
				continue
			}
			return lastErr
		}
		return nil
	}
	return lastErr
}

// copyFile copies src to dst byte-for-byte and fsyncs the result.
func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return fmt.Errorf("open source: %w", err)
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return fmt.Errorf("create destination: %w", err)
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		_ = os.Remove(dst)
		return fmt.Errorf("copy bytes: %w", err)
	}
	if err := out.Sync(); err != nil {
		_ = out.Close()
		_ = os.Remove(dst)
		return fmt.Errorf("fsync destination: %w", err)
	}
	if err := out.Close(); err != nil {
		_ = os.Remove(dst)
		return fmt.Errorf("close destination: %w", err)
	}
	return nil
}
