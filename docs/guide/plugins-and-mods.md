# Plugins, mods and modpacks

This page covers adding plugins and mods to a server. Plugins and mods are code that runs on your server, so install only what you trust.

## Plugins (Paper, Folia, Spigot, Velocity)
**Plugins** tab → search **Modrinth**, **Hangar** or **SpigotMC**, pick a version and install. Enderite filters by your server's software
and Minecraft version, shows whether a version is compatible, and checks the file's checksum where the site publishes one.

- Required dependencies from Modrinth (and from Hangar when it names the project) are installed first.
- SpigotMC offers no checksums and only the latest version, so you must tick an acknowledgement to install from it. Premium or externally hosted resources cannot be downloaded.
- You can **disable** (the file is renamed), **enable**, **update** and **remove** plugins. Jars you uploaded yourself are listed as *unmanaged*.
- **Restart the server** to load a new plugin. Removing a plugin keeps its data folder.
- Vanilla servers have no plugins tab; Velocity only accepts proxy plugins.

### Jars you added yourself
Jars you uploaded or copied in have no known origin, so they get no update checks. The Plugins tab offers **Look at N jars**: your node reads each jar's checksum and its own description (`plugin.yml` and similar).

- A jar that is **byte-for-byte a file published on Modrinth** is recorded automatically, with its version, and from then on gets update checks.
- Anything less certain is **only suggested**: a likely or possible project from a repository, based on the name. Nothing is recorded until you press *Yes, this one*, or search a repository yourself (*Choose the project…*) and pick it. SpigotMC offers no way to recognise a file by checksum, so those links are always your choice.
- When you choose a project, Enderite looks for the exact version by checksum, then by the version number the jar reports. If neither works the version stays *unsure*: it is shown as "maybe newer" when the repository has a different release, and it is never included in *Update all*.
- A wrong link is undone with the unlink button; the jar is not touched.

In the version list of a repository project, versions that are not listed for your server's Minecraft version are kept in a separate section, *Other versions*. They can be installed (*Install anyway*) but may not work.

## Mods (Fabric, Forge, NeoForge)
Create the server with the loader you want. The tab becomes **Mods** and installs single mods from Modrinth into `mods/`.
The loader's installer is downloaded, verified against its Maven checksum (no checksum means refusal) and run in a throw-away container.

## Modpacks (.mrpack from Modrinth)
On a loader server open the **Modpack** card, search, choose a pack version matching your Minecraft version and loader, and install.
The server must be stopped. The pack is fully checked before a single file is written; wrong version or loader, Quilt packs, missing
checksums, disallowed hosts and unsafe paths are refused with the reason. Installing again replaces the files of the previous pack.

## Editing a plugin's config

On the Plugins tab, open a plugin's **config** to edit its YAML file in place (if the plugin has several, pick one from the list).
Enderite checks the YAML syntax as you type and can show a comparison with the saved file. A valid file may still contain a value the plugin rejects.
If the file changed on the server after you opened it, close and reopen the editor so you do not overwrite newer changes.
Most plugins read their config at start, so restart the server or use the plugin's own reload command.
A plugin with no YAML config yet creates one the first time the server starts with it installed.

## Plugin profiles

A **profile** remembers which repository plugins a server uses, so you can set another server up the same way.
Save one on the Plugins tab (give it a name), then choose **Apply here** on another server. Plugins that do not fit the other server's software or version are reported and skipped.
A profile does **not** copy jars or settings, and plugins you uploaded by hand cannot be included. Applying installs the newest compatible release of each plugin, not the exact versions you had.

## Tips
- Plugins and mods are code that runs on your server. Install only what you trust.
- Plugins that need a database (for example LuckPerms) can use the managed [MariaDB or Redis](databases.md).
