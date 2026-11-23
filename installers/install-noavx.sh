#!/usr/bin/env bash
# XinuGate installer wrapper: forces the portable -noavx amd64 build.
set -euo pipefail

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"

if [[ -f "${SCRIPT_DIR}/install.sh" ]]; then
  XINUGATE_NOAVX=1 exec bash "${SCRIPT_DIR}/install.sh" "$@"
fi

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT
URL="https://gitea.com/xinu/XinuGate/raw/branch/main/installers/install.sh"
if command -v curl >/dev/null 2>&1; then
  curl -fsSL --retry 3 "$URL" -o "${WORK_DIR}/install.sh"
elif command -v wget >/dev/null 2>&1; then
  wget -q -O "${WORK_DIR}/install.sh" "$URL"
else
  printf 'error: curl or wget is required\n' >&2
  exit 1
fi
chmod 0755 "${WORK_DIR}/install.sh"
XINUGATE_NOAVX=1 exec bash "${WORK_DIR}/install.sh" "$@"
