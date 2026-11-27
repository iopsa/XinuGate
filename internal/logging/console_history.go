package logging

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/MoeForge/moego/json"
)

// Console history reading.
//
// ReadConsoleHistory serves the Console page's file-backed history: newest
// entries first across the active console.jsonl file and its rotated
// siblings. Pagination uses an opaque cursor that records a byte offset
// inside one history file, so a page never re-reads or skips lines even
// while the active file keeps growing. A cursor whose file was rotated away
// or truncated is stale and reported as ErrConsoleHistoryStale (HTTP 410).

// ConsoleHistoryQuery filters one history page.
type ConsoleHistoryQuery struct {
	// LevelThreshold is "" or "all" for no filtering, otherwise one of
	// debug, info, warn, error. The threshold keeps that level and above.
	LevelThreshold string
	// Since, when non-zero, keeps only entries at or after this time.
	Since time.Time
	// Component keeps only entries whose component contains this substring
	// (case-insensitive). Empty matches everything.
	Component string
	// Limit is the maximum number of entries to return.
	Limit int
	// Cursor is an opaque value from a previous page, or empty for the
	// newest page.
	Cursor string
}

// ConsoleHistoryPage is one page of history, oldest entry first so the
// terminal can append it naturally.
type ConsoleHistoryPage struct {
	Entries    []ConsoleJSONLEntry `json:"entries"`
	NextCursor string              `json:"nextCursor,omitempty"`
	Truncated  bool                `json:"truncated"`
}

// ErrConsoleHistoryEmpty reports that no JSONL history file exists yet.
var ErrConsoleHistoryEmpty = errors.New("no console history file found")

// ErrConsoleHistoryCursor marks a malformed page cursor. Callers map it to
// HTTP 400.
var ErrConsoleHistoryCursor = errors.New("invalid console history cursor")

// consoleHistoryCursor is the decoded form of an opaque page cursor.
type consoleHistoryCursor struct {
	File   string `json:"f"`
	Offset int64  `json:"o"`
	Size   int64  `json:"s"`
}

func encodeConsoleHistoryCursor(file string, offset, size int64) string {
	raw, err := json.Marshal(consoleHistoryCursor{File: file, Offset: offset, Size: size})
	if err != nil {
		return ""
	}
	return base64.RawURLEncoding.EncodeToString(raw)
}

func decodeConsoleHistoryCursor(cursor string) (consoleHistoryCursor, error) {
	var out consoleHistoryCursor
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimSpace(cursor))
	if err != nil {
		return out, fmt.Errorf("%w: invalid encoding", ErrConsoleHistoryCursor)
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return out, fmt.Errorf("%w: invalid payload", ErrConsoleHistoryCursor)
	}
	if strings.TrimSpace(out.File) == "" || out.Offset < 0 || out.Size < out.Offset {
		return out, fmt.Errorf("%w: invalid fields", ErrConsoleHistoryCursor)
	}
	return out, nil
}

var consoleLevelRank = map[string]int{
	"debug": 0,
	"info":  1,
	"warn":  2,
	"error": 3,
}

func consoleHistoryLevelPass(level, threshold string) bool {
	if threshold == "" || threshold == "all" {
		return true
	}
	entryRank, ok := consoleLevelRank[strings.ToLower(strings.TrimSpace(level))]
	if !ok {
		return true
	}
	thresholdRank, ok := consoleLevelRank[threshold]
	if !ok {
		return true
	}
	return entryRank >= thresholdRank
}

func consoleHistoryEntryPass(entry ConsoleJSONLEntry, q ConsoleHistoryQuery) bool {
	if !consoleHistoryLevelPass(entry.Level, q.LevelThreshold) {
		return false
	}
	if q.Component != "" && !strings.Contains(strings.ToLower(entry.Component), strings.ToLower(q.Component)) {
		return false
	}
	if !q.Since.IsZero() {
		if t := ConsoleEntryTime(entry); t.IsZero() || t.Before(q.Since) {
			return false
		}
	}
	return true
}

// ReadConsoleHistory reads one page of JSONL history from logDir.
func ReadConsoleHistory(logDir string, q ConsoleHistoryQuery) (ConsoleHistoryPage, error) {
	if q.Limit <= 0 {
		q.Limit = 500
	}
	files, err := consoleJSONLHistoryFiles(logDir)
	if err != nil {
		if os.IsNotExist(err) {
			return ConsoleHistoryPage{}, ErrConsoleHistoryEmpty
		}
		return ConsoleHistoryPage{}, err
	}
	if len(files) == 0 {
		return ConsoleHistoryPage{}, ErrConsoleHistoryEmpty
	}

	startFile := ""
	var startOffset int64 = -1
	if strings.TrimSpace(q.Cursor) != "" {
		cursor, err := decodeConsoleHistoryCursor(q.Cursor)
		if err != nil {
			return ConsoleHistoryPage{}, err
		}
		startFile = cursor.File
		startOffset = cursor.Offset
		found := false
		for _, f := range files {
			if filepath.Base(f) == cursor.File {
				found = true
				info, errStat := os.Stat(f)
				if errStat != nil {
					return ConsoleHistoryPage{}, ErrConsoleHistoryStale
				}
				if info.Size() < cursor.Offset {
					return ConsoleHistoryPage{}, ErrConsoleHistoryStale
				}
				break
			}
		}
		if !found {
			return ConsoleHistoryPage{}, ErrConsoleHistoryStale
		}
	}

	// Collect newest first, then reverse into chronological order.
	collected := make([]ConsoleJSONLEntry, 0, q.Limit)
	var nextCursor string
	truncated := false
	started := startFile == ""

	for _, file := range files {
		if !started {
			if filepath.Base(file) != startFile {
				continue
			}
			started = true
		}
		end := startOffset
		if filepath.Base(file) != startFile {
			end = -1
		}
		stopOffset, exhausted, err := readJSONLReverse(file, end, func(line []byte, lineStart int64) bool {
			line = bytes.TrimRight(line, "\r\n")
			if len(bytes.TrimSpace(line)) == 0 {
				return true
			}
			var entry ConsoleJSONLEntry
			if err := json.Unmarshal(line, &entry); err != nil {
				return true
			}
			if !consoleHistoryEntryPass(entry, q) {
				return true
			}
			collected = append(collected, entry)
			if len(collected) >= q.Limit {
				nextCursor = encodeConsoleHistoryCursor(filepath.Base(file), lineStart, fileSizeOf(file))
				return false
			}
			return true
		})
		if err != nil {
			if os.IsNotExist(err) {
				return ConsoleHistoryPage{}, ErrConsoleHistoryStale
			}
			return ConsoleHistoryPage{}, err
		}
		_ = stopOffset
		if len(collected) >= q.Limit {
			truncated = true
			break
		}
		if !exhausted {
			// The reader stopped early only when the page is full.
			truncated = true
			break
		}
	}

	// Reverse into chronological order.
	for i, j := 0, len(collected)-1; i < j; i, j = i+1, j-1 {
		collected[i], collected[j] = collected[j], collected[i]
	}
	return ConsoleHistoryPage{Entries: collected, NextCursor: nextCursor, Truncated: truncated}, nil
}

func fileSizeOf(path string) int64 {
	info, err := os.Stat(path)
	if err != nil {
		return 0
	}
	return info.Size()
}

// readJSONLReverse scans a file backwards from endOffset (or EOF when
// endOffset < 0), calling fn for each complete line, newest first. fn
// receives the line bytes and the byte offset where the line starts.
// Returning false stops the scan. It reports the offset where scanning
// stopped and whether the whole region down to offset 0 was consumed.
func readJSONLReverse(path string, endOffset int64, fn func(line []byte, lineStart int64) bool) (stopOffset int64, exhausted bool, err error) {
	f, err := os.Open(path)
	if err != nil {
		return 0, false, err
	}
	defer func() {
		_ = f.Close()
	}()
	info, err := f.Stat()
	if err != nil {
		return 0, false, err
	}
	end := info.Size()
	if endOffset >= 0 {
		if endOffset > info.Size() {
			return 0, false, ErrConsoleHistoryStale
		}
		end = endOffset
	}

	const chunkSize = 64 * 1024
	var carry []byte
	pos := end
	for pos > 0 {
		readSize := int64(chunkSize)
		if pos < readSize {
			readSize = pos
		}
		start := pos - readSize
		buf := make([]byte, readSize)
		if _, err := f.ReadAt(buf, start); err != nil && !errors.Is(err, io.EOF) {
			return start, false, err
		}
		pos = start
		// Prepend the carried tail (bytes after the last newline seen).
		chunk := append(buf, carry...)
		// Split chunk into lines from the end.
		for {
			idx := bytes.LastIndexByte(chunk, '\n')
			if idx < 0 {
				carry = chunk
				break
			}
			line := chunk[idx+1:]
			lineStart := start + int64(idx) + 1
			chunk = chunk[:idx]
			if len(line) == 0 && lineStart == end {
				// Trailing newline at the scan boundary: not a line.
				continue
			}
			if !fn(line, lineStart) {
				return lineStart, false, nil
			}
		}
	}
	if len(carry) > 0 {
		// The first line of the file has no leading newline.
		if !fn(carry, 0) {
			return 0, false, nil
		}
	}
	return 0, true, nil
}

// ClearConsoleJSONL truncates the active JSONL history file and removes its
// rotated siblings. It never touches main.log.
func ClearConsoleJSONL(logDir string) {
	if strings.TrimSpace(logDir) == "" {
		return
	}
	active := filepath.Join(logDir, consoleJSONLFileName)
	_ = os.Truncate(active, 0)
	names, err := readLogDirEntries(logDir)
	if err != nil {
		return
	}
	for _, name := range names {
		if strings.HasPrefix(name, consoleJSONLFileName+".") {
			_ = os.Remove(filepath.Join(logDir, name))
		}
	}
}
