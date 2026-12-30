# Administrators and security

## Accounts and permissions
The first administrator is the **owner** with every right. For everyone else you tick exactly the permissions they get, or choose a [role](#roles),
on **all servers** or only on servers you choose (**Admins** in the sidebar).

| Permission | Allows |
|---|---|
| `servers.view` | See servers (all, or only those granted) |
| `servers.create` / `servers.delete` | Create (also templates, software catalogue) / delete servers |
| `servers.power` | Start, stop, restart, kill |
| `servers.console` | Read the console and send commands |
| `servers.files` | Browse, edit, upload, zip, delete files |
| `servers.import` | Import existing server files from the node's import folder (off by default; archive imports also need `servers.files`) |
| `servers.shell` | Run shell commands in the folder of a Java app (off by default). Equivalent to full control of that app's files, with network access from a sandbox |
| `servers.settings` | Settings, version, ports, networks. Also needed to **see** environment variables, JVM flags, program arguments and the start command, because they can hold passwords |
| `servers.plugins` | Plugins, mods, modpacks |
| `servers.backups` / `servers.transfer` / `servers.schedules` | Backups / move between nodes / scheduled tasks (a schedule also needs the permission for what it does: console, power or backups) |
| `nodes.view` / `nodes.manage` | See nodes / add, edit, cordon, remove, enrol |
| `networks.manage`, `templates.manage`, `backups.destinations`, `alerts.manage` | The matching pages |
| `databases.manage` / `databases.query`, `redis.manage` / `redis.query` | Manage / read and change data |
| `java.manage` | Install and remove Java runtimes |
| `updates.manage`, `audit.view`, `admins.manage` | Updates, audit log, administrators |

### Which databases
The database permissions say *what* someone may do. Which MariaDB and Redis instances they may do it with is chosen for each person: under **Database access** in the administrator's form (shown when they have a database permission), tick **All databases** or only some. Someone limited to some databases does not see the others, cannot add a new one, and can only give others the databases they may use. Administrators who existed before this choice was added still have all of them, so check the ones you do not fully trust.

Rules that protect you: you cannot grant what you do not hold, cannot edit yourself or the owner, and cannot remove the last owner.
Disabling an account signs it out at once. Your own password is changed only under Settings → Security, where the current one is asked for.

An administrator limited to some servers sees only those on the Health, Networks and database pages, reads in the audit log only what happened to those servers and what they did themselves, and cannot add a server to a network that holds a server they have no access to.

The panel hides what you cannot use, but it is the server that enforces it.

### Roles
A role is a named set of permissions, such as "Helper" or "Builder". Make one under **Admins → Roles** and choose it when you create or edit an administrator. When you change a role, everybody who has it changes at once. When you delete one, they keep the permissions they have at that moment. Which servers somebody may use is still set for each person, not in the role.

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
