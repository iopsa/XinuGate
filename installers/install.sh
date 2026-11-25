#!/usr/bin/env bash
# XinuGate installer for Linux and macOS.
#
# Downloads a release binary from Gitea, verifies its SHA-256 checksum,
# installs it locally and prints the first-run setup steps. By default it
# never touches a service or generates credentials by itself; pass
# --install-service (Linux, root) to also install and (re)start a systemd
# unit, or --no-service to select the default explicitly.
#
#   curl -fsSL https://gitea.com/xinu/XinuGate/raw/branch/main/installers/install.sh | bash
#   curl -fsSL https://gitea.com/xinu/XinuGate/raw/branch/main/installers/install.sh | bash -s -- --install-service
#
# Environment overrides:
#   VERSION=v0.2.0     Pin a release (default: latest Gitea release)
#   XINUGATE_NOAVX=1   Force the -noavx build on amd64
#   XINUGATE_BIN_DIR   Override the installation directory
#   DATA_DIR           Override the data directory
set -euo pipefail

GITEA_BASE="${XINUGATE_GITEA_BASE:-https://gitea.com}"
GITEA_REPO="${XINUGATE_GITEA_REPO:-xinu/XinuGate}"
GITEA_API="${GITEA_BASE}/api/v1/repos/${GITEA_REPO}"
GITEA_RELEASES="${GITEA_BASE}/${GITEA_REPO}/releases"

log() { printf '%s\n' "$*"; }
fail() { printf 'error: %s\n' "$*" >&2; exit 1; }

detect_os() {
  local name
  name="$(uname -s)"
  case "$name" in
    Linux*) printf 'linux\n' ;;
    Darwin*) printf 'darwin\n' ;;
    *) fail "unsupported operating system: ${name}" ;;
  esac
}

detect_arch() {
  local name
  name="$(uname -m)"
  case "$name" in
    x86_64|amd64) printf 'amd64\n' ;;
    aarch64|arm64) printf 'arm64\n' ;;
    *) fail "unsupported architecture: ${name}" ;;
  esac
}

# Returns success (0) when the -noavx asset must be used.
cpu_needs_noavx() {
  local os="$1" arch="$2" forced="no"
  [[ "$arch" == "amd64" ]] || return 1

  case "${XINUGATE_NOAVX:-}" in
    1|true|TRUE|yes|YES|on|ON) forced="yes" ;;
    0|false|FALSE|no|NO|off|OFF) ;;
  esac

  # No -noavx macOS asset is published; always keep the standard build.
  if [[ "$os" == "darwin" ]]; then
    if [[ "$forced" == "yes" ]] || { command -v sysctl >/dev/null 2>&1 &&
       ! sysctl -n machdep.cpu.leaf7_features 2>/dev/null | grep -qi 'avx2'; }; then
      log "warning: no -noavx macOS asset is published; using the standard build"
    fi
    return 1
  fi

  if [[ "$forced" == "yes" ]]; then
    return 0
  fi
  if [[ -r /proc/cpuinfo ]] && ! grep -qi 'avx2' /proc/cpuinfo; then
    return 0
  fi
  return 1
}

normalize_version() {
  local version="$1"
  [[ "$version" == v* ]] || version="v${version}"
  [[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+([-.][0-9A-Za-z.-]+)?$ ]] ||
    fail "invalid version: ${version}"
  printf '%s\n' "$version"
}

latest_version() {
  local body tag
  if command -v curl >/dev/null 2>&1; then
    body="$(curl -fsSL --retry 3 --connect-timeout 15 "${GITEA_API}/releases/latest")" ||
      fail "could not query the latest release from ${GITEA_API}"
  elif command -v wget >/dev/null 2>&1; then
    body="$(wget -qO- "${GITEA_API}/releases/latest")" ||
      fail "could not query the latest release from ${GITEA_API}"
  else
    fail "curl or wget is required"
  fi
  tag="$(printf '%s' "$body" | tr ',' '\n' |
    grep -o '"tag_name"[[:space:]]*:[[:space:]]*"[^"]*"' | head -n 1 | cut -d '"' -f 4)"
  [[ -n "$tag" ]] || fail "could not find tag_name in the latest release response"
  normalize_version "$tag"
}

asset_name() {
  local version="$1" os="$2" arch="$3" noavx="$4"
  local asset="xinugate-${version}-${os}-${arch}"
  if [[ "$noavx" == "yes" ]]; then
    if [[ "$os" == "windows" ]]; then
      asset="${asset}.exe-noavx"
    else
      asset="${asset}-noavx"
    fi
  elif [[ "$os" == "windows" ]]; then
    asset="${asset}.exe"
  fi
  printf '%s\n' "$asset"
}

download() {
  local url="$1" output="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 --connect-timeout 15 -o "$output" "$url" || fail "download failed: ${url}"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$output" "$url" || fail "download failed: ${url}"
  else
    fail "curl or wget is required"
  fi
}

verify_checksum() {
  local file="$1" sums="$2" name="$3"
  local line expected actual
  line="$(awk -v wanted="$name" '$2 == wanted || $2 == "*" wanted { print; exit }' "$sums")"
  [[ -n "$line" ]] || fail "no SHA-256 entry for ${name} in SHA256SUMS.txt"
  expected="$(printf '%s' "$line" | awk '{print $1}' | tr '[:upper:]' '[:lower:]')"
  [[ "$expected" =~ ^[0-9a-f]{64}$ ]] || fail "invalid SHA-256 entry for ${name}"

  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$file" | awk '{print $1}')"
  elif command -v shasum >/dev/null 2>&1; then
    actual="$(shasum -a 256 "$file" | awk '{print $1}')"
  else
    fail "sha256sum or shasum is required to verify the download"
  fi
  actual="$(printf '%s' "$actual" | tr '[:upper:]' '[:lower:]')"
  [[ "$actual" == "$expected" ]] || fail "SHA-256 mismatch for ${name}: expected ${expected}, got ${actual}"
  log "SHA-256 verified for ${name}"
}

# Service installation is opt-in and Linux-only. The installer never
# touches a service by default; --install-service writes a systemd unit
# matching what v0.2.0 honors (bare binary plus DATA_DIR; no --config flag,
# no SQLITESTORE_* variables, no config.yaml is generated - the binary
# seeds its SQLite config document on first run) and (re)starts it.
# --no-service selects the default explicitly, for scripts migrating from
# the old installer. The old installer stopped the service without
# starting it again; this script never performs a bare stop: an active
# service is restarted, an inactive one is started.
WANT_SERVICE=0
WANT_NO_SERVICE=0
for arg in "$@"; do
  case "$arg" in
    --install-service) WANT_SERVICE=1 ;;
    --no-service) WANT_NO_SERVICE=1 ;;
    -h|--help)
      log "Usage: install.sh [--install-service|--no-service]"
      log "  --install-service  Install and (re)start a systemd service (Linux, root only)"
      log "  --no-service       Do not touch any service (default)"
      exit 0
      ;;
    *) fail "unknown argument: ${arg} (see --help)" ;;
  esac
done
if [[ "$WANT_SERVICE" == "1" && "$WANT_NO_SERVICE" == "1" ]]; then
  fail "--install-service and --no-service are mutually exclusive"
fi

install_service() {
  local bin_dir="$1" data_path="$2"
  [[ "$OS" == "linux" ]] || fail "--install-service is only supported on Linux"
  [[ "$(id -u)" == "0" ]] || fail "--install-service requires root (run with sudo)"
  command -v systemctl >/dev/null 2>&1 || fail "systemctl is required for --install-service"
  local unit_path="/etc/systemd/system/xinugate.service"
  cat > "$unit_path" <<EOF
[Unit]
Description=XinuGate AI Gateway
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${data_path}
Environment=DATA_DIR=${data_path}
ExecStart=${bin_dir}/xinugate
Restart=on-failure
RestartSec=3
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
EOF
  chmod 0644 "$unit_path"
  systemctl daemon-reload
  systemctl enable xinugate.service >/dev/null
  if systemctl is-active --quiet xinugate.service; then
    systemctl restart xinugate.service
    log "Restarted xinugate.service"
  else
    systemctl start xinugate.service
    log "Started xinugate.service"
  fi
}

OS="$(detect_os)"
ARCH="$(detect_arch)"

NOAVX="no"
if cpu_needs_noavx "$OS" "$ARCH"; then
  NOAVX="yes"
fi

if [[ -n "${VERSION:-}" ]]; then
  RELEASE_VERSION="$(normalize_version "$VERSION")"
else
  RELEASE_VERSION="$(latest_version)"
fi

ASSET="$(asset_name "$RELEASE_VERSION" "$OS" "$ARCH" "$NOAVX")"

WORK_DIR="$(mktemp -d)"
TEMP_INSTALL=""
cleanup() {
  rm -rf "$WORK_DIR"
  if [[ -n "$TEMP_INSTALL" ]]; then
    rm -f "$TEMP_INSTALL"
  fi
}
trap cleanup EXIT
log "Downloading ${ASSET} from ${GITEA_RELEASES} ..."
download "${GITEA_RELEASES}/download/${RELEASE_VERSION}/${ASSET}" "${WORK_DIR}/${ASSET}"
download "${GITEA_RELEASES}/download/${RELEASE_VERSION}/SHA256SUMS.txt" "${WORK_DIR}/SHA256SUMS.txt"
verify_checksum "${WORK_DIR}/${ASSET}" "${WORK_DIR}/SHA256SUMS.txt" "$ASSET"

if [[ "$OS" == "linux" ]]; then
  INSTALL_DIR="${XINUGATE_BIN_DIR:-${HOME}/.local/bin}"
else
  if [[ -n "${XINUGATE_BIN_DIR:-}" ]]; then
    INSTALL_DIR="$XINUGATE_BIN_DIR"
  elif [[ -d /usr/local/bin && -w /usr/local/bin ]]; then
    INSTALL_DIR=/usr/local/bin
  else
    INSTALL_DIR="${HOME}/.local/bin"
  fi
fi

if [[ -n "${DATA_DIR:-}" ]]; then
  DATA_PATH="$DATA_DIR"
elif [[ -n "${XDG_DATA_HOME:-}" ]]; then
  DATA_PATH="${XDG_DATA_HOME}/xinugate"
else
  DATA_PATH="${HOME}/xinugate"
fi

mkdir -p "$INSTALL_DIR" "$DATA_PATH"
TEMP_INSTALL="${INSTALL_DIR}/.xinugate-new.$$"
cp "$WORK_DIR/$ASSET" "$TEMP_INSTALL"
chmod 0755 "$TEMP_INSTALL"
if [[ -f "${INSTALL_DIR}/xinugate" ]] && cmp -s "$TEMP_INSTALL" "${INSTALL_DIR}/xinugate"; then
  log "xinugate ${RELEASE_VERSION} is already installed at ${INSTALL_DIR}/xinugate"
  rm -f "$TEMP_INSTALL"
  TEMP_INSTALL=""
else
  mv -f "$TEMP_INSTALL" "${INSTALL_DIR}/xinugate"
  TEMP_INSTALL=""
  log "Installed ${RELEASE_VERSION} to ${INSTALL_DIR}/xinugate"
fi

if [[ "$WANT_SERVICE" == "1" ]]; then
  install_service "$INSTALL_DIR" "$DATA_PATH"
fi

case ":${PATH}:" in
  *":${INSTALL_DIR}:"*) ;;
  *) log "Add the install directory to your PATH: export PATH=\"${INSTALL_DIR}:\$PATH\"" ;;
esac

log ""
if [[ "$WANT_SERVICE" == "1" ]]; then
  log "Service installed: xinugate.service is running with DATA_DIR=${DATA_PATH}."
  log "  Open http://127.0.0.1:20128/ and finish setup in the Web UI."
  log "  Manage it with: systemctl status xinugate.service"
else
  log "First-run setup (no service was started):"
log "  1. Optionally set credentials before the first run:"
log "       export INITIAL_PASSWORD='choose-a-login-key'"
log "       export XINUGATE_API_KEY='choose-a-client-key'"
log "  2. Run XinuGate once with the data directory:"
log "       export DATA_DIR='${DATA_PATH}'"
log "       '${INSTALL_DIR}/xinugate'"
log "     It prints the login key and client API key on first run."
log "  3. Open http://127.0.0.1:20128/ and finish setup in the Web UI."
fi
log ""
log "Data directory: ${DATA_PATH}"
