# Troubleshooting

Find your problem in the list. Most fixes take a minute. Quick reference for logs:

```bash
journalctl -u enderite-api -u enderite-panel -u enderite-daemon -f     # live logs of all three services
sudo ./scripts/install.sh --verify                                      # health check of an installation
systemctl status enderite-api enderite-panel enderite-daemon
```

**Contents:** [Installing](#installing-and-updating) · [Panel and sign-in](#panel-and-sign-in) · [Nodes](#nodes) · [Servers](#servers-wont-install-or-start) ·
[Memory](#memory) · [Connections](#connections) · [Files and plugins](#files-plugins-and-mods) · [Accounts and secrets](#accounts-and-secrets)

## Installing and updating

### The installer stopped with an error
It is safe to run again. Read the line starting with `Problem` or `error`. `sudo ./scripts/install.sh --check` shows the plan and the problems it found without changing anything.

### The installer says `--domain cannot be combined with --no-nginx` (or a similar mix of options)
You are running an older copy of the installer that kept the "no nginx" choice from the first install. Pull the latest code (`git pull`) and run it again: an explicit `--domain`, `--self-signed`, `--nginx` or `--http-port` now overrides the remembered choice. See [Changing things later](changing-things.md#change-how-the-panel-is-reached).

### An update failed
The script prints the exact command to restore the database dump it took first. See [Updating](updating.md#if-an-update-fails).

### "Daemon upgrade needed"
A feature needs a newer daemon on that node. Update the node's daemon: [Updating](updating.md#updating-other-machines-nodes). On the machine where you ran `update.sh` this is already done.

## Panel and sign-in

### I cannot open the panel
- Check the services: `systemctl status enderite-panel enderite-api`.
- Check the address and port. Direct mode uses port **8480** (or the next free port); the installer printed the address.
- If it is a cloud machine, open the panel's port in the provider's security group.

### Sign-in fails or I am sent back to the sign-in page
- The address you type must match the one Enderite was installed with (`PANEL_ORIGIN`). Opening it by another name or IP is rejected. Re-run the installer with the right `--host` or `--public-url`.
- Behind your own proxy, make sure it forwards `/api/`, passes `X-Forwarded-Proto` and serves HTTPS: [Reverse proxy](reverse-proxy.md).
- Your sign-in ends after seven days, or when someone revokes it. A "session expired" notice means you only need to sign in again.
- After several wrong passwords, attempts are refused for a while. Wait fifteen minutes, or sign in with a passkey. Wrong passwords typed by others only affect addresses you have never signed in from.

### I changed the address or domain and now nobody can sign in
Enderite accepts sign-ins only from the exact address it was installed with. Re-run the installer with the new `--host` or `--public-url` (or `--domain`): [Changing things later](changing-things.md#change-how-the-panel-is-reached).

### The passkey button is missing or a passkey does not work
Browsers offer passkeys only on a page opened by a domain name over HTTPS with a trusted certificate, not on an IP address and not with a certificate warning. A passkey works only on the domain it was made on: after a change of domain, sign in with your password, remove the old passkey in Settings and add a new one.

### A server does not open on the section I chose in Settings
The chosen section only applies when the address has no `?tab=`. A link from a notification or the command palette names its own section. If the server has no such section (Shell on a game server) or you lack the permission, it opens on Overview. See [Language and themes](appearance.md#the-section-a-server-opens-on).

### The panel is in the wrong language or theme
Language, theme and default section are saved per account. **Settings → Appearance** changes them; leave a choice on **Panel default** to follow the owner's.

### The console says "Disconnected, retrying…" or "Closed: sign in again or ask for access"
The console is a WebSocket. A proxy that does not forward WebSockets, or that times out long connections, breaks it ([Reverse proxy](reverse-proxy.md)).
"Closed: sign in again or ask for access" means your sign-in ended or your account lost the right to see that console; the connection closes within about 15 seconds of that happening.

## Nodes

### The node shows Offline
Run `systemctl status enderite-daemon` and `sudo ./scripts/install.sh --verify`. For a remote node check its firewall (the panel must reach port 8443), the pinned certificate fingerprint and the clock (within 60 seconds).
A node is shown Offline only after two failed checks in a row.

## Servers won't install or start

### A server will not install or start
Look at the **Installation** and **Activity** tabs and `journalctl -u enderite-daemon`. The usual causes:
- Docker is not running (`systemctl status docker`).
- The Java image cannot be downloaded (no internet, or a registry mirror problem).
- "Image is not present on the node": the server's Java image was removed from Docker (for example by `docker system prune -a`). Starting a server downloads a missing image again by itself; if that fails, the message says why, and `sudo docker pull <image>` with the image named in the message fixes it by hand.
- The disk limit is smaller than the data.
- The port is already in use by another program or server.
- A manual-JAR server has no jar uploaded yet.

### "This node cannot reach the image registry"
Docker Hub is blocked or unreachable from the machine, so a Java image cannot be downloaded. Either download it through a mirror and give it its usual name, which needs no restart (replace the mirror with one that works where your machine is):
```
sudo docker pull <mirror>/library/debian:bookworm-slim
sudo docker tag <mirror>/library/debian:bookworm-slim debian:bookworm-slim
```
or add `"registry-mirrors": ["https://<mirror>"]` to `/etc/docker/daemon.json` and run `sudo systemctl restart docker` (this restarts every container on the machine), or copy the image from a machine that has it: `docker save debian:bookworm-slim -o image.tar` there, copy the file over, and `sudo docker load -i image.tar` here.

### The server is running (the log shows "Done") but Enderite says "Starting"
Enderite marks a server **Running** when it prints its `Done (…)!` line. Update the node's daemon to protocol 18 or newer ([Updating](updating.md#updating-other-machines-nodes)): older daemons only looked at the last 300 log lines, so a server that prints a lot after `Done` (many worlds, chatty plugins) was never seen as ready. If your server software prints a different line, set the server's **Ready pattern** (Startup card on the Installation tab), for example `Listening on .*:\d+` or `Server is ready`.

### The log says "failed to map segment", "Using Java compression" or that Netty's native library "cannot be executed"
The container's `/tmp` was not executable, so native libraries could not load. Update the node's daemon (protocol 12 or newer); the server picks up the fix the next time it starts.

### A plugin fails with a font error (fontconfig, freetype, "Fontconfig head is null")
Plugins that draw maps or images need fonts. Enderite builds an image with fonts on the node the first time, which needs internet access there. If that failed, the server still starts and the **Health** card on the Overview says why.
Fix the node's network and restart the server. Needs daemon protocol 13 or newer.

### A folder looks empty or my files are gone
With the hard disk quota, each server folder is a mounted disk image. If the machine rebooted and the mount failed, the folder looks empty but the data is still in `/var/lib/enderite/quota/`.
Update the daemon (it re-mounts images at start) and restart it. **Do not delete anything.**

### The machine's disk keeps filling up although servers deleted files
With the hard disk quota, space freed inside a server's disk image is given back to the machine automatically: about 30 seconds after a delete in the file manager, and for every server disk once an hour. `journalctl -u enderite-quota` shows each time space was given back (lines ending in `trimmed`).
On a node that was updated from the panel, the quota service keeps running its old version until it is restarted: run `sudo systemctl restart enderite-quota` once (running servers are not affected). If the log says the machine "cannot give freed space inside server disks back", its file system does not support it, and images only shrink when a server is restored from a backup.
To give space back right now by hand (safe while servers run):
`for m in /var/lib/enderite/servers/*/; do mountpoint -q "$m" && sudo fstrim -v "$m"; done`

### There is a `lost+found` folder
It is an ext4 system folder on quota disks. Recent daemons hide it.

### The hard quota is not available
It needs root, `e2fsprogs` and loop devices, which some VPS and container types lack. The installer then falls back to a check every 20 seconds and says so.

## Memory

### `OutOfMemoryError: Metaspace` (or Direct buffer memory, or the code cache) keeps crashing the server
The older *Automatic*, *Percent* and *Fixed* modes cap those areas. Stop the server, open **Settings → Memory mode**, choose **Server memory + limit**,
and give the limit more than the server memory (for example 2048 MiB server memory in a 3072 MiB limit). That mode caps nothing outside the heap. See [Memory and performance](memory-and-performance.md).

### The server was killed with "out of memory" (exit code 137)
Open the crash on the Overview. It says whether the heap, memory outside the heap or `/tmp` was the likely cause and suggests a new limit. The Overview's peak memory shows how close the server gets to the limit.

### The server is laggy
Check TPS and profile with spark on the **Monitoring** tab: [Memory and performance](memory-and-performance.md#is-my-server-slow).

## Connections

### Players cannot connect
- Exposure defaults to **This machine only**. On the **Network** tab change it to **Local network** or **Public**.
- Open the port in your firewall or cloud security group, and forward it on your router if you are at home.
- Use **Test connection** next to the address. It tests from the panel's machine only.
- Check that the player uses the right address and port, and the right Minecraft version.
- Docker bypasses many host firewalls: `ufw deny` may not do what you expect. See [Networking](networking.md).

### A plugin's web map or voice chat is unreachable
Start the server, open the **Network** tab and look under **Detected ports**. Add the port with **Add & restart**, then open it in your firewall or router if it should be public.
See [Networking](networking.md#extra-ports).

### A webhook or mail relay on my own network is refused
That is the internal-address guard. Allow its host or range under **Alerts → Network policy**.

### A database says "still starting" and never gets ready

If the log of the MariaDB container (`docker logs --tail 40 <container>`) says "ready for connections" but also "Too many connections", the limit is used up (often by plugins that keep many connections open) and the panel cannot get in either. Raise **Most clients at once** under the database's Settings (stop it first), see [Databases](databases.md#mariadb), and lower the pool size of the plugin that holds the connections.

## Files, plugins and mods

### A plugin or modpack is refused
The message names the reason: wrong Minecraft version or loader, missing checksum, a download host that is not allowed, or an unsafe file path.

### Zip, extract or copy say the daemon needs an upgrade
Update that node's daemon (protocol 10 or newer): [Updating](updating.md#updating-other-machines-nodes).

## Accounts and secrets

### I lost my 2FA device
Use one of your recovery codes. Another administrator with `admins.manage` can also reset your account.
**If you are the only administrator and have neither, reset the account from the machine that runs the panel.** This needs `sudo` on that machine, so it cannot be done from the web. It sets a new password, turns 2FA off, removes passkeys, clears a lockout and signs the account out everywhere (sessions and API tokens); permissions stay as they were, and the reset is written to the audit log. Turn 2FA on again afterwards.

```bash
sudo bash -c 'set -a; . /etc/enderite/api.env; set +a; cd /opt/enderite/apps/api
read -rp "Username: " ENDERITE_ADMIN_USER; read -rsp "New password (12+ characters): " ENDERITE_ADMIN_PASSWORD; echo
export ENDERITE_ADMIN_USER ENDERITE_ADMIN_PASSWORD
runuser -u enderite --preserve-environment -- node dist/cli.js reset-admin'
```

### I locked myself out with the access policy
Settings → Security → "Who can reach the panel" refuses to save a policy that would block the address you are using, but your address can still change later (a new network, a VPN, a phone). The machine that runs the panel is always allowed, so from there (or an SSH tunnel to it) you can switch the restriction off:

```bash
sudo bash -c 'set -a; . /etc/enderite/api.env; set +a; cd /opt/enderite/apps/api
runuser -u enderite --preserve-environment -- node dist/cli.js reset-ip-policy'
```
The lists you saved are kept; only the restriction is turned off, and the reset is recorded in the audit log.

### I lost `api.env`
Without the master key the encrypted secrets (node secrets, 2FA seeds, stored credentials) cannot be decrypted. Keep a copy of `/etc/enderite/api.env`: [Updating and backing up](updating.md#back-up-enderite-itself).

### Which ports do I open?
The panel's port (8480 by default in direct mode; 80 and 443 with nginx) and your Minecraft ports. The API (4000), the panel's inner port (3000) and the daemon (8443) stay on the machine in a single-machine install.

## Still stuck?

Ask on the [Enderite Discord](https://discord.gg/sp4jSSUdQU), or open an [issue](https://github.com/xii69/Enderite/issues) with your OS, the install command you used, what you expected, what happened, and the relevant log lines. **Remove passwords and tokens first.**
For a suspected security problem, report privately through the repository's **Security** tab.
