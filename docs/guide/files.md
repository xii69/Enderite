# File manager

Open a server and choose the **Files** tab. You can use the mouse, the keyboard or a touch screen.

## Moving around
- Double-click a folder to open it. Use the breadcrumbs, the **↑** button or **Backspace** to go up.
- **The back and forward buttons work inside the file manager.** Your browser's Back button (and your mouse's side buttons, or Alt+←/→)
  step back through the folders and tabs you visited instead of leaving the server. The same goes for the editor: Back closes it.
- The address in your browser is a link to the folder, so you can bookmark or share it with another administrator.
- Click a column heading to sort. Type in the **Filter** box (Ctrl+F) to narrow the list.

## Selecting several files
- Tick the checkboxes, or **Ctrl/Cmd-click** to add one, **Shift-click** to select a range, **Ctrl+A** for everything, or use the arrow keys (hold Shift to extend).
- A bar appears with **Download, Zip, Copy, Cut, Delete** for the selection.

## Right-click menu
Right-click a file or folder for: Open/Edit, Extract, Download, Create zip, Cut, Copy, Duplicate, Rename, Delete.
Right-click empty space for: New file, New folder, Upload, Paste, Select all, Refresh.
On a phone or tablet use the **⋯** button at the end of each row. On a keyboard use the Menu key or Shift+F10.

## SFTP
For bulk transfers with FileZilla, WinSCP or `sftp`, turn on the server's SFTP account at the bottom of this tab: see [SFTP](sftp.md).

## Zip and extract
- **Create zip:** select files or folders, choose *Zip*, name the archive. A progress bar shows while it works. Links and special files are never included.
- **Extract:** right-click a `.zip`, `.tar`, `.tar.gz` or `.tgz` and choose *Extract here* or *Extract to "name/"*. If files would be replaced you are asked first.
- **Download several items:** they arrive as a single zip.
- Zip, extract and copy run one at a time per server. Very large archives are limited for safety (200,000 entries, 16 GiB unpacked).

## Moving, copying, renaming, deleting
- **Drag** files onto a folder, a breadcrumb or `..` to move them (hold **Alt** to copy). Or use Cut/Copy then Paste.
- **Duplicate** makes "name copy.ext". **Rename** with F2. **Delete** asks for confirmation and lists what will go.
- Files that an upload, an unpacked archive or a delete replaces or removes are kept on the node for a while: see [Restore copies](#restore-copies).

## Restore copies
Before an upload, an unpacked archive, a delete or a restore replaces or removes files, Enderite keeps a copy on the node. Press **Restore copies** on the Files tab to see them.

- **Restore all** puts the files back where they were. **Choose files** lists what is in the copy, so you can restore only some.
- If a file exists again you are asked before it is replaced. The current file is then kept as a new copy, if it fits.
- **Delete copy** removes the copy only, not the files on the server.

At most 256 MiB is kept per action and 1 GiB per server, for 14 days; the oldest go first. Something larger is still deleted or replaced, **without** a copy. Changes made over SFTP, by the server itself, by imports or by the plugin and modpack pages are not kept, and neither are saves in the editor (those are under *Earlier versions*). This is no substitute for [backups](backups.md).

## Uploading
Drag files **or whole folders** from your computer onto the list, or use *Upload*. You see progress per file and are asked before existing files are replaced.

## Editing
Double-click a text file to open the editor (syntax colouring, **Ctrl/Cmd+S** to save). Saving replaces the file atomically.
If the server is running it may need a restart or a reload command to apply a changed file. Binary files are downloaded instead.

**Mistakes in config files.** `.json`, `.yml`/`.yaml` and `.properties` files are checked as you type: the line is underlined, a banner lists the first problems, and saving a file with a syntax error asks you first (YAML duplicate keys count as errors, a repeated `.properties` key is a warning).
**Earlier versions.** Each time you save a text file in the panel, the text it replaces is kept (the last 10 per file, up to 30 days, files up to 512 KiB). Pick one under *Earlier versions* in the editor to load it; nothing changes until you press Save. Changes made by the server or a plugin are not versioned.

## Finding and previewing
*Find files by name* searches the current folder and everything below it (the whole server from the top): every word you type must appear in the name. It stops after 400 folders or 200 matches and says so; world data folders are skipped. Double-click a PNG, JPG, GIF, WebP, BMP or ICO (up to 8 MiB) to see it in a preview instead of downloading it.

## Keyboard shortcuts
| Keys | Action |
|---|---|
| ↑ ↓ Home End | Move the cursor (Shift extends the selection) |
| Enter | Open (folder, editor, or extract an archive) |
| F2 | Rename |
| Delete | Delete |
| Ctrl/Cmd + A / C / X / V | Select all / copy / cut / paste |
| Ctrl/Cmd + F | Filter |
| Backspace or Alt+↑ | Up one folder |
| Alt+← / Alt+→ | Back / forward |
| Esc | Clear selection, close menu |

## Safety
Files are reached only through the server's own folder: symbolic links cannot lead outside it. Each server's folder is size-limited when the
hard quota is on. See [Troubleshooting](troubleshooting.md) if a folder looks empty.

## Related

[Servers](servers.md) · [Players and worlds](players-and-worlds.md) · [Plugins and mods](plugins-and-mods.md) · [Backups](backups.md)
