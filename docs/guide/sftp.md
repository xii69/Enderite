# SFTP

Every server can have its own SFTP account, so you can move files with FileZilla, WinSCP, Cyberduck or the `sftp` command instead of the browser. It is built in: there is nothing to install on the node besides one setting.

An SFTP account is **not** an administrator login. It has its own user name and password, it sees only that one server's folder, and it can be switched off or made read-only at any time.

## Switch SFTP on for a node (once)

SFTP is **off by default**. On each node whose servers should offer it, add one line to `/etc/enderite/daemon.json` and restart the daemon:

```json
"sftpListen": "0.0.0.0:2022"
```

```bash
sudo systemctl restart enderite-daemon
```

Use `127.0.0.1:2022` to keep it reachable from that machine only, or an address on a private network. Then open the port in your firewall or cloud security group if people outside the machine should connect. The installer does not open it for you. Restarting the daemon does not stop running Minecraft servers.

Until this is done, the card described below says "SFTP is switched off on this node" and tells you the same.

## Turn it on for a server

1. Open the server, choose **Files**, and scroll to **SFTP access**.
2. Press **Turn on SFTP**.
3. **Copy the password now.** It is shown once and cannot be shown again; the panel keeps only a salted hash of it.
4. Connect with the host, port and user name from the card. The card also gives the command for `sftp` and a `sftp://` link.

In FileZilla choose protocol **SFTP - SSH File Transfer Protocol**, enter host, port, user and password. On the first connection the client shows the host key; compare it with the **Host key** line on the card.

## What the account can do

- List, download, upload, rename, delete, create folders, change permissions and modification times, **inside the server's folder only**.
- Files it creates belong to the same user the server runs as, so the server can read and write them.
- It cannot open a shell, run commands, forward ports, create symbolic links or see anything outside the server's folder. Symbolic links that already exist are not followed out of the folder.
- Changes show up in the [file manager](files.md) at once, and the other way round. A running server may be using a file you replace; stop it first for jars and worlds.
- The disk limit of the server applies (a hard limit refuses the write, a soft one is checked every 20 seconds).

## Settings on the card

| Control | What it does |
|---|---|
| **Access** | *Read and write*, or *Read only* (list and download; every change is refused). |
| **New password** | Makes a new strong password and shows it once. The old one stops working at once. |
| **Set my own** | Use a password you choose (12 to 128 characters). It is never shown again. |
| **Turn off** | The node forgets the account, so nobody can sign in. The user name and password are kept: turning it on again does not need a new password. |
| **Remove** | Deletes the account. A new one gets a new password. |

Changing these needs the permission to manage the server's files. Turning on, off, read-only and password changes are written to the audit log (never the password). The card shows when and from where someone last signed in.

## How it is protected

- Passwords are checked against a salted PBKDF2-HMAC-SHA256 hash (600,000 rounds). The node keeps its own copy of the hash, so SFTP keeps working while the panel is down.
- After 8 wrong passwords from one address, that address is refused for 10 minutes. One address may hold 8 connections at a time, and a node accepts 100 in all.
- The host key is created on first use (`/var/lib/enderite/sftp/host_ed25519.pem`) and never changes by itself.
- The panel's [IP access policy](admins-and-security.md) covers the panel's API, **not** the SFTP port. Restrict that port with your firewall.
- The SFTP service uses the widely used Go libraries `golang.org/x/crypto/ssh` and `github.com/pkg/sftp`, limited to password login and the SFTP subsystem. If you do not need SFTP, leave it off; if you do, keep the port reachable only from the networks that need it.

## Limits

- Password login only. Public keys are not supported yet.
- One setting per node (`sftpListen`) cannot be changed from the panel.
- Individual file operations over SFTP are not logged; only the account changes are.
- Overwriting a file over SFTP does not keep an earlier version (the file manager's editor does).
- A server moved to another node takes its account along, if that node has SFTP switched on; otherwise SFTP is turned off for it and the transfer notes say so.

## Troubleshooting

| You see | Do this |
|---|---|
| "SFTP is switched off on this node" | Add `sftpListen` to the node's `daemon.json` and restart the daemon, as above. |
| "This node's daemon is too old" | Update the daemon on that node ([updating](updating.md)). |
| Connection refused / times out | The port is blocked by a firewall, or `sftpListen` is bound to `127.0.0.1`. |
| "Permission denied" when signing in | Wrong user name or password. Use **New password**. After 8 failures wait 10 minutes (or restart the daemon). |
| "Permission denied" when saving | The account is read-only, or the file is not writable. |
| "no space left" | The server's disk limit is reached. |
| The client warns that the host key changed | The node was reinstalled or `/var/lib/enderite/sftp/` was deleted. Compare the fingerprint on the card before you accept it. |

[File manager](files.md) · [Servers](servers.md) · [Admins and security](admins-and-security.md)
