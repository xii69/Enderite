# Alerts

Alerts send a message to Discord, Telegram, email or a webhook when something needs your attention, so you do not have to watch the panel.
The bell in the panel always shows recent events too; alerts send them elsewhere.

Open **Alerts → New channel**. Choose where messages go: **Webhook** (optionally signed with HMAC-SHA256), **Discord**, **Telegram** or **Email (SMTP)**.
Then tick the events you care about: crash, crash loop, disk limit exceeded, backup failed, node offline / online / disk low, update available / failed.

- **Send test** really sends a message and shows the real error if it fails.
- A cooldown (10 minutes by default) stops one problem from spamming you.
- Secrets (webhook URLs, bot tokens, SMTP passwords) are encrypted and never shown again.

## Internal addresses are blocked
A destination that resolves to a private, loopback or link-local address is refused (the name is resolved and the connection pinned to
the checked address, so DNS tricks do not work). To allow a webhook or mail relay on your own network, add its host, IP or range under
**Alerts → Network policy**. Give `alerts.manage` only to people you would trust with that.

## Related

[Servers](servers.md#finding-things-quickly) · [Backups](backups.md) · [Nodes](nodes.md)
