# Storage: where your disk space goes

Running low on disk? Open **Storage** in the sidebar (or press `g` then `d`). It answers three questions for every node: *how full is each disk*, *what is taking the space*, and *what can I safely do about it*.

You need the `nodes.view` permission to look. Starting a scan and the two Docker clean-up buttons need `nodes.manage`.

## What you see

**Disks.** Every real disk filesystem on the machine with used, free and the share used. The disk Enderite keeps its data on is marked, and its bar is split by who uses it: Enderite's own data, Docker, the panel's database, everything else Enderite could read, and *not readable by Enderite*. A disk at 80% or more gets a warning, at 90% an alert (the same limits as `df`). The page also warns when a disk is almost out of *inodes* (file entries): then no new files can be created even though space is free.

**Where to look first.** A short list of things worth doing, worst first, each with how much it could free (always an upper bound, never a promise):

- leftover server folders and backups that no server of this panel owns (for example from a deleted or failed server);
- backups that have grown into a large part of the data, and which server they belong to;
- Docker images nobody uses, untagged images and unused build cache;
- servers with a hard disk limit whose image takes much more space than the files inside it;
- big system folders after a whole-machine scan (logs, the systemd journal, package caches, old snap versions, kernels), each with the command that is normally used to clean it.

**Enderite data.** What the data directory (normally `/var/lib/enderite`) holds, split by purpose: server files, disk-limit images, backups, managed databases, Java runtimes, console history, the import inbox and everything else. Below it, a table per server: files, backups (and how many archives) and the total, largest first. A server you have no access to is shown without its name.

**Docker.** Docker's own account of its space (images, containers, volumes, build cache) and the largest images with what uses them.

**The whole machine.** A tree of folders, largest first, that opens level by level, with a plain-words note on what well-known folders are for (`/var/log`, `/var/lib/docker`, `/usr`, …).

## Scanning

The disks and Docker are live every time you open the page. The split by server and the whole-machine tree come from a **scan**, which you start yourself:

- **Scan Enderite data** reads only Enderite's data directory. It is quick.
- **Scan the whole machine** also walks the rest of the disk. On a large disk it can take a few minutes (about 40 seconds for 700,000 files on the test machine).

A scan only reads. It does not follow links, does not cross into other disks, counts what files really occupy on disk (so a sparse file counts for what it uses, and a hard-linked file once), and stops at a time and file limit, then says its numbers are lower bounds. The result is kept in the node's daemon until it restarts, and the page says how old it is. Run it again for fresh numbers.

### What Enderite cannot see

The daemon does not run as root on purpose, so it cannot open other users' folders (`/root`, most of `/home`), Docker's own folder or system databases. Those folders are marked *partly unreadable*, and the disk bar shows the part it could not explain as **Not readable by Enderite**. Docker's numbers come from Docker itself and the panel database from PostgreSQL, so those are known anyway. For the rest, as root on the machine:

```bash
sudo du -xh --max-depth=1 / | sort -h | tail -15
```

repeat inside the largest folder to go deeper.

## What it can clean up

Three things can be removed from the page: two are Docker's and safe for running servers, the third is a **leftover**:

| Button | Removes |
|---|---|
| **Remove untagged images** | Docker images without a name that no container uses (leftovers of updated images) |
| **Remove unused build cache** | Build cache nothing is using; it only speeds up building the same image again |

Each asks first and is recorded in the audit log. Images that carry a name but are unused (such as an old Java image) are listed, not removed: a server pulls its image again when it needs it, but that costs a download, so you decide.

### Delete leftover

A row marked **leftover** in the server table is a server folder, a hard-disk-limit image or a backups folder whose id no server of this panel has (a server that was deleted without its data, or a failed install). **Delete leftover** removes, for that id: the server folder (a hard-disk-limit image is unmounted and its image file removed), any container still named after it, and its backups. It asks first, says what it will delete, cannot be undone, needs `nodes.manage` and is recorded in the audit log (`storage.remove_leftover`).

Safety: the panel refuses (409) when any server of this panel, on any node, has that id, and the daemon refuses to remove backups while the server folder still exists. Look inside first if you are not sure; a world you want to keep has to be copied out before you press it. Leftover **databases** and **Java runtimes** are shown but not deletable from here, and system files, Docker images with a name and other files are never deleted from the page. To use less space otherwise, lower the number of backups kept in a server's Backups tab (or send them to S3).

By hand on the machine, for a node without protocol 23: if `findmnt <dataRoot>/servers/<id>` shows a mount, `sudo umount` that folder and delete `<dataRoot>/quota/<id>.img`; then delete the folder (full path, no wildcards) and `<dataRoot>/backups/<id>`.

## Good to know

- Disk-limit images (servers with a hard limit) live in `quota/` and are counted once, with the server they belong to. The quota service keeps that folder closed to listing but lets the daemon look up each image's size, so they are measured (an older quota service hid them, and they showed up as "Not readable by Enderite"; restarting `enderite-quota` once fixes that on a node updated from the panel). An image only takes the space its files use: when files inside it are deleted, the quota service gives that space back to the machine's disk (about 30 seconds after a delete in the file manager, and for every server disk once an hour, which also covers SFTP, plugins and the server itself). The server can keep running while this happens.
- The numbers of a running server change while you look; the scan is a snapshot.
- On a node other than the panel's own machine, the panel database line is not shown.
- Needs a node whose daemon speaks protocol 22 (23 for Delete leftover); the page says when a node must be updated.
