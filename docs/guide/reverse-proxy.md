# Reverse proxy

If you already run a web server or load balancer, Enderite can sit behind it. Install with:

```bash
sudo ./scripts/install.sh --no-nginx --public-url https://panel.example.com
```

`--public-url` must be the exact address people type (scheme, host and any port). Enderite uses it for cookie, CSRF and WebSocket origin checks, so a wrong value makes sign-in or the console fail.
With `--no-nginx` the panel listens on `127.0.0.1:3000` and the API on `127.0.0.1:4000`. Change the ports with `--panel-port` and `--api-port`.

## What your proxy must do

- **Forward `/api/` to the API** (`127.0.0.1:4000`) and everything else to the panel (`127.0.0.1:3000`).
  (Sending everything to the panel also works, because the panel forwards `/api` itself. Splitting the two, as the installer does for nginx, keeps large uploads off the panel process.)
- **Set `X-Forwarded-For`** to the visitor's address (nginx: `$proxy_add_x_forwarded_for`). The panel's own `/api` forwarding does not add it, and the API uses it for the IP access policy, sign-in limits and sign-in history.
- **Allow WebSockets** on `/api/`. The live console uses one.
- **Not buffer or time out long requests:** uploads, downloads and the console can run for a long time. Allow request bodies of at least 1 GiB, because the file manager accepts large uploads.
- **Pass the real client address** with `X-Forwarded-For`, and the scheme with `X-Forwarded-Proto`.
  Enderite trusts those headers **only from a proxy on the same machine** (loopback), because it uses the address for login rate limits.
- **Serve HTTPS.** Never put the panel on plain HTTP across a network you do not control.

## nginx

This is what the installer writes when it manages nginx for you. Adjust the names and certificate paths:

```nginx
map $http_upgrade $enderite_connection_upgrade { default upgrade; "" close; }

server {
    listen 443 ssl;
    server_name panel.example.com;
    ssl_certificate     /etc/letsencrypt/live/panel.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/panel.example.com/privkey.pem;

    client_max_body_size 1100m;
    server_tokens off;

    location /api/ {
        proxy_pass http://127.0.0.1:4000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $enderite_connection_upgrade;
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

If nginx already serves other sites, the installer can add Enderite as one more site, use its own ports, or write a ready-made snippet for you to include:
see [Installing](../INSTALL.md#when-nginx-is-already-on-the-server).

## Caddy

> The Caddy and Traefik examples below follow those projects' documentation but have **not been tested** with Enderite. Check the console, an upload and sign-in after setting them up.

```caddy
panel.example.com {
    request_body {
        max_size 1100MB
    }
    handle /api/* {
        reverse_proxy 127.0.0.1:4000
    }
    handle {
        reverse_proxy 127.0.0.1:3000
    }
}
```

Caddy gets a certificate for the domain automatically and proxies WebSockets without extra settings.

## Traefik

A file-provider sketch (adapt entry points and the certificate resolver to your setup):

```yaml
http:
  routers:
    enderite-api:
      rule: "Host(`panel.example.com`) && PathPrefix(`/api/`)"
      entryPoints: [websecure]
      tls: { certResolver: letsencrypt }
      service: enderite-api
    enderite-panel:
      rule: "Host(`panel.example.com`)"
      entryPoints: [websecure]
      tls: { certResolver: letsencrypt }
      service: enderite-panel
  services:
    enderite-api:
      loadBalancer:
        servers: [{ url: "http://127.0.0.1:4000" }]
    enderite-panel:
      loadBalancer:
        servers: [{ url: "http://127.0.0.1:3000" }]
```

If Traefik runs in a container, it cannot reach `127.0.0.1` of the host. Use the host's address and make sure the proxy is allowed to connect. Note that Enderite only trusts forwarded client addresses from a loopback proxy,
so with a containerised proxy all visitors share one address for rate limiting. Prefer a proxy on the host itself.

## Cloudflare and other CDNs in front

Proxying through a CDN works for the panel as long as WebSockets are enabled. Remember that **Minecraft traffic is not HTTP** and cannot go through an ordinary HTTP proxy: players connect straight to the server's port.
See [Networking and ports](networking.md).

## Related

[Installing](../INSTALL.md) · [Configuration reference](configuration.md) · [Troubleshooting](troubleshooting.md)
