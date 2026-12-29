# Updating, backing up and uninstalling Enderite

This page is about Enderite itself. For backups of your Minecraft worlds, see [Backups](backups.md).

## Update

Want to change a setting (address, HTTPS, ports) and not update? See [Changing things later](changing-things.md).

Run this on the machine that hosts the panel, from your checkout of the repository:

```bash
cd Enderite
sudo ./scripts/update.sh
```

What it does:

1. Pulls the latest `main` into your checkout.
2. Saves a **database dump** to `/var/backups/enderite` (the newest three are kept; older ones are deleted).
3. Re-runs the installer, which rebuilds, runs database migrations and restarts the panel, API and the daemon on this machine.
4. Runs the health checks.

Your secrets, database, TLS choice, ports and server data are kept. **Running Minecraft servers are not stopped**: only the panel, API and daemon restart,
and the containers keep running. The panel is unreachable for a minute or so. The script shows what will restart and asks first.

| Option | Meaning |
|---|---|
| `--yes` | Do not ask; take the recommended answers. |
| `--ref v1.2.1` | Install a specific tag or branch instead of the newest `main`. Your checkout is not changed, so the next plain update follows `main` again. A version older than your database is refused. |
| `--no-pull` | Use the code already in your checkout. |
| `--no-backup` | Skip the database dump. |

After a major update you may see a note that a server's container is recreated the next time it starts. That is normal: stop and start the server when it suits you.

### If an update fails

The script stops and prints the command to restore the dump. It looks like this:

```bash
sudo systemctl stop enderite-api
sudo sh -c 'runuser -u postgres -- pg_restore --clean --if-exists -d enderite < /var/backups/enderite/FILE.dump'
sudo systemctl start enderite-api
```

Going back to an older version is refused (by `--ref` before anything changes) unless you restore the matching dump first.

### Updating other machines (nodes)

`update.sh` updates only the daemon on the machine where you run it. A remote node keeps its old daemon until you replace it. The panel tells you when a node is too old for a feature
("daemon upgrade needed"), which is your cue to update that node.

This is a manual step (it has not been tested on a real second machine yet). With the same CPU architecture on both machines:

```bash
# on the panel machine, after update.sh:
scp /usr/local/bin/enderite-daemon you@NODE:/tmp/enderite-daemon

# on the node:
sudo install -m 0755 /tmp/enderite-daemon /usr/local/bin/enderite-daemon.new
sudo mv -f /usr/local/bin/enderite-daemon.new /usr/local/bin/enderite-daemon
sudo systemctl restart enderite-daemon
```

Restarting the daemon does not stop the Minecraft containers. Afterwards check the node on the **Nodes** page. If the architectures differ (for example an ARM node), build the daemon for it:
`cd daemon && GOOS=linux GOARCH=arm64 go build -o enderite-daemon ./cmd/enderite-daemon` (needs Go 1.26 or newer).

### Automatic updates

Open **Settings → Updates** in the panel. It checks the project's [GitHub releases](https://github.com/xii69/Enderite/releases) (also by itself every 6 hours, and tells your alert channels when a new version is out) and installs a new version with one click. Every release is signed; the panel refuses anything whose signature does not match the key that came with your install. It keeps a database dump first and rolls back by itself if the new version does not start.

`update.sh` and the Updates card can be mixed: `update.sh` follows the newest code on `main`, the Updates card follows published releases. To stay on releases with `update.sh`, use `--ref` with the release tag, for example `sudo ./scripts/update.sh --ref v1.2.1`.

Remote nodes can update their daemon from the **Nodes** page when `"selfUpdate": true` is set in their `daemon.json`.
The mechanics are in [Installing](../INSTALL.md#in-panel-updates-and-release-keys).

## Back up Enderite itself

Your Minecraft worlds have their own [scheduled backups](backups.md). Enderite's own state needs separate care. Keep copies, off the machine, of:

| What | Where | Why |
|---|---|---|
| **The master key and settings** | `/etc/enderite/` (above all `api.env`) | `api.env` holds the master key that encrypts stored secrets. **Without it node secrets, 2FA seeds and saved credentials cannot be decrypted.** |
| **The database** | PostgreSQL database `enderite` | Accounts, servers, settings, audit log. `update.sh` writes dumps to `/var/backups/enderite`. |
| **Server data** (if you do not rely on world backups) | `/var/lib/enderite/servers/` and, with the hard quota, `/var/lib/enderite/quota/` | The worlds and files themselves. |
| **Database and Redis backups** | `/var/lib/enderite/db-backups/` | Backups made by the Databases and Redis pages live on this machine. |

A manual database dump at any time:

```bash
sudo mkdir -p /var/backups/enderite
sudo sh -c 'runuser -u postgres -- pg_dump -Fc enderite > /var/backups/enderite/manual-$(date +%F).dump'
```

Copy `/etc/enderite` and the dump somewhere safe, and keep the key and the dump together: a dump is useless for stored secrets without the key from the same install.

### Moving to a new machine

There is no supported migration procedure yet (restoring a database dump onto a fresh install has not been rehearsed, and the installer registers its own `local` node).
The safe route is:

1. Install Enderite on the new machine the normal way.
2. Create each server again with the same software and version.
3. Copy the world and config files across (the file manager's upload, or `rsync` into `/var/lib/enderite/servers/<server-id>/` with the same owner), as described in [Importing](importing.md#by-hand).
4. Keep the old machine until you have checked everything.

## Uninstall

```bash
sudo ./scripts/uninstall.sh                  # remove the services and nginx site; KEEP all data
sudo ./scripts/uninstall.sh --purge --yes    # ALSO delete the database, /etc/enderite, /opt/enderite and ALL server data and containers
```

A purge first writes a final database dump to `/var/backups/enderite` (skip it with `--no-backup`) and, without `--yes`, makes you type `DELETE`.
Packages the installer added (PostgreSQL, Redis, Docker, nginx, Node.js, Go) are never removed, because other software may use them.

## Related

[Installing](../INSTALL.md) · [Configuration reference](configuration.md) · [Troubleshooting](troubleshooting.md)
