# Frequently asked questions

Short answers, with links to the full pages.

## About Enderite

**What is Enderite?**
A self-hosted web panel for running Minecraft servers. Each server runs in its own Docker container, and you manage everything from a browser.

**Is it free?** Yes. It is open source under the [MIT License](../../LICENSE).

**Is it ready to use?** Version 1.0 is feature-complete, but it is a new project and the installer has not been run on every Linux distribution.
Use it for servers you can afford to experiment with, and keep backups.

**Can it run something other than Minecraft?** Any Java program, yes: choose the **Java app** software and upload the JAR ([how](servers.md#run-your-own-java-program-java-app)). Other languages and ready-made Docker images are not supported. The Minecraft extras (plugins, worlds, players, memory planning for plugins) are not offered for a Java app.

**Does it send my data anywhere?** The panel talks to Mojang, PaperMC, Modrinth, Hangar, SpigotMC, Fabric, Forge, NeoForge, Docker registries and Java vendors to download what you ask for. A log goes to mclo.gs only when somebody presses **Share log**.
It has no analytics or telemetry. spark profiles are uploaded by the spark plugin, not by Enderite.

## Installing and updating

**Which systems work?** Ubuntu and Debian only. Ubuntu 22.04 and 24.04 are the best tested. Other Linux distributions, Windows and macOS are not supported.

**How much RAM and disk do I need?** About 2 GiB of RAM or swap while installing, 4 GiB of free disk plus your worlds, and memory for each server (2 GiB is a comfortable start for a small one).

**Will the installer break my other software?** It scans first, shows what could clash, and asks before changing anything. It installs only what is missing and never runs a system upgrade on Ubuntu.
`sudo ./scripts/install.sh --check` shows the plan and changes nothing.

**How do I update?** `sudo ./scripts/update.sh`. It backs up the database first and your servers keep running. See [Updating](updating.md).

**How do I change the domain, HTTPS setup or a port after installing?** Run `install.sh` again with the new option; it keeps your data and your other choices. See [Changing things later](changing-things.md).

**Can I make servers open on the Console instead of the Overview?** Yes: **Settings → Appearance → Section a server opens on**. It is saved per account ([how](appearance.md#the-section-a-server-opens-on)).

**Can I install it in Docker?** Not as a supported setup. The daemon needs the host's Docker socket and files, and the installer manages systemd services.

## Servers and memory

**What is the difference between "server memory" and "memory limit"?**
Server memory is the Java heap (what Minecraft uses). The memory limit is the whole container, which must also hold Java's own overhead. Give the limit about 0.5 to 1.5 GiB more than the server memory.
See [Memory and performance](memory-and-performance.md).

**My server crashes with `OutOfMemoryError: Metaspace`.** Switch the server to the *Server memory + limit* mode and give the limit more room. That mode caps nothing outside the heap.

**Can I run Purpur, Leaf or another fork?** Yes: choose **manual JAR**, create the server, and upload the jar on the Installation tab.

**Can I run several servers on one machine?** Yes, as many as the machine's memory and CPU allow. Give each its own memory and port. For a network of servers, use a Velocity proxy: see [Networking](networking.md#several-servers-behind-one-proxy).

**Can I run Bedrock or Geyser?** Geyser is a plugin, so it installs like any other, and its UDP port can be added on the Network tab. Dedicated Bedrock servers are not supported.

**Can I use my own Java version?** Yes. Install Corretto, Temurin or your own build on the **Java** page and choose it for the server.

## Players and connections

**Why can't my friends connect?** New servers are reachable from this machine only. Change the exposure on the Network tab, open the port in your firewall or cloud security group, and forward it on your router if you are at home.
See [Networking](networking.md) and [Troubleshooting](troubleshooting.md#players-cannot-connect).

**Which ports do I open?** Your Minecraft ports, and the panel's port for the people who use the panel. The API (4000), the panel's inner port (3000) and the daemon (8443) stay on the machine in a single-machine install.

**Can I put the panel on the internet?** Yes, over HTTPS (`--https` or `--domain`), with two-factor authentication on every administrator. Never use the plain-HTTP mode across the internet.

**Can I use a domain for my Minecraft server?** Yes: point a DNS `A` record (or an `SRV` record if you use a non-default port) at your machine. DNS is outside Enderite.

## Files, plugins and mods

**How do I install plugins?** Plugins tab, search Modrinth, Hangar or SpigotMC, and install. Restart to load. See [Plugins and mods](plugins-and-mods.md).

**Can I install mods and modpacks?** Yes for Fabric, Forge and NeoForge, including Modrinth `.mrpack` modpacks. CurseForge packs are not supported.

**Can I edit files while the server is running?** Yes, but most files are read at start, so restart (or reload) afterwards.

**Can I use SFTP?** Yes: every server can have its own SFTP account (Files tab, *SFTP access*), once SFTP is switched on for the node. See [SFTP](sftp.md). The file manager also handles uploads, downloads, zip and extract, and an editor. To bring in a server you already have, use [Import files](importing.md#import-files-into-a-new-server).

## Backups and safety

**How do I back up my worlds?** Schedule a backup on the server's **Schedules** tab, ideally to an S3-compatible bucket as well as the machine. See [Backups](backups.md).

**What else should I back up?** `/etc/enderite/api.env` (the master key) and the PostgreSQL database. See [Updating and backing up](updating.md#back-up-enderite-itself).

**Are backups encrypted?** No. Use bucket-side encryption if you need it.

**Is Enderite secure?** It uses strong defaults: Argon2id passwords, two-factor authentication, signed and pinned panel-to-daemon traffic, locked-down containers and confined file access.
It has had a thorough self-review but **no independent audit**. Docker access is root-equivalent, so protect administrator accounts. See [Administrators and security](admins-and-security.md).

**I lost my 2FA device or my password.** Use a recovery code, or ask another administrator with the `admins.manage` permission to reset your account.
If you are the only administrator and have neither, reset the account from the panel machine with `reset-admin`: [Troubleshooting](troubleshooting.md#i-lost-my-2fa-device).

**I lost `api.env`.** The stored secrets (node secrets, 2FA seeds, saved credentials) cannot be decrypted. You would need to set them up again. Keep a copy.

## More machines

**Can I run servers on more than one machine?** Yes, by adding **nodes**. See [Nodes](nodes.md). Managed databases run only on the panel's own machine.

**Can I move a server between machines?** Yes, from the server's Settings (**Move to another node**). See [Backups](backups.md#move-a-server-to-another-node).

## Getting help

**Where can I ask for help?** On the [Enderite Discord](https://discord.gg/sp4jSSUdQU).

**Where do I report a bug?** [GitHub Issues](https://github.com/xii69/Enderite/issues). Include your OS, how you installed, what you expected, what happened and the relevant lines from
`journalctl -u enderite-api -u enderite-daemon`. Remove passwords and tokens first.

**Where do I report a security problem?** Privately, through the repository's **Security** tab → **Report a vulnerability**. Please do not open a public issue.

**Can I help?** Yes. Open an [issue](https://github.com/xii69/Enderite/issues) or a pull request.
