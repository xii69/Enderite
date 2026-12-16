# Nodes: running servers on more machines

A **node** is a machine that runs the Enderite daemon and Docker. The machine you installed Enderite on is the node called `local`.
You only need more nodes if one machine is not enough. Most people never add one.

## Using nodes

- Choose the node when you create a server, or pick **automatic**: Enderite picks the online, non-cordoned node with the most free memory that fits within its limits.
- **Cordon** a node to stop new servers landing on it. Set limits (number of servers, memory, disk) per node on the Nodes page.
- A node is marked **Offline** only after two failed checks in a row.
- **Rotate secret** changes the shared secret in two steps, so a lost reply cannot lock a node out.
- Servers can be [moved between nodes](backups.md#move-a-server-to-another-node).
- **Managed databases run only on the panel's own node.**
- Clocks on the panel and the node must agree within a minute, because every request carries a timestamp.

## Add another machine

A typical setup: **one machine runs the panel (and is the node `local`), the others only run the daemon**. The extra machines get no web panel, no database and no Redis; you manage all of their servers from the one panel.

You need a second Linux machine, reachable from the panel machine on one port (8443 by default), that can reach the panel over HTTPS. Ubuntu or Debian is easiest: the installer below does everything. Other distributions work with the [manual route](#manual-route).

### With the node installer

1. In the panel open **Nodes → Enrol a node**, name the node and press **Create one-time token**. Optionally type the address of that machine (the IP or name the panel will reach it by).
2. The panel shows one command. Run it on the new machine as a user that can use `sudo`. It looks like this:

   ```bash
   curl -fsSL https://panel.example.com/api/v1/nodes/enroll/install-node.sh -o install-node.sh && sudo bash install-node.sh --panel https://panel.example.com --token … --address 203.0.113.7
   ```

   Add `--check` to read the plan first: it prints what would be installed and changes nothing.
3. The installer shows its plan and asks to continue, then:
   - installs Docker (the `docker.io` package) if it is missing, and `curl`, `openssl`, `jq` if needed (nothing is upgraded or restarted);
   - creates the `enderite` system user (no login) in the `docker` group;
   - **downloads the daemon and its service files from your panel** (the token authorises it), so the new machine runs exactly the version the panel runs and needs nothing from GitHub;
   - lets the daemon create its own secret and TLS certificate and registers with the panel, which pins the certificate;
   - enables hard disk limits when the machine can do them (systemd, `e2fsprogs`, loop devices), like the panel installer; `--no-hard-quota` skips that;
   - starts the `enderite-daemon` service;
   - if **ufw** or **firewalld** is active, allows port 8443 **only from the panel's IP** (what the panel's host name resolves to; give another with `--panel-ip`, or skip with `--no-firewall`). Without an active firewall it only tells you what to allow.
4. The node appears on the Nodes page within a minute. Create servers on it by choosing the node, or leave **automatic**.

Good to know:

- The token works once and expires after an hour. If the installer fails before the daemon registered, run it again with a **new** token.
- The panel needs a daemon binary of the **same CPU type** as the new machine (x86-64 or arm64). If they differ, or you prefer your own build, pass `--daemon-binary FILE` ([build it](updating.md#updating-other-machines-nodes)).
- A panel with a **self-signed certificate** cannot be trusted by `curl` by default. Copy `/opt/enderite/scripts/install-node.sh` to the new machine with `scp` instead of using `curl`, and add `--panel-fingerprint SHA256_OF_PANEL_CERT`; the installer then only talks to a panel that has exactly that certificate.
- If the panel is behind a proxy or CDN, the address its host name resolves to is not the address it connects from. Pass the real one with `--panel-ip`.
- Minecraft ports are **not** opened by the installer. Open the ports of the servers you create there in that machine's firewall or your provider's panel.
- `--address` must be what the **panel** can reach. Behind NAT (most cloud providers hand out a private address on the machine) use the public IP.
- `bash install.sh --node-only …` on a checkout of Enderite does the same.

The installer is tested end to end against a real panel and daemon (download, checksum, enrolment, the node coming online). Hard quota, the firewall rules and the Docker install on a real fresh machine are only exercised by static checks and a dry run; tell us what you find.

### Manual route

For other distributions, or a machine where you want full control. The enrolment itself (the token, the certificate pinning and the secret exchange) is covered by automated tests;
the rest of these steps, on a real second machine with systemd, has not been tested yet.

You need Docker Engine installed (follow [Docker's instructions](https://docs.docker.com/engine/install/) for your system).

**1. Prepare the node** (as root on the new machine):

```bash
useradd --system --home-dir /var/lib/enderite --shell /usr/sbin/nologin enderite
usermod -aG docker enderite
install -d -o enderite -g enderite -m 0755 /var/lib/enderite
install -d -m 0755 /etc/enderite
```

**2. Copy the daemon and its service file** from the panel machine (the two machines must have the same CPU architecture; otherwise build the daemon for the node, see [Updating](updating.md#updating-other-machines-nodes)):

```bash
# on the panel machine
scp /usr/local/bin/enderite-daemon root@NODE:/usr/local/bin/enderite-daemon
scp Enderite/deploy/systemd/enderite-daemon.service root@NODE:/etc/systemd/system/
```

**3. Create a one-time token.** In the panel open **Nodes → Enrol a node**, name the node and press **Create one-time token**.
Under the command shown, open *The daemon is already installed on that machine* for the enrol command.

**4. Enrol** (as root on the node), pasting that command and replacing `NODE_ADDRESS` with the host name or IP the panel uses to reach this node:

```bash
enderite-daemon enroll -panel https://panel.example.com -token … -address NODE_ADDRESS
```

- If your panel uses a self-signed certificate, add `-panel-fingerprint SHA256_OF_PANEL_CERT`.
- Plain `http://` panels are refused unless you add `-allow-insecure-panel`, because the new secret would cross the network unencrypted. Use that for testing only.
- The secret and the node's TLS certificate are created **on the node** and registered with the panel, which pins the certificate fingerprint. Nothing is copied by hand.

**5. Let the daemon service read its files and start it:**

```bash
chown root:enderite /etc/enderite/daemon.json /etc/enderite/daemon.crt /etc/enderite/daemon.key
chmod 0640 /etc/enderite/daemon.json /etc/enderite/daemon.crt /etc/enderite/daemon.key
systemctl daemon-reload
systemctl enable --now enderite-daemon
```

**6. Open the daemon's port to the panel machine only** (8443 by default) in the node's firewall or security group.
Never expose it to the internet. Minecraft ports are opened separately, per server.

The node appears on the Nodes page as soon as it answers. If it does not, run `journalctl -u enderite-daemon -n 50` on the node and see [Troubleshooting](troubleshooting.md#the-node-shows-offline).

## Updating a node

A remote node keeps its daemon until you replace it. See [Updating](updating.md#updating-other-machines-nodes).
Older daemons give a clear "upgrade needed" message for features that need a newer protocol, for example zip and extract in the file manager or port detection.

## Related

[Backups and moving servers](backups.md) · [Administrators and security](admins-and-security.md) · [Troubleshooting](troubleshooting.md)
