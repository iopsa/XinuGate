package usagehistory

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"hash/fnv"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/MoeForge/moego/base64"
	"github.com/MoeForge/moego/json"
	"github.com/google/uuid"
	log "github.com/sirupsen/logrus"
)

// Request logs: one durable row per upstream attempt.
//
// The usage plugin (see plugin.go) receives every completed request as a
// coreusage.Record, but that record alone cannot fill a request-log row: it
// has no client status, no handler-start time and no request/response bodies.
// So each record first lands in a pending registry keyed by TraceID (the
// inbound request ID, stable across retries; RequestID is per attempt), and
// the gateway middleware finalizes it when the response is written — the
// only point that knows the true client status (see
// ResponseWriterWrapper.Finalize). Rows reach SQLite on the same 30s flush
// cycle as the usage rollup, so the hot path never waits on SQLite.
//
// Retention is 365 days for rows and 30 days for artifact files, purged in
// batches of 10,000 rows per flush. Artifacts
// live as files next to usage-history.sqlite, under request-artifacts/.

const (
	// requestLogRetentionDays bounds how long request rows are kept.
	requestLogRetentionDays = 365
	// requestLogArtifactRetentionDays bounds how long artifact files are
	// kept. Artifacts expire sooner than rows: a row stays readable
	// (detail_state "missing") after its artifact is gone.
	requestLogArtifactRetentionDays = 30
	// requestLogPendingMaxAge bounds how long an unfinalized row may wait
	// for its middleware finalization before the sweeper completes it from
	// the usage record alone (client status falls back to Fail.StatusCode).
	requestLogPendingMaxAge = 5 * time.Minute
	// requestLogPendingMax caps pending rows; beyond it the oldest trace is
	// dropped (logged, never fatal).
	requestLogPendingMax = 10000
	// requestLogPurgeBatch bounds one purge DELETE.
	requestLogPurgeBatch = 10000
	// requestLogArtifactDirName is the artifact directory next to the store file.
	requestLogArtifactDirName = "request-artifacts"
)

// ErrRequestLogCursor marks a malformed list cursor (400, not 500).
var ErrRequestLogCursor = errors.New("invalid request-log cursor")

// RequestLog is one stored attempt. Columns follow Omniroute's call_logs
// reduced to what XinuGate can actually fill; fields that cannot be built
// (combo, cache_source, protocol translation, semantic-cache cost, encrypted
// reasoning) are omitted entirely rather than stored empty.
type RequestLog struct {
	ID        string `json:"id"`
	Timestamp int64  `json:"timestamp"` // Unix milliseconds (UTC).
	Method    string `json:"method"`
	Path      string `json:"path"`
	Status    int    `json:"status"`
	Model     string `json:"model"`
	// RequestedModel is the model the client asked for (alias preserved).
	RequestedModel string `json:"requested_model"`
	Provider       string `json:"provider"`
	// Account is the display name resolved for AuthID at read time; the
	// stored value is the AuthID itself when no name was known.
	Account       string `json:"account"`
	AuthID        string `json:"auth_id"`
	ConnectionID  string `json:"connection_id"`
	DurationMS    int64  `json:"duration_ms"`
	TokensIn      int64  `json:"tokens_in"`
	TokensOut     int64  `json:"tokens_out"`
	CacheRead     int64  `json:"cache_read"`
	CacheCreation int64  `json:"cache_creation"`
	Reasoning     int64  `json:"reasoning_tokens"`
	TTFTMS        int64  `json:"ttft_ms"`
	QueueWaitMS   int64  `json:"queue_wait_ms"`
	APIKeyID      string `json:"api_key_id"`
	APIKeyName    string `json:"api_key_name"`
	// CorrelationID is the TraceID: the inbound request ID shared by all
	// attempts (retries) of one client request.
	CorrelationID    string `json:"correlation_id"`
	ErrorSummary     string `json:"error_summary"`
	ErrorType        string `json:"error_type"`
	DetailState      string `json:"detail_state"` // pending/ready/missing/corrupt/none
	ArtifactRelpath  string `json:"artifact_relpath"`
	ArtifactSize     int64  `json:"artifact_size"`
	ArtifactChecksum string `json:"artifact_checksum"` // FNV-1a 32-bit, 8 hex digits
	HasRequestBody   bool   `json:"has_request_body"`
	HasResponseBody  bool   `json:"has_response_body"`
	// HasPipelineDetails is always false: XinuGate has no Omniroute-style
	// pipeline stages to record.
	HasPipelineDetails bool   `json:"has_pipeline_details"`
	RequestSummary     string `json:"request_summary"`
	ReasoningEffort    string `json:"reasoning_effort_requested"`
	ResponseModel      string `json:"response_model"`
	UsageProvenance    string `json:"usage_provenance"`
	UsageEvidence      string `json:"usage_evidence"`
	CacheTierStatus    string `json:"cache_creation_tier_status"`
	TTFTProvenance     string `json:"ttft_provenance"` // client | upstream

	// Internal fields, never serialized.
	publishedAt  time.Time `json:"-"`
	requestedAt  time.Time `json:"-"`
	handlerStart time.Time `json:"-"`
	latencyMS    int64     `json:"-"`
	failStatus   int       `json:"-"`
	failBody     string    `json:"-"`
	failCode     string    `json:"-"`
	failed       bool      `json:"-"`
}

const requestLogSchema = `
CREATE TABLE IF NOT EXISTS request_logs (
	id TEXT NOT NULL PRIMARY KEY,
	timestamp INTEGER NOT NULL,
	method TEXT NOT NULL DEFAULT '',
	path TEXT NOT NULL DEFAULT '',
	status INTEGER NOT NULL DEFAULT 0,
	model TEXT NOT NULL DEFAULT '',
	requested_model TEXT NOT NULL DEFAULT '',
	provider TEXT NOT NULL DEFAULT '',
	account TEXT NOT NULL DEFAULT '',
	auth_id TEXT NOT NULL DEFAULT '',
	connection_id TEXT NOT NULL DEFAULT '',
	duration_ms INTEGER NOT NULL DEFAULT 0,
	tokens_in INTEGER NOT NULL DEFAULT 0,
	tokens_out INTEGER NOT NULL DEFAULT 0,
	cache_read INTEGER NOT NULL DEFAULT 0,
	cache_creation INTEGER NOT NULL DEFAULT 0,
	reasoning_tokens INTEGER NOT NULL DEFAULT 0,
	ttft_ms INTEGER NOT NULL DEFAULT 0,
	queue_wait_ms INTEGER NOT NULL DEFAULT 0,
	api_key_id TEXT NOT NULL DEFAULT '',
	api_key_name TEXT NOT NULL DEFAULT '',
	correlation_id TEXT NOT NULL DEFAULT '',
	error_summary TEXT NOT NULL DEFAULT '',
	error_type TEXT NOT NULL DEFAULT '',
	detail_state TEXT NOT NULL DEFAULT 'pending',
	artifact_relpath TEXT NOT NULL DEFAULT '',
	artifact_size INTEGER NOT NULL DEFAULT 0,
	artifact_checksum TEXT NOT NULL DEFAULT '',
	has_request_body INTEGER NOT NULL DEFAULT 0,
	has_response_body INTEGER NOT NULL DEFAULT 0,
	has_pipeline_details INTEGER NOT NULL DEFAULT 0,
	request_summary TEXT NOT NULL DEFAULT '',
	reasoning_effort_requested TEXT NOT NULL DEFAULT '',
	response_model TEXT NOT NULL DEFAULT '',
	usage_provenance TEXT NOT NULL DEFAULT '',
	usage_evidence TEXT NOT NULL DEFAULT '',
	cache_creation_tier_status TEXT NOT NULL DEFAULT '',
	ttft_provenance TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_request_logs_timestamp ON request_logs(timestamp);
CREATE INDEX IF NOT EXISTS idx_request_logs_provider ON request_logs(provider);
CREATE INDEX IF NOT EXISTS idx_request_logs_model ON request_logs(model);
CREATE INDEX IF NOT EXISTS idx_request_logs_status ON request_logs(status);
CREATE INDEX IF NOT EXISTS idx_request_logs_api_key_id ON request_logs(api_key_id);
CREATE INDEX IF NOT EXISTS idx_request_logs_correlation ON request_logs(correlation_id);
`

// requestLogState holds the pending registry and the flush queue. It is
// guarded by its own mutex so request-log work never contends with bucket
// aggregation (Store.mu).
//
// Ordering race: usage records reach HandleUsage through an async dispatcher
// (sdk/xinugate/usage.Manager), while the middleware Finalize runs at the
// end of the request path. Either may arrive first, so finalization info is
// retained in finalizedByTrace when its rows have not arrived yet, and
// AddRequestLogPending completes rows immediately when their finalization
// info is already waiting. Whichever side arrives second finishes the row.
type requestLogState struct {
	mu               sync.Mutex
	pendingByTrace   map[string][]*RequestLog
	finalizedByTrace map[string]RequestLogFinalize
	pendingCount     int
	flushQueue       []*RequestLog
	artifactDir      string
}

func (s *Store) requestLogState() *requestLogState {
	if s == nil {
		return nil
	}
	s.requestLogsMu.Lock()
	defer s.requestLogsMu.Unlock()
	if s.requestLogs == nil {
		s.requestLogs = &requestLogState{
			pendingByTrace:   make(map[string][]*RequestLog),
			finalizedByTrace: make(map[string]RequestLogFinalize),
		}
		if s.path != "" {
			s.requestLogs.artifactDir = filepath.Join(filepath.Dir(s.path), requestLogArtifactDirName)
		}
	}
	return s.requestLogs
}

// initRequestLogSchema creates the request_logs table. Called from
// initSqliteSchema so both NewStore and NewStoreWithDB get it.
func (s *Store) initRequestLogSchema() error {
	if s.sqliteDB == nil {
		return nil
	}
	_, err := s.sqliteDB.Exec(requestLogSchema)
	return err
}

// RequestLogArtifactDir returns the directory artifacts are written to, or
// "" when the store has no file path (in-memory / injected DB).
func (s *Store) RequestLogArtifactDir() string {
	st := s.requestLogState()
	if st == nil {
		return ""
	}
	st.mu.Lock()
	defer st.mu.Unlock()
	return st.artifactDir
}

// AddRequestLogPending registers a row built from a usage record. It stays
// pending until the gateway middleware finalizes it with the client status,
// or the flush sweeper completes it from the record alone. When the
// middleware already finalized this trace (its Finalize ran before the async
// usage dispatcher delivered the record), the row is completed immediately.
func (s *Store) AddRequestLogPending(entry *RequestLog) {
	if s == nil || entry == nil || entry.ID == "" {
		return
	}
	st := s.requestLogState()
	if st == nil {
		return
	}
	if entry.CorrelationID == "" {
		entry.CorrelationID = entry.ID
	}
	entry.DetailState = "pending"
	st.mu.Lock()
	defer st.mu.Unlock()
	for st.pendingCount >= requestLogPendingMax {
		// Drop the oldest trace to bound memory; the loss is logged.
		oldest := ""
		var oldestAt time.Time
		for trace, rows := range st.pendingByTrace {
			if len(rows) == 0 {
				continue
			}
			if oldest == "" || rows[0].publishedAt.Before(oldestAt) {
				oldest = trace
				oldestAt = rows[0].publishedAt
			}
		}
		if oldest == "" {
			break
		}
		st.pendingCount -= len(st.pendingByTrace[oldest])
		delete(st.pendingByTrace, oldest)
		log.Warnf("usagehistory: request-log pending registry full, dropped trace %s", oldest)
	}
	st.pendingByTrace[entry.CorrelationID] = append(st.pendingByTrace[entry.CorrelationID], entry)
	st.pendingCount++
	if fin, ok := st.finalizedByTrace[entry.CorrelationID]; ok {
		// Middleware finalization arrived first; complete the trace now.
		delete(st.finalizedByTrace, entry.CorrelationID)
		s.finalizePendingLocked(st, entry.CorrelationID, fin)
	}
}

// HasPendingRequestLogs reports whether any unfinalized rows exist for a trace.
func (s *Store) HasPendingRequestLogs(traceID string) bool {
	st := s.requestLogState()
	if st == nil || strings.TrimSpace(traceID) == "" {
		return false
	}
	st.mu.Lock()
	defer st.mu.Unlock()
	return len(st.pendingByTrace[traceID]) > 0
}

// RequestLogFinalize carries the facts only the response path knows.
// ArtifactInput holds the raw request/response bodies; the store builds the
// artifact file when the row arrives, because the row may land after
// Finalize (usage records arrive through an async dispatcher).
type RequestLogFinalize struct {
	Method string
	Path   string
	Status int
	// TTFTClientMS is milliseconds from handler start to the first chunk
	// written to the client; 0 keeps the upstream TTFT from the record.
	TTFTClientMS  int64
	ArtifactInput *RequestLogArtifactInput
	// notedAt records when the middleware stored this finalization while
	// its rows had not arrived yet; used by the sweeper to expire it.
	notedAt time.Time
}

// RequestLogArtifact describes a written artifact file.
type RequestLogArtifact struct {
	Relpath         string
	Size            int64
	Checksum        string
	HasRequestBody  bool
	HasResponseBody bool
}

// FinalizePendingRequestLogs completes every pending row for a trace with
// the client status and moves them to the flush queue. It returns how many
// rows were finalized. When no rows have arrived yet (the async usage
// dispatcher is still behind), the finalization is retained so
// AddRequestLogPending can complete the rows when they land.
func (s *Store) FinalizePendingRequestLogs(traceID string, fin RequestLogFinalize) int {
	st := s.requestLogState()
	if st == nil || strings.TrimSpace(traceID) == "" {
		return 0
	}
	st.mu.Lock()
	defer st.mu.Unlock()
	if _, ok := st.pendingByTrace[traceID]; !ok || len(st.pendingByTrace[traceID]) == 0 {
		if len(st.finalizedByTrace) < requestLogPendingMax {
			fin.notedAt = time.Now()
			st.finalizedByTrace[traceID] = fin
		} else {
			log.Warn("usagehistory: request-log finalization registry full, dropping finalization")
		}
		return 0
	}
	return s.finalizePendingLocked(st, traceID, fin)
}

// finalizePendingLocked pops the pending rows for a trace, applies the
// middleware finalization to each, builds their artifacts from the raw
// bodies, and moves them to the flush queue. Caller must hold st.mu.
func (s *Store) finalizePendingLocked(st *requestLogState, traceID string, fin RequestLogFinalize) int {
	rows := st.pendingByTrace[traceID]
	delete(st.pendingByTrace, traceID)
	st.pendingCount -= len(rows)
	for _, row := range rows {
		s.finalizeAndEnqueueRowLocked(st, row, fin, len(rows) == 1)
	}
	return len(rows)
}

// finalizeAndEnqueueRowLocked applies the middleware finalization to one
// row, builds its artifact from the raw bodies, and moves it to the flush
// queue. Caller must hold st.mu. Shared by the pending-row path and by
// RecordRejectedRequestLog (pre-routing rejections have no usage record,
// so they never pass through the pending registry).
func (s *Store) finalizeAndEnqueueRowLocked(st *requestLogState, row *RequestLog, fin RequestLogFinalize, singleAttempt bool) {
	finalizeRequestLogRow(row, fin, singleAttempt)
	if fin.ArtifactInput != nil {
		input := *fin.ArtifactInput
		input.Row = row
		if artifact, err := s.writeRequestLogArtifactLocked(st, input); err != nil {
			log.WithError(err).Warn("usagehistory: failed to write request-log artifact")
			row.DetailState = "missing"
		} else if artifact != nil {
			row.ArtifactRelpath = artifact.Relpath
			row.ArtifactSize = artifact.Size
			row.ArtifactChecksum = artifact.Checksum
			row.HasRequestBody = artifact.HasRequestBody
			row.HasResponseBody = artifact.HasResponseBody
			row.DetailState = "ready"
		} else {
			row.DetailState = "missing"
		}
	} else {
		row.DetailState = "missing"
	}
	st.flushQueue = append(st.flushQueue, row)
}

// RecordRejectedRequestLog records a pre-routing rejection (a 400 the
// gateway produced before any provider executed, e.g. model_not_found for
// an unroutable model) as a finalized request-log row.
//
// Such requests never produce a usage record, so the pending registry never
// sees them and the middleware finalization has nothing to complete. The
// caller must already have established that no upstream attempt ran for
// this trace (otherwise the usage record of that attempt would produce a
// second row for the same request). The row is marked with provenance
// "pre-routing-rejection" and error_type "model_not_found": the caller
// proved the response carries that code, and the generic classifier cannot
// derive it from the "unknown provider for model" message alone.
func (s *Store) RecordRejectedRequestLog(traceID string, fin RequestLogFinalize, model, errorSummary string, handlerStart time.Time) bool {
	if s == nil || strings.TrimSpace(traceID) == "" {
		return false
	}
	st := s.requestLogState()
	if st == nil {
		return false
	}
	now := time.Now()
	requestedAt := handlerStart
	if requestedAt.IsZero() {
		requestedAt = now
	}
	model = strings.TrimSpace(model)
	summary := "model_not_found"
	if model != "" {
		summary = model
	}
	row := &RequestLog{
		ID:              uuid.NewString(),
		Timestamp:       requestedAt.UnixMilli(),
		Model:           model,
		RequestedModel:  model,
		CorrelationID:   strings.TrimSpace(traceID),
		DetailState:     "pending",
		RequestSummary:  summary,
		UsageProvenance: "pre-routing-rejection",
		publishedAt:     now,
		requestedAt:     requestedAt,
		handlerStart:    handlerStart,
		failBody:        errorSummary,
		failCode:        "model_not_found",
		failed:          true,
	}
	if strings.TrimSpace(errorSummary) != "" {
		row.ErrorSummary = truncateRequestLogText(errorSummary, requestLogErrorSummaryMax)
	}
	st.mu.Lock()
	defer st.mu.Unlock()
	s.finalizeAndEnqueueRowLocked(st, row, fin, true)
	// The generic classifier cannot map "unknown provider for model" to
	// model_not_found; the middleware already proved the response code.
	row.ErrorType = "model_not_found"
	return true
}

// finalizeRequestLogRow fills the client-path facts into one pending row.
//
// Duration rule: for a single-attempt request, duration covers handler start
// to publish (queue + translation + executor), matching Omniroute's
// definition. For a retried request every attempt keeps its own executor
// latency instead, so rows do not all carry the full handler time; the
// queue + translation portion is preserved separately in queue_wait_ms.
func finalizeRequestLogRow(row *RequestLog, fin RequestLogFinalize, singleAttempt bool) {
	row.Method = fin.Method
	row.Path = fin.Path
	row.Status = fin.Status
	if !row.handlerStart.IsZero() && !row.requestedAt.IsZero() {
		// Queue + translation time: handler start to executor start.
		row.QueueWaitMS = row.requestedAt.Sub(row.handlerStart).Milliseconds()
		if row.QueueWaitMS < 0 {
			row.QueueWaitMS = 0
		}
		if singleAttempt {
			duration := row.publishedAt.Sub(row.handlerStart).Milliseconds()
			if duration > 0 {
				row.DurationMS = duration
			}
		}
	}
	if fin.TTFTClientMS > 0 {
		row.TTFTMS = fin.TTFTClientMS
		row.TTFTProvenance = "client"
	} else if row.TTFTMS > 0 {
		row.TTFTProvenance = "upstream"
	}
	// DetailState is set by the caller after the artifact is written
	// (finalizePendingLocked) or by the sweeper ("missing").
	row.ErrorType = ClassifyRequestLogError(row.Status, row.failBody, row.Provider, row.failCode)
	if row.Status == 0 {
		row.Status = row.failStatus
		row.ErrorType = ClassifyRequestLogError(row.Status, row.failBody, row.Provider, row.failCode)
	}
	if row.UsageProvenance == "" {
		row.UsageProvenance = "usage-record"
	}
}

// sweepPendingRequestLogs completes rows whose response path never finalized
// them (for example requests aborted before the logging middleware ran).
// Client status falls back to the upstream failure status, and the row is
// marked so readers can tell it apart.
func (s *Store) sweepPendingRequestLogs(now time.Time) {
	st := s.requestLogState()
	if st == nil {
		return
	}
	st.mu.Lock()
	var stale []*RequestLog
	for trace, rows := range st.pendingByTrace {
		kept := rows[:0]
		staleInTrace := 0
		for _, row := range rows {
			if now.Sub(row.publishedAt) >= requestLogPendingMaxAge {
				stale = append(stale, row)
				staleInTrace++
			} else {
				kept = append(kept, row)
			}
		}
		if len(kept) == 0 {
			delete(st.pendingByTrace, trace)
		} else {
			st.pendingByTrace[trace] = kept
		}
		st.pendingCount -= staleInTrace
	}
	// Finalizations whose rows never arrived (request never published a
	// usage record, e.g. rejected before the executor) expire as well so
	// the registry cannot grow without bound.
	for trace, fin := range st.finalizedByTrace {
		if !fin.notedAt.IsZero() && now.Sub(fin.notedAt) >= requestLogPendingMaxAge {
			delete(st.finalizedByTrace, trace)
		}
	}
	st.mu.Unlock()
	for _, row := range stale {
		row.Status = row.failStatus
		row.ErrorType = ClassifyRequestLogError(row.Status, row.failBody, row.Provider, row.failCode)
		row.DetailState = "missing"
		row.UsageProvenance = "usage-record:incomplete"
		if !row.handlerStart.IsZero() && !row.requestedAt.IsZero() {
			row.QueueWaitMS = row.requestedAt.Sub(row.handlerStart).Milliseconds()
			if row.QueueWaitMS < 0 {
				row.QueueWaitMS = 0
			}
		}
		st.mu.Lock()
		st.flushQueue = append(st.flushQueue, row)
		st.mu.Unlock()
	}
}

// flushRequestLogs persists queued rows and purges rows older than the
// retention window. It runs inside Flush(), on the 30s cycle.
func (s *Store) flushRequestLogs() error {
	if s == nil || s.sqliteDB == nil {
		return nil
	}
	s.sweepPendingRequestLogs(time.Now())

	st := s.requestLogState()
	if st == nil {
		return nil
	}
	st.mu.Lock()
	queue := st.flushQueue
	st.flushQueue = nil
	st.mu.Unlock()
	if len(queue) > 0 {
		if err := s.insertRequestLogs(queue); err != nil {
			// Requeue so a transient SQLite error does not lose rows.
			st.mu.Lock()
			st.flushQueue = append(queue, st.flushQueue...)
			st.mu.Unlock()
			return err
		}
	}
	return s.purgeRequestLogs()
}

func (s *Store) insertRequestLogs(rows []*RequestLog) error {
	tx, err := s.sqliteDB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	stmt, err := tx.Prepare(`INSERT OR REPLACE INTO request_logs (
		id, timestamp, method, path, status, model, requested_model, provider,
		account, auth_id, connection_id, duration_ms, tokens_in, tokens_out,
		cache_read, cache_creation, reasoning_tokens, ttft_ms, queue_wait_ms,
		api_key_id, api_key_name, correlation_id, error_summary, error_type,
		detail_state, artifact_relpath, artifact_size, artifact_checksum,
		has_request_body, has_response_body, has_pipeline_details,
		request_summary, reasoning_effort_requested, response_model,
		usage_provenance, usage_evidence, cache_creation_tier_status,
		ttft_provenance
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	if err != nil {
		return err
	}
	defer stmt.Close()
	for _, row := range rows {
		if _, err := stmt.Exec(
			row.ID, row.Timestamp, row.Method, row.Path, row.Status, row.Model,
			row.RequestedModel, row.Provider, row.Account, row.AuthID,
			row.ConnectionID, row.DurationMS, row.TokensIn, row.TokensOut,
			row.CacheRead, row.CacheCreation, row.Reasoning, row.TTFTMS,
			row.QueueWaitMS, row.APIKeyID, row.APIKeyName, row.CorrelationID,
			row.ErrorSummary, row.ErrorType, row.DetailState, row.ArtifactRelpath,
			row.ArtifactSize, row.ArtifactChecksum, boolToInt(row.HasRequestBody),
			boolToInt(row.HasResponseBody), boolToInt(row.HasPipelineDetails),
			row.RequestSummary, row.ReasoningEffort, row.ResponseModel,
			row.UsageProvenance, row.UsageEvidence, row.CacheTierStatus,
			row.TTFTProvenance,
		); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func boolToInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

// purgeRequestLogs deletes rows older than the retention window in batches,
// removing their artifact files as well, and drops artifact files older
// than the (shorter) artifact retention window while keeping their rows.
func (s *Store) purgeRequestLogs() error {
	if s.sqliteDB == nil {
		return nil
	}
	// Artifacts expire sooner than rows; drop expired files first so a
	// row that is about to be deleted does not keep its artifact behind.
	if err := s.purgeExpiredRequestLogArtifacts(); err != nil {
		return err
	}
	cutoff := time.Now().Add(-requestLogRetentionDays * 24 * time.Hour).UnixMilli()
	for {
		rows, err := s.sqliteDB.Query(`SELECT id, artifact_relpath FROM request_logs WHERE timestamp < ? LIMIT ?`, cutoff, requestLogPurgeBatch)
		if err != nil {
			return err
		}
		var ids []string
		var artifacts []string
		for rows.Next() {
			var id, relpath string
			if err := rows.Scan(&id, &relpath); err != nil {
				rows.Close()
				return err
			}
			ids = append(ids, id)
			if relpath != "" {
				artifacts = append(artifacts, relpath)
			}
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		if len(ids) == 0 {
			return nil
		}
		placeholders := strings.Repeat("?,", len(ids))
		placeholders = strings.TrimSuffix(placeholders, ",")
		args := make([]any, 0, len(ids))
		for _, id := range ids {
			args = append(args, id)
		}
		if _, err := s.sqliteDB.Exec(`DELETE FROM request_logs WHERE id IN (`+placeholders+`)`, args...); err != nil {
			return err
		}
		s.deleteRequestLogArtifacts(artifacts)
		if len(ids) < requestLogPurgeBatch {
			return nil
		}
	}
}

// deleteRequestLogArtifacts removes artifact files by relpath, ignoring
// missing files and refusing paths that escape the artifact directory.
func (s *Store) deleteRequestLogArtifacts(artifacts []string) {
	st := s.requestLogState()
	artifactDir := ""
	if st != nil {
		st.mu.Lock()
		artifactDir = st.artifactDir
		st.mu.Unlock()
	}
	if artifactDir == "" {
		return
	}
	for _, relpath := range artifacts {
		// Only delete files inside the artifact directory.
		if strings.Contains(relpath, "..") {
			continue
		}
		_ = os.Remove(filepath.Join(artifactDir, filepath.Base(relpath)))
	}
}

// purgeExpiredRequestLogArtifacts deletes artifact files older than the
// artifact retention window while keeping their rows. Rows whose artifact
// was removed are marked detail_state "missing" (the detail endpoint
// already reports "missing" for an absent file; flipping the stored state
// here keeps the list view consistent). Only rows still marked "ready"
// are touched, so each flush only handles newly expired artifacts.
func (s *Store) purgeExpiredRequestLogArtifacts() error {
	if s.sqliteDB == nil {
		return nil
	}
	cutoff := time.Now().Add(-requestLogArtifactRetentionDays * 24 * time.Hour).UnixMilli()
	for {
		rows, err := s.sqliteDB.Query(`SELECT id, artifact_relpath FROM request_logs WHERE timestamp < ? AND artifact_relpath != '' AND detail_state = 'ready' LIMIT ?`, cutoff, requestLogPurgeBatch)
		if err != nil {
			return err
		}
		var ids []string
		var artifacts []string
		for rows.Next() {
			var id, relpath string
			if err := rows.Scan(&id, &relpath); err != nil {
				rows.Close()
				return err
			}
			ids = append(ids, id)
			artifacts = append(artifacts, relpath)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		if len(ids) == 0 {
			return nil
		}
		s.deleteRequestLogArtifacts(artifacts)
		placeholders := strings.Repeat("?,", len(ids))
		placeholders = strings.TrimSuffix(placeholders, ",")
		args := make([]any, 0, len(ids))
		for _, id := range ids {
			args = append(args, id)
		}
		if _, err := s.sqliteDB.Exec(`UPDATE request_logs SET detail_state = 'missing' WHERE id IN (`+placeholders+`) AND detail_state = 'ready'`, args...); err != nil {
			return err
		}
		if len(ids) < requestLogPurgeBatch {
			return nil
		}
	}
}

// requestLogRowColumns lists the columns selected by the row readers, in
// scan order.
const requestLogRowColumns = `id, timestamp, method, path, status, model,
	requested_model, provider, account, auth_id, connection_id, duration_ms,
	tokens_in, tokens_out, cache_read, cache_creation, reasoning_tokens,
	ttft_ms, queue_wait_ms, api_key_id, api_key_name, correlation_id,
	error_summary, error_type, detail_state, artifact_relpath, artifact_size,
	artifact_checksum, has_request_body, has_response_body,
	has_pipeline_details, request_summary, reasoning_effort_requested,
	response_model, usage_provenance, usage_evidence,
	cache_creation_tier_status, ttft_provenance`

func scanRequestLogRow(row *sql.Row) (*RequestLog, error) {
	var entry RequestLog
	var hasReq, hasResp, hasPipe int
	err := row.Scan(
		&entry.ID, &entry.Timestamp, &entry.Method, &entry.Path, &entry.Status,
		&entry.Model, &entry.RequestedModel, &entry.Provider, &entry.Account,
		&entry.AuthID, &entry.ConnectionID, &entry.DurationMS, &entry.TokensIn,
		&entry.TokensOut, &entry.CacheRead, &entry.CacheCreation, &entry.Reasoning,
		&entry.TTFTMS, &entry.QueueWaitMS, &entry.APIKeyID, &entry.APIKeyName,
		&entry.CorrelationID, &entry.ErrorSummary, &entry.ErrorType,
		&entry.DetailState, &entry.ArtifactRelpath, &entry.ArtifactSize,
		&entry.ArtifactChecksum, &hasReq, &hasResp, &hasPipe,
		&entry.RequestSummary, &entry.ReasoningEffort, &entry.ResponseModel,
		&entry.UsageProvenance, &entry.UsageEvidence, &entry.CacheTierStatus,
		&entry.TTFTProvenance,
	)
	if err != nil {
		return nil, err
	}
	entry.HasRequestBody = hasReq != 0
	entry.HasResponseBody = hasResp != 0
	entry.HasPipelineDetails = hasPipe != 0
	return &entry, nil
}

func scanRequestLogRows(rows *sql.Rows) ([]*RequestLog, error) {
	out := []*RequestLog{}
	for rows.Next() {
		var entry RequestLog
		var hasReq, hasResp, hasPipe int
		err := rows.Scan(
			&entry.ID, &entry.Timestamp, &entry.Method, &entry.Path, &entry.Status,
			&entry.Model, &entry.RequestedModel, &entry.Provider, &entry.Account,
			&entry.AuthID, &entry.ConnectionID, &entry.DurationMS, &entry.TokensIn,
			&entry.TokensOut, &entry.CacheRead, &entry.CacheCreation, &entry.Reasoning,
			&entry.TTFTMS, &entry.QueueWaitMS, &entry.APIKeyID, &entry.APIKeyName,
			&entry.CorrelationID, &entry.ErrorSummary, &entry.ErrorType,
			&entry.DetailState, &entry.ArtifactRelpath, &entry.ArtifactSize,
			&entry.ArtifactChecksum, &hasReq, &hasResp, &hasPipe,
			&entry.RequestSummary, &entry.ReasoningEffort, &entry.ResponseModel,
			&entry.UsageProvenance, &entry.UsageEvidence, &entry.CacheTierStatus,
			&entry.TTFTProvenance,
		)
		if err != nil {
			return nil, err
		}
		entry.HasRequestBody = hasReq != 0
		entry.HasResponseBody = hasResp != 0
		entry.HasPipelineDetails = hasPipe != 0
		out = append(out, &entry)
	}
	return out, rows.Err()
}

// RequestLogFilter carries the list-endpoint filters.
type RequestLogFilter struct {
	// Text matches 14 fields (model, requested model, provider, account,
	// auth id, api key name, correlation id, error summary, error type,
	// method, path, request summary, reasoning effort, connection id).
	Text string
	// Status is "", "success", "error" or "pending".
	Status string
	// CorrelationID matches one inbound request exactly (all its attempts).
	CorrelationID string
	Provider      string
	Model         string
	Account       string
	APIKey        string
	// Cursor is an opaque keyset cursor from a previous page.
	Cursor string
	Limit  int
	// SinceMillis bounds the export window (Unix milliseconds, inclusive).
	// Zero means no lower bound.
	SinceMillis int64
}

// requestLogListCursor is the decoded form of a list cursor.
type requestLogListCursor struct {
	Timestamp int64  `json:"ts"`
	ID        string `json:"id"`
}

func encodeRequestLogCursor(ts int64, id string) string {
	raw, err := json.Marshal(requestLogListCursor{Timestamp: ts, ID: id})
	if err != nil {
		return ""
	}
	return base64.RawURLEncoding.EncodeToString(raw)
}

func decodeRequestLogCursor(cursor string) (requestLogListCursor, error) {
	var out requestLogListCursor
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimSpace(cursor))
	if err != nil {
		return out, fmt.Errorf("%w: %w", ErrRequestLogCursor, err)
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return out, fmt.Errorf("%w: %w", ErrRequestLogCursor, err)
	}
	if out.Timestamp <= 0 || out.ID == "" {
		return out, errors.New("invalid request-log cursor")
	}
	return out, nil
}

// ListRequestLogs returns one page of rows, newest first, with a keyset
// cursor for the next page. The total is the count of rows matching the
// filter (used for the header badges' Total).
func (s *Store) ListRequestLogs(filter RequestLogFilter) (rows []*RequestLog, nextCursor string, total int64, err error) {
	if s == nil || s.sqliteDB == nil {
		return nil, "", 0, nil
	}
	limit := filter.Limit
	if limit <= 0 {
		limit = 50
	}
	if limit > 500 {
		limit = 500
	}
	whereOnly, argsOnly := requestLogWhere(filter)
	where, args := whereOnly, argsOnly
	if strings.TrimSpace(filter.Cursor) != "" {
		cursor, err := decodeRequestLogCursor(filter.Cursor)
		if err != nil {
			return nil, "", 0, err
		}
		if where == "" {
			where = " WHERE (timestamp < ? OR (timestamp = ? AND id < ?))"
		} else {
			where += " AND (timestamp < ? OR (timestamp = ? AND id < ?))"
		}
		args = append(args, cursor.Timestamp, cursor.Timestamp, cursor.ID)
	}
	query := `SELECT ` + requestLogRowColumns + ` FROM request_logs` + where +
		` ORDER BY timestamp DESC, id DESC LIMIT ?`
	args = append(args, limit+1)
	dbRows, err := s.sqliteDB.Query(query, args...)
	if err != nil {
		return nil, "", 0, err
	}
	defer dbRows.Close()
	rows, err = scanRequestLogRows(dbRows)
	if err != nil {
		return nil, "", 0, err
	}
	if len(rows) > limit {
		// The cursor encodes the last RETURNED row: the next page fetches
		// rows strictly older than it. Encoding rows[limit] (the first
		// unreturned row) would skip that row, since the cursor condition
		// is strictly less-than.
		last := rows[limit-1]
		nextCursor = encodeRequestLogCursor(last.Timestamp, last.ID)
		rows = rows[:limit]
	}
	countQuery := `SELECT COUNT(1) FROM request_logs` + whereOnly
	if err := s.sqliteDB.QueryRow(countQuery, argsOnly...).Scan(&total); err != nil {
		return nil, "", 0, err
	}
	return rows, nextCursor, total, nil
}

// ExportRequestLogs returns up to limit rows (newest first) at or after
// sinceMillis for the JSON export. Unlike ListRequestLogs it is not
// cursor-paged and its limit is the export cap, not the page size.
func (s *Store) ExportRequestLogs(sinceMillis int64, limit int) ([]*RequestLog, error) {
	if s == nil || s.sqliteDB == nil {
		return nil, nil
	}
	if limit <= 0 {
		limit = 10000
	}
	if limit > 50000 {
		limit = 50000
	}
	where, args := requestLogWhere(RequestLogFilter{SinceMillis: sinceMillis})
	query := `SELECT ` + requestLogRowColumns + ` FROM request_logs` + where +
		` ORDER BY timestamp DESC, id DESC LIMIT ?`
	args = append(args, limit)
	dbRows, err := s.sqliteDB.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer dbRows.Close()
	return scanRequestLogRows(dbRows)
}

func requestLogWhere(filter RequestLogFilter) (string, []any) {
	var clauses []string
	var args []any
	if text := strings.TrimSpace(filter.Text); text != "" {
		like := "%" + text + "%"
		clauses = append(clauses, `(model LIKE ? OR requested_model LIKE ? OR provider LIKE ?
			OR account LIKE ? OR auth_id LIKE ? OR api_key_name LIKE ?
			OR correlation_id LIKE ? OR error_summary LIKE ? OR error_type LIKE ?
			OR method LIKE ? OR path LIKE ? OR request_summary LIKE ?
			OR reasoning_effort_requested LIKE ? OR connection_id LIKE ?)`)
		for i := 0; i < 14; i++ {
			args = append(args, like)
		}
	}
	switch filter.Status {
	case "success":
		clauses = append(clauses, `status >= 200 AND status < 400`)
	case "error":
		clauses = append(clauses, `(status >= 400 OR status = 0)`)
	case "pending":
		clauses = append(clauses, `detail_state = 'pending'`)
	}
	if v := strings.TrimSpace(filter.CorrelationID); v != "" {
		clauses = append(clauses, `correlation_id = ?`)
		args = append(args, v)
	}
	if v := strings.TrimSpace(filter.Provider); v != "" {
		clauses = append(clauses, `provider = ?`)
		args = append(args, v)
	}
	if v := strings.TrimSpace(filter.Model); v != "" {
		clauses = append(clauses, `model = ?`)
		args = append(args, v)
	}
	if v := strings.TrimSpace(filter.Account); v != "" {
		clauses = append(clauses, `(account = ? OR auth_id = ?)`)
		args = append(args, v, v)
	}
	if v := strings.TrimSpace(filter.APIKey); v != "" {
		clauses = append(clauses, `(api_key_id = ? OR api_key_name = ?)`)
		args = append(args, v, v)
	}
	if filter.SinceMillis > 0 {
		clauses = append(clauses, `timestamp >= ?`)
		args = append(args, filter.SinceMillis)
	}
	if len(clauses) == 0 {
		return "", args
	}
	return " WHERE " + strings.Join(clauses, " AND "), args
}

// GetRequestLog returns one row by id, verifying its artifact when present:
// a missing file becomes detail_state "missing", a checksum mismatch
// becomes "corrupt".
func (s *Store) GetRequestLog(id string) (*RequestLog, error) {
	if s == nil || s.sqliteDB == nil {
		return nil, sql.ErrNoRows
	}
	row := s.sqliteDB.QueryRow(`SELECT `+requestLogRowColumns+` FROM request_logs WHERE id = ?`, strings.TrimSpace(id))
	entry, err := scanRequestLogRow(row)
	if err != nil {
		return nil, err
	}
	if entry.ArtifactRelpath != "" && entry.DetailState == "ready" {
		st := s.requestLogState()
		artifactDir := ""
		if st != nil {
			st.mu.Lock()
			artifactDir = st.artifactDir
			st.mu.Unlock()
		}
		if artifactDir == "" {
			entry.DetailState = "missing"
			return entry, nil
		}
		data, err := os.ReadFile(filepath.Join(artifactDir, filepath.Base(entry.ArtifactRelpath)))
		if err != nil {
			entry.DetailState = "missing"
			return entry, nil
		}
		if FNV1aChecksum(data) != entry.ArtifactChecksum || int64(len(data)) != entry.ArtifactSize {
			entry.DetailState = "corrupt"
		}
	}
	return entry, nil
}

// RequestLogFilters returns the DISTINCT values used by the Logs page
// filter dropdowns (bounded, sorted).
func (s *Store) RequestLogFilters() (providers, models, accounts, apiKeys []string, err error) {
	if s == nil || s.sqliteDB == nil {
		return nil, nil, nil, nil, nil
	}
	distinct := func(column string) ([]string, error) {
		rows, err := s.sqliteDB.Query(`SELECT DISTINCT ` + column + ` FROM request_logs WHERE ` + column + ` != '' ORDER BY ` + column + ` ASC LIMIT 500`)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		out := []string{}
		for rows.Next() {
			var v string
			if err := rows.Scan(&v); err != nil {
				return nil, err
			}
			out = append(out, v)
		}
		return out, rows.Err()
	}
	if providers, err = distinct("provider"); err != nil {
		return nil, nil, nil, nil, err
	}
	if models, err = distinct("model"); err != nil {
		return nil, nil, nil, nil, err
	}
	if accounts, err = distinct("account"); err != nil {
		return nil, nil, nil, nil, err
	}
	if apiKeys, err = distinct("api_key_name"); err != nil {
		return nil, nil, nil, nil, err
	}
	return providers, models, accounts, apiKeys, nil
}

// RequestLogAPIKeyFilter is one distinct client key: its stable id plus
// the masked display name stored on the rows.
type RequestLogAPIKeyFilter struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// RequestLogAPIKeyFilters returns the DISTINCT client keys (id + masked
// name) used by the Logs page filter dropdown, bounded and sorted by name.
func (s *Store) RequestLogAPIKeyFilters() ([]RequestLogAPIKeyFilter, error) {
	if s == nil || s.sqliteDB == nil {
		return nil, nil
	}
	rows, err := s.sqliteDB.Query(`SELECT DISTINCT api_key_id, api_key_name FROM request_logs WHERE api_key_id != '' ORDER BY api_key_name ASC LIMIT 500`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []RequestLogAPIKeyFilter{}
	for rows.Next() {
		var f RequestLogAPIKeyFilter
		if err := rows.Scan(&f.ID, &f.Name); err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// RequestLogStats returns the header-badge counts: total, running
// (unfinalized), success and error rows, plus distinct client keys.
func (s *Store) RequestLogStats() (total, running, success, failed, keys int64, err error) {
	if s == nil || s.sqliteDB == nil {
		return 0, 0, 0, 0, 0, nil
	}
	err = s.sqliteDB.QueryRow(`SELECT
		COUNT(1),
		COALESCE(SUM(CASE WHEN detail_state = 'pending' THEN 1 ELSE 0 END), 0),
		COALESCE(SUM(CASE WHEN status >= 200 AND status < 400 THEN 1 ELSE 0 END), 0),
		COALESCE(SUM(CASE WHEN status >= 400 OR status = 0 THEN 1 ELSE 0 END), 0),
		COUNT(DISTINCT api_key_id)
		FROM request_logs`).Scan(&total, &running, &success, &failed, &keys)
	return total, running, success, failed, keys, err
}

// DeleteRequestLogsOlderThan removes rows older than the given time in
// batches, with their artifact files. It returns the deleted row count.
func (s *Store) DeleteRequestLogsOlderThan(before time.Time) (int64, error) {
	if s == nil || s.sqliteDB == nil {
		return 0, nil
	}
	cutoff := before.UnixMilli()
	var deleted int64
	for {
		rows, err := s.sqliteDB.Query(`SELECT id, artifact_relpath FROM request_logs WHERE timestamp < ? LIMIT ?`, cutoff, requestLogPurgeBatch)
		if err != nil {
			return deleted, err
		}
		var ids []string
		var artifacts []string
		for rows.Next() {
			var id, relpath string
			if err := rows.Scan(&id, &relpath); err != nil {
				rows.Close()
				return deleted, err
			}
			ids = append(ids, id)
			if relpath != "" {
				artifacts = append(artifacts, relpath)
			}
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return deleted, err
		}
		if len(ids) == 0 {
			return deleted, nil
		}
		placeholders := strings.Repeat("?,", len(ids))
		placeholders = strings.TrimSuffix(placeholders, ",")
		args := make([]any, 0, len(ids))
		for _, id := range ids {
			args = append(args, id)
		}
		res, err := s.sqliteDB.Exec(`DELETE FROM request_logs WHERE id IN (`+placeholders+`)`, args...)
		if err != nil {
			return deleted, err
		}
		n, _ := res.RowsAffected()
		deleted += n
		st := s.requestLogState()
		artifactDir := ""
		if st != nil {
			st.mu.Lock()
			artifactDir = st.artifactDir
			st.mu.Unlock()
		}
		if artifactDir != "" {
			for _, relpath := range artifacts {
				if strings.Contains(relpath, "..") {
					continue
				}
				_ = os.Remove(filepath.Join(artifactDir, filepath.Base(relpath)))
			}
		}
		if len(ids) < requestLogPurgeBatch {
			return deleted, nil
		}
	}
}

// FNV1aChecksum returns the FNV-1a 32-bit checksum of data as 8 lowercase
// hex digits. Omniroute's artifact "sha256" field is actually this checksum,
// not SHA-256; the same algorithm is used here so checksums stay comparable.
func FNV1aChecksum(data []byte) string {
	h := fnv.New32a()
	_, _ = h.Write(data)
	return fmt.Sprintf("%08x", h.Sum32())
}

// APIKeyFingerprint returns a stable, non-reversible id for a client API
// key: the first 12 hex digits of its SHA-256.
func APIKeyFingerprint(key string) string {
	if strings.TrimSpace(key) == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(key))
	return "key_" + hex.EncodeToString(sum[:])[:12]
}

// MaskAPIKey renders a client API key for display without exposing it:
// first 4 and last 4 characters with an ellipsis between them.
func MaskAPIKey(key string) string {
	key = strings.TrimSpace(key)
	if key == "" {
		return ""
	}
	if len(key) <= 8 {
		return key[:1] + "…"
	}
	return key[:4] + "…" + key[len(key)-4:]
}

// RequestLogPendingCount returns how many rows are waiting for finalization.
func (s *Store) RequestLogPendingCount() int {
	st := s.requestLogState()
	if st == nil {
		return 0
	}
	st.mu.Lock()
	defer st.mu.Unlock()
	return st.pendingCount
}

// RequestLogFlushQueueLen returns how many finalized rows await the next flush.
func (s *Store) RequestLogFlushQueueLen() int {
	st := s.requestLogState()
	if st == nil {
		return 0
	}
	st.mu.Lock()
	defer st.mu.Unlock()
	return len(st.flushQueue)
}
