# Administrators and security

## Accounts and permissions
The first administrator is the **owner** with every right. For everyone else you tick exactly the permissions they get, or choose a [role](#roles),
on **all servers** or only on servers you choose (**Admins** in the sidebar).

A permission that builds on another one (changing files builds on reading them) is ticked together with it.

| Permission | Allows |
|---|---|
| `servers.view` | See servers (all, or only those granted) |
| `servers.create` / `servers.delete` / `servers.transfer` | Create (also templates, software catalogue) / delete / move between nodes |
| `servers.console` | Read the console and logs, see the player lists |
| `servers.console.command` | Send console commands, profile the server, share its logs |
| `servers.players` | Change the whitelist, operators and bans |
| `servers.power` / `servers.kill` | Start, stop, restart / force stop |
| `servers.files` | Browse, read, search and download files |
| `servers.files.edit` / `servers.files.delete` | Create, change, upload, move, zip, unpack / delete files and saved copies |
| `servers.sftp` | The SFTP login. Whoever has it can read, change and delete every file, unless the account is set to read-only |
| `servers.import` | Import existing server files from the node's import folder (archive imports also need `servers.files.edit`) |
| `servers.shell` | Run shell commands in the folder of a Java app. Equivalent to full control of that app's files, with network access from a sandbox |
| `servers.backups` | See backups and make new ones |
| `servers.backups.restore` / `.download` / `.delete` | Restore / download / delete, lock and change how long they are kept |
| `servers.plugins` / `servers.plugins.manage` | See and search / install, update and remove plugins, mods and modpacks |
| `servers.schedules` / `servers.schedules.edit` | See / create, change, run and delete scheduled tasks (a schedule also needs the permission for what it does) |
| `servers.settings` | Server settings. Also needed to **see** environment variables, JVM flags, program arguments and the start command, because they can hold passwords |
| `servers.software` / `servers.network` | Server software, version and jar / ports and networks |
| `nodes.view` / `nodes.manage` | See nodes / add, edit, cordon, remove, enrol |
| `networks.manage`, `templates.manage`, `backups.destinations`, `alerts.manage` | The matching pages |
| `databases.query` / `.edit` / `.manage` | Browse data / change data and run SQL / manage instances, databases and users |
| `redis.query` / `.edit` / `.manage` | Browse keys / change keys and run commands / manage instances |
| `java.manage` | Install and remove Java runtimes |
| `updates.manage`, `audit.view`, `admins.manage` | Updates, audit log, administrators |

**Console without files.** `servers.console` and `servers.files` are separate. Some other permissions reach files anyway: `servers.sftp`, `servers.shell`, `servers.backups.download`, `servers.plugins.manage`, `servers.software`, `servers.settings` and `servers.import` (plugins, server jars and start options run code on the server). The panel says so when you tick one of them without `servers.files`.

After updating from 1.2.3 or older, everybody keeps what they could do: whoever had a permission that has since been split (for example `servers.files`) has all its parts, and so have roles and API tokens. Untick what they should not have.

### Different permissions on one server
When somebody is limited to chosen servers, each of them can have **Different permissions on this server**. Those replace the server permissions from above (or from the role) on that server only, so somebody can run the console on one server and edit files on another. Changing the role does not touch them. Permissions that are not about one server (nodes, databases, creating servers and so on) always come from above. An SFTP password somebody already knows keeps working when you take `servers.sftp` away: set a new one.

### Which databases
The database permissions say *what* someone may do. Which MariaDB and Redis instances they may do it with is chosen for each person: under **Database access** in the administrator's form (shown when they have a database permission), tick **All databases** or only some. Someone limited to some databases does not see the others, cannot add a new one, and can only give others the databases they may use. Administrators who existed before this choice was added still have all of them, so check the ones you do not fully trust.

Rules that protect you: you cannot grant what you do not hold, cannot edit yourself or the owner, and cannot remove the last owner.
Disabling an account signs it out at once. Your own password is changed only under Settings → Security, where the current one is asked for.

An administrator limited to some servers sees only those on the Health, Networks and database pages, reads in the audit log only what happened to those servers and what they did themselves, and cannot add a server to a network that holds a server they have no access to.

The panel hides what you cannot use, but it is the server that enforces it.

### Roles
A role is a named set of permissions. Enderite comes with **Viewer**, **Moderator**, **Operator**, **Developer**, **Server manager** and **Database editor**; change or delete them as you like, or make your own under **Admins → Roles**. Choose a role when you create or edit an administrator. When you change a role, everybody who has it changes at once. When you delete one, they keep the permissions they have at that moment. Which servers somebody may use is still set for each person, not in the role.

You can only make, change, give or delete a role whose permissions you all have yourself. A role that somebody else gave you cannot be changed by you.

## Protect your account
- Turn on **2FA** in Settings → Security and store the recovery codes.
- Add a **passkey** in Settings → Security to sign in with your fingerprint, face, device PIN or a security key instead of the password and 2FA code. Your password keeps working. Passkeys need the panel to be opened by a **domain name over HTTPS** with a certificate the browser trusts; browsers do not offer them for an IP address. A passkey belongs to the domain it was made on, so after a change of domain you add a new one.
- Sessions (Settings → Security) can be listed and revoked. Changing your password signs out your other sessions. Passkeys and API tokens do not depend on the password: tick the boxes under the form to remove them too, for example if you think somebody else used your account.
- **API tokens** (Settings → API tokens) are for scripts and other programs. They are shown once and can be revoked. Give each one only what it needs: read-only, chosen permissions, chosen servers, chosen IP addresses, an end date. No token can create other tokens or change administrators. See [Using the API](api.md).
- Repeated wrong passwords are refused for a while. Somebody else's attempts do not lock you out at an address you have signed in from before; from a new address you may have to wait fifteen minutes, or use a passkey.

## Sessions and sign-in history
**Settings → Security → Active sessions** lists every browser signed in to your account, with its address and when it was last used; **Sign out all other browsers** ends all but this one. **Sign-in history** shows the last 50 attempts on your account, including passkeys, wrong passwords and wrong 2FA codes. If you see an attempt you do not recognise, change your password.

## Who can reach the panel
Owner only: **Settings → Security → Who can reach the panel**. By default every address can reach the panel's API (and must still sign in). You can instead allow only some:

- **Addresses and ranges**: one per line, IPv4 or IPv6, a single address (`203.0.113.7`) or a range (`203.0.113.0/24`, `2001:db8::/32`).
- **Countries**: two-letter codes. Enderite downloads each country's address ranges from ipdeny.com when you save, and keeps them until you tick "Download the country ranges again". Country ranges are approximate: VPN and mobile users, and ranges that moved recently, can be misjudged. If a country's IPv6 list cannot be fetched, the page says so.

The machine that runs the panel is always allowed. Enderite **refuses to save** a policy that would block the address you are using, and **Try an address** tells you what the saved policy does with any address. A refused visitor gets "Access from this address is not allowed" before anything else, including the sign-in page's API calls; the first refusal from each address in ten minutes is written to the audit log.

This only works if Enderite sees visitors' real addresses. Behind a reverse proxy on the same machine that forwards `X-Forwarded-For` (the installer's proxy does) it does; if the page says it sees you as the machine itself while you are on the internet, the proxy is not forwarding it and a restriction would protect nothing. It protects the API (also for API tokens) and the live console, not the panel's static pages. A console that is already open is closed within seconds when its address is no longer allowed.

If you lock yourself out later (your address changed), see [Troubleshooting](troubleshooting.md#i-locked-myself-out-with-the-access-policy).

## Health
**Health** in the sidebar checks, when you open it: nodes that are offline or run an older daemon, disks that are 85 % or 95 % full (nodes and the panel machine), servers whose latest backup failed and schedules whose last run failed, and TLS certificates that expire within 30 days (the panel's own, when its address is https, and every https node).

## Keyboard shortcuts
Press **?** anywhere (outside a text field) for the list. **g** then **h**, **s**, **n**, **a** or **p** jumps to the dashboard, servers, nodes, audit log or health page. **Ctrl/⌘ K** searches.

## Audit log
**Audit** lists who did what and when, with filters, search and CSV export. Commands typed in the console, file changes and SQL statements are recorded. What was done with an API token shows the token's name.

## The honest security picture
- Browser to panel: httpOnly SameSite=Strict cookies, CSRF token plus Origin check, rate limits, argon2id.
- Panel to daemon: every request is signed (HMAC) and sent over TLS with a pinned certificate.
- Servers run in containers with all capabilities dropped, a read-only root, a non-root user and limits; file access cannot escape the server folder through symlinks.
- **Docker access is root-equivalent.** Someone who controls an administrator account controls the machine. Use 2FA, hand out `admins.manage`, `nodes.manage` and the database and file permissions carefully, and never expose the panel over plain HTTP.

Report vulnerabilities privately (see the repository's Security tab).

## Related

[Getting started](getting-started.md#3-sign-in-and-protect-your-account) · [Alerts](alerts.md) · [Updating and backing up](updating.md)
