package main

import (
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// TestFirstRunManagementLogin proves that INITIAL_PASSWORD becomes a working
// Web UI login key on a fresh install (no management secret in config.yaml).
func TestFirstRunManagementLogin(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	_ = listener.Close()

	dir := t.TempDir()
	configPath := filepath.Join(dir, "config.yaml")
	content := fmt.Sprintf("config-version: 8\nserver:\n  host: 127.0.0.1\n  port: %d\noauth:\n  auth-dir: %q\naccess:\n  api-keys: [first-run-key]\n", port, filepath.Join(dir, "auths"))
	if err = os.WriteFile(configPath, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}

	const loginKey = "first-run-login-secret"
	command, stdout, stderr := newServerExitCommand(t, dir, "--config", configPath, "--local-model")
	command.Env = append(command.Env, "INITIAL_PASSWORD="+loginKey)
	if err = command.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = command.Process.Kill() })
	done := make(chan error, 1)
	go func() { done <- command.Wait() }()

	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		select {
		case errWait := <-done:
			t.Fatalf("server exited early: %v\nstdout:\n%s\nstderr:\n%s", errWait, stdout.String(), stderr.String())
		default:
		}
		conn, errDial := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)), 100*time.Millisecond)
		if errDial == nil {
			_ = conn.Close()
			break
		}
		time.Sleep(50 * time.Millisecond)
	}

	url := fmt.Sprintf("http://127.0.0.1:%d/management/settings", port)
	req, _ := http.NewRequest(http.MethodGet, url, nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET without key: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode == http.StatusOK {
		t.Fatal("management settings accessible without a login key")
	}

	req, _ = http.NewRequest(http.MethodGet, url, nil)
	req.Header.Set("Authorization", "Bearer "+loginKey)
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET with key: %v", err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET with INITIAL_PASSWORD = %d, want 200\nstdout:\n%s\nstderr:\n%s", resp.StatusCode, stdout.String(), stderr.String())
	}
	if !strings.Contains(stdout.String(), "XinuGate is ready") {
		t.Error("first-run message missing from stdout")
	}
}
