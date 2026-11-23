//go:build darwin

package store

import (
	"context"
	"os"
	"testing"

	"xinugate/internal/accounts/codex"
)

func TestMain(m *testing.M) {
	codex.ReadSIWCSystemState = func(context.Context) ([]byte, error) {
		return []byte("Current System Capabilities are: CPU Graphics Audio Network\nCurrent Power State: 4\n"), nil
	}
	os.Exit(m.Run())
}
