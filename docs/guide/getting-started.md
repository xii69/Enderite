# Getting started

This guide takes you from an empty Linux machine to a Minecraft server your friends can join. It takes about 15 minutes, most of it waiting for downloads.

1. [Check what you need](#1-check-what-you-need)
2. [Install](#2-install)
3. [Sign in and protect your account](#3-sign-in-and-protect-your-account)
4. [Create your first server](#4-create-your-first-server)
5. [Start it and join](#5-start-it-and-join)
6. [Let friends join](#6-let-friends-join)
7. [Three habits that save you later](#7-three-habits-that-save-you-later)

## 1. Check what you need

- **A Linux machine you control.** Ubuntu or Debian (Ubuntu 22.04 or 24.04 is the best tested). Other distributions are not supported.
  A home server, a spare PC or a virtual private server all work. Enderite does not run on Windows or macOS.
- **Resources.** About 2 GiB of RAM (or swap) while installing, around 4 GiB of free disk plus room for your worlds, and internet access.
  Each Minecraft server needs its own memory on top of that: 2 GiB is a comfortable start for a small server.
- **`sudo` rights.** Docker, PostgreSQL, Redis and Node.js are installed for you if they are missing.

## 2. Install

```bash
git clone https://github.com/xii69/Enderite.git
cd Enderite
sudo ./scripts/install.sh
```

The installer is careful. It **looks at your machine first**, explains anything that could clash with software you already run,
shows a plan and asks before it changes anything. Add `--check` to see the plan without changing anything at all.
It is safe to run again if something goes wrong.

On a fresh install the installer asks how people will open the panel (a domain with a free certificate, HTTPS with a self-signed certificate, or plain HTTP at home). Or pick it on the command line and skip the question:

| You want | Run |
|---|---|
| Just try it on your home network | `sudo ./scripts/install.sh --http` (panel on port 8480 over plain HTTP) |
| Encrypted, no domain name | `sudo ./scripts/install.sh --https` |
| A real domain with a free certificate | `sudo ./scripts/install.sh --domain panel.example.com --email you@example.com` |
| Your own reverse proxy | `sudo ./scripts/install.sh --no-nginx --public-url https://panel.example.com` |

> **Never expose the plain-HTTP mode to the internet.** Your password would travel unencrypted.
> If the panel will be reachable from outside your home, use `--https` or `--domain`.

When it finishes it prints the panel address and the first administrator's login. If it generated a password, it is also saved in
`/root/enderite-admin.txt`. Copy the password somewhere safe, then delete that file.

Every option, and the other Linux distributions: [Installing](../INSTALL.md).

## 3. Sign in and protect your account

1. Open the address in your browser and sign in.
2. Open **Settings → Security**. Change the password and turn on **two-factor authentication**: scan the QR code with an authenticator app and **keep the recovery codes**.
3. Open **Nodes**. Your machine appears as `local` and should say **Online**. If it does not, see [Troubleshooting](troubleshooting.md#the-node-shows-offline).

## 4. Create your first server

1. Choose **Servers → New server**.
2. Pick the **software**:
   - **Paper**: the usual choice for plugins and good performance.
   - **Vanilla**: the plain game.
   - **Fabric, Forge or NeoForge**: for mods.
   - **Velocity**: a proxy that joins several servers together.
3. Pick the **Minecraft version**.
4. Set memory. The form asks for two numbers; for a small server use **2048 MiB server memory** and a **3072 MiB memory limit**.
   [Memory and performance](memory-and-performance.md) explains what they mean.
5. Choose who can reach it (**exposure**). Leave it on **This machine only** for now: nobody else can connect yet, which is the safe default.
6. Accept the Minecraft EULA and press **Create server**.

The first install downloads Java and the server software. Watch the progress on the **Installation** tab.

## 5. Start it and join

- Press **Start**. The **Console** tab shows the log, and the status becomes **Running** when the server prints its "Done" line.
- Type commands in the box under the console, without the leading `/`. For example `op YourName`.
- In Minecraft, add a server with the address shown at the top of the server page (use **Copy address**).
  If you are on the same machine, the address works as it is. Players elsewhere need the next step.

## 6. Let friends join

New servers are private on purpose. To let others in:

1. On the server's **Network** tab, change the exposure to **Local network** (people on your Wi-Fi) or **Public** (the internet).
2. Open that port in your firewall or cloud provider's security group, and forward it on your router if you are at home.
   Docker bypasses many host firewalls, so do this deliberately.
3. Use **Test connection** next to the address to check from the panel's machine.

The full story, with examples: [Networking and ports](networking.md).

## 7. Three habits that save you later

- **Schedule a backup.** Open the server's **Schedules** tab, choose **New scheduled task**, set the action to **Backup** and the time to `0 4 * * *` (every day at 04:00),
  and set a retention. See [Backups](backups.md).
- **Back up the master key.** Copy `/etc/enderite/api.env` somewhere safe, plus the PostgreSQL database.
  Without that key, stored secrets (node secrets, 2FA seeds, saved credentials) cannot be recovered. See [Updating and backing up](updating.md).
- **Update from time to time.** `sudo ./scripts/update.sh` takes a database dump first and keeps your servers running.

## Make it yours

In **Settings → Appearance** you can pick the panel's language and theme, and the section a server opens on (many people like **Console** better than Overview). Changing the address, HTTPS or a port later is covered in [Changing things later](changing-things.md).

## Use it as an app

Enderite can be installed as a web app: it opens in its own window, with its own icon, from your home screen, Dock, Start menu or app list. It is the same panel, so it needs the same connection to your server, and nothing but your sign-in is kept on the device. Open **Settings → Install Enderite as an app**; it shows what works in the browser you are using right now.

| Where | How |
|---|---|
| Chrome, Edge, Brave, Opera, Samsung Internet (Windows, macOS, Linux, ChromeOS, Android) | Press **Install app** in Settings → Appearance, or **Install** on the banner at the top of the panel (dismiss it and it stays away for 30 days). Without the button: the install icon at the right end of the address bar, or the browser menu → **Install Enderite…** / **Add to Home screen** |
| Safari on iPhone and iPad (also other browsers on iOS) | **Share** → **Add to Home Screen** (iOS or iPadOS 16.4 or newer). Safari has no install button, so the panel can only show the steps. Notifications on iOS need the app added this way |
| Safari 17 on a Mac | **File → Add to Dock…** |
| Firefox on a computer | Not offered by the browser, as far as the panel can tell: use Chrome or Edge (or Safari 17 on a Mac) |
| Firefox on Android | Menu → **Install** / **Add to Home screen** |

Browsers only install from an **https** address (or `localhost`), so a panel opened over plain `http://<ip>` cannot be installed; Settings says so. Open Settings from inside another app's built-in browser (a chat app, for example) and it asks you to open the real browser first. Long-press (phone) or right-click (computer) the installed icon for shortcuts to Servers, Notifications and Storage. The app needs the network: offline it shows a short notice and nothing from your session is stored.

## Where next?

[Servers](servers.md) · [Plugins and mods](plugins-and-mods.md) · [File manager](files.md) · [Players and worlds](players-and-worlds.md) · [FAQ](faq.md)
