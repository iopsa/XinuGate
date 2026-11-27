package logging

import (
	"bytes"
	"net/http"
	"strings"
	"testing"
	"time"
)

// renderRequest is a DeferredAPIRequest builder used by the capture tests:
// it renders the captured body as text, like the production builders do.
func testRenderRequest(capturedBody []byte) DeferredAPIRequest {
	return func() []byte {
		return append([]byte("=== API REQUEST ===\n"), capturedBody...)
	}
}

func TestDeferredAPICaptureRawBodies(t *testing.T) {
	capture := NewDeferredAPICapture()
	reqBody := []byte(`{"model":"hy4-flash","messages":[{"role":"user","content":"hi"}]}`)
	if _, _, ok := capture.RecordRequest(reqBody, func(_ int, _ time.Time, capturedBody []byte, _, _ bool) DeferredAPIRequest {
		if !bytes.Equal(capturedBody, reqBody) {
			t.Errorf("builder got body %q, want %q", capturedBody, reqBody)
		}
		return testRenderRequest(capturedBody)
	}); !ok {
		t.Fatalf("RecordRequest not accepted")
	}
	capture.RecordResponseMetadata(200, http.Header{"Content-Type": []string{"application/json"}})
	respBody := []byte(`{"id":"chatcmpl-1","choices":[]}`)
	capture.AppendResponseChunk(respBody)

	if capture.AttemptCount() != 1 {
		t.Fatalf("expected 1 attempt, got %d", capture.AttemptCount())
	}
	gotReq, truncated, ok := capture.RequestBodyBytes(0)
	if !ok {
		t.Fatalf("RequestBodyBytes(0) missing")
	}
	if truncated {
		t.Errorf("request body should not be truncated")
	}
	if !bytes.Equal(gotReq, reqBody) {
		t.Errorf("request body: got %q, want %q", gotReq, reqBody)
	}
	gotResp, respTruncated, status, ok := capture.ResponseBodyBytes(0)
	if !ok {
		t.Fatalf("ResponseBodyBytes(0) missing")
	}
	if respTruncated {
		t.Errorf("response body should not be truncated")
	}
	if status != 200 {
		t.Errorf("status: got %d, want 200", status)
	}
	if !bytes.Equal(gotResp, respBody) {
		t.Errorf("response body: got %q, want %q", gotResp, respBody)
	}
	// Out-of-range slots report missing.
	if _, _, ok := capture.RequestBodyBytes(1); ok {
		t.Errorf("RequestBodyBytes(1) should be missing")
	}
	if _, _, _, ok := capture.ResponseBodyBytes(-1); ok {
		t.Errorf("ResponseBodyBytes(-1) should be missing")
	}
	// Returned slices are copies: mutating them must not affect the capture.
	gotReq[0] = 'X'
	again, _, _ := capture.RequestBodyBytes(0)
	if !bytes.Equal(again, reqBody) {
		t.Errorf("capture body mutated through returned slice")
	}
}

func TestDeferredAPICaptureReplaceKeepsBodiesInLockstep(t *testing.T) {
	capture := NewDeferredAPICapture()
	first := []byte(`{"model":"a"}`)
	second := []byte(`{"model":"b"}`)
	build := func(capturedBody []byte) DeferredAPIRequest {
		return testRenderRequest(capturedBody)
	}
	capture.RecordRequest(first, func(_ int, _ time.Time, capturedBody []byte, _, _ bool) DeferredAPIRequest {
		return build(capturedBody)
	})
	// Replace the pending request (no response recorded yet) with a retry.
	if _, _, replaced, ok := capture.RecordOrReplacePendingRequest(second, func(_ int, _ time.Time, capturedBody []byte, _, _ bool) DeferredAPIRequest {
		return build(capturedBody)
	}); !ok || !replaced {
		t.Fatalf("expected pending request replaced, ok=%v replaced=%v", ok, replaced)
	}
	got, _, ok := capture.RequestBodyBytes(0)
	if !ok {
		t.Fatalf("RequestBodyBytes(0) missing after replace")
	}
	if !bytes.Equal(got, second) {
		t.Errorf("after replace: got %q, want %q", got, second)
	}
	if _, _, ok := capture.RequestBodyBytes(1); ok {
		t.Errorf("replace must not add a second body slot")
	}
}

func TestDeferredAPICaptureResponseTruncationFlag(t *testing.T) {
	capture := NewDeferredAPICapture()
	capture.RecordRequest([]byte(`{}`), func(_ int, _ time.Time, capturedBody []byte, _, _ bool) DeferredAPIRequest {
		return testRenderRequest(capturedBody)
	})
	capture.RecordResponseMetadata(200, nil)
	// One chunk larger than the per-attempt cap (64 KiB).
	big := bytes.Repeat([]byte("x"), MaxDeferredAPIResponseBodyBytes+1024)
	capture.AppendResponseChunk(big)
	body, truncated, _, ok := capture.ResponseBodyBytes(0)
	if !ok {
		t.Fatalf("ResponseBodyBytes(0) missing")
	}
	if !truncated {
		t.Errorf("oversized response body should be truncated")
	}
	if len(body) != MaxDeferredAPIResponseBodyBytes {
		t.Errorf("truncated body length: got %d, want %d", len(body), MaxDeferredAPIResponseBodyBytes)
	}
	if !strings.HasPrefix(string(body), "x") {
		t.Errorf("truncated body content unexpected")
	}
}
