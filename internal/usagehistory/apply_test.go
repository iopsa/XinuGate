package usagehistory

import (
	"path/filepath"
	"testing"
)

func TestApplyConfigReconcilesLiveUsageHistoryStore(t *testing.T) {
	dir := t.TempDir()
	t.Cleanup(func() { ApplyConfig(false, "") })

	ApplyConfig(true, dir)
	first := Global()
	if first == nil {
		t.Fatal("Global() = nil after enabling usage statistics")
	}
	if want := filepath.Join(dir, "usage-history.sqlite"); first.path != want {
		t.Fatalf("store path = %q, want %q", first.path, want)
	}

	// Repeated reload with unchanged settings must keep the same store.
	ApplyConfig(true, "")
	if got := Global(); got != first {
		t.Fatal("ApplyConfig replaced an unchanged store")
	}

	ApplyConfig(false, "")
	if got := Global(); got != nil {
		t.Fatal("Global() != nil after disabling usage statistics")
	}

	// Re-enabling without a directory keeps the original base directory.
	ApplyConfig(true, "")
	second := Global()
	if second == nil {
		t.Fatal("Global() = nil after re-enabling usage statistics")
	}
	if second.path != first.path {
		t.Fatalf("re-enabled store path = %q, want %q", second.path, first.path)
	}
}
