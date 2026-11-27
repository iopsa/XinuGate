package usagehistory

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/MoeForge/moego/json"
	"github.com/MoeForge/moego/ojson"
)

const (
	// requestLogArtifactSchemaVersion mirrors Omniroute's artifact schema
	// version. The checksum is FNV-1a 32-bit, 8 hex digits, like Omniroute's
	// "sha256" field (which is not a SHA-256 at all).
	requestLogArtifactSchemaVersion = 5
	// requestLogArtifactSingleBodyCap bounds one stored body (request,
	// response, or one upstream attempt body).
	requestLogArtifactSingleBodyCap = 1 << 20 // 1 MiB
	// requestLogArtifactTotalCap bounds the whole artifact file. When the
	// first build exceeds it, bodies are dropped largest-first (fallback
	// ladder) until it fits; summary and error are always kept.
	requestLogArtifactTotalCap = 512 << 10 // 512 KiB
)

// RequestLogUpstreamAttempt is one captured upstream attempt: the request
// body sent to the provider and the response body received, with the
// upstream HTTP status. Bodies are raw bytes as captured (already bounded
// by the deferred capture); the artifact builder applies its own caps.
type RequestLogUpstreamAttempt struct {
	Status       int
	RequestBody  []byte
	ResponseBody []byte
}

// RequestLogArtifactInput is everything the artifact builder needs. It is
// assembled by the gateway middleware at Finalize time, when request and
// response bodies are still available.
//
// Privacy: only bodies are stored, never headers. Authorization,
// api-key/token/secret/cookie headers are therefore never written to disk
// by this path. Bodies are stored as sent/received; they must not contain
// credentials in normal gateway traffic (auth travels in headers).
type RequestLogArtifactInput struct {
	Row                *RequestLog
	ClientRequestBody  []byte
	ClientResponseBody []byte
	Upstream           []RequestLogUpstreamAttempt
	// PipelineError is the rendered pipeline/diagnostics error text, if
	// any (the ErrorMessage list joined). Empty for successful requests.
	PipelineError string
}

// BuildRequestLogArtifact renders the artifact JSON for one request-log row.
// It returns the bytes and whether any body was truncated or dropped.
func BuildRequestLogArtifact(in RequestLogArtifactInput) ([]byte, bool, error) {
	if in.Row == nil {
		return nil, false, fmt.Errorf("request-log artifact: missing row")
	}
	// Fallback ladder: 0 keeps everything, then upstream response bodies,
	// upstream request bodies, client response body, client request body.
	for level := 0; level <= 4; level++ {
		data, truncated, err := buildRequestLogArtifactLevel(in, level)
		if err != nil {
			return nil, false, err
		}
		if len(data) <= requestLogArtifactTotalCap || level == 4 {
			return data, truncated || level > 0, nil
		}
	}
	return nil, false, fmt.Errorf("request-log artifact: unreachable")
}

func buildRequestLogArtifactLevel(in RequestLogArtifactInput, dropLevel int) ([]byte, bool, error) {
	row := in.Row
	truncated := false

	doc := ojson.NewDocString("{}")
	_ = doc.Set("schemaVersion", requestLogArtifactSchemaVersion)
	_ = doc.Set("requestId", row.ID)
	_ = doc.Set("correlationId", row.CorrelationID)

	_ = doc.Set("summary.method", row.Method)
	_ = doc.Set("summary.path", row.Path)
	_ = doc.Set("summary.status", row.Status)
	_ = doc.Set("summary.provider", row.Provider)
	_ = doc.Set("summary.model", row.Model)
	_ = doc.Set("summary.requestedModel", row.RequestedModel)
	_ = doc.Set("summary.account", row.Account)
	_ = doc.Set("summary.durationMs", row.DurationMS)
	_ = doc.Set("summary.ttftMs", row.TTFTMS)
	_ = doc.Set("summary.ttftProvenance", row.TTFTProvenance)
	_ = doc.Set("summary.queueWaitMs", row.QueueWaitMS)
	_ = doc.Set("summary.tokensIn", row.TokensIn)
	_ = doc.Set("summary.tokensOut", row.TokensOut)
	_ = doc.Set("summary.cacheRead", row.CacheRead)
	_ = doc.Set("summary.cacheCreation", row.CacheCreation)
	_ = doc.Set("summary.reasoningTokens", row.Reasoning)
	_ = doc.Set("summary.errorType", row.ErrorType)
	_ = doc.Set("summary.apiKeyId", row.APIKeyID)
	_ = doc.Set("summary.apiKeyName", row.APIKeyName)
	_ = doc.Set("summary.responseModel", row.ResponseModel)
	_ = doc.Set("summary.reasoningEffortRequested", row.ReasoningEffort)
	_ = doc.Set("summary.cacheCreationTierStatus", row.CacheTierStatus)
	_ = doc.Set("summary.usageProvenance", row.UsageProvenance)
	_ = doc.Set("summary.usageEvidence", row.UsageEvidence)
	_ = doc.Set("summary.startedAt", time.UnixMilli(row.Timestamp).UTC().Format("2006-01-02T15:04:05.999Z07:00"))

	if dropLevel < 4 {
		value, bodyTruncated := artifactBodyValue(in.ClientRequestBody)
		truncated = truncated || bodyTruncated
		if value != nil {
			_ = doc.Set("requestBody", value)
		}
	} else {
		truncated = true
	}
	if dropLevel < 3 {
		value, bodyTruncated := artifactBodyValue(in.ClientResponseBody)
		truncated = truncated || bodyTruncated
		if value != nil {
			_ = doc.Set("responseBody", value)
		}
	} else {
		truncated = true
	}

	requestsArr := make([]any, 0, len(in.Upstream))
	responsesArr := make([]any, 0, len(in.Upstream))
	for i, attempt := range in.Upstream {
		reqEntry := map[string]any{"index": i + 1, "status": attempt.Status}
		if dropLevel < 2 {
			value, bodyTruncated := artifactBodyValue(attempt.RequestBody)
			truncated = truncated || bodyTruncated
			reqEntry["body"] = value
		} else {
			truncated = true
		}
		requestsArr = append(requestsArr, reqEntry)

		respEntry := map[string]any{"index": i + 1, "status": attempt.Status}
		if dropLevel < 1 {
			value, bodyTruncated := artifactBodyValue(attempt.ResponseBody)
			truncated = truncated || bodyTruncated
			respEntry["body"] = value
		} else {
			truncated = true
		}
		responsesArr = append(responsesArr, respEntry)
	}
	_ = doc.Set("upstreamRequests", requestsArr)
	_ = doc.Set("upstreamResponses", responsesArr)

	if row.ErrorSummary != "" || row.ErrorType != "" {
		_ = doc.Set("error.summary", row.ErrorSummary)
		_ = doc.Set("error.type", row.ErrorType)
		_ = doc.Set("error.status", row.Status)
	}
	if strings.TrimSpace(in.PipelineError) != "" {
		_ = doc.Set("pipelineError", in.PipelineError)
	}
	_ = doc.Set("truncated", truncated)
	return doc.Bytes(), truncated, nil
}

// artifactBodyValue converts one captured body to its artifact JSON value:
// parsed JSON when the body is valid JSON within the cap, the raw string
// otherwise. Bodies over the single-body cap are truncated to the cap and
// stored as a string (truncated JSON would not parse).
func artifactBodyValue(raw []byte) (any, bool) {
	if len(raw) == 0 {
		return nil, false
	}
	if len(raw) > requestLogArtifactSingleBodyCap {
		return string(raw[:requestLogArtifactSingleBodyCap]), true
	}
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" {
		return string(raw), false
	}
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		return string(raw), false
	}
	return value, false
}

// WriteRequestLogArtifact builds and writes the artifact file for a
// finalized row. It returns nil, nil when the store has no artifact
// directory (in-memory / injected DB), in which case the row keeps
// detail_state "missing". The file name is the row ID; the returned relpath
// is relative to the usage-history directory.
func (s *Store) WriteRequestLogArtifact(in RequestLogArtifactInput) (*RequestLogArtifact, error) {
	st := s.requestLogState()
	if st == nil {
		return nil, nil
	}
	st.mu.Lock()
	defer st.mu.Unlock()
	return s.writeRequestLogArtifactLocked(st, in)
}

// writeRequestLogArtifactLocked is WriteRequestLogArtifact for callers that
// already hold st.mu (finalizePendingLocked).
func (s *Store) writeRequestLogArtifactLocked(st *requestLogState, in RequestLogArtifactInput) (*RequestLogArtifact, error) {
	if st == nil {
		return nil, nil
	}
	dir := st.artifactDir
	if dir == "" || in.Row == nil || in.Row.ID == "" {
		return nil, nil
	}
	data, _, err := BuildRequestLogArtifact(in)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, fmt.Errorf("request-log artifact: mkdir: %w", err)
	}
	name := in.Row.ID + ".json"
	full := filepath.Join(dir, name)
	if err := os.WriteFile(full, data, 0o600); err != nil {
		return nil, fmt.Errorf("request-log artifact: write: %w", err)
	}
	return &RequestLogArtifact{
		Relpath:         requestLogArtifactDirName + "/" + name,
		Size:            int64(len(data)),
		Checksum:        FNV1aChecksum(data),
		HasRequestBody:  len(in.ClientRequestBody) > 0,
		HasResponseBody: len(in.ClientResponseBody) > 0,
	}, nil
}

// ReadRequestLogArtifact reads and verifies an artifact file. It returns
// the raw bytes and the detail state: "ready" when the file exists and its
// FNV-1a checksum matches, "missing" when the file is absent, "corrupt"
// when the checksum mismatches.
func (s *Store) ReadRequestLogArtifact(row *RequestLog) ([]byte, string) {
	if s == nil || row == nil || row.ArtifactRelpath == "" {
		return nil, "missing"
	}
	dir := ""
	if s.path != "" {
		dir = filepath.Dir(s.path)
	}
	if dir == "" {
		return nil, "missing"
	}
	data, err := os.ReadFile(filepath.Join(dir, row.ArtifactRelpath))
	if err != nil {
		return nil, "missing"
	}
	if row.ArtifactChecksum != "" && FNV1aChecksum(data) != row.ArtifactChecksum {
		return nil, "corrupt"
	}
	return data, "ready"
}
