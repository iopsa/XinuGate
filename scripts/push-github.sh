#!/usr/bin/env bash
# Push main to GitHub and publish the next patch release.
#
# Default: bump the patch number of the latest vX.Y.Z tag (v0.2.0 -> v0.2.1).
# Explicit minor/major bump:
#   RELEASE_VERSION=v0.3.0 ./scripts/push-github.sh
#   ./scripts/push-github.sh v0.3.0
set -euo pipefail
cd "$(dirname "$0")/.."

repo="${GH_REPO:-iopsa/XinuGate}"
release_dir="${RELEASE_DIR:-/home/xinugate-release-v020}"

token="$(python3 - <<'PY'
import json
d = json.load(open('/root/.config/openchamber/github-auth.json'))
c = next(x for x in d['credentials'] if x.get('credentialId') == d['activeCredentialId'])
print(c['accessToken'])
PY
)"
export GH_TOKEN="$token"
auth="Authorization: Basic $(printf 'x-access-token:%s' "$token" | base64 -w0)"

# Resolve the latest published semver tag, then compute the target version.
latest="$(gh api "repos/$repo/tags" --paginate -q '.[].name' | python3 -c '
import sys

def parse(value):
    value = value.strip()
    if not value.startswith("v"):
        return None
    parts = value[1:].split(".")
    if len(parts) != 3 or not all(part.isdigit() for part in parts):
        return None
    return tuple(int(part) for part in parts)

versions = [item for item in map(parse, sys.stdin) if item]
print("v%d.%d.%d" % max(versions) if versions else "")
')"

version="$(python3 - "$latest" "${1:-${RELEASE_VERSION:-}}" "$repo" <<'PY'
import sys

def parse(value):
    value = value.strip()
    if not value.startswith("v"):
        return None
    parts = value[1:].split(".")
    if len(parts) != 3 or not all(part.isdigit() for part in parts):
        return None
    return tuple(int(part) for part in parts)

latest, requested = sys.argv[1], sys.argv[2]
current = parse(latest)

if requested:
    target = parse(requested)
    if target is None:
        raise SystemExit("invalid version %r; expected vX.Y.Z" % requested)
    if current and target <= current:
        raise SystemExit("version %s must be newer than latest %s" % (requested, latest))
else:
    if not current:
        raise SystemExit("no vX.Y.Z tag found on %s; pass a version explicitly" % sys.argv[3])
    target = (current[0], current[1], current[2] + 1)

print("v%d.%d.%d" % target)
PY
)"

if [[ "${DRY_RUN:-0}" == "1" ]]; then
  echo "dry-run: would release $version from $(git rev-parse --short HEAD) to $repo"
  exit 0
fi

# Never reuse a tag or release: that is what created the duplicate v0.2.0 drafts.
if git -c "http.extraHeader=$auth" ls-remote --exit-code --tags origin "refs/tags/$version" >/dev/null 2>&1; then
  echo "error: tag $version already exists on origin; choose a higher version" >&2
  exit 1
fi
release_ids="$(gh api "repos/$repo/releases" --paginate -q '.[] | [.id, .tag_name] | @tsv' \
  | awk -F '\t' -v tag="$version" '$2 == tag { print $1 }' | paste -sd, -)"
if [[ -n "$release_ids" ]]; then
  echo "error: release for $version already exists (id: $release_ids)" >&2
  exit 1
fi

parent="$(git -c "http.extraHeader=$auth" ls-remote origin refs/heads/main | awk '{print $1}')"
if [[ -z "$parent" ]]; then
  echo "error: could not resolve origin/main" >&2
  exit 1
fi

# Stage the synced tree in a temporary index so the GitHub commit carries the
# release version without leaving an uncommitted change in the working tree.
tmp_index="$(mktemp)"
trap 'rm -f "$tmp_index"' EXIT
GIT_INDEX_FILE="$tmp_index" git read-tree HEAD
version_blob="$(printf '%s\n' "${version#v}" | git hash-object -w --stdin)"
GIT_INDEX_FILE="$tmp_index" git update-index --add --cacheinfo "100644,$version_blob,VERSION"
tree="$(GIT_INDEX_FILE="$tmp_index" git write-tree)"
commit="$(git commit-tree "$tree" -p "$parent" -m "chore: sync to GitHub ($version)")"
git -c "http.extraHeader=$auth" push origin "$commit:refs/heads/main"

timestamp="$(date +%s)"
timezone="$(date +%z)"
raw="object $commit
type commit
tag $version
tagger XinuGate <maintainer@gitea.com> $timestamp $timezone

XinuGate $version
"
tagobj="$(printf '%s' "$raw" | git hash-object -t tag -w --stdin)"
git -c "http.extraHeader=$auth" push origin "$tagobj:refs/tags/$version"

notes="XinuGate $version - verify downloads with SHA256SUMS.txt."
assets=()
if [[ -d "$release_dir" ]]; then
  for file in "$release_dir"/xinugate-* "$release_dir"/SHA256SUMS.txt; do
    [[ -f "$file" ]] && assets+=("$file")
  done
fi

if ((${#assets[@]} > 0)); then
  gh release create "$version" --repo "$repo" --title "XinuGate $version" \
    --notes "$notes" "${assets[@]}"
else
  echo "warning: no assets in $release_dir; creating release without files" >&2
  gh release create "$version" --repo "$repo" --title "XinuGate $version" --notes "$notes"
fi

echo "GitHub synced: main $commit, tag/release $version"
echo "Build matching assets with VERSION=${version#v} make build"
