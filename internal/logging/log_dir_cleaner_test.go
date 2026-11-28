package logging

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestEnforceLogDirSizeLimitDeletesOldest(t *testing.T) {
	dir := t.TempDir()

	writeLogFile(t, filepath.Join(dir, "old.log"), 60, time.Unix(1, 0))
	writeLogFile(t, filepath.Join(dir, "mid.log"), 60, time.Unix(2, 0))
	protected := filepath.Join(dir, "main.log")
	writeLogFile(t, protected, 60, time.Unix(3, 0))

	deleted, err := enforceLogDirSizeLimit(dir, 120, protected)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if deleted != 1 {
		t.Fatalf("expected 1 deleted file, got %d", deleted)
	}

	if _, err := os.Stat(filepath.Join(dir, "old.log")); !os.IsNotExist(err) {
		t.Fatalf("expected old.log to be removed, stat error: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "mid.log")); err != nil {
		t.Fatalf("expected mid.log to remain, stat error: %v", err)
	}
	if _, err := os.Stat(protected); err != nil {
		t.Fatalf("expected protected main.log to remain, stat error: %v", err)
	}
}

func TestEnforceLogDirSizeLimitSkipsProtected(t *testing.T) {
	dir := t.TempDir()

	protected := filepath.Join(dir, "main.log")
	writeLogFile(t, protected, 200, time.Unix(1, 0))
	writeLogFile(t, filepath.Join(dir, "other.log"), 50, time.Unix(2, 0))

	deleted, err := enforceLogDirSizeLimit(dir, 100, protected)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if deleted != 1 {
		t.Fatalf("expected 1 deleted file, got %d", deleted)
	}

	if _, err := os.Stat(protected); err != nil {
		t.Fatalf("expected protected main.log to remain, stat error: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "other.log")); !os.IsNotExist(err) {
		t.Fatalf("expected other.log to be removed, stat error: %v", err)
	}
}

func writeLogFile(t *testing.T, path string, size int, modTime time.Time) {
	t.Helper()

	data := make([]byte, size)
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatalf("write file: %v", err)
	}
	if err := os.Chtimes(path, modTime, modTime); err != nil {
		t.Fatalf("set times: %v", err)
	}
}

// TestEnforceLogDirSizeLimitNeverDeletesProtected (P0-8): when the protected
// main.log is the only file and already exceeds the limit, the cleaner must
// delete nothing — main.log is never removed, even if it alone is over budget.
func TestEnforceLogDirSizeLimitNeverDeletesProtected(t *testing.T) {
	dir := t.TempDir()

	protected := filepath.Join(dir, "main.log")
	writeLogFile(t, protected, 200, time.Unix(1, 0))

	deleted, err := enforceLogDirSizeLimit(dir, 100, protected)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if deleted != 0 {
		t.Fatalf("expected 0 deleted files, got %d", deleted)
	}

	if _, err := os.Stat(protected); err != nil {
		t.Fatalf("expected protected main.log to remain, stat error: %v", err)
	}
}

// TestEnforceLogDirSizeLimitCountsJSONLAndProtectsActive (P1-23): rotated
// console.jsonl files count toward the total and are deleted oldest-first,
// while the active console.jsonl (like main.log) is counted but never
// deleted, even when it alone would exceed the limit.
func TestEnforceLogDirSizeLimitCountsJSONLAndProtectsActive(t *testing.T) {
	dir := t.TempDir()

	rotated := filepath.Join(dir, "console-2026-11-28T00-00-00.000.jsonl")
	writeLogFile(t, rotated, 60, time.Unix(1, 0))
	writeLogFile(t, filepath.Join(dir, "error-1.log"), 60, time.Unix(2, 0))
	active := filepath.Join(dir, "console.jsonl")
	writeLogFile(t, active, 60, time.Unix(3, 0))
	protected := filepath.Join(dir, "main.log")
	writeLogFile(t, protected, 60, time.Unix(4, 0))
	// A non-log file must be ignored entirely (not counted, not deleted).
	writeLogFile(t, filepath.Join(dir, "notes.txt"), 500, time.Unix(1, 0))

	// Total counted: 4 x 60 = 240; limit 120 -> delete 2 oldest deletable.
	deleted, err := enforceLogDirSizeLimit(dir, 120, protected, active)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if deleted != 2 {
		t.Fatalf("expected 2 deleted files, got %d", deleted)
	}
	if _, err := os.Stat(rotated); !os.IsNotExist(err) {
		t.Fatalf("expected rotated console jsonl to be removed, stat error: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "error-1.log")); !os.IsNotExist(err) {
		t.Fatalf("expected error-1.log to be removed, stat error: %v", err)
	}
	if _, err := os.Stat(active); err != nil {
		t.Fatalf("expected active console.jsonl to remain, stat error: %v", err)
	}
	if _, err := os.Stat(protected); err != nil {
		t.Fatalf("expected protected main.log to remain, stat error: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "notes.txt")); err != nil {
		t.Fatalf("expected notes.txt to remain untouched, stat error: %v", err)
	}
}

func TestIsLogFileNameMatchesJSONL(t *testing.T) {
	for _, name := range []string{"console.jsonl", "console-2026-11-28T00-00-00.000.jsonl", "console.jsonl.gz", "main.log", "error-1.log.gz"} {
		if !isLogFileName(name) {
			t.Errorf("isLogFileName(%q) = false, want true", name)
		}
	}
	for _, name := range []string{"notes.txt", "usage-history.sqlite", "console.json", "", "  "} {
		if isLogFileName(name) {
			t.Errorf("isLogFileName(%q) = true, want false", name)
		}
	}
}
