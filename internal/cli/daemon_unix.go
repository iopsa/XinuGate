//go:build !windows

package cmd

import (
	"os"
	"os/exec"
	"syscall"
	"time"
)

func processAlivePlatform(pid int) bool {
	if pid <= 0 {
		return false
	}
	return syscall.Kill(pid, 0) == nil
}

func setDetach(proc *exec.Cmd) {
	proc.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
}

// terminateProcess sends SIGTERM so in-flight streams can drain, then escalates.
func terminateProcess(process *os.Process, pid int) error {
	if err := process.Signal(syscall.SIGTERM); err != nil {
		return err
	}
	deadline := time.Now().Add(10 * time.Second)
	for processAlive(pid) && time.Now().Before(deadline) {
		time.Sleep(100 * time.Millisecond)
	}
	if processAlive(pid) {
		return process.Kill()
	}
	return nil
}
