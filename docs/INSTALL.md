# Installing Enderite

`scripts/install.sh` sets up everything on one machine. If you only want the short version, read [Getting started](guide/getting-started.md). This page lists every option.

**On this page:** [What you need](#what-you-need) · [What it installs](#what-it-installs) · [Choose how the panel is served](#choose-how-the-panel-is-served) ·
[What the installer checks first](#what-the-installer-checks-first) · [After installing](#after-installing) · [Supported systems](#supported-systems) ·
[Prebuilt releases](#prebuilt-releases) · [In-panel updates and release keys](#in-panel-updates-and-release-keys) · [Hard disk quota](#hard-disk-quota) · [How it was tested](#how-it-was-tested)

## What you need

- A Linux machine you control running **Ubuntu or Debian** (Ubuntu 22.04 or 24.04 is the best tested); see [supported systems](#supported-systems).
- 2 GiB of RAM or swap while it builds, about 4 GiB of free disk plus room for Minecraft servers, and outbound internet access.
- A user with `sudo`.

## What it installs

Only what is missing:

- **PostgreSQL** (a database and role with a generated password), **Redis** (loopback only, with a password) and **Docker** (an existing Docker is reused).
- **Node.js 22.12 or newer** and **pnpm**, and **Go 1.26 or newer** (build only). They go in `/opt/enderite-tools` and never replace the system's copies.
- The Enderite **API, panel and daemon** as systemd services running as the unprivileged `enderite` user.
- **nginx**, only if you ask for it (HTTPS with `--domain` or `--self-signed`, or `--nginx`).
- The first administrator, and this machine registered as the node `local`, with the daemon's TLS certificate pinned.

More machines? Install the panel on one and add the others as **nodes that run only the daemon** (no web panel): see [Nodes](guide/nodes.md#add-another-machine).

On Ubuntu it never runs a system upgrade.

## Choose how the panel is served

Run the installer from a checkout of the repository:

```bash
git clone https://github.com/xii69/Enderite.git
cd Enderite
sudo ./scripts/install.sh [options]
```

| Command | Result |
|---|---|
| `sudo ./scripts/install.sh` | **Asks how to serve the panel** (fresh install only, see [below](#how-the-panel-is-served)): a domain with a free Let's Encrypt certificate, HTTPS with a self-signed certificate (the recommended answer, and what `--yes` picks), or plain HTTP for a home network. A re-run never asks: it keeps the remembered setup. |
| `sudo ./scripts/install.sh --http` | **Direct mode, plain HTTP.** No nginx, nothing else on the machine touched. The panel answers on its own port (default **8480**, or the next free port), for example `http://SERVER-IP:8480`, through Enderite's small front (`enderite-tls`), which passes each visitor's real address to the panel. Home network only. |
| `sudo ./scripts/install.sh --https` | Direct mode with **HTTPS** on the panel port, through Enderite's own small TLS front (`enderite-tls`). Self-signed for `--host` unless you pass `--tls-cert FILE --tls-key FILE`. Replace the files in `/etc/enderite/tls/` to renew; the front reloads within a minute. |
| `sudo ./scripts/install.sh --domain panel.example.com --email you@example.com` | nginx with a free **Let's Encrypt** certificate, renewed automatically. DNS must point at the machine and ports 80 and 443 must be reachable. A pre-flight check (`scripts/le-preflight.sh`) stops before changing anything if Let's Encrypt would fail. **Recommended for real use.** |
| `sudo ./scripts/install.sh --self-signed` | nginx with a self-signed certificate. Encrypted, but browsers warn once. |
| `sudo ./scripts/install.sh --nginx` | nginx over plain HTTP. Testing only. |
| `sudo ./scripts/install.sh --no-nginx --public-url https://panel.example.com` | Your own reverse proxy: see [Reverse proxy](guide/reverse-proxy.md). |

> **Never expose a plain-HTTP panel to the internet.** The login password would travel unencrypted.

### How the panel is served

On a **fresh** install with none of `--domain`, `--self-signed`, `--https`, `--tls-cert`, `--http`, `--nginx`, `--no-nginx`, `--nginx-add`, `--http-port` or `--public-url`, the installer asks once:

```
  How should people reach the panel?
      1) A domain name with a free Let's Encrypt certificate (best; adds nginx)
      2) HTTPS with a self-signed certificate on the panel's own port (the browser warns once; no nginx)
      3) Plain HTTP on the panel's own port (home network only)
    Your choice [2]:
```

Answer 1 then asks for the domain and an e-mail address (as `--domain`/`--email`), answer 2 is `--https`, answer 3 is `--http`.
`--yes` and `--check` take answer 2. Without a terminal and without `--yes`, the installer stops at this question and changes nothing.
The answer is remembered in `/etc/enderite/install.conf`, so updates and re-runs never ask again; to change it later, run the installer with the new option ([Changing things](guide/changing-things.md)).

If your machine's public address is not on the machine itself (typical on cloud VMs behind NAT), add `--host PUBLIC-IP` so the panel's address is right.
If `ufw` is active, the installer offers to open the one port it needs.

### All options

| Option | Meaning |
|---|---|
| `--check` | Look at this machine, print the plan and the problems found, and **change nothing**. |
| `--yes`, `-y` | Take the recommended answer to every question (never a destructive one). On a fresh install that means self-signed HTTPS on the panel's own port. Without a terminal, a question that needs an answer stops the installer instead. |
| `--host HOST` | The address people type to reach the panel (default: the machine's primary IP). |
| `--domain DOMAIN` / `--email ADDRESS` | Let's Encrypt for DOMAIN, with a contact address. |
| `--self-signed` | HTTPS with a self-signed certificate (implies nginx). |
| `--https` | Direct mode with built-in HTTPS. `--tls-cert FILE --tls-key FILE` use your own certificate. |
| `--http` | Direct mode, plain HTTP (home network only). Only matters on a fresh install, where it skips the question. |
| `--nginx` / `--no-nginx` | Put nginx in front, or never install it. |
| `--public-url URL` | The exact URL people open. Required with `--no-nginx`. |
| `--panel-port N`, `--api-port N`, `--daemon-port N` | Ports for the panel (default 8480 direct, 3000 behind nginx), API (4000), daemon (8443). |
| `--http-port N`, `--https-port N` | Give Enderite its own nginx ports instead of 80 and 443. |
| `--nginx-add` | nginx already serves other sites: add Enderite as one more site. |
| `--admin-user NAME`, `--admin-password PW` | The first administrator (default `admin`, password at least 12 characters, generated if omitted). Or set `ENDERITE_ADMIN_PASSWORD`. Only used on a fresh install. |
| `--hard-quota` / `--no-hard-quota` | Enforce each server's disk limit with its own filesystem, or only check it. See [Hard disk quota](#hard-disk-quota). |
| `--db-name N`, `--db-user U`, `--redis-url URL` | Use other PostgreSQL names, or an existing Redis. |
| `--source DIR`, `--repo URL`, `--ref REF` | Install from a checkout, another repository, a branch or a tag. |
| `--build-from-source` | Ignore a release bundle's prebuilt files and compile here. |
| `--update-url URL` | Where signed releases are published, for in-panel updates. |
| `--verify` | Only run health checks against an existing installation. |
| `--uninstall`, `--purge` | See [Updating and uninstalling](guide/updating.md#uninstall). |
| `--no-systemd` | Do not touch systemd (for containers and tests). Services are not started. |
| `--help` | Show the built-in help. |

## What the installer checks first

Before it changes anything, the installer looks at your machine ("Looking at this server") and prints each clash as `Problem: …` with numbered choices.
The recommended answer is 1. Risky choices are marked and are **never** picked by `--yes`. Then it shows a plan and asks `Go ahead?`.

### When nginx is already on the server

If nginx already serves sites, you can: add Enderite as one more site for its own host name (the default), give it its own ports (`--http-port`, `--https-port`), or leave nginx alone and write a ready-made snippet to
`/etc/enderite/nginx-enderite.conf.example`. Other sites and the default site are never changed unless you confirm. The configuration is tested first, and Enderite's file is removed again if nginx rejects it.
Let's Encrypt is refused on non-standard ports.

### Other things it checks

- **Redis already installed or running:** run a separate private Redis for Enderite (default), share the existing one on database 5, or (risky) add a password to it.
- **A PostgreSQL role or database named `enderite` that Enderite did not create:** it creates `enderite_panel` instead (default).
- **Ports 3000, 4000 or 8443 taken:** it proposes the next free port.
- **An existing `enderite` user, `/opt/enderite` or `/var/lib/enderite` it did not create, or foreign systemd units:** it asks before reusing them.
- **Firewall:** `ufw` (or `firewalld` if that is what the machine uses) is changed only after you confirm.

## Changing the setup later

The installer remembers your choices in `/etc/enderite/install.conf`. To change the address, HTTPS mode, a port or the disk-quota mode, run it again with the new option (add `--check` first to see the plan): [Changing things later](guide/changing-things.md).

## After installing

At the end it prints the panel URL and the administrator login. A generated password is shown once and saved to `/root/enderite-admin.txt`; store it and delete the file.
Then:

1. Open the URL, sign in, change the password under **Settings → Security** and turn on two-factor authentication.
2. **Servers → New server.** The first install downloads the Java image and the server software.

**It does not open Minecraft ports.** New servers listen on `127.0.0.1` only. Pick a wider exposure and open the port yourself: [Networking and ports](guide/networking.md).
Docker publishes ports itself and bypasses `ufw`, so check what you expose.

Check everything is healthy, and see what runs:

```bash
sudo ./scripts/install.sh --verify
systemctl status enderite-api enderite-panel enderite-daemon
```


Files: configuration and secrets in `/etc/enderite`, code in `/opt/enderite`, server data in `/var/lib/enderite`.
Everything about updating, backing up the master key and uninstalling is in [Updating](guide/updating.md); all paths, ports and settings are in the [Configuration reference](guide/configuration.md).

## Supported systems

Enderite supports **Ubuntu and Debian** only (the installer needs `apt`). Installers for Arch Linux and Fedora/Rocky/Alma/RHEL existed earlier but were never tested on real machines and were removed on 2026-12-08.

## Prebuilt releases

`scripts/release.sh build X.Y.Z --key KEY` produces a signed bundle with the API, panel and daemon already compiled. Extract it on the server and run `scripts/install.sh`:
it detects the bundle (a `PREBUILT` file) and compiles nothing, so it needs neither Go nor build memory. `--build-from-source` forces a normal build.
Updates through the panel use the same bundle.

## In-panel updates and release keys

The panel checks for new versions on the project's [GitHub releases](https://github.com/xii69/Enderite/releases) and can install them from **Settings → Updates**. Each release is signed by the maintainer; the installer copies the trusted public key from `deploy/release-keys/` to `/etc/enderite/release-keys/`, and anything without a valid signature is refused.

To use another release source, pass `--update-url URL` to the installer (it is remembered in `install.conf`) or set `ENDERITE_UPDATE_URL` in `/etc/enderite/api.env`; set it to an empty value to turn update checks off. Failed updates roll back automatically: code, daemon binary and the database if migrations changed.
**Daemon self-update** is off by default; enable it with `selfUpdate: true` in `daemon.json` and a release-keys directory.

## Hard disk quota

`--hard-quota` (the default when the machine supports loop devices and `mkfs.ext4`) installs `enderite-quota.service`, and each server's disk limit is then enforced by its own ext4 image. The image only uses the space its files need: space freed inside it is given back to the machine's disk automatically (shortly after a delete in the file manager, and once an hour for every server).
`--no-hard-quota` keeps the soft check: a server is stopped within about 20 seconds when over its limit. Existing installs keep soft limits until you pass `--hard-quota`.

## Importing existing servers

Use **Import existing files** in the panel: see [Importing existing servers](guide/importing.md).

## How it was tested

The whole script was run on Ubuntu 24.04 with `--no-systemd`; services were then started with the same environment files, and the panel was driven in headless Chrome through nginx over HTTP and HTTPS,
including a full create, install, start, stop and delete cycle using a stand-in Java image. A real systemd boot, Let's Encrypt and the Node.js and Go download paths could not be exercised there.
