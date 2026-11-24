package cmd

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"xinugate/internal/buildinfo"
	"xinugate/internal/config/appenv"
)

const (
	releaseBase = "https://gitea.com/xinu/XinuGate/releases"
)

// RunCommand dispatches a daemon CLI subcommand. It returns the process exit code.
func RunCommand(name string, args []string) (int, error) {
	switch name {
	case "version":
		fmt.Printf("XinuGate v%s\n", buildinfo.Version)
		return 0, nil
	case "start":
		return report(StartDaemon(args))
	case "stop":
		return report(StopDaemon())
	case "restart":
		if err := StopDaemon(); err != nil {
			return 1, err
		}
		return report(StartDaemon(args))
	case "status":
		return report(PrintStatus())
	case "logs":
		return report(TailLogs(args))
	case "update":
		return report(SelfUpdate(args))
	case "service":
		return report(ServiceCommand(args))
	case "config":
		return report(ConfigCommand(args))
	default:
		return 2, fmt.Errorf("unknown command %q", name)
	}
}

func report(err error) (int, error) {
	if err != nil {
		return 1, err
	}
	return 0, nil
}

func paths() (pidPath, logPath string, err error) {
	s, err := appenv.Load()
	if err != nil {
		return "", "", err
	}
	runDir := filepath.Join(s.DataDir, "run")
	if err = os.MkdirAll(runDir, 0o700); err != nil {
		return "", "", fmt.Errorf("create run directory: %w", err)
	}
	return filepath.Join(runDir, "gateway.pid"), filepath.Join(runDir, "gateway.log"), nil
}

func readPID() (int, error) {
	pidPath, _, err := paths()
	if err != nil {
		return 0, err
	}
	data, err := os.ReadFile(pidPath)
	if err != nil {
		if os.IsNotExist(err) {
			return 0, nil
		}
		return 0, err
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(data)))
	if err != nil {
		return 0, nil // stale or corrupt pid file
	}
	if !processAlive(pid) {
		_ = os.Remove(pidPath)
		return 0, nil
	}
	return pid, nil
}

func processAlive(pid int) bool {
	return processAlivePlatform(pid)
}

// StartDaemon starts the server in the background. A second start is refused.
func StartDaemon(args []string) error {
	if pid, err := readPID(); err != nil {
		return err
	} else if pid > 0 {
		return fmt.Errorf("XinuGate is already running (pid %d); use 'xinugate stop' first", pid)
	}
	pidPath, logPath, err := paths()
	if err != nil {
		return err
	}
	envSettings, err := appenv.Load()
	if err != nil {
		return err
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	logFile, err := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return fmt.Errorf("open log file: %w", err)
	}
	cmdArgs := make([]string, 0, len(args))
	for _, arg := range args {
		if arg == "-d" || arg == "--background" {
			continue
		}
		cmdArgs = append(cmdArgs, arg)
	}
	proc := exec.Command(exe, cmdArgs...)
	proc.Stdout = logFile
	proc.Stderr = logFile
	proc.Dir = envSettings.DataDir
	setDetach(proc)
	if err = proc.Start(); err != nil {
		_ = logFile.Close()
		return fmt.Errorf("start daemon: %w", err)
	}
	if err = os.WriteFile(pidPath, []byte(strconv.Itoa(proc.Process.Pid)), 0o600); err != nil {
		_ = proc.Process.Kill()
		_ = logFile.Close()
		return fmt.Errorf("write pid file: %w", err)
	}
	_ = logFile.Close()
	fmt.Printf("XinuGate started (pid %d). Logs: %s\n", proc.Process.Pid, logPath)
	return nil
}

// StopDaemon gracefully stops the background server.
func StopDaemon() error {
	pid, err := readPID()
	if err != nil {
		return err
	}
	if pid == 0 {
		return errors.New("XinuGate is not running")
	}
	process, err := os.FindProcess(pid)
	if err != nil {
		return err
	}
	if err = terminateProcess(process, pid); err != nil {
		return err
	}
	pidPath, _, _ := paths()
	_ = os.Remove(pidPath)
	fmt.Println("XinuGate stopped")
	return nil
}

// PrintStatus prints the daemon status.
func PrintStatus() error {
	pid, err := readPID()
	if err != nil {
		return err
	}
	_, logPath, err := paths()
	if err != nil {
		return err
	}
	s, err := appenv.Load()
	if err != nil {
		return err
	}
	if pid == 0 {
		fmt.Printf("XinuGate is not running\nPort: %d\nDashboard: %s\nLog: %s\nVersion: v%s\n", s.Port, s.DashboardURL(), logPath, buildinfo.Version)
		return nil
	}
	fmt.Printf("XinuGate is running (pid %d)\nPort: %d\nDashboard: %s\nLog: %s\nVersion: v%s\n", pid, s.Port, s.DashboardURL(), logPath, buildinfo.Version)
	return nil
}

// TailLogs prints the daemon log, optionally following it.
func TailLogs(args []string) error {
	fs := flag.NewFlagSet("logs", flag.ContinueOnError)
	follow := fs.Bool("f", false, "follow log output")
	lines := fs.Int("n", 100, "number of lines to show")
	if err := fs.Parse(args); err != nil {
		return err
	}
	_, logPath, err := paths()
	if err != nil {
		return err
	}
	f, err := os.Open(logPath)
	if err != nil {
		return fmt.Errorf("open log: %w", err)
	}
	defer func() { _ = f.Close() }()
	if *lines > 0 {
		scanner := bufio.NewScanner(f)
		all := make([]string, 0, *lines)
		for scanner.Scan() {
			all = append(all, scanner.Text())
			if len(all) > *lines {
				all = all[1:]
			}
		}
		for _, line := range all {
			fmt.Println(line)
		}
	}
	if !*follow {
		return nil
	}
	for {
		line, errRead := bufio.NewReader(f).ReadString('\n')
		if errRead == io.EOF {
			time.Sleep(200 * time.Millisecond)
			continue
		}
		if errRead != nil {
			return errRead
		}
		fmt.Print(line)
	}
}

// SelfUpdate downloads a release asset and replaces the binary after checksum verification.
func SelfUpdate(args []string) error {
	fs := flag.NewFlagSet("update", flag.ContinueOnError)
	versionFlag := fs.String("version", "", "version to install (default: latest)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	version := strings.TrimSpace(*versionFlag)
	if version == "" {
		version = os.Getenv("VERSION")
	}
	if version == "" {
		version = "v" + buildinfo.Version
	}
	if !strings.HasPrefix(version, "v") {
		version = "v" + version
	}
	asset := fmt.Sprintf("xinugate-%s-%s-%s", version, runtime.GOOS, runtime.GOARCH)
	if runtime.GOOS == "windows" {
		asset += ".exe"
	}
	base := strings.TrimSpace(os.Getenv("XINUGATE_GITEA_BASE"))
	if base == "" {
		base = releaseBase
	}
	base += "/download/" + version + "/"
	client := &http.Client{}
	checksums, err := download(client, base+"SHA256SUMS.txt")
	if err != nil {
		return fmt.Errorf("download checksums: %w", err)
	}
	want := findChecksum(string(checksums), asset)
	if want == "" {
		return fmt.Errorf("no checksum for asset %s", asset)
	}
	binary, err := download(client, base+asset)
	if err != nil {
		return fmt.Errorf("download asset: %w", err)
	}
	sum := sha256.Sum256(binary)
	if got := hex.EncodeToString(sum[:]); got != want {
		return fmt.Errorf("checksum mismatch: got %s, want %s", got, want)
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	tmp := exe + ".new"
	if err = os.WriteFile(tmp, binary, 0o755); err != nil {
		return fmt.Errorf("write update: %w", err)
	}
	if err = os.Rename(tmp, exe); err != nil {
		return fmt.Errorf("replace binary: %w (rename the old binary manually)", err)
	}
	fmt.Printf("XinuGate updated to %s\n", version)
	return nil
}

func download(client *http.Client, url string) ([]byte, error) {
	resp, err := client.Get(url)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d for %s", resp.StatusCode, url)
	}
	return io.ReadAll(resp.Body)
}

func findChecksum(contents, asset string) string {
	for _, line := range strings.Split(contents, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		if strings.TrimPrefix(fields[1], "./") == asset {
			return strings.ToLower(fields[0])
		}
	}
	return ""
}

// ServiceCommand manages the OS service integration.
func ServiceCommand(args []string) error {
	if len(args) == 0 {
		return errors.New("usage: xinugate service install|uninstall|start|stop|restart|status [--backend NAME]")
	}
	action := args[0]
	backend := ""
	for i := 1; i < len(args); i++ {
		if (args[i] == "--backend" || args[i] == "-b") && i+1 < len(args) {
			backend = args[i+1]
			i++
		}
	}
	if backend == "" {
		switch runtime.GOOS {
		case "linux":
			backend = "systemd-user"
		case "darwin":
			backend = "launchd"
		case "windows":
			backend = "scheduled-task"
		default:
			backend = "cron"
		}
	}
	if runtime.GOOS == "linux" && backend == "openrc" {
		return errors.New("OpenRC service install requires root; use 'cron' or 'runit' instead")
	}
	switch action {
	case "install":
		return installService(backend)
	case "uninstall":
		return manageService(backend, "uninstall")
	case "start", "stop", "restart", "status":
		return manageService(backend, action)
	default:
		return fmt.Errorf("unknown service action %q", action)
	}
}

func serviceUnit() string {
	exe, _ := os.Executable()
	return fmt.Sprintf(`[Unit]
Description=XinuGate AI Gateway
After=network.target

[Service]
Type=simple
ExecStart=%s
Restart=on-failure

[Install]
WantedBy=default.target
`, exe)
}

func installService(backend string) error {
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	var path, content string
	switch backend {
	case "systemd-user":
		path = filepath.Join(home, ".config", "systemd", "user", "xinugate.service")
		content = serviceUnit()
	case "launchd":
		path = filepath.Join(home, "Library", "LaunchAgents", "com.xinu.xinugate.plist")
		exe, _ := os.Executable()
		content = fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>com.xinu.xinugate</string>
<key>ProgramArguments</key><array><string>%s</string></array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/></dict></plist>
`, exe)
	case "cron":
		path = filepath.Join(home, ".config", "xinugate", "cron.txt")
		exe, _ := os.Executable()
		content = fmt.Sprintf("@reboot %s start >> %%s 2>&1\n", exe)
	case "runit":
		path = filepath.Join(home, "service", "xinugate", "run")
		exe, _ := os.Executable()
		content = "#!/bin/sh\nexec " + exe + "\n"
	case "scheduled-task":
		return errors.New("Windows scheduled task install requires an Administrator console; run as the same user")
	default:
		return fmt.Errorf("unsupported service backend %q", backend)
	}
	if err = os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	if err = os.WriteFile(path, []byte(content), 0o600); err != nil {
		return err
	}
	fmt.Printf("Service definition written to %s (backend: %s)\n", path, backend)
	if err = manageService(backend, "enable"); err != nil {
		// A headless container has no user systemd bus; the unit file is still
		// valid and can be enabled later on the user's desktop session.
		fmt.Printf("warning: could not enable the service automatically: %v\n", err)
		fmt.Println("Run 'systemctl --user daemon-reload && systemctl --user enable --now xinugate.service' when a user session is available.")
	}
	return nil
}

func manageService(backend, action string) error {
	var args []string
	switch backend {
	case "systemd-user":
		switch action {
		case "enable":
			args = []string{"--user", "daemon-reload"}
			if err := runSystemctl(args); err != nil {
				return err
			}
			args = []string{"--user", "enable", "--now", "xinugate.service"}
		case "uninstall":
			args = []string{"--user", "disable", "--now", "xinugate.service"}
		default:
			args = append([]string{"--user", action}, "xinugate.service")
		}
		return runSystemctl(args)
	case "launchd":
		label := "com.xinu.xinugate"
		if action == "enable" {
			return nil
		}
		if action == "uninstall" {
			action = "unload"
		}
		return runCommand("launchctl", action, filepath.Join(os.Getenv("HOME"), "Library", "LaunchAgents", label+".plist"))
	case "scheduled-task":
		return errors.New("Windows service actions require schtasks from an Administrator console")
	default:
		fmt.Printf("Service backend %q: %s written; manage it manually (cron/runit).\n", backend, action)
		return nil
	}
}

func runSystemctl(args []string) error {
	return runCommand("systemctl", args...)
}

func runCommand(name string, args ...string) error {
	cmd := exec.Command(name, args...)
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	return cmd.Run()
}
