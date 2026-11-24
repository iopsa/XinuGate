package liveusage

import (
	"context"
	"testing"
)

func TestTrackerActiveAndRecentSnapshot(t *testing.T) {
	tracker := NewTracker()
	tracker.Begin("nous", "big-pickle", "auth-1")
	tracker.Begin("nous", "big-pickle", "auth-2")

	snap := tracker.Snapshot()
	if len(snap.ActiveRequests) != 2 {
		t.Fatalf("expected two in-flight entries (one per account), got %+v", snap.ActiveRequests)
	}
	for _, entry := range snap.ActiveRequests {
		if entry.Provider != "nous" || entry.Count != 1 {
			t.Fatalf("unexpected active entry: %+v", entry)
		}
	}

	tracker.PushRecent(RecentRequest{
		Timestamp: "2026-11-24T12:00:00Z",
		Provider:  "nous",
		Model:     "big-pickle",
		Status:    "success",
	})
	tracker.PushRecent(RecentRequest{
		Timestamp: "2026-11-24T11:59:00Z",
		Provider:  "antigravity",
		Model:     "gemini-4-carbon",
		Status:    "error",
	})

	snap = tracker.Snapshot()
	if len(snap.RecentRequests) != 2 || snap.RecentRequests[0].Model != "gemini-4-carbon" {
		t.Fatalf("expected newest-first recent requests, got %+v", snap.RecentRequests)
	}
	if snap.ErrorProvider != "antigravity" {
		t.Errorf("expected error provider antigravity, got %q", snap.ErrorProvider)
	}

	tracker.End("nous", "big-pickle", "auth-1")
	tracker.End("nous", "big-pickle", "auth-2")
	if active := tracker.Snapshot().ActiveRequests; len(active) != 0 {
		t.Fatalf("expected no active providers, got %+v", active)
	}
}

func TestErrorProviderClearsOnSuccess(t *testing.T) {
	tracker := NewTracker()
	tracker.PushRecent(RecentRequest{Provider: "opencodefree", Model: "m", Status: "error"})
	if got := tracker.Snapshot().ErrorProvider; got != "opencodefree" {
		t.Fatalf("expected error provider opencodefree, got %q", got)
	}

	// A success from a different provider must not clear the marker.
	tracker.PushRecent(RecentRequest{Provider: "nous", Model: "m", Status: "success"})
	if got := tracker.Snapshot().ErrorProvider; got != "opencodefree" {
		t.Fatalf("expected error provider to survive unrelated success, got %q", got)
	}

	tracker.PushRecent(RecentRequest{Provider: "opencodefree", Model: "m", Status: "ok"})
	if got := tracker.Snapshot().ErrorProvider; got != "" {
		t.Errorf("expected error provider cleared after success, got %q", got)
	}
}

func TestSubscribeReceivesInitialAndLiveUpdates(t *testing.T) {
	tracker := NewTracker()
	ch, cancel := tracker.Subscribe()
	defer cancel()

	initial := <-ch
	if len(initial.ActiveRequests) != 0 {
		t.Fatalf("expected empty initial snapshot, got %+v", initial.ActiveRequests)
	}

	tracker.Begin("claude", "claude-opus", "auth-x")
	update := <-ch
	if len(update.ActiveRequests) != 1 || update.ActiveRequests[0].Provider != "claude" {
		t.Fatalf("expected live active update, got %+v", update.ActiveRequests)
	}

	tracker.End("claude", "claude-opus", "auth-x")
	stopped := <-ch
	if len(stopped.ActiveRequests) != 0 {
		t.Fatalf("expected active cleared, got %+v", stopped.ActiveRequests)
	}
}

func TestScopeIsIdempotent(t *testing.T) {
	scope := &Scope{}
	if ScopeFrom(context.Background()) != nil {
		t.Fatal("expected no scope in a bare context")
	}
	ctx := WithScope(context.Background(), scope)
	if ScopeFrom(ctx) != scope {
		t.Fatal("expected scope in wrapped context")
	}

	scope.Begin("gemini", "gemini-4-flash", "auth-1")
	scope.End()
	scope.End() // second End must be a no-op
	if active := Default().Snapshot().ActiveRequests; len(active) != 0 {
		t.Fatalf("expected no leaked active requests, got %+v", active)
	}
}
