# Players and worlds

## Players tab

The **Players** tab (not shown for Velocity proxies) manages the lists Minecraft keeps in its own files:

| List | What it does |
|---|---|
| **Whitelist** | When the whitelist is on (`/whitelist on` in the console), only these players can join. |
| **Operators** | Players who may run administrative commands. |
| **Banned players** | Players who cannot join. |
| **Banned addresses** | IP addresses that cannot join. |

How it works:

- Type a player name and add it. The command is sent to the running server, and the list updates as soon as the server has written it.
  The server looks the player up and records the identifier itself, which is why adding needs the server to be running.
- While the server is **stopped** you can still **remove** entries, but you cannot add new ones.
- Everything you do here goes into the [audit log](admins-and-security.md#audit-log).

## Worlds tab

The **Worlds** tab (not shown for Velocity proxies) shows the world folders of the server: the **Overworld**, the **Nether** and **The End**.
The level name comes from `server.properties`.

- A dimension that does not exist yet says so. The Overworld is created when the server first starts; the others when a player first visits.
- You can browse a world's folder in the [file manager](files.md).
- **Delete** removes the folder and everything in it. You must type the folder name to confirm, and the server must be stopped.
  Minecraft generates a fresh world next time it starts.
- To return to an *earlier* state of a world, use a [backup](backups.md). Deleting is permanent.
- If the level name contains a path separator (`/`), Enderite refuses to touch it. Fix the level name in the **Config** tab first.

### Starting a fresh world

1. Make a backup if the old world matters.
2. Stop the server.
3. On the Worlds tab, delete the Overworld, Nether and End.
4. Optionally set a seed in the **Config** tab (`level-seed`).
5. Start the server.

### Using a world from somewhere else

1. Stop the server and delete the existing world folders.
2. In the [file manager](files.md), upload the world as a `.zip` and **Extract** it, or drag the folder in.
3. Make sure the folder name matches the `level-name` in the **Config** tab.
4. Start the server.

## Server icon and message of the day

The **Config** tab has a **Server list preview**: choose any image (your browser resizes it to the 64×64 PNG Minecraft needs and saves it as `server-icon.png`) and edit the **Message of the day**. Colour codes are written as `§a`, `§c` and so on.
The preview is an approximation of what Minecraft shows. Restart the server to see changes in the player's server list.

## Related

[File manager](files.md) · [Backups](backups.md) · [Servers](servers.md)
