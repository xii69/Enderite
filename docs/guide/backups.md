# Backups and moving servers

Backups protect your worlds from mistakes, crashes and broken disks. Set one up the day you create a server: it takes a minute and it is the thing you will wish you had.
This page is about Minecraft servers. For Enderite's own settings and database, see [Updating and backing up](updating.md#back-up-enderite-itself).

## Backups
**Backups** tab → *Create backup*, or schedule one (**Schedules** tab → *New scheduled task* → action *Backup*, for example `0 4 * * *`).
- Archives are `tar.gz` files with a recorded checksum, stored on the node or in an **S3-compatible bucket** (Settings → backup destinations; the keys are encrypted and never shown again).
- A running server is flushed (`save-all`) first, so worlds are consistent. For a perfectly consistent copy, stop the server.
- You can exclude folders (patterns) and **lock** a backup so retention never deletes it.
- **Retention:** keep the newest N and/or backups younger than a number of days. The newest successful backup is never removed by retention.
- Backups are **not encrypted**. Use bucket-side encryption if you need it.

## Restore
The server must be stopped. Enderite checks the checksum, takes a safety backup of the current state (unless you switch that off), then restores.
Unsafe archive entries (absolute paths, `..`, links, device files) are rejected. If anything fails, the current files are kept.

## Updates need a backup
Updating the server software asks for a backup from the last 24 hours, or can take one for you first.

## Move a server to another node
Settings → *Move to another node* (needs two nodes, see [Nodes](nodes.md) and the `servers.transfer` permission).
Enderite backs up on the source, copies the archive through the panel machine, restores it on the target and only then switches the
server over. If anything fails, the server stays where it was. Make sure the panel machine has room for the archive (`ENDERITE_TRANSFER_DIR`).

## Database backups
Databases and Redis have their own backups and schedules, see [Databases and Redis](databases.md).

## Related

[Servers](servers.md) · [Nodes](nodes.md) · [Updating and backing up Enderite](updating.md) · [Alerts](alerts.md) (get told when a backup fails)
