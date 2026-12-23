# Configuration reference

Where Enderite keeps things, what listens where, and the settings you can change. You rarely need this page: the installer sets sensible values and remembers them when you update.

## Where things live

| Path | Contents |
|---|---|
| `/etc/enderite/` | Configuration and secrets (owned by `root:enderite`, mode 0640). |
| `/etc/enderite/api.env` | The API's settings, **including the master key**. Back it up. |
| `/etc/enderite/panel.env` | The panel's settings. |
| `/etc/enderite/daemon.json` | The daemon's settings (node id, shared secret, listen address). |
| `/etc/enderite/daemon.crt`, `daemon.key` | The daemon's TLS certificate, pinned by the panel. |
| `/etc/enderite/install.conf` | The choices you made at install (domain, TLS mode, ports), reused by `update.sh`. |
| `/etc/enderite/release-keys/` | Public keys trusted for signed updates. |
| `/opt/enderite/` | The built code. |
| `/opt/enderite-tools/` | Private Node.js, pnpm and Go used for building (system copies are never replaced). |
| `/usr/local/bin/enderite-daemon` | The daemon binary. |
| `/var/lib/enderite/` | Data: `servers/` (every server's files), `sftp/` (SFTP host key and account hashes), `quota/` (disk images when the hard quota is on), `db-backups/`, `updates/`, console logs. |
| `/var/backups/enderite/` | Database dumps written by `update.sh` and `uninstall.sh`. |

## Services

| systemd unit | What it runs |
|---|---|
| `enderite-api` | The API (also runs database migrations before it starts). |
| `enderite-panel` | The web panel. |
| `enderite-daemon` | The daemon for this machine. |
| `enderite-quota` | Root helper for hard disk quotas (only when the hard quota is on). |
| `enderite-tls` | Built-in HTTPS front (only with `--https`). |
| `enderite-redis` | A private Redis for Enderite (only when the installer chose a dedicated one). |

```bash
systemctl status enderite-api enderite-panel enderite-daemon
sudo systemctl restart enderite-api
journalctl -u enderite-api -u enderite-panel -u enderite-daemon -f
```

## Ports

| Port | What | Reachable from |
|---|---|---|
| **8480** | The panel in direct mode (or the next free port). | The people who use the panel. |
| **80 / 443** | nginx, when you use `--domain`, `--self-signed` or `--nginx`. | The people who use the panel. |
| 3000 | The panel process behind nginx (loopback). | This machine only. |
| 4000 | The API (loopback). | This machine only. |
| 8443 | The daemon. Loopback on a single-machine install; on a remote node it must be reachable from the panel machine only. | The panel machine. |
| 25565 to 25665 | Minecraft servers (default range per node). | Whoever you choose with each server's exposure. |
| 33000 to 33999 | Managed MariaDB and Redis instances. | This machine only. |
| 2022 (your choice) | SFTP, only when `sftpListen` is set in `daemon.json`. Not opened by the installer. | Whoever you allow in your firewall. See [SFTP](sftp.md). |

Change the loopback ports at install time with `--panel-port`, `--api-port` and `--daemon-port`.

## API settings (`/etc/enderite/api.env`)

The installer writes the first group. Restart `enderite-api` after editing the file.

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | set by installer | PostgreSQL connection string. |
| `REDIS_URL` | set by installer | Redis connection string. |
| `ENDERITE_MASTER_KEY` | generated | 32 random bytes, base64. Encrypts stored secrets (AES-256-GCM). **Never change or lose it.** |
| `PANEL_ORIGIN` | set by installer | The exact public URL of the panel, used for cookie, CSRF and WebSocket checks. |
| `API_HOST` / `API_PORT` | `127.0.0.1` / `4000` | Where the API listens. |
| `COOKIE_SECURE` | `true` when the URL is `https://` | Whether session cookies are HTTPS-only. |
| `ENDERITE_DB_BACKUP_DIR` | `/var/lib/enderite/db-backups` | Where database and Redis backups are stored. A different path needs a systemd drop-in with `ReadWritePaths=`. |

Optional settings you add yourself:

| Variable | Default | Meaning |
|---|---|---|
| `SESSION_TTL_HOURS` | `168` (7 days) | How long a sign-in lasts at most. |
| `API_KEY_RATE_PER_MINUTE` | `600` | How many requests one API token may make in a minute. `0` switches the limit off. |
| `ENDERITE_METRICS_INTERVAL_MS` | `30000` | How often server charts are sampled. |
| `ENDERITE_TRANSFER_DIR` | system temp directory | Scratch space for moving servers between nodes. Needs room for the largest server archive. |
| `ENDERITE_JAVA_IMAGE_TEMPLATE` | `eclipse-temurin:{major}-jre` | Docker image used for stock Java versions. |
| `ENDERITE_JAVA_RUNTIME_BASE_IMAGE` | `debian:bookworm-slim` | Image for servers that use an installed Java runtime. It needs the libraries a JDK expects. |
| `ENDERITE_MARIADB_IMAGE` / `ENDERITE_REDIS_IMAGE` | `mariadb:11.4` / `redis:7` | Images for managed databases. |
| `ENDERITE_DB_PORT_START` / `ENDERITE_DB_PORT_END` | `33000` / `33999` | Port range for managed databases (loopback only). |
| `ENDERITE_UPDATE_URL`, `ENDERITE_RELEASE_KEYS_DIR`, `ENDERITE_UPDATES_DIR` | none, `/etc/enderite/release-keys`, `/var/lib/enderite/updates` | In-panel update source and trust. |

Upstream addresses (for mirrors or testing) can be changed with `ENDERITE_MOJANG_MANIFEST_URL`, `ENDERITE_PAPER_API_URL`, `ENDERITE_MODRINTH_API_URL`, `ENDERITE_HANGAR_API_URL`,
`ENDERITE_SPIGET_API_URL`, `ENDERITE_SPIGOT_BUILDTOOLS_URL`, `ENDERITE_SPIGOT_VERSIONS_URL`, `ENDERITE_FABRIC_META_URL`, `ENDERITE_FORGE_PROMOTIONS_URL`,
`ENDERITE_FORGE_MAVEN_URL`, `ENDERITE_NEOFORGE_MAVEN_URL` and `ENDERITE_MCLOGS_API_URL` (where **Share log** uploads to). Leave them alone unless you run a mirror.

## Panel settings (`/etc/enderite/panel.env`)

| Variable | Meaning |
|---|---|
| `API_URL` | Where the panel forwards `/api` (the API's loopback address). |
| `NODE_ENV` | `production`. |

## Daemon settings (`/etc/enderite/daemon.json`)

| Key | Meaning |
|---|---|
| `nodeId`, `secret` | Who this node is and the shared signing secret, both issued by the panel. |
| `listen` | Address and port to listen on. Loopback by default; a remote node must listen on a reachable address. |
| `tls`, `certFile`, `keyFile` | HTTPS for the panel-to-daemon connection (always on in the installer's setup). |
| `dataRoot` | The only directory tree the daemon may touch on behalf of servers (`/var/lib/enderite`). |
| `dockerSocket` | Docker's socket (`/var/run/docker.sock`). |
| `containerUser` | The `uid:gid` Minecraft containers run as. |
| `sftpListen` | Switches on the built-in [SFTP](sftp.md) service, for example `"0.0.0.0:2022"`. Empty (default) = off. |
| `quota` | `off` (soft limit checked every 20 s) or `loop` (hard limit per server). |
| `extraDownloadHosts` | More hosts that plugins, installers and modpack files may be downloaded from. |
| `selfUpdate`, `releaseKeysDir` | Let the daemon replace itself with a signed binary (off by default; needs release keys). |

Restart with `sudo systemctl restart enderite-daemon`. Restarting the daemon does not stop running Minecraft containers.

## Command-line tools

The API has a small command line for recovery and scripting, run as the `enderite` user from `/opt/enderite/apps/api` with `/etc/enderite/api.env` loaded:

| Command | Does |
|---|---|
| `node dist/cli.js migrate` | Apply database migrations (also runs on every API start). |
| `ENDERITE_ADMIN_USER=… ENDERITE_ADMIN_PASSWORD=… node dist/cli.js create-admin` | Create the first administrator (refuses once one exists). |
| `ENDERITE_ADMIN_USER=… ENDERITE_ADMIN_PASSWORD=… node dist/cli.js reset-admin` | Set a new password for an existing administrator, turn their 2FA off and sign them out everywhere. See [Troubleshooting](troubleshooting.md#i-lost-my-2fa-device). |
| `node dist/cli.js reset-ip-policy` | Open the panel to every address again after a mistake in Settings → Security → Who can reach the panel (the saved lists are kept). Run it on the panel machine. See [Troubleshooting](troubleshooting.md#i-locked-myself-out-with-the-access-policy). |
| `node dist/cli.js register-node …` | Register a node (the installer uses this for `local`). |
| `node dist/cli.js list-nodes` | List nodes as JSON. |

The daemon has `enderite-daemon enroll …` (see [Nodes](nodes.md)) and `enderite-daemon -version`.

## HTTP API

Every action in the panel is available over a documented API, except managing administrators, sign-ins and tokens. Create a token under **Settings → API tokens** and send it as `Authorization: Bearer end_…`. See [Using the API](api.md).
The interactive description is served at `/api/docs` on your panel address, to signed-in administrators only (sign in to the panel first in the same browser, or send an API token as `Authorization: Bearer …`). Tokens cannot create other tokens or change credentials.

## Related

[Installing](../INSTALL.md) · [Updating and backing up](updating.md) · [Using the API](api.md) · [Reverse proxy](reverse-proxy.md)
