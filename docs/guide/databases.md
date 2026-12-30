# Databases and Redis

Plugins such as LuckPerms, CoreProtect or proxies with a shared cache need MariaDB and/or Redis. Enderite can run them for you and
gives you tools to look inside. Find them under **Databases** and **Redis** in the sidebar.

## Two ways to host
- **Managed:** Enderite starts a container on the panel machine, keeps it running, and stores the root password encrypted. It listens on `127.0.0.1` only and on a private Docker network named `databases`.
- **External:** point Enderite at a database server you already run (address and credentials are checked when you add it).

## Connecting a Minecraft server
Open the instance → **Connect**. Pick your server and Enderite joins it to the `databases` network (the server must be stopped). The tab shows
ready-to-copy snippets with the host name (for example `mariadb-main`), port, database, user and password.

## MariaDB
- **Databases and users:** create and delete databases (deleting asks you to type the name), create users with full / read-write / read-only access.
  A user can be given **several databases or all of them**. "All" means the databases that exist now; databases created later need their own grant.
- **Data editor:** browse tables with paging, sorting and filters; edit, insert and delete rows (tables with a primary key). Views and tables without a key are read-only.
- **SQL console:** one statement at a time, 30 s limit, 1000 rows. It asks you to confirm `DROP`, `TRUNCATE`, and `DELETE`/`UPDATE` without `WHERE`.
- **Import:** copy live from another MariaDB/MySQL server, or upload a `.sql` / `.sql.gz` dump (up to 8 GiB). Tables, views, triggers, routines and events come across; row counts are verified.
- **Export:** download a `.sql.gz` (structure only is optional).
- **Most clients at once (max connections):** how many connections MariaDB accepts together. A new instance gets **500**
  (MariaDB's own default is 151, which a few plugins that each keep a pool open can use up). Set it when you add the
  instance or later under Settings; it must be between 10 and 10,000. Changing it needs the instance **stopped**: the
  container is rebuilt with `--max-connections=<value>` and the data is kept. Instances made before this setting existed
  show "MariaDB's own default (151)" until you set a value (enter 151 to return to it). Every connection costs memory, so
  raise the memory limit with a higher number. When the limit is reached, new clients (and the panel) get "Too many
  connections"; MariaDB keeps one spare place for the administrator account, which is how the panel can still look in.
  Needs a node whose daemon speaks protocol 24; the panel says when it must be updated. Not available for Redis or for
  databases you only connect to.

## Redis
Overview (memory, clients, hit rate), key browser with search and filters, editors for strings, hashes, lists, sets and sorted sets, TTL, rename and delete,
a console that blocks dangerous commands (`CONFIG`, `SHUTDOWN`, `EVAL`, …; `FLUSHDB`/`FLUSHALL` need the instance name), and import/export.

## Backups
Each instance has backups and cron schedules (at most hourly) with retention, lock, download and restore (to another name if you like).
Backups are plain files on the panel machine (`/var/lib/enderite/db-backups` by default): copy that folder off the machine as well.

## Permissions
`databases.query` (browse), `databases.edit` (change data, run SQL) and `databases.manage`; the same three for `redis`. Only the owner has them until you grant them to others.

## Related

[Networking](networking.md#plugin-configs-that-say-localhost) · [Backups](backups.md)
