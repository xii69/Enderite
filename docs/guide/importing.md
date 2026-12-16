# Importing existing servers

You can bring servers you already run into Enderite in two ways:

- **[Import files](#import-files-into-a-new-server)** in the panel: the quickest for one server. It copies your files into a server you just created and fixes the owner.
- **[By hand](#by-hand)**: copy the files yourself on the machine.

## Import files into a new server

Use this when you already have a server (a folder with a world, plugins and configs) and want its files in Enderite. The import only adds files. It never changes the server's settings, software or ports.

1. Create the server as usual (**Servers → New server**). Pick the same software and version, or choose *I will upload my own server JAR*. Tick **I already have a server and want to import its files**. (You can also open the import later from the **Files** tab or from **Installation → Import existing files…**.)
2. When the software is installed, the **Import existing files** dialog opens. You need the `servers.import` permission, which is off by default (see [Administrators and security](admins-and-security.md)).
3. Choose the source:
   - **A folder on the node.** Enderite runs without root privileges and cannot read your home folder, so you first copy the folder into the node's *import folder*, `/var/lib/enderite/import/`. The dialog shows the exact command for your folder. It looks like this:
     ```bash
     sudo cp -a /home/me/survival /var/lib/enderite/import/survival && sudo chown -R enderite:enderite /var/lib/enderite/import/survival
     ```
     The `chown` is what fixes the file owner: the files end up belonging to the Enderite user, like every other file of a server. Click **Refresh** in the dialog, pick the folder and read the summary (files, size, worlds, JAR), then **Import**. Your original folder is not touched.
   - **An archive from this computer** (`.zip`, `.tar.gz`, `.tgz`, `.tar`). It is uploaded, unpacked into the server, and the upload is removed. If the archive holds one folder with everything inside, that folder is dropped so the files land in the server's own folder. This needs the `servers.files` permission. Big worlds are quicker through the import folder.
4. The server must be stopped. Files that already exist in the server are **replaced**; others are left alone. You can run the import again safely.
5. When it finishes, the dialog lists what to know:
   - `server-ip` in `server.properties` is cleared automatically every time the server starts, so a fixed address from your old setup cannot make it unreachable.
   - `server-port` is ignored inside the container (always 25565). Set the port players use on the **Network** tab.
   - If the server has no software yet and the folder had a JAR, choose it under **Installation → Startup**.
   - Symbolic links are never copied. They are counted and listed as skipped.
   - Files Enderite could not read (owned by root with mode 600, for example) are listed. Fix the owner with `sudo chown -R enderite:enderite` on the copy in the import folder and import again.
6. Afterwards you can delete the copy in the import folder from the dialog (**Delete the copy in the import folder…**). If a file belongs to another user and Enderite is not allowed to delete it, the dialog shows the `sudo rm -rf` command to run instead.

The import is recorded in the server's **Activity** and in the audit log. It needs protocol 15 on the node; update the node's daemon first if the dialog says so (see [Updating](updating.md)).

## By hand

1. Create a server with the same software and version. For custom jars (Purpur, Leaf, …) choose **manual JAR**. Leave it stopped.
2. On the **Installation** tab, **upload the jar**. The panel refuses to start a manual-JAR server without one.
3. Copy your other files into the server's data folder, `/var/lib/enderite/servers/<server-id>/` (the id is in the page address), keeping the same owner as the files already there.
   If the server uses the hard quota, its disk image must be mounted.
   You can also upload through the [file manager](files.md).
4. Inside the container the Minecraft port is always **25565** (Velocity: 25577), so `server-port` in `server.properties` must be 25565. Set the public port on the **Network** tab.
5. Plugin configs that connect to `127.0.0.1` or `localhost` must change: inside a container that address is the container itself. Use a shared Docker network and the other server's name, or a managed [database](databases.md).
   See [Networking](networking.md#plugin-configs-that-say-localhost).

## Related

[Servers](servers.md) · [Networking](networking.md) · [File manager](files.md)
