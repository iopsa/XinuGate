//go:build windows

package cmd

import (
	"os"
	"os/exec"
)

func processAlivePlatform(pid int) bool {
	if pid <= 0 {
		return false
	}
	process, err := os.FindProcess(pid)
	return err == nil && process != nil
}

func setDetach(_ *exec.Cmd) {
	// Windows child processes stay attached to the parent console by default.
}

// terminateProcess uses TerminateProcess: Windows has no graceful SIGTERM, so
// in-flight streams are stopped immediately on that platform.
func terminateProcess(process *os.Process, _ int) error {
	return process.Kill()
}
