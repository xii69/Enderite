# Using the API

Everything the panel does goes through an HTTP API, and your own scripts and programs can use it too. The full list of calls, with every field, is at `/api/docs` on your panel address (sign in to the panel first in the same browser).

## Make a token
**Settings → API tokens → New API token.** Enter your current password to create it. A token is a password for a program. It is shown once. Give it only what the program needs:

| Limit | What it does |
|---|---|
| **Stops working after** | The token ends by itself after this many days. |
| **Read-only** | It can look but change nothing: no file changes, commands, power actions or SQL, and no calls that return passwords or database exports. |
| **Permissions** | Only the [permissions](admins-and-security.md#accounts-and-permissions) you tick. |
| **Servers** | Only the servers you tick. Such a token cannot use databases, nodes, templates or anything else that does not belong to one server. |
| **IP addresses** | It only works from these addresses or ranges. |

Permissions are finer than in 1.2.3 and older. Tokens made before keep what they could do. A script that **creates** tokens must now ask for every part it needs, for example `servers.files.edit` as well as `servers.files` to write files, or `servers.console.command` to send commands.

All limits are optional, and a token without them can do what you can do. These rules always apply:

- A token never has more rights than its administrator **at that moment**. Take a permission away from the administrator and their tokens lose it at once.
- No token can create, change or delete administrators, change roles or make other tokens, not even a token of the owner.
- The limits also apply to the live console and to schedules made with the token.
- A read-only token that may read files can still read passwords that are written **in** those files, such as a database password in a plugin's `config.yml`. Leave out `servers.files` if that matters.

Limits cannot be edited later: make a new token and revoke the old one. **Revoke** stops a token at once.

You can also make a token with the API, from a signed-in session (`POST /api/v1/auth/tokens`): `name` and your `password`, and optionally `expiresInDays`, `readOnly`, `permissions`, `serverIds` and `allowedIps`.

## Send a request
```bash
curl -H "Authorization: Bearer $TOKEN" https://panel.example.com/api/v1/servers
```

| Answer | Meaning |
|---|---|
| `401` | The token is wrong, revoked or expired. |
| `403` | The token, or its administrator, may not do this. The message says why. |
| `409` | It does not fit the current state: the server is stopped, or the file changed. |
| `429` | More than 600 requests in a minute with this token. Wait the number of seconds in `Retry-After`. The number can be changed with [`API_KEY_RATE_PER_MINUTE`](configuration.md#api-settings-etcenderiteapienv). |

`GET /auth/me` tells a program what its token may do. All paths below start with `/api/v1`.

## Logs
| Call | Gives |
|---|---|
| `GET /servers/:id/logs?tail=500` | The newest console lines, at most 1000. Also for a stopped server. |
| `GET /servers/:id/logs/files` | The files in the server's `logs` folder. |
| `GET /servers/:id/logs/files/:name?fromLine=1&lines=500` | Part of one file, at most 5000 lines. `nextLine` is where to go on; it is `null` at the end. |
| `GET /servers/:id/logs/files/:name?from=14:30&to=15:00` | The lines printed between two times of day, as written in the log. |
| `POST /servers/:id/logs/share` | Puts the console, or with `{"file": "latest.log"}` a log file, on [mclo.gs](servers.md#share-a-log-by-link) and returns its public `url`. At most 6 a minute. |

Packed logs (`.log.gz`) are unpacked for you, up to 64 MiB. When a limit stops the reading, `incomplete` says so. A program that writes its logs somewhere other than the `logs` folder is not covered; read those files with the file calls.

## Commands
`POST /servers/:id/command` with `{"command": "list", "waitMs": 1000}` sends a command and returns the lines the console printed in the next second (100 to 10000 ms). Minecraft does not say which line answers which command, so other output can be among them. Without `waitMs` it only sends the command.

## Schedules
`POST /servers/:id/tasks` makes a schedule. Give either one `action` with its `payload`, or `steps`:

```json
{
  "name": "Nightly restart", "cron": "0 4 * * *", "timezone": "Europe/Berlin", "onlyWhenEmpty": true, "emptyWaitMinutes": 60,
  "steps": [
    { "action": "COMMAND", "payload": { "command": "say Restarting" }, "onError": "continue" },
    { "action": "WAIT", "payload": { "seconds": 30 } },
    { "action": "BACKUP" },
    { "action": "POWER", "payload": { "action": "restart" } }
  ]
}
```

For an [event](servers.md#start-a-schedule-with-an-event), send `trigger` (such as `PLAYER_JOIN` or `SERVER_CRASHED`) and `cooldownSec` instead of `cron`. `POST …/tasks/:taskId/run` answers at once; `GET …/tasks` shows in `running` which step it is at, and `POST …/tasks/:taskId/cancel` stops it.

## Files
| Call | Does |
|---|---|
| `GET /servers/:id/files/content?path=…` | Reads a text file up to 2 MiB, with its `sha256` (a fingerprint of the content). |
| `GET …/files/content?path=…&offset=0&length=262144` | Reads a part of a file of any size. Go on at `nextOffset`. |
| `PUT …/files/content?path=…` | Writes a text file. Send `expectedSha256` with the fingerprint you read: if someone changed the file since, nothing is written and the answer is `409`. |
| `GET …/files/grep?q=…&path=plugins&glob=*.yml` | Finds a text inside text files up to 5 MiB. `stopped` says whether a limit (10 seconds, number of matches or files) ended the search early. |

**Kept copies.** Before an upload, an unpacked archive or a delete replaces or removes files, Enderite keeps a copy on the node. The answer names it in `copy`; if none could be kept, `copyNote` says why.

| Call | Does |
|---|---|
| `GET /servers/:id/files/copies` | Lists the copies. |
| `GET /servers/:id/files/copies/:copyId` | Lists the files in one. |
| `POST /servers/:id/files/copies/:copyId/restore` | Puts them back, or only the `paths` you name. If a file exists again the answer is `409` unless you send `"overwrite": true`; the replaced files are then kept as a new copy. |
| `DELETE /servers/:id/files/copies/:copyId` | Deletes a copy. |

At most 256 MiB is kept per action and 1 GiB per server, for 14 days; the oldest go first. Something larger is still deleted or replaced, **without** a copy. Files changed over SFTP, by the server itself, by imports or by the plugin and modpack pages are not kept. This is no substitute for [backups](backups.md).

## Live console
Open a WebSocket to `/api/v1/servers/:id/console` with the same `Authorization` header. A read-only token can watch but not send commands.

## Who did what
The [audit log](admins-and-security.md#audit-log) shows the name of the token next to the administrator, also after the token is revoked. `GET /audit-logs?tokenId=…` lists what one token did.

## Related

[Administrators and security](admins-and-security.md) · [Configuration reference](configuration.md) · [File manager](files.md)
