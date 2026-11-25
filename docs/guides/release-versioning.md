# Release versioning

XinuGate uses semantic versions `vMAJOR.MINOR.PATCH`. GitHub releases are
published by `scripts/push-github.sh`; GitHub Actions is not used.

## Default: automatic patch bump

```bash
./scripts/push-github.sh
```

The script reads the latest `vX.Y.Z` tag from GitHub and publishes the next
patch version. For example, `v0.2.0` becomes `v0.2.1`, then `v0.2.2`.

Use `DRY_RUN=1 ./scripts/push-github.sh` to preview the target version without
pushing a commit, tag, or release.

## Explicit minor or major bump

Only bump the minor or major number when the change is intentionally large.
Pass the exact version as an argument or through `RELEASE_VERSION`:

```bash
./scripts/push-github.sh v0.3.0
# or
RELEASE_VERSION=v0.3.0 ./scripts/push-github.sh
```

The requested version must be newer than the latest tag. Reusing or
overwriting an existing tag/release is rejected.

## Release assets and binary version

The script uploads binaries from `RELEASE_DIR` (default:
`/home/xinugate-release-v020`) when that directory contains files. Build
matching assets before running the release script:

```bash
VERSION=0.2.1 make build
```

The synced GitHub commit also carries the matching `VERSION` file, even when
the local working tree is left untouched.
