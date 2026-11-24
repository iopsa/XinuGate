# XinuGate — a self-hosted AI gateway that gives developers one endpoint for many providers

![XinuGate dashboard preview](assets/dashboard.png)

*XinuGate dashboard (live Web UI).*

## Why XinuGate?

- **Many accounts, many APIs.** You juggle OAuth logins and API keys from several providers → XinuGate unifies them behind one endpoint and one API key.
- **Provider formats differ.** Each app needs its own base URL and headers → XinuGate translates requests so your app talks to a single OpenAI-compatible API.
- **Free-tier accounts are easy to waste.** Keys get rate-limited or forgotten → a catalog view and per-model toggles let you choose exactly what to expose.
- **Config files are brittle.** Editing YAML by hand breaks on upgrade → settings live in the Web UI and in environment variables, with SQLite storage.
- **You want control.** Cloud relays see your traffic → XinuGate runs on your machine and keeps your data in your own data directory.

## How It Works

```
AI App  ->  XinuGate  ->  Provider
 (your      (one local    (OAuth account
  tool)      endpoint)     or API key)
```

XinuGate receives a standard request, picks an available credential, translates the call, and returns the provider's answer. From your app's point of view, nothing changed except the base URL.

## Quick Start (3 steps)

1. Install with one command (Linux/macOS):

   ```bash
   curl -fsSL https://gitea.com/xinu/XinuGate/raw/branch/main/installers/install.sh | sh
   ```

2. Open `http://localhost:20128/` and sign in with the password from the installer (or the `INITIAL_PASSWORD` you set). Go to **AI Providers** and connect a free provider using OAuth or an API key.

3. Point your app at `http://localhost:20128/v1` with your `XINUGATE_API_KEY`. Example model: `tencent/hy4-flash:free`.

## Installation

Binary downloads and checksums are on the [v0.2.0 release page](https://gitea.com/xinu/XinuGate/releases/tag/v0.2.0). Each installer downloads the right archive and starts the background service.

### Linux

```bash
curl -fsSL https://gitea.com/xinu/XinuGate/raw/branch/main/installers/install.sh | sh
xinugate status
```

### macOS

```bash
curl -fsSL https://gitea.com/xinu/XinuGate/raw/branch/main/installers/install.sh | sh
xinugate status
```

### Windows

Run in PowerShell:

```powershell
irm https://gitea.com/xinu/XinuGate/raw/branch/main/installers/install.ps1 | iex
xinugate status
```

### CPUs without AVX

Use the static installer; it downloads the no-AVX build:

```bash
curl -fsSL https://gitea.com/xinu/XinuGate/raw/branch/main/installers/install-noavx.sh | sh
xinugate status
```

### Docker

Set your environment in `.env`, mount a data directory, then start:

```bash
echo 'DATA_DIR=/data/xinugate' >> .env
docker compose -f docker/docker-compose.yml up -d
docker compose -f docker/docker-compose.yml logs -f
```

The compose file reads `.env` and mounts `DATA_DIR` as a volume, so your database survives container restarts.

## CLI Commands

| Command | Purpose |
| --- | --- |
| `xinugate` | Run in the foreground |
| `xinugate start` | Start the background service |
| `xinugate stop` | Stop the background service |
| `xinugate restart` | Restart the background service |
| `xinugate status` | Show service status |
| `xinugate logs [-f] [-n 100]` | Show logs; `-f` follows, `-n` sets the number of lines |
| `xinugate version` | Print the installed version |
| `xinugate update` | Update to the latest release |
| `xinugate service install\|uninstall\|start\|stop\|restart\|status` | Manage the OS service |
| `xinugate config get [path]` | Read the SQLite config document or one path |
| `xinugate config set <path> <value>` | Update one scalar path in the config document |
| `xinugate config edit` | Edit the config document with `$EDITOR` (validates on save) |

## Configuration

The effective configuration is the document stored in SQLite (`$DATA_DIR/db/data.sqlite`, table `config_documents`). It is edited through the Web UI, the management API, or `xinugate config`; a fresh install never creates a runtime `config.yaml`.

Environment variables are only bootstrap overrides needed before the database can be opened, plus explicit overrides that always win at startup: `DATA_DIR`, `DB_PATH`, `ENCRYPTION_KEY`, `INITIAL_PASSWORD`, `PORT`, `XINUGATE_API_KEY`, and the optional `HOST`, `TRUSTED_PROXIES`, `LOG_LEVEL`, proxy flags and `MANAGEMENT_PASSWORD`. Everything else belongs in the config document.

Every unprefixed variable also accepts a `XINUGATE_` prefix (for example, `PORT` and `XINUGATE_PORT`). When both are set, the **unprefixed** value wins.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `20128` | HTTP port |
| `HOST` / `BIND_ADDR` | `0.0.0.0` | Bind address; `0.0.0.0` means all interfaces |
| `DATA_DIR` | `~/xinugate` (Linux/macOS), `%APPDATA%\xinugate` (Windows) | Root directory for all data |
| `DB_PATH` | `$DATA_DIR/db/data.sqlite` | SQLite database file |
| `INITIAL_PASSWORD` | empty | Password for the first Web UI login |
| `XINUGATE_API_KEY` | generated on first run if empty | Client API key used by your apps |
| `AUTO_UPDATE` | `false` | Automatic updates |
| `HTTP_PROXY` / `HTTPS_PROXY` | none | Outbound proxy for provider traffic |
| `TRUST_PROXY` / `TRUSTED_PROXIES` | `false` / empty | Trust reverse proxies and their addresses |
| `LOG_LEVEL` | `info` | Log verbosity |
| `XINUGATE_ENCRYPTION_KEY` | empty | Optional encryption at rest |

Data is stored in `$DATA_DIR/db/data.sqlite`. Back up this file together with your `.env`. A legacy `config.yaml` found in `DATA_DIR` is imported once and renamed to `config.yaml.imported`; the original is also copied to a `backup-migration-<timestamp>` directory before quota/credential import.

Direct `sqlite3` edits work when `ENCRYPTION_KEY` is empty. With encryption enabled, use `xinugate config get/set/edit` or the management API so the encryption key and validation are applied.

If `XINUGATE_ENCRYPTION_KEY` is empty, stored credentials are **not protected at rest**: anyone who can read the database can read them as plain text. Set a strong key before adding real credentials, and back up that key — losing it makes existing credentials unreadable. Encryption does not protect process memory or unsecured backups.

Example `.env`:

```dotenv
PORT=20128
HOST=0.0.0.0
DATA_DIR=/home/user/xinugate
DB_PATH=
INITIAL_PASSWORD=change-me
XINUGATE_API_KEY=
AUTO_UPDATE=false
HTTP_PROXY=
HTTPS_PROXY=
TRUST_PROXY=false
TRUSTED_PROXIES=
LOG_LEVEL=info
# XINUGATE_ENCRYPTION_KEY=
```

## Connect a Provider

**With OAuth**

1. In the Web UI, open **AI Providers** and choose an OAuth provider card.
2. Click **Login with OAuth** and approve the request in the browser window.
3. Open **Models**, fetch the catalog, and switch on the models you want to expose.

**With an API key**

1. In the Web UI, open **AI Providers** and choose **Add Custom Provider** (or a provider that uses keys).
2. Enter the base URL and API key, then save.
3. Open **Models**, fetch the catalog, and switch on the models you want to expose.

## Use It in Your App

Use the same settings everywhere:

| App | Base URL | API key | Example model |
| --- | --- | --- | --- |
| Claude Code | `http://localhost:20128/v1` | `XINUGATE_API_KEY` | `tencent/hy4-flash:free` |
| Cursor | `http://localhost:20128/v1` | `XINUGATE_API_KEY` | `tencent/hy4-flash:free` |
| Cline | `http://localhost:20128/v1` | `XINUGATE_API_KEY` | `tencent/hy4-flash:free` |

Test with curl:

```bash
curl http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer $XINUGATE_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"tencent/hy4-flash:free","messages":[{"role":"user","content":"Hello"}]}'
```

## FAQ

**Port 20128 is already in use.** Set `PORT` to a free port in `.env`, run `xinugate restart`, and use the new port in your app's base URL.

**I forgot my Web UI password.** Set a new `INITIAL_PASSWORD` in `.env` and run `xinugate restart`. Your data and API keys are unchanged.

**How do I update?** Run `xinugate update` (or re-run the installer), then check `xinugate version`. Your data directory is kept.

**How do I uninstall?** Run `xinugate service uninstall`, then remove the installed binary. Delete `DATA_DIR` only if you want to erase all data.

**Where is my data stored?** In `$DATA_DIR/db/data.sqlite`, with `DATA_DIR` defaulting to `~/xinugate` on Linux/macOS and `%APPDATA%\xinugate` on Windows.

**Can I migrate from an old YAML version?** Back up your old config and credential files first. Start v0.2.0 and use the import prompt on first run to bring them in. Keep the backup until you have confirmed everything works.

## Build from Source

Requirements: **Go 1.26+** and **Bun**.

```bash
bun install --frozen-lockfile
VERSION=0.2.0 make build
./xinugate
```

## License

MIT — see [LICENSE](LICENSE).
