# Networking and ports

This page explains how players reach your servers, and how servers reach each other.

## Exposure: who can connect

Every port of a server has an **exposure**. You choose it when you create the server and can change it on the **Network** tab (the server must be stopped).

| Exposure | What it means | Use it for |
|---|---|---|
| **This machine only** | Published on `127.0.0.1` of the node. Nothing else can connect. This is the default. | A new server, or one reached only through a proxy on the same machine. |
| **Local network** | Published on the node's address so other devices on your network can connect. | Friends on your Wi-Fi, or other machines in your house. |
| **Public** | Published for the internet, if the machine is reachable. You still have to open the port in the firewall (and forward it on a home router). | A server for friends or the public. |
| **Internal only** | Not published on the host at all. Other containers on a shared Docker network can reach it. | A backend server behind a Velocity proxy. |

## Letting players in, step by step

1. **Set the exposure** to *Local network* or *Public* on the Network tab.
2. **Open the firewall.** The port is shown on the Network tab (servers get the first free port in the node's range, 25565 to 25665 by default).
   Open it for TCP (and UDP for plugins that need it, such as voice chat) in:
   - your cloud provider's security group or firewall panel, if the machine is in the cloud, and
   - the machine's own firewall, if you use one.
3. **At home, forward the port** on your router to the machine's local address. Search for "port forwarding" plus your router's brand.
4. **Share the address.** The server page shows it with a copy button. Players outside need your public IP or a domain name that points to it.
5. **Check it.** **Test connection** next to the address connects from the panel's machine. It cannot see what players on the internet see,
   so a pass proves the server is listening, not that your router forwards the port. It is not offered for ports bound to the node itself.

> **Docker bypasses most host firewalls.** When Docker publishes a port it adds its own rules, so `ufw deny` does not always stop traffic to it.
> That is why Enderite defaults to *This machine only*: nothing is open until you decide. Check what you expose with `sudo ss -tlnp` and your cloud firewall.

The panel's own port is separate: open it only for the people who should use the panel, and prefer HTTPS.
With a domain and Let's Encrypt, that means ports 80 and 443. Direct mode uses 8480 by default.
The API (4000), the panel's inner port (3000) and the daemon (8443) stay on the machine in a single-machine install.

## Extra ports

Plugins often open their own ports: Dynmap (8123), Simple Voice Chat (UDP 24454), Geyser (UDP 19132) and so on.

- **Add one yourself:** Network tab → add a port, choose TCP or UDP, a label and an exposure. Enderite detects conflicts with other servers and with programs already using the port.
- **Let Enderite find it:** while the server runs, the Network tab lists **Detected ports**, ports the server has opened inside its container that are not published yet.
  Choose a name and exposure (sensible suggestions are filled in) and press **Add & restart**: Enderite stops the server, adds the port and starts it again.
  A port that only listens on `127.0.0.1` inside the container is explained rather than offered, because publishing it would not make it reachable. Ask the plugin to listen on all addresses.
  Detection needs a node daemon that is up to date, and it only sees ports open right now.

## Several servers behind one proxy

To run a Velocity proxy with backend servers (survival, creative, …):

1. Create a **network** (sidebar **Networks**).
2. Join the proxy and every backend to it. Each server can have a DNS name (alias) in that network, for example `survival`.
3. Set each backend's exposure to **Internal only** so only the proxy is public.
4. In Velocity's `velocity.toml`, point the servers at `survival:25565`. Inside a container the Minecraft port is always **25565**, and Velocity's own is **25577**.
5. Set the backends to `online-mode=false` and use Velocity's modern forwarding secret, as the Velocity documentation describes.

Servers can only be joined to networks while stopped. The container name `enderite-<server id>` always resolves too.

### Plugin configs that say `localhost`

Inside a container, `127.0.0.1` and `localhost` mean *that container*, not the machine. A plugin that connects to a database or another server on `localhost` must use the other container's network name instead.
For databases, use a managed [MariaDB or Redis instance](databases.md), which gives you the exact host name to copy.

## Changing a port or network

Ports and networks can only be changed while the server is **stopped**, because the container has to be recreated. Enderite applies the database change and the container change together: if the node refuses, nothing is saved.

## Related

[Servers](servers.md) · [Databases](databases.md) · [Reverse proxy](reverse-proxy.md) · [Troubleshooting](troubleshooting.md#players-cannot-connect)
