# Changing things later

You installed Enderite and it works. Now you want to change something: the address, a port, the HTTPS setup, a server's memory, who can sign in, how the panel looks. This page says **where each change is made** and how to do it safely.

There are only three places a change can live:

| It lives in… | You change it by… | Examples |
|---|---|---|
| **The panel** (a page you can click) | Opening the page and saving | A server's memory, exposure and software; administrators; alerts; language, theme and default section; backups; schedules |
| **The installer's remembered choices** (`/etc/enderite/install.conf`) | **Running `install.sh` again** with the new option | The address, domain, HTTPS mode, nginx, the panel, API and daemon ports, disk quota mode |
| **A settings file** (`api.env`, `daemon.json`) | Editing the file and restarting one service | Sign-in length, chart sampling, database images, SFTP, daemon address |

When in doubt, use the panel first, then the installer, and edit files by hand last.

## Re-running the installer is the safe way to change setup

`install.sh` is built to be run again. It **keeps** your secrets, database, servers and earlier choices, applies only what you pass on the command line, shows a plan and asks before it does anything.
Look before you change:

```bash
cd Enderite
sudo ./scripts/install.sh --check --self-signed     # prints the plan for that change and changes nothing
sudo ./scripts/install.sh --self-signed             # make the change
sudo ./scripts/install.sh --verify                  # health check afterwards
```

Running Minecraft servers are **not** stopped. The panel and API are unreachable for about a minute while they restart.

> The installer rebuilds the code it finds in your checkout. If you also want the newest version, run `git pull` first, or use [`update.sh`](updating.md) instead, which does that for you and passes the same options through.

## Change how the panel is reached

Pick the row that matches where you want to end up. Each command works on an existing install, whatever mode it is in now.

| I want… | Run |
|---|---|
| Plain HTTP on a port (testing at home only) | `sudo ./scripts/install.sh --no-nginx --host YOUR-IP` (on a fresh install: `--http`) |
| HTTPS without a domain (one browser warning) | `sudo ./scripts/install.sh --https` (no nginx) or `--self-signed` (with nginx) |
| HTTPS with my own certificate | `sudo ./scripts/install.sh --https --tls-cert /path/fullchain.pem --tls-key /path/privkey.pem` |
| A real domain with a free certificate | `sudo ./scripts/install.sh --domain panel.example.com --email you@yourdomain.tld` |
| Put it behind my own proxy | `sudo ./scripts/install.sh --no-nginx --public-url https://panel.example.com`, then configure the proxy ([Reverse proxy](reverse-proxy.md)) |
| A different address because the machine's IP changed | `sudo ./scripts/install.sh --host NEW-IP-OR-NAME` |

Things to know:

- **The address is checked on every request.** Enderite only accepts sign-ins from the exact address it was told (`PANEL_ORIGIN`). After you change the domain, the IP or the port, re-run the installer with the new `--host` or `--public-url`; opening the old address will fail to sign in.
- **Let's Encrypt needs** DNS pointing at this machine, ports 80 and 443 reachable from the internet, and a real contact address (not `example.com`). A pre-flight check stops before changing anything if it would fail, and says why.
- **If nginx already serves other sites**, the installer asks how to fit Enderite in and never edits your other sites unless you confirm.
- **Renewing your own certificate** with `--https`: replace the files in `/etc/enderite/tls/`; the front picks them up within a minute. Let's Encrypt certificates renew by themselves.
- **Moving back to plain HTTP** (`--no-nginx` without `--https`) is allowed, but never expose that to the internet.
- After switching, **update the address you use in other places**: the Discord or webhook links in [Alerts](alerts.md), bookmarks, the installed phone app, and the panel address of any [remote node](nodes.md) you enrolled.

## Change ports

| Port | Option | Notes |
|---|---|---|
| The panel in direct mode (default 8480) | `--panel-port N` | Open the new port in your firewall and close the old one. |
| API (4000), panel behind nginx (3000), daemon (8443) | `--api-port N`, `--panel-port N`, `--daemon-port N` | These are on this machine only. Change them only to resolve a clash. |
| nginx's own ports | `--http-port N`, `--https-port N` | Let's Encrypt works only on 80 and 443. |

For example: `sudo ./scripts/install.sh --panel-port 9000`. A server's own Minecraft port is not set here: it is chosen per server on its **Network** tab ([Networking](networking.md)).

## Change disk-limit enforcement

`sudo ./scripts/install.sh --hard-quota` gives every server its own size-limited disk image (needs root, `e2fsprogs` and loop devices).
`--no-hard-quota` goes back to the soft check (a server over its limit is stopped within about 20 seconds). Servers keep their files either way. See [Installing](../INSTALL.md#hard-disk-quota).

## Change a server

Everything about one server is on its own page. The panel tells you when a change needs a restart.

| Change | Where |
|---|---|
| Name, tags, description | **Settings** tab |
| Memory and CPU, the memory mode, the disk limit | **Settings** tab, with the server stopped ([Memory and performance](memory-and-performance.md)) |
| Who can reach the port, the port itself, extra ports | **Network** tab ([Networking](networking.md)) |
| Minecraft version or build, Java version | **Installation** tab, with the server stopped. Updates take a backup first and keep the old jar so you can roll back one step ([Servers](servers.md)) |
| Start command flags, the "ready" line | **Installation** tab → Startup |
| `server.properties`, icon, MOTD | **Config** tab |
| Plugins, mods | **Plugins** or **Mods** tab ([Plugins and mods](plugins-and-mods.md)) |
| Backup schedule, restarts, commands, what happens after an event | **Schedules** tab. Existing tasks have an **Edit** button; you do not need to delete and recreate them |
| Which machine it runs on | **Settings** tab → *Move to another node* ([Backups](backups.md#move-a-server-to-another-node)) |
| SFTP access and its password | **Files** tab → SFTP access ([SFTP](sftp.md)) |

To change many servers at once, tick them on the **Servers** list for bulk start, stop, restart, a console command or a file.

## Change who can do what

| Change | Where |
|---|---|
| Your own password, two-factor authentication, signed-in browsers | **Settings → Security** |
| Add or remove an administrator, change their permissions, choose which servers they see | **Admins** ([Administrators and security](admins-and-security.md)) |
| API tokens for scripts | **Settings → API tokens** (revoke one to stop it working at once; its limits cannot be edited, so make a new one). See [Using the API](api.md) |
| Restrict the panel to certain addresses or countries | **Settings → Security → Who can reach the panel** (owner only). If you lock yourself out: [Troubleshooting](troubleshooting.md#i-locked-myself-out-with-the-access-policy) |
| Alerts to Discord, Telegram, email or a webhook | **Alerts** ([Alerts](alerts.md)) |

## Change how the panel looks and opens

Under **Settings → Appearance** each person chooses their own **language**, **theme**, **density**, personal CSS and **the section a server opens on** (for example Console instead of Overview).
The owner sets the panel-wide defaults for language and theme. Details: [Language and themes](appearance.md).

## Change a setting file

Edit the file, then restart **only** the service that reads it.

| File | Restart afterwards | What you might change |
|---|---|---|
| `/etc/enderite/api.env` | `sudo systemctl restart enderite-api` | `SESSION_TTL_HOURS`, `ENDERITE_METRICS_INTERVAL_MS`, `ENDERITE_MARIADB_IMAGE`, `ENDERITE_REDIS_IMAGE`, `ENDERITE_JAVA_IMAGE_TEMPLATE`, the port range for managed databases |
| `/etc/enderite/daemon.json` | `sudo systemctl restart enderite-daemon` (running Minecraft servers keep running) | `sftpListen`, `extraDownloadHosts`, `quota` |
| `/etc/enderite/panel.env` | `sudo systemctl restart enderite-panel` | Rarely needed |

The full list of settings, with defaults, is in the [Configuration reference](configuration.md). Do **not** hand-edit `PANEL_ORIGIN`, the ports or the TLS settings: re-run the installer, because it also updates nginx, the daemon and the remembered choices.

Two examples:

```bash
# sign in for at most one day instead of seven
echo 'SESSION_TTL_HOURS=24' | sudo tee -a /etc/enderite/api.env
sudo systemctl restart enderite-api

# turn on the built-in SFTP service on port 2022 (then open that port in your firewall)
sudoedit /etc/enderite/daemon.json        # add:  "sftpListen": "0.0.0.0:2022"
sudo systemctl restart enderite-daemon
```

Changing `ENDERITE_MARIADB_IMAGE` or `ENDERITE_REDIS_IMAGE` affects **new** managed databases only; existing ones keep the image they were created with.

## Add, replace or remove a machine

- **Add** another machine as a node: [Nodes](nodes.md#add-another-machine). It runs only the daemon.
- **Update** a node's daemon: [Updating](updating.md#updating-other-machines-nodes).
- **Remove** a node: first move or delete its servers, then remove it on the **Nodes** page.
- **Move to a new panel machine:** there is no supported migration yet; see [Updating](updating.md#moving-to-a-new-machine).

## Things that cannot be changed (and what to do instead)

| You cannot… | Because | Instead |
|---|---|---|
| Change or rotate the master key (`ENDERITE_MASTER_KEY`) | It encrypts node secrets, 2FA seeds and saved credentials, and there is no re-encryption tool. A new key makes them unreadable | Keep it safe and backed up. If it leaks, create fresh node enrolments, 2FA and credentials on a new install |
| Rename the PostgreSQL database after installing | The installer and updater remember the name | Keep it; the name is not visible to users |
| Run Enderite on Windows or macOS | It needs Docker on Linux | Use a Linux machine or VM |
| Change a server's software kind (Paper to Fabric) in place | Their files are not compatible | Create a new server and copy the world across |

## Before a risky change

1. Take a database dump and copy `/etc/enderite/`: [Updating and backing up](updating.md#back-up-enderite-itself).
2. Run the installer with `--check` first.
3. Make a [backup](backups.md) of the servers that matter.

If something breaks, [Troubleshooting](troubleshooting.md) lists the usual causes, and `sudo ./scripts/install.sh --verify` checks the installation.
