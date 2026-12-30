<div align="center">

<img src="docs/logo.svg" alt="" width="112">

# Enderite

**A friendly web panel for running Minecraft servers on your own machine.**

Create a server in a few clicks, watch its console, edit its files, install plugins and mods,
back it up and keep an eye on it from your phone. Self-hosted and open source.

[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Version: 1.2.2](https://img.shields.io/badge/version-1.2.2-blue.svg)](https://github.com/xii69/Enderite/releases)

[Screenshots](#screenshots) · [Features](#features) · [Install](#install) · [Updating](#updating) · [Documentation](docs/README.md) · [Report a problem](https://github.com/xii69/Enderite/issues) · [Discord support](https://discord.gg/sp4jSSUdQU)

</div>

## What is Enderite?

Enderite is a control panel you install on your own Linux server (a VPS, a dedicated server or a machine at home).
It runs each Minecraft server in its own Docker container and gives you one web page to create, start, watch, back up and
share them. It is made for people who run one server for friends as much as for people who run a whole network with a proxy
and several backends. It can also run your own Java programs.

> **Enderite is a new project.** It has not yet been tried on every Linux distribution and
> setup. Start on a machine you can afford to experiment with, keep backups, and
> [tell us what breaks](https://github.com/xii69/Enderite/issues).

## Screenshots

| Dashboard | Console | File editor |
|---|---|---|
| ![Dashboard](docs/screenshots/dashboard.png) | ![Console](docs/screenshots/console.png) | ![File editor](docs/screenshots/file-editor.png) |

## Features

**Servers of every kind.** Vanilla, Paper, Folia, Purpur, Leaf, Spigot (built for you with BuildTools), Velocity, Fabric,
Forge and NeoForge, or upload your own jar. Downloads are checked against their published checksums, switching versions is one
click, and the right Java version is picked for you (several Java runtimes can live side by side).

**Live console.** Colours, history after a restart, saved quick commands, and start, stop, restart and kill buttons. Share a
log as an [mclo.gs](https://mclo.gs) link; addresses, passwords and keys are filtered out as far as they are recognised.

**File manager and SFTP.** Browse, upload with drag and drop, zip and extract, and edit files in a code editor with YAML
checking. The editor keeps earlier versions and warns you before overwriting a newer file, and copies kept before an upload,
extraction or delete let you [restore files](docs/guide/files.md#restore-copies). Prefer FileZilla or WinSCP? Turn on the
built-in SFTP service and give each server its own password.

**Plugins, mods and modpacks.** Search Modrinth, Hangar and SpigotMC and install with dependencies. Install Fabric, Forge and
NeoForge mods and whole Modrinth modpacks. Copy a plugin set to another server.

**Players and worlds.** Whitelist, operators and bans, world folders, a visual `server.properties` editor, the server icon
and message of the day.

**Proxy networks.** Put a Velocity proxy and its backend servers on a shared private network, so only the proxy is open to
players. Ports are assigned for you, and ports that plugins open are detected.

**Bring your existing servers.** [Import](docs/guide/importing.md) a folder or an archive with your worlds, plugins and configs.

**Backups.** On a schedule or by hand, kept on the machine or sent to any S3-compatible storage, with retention rules and
one-click restore. Servers can also be moved to another machine.

**Health and performance.** Set the server's memory and the container's limit separately, see real usage and peaks, TPS and
spark profiling, disk use by folder, and a port test. Crashes are detected, explained in plain language and can restart the
server automatically. A Storage page shows where the disk space went and finds leftovers to clean up.

**Databases for plugins.** Create MariaDB and Redis databases for plugins like LuckPerms, or connect existing ones. Includes a
data editor, SQL and Redis consoles, import, export and backups.

**Schedules and templates.** Run commands, restarts and backups one after the other, at set times or when something happens (a
player joins, the server crashes, a backup fails), and only while nobody is online if you like. Save a server as a template and
create new ones from it.

**Several machines.** Add more machines (nodes) with one command and run servers on any of them from the same panel.

**Accounts and security.** Several administrators with fine-grained permissions, reusable roles and per-server access,
two-factor authentication, passkeys, API tokens, an IP access policy, and an audit log of who did what.

**Notifications.** Alerts for crashes, failed backups, offline nodes and new versions, sent to Discord, Telegram, email, a
webhook, or as push notifications in the browser or the installed app.

**Use it anywhere.** The panel works on phones and tablets and can be installed as an app. Press `Ctrl+K` (or `⌘K`) to
jump to any page or server. Eleven themes, your own icons and colours for menu pages and servers, and ten languages: English, Spanish, French, German, Portuguese, Russian, Turkish,
Persian, Arabic and Chinese.

**An API.** Everything the panel does goes through a documented REST API. Create a token under **Settings → API tokens** and read the
reference at `/api/docs` on your panel (you need to be signed in or send the token).

## How it works

```
Browser ──HTTPS──▶ Panel (Next.js) ──▶ API (NestJS) ──signed, pinned TLS──▶ Daemon (Go) ──▶ Docker ──▶ your Minecraft servers
                                          │
                                          ├─ PostgreSQL  (accounts, servers, settings)
                                          └─ Redis       (rate limits)
```

The **panel** is the website you use. The **API** keeps your data and checks every action. A small **daemon** on each machine
looks after Docker and the server files. The API signs every request to a daemon and sends it over TLS to a pinned
certificate. Minecraft containers are treated as untrusted: they run as a normal user, with a read-only system, dropped
privileges and resource limits, and can only reach their own files.

## Requirements

- A Linux machine you control running **Ubuntu** (22.04 and 24.04 are the tested versions; other Ubuntu and Debian releases
  work with a warning). 64-bit Intel/AMD or ARM.
- `sudo` (root) access and an internet connection.
- About **2 GiB of RAM** (or RAM plus swap) while installing, and at least **4 GiB of free disk**, plus whatever your
  Minecraft servers need.
- The installer adds Docker, PostgreSQL, Redis, Node.js and nginx if they are missing. It looks at what is already on the
  machine first and tells you about anything that could clash.

## Install

```bash
git clone https://github.com/xii69/Enderite.git
cd Enderite
sudo ./scripts/install.sh
```

The installer shows you a plan and **asks before it changes anything**. To only see the plan, run
`sudo ./scripts/install.sh --check`.

### Choose how people reach the panel

A fresh install asks you how the panel should be served. You can also choose on the command line:

| I want to… | Run | What you get |
|---|---|---|
| Use a real domain | `sudo ./scripts/install.sh --domain panel.example.com --email you@example.com` | HTTPS with a free Let's Encrypt certificate, renewed automatically. The domain must already point to this machine. |
| Use HTTPS without a domain | `sudo ./scripts/install.sh --https` | HTTPS with a self-signed certificate. Your browser warns you once; the connection is still encrypted. |
| Try it on a home network | `sudo ./scripts/install.sh --http` | Plain HTTP on port 8480. **Only on networks you trust.** |
| Use my own reverse proxy | `sudo ./scripts/install.sh --no-nginx --public-url https://panel.example.com` | Enderite stays on this machine only; see [Reverse proxy](docs/guide/reverse-proxy.md). |
| Not be asked anything | `sudo ./scripts/install.sh --yes` | Takes the recommended answer to every question (HTTPS with a self-signed certificate). |

> **Never use plain HTTP over the internet.** Your password would travel unencrypted.

Every option is listed in [Installing](docs/INSTALL.md).

### First login

When the installer finishes it prints the panel address and the first administrator's name and password. The login is also
saved in `/root/enderite-admin.txt` (readable by root only); delete that file once you have saved the password somewhere safe.

1. Open the address and sign in.
2. Turn on **two-factor authentication** in **Settings → Security**.
3. Choose **Servers → New server**, pick the software and version, and start it.

New servers can only be reached from the machine itself until you choose otherwise on the server's **Network** tab. When you
want friends to join, also open the server's port in your firewall or your provider's security group. See
[Networking and ports](docs/guide/networking.md), or follow [Getting started](docs/guide/getting-started.md) step by step.

## Updating

**From the panel:** open **Settings → Updates** and click **Check for updates**. The panel also checks by itself every
6 hours and can notify you. New versions come from this repository's [GitHub releases](https://github.com/xii69/Enderite/releases),
and every release is **signed**: the panel only installs a release whose signature matches the release key that came with
your install. Before updating it saves a copy of the database, and if the new version does not start it goes back to the
old one by itself.

**From the command line:**

```bash
cd Enderite
sudo ./scripts/update.sh                  # the newest code on main
sudo ./scripts/update.sh --ref v1.2.2     # exactly this release
```

Either way, **running Minecraft servers keep running**; only the panel is unavailable for a minute or so. Other machines
(nodes) can update their daemon from the **Nodes** page. Details: [Updating](docs/guide/updating.md).

## Everyday commands

| I want to… | Do this |
|---|---|
| Check that everything is healthy | `sudo ./scripts/install.sh --verify` |
| Change the address, HTTPS mode or a port | Run `install.sh` again with the new option; your data is kept ([Changing things later](docs/guide/changing-things.md)) |
| Read the logs | `journalctl -u enderite-api -u enderite-panel -u enderite-daemon -f` |
| Add another machine | Go to **Nodes** in the panel and run the one command it shows on the new machine ([Nodes](docs/guide/nodes.md)) |
| Remove Enderite but keep the data | `sudo ./scripts/uninstall.sh` |
| Remove everything | `sudo ./scripts/uninstall.sh --purge --yes` (deletes the database, the settings and **all** server data) |

## Configuration

Most things are set in the panel. The rest lives in a few files:

| Where | What |
|---|---|
| `/etc/enderite/api.env` | Panel and API settings, including the **master key** that encrypts stored secrets |
| `/etc/enderite/daemon.json` | Daemon settings for this machine, for example turning on SFTP with `"sftpListen": "0.0.0.0:2022"` |
| `/opt/enderite` | The program itself |
| `/var/lib/enderite` | Your servers' files |

After editing a file, restart that service (for example `sudo systemctl restart enderite-api`). All settings are listed in the
[Configuration reference](docs/guide/configuration.md).

**Back up `/etc/enderite/api.env`.** Without its master key, saved secrets (node secrets, 2FA seeds, stored passwords) can't
be recovered. Back up the database too; [Updating](docs/guide/updating.md#back-up-enderite-itself) shows how.

### Ports

| Port | What | Who should reach it |
|---|---|---|
| 443 and 80 (nginx), or 8480 (no nginx) | The panel | The people who use it |
| 25565 and up | Each Minecraft server | Whoever you choose, per server |
| 3000, 4000, 8443 | Panel, API and daemon inside the machine | This machine only |
| 2022 (optional) | SFTP, off until you turn it on | Whoever you allow |

## When something goes wrong

| Problem | First thing to try |
|---|---|
| The installer stopped | Read the `Problem` line. It is safe to run the installer again |
| Can't sign in after changing the address | Run the installer again with the new `--host`, `--public-url` or `--domain` |
| A node shows Offline | `systemctl status enderite-daemon`, then `sudo ./scripts/install.sh --verify` |
| Players can't join | Check the server's **Network** tab, then your firewall or router |
| A server stops with exit code 137 | Its memory limit is too small: open the crash on its Overview |
| Lost the password and the 2FA device | [Reset it from the machine](docs/guide/troubleshooting.md#i-lost-my-2fa-device) |

More help: [Troubleshooting](docs/guide/troubleshooting.md), the [FAQ](docs/guide/faq.md) and the full
[documentation](docs/README.md).

## Support

Ask questions and get help on the [Enderite Discord](https://discord.gg/sp4jSSUdQU). Bugs can also be reported as
[GitHub issues](https://github.com/xii69/Enderite/issues).

## Security

- Updates are signed, and the panel refuses anything that isn't signed by the project's release key.
- Use **two-factor authentication** and give each administrator only the permissions they need.
- Access to Docker is as powerful as root, so whoever controls an administrator account controls the machine. Protect
  those accounts and never serve the panel over plain HTTP on the internet.
- Enderite has had a careful self-review, not an independent security audit.

Found a vulnerability? Please report it **privately**: the repository's **Security** tab → **Report a vulnerability**.

## Translations

The panel speaks ten languages. The translations were machine-made and have not yet been checked by native speakers, and some
messages from the server (such as error messages) are still in English. If you see a wrong or clumsy translation, please
[open an issue](https://github.com/xii69/Enderite/issues) with the language, the page and a better wording.

## Contributing

Bug reports, ideas and pull requests are welcome on [GitHub](https://github.com/xii69/Enderite/issues).

## License

Enderite is released under the [MIT License](LICENSE). © xii69.
