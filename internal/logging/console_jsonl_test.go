package logging

import (
	"bufio"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/MoeForge/moego/json"
	log "github.com/sirupsen/logrus"
)

func TestComponentFromCaller(t *testing.T) {
	cases := map[string]string{
		"usage_helpers.go:123": "usage_helpers",
		"server.go:45":         "server",
		"":                     "general",
		"weird":                "weird",
		"a/b/c.go:1":           "c",
	}
	for in, want := range cases {
		if got := ComponentFromCaller(in); got != want {
			t.Fatalf("ComponentFromCaller(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestConsoleJSONLWriterRoundTrip(t *testing.T) {
	dir := t.TempDir()
	// ReportCaller must be on for the hook to see a caller (production sets
	// this in SetupBaseLogger).
	SetupBaseLogger()
	startConsoleJSONLWriterLocked(dir)
	t.Cleanup(stopConsoleJSONLWriterLocked)

	// Entries flow through the same hook the server uses.
	RegisterConsoleLogHook()
	log.WithField("request_id", "req-abc-123").Info("hello jsonl")
	log.WithField("request_id", "req-abc-123").WithField("provider", "nous").Error("boom jsonl")

	stopConsoleJSONLWriterLocked()

	path := filepath.Join(dir, consoleJSONLFileName)
	f, err := os.Open(path)
	if err != nil {
		t.Fatalf("open %s: %v", path, err)
	}
	defer f.Close()

	var entries []ConsoleJSONLEntry
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 1024*1024), 1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var entry ConsoleJSONLEntry
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			t.Fatalf("unmarshal %q: %v", line, err)
		}
		entries = append(entries, entry)
	}
	if err := scanner.Err(); err != nil {
		t.Fatalf("scan: %v", err)
	}

	var hello, boom *ConsoleJSONLEntry
	for i := range entries {
		switch {
		case strings.Contains(entries[i].Message, "hello jsonl"):
			hello = &entries[i]
		case strings.Contains(entries[i].Message, "boom jsonl"):
			boom = &entries[i]
		}
	}
	if hello == nil || boom == nil {
		t.Fatalf("expected both test lines in %s, got %d entries", path, len(entries))
	}
	if hello.Level != "info" || hello.CorrelationID != "req-abc-123" {
		t.Fatalf("hello entry = %+v", hello)
	}
	if boom.Level != "error" {
		t.Fatalf("boom entry = %+v", boom)
	}
	// Component is the emitting file stem, never an invented Omniroute name.
	if hello.Component == "" || hello.Component == "general" {
		t.Fatalf("hello component = %q, want the emitting file stem", hello.Component)
	}
	if _, err := time.Parse(time.RFC3339Nano, hello.Timestamp); err != nil {
		t.Fatalf("timestamp %q is not RFC3339Nano: %v", hello.Timestamp, err)
	}
}

func writeConsoleJSONLFile(t *testing.T, dir string, entries []ConsoleJSONLEntry) string {
	t.Helper()
	path := filepath.Join(dir, consoleJSONLFileName)
	f, err := os.Create(path)
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	defer f.Close()
	for _, entry := range entries {
		data, err := json.Marshal(entry)
		if err != nil {
			t.Fatalf("marshal: %v", err)
		}
		if _, err := f.Write(append(data, '\n')); err != nil {
			t.Fatalf("write: %v", err)
		}
	}
	return path
}

func consoleTestEntries(base time.Time) []ConsoleJSONLEntry {
	var entries []ConsoleJSONLEntry
	for i := 0; i < 10; i++ {
		level := "info"
		if i%3 == 0 {
			level = "error"
		}
		component := "usage_helpers"
		if i%2 == 0 {
			component = "server"
		}
		entries = append(entries, ConsoleJSONLEntry{
			Timestamp:     base.Add(time.Duration(i) * time.Minute).UTC().Format(time.RFC3339Nano),
			Level:         level,
			Component:     component,
			Message:       "line " + strings.Repeat("x", i),
			CorrelationID: "req-" + string(rune('a'+i)),
		})
	}
	return entries
}

func TestReadConsoleHistoryPaging(t *testing.T) {
	dir := t.TempDir()
	base := time.Now().Add(-30 * time.Minute)
	writeConsoleJSONLFile(t, dir, consoleTestEntries(base))

	// Page 1: newest 4, chronological inside the page.
	page1, err := ReadConsoleHistory(dir, ConsoleHistoryQuery{Limit: 4})
	if err != nil {
		t.Fatalf("page1: %v", err)
	}
	if len(page1.Entries) != 4 || !page1.Truncated || page1.NextCursor == "" {
		t.Fatalf("page1 = %+v", page1)
	}
	if page1.Entries[0].Message != "line xxxxxx" || page1.Entries[3].Message != "line xxxxxxxxx" {
		t.Fatalf("page1 order wrong: %+v", page1.Entries)
	}

	// Page 2 continues where page 1 stopped: no duplicates, no gaps.
	page2, err := ReadConsoleHistory(dir, ConsoleHistoryQuery{Limit: 4, Cursor: page1.NextCursor})
	if err != nil {
		t.Fatalf("page2: %v", err)
	}
	if len(page2.Entries) != 4 {
		t.Fatalf("page2 len = %d", len(page2.Entries))
	}
	seen := map[string]bool{}
	for _, e := range append(page1.Entries, page2.Entries...) {
		if seen[e.Message] {
			t.Fatalf("duplicate entry %q across pages", e.Message)
		}
		seen[e.Message] = true
	}

	// Page 3: the last 2.
	page3, err := ReadConsoleHistory(dir, ConsoleHistoryQuery{Limit: 4, Cursor: page2.NextCursor})
	if err != nil {
		t.Fatalf("page3: %v", err)
	}
	if len(page3.Entries) != 2 || page3.Truncated || page3.NextCursor != "" {
		t.Fatalf("page3 = %+v", page3)
	}
	if len(seen) != 8 {
		t.Fatalf("total unique after 2 pages = %d, want 8", len(seen))
	}
	for _, e := range page3.Entries {
		if seen[e.Message] {
			t.Fatalf("duplicate entry %q on page 3", e.Message)
		}
	}
}

func TestReadConsoleHistoryFilters(t *testing.T) {
	dir := t.TempDir()
	base := time.Now().Add(-30 * time.Minute)
	writeConsoleJSONLFile(t, dir, consoleTestEntries(base))

	// Level threshold error keeps only error rows (i = 0, 3, 6, 9).
	page, err := ReadConsoleHistory(dir, ConsoleHistoryQuery{Limit: 100, LevelThreshold: "error"})
	if err != nil {
		t.Fatalf("level filter: %v", err)
	}
	if len(page.Entries) != 4 {
		t.Fatalf("error rows = %d, want 4", len(page.Entries))
	}

	// Component substring.
	page, err = ReadConsoleHistory(dir, ConsoleHistoryQuery{Limit: 100, Component: "server"})
	if err != nil {
		t.Fatalf("component filter: %v", err)
	}
	if len(page.Entries) != 5 {
		t.Fatalf("server rows = %d, want 5", len(page.Entries))
	}

	// Range: entries span base..base+9m (21-30m ago). Since=now-25m30s keeps
	// the last 5 (i = 5..9) with 30s of margin on both sides of the cut.
	page, err = ReadConsoleHistory(dir, ConsoleHistoryQuery{Limit: 100, Since: time.Now().Add(-25*time.Minute - 30*time.Second)})
	if err != nil {
		t.Fatalf("range filter: %v", err)
	}
	if len(page.Entries) != 5 {
		t.Fatalf("range rows = %d, want 5", len(page.Entries))
	}
}

func TestReadConsoleHistoryStaleAndInvalidCursor(t *testing.T) {
	dir := t.TempDir()
	base := time.Now().Add(-30 * time.Minute)
	path := writeConsoleJSONLFile(t, dir, consoleTestEntries(base))

	page, err := ReadConsoleHistory(dir, ConsoleHistoryQuery{Limit: 4})
	if err != nil {
		t.Fatalf("page1: %v", err)
	}
	if page.NextCursor == "" {
		t.Fatal("expected a cursor")
	}

	// Truncate the file: the cursor must go stale (410), not silently replay.
	if err := os.Truncate(path, 0); err != nil {
		t.Fatalf("truncate: %v", err)
	}
	_, err = ReadConsoleHistory(dir, ConsoleHistoryQuery{Limit: 4, Cursor: page.NextCursor})
	if !errors.Is(err, ErrConsoleHistoryStale) {
		t.Fatalf("truncated cursor err = %v, want ErrConsoleHistoryStale", err)
	}

	// Garbage cursor is a client error, not stale.
	_, err = ReadConsoleHistory(dir, ConsoleHistoryQuery{Limit: 4, Cursor: "not-a-cursor!!!"})
	if !errors.Is(err, ErrConsoleHistoryCursor) {
		t.Fatalf("garbage cursor err = %v, want ErrConsoleHistoryCursor", err)
	}

	// No file at all.
	_, err = ReadConsoleHistory(t.TempDir(), ConsoleHistoryQuery{Limit: 4})
	if !errors.Is(err, ErrConsoleHistoryEmpty) {
		t.Fatalf("missing dir err = %v, want ErrConsoleHistoryEmpty", err)
	}
}
