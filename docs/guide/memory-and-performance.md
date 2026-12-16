# Memory and performance

This page explains how Enderite gives memory to a Minecraft server, how to tell whether it has enough, and the tools for finding out why a server is slow.

## The two memory numbers

When you create a server (and later under **Settings → Memory**) you set two values:

| Setting | What it is | Example |
|---|---|---|
| **Server memory** | The Java heap, the memory Minecraft itself uses. Java is told `-Xms` and `-Xmx` are exactly this size and the memory is reserved when the server starts. | 2048 MiB |
| **Memory limit** | The most the whole container may use: the server memory **plus** everything Java needs around the heap. | 3072 MiB |

Java uses memory outside the heap too: class data (metaspace), network buffers, compiled code, thread stacks, garbage-collector bookkeeping and a memory-backed `/tmp`.
The gap between the two numbers is for all of that. With 2048 MiB of server memory and a 3072 MiB limit, 1024 MiB is left for everything else.

**Nothing outside the heap is capped by Enderite.** If a server dies with `OutOfMemoryError: Metaspace`, it is because the container ran out of room, never because of a cap Enderite set.
If a server is killed for memory, raise the limit. Enderite warns you when little is left outside the heap
(less than about 384 MiB for a normal server, 640 MiB for a modded one, 256 MiB for a proxy), and the limit must be at least 64 MiB above the server memory.

**Rule of thumb:** give the limit 1 to 1.5 GiB more than the server memory for modded servers, and about 0.5 to 1 GiB more for plain Paper.
Do not give the server all the machine's RAM: the operating system and other servers need some.

> Servers created before this mode existed keep their old mode until you change **Settings → Memory mode**.
> Changing it needs the server stopped, and the container is recreated the next time it starts.

### Older modes (Automatic, Percent, Fixed)

These are the other choices in the **Memory mode** list (*Automatic budget*, *Budget: heap as percent of the limit* and *Budget: fixed heap*). They divide a single limit between the heap and capped Java areas (metaspace, direct memory, code cache) and give the heap whatever remains.
They are still available, but the two-number mode is easier to reason about and cannot hit a cap you did not choose.
If you see `OutOfMemoryError: Metaspace`, `Direct buffer memory` or a code-cache error on one of the older modes, switch to **Server memory + limit**.

### Recommended Java flags

Tick **Recommended JVM flags** to use Aikar's published flags for game servers or Velocity's published flags for proxies.
They are on by default for new servers. Raw `-Xmx` and `-Xms` flags are blocked because the memory settings above control the heap.

## Is my server short of memory?

Open the server's **Overview**.

- **Memory** shows the container's real use, split into process memory, shared `/tmp`, page cache and kernel.
- **Peak since the server started** and the part used **outside the heap** show how close you get to the limit.
  When the peak reaches 90% of the limit, Enderite tells you what to raise it to. The peak is sampled every few seconds, so a very short spike can be missed.
- **Crashes with exit code 137** are out-of-memory kills. The crash card records the memory facts at that moment and says whether the heap, memory outside the heap or a full `/tmp` was the likely cause, with a suggested new limit.
- **Monitoring** tab: CPU, memory and network charts from one hour to seven days.

## Is my server slow?

The **Performance** card on the **Monitoring** tab needs the server running.

- **Ticks per second (TPS):** Enderite asks the server with `/tps` and `/mspt` (or `/tick query` on vanilla) and shows the answer.
  20 TPS is healthy. Lower means the server cannot keep up.
- **Profile with spark:** install the [spark](https://spark.lucko.me) plugin (many servers bundle it), choose a number of seconds and run a profile.
  When it finishes, **spark uploads the report to spark.lucko.me**, a third-party site, and prints a link. Enderite never uploads anything itself.
- **CPU:** a CPU limit holds the server back when it wants more. The Overview warns you when the limit held it back in 5% or more of the last minute.

The TPS and spark readers follow those tools' documented output and have not been tested against many real servers, so tell us if one fails on yours.

## Disk

- **Disk use** on the **Monitoring** tab shows which folders take the space, with sizes you can click into. Very large folders show lower-bound sizes.
- A server over its disk limit is stopped and flagged (this is not counted as a crash).
- With the **hard quota** (the installer turns it on when your machine supports loop devices), each server's disk limit is enforced by its own size-limited filesystem.
  Without it, Enderite checks every 20 seconds and stops the server when it is over its limit.

## Java version

Newer Minecraft versions need newer Java. The create form only offers combinations that work and shows what the version needs.
To use another Java (for example Java 25 for a fork), open **Java** in the sidebar and install Amazon Corretto or Eclipse Temurin (8, 11, 17, 21, 25) or your own `.tar.gz` with its checksum on a node,
then choose it under the server's **Installation → Startup**.

## Fonts for map and image plugins

Plugins that draw maps or images need fonts. Enderite builds a small image with fonts on the node the first time it is needed, which needs internet access there.
If that fails the server still starts, and the **Health** card on the Overview says why. Fix the node's network and restart the server.

## Environment variables and system properties

The **Environment** card in **Settings** (server stopped) lets you pass variables and `-D` properties to Java on the next start. Variables that could inject code (`LD_PRELOAD`, `JAVA_TOOL_OPTIONS` and similar) are refused; use the JVM flags for options.

## Related

[Servers](servers.md) · [Troubleshooting](troubleshooting.md#the-server-was-killed-with-out-of-memory-exit-code-137) · [Nodes](nodes.md)
