# Servers

Each Minecraft server runs in its own locked-down Docker container. This page walks through creating servers, organising them and using the tabs of a server's page.

## Create a server

**Servers → New server** (or start from a [template](#templates-and-schedules)).

| Choice | Notes |
|---|---|
| **Software** | Plugin servers (Paper, Purpur, Leaf, Folia, Spigot), Vanilla, Velocity, Fabric, Forge, NeoForge, **manual JAR** for other Minecraft software, or **Java app** for a program that is not Minecraft ([below](#run-your-own-java-program-java-app)). |
| **Version** | Versions and builds come from the upstream projects. A Java older than the version needs is refused (it cannot start). A much newer Java than an old version expects (for example Java 25 on 1.8) is allowed: the panel only shows a warning, because it often fails but the choice is yours. |
| **Memory** | **Server memory** (the Java heap) and the **memory limit** for the whole container. See [Memory and performance](memory-and-performance.md). |
| **CPU and disk** | Optional limits. A server over its disk limit is stopped and flagged. |
| **Exposure** | Who can reach the port. Defaults to **This machine only**. See [Networking](networking.md). |
| **Node** | Which machine runs it, or **automatic**. See [Nodes](nodes.md). |

Downloads are checked against the published checksum and refused if they do not match. **Spigot** is compiled on your machine with BuildTools, which takes a few minutes.
For a manual JAR, upload the jar on the **Installation** tab; the panel refuses to start a server without one.

## Run your own Java program (Java app)

Pick **Java app** as the software to run any Java program that is not a Minecraft server: a license server, a Discord bot, a web service. You get the same container sandbox, limits, console, files, backups, schedules, monitoring and crash handling as for a Minecraft server.

| Choice | Notes |
|---|---|
| **Java** | The version your program was built for (8, 11, 17, 21 or 25; default 21), or a Java you installed on the Java page. Enderite cannot tell what your program needs. |
| **Port the program listens on** | The port inside the container (default 8080). The program must listen on `0.0.0.0` and this port. The host port is mapped to it, and the usual exposure choices apply ([Networking](networking.md)). |
| **Program arguments** | Passed after the JAR. Your program may use its own port and address options (`--port 9090`, `--host=0.0.0.0`, `--server.port=9090`); the port in the field above is the one Enderite publishes, so use the same number. Shell syntax, absolute paths and `..` are still refused. Needs daemon protocol 17. |
| **JAR** | Create the server, then upload the JAR on the **Installation** tab (**Upload custom JAR**) and choose it under **Startup**. Nothing is downloaded. |
| **Shell** | The **Shell** tab runs one command at a time in the program's folder, also while the program is stopped (for example to inspect or repair its database file). It needs the `servers.shell` permission, which is off by default. See below. |

What is different from a Minecraft server: there is no version, EULA, `server.properties`, Players, Worlds, Config or Plugins tab, and Enderite never writes Minecraft files into the folder. The server counts as **Running** as soon as the process is up (Minecraft servers wait for their "Done" line). Stopping sends the process a stop signal (SIGTERM) and kills it after 30 seconds, so the program should shut down on SIGTERM. The command line is `java [JVM flags] -jar your.jar [arguments]`; the JVM runs as an unprivileged user in a container with a read-only root file system, so the program can write only to its own folder (the working directory, `/data`) and `/tmp`. A program that writes elsewhere (a database path outside its folder, say) fails with a "read-only" error: change its configuration so that it stays inside its folder.


### The Shell tab

Type a command, press **Run**, read the output and the exit code. Each command runs in a throw-away container made from the program's own Java image, limits and folder (`/data`), as the same unprivileged user, with a read-only system and no extra privileges. Good for `ls`, `cat`, `sqlite3`, `java -jar tool.jar`, fixing file permissions or looking at a database file while the program is off.

- **One command at a time**, up to 600 seconds (default 60), then it is stopped. The output keeps the last 500 lines.
- **No interactive programs.** Input is closed, so editors and prompts do not work.
- **Network allowed.** The container can reach the internet (to download a file, say) but is not on your server networks, so it cannot reach your other servers or databases.
- **Only your files.** It cannot see other servers, the panel or the node. Changes to the files are real; if the program is running they apply when it restarts.
- **Audited.** Every command is recorded in the audit log with who ran it.
- The node needs the protocol 16 daemon (update it if the tab reports this).
## Which tab a server opens on

A server opens on its **Overview** unless you choose otherwise: **Settings → Appearance → Section a server opens on** (for example **Console**). It applies to your account only; see [Language and themes](appearance.md#the-section-a-server-opens-on).

## A server's icon

Every server has an icon and a colour, shown next to its name in the server list, the dashboard, the quick search and on its own page. Until you choose, the icon comes from the name or kind of server (a house for a lobby, swords for PvP, a network for a proxy) and each new server gets the next colour in line.

Change it under the server's **Settings → Icon**. Named colours follow the [theme](appearance.md#icons); a custom colour stays the same. The icon belongs to the server, so every administrator sees it. It is separate from the picture players see in the game's server list.

## The server list

**Servers** shows one row per server with its status, software and version, node, address (with a copy button), CPU, memory and disk use, and power buttons.
Usage appears while the server runs; otherwise the row shows the configured limit. Narrow screens show fewer columns.

- **Search, filter and sort:** search by name, filter by status or tag, or sort by name, status, software, memory or CPU use. These only change what *you* see.
- **Reorder:** drag the handle at the start of a row. With the keyboard, focus the handle, press Space, move with the arrow keys and press Space again.
  The order is saved for your account only, and the dashboard follows it. Handles are hidden while a filter or a sort other than **My order** is active.
- **Tags:** label a server under **Settings → Tags** (up to 8 tags of 24 characters), then filter by tag. Tags show under the name.
- **Bulk actions:** tick servers (or the header box) to **Start**, **Stop** or **Restart** them together. They run one after another, stopping and restarting ask first,
  and servers already in the wanted state are left alone and named in the report.

## Finding things quickly

- **Ctrl/Cmd+K** (or **Quick jump** in the sidebar) opens a box that jumps to pages, servers and each server's Console, Files and Monitoring tabs.
- The **bell** lists recent events (crashes, failed backups, offline nodes, high memory). A badge counts those newer than the last time you opened it in this browser.
  Events are kept for 14 days. To get them elsewhere, set up [Alerts](alerts.md).
- The **Dashboard** shows totals and a **Needs attention** list of servers that have crashed or are in an error state.

## The tabs of a server

| Tab | What it is for |
|---|---|
| **Overview** | Status, power buttons, address and connection test, live usage, health checks and crash details. |
| **Console** | The live log, a command box and [sharing a log by link](#share-a-log-by-link). |
| **Players** | Whitelist, operators and bans. See [Players and worlds](players-and-worlds.md). |
| **Worlds** | The Overworld, Nether and End folders. See [Players and worlds](players-and-worlds.md). |
| **Files** | The [file manager](files.md). |
| **Config** | A visual editor for `server.properties`, plus the server icon and message of the day. |
| **Plugins / Mods** | [Plugins, mods and modpacks](plugins-and-mods.md). Not shown on Vanilla or for a Java app. |
| **Backups** | [Backups](backups.md). |
| **Schedules** | Commands, power actions and backups at set times or after an event. |
| **Network** | Ports, exposure, networks and detected ports. See [Networking](networking.md). |
| **Monitoring** | Charts, TPS and spark profiling, disk use. See [Memory and performance](memory-and-performance.md). |
| **Installation** | Software version and updates, startup (Java, jar, flags, arguments), upload of a manual jar. |
| **Settings** | Memory, CPU and disk limits, crash recovery, tags, environment, templates, moving to another node, deleting. |
| **Activity** | Who did what on this server. |

Tabs you lack permission for are hidden, and Velocity servers do not show tabs that make no sense for a proxy.

## Power and crashes

**Start**, **Stop** (graceful, then forced after a timeout), **Restart** and **Kill** are on the Overview. Enderite remembers what you asked for, so a stop you requested is never mistaken for a crash.

Crashes are recorded with the last log lines. The **Health** card scans the recent log for known problems and explains them in plain words.
Out-of-memory kills (exit code 137) get a diagnosis and a suggested new limit.

**Settings → Crash recovery** decides what happens next: never restart, restart once, retry a number of times, or always, with growing delays between tries.

## Console

A live log with colours, command history (↑ and ↓), and a command box. Type commands without the leading `/`.
History survives restarts and removing the container. You can save **quick commands** under the box for one-click reuse; they belong to your account (up to 20), so they follow you to every browser.
The console shows the **current run and the one before it**, with a line where the current run starts. Open **Log history** to choose how many lines to load of each (up to everything the node still has, roughly the last 30 MB) and how many the page keeps. Long Java stack traces are folded under the line that names the error: click to open them. Older nodes (before daemon protocol 19) only show the last 200 lines.
An open console closes within about 15 seconds if your access is removed.

## Config tab

A visual editor for `server.properties` that keeps your comments and unknown keys and writes only what you changed.
Settings Enderite manages itself (port, IP, RCON) are locked. Before every start Enderite also clears `server-ip` in the file if something set it (imported servers often have `127.0.0.1`), because a fixed address makes the server unreachable from Docker and from a proxy; the change is recorded in the audit log as *Listen address fixed before start*. Other files can be edited in the [file manager](files.md).
The same tab holds the **server icon** and **message of the day**.

## Startup: Java, jar and flags

**Installation → Startup** (server stopped) lets you choose a **Java runtime**, the **server JAR**, JVM flags and program arguments.
Newer Minecraft versions need newer Java; the panel shows what your version needs. The **Java** page (sidebar) installs more runtimes.
A server is shown as **Running** once it prints its `Done (…)!` line. If your server software prints something else, enter a **Ready pattern** (a regular expression such as `Listening on .*:\d+`; needs daemon protocol 18, and the lookahead and back-reference parts of regular expressions are not supported). Leave it empty for the usual line.

JVM flags are checked against an allow-list: no agents other than a plain `-javaagent:name.jar` from the server's own folder, no heap flags (use the memory settings), and no flags that run commands.

## Templates and schedules

- **Templates:** **Settings → Save as template** stores a server's configuration (no files). Create new servers from it with **New server** or the **Templates** page. Port and RCON settings are not copied.
- **Schedules:** run commands, power actions and backups on a cron timetable, in a time zone you choose, or when [something happens](#start-a-schedule-with-an-event), with a history of each run. You need the permission for what the schedule does (console, power or backups), and so does the administrator or API token that last saved it each time it runs; otherwise the run fails and its history says why.
  For example `0 4 * * *` runs every day at 04:00. Use **Edit** on a task to change its name, timetable, time zone or settings, or even what it does, without deleting it; its history stays. **Pause** keeps a task but stops it from running.

### Several steps
**Add a step** puts more actions in one schedule, up to 20. They are done one after the other: a power step waits until the server is running or stopped, a backup step until the backup has finished, and a **Pause** waits up to an hour. For example: `say Restart in one minute` → Pause 60 s → Backup → Power: restart.

When a step fails, the rest is left out, unless you tick **If this step fails, go on with the next one**. While a schedule runs, its row shows the step it is at and a **Cancel run** button. If the panel restarts in the middle, the run is not taken up again and the history says so.

### Only while nobody is online
**Only while no player is online** skips a run when somebody is playing, or waits up to a time you choose for the last player to leave. When Enderite cannot find out who is online, the run is skipped too. This also counts for **Run now**, without the waiting.

### Start a schedule with an event
Under **Starts** you choose what starts it:

| Starts | Notes |
|---|---|
| At set times | The cron timetable. |
| When a player joins, joins for the first time, or leaves; when the last player has left | Read from the console log, so a plugin that hides or changes the join and leave messages in the log can hide them from Enderite. The first join is known from the player files in the world; a proxy has none, so it is not offered there. Write `{player}` in a command to use the player's name. |
| When the server has started, has stopped, or crashes | |
| When a backup has finished or fails | |

**Shortest time between two starts** ignores events that come too soon after each other. With a backup step it is at least 15 minutes and with a power step at least 5, and a step that would set off its own event again is refused, so a schedule cannot go round in circles. Events while the panel is not running are missed. A Java app has no player events.

## Share a log by link
**Console → Share log** puts the newest console lines, or a file from the `logs` folder, on [mclo.gs](https://mclo.gs), a free site that Minecraft support usually asks for, and gives you the link. Anyone with the link can read the log.

Enderite first takes out IP addresses, passwords, keys and what players type after `/login` or `/register`, as far as it recognises them. It cannot promise to find everything a plugin prints, so look through the log before you send the link. At most the newest 25,000 lines are shared. You need the console permission; the audit log records who shared what. The machine that runs the panel must be able to reach `api.mclo.gs`.

## Updating the server software

**Installation → Update** picks a new version or build. Enderite wants a backup from the last 24 hours first, or can take one for you.

**Activity → Timeline** shows when the server started, stopped, restarted or crashed, and who did it (an administrator, a schedule, or automatic recovery), with how long each run lasted. A run whose end Enderite did not see says so instead of guessing.

**Installation → Updates** looks for you: it says when a newer stable build of your version exists, lists newer releases, and for a version you pick shows whether Java would change and which plugins are not listed as supporting it (plugins with no stated versions are marked "cannot tell"). "Back up and update" takes the backup, then installs. If the new version misbehaves, **Roll back** puts the previous jar back (one step only, while the server is stopped). It does not undo changes the newer version made to your worlds: restore the backup for that.
The previous jar is kept as `server.jar.previous`.

## Deleting a server

Stop the server, then use **Settings → Delete server**. By default the container is removed and **the files stay on the node**. Tick *Also permanently delete the server's files* to remove worlds and configs too (you are asked to confirm).
Deleting files cannot be undone: take a [backup](backups.md) first if the world matters.

## Bringing files from an existing server

Tick **I already have a server and want to import its files** when creating a server, or use **Import existing server…** on the Files tab. See [Importing existing servers](importing.md#import-files-into-a-new-server).

## Related

[Memory and performance](memory-and-performance.md) · [Networking](networking.md) · [Plugins and mods](plugins-and-mods.md) · [Backups](backups.md)
