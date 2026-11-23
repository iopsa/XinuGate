#!/usr/bin/env bash
# Push main + tag v0.2.0 to GitHub with .gitea/ excluded.
# Gitea Actions config stays on Gitea/Codeberg/GitLab only; GitHub never sees it.
set -euo pipefail
cd "$(dirname "$0")/.."

TOKEN="$(python3 - <<'PY'
import json
d = json.load(open('/root/.config/openchamber/github-auth.json'))
c = next(x for x in d['credentials'] if x.get('credentialId') == d['activeCredentialId'])
print(c['accessToken'])
PY
)"
AUTH="Authorization: Basic $(printf 'x-access-token:%s' "$TOKEN" | base64 -w0)"

parent="$(git -c "http.extraHeader=$AUTH" ls-remote origin refs/heads/main | awk '{print $1}')"
index="$(mktemp)"
trap 'rm -f "$index"' EXIT
GIT_INDEX_FILE="$index" git read-tree HEAD
GIT_INDEX_FILE="$index" git rm -r --cached -q --ignore-unmatch .gitea
tree="$(GIT_INDEX_FILE="$index" git write-tree)"

commit="$(git commit-tree "$tree" -p "$parent" -m "chore: sync to GitHub (exclude .gitea)")"
git -c "http.extraHeader=$AUTH" push origin "$commit:refs/heads/main"

raw="object $commit
type commit
tag v0.2.0
tagger XinuGate <maintainer@gitea.com> 1763911600 +0700

XinuGate v0.2.0
"
tagobj="$(printf '%s' "$raw" | git hash-object -t tag -w --stdin)"
git -c "http.extraHeader=$AUTH" push origin ":refs/tags/v0.2.0"
git -c "http.extraHeader=$AUTH" push origin "$tagobj:refs/tags/v0.2.0"

# Recreate the release if deleting the tag removed it.
if ! GH_TOKEN="$TOKEN" gh api repos/iopsa/XinuGate/releases/tags/v0.2.0 >/dev/null 2>&1; then
  dir="${RELEASE_DIR:-/home/xinugate-release-v020}"
  if [[ -d "$dir" ]]; then
    GH_TOKEN="$TOKEN" gh release create v0.2.0 --repo iopsa/XinuGate --title "XinuGate v0.2.0" \
      --notes "XinuGate v0.2.0 - verify downloads with SHA256SUMS.txt." \
      "$dir"/xinugate-* "$dir"/SHA256SUMS.txt
  else
    echo "warning: release assets dir $dir not found; create the release manually" >&2
  fi
fi
echo "GitHub synced without .gitea (main $commit)"
