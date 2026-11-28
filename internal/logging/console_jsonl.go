package logging

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/MoeForge/moego/json"
	log "github.com/sirupsen/logrus"
	"gopkg.in/natefinch/lumberjack.v2"
)

// Console JSON-lines file.
//
// Every logrus entry the console hook captures is also appended, as one JSON
// object per line, to <logDir>/console.jsonl. The file is the durable history
// behind the Console page: the in-memory ring buffer only survives a restart,
// the JSONL file does not.
//
// Retention mirrors the main log file: 50 MB per file, 20 rotated files,
// 7 days. The writer runs on its own goroutine with a bounded queue so a
// slow disk can never stall the request path; when the queue is full the
// oldest queued line is dropped and the drop is counted. Drops and disk
// write errors are surfaced two ways (P1-24): a throttled WARN on the main
// log (at most one per minute, emitted from the writer goroutine -- never
// from the enqueue path, where logging would re-enter the console hook)
// and the ConsoleJSONLStats counters the management API returns.

const (
	// consoleJSONLReportInterval bounds the throttled drop/write-error WARN
	// on the main log: at most one line per minute while losses continue.
	consoleJSONLReportInterval = time.Minute
	// consoleJSONLFileName is the active JSON-lines history file.
	consoleJSONLFileName = "console.jsonl"
	// consoleJSONLMaxSizeMB bounds one JSONL file, matching main.log.
	consoleJSONLMaxSizeMB = 50
	// consoleJSONLMaxBackups bounds rotated JSONL files, matching main.log.
	consoleJSONLMaxBackups = 20
	// consoleJSONLMaxAgeDays bounds rotated JSONL files, matching main.log.
	consoleJSONLMaxAgeDays = 7
	// consoleJSONLQueueCap bounds queued lines waiting for the disk writer.
	consoleJSONLQueueCap = 4096
	// consoleJSONLBatchMax bounds lines written in a single disk write.
	consoleJSONLBatchMax = 128
)

// ConsoleJSONLEntry is one structured console log line as stored in
// console.jsonl and served to the Console page.
type ConsoleJSONLEntry struct {
	// Timestamp is RFC3339Nano in UTC.
	Timestamp string `json:"timestamp"`
	// Level is one of debug, info, warn, error.
	Level string `json:"level"`
	// Component is the XinuGate source file that emitted the line, without
	// directory, extension or line number (e.g. "usage_helpers"). It is
	// deliberately XinuGate vocabulary: no Omniroute component names are
	// invented here.
	Component string `json:"component"`
	// Message is the rendered message including structured fields.
	Message string `json:"message"`
	// CorrelationID is the full inbound request ID when the line belongs to
	// a request, empty otherwise.
	CorrelationID string `json:"correlationId,omitempty"`
	// Caller is the source location as reported by logrus, e.g.
	// "usage_helpers.go:123".
	Caller string `json:"caller,omitempty"`
}

// ComponentFromCaller derives the component name from a logrus caller string
// such as "usage_helpers.go:123". Unknown callers map to "general".
func ComponentFromCaller(caller string) string {
	caller = strings.TrimSpace(caller)
	if caller == "" {
		return "general"
	}
	base := filepath.Base(caller)
	if i := strings.LastIndexByte(base, ':'); i >= 0 {
		base = base[:i]
	}
	base = strings.TrimSuffix(base, ".go")
	base = strings.TrimSpace(base)
	if base == "" {
		return "general"
	}
	return base
}

type consoleJSONLWriter struct {
	mu     sync.Mutex
	file   *lumberjack.Logger
	queue  chan []byte
	closed bool
	exited chan struct{}
	drops  uint64
	// writeErrors counts failed disk writes in run/flush.
	writeErrors uint64
	// lastReport bounds the throttled WARN; lastReported* are the counts
	// the last WARN already covered.
	lastReport         time.Time
	lastReportedDrops  uint64
	lastReportedErrors uint64
}

var (
	consoleJSONLWriterMu sync.Mutex
	consoleJSONL         *consoleJSONLWriter
)

// enqueueConsoleJSONL appends one entry to the JSONL history file without
// blocking the caller. It is a no-op when the writer is not running (for
// example before log output is configured, or when logging to file is off).
func enqueueConsoleJSONL(entry ConsoleJSONLEntry) {
	data, err := json.Marshal(entry)
	if err != nil {
		return
	}
	data = append(data, '\n')

	consoleJSONLWriterMu.Lock()
	w := consoleJSONL
	consoleJSONLWriterMu.Unlock()
	if w == nil {
		return
	}

	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed {
		return
	}
	select {
	case w.queue <- data:
	default:
		w.drops++
	}
}

// startConsoleJSONLWriterLocked starts (or restarts) the JSONL writer for the
// given log directory. Callers hold writerMu from global_logger.go.
func startConsoleJSONLWriterLocked(logDir string) {
	stopConsoleJSONLWriterLocked()
	if strings.TrimSpace(logDir) == "" {
		return
	}
	w := &consoleJSONLWriter{
		file: &lumberjack.Logger{
			Filename:   filepath.Join(logDir, consoleJSONLFileName),
			MaxSize:    consoleJSONLMaxSizeMB,
			MaxBackups: consoleJSONLMaxBackups,
			MaxAge:     consoleJSONLMaxAgeDays,
			Compress:   false,
		},
		queue:  make(chan []byte, consoleJSONLQueueCap),
		exited: make(chan struct{}),
	}
	consoleJSONLWriterMu.Lock()
	consoleJSONL = w
	consoleJSONLWriterMu.Unlock()
	go w.run()
}

// stopConsoleJSONLWriterLocked stops the JSONL writer and flushes queued
// lines. Callers hold writerMu from global_logger.go.
func stopConsoleJSONLWriterLocked() {
	consoleJSONLWriterMu.Lock()
	w := consoleJSONL
	consoleJSONL = nil
	consoleJSONLWriterMu.Unlock()
	if w == nil {
		return
	}
	w.mu.Lock()
	if !w.closed {
		w.closed = true
		close(w.queue)
	}
	w.mu.Unlock()
	<-w.exited
	if w.file != nil {
		_ = w.file.Close()
	}
}

func (w *consoleJSONLWriter) run() {
	defer close(w.exited)
	batch := make([][]byte, 0, consoleJSONLBatchMax)
	flush := func() {
		if len(batch) == 0 {
			return
		}
		var buf []byte
		for _, line := range batch {
			buf = append(buf, line...)
		}
		if w.file != nil {
			if _, err := w.file.Write(buf); err != nil {
				w.mu.Lock()
				w.writeErrors++
				w.mu.Unlock()
			}
		}
		batch = batch[:0]
		w.maybeReportLosses()
	}
	for line := range w.queue {
		batch = append(batch, line)
		// Drain whatever is already queued so one disk write covers a burst.
		drained := false
		for len(batch) < consoleJSONLBatchMax && !drained {
			select {
			case next, ok := <-w.queue:
				if !ok {
					flush()
					return
				}
				batch = append(batch, next)
			default:
				drained = true
			}
		}
		flush()
	}
}

// ConsoleJSONLDropped returns how many history lines were dropped because
// the writer queue was full.
func ConsoleJSONLDropped() uint64 {
	dropped, _, _ := ConsoleJSONLStats()
	return dropped
}

// ConsoleJSONLStats returns the writer loss counters (P1-24): lines dropped
// because the queue was full, failed disk writes, and lines currently
// queued. All three are visible to the Console page via GET /console-logs,
// so a silent loss is no longer invisible.
func ConsoleJSONLStats() (dropped, writeErrors uint64, queued int) {
	consoleJSONLWriterMu.Lock()
	w := consoleJSONL
	consoleJSONLWriterMu.Unlock()
	if w == nil {
		return 0, 0, 0
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.drops, w.writeErrors, len(w.queue)
}

// maybeReportLosses logs one throttled WARN on the main log when drops or
// write errors grew since the last report. It runs on the writer goroutine
// only: logging from the enqueue path would re-enter the console hook, but
// a logrus call here just enqueues one more line (dropped, and counted,
// when the queue is full) and cannot recurse.
func (w *consoleJSONLWriter) maybeReportLosses() {
	w.mu.Lock()
	drops, writeErrors := w.drops, w.writeErrors
	changed := drops != w.lastReportedDrops || writeErrors != w.lastReportedErrors
	due := w.lastReport.IsZero() || time.Since(w.lastReport) >= consoleJSONLReportInterval
	if !changed || !due {
		w.mu.Unlock()
		return
	}
	w.lastReport = time.Now()
	w.lastReportedDrops = drops
	w.lastReportedErrors = writeErrors
	w.mu.Unlock()
	log.WithField("dropped_lines", drops).WithField("write_errors", writeErrors).Warn("logging: console.jsonl lost history lines (queue full or disk write failed)")
}

// consoleJSONLHistoryFiles lists the JSONL history files in logDir, newest
// first: the active file, then rotated files by modification time.
func consoleJSONLHistoryFiles(logDir string) ([]string, error) {
	entries, err := readLogDirEntries(logDir)
	if err != nil {
		return nil, err
	}
	var files []string
	for _, name := range entries {
		if name == consoleJSONLFileName || strings.HasPrefix(name, consoleJSONLFileName+".") {
			files = append(files, filepath.Join(logDir, name))
		}
	}
	// Newest first by modification time; the active file sorts first on ties
	// because it is the only one still being appended to.
	sortConsoleHistoryFiles(files)
	return files, nil
}

func sortConsoleHistoryFiles(files []string) {
	for i := 1; i < len(files); i++ {
		for j := i; j > 0; j-- {
			if consoleHistoryFileLess(files[j], files[j-1]) {
				files[j], files[j-1] = files[j-1], files[j]
			} else {
				break
			}
		}
	}
}

// consoleHistoryFileLess orders history files newest first. The active file
// (exact name) always wins; otherwise newer modification time wins.
func consoleHistoryFileLess(a, b string) bool {
	aBase := filepath.Base(a)
	bBase := filepath.Base(b)
	if aBase == consoleJSONLFileName && bBase != consoleJSONLFileName {
		return true
	}
	if bBase == consoleJSONLFileName && aBase != consoleJSONLFileName {
		return false
	}
	aInfo, aErr := os.Stat(a)
	bInfo, bErr := os.Stat(b)
	if aErr != nil || bErr != nil {
		return aBase > bBase
	}
	return aInfo.ModTime().After(bInfo.ModTime())
}

// readLogDirEntries lists plain file names in a directory.
func readLogDirEntries(logDir string) ([]string, error) {
	entries, err := os.ReadDir(logDir)
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		names = append(names, e.Name())
	}
	return names, nil
}

// ErrConsoleHistoryStale marks a cursor that no longer points at readable
// history (file rotated away or truncated). Callers map it to HTTP 410.
var ErrConsoleHistoryStale = errors.New("console history changed since cursor was issued")

// timeFormat helper kept local so history parsing stays in this file.
func ConsoleEntryTime(entry ConsoleJSONLEntry) time.Time {
	t, err := time.Parse(time.RFC3339Nano, entry.Timestamp)
	if err != nil {
		return time.Time{}
	}
	return t
}
