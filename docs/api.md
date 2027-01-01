# HTTP and JSON-RPC API

When running `a2a-panel server start`:
- **Agent Card**: `GET http://127.0.0.1:5188/.well-known/agent.json`
- **Health Check**: `GET http://127.0.0.1:5188/health`
- **List Roles**: `GET http://127.0.0.1:5188/roles`
- **Dispatch Task**: `POST http://127.0.0.1:5188/tasks/send`. Optional `preset` (a preset id, or `null` / `"none"` for none; omitted means the default preset) and optional `account` (account id). JSON-RPC `message/send` takes the same fields.
- **Version and update** (panel API): `GET /api/version` (`?refresh=1` asks npm or GitHub again, at most once a minute) returns the running and newest versions and how this copy was installed; `POST /api/update` (token required) installs the newest version with `npm install -g` and restarts the server.
- **Accounts** (panel API, token required for changes): `GET /api/accounts`, `POST /api/accounts` (`{id, provider, label?, model?}`), `PUT /api/accounts/:id`, `DELETE /api/accounts/:id`, `POST /api/accounts/:id/check`, `GET /api/accounts/:id/models` (`?refresh=1` lists them again), `POST /api/accounts/:id/login`, `POST /api/accounts/:id/logout`, `GET /api/accounts/logins/:loginId`, `POST /api/accounts/logins/:loginId/code`, `POST /api/accounts/logins/:loginId/cancel`.
- **Presets** (panel API, token required for changes): `GET /api/presets`, `POST /api/presets` (`{id, template?, from?, title?}`), `GET|PUT|DELETE /api/presets/:id`, `POST|DELETE /api/presets/:id/default`, and `POST /api/prompt-preview` (`{role, workspace, prompt, preset}`) to see the exact prompt.
- **Task Status**: `GET http://127.0.0.1:5188/tasks/:id`. Returns status, output, `error`, `usage`, `verification`, `conversationId`, `changes` (files changed while the task ran), `workspace`, `account` and `provider`. JSON-RPC `tasks/get` returns the same fields.
- **Server-Sent Events Stream**: `GET http://127.0.0.1:5188/api/events` (`text/event-stream`). Streams real-time updates to the web panel so idle clients make no repeating polling requests. Emits initial burst on connect, then pushes updates only when data changes:
  - `hello`: `{"uptimeSeconds": <number>, "pid": <number>}` on client connect.
  - `tasks`: `{"tasks": [...], "removed": [], "full": true}` with the whole list on connect, then `{"tasks": [<changed tasks>], "removed": [<task ids>], "full": false}` with only the tasks that changed. A running task whose only change is more output is sent at most every 5 seconds.
  - `settings`: `{}` when settings are saved; `telegram`: the Telegram connection status whenever it changes; `approvals`: `{"pending": [...]}` with the requests that wait for a decision, on connect and on every change; `miniapp`: the state of the mini app and its tunnel whenever it changes.
  - `teams`: `{}` on connect and whenever team definitions or team run records change.
  - `usage`: `{}` on connect and whenever token usage, a plan limit or a budget changes.
  - `login`: `{"id": <loginId>, "state": <state>}` whenever an account login session updates (session details are fetched separately via `GET /api/accounts/logins/:id`).
  - `: ping`: periodic comment sent every 25 seconds while idle to keep the connection alive.
  - The panel opens one stream per visible tab, closes it while the tab is hidden, and reconnects on its own; at most 32 streams are served at once (`A2A_MAX_EVENT_CLIENTS`).
- **Clear task history** (panel API, token required): `DELETE /api/tasks` with `{"ids": ["a2a_..."]}` (1 to 1000 ids) deletes those tasks and their logs. Returns `{"removed": [], "running": [], "missing": []}`; running tasks are kept.
- **Live task log**: `GET /api/tasks/:id/log?from=<byte offset>` returns `{"text", "next", "reset"}` with the output after that offset (`reset: true` means the text replaces what you have, starting with the newest 30 KB). `GET /api/tasks/:id/log/stream?from=<offset>` pushes the same chunks as `log` events while the task writes; each event's `id` is the next offset, so a reconnecting `EventSource` continues where it stopped.
- **Terminal sessions** (panel API; every request needs the token, `GET` too):
  - `GET /api/sessions` returns `{"supported", "reason", "sessions", "hosts"}`. `POST /api/sessions` starts one (`{name, kind, workspace, account?, host?, goal?, autonomy?, effort?, model?, prompt?}`; `kind` is `shell`, `claude`, `codex` or `agy`; `autonomy` is `plan`, `ask`, `edits`, `guarded` or `auto`).
  - `PATCH /api/sessions/:id` (`{name?, goal?, allowAgentInput?}`) and `DELETE /api/sessions/:id` (stopped sessions only).
  - `POST /api/sessions/:id/send` types a message and presses Enter (`{text}`; `409` while the agent shows a question with choices). `/input` sends raw keys (`{data}`), `/resize` takes `{cols, rows}`; `/mode` takes `{autonomy?, effort?}`; `/seen`, `/stop` and `/resume` need no body.
  - `GET /api/sessions/:id/stream` streams `snapshot`, `data`, `resize` and `end` events.
  - `GET|POST /api/session-notes`, `DELETE /api/session-notes/:id` and `PUT /api/session-hosts`.
  - Changes of the list arrive as `sessions` events on `GET /api/events`, which needs no token.
- **Approvals** (panel API): `GET /api/approvals`; `POST /api/approvals` (`{title, details, risk, minutes}`) asks for a decision, `POST /api/approvals/:id/wait` (`{timeoutSeconds}`) waits for it, `/withdraw` takes the request back, and `/decision` (`{decision, fingerprint}`) decides.
- **Configuration** (panel API; every request needs the token and same origin, `GET` too): `GET /api/config` returns the sanitized setup (`version`, `settings`, `accounts`, `teams`, `presets`, `services`, `telegram`, never secrets or emails); `POST /api/config/changes` (`{changes, reason?}`) validates all 1 to 20 changes first, applies free changes immediately (`200`), or creates one `config-change` approval card (`202`, `onlyInPanel: true`) that can only be approved in the panel on this computer. Events on `GET /api/events`: `settings`, `teams`, `presets`, `accounts`.
- **Mini app** (panel API): `GET /api/miniapp` for its state and `POST /api/miniapp/reconnect`. The page itself is served on its own port, see [Telegram mini app](mini-app.md).
- **Setup guide** (panel API; needs the token and same origin): `GET /api/setup-guide` returns `{"text": "..."}` with a plain-English setup guide for Telegram, the mini app and its connection without any tokens, ids, hostnames or paths. Not reachable through the mini app gateway.
- **Plugins** (panel API): `GET /api/plugins` lists installed plugins and what the markets offer (`?refresh=1` asks them again, `?installed=1` leaves them out). Its `markets` field lists the markets you added. `POST /api/plugins/:id/install` installs or updates one (`?market=<address>` names an added market), `POST /api/plugins/markets` and `DELETE /api/plugins/markets` with `{ "address": "owner/repo" }` add and remove a market, `DELETE /api/plugins/:id` removes a plugin. Changes arrive as `plugins` events. The page of a plugin is served at `/dashboard/plugins/:id/`.
- **Batches**: `POST /api/batches` (`{title, workspace, maxParallel, tasks}`) starts up to 12 tasks as one run.
- **Unlock code for Telegram terminals** (panel API; every request needs the token): `GET` and `DELETE /api/remote-lock`, `POST /api/remote-lock/setup`, `/confirm` (`{code}`) and `/lock`.
- **JSON-RPC 2.0**: `POST http://127.0.0.1:5188/rpc` with `message/send`, `tasks/get`, `tasks/list` and `tasks/cancel`. Streaming and push notifications are not implemented; the agent card says so.

[Back to the README](../README.md)
