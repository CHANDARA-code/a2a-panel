# Design: Telegram mini app, tunnel, approvals and limits

This is the technical design for contributors. How to use the feature is in [mini-app.md](mini-app.md).

## Parts

```
Telegram app ── https ── Cloudflare ── tunnel (cloudflared) ── 127.0.0.1:5189  mini app gateway
                                                                      │ same process, no HTTP between them
your browser ─────────────── http ──────────────────────────── 127.0.0.1:5188  panel
```

| Part | File | Job |
|---|---|---|
| Gateway | `src/miniapp-gateway.js` | The only thing the tunnel can reach. Serves the mini app and the short list of routes below |
| Sign-in | `src/miniapp-auth.js` | Checks Telegram's signed launch data, hands out short sessions |
| Tunnel | `src/tunnel.js` | Starts, watches and restarts `cloudflared` |
| Approvals | `src/approvals.js` | Every sensitive action waits here for a decision |
| Resilience | `src/resilience.js` | Backoff, circuit breaker, concurrency limiter |
| Resource guard | `src/resource-guard.js` | Memory and processor limits of agent tasks |
| Mini app | `panel/miniapp/` | React, Vite and Axios. Built into `panel/dist/miniapp` |

The tunnel never points at the panel's port. The panel gives its token to every client that can load its page, which is safe only on this computer.

## Gateway routes

All answers are JSON. An error is `{ "error": "<sentence for the user>", "code": "<id>" }`. Every route except the page, its files, `/healthz` and `POST /api/session` needs `Authorization: Bearer <session>`.

| Route | Answer |
|---|---|
| `GET /healthz` | `{ ok: true, instance }` |
| `POST /api/session` `{ initData }` | `201 { token, expiresAt, user: { id, name } }` |
| `DELETE /api/session` | `204` |
| `GET /api/state?after=<revision>` | `200 State`, or `204` when nothing changed for 25 seconds. Without `after` it answers at once |
| `GET /api/options` | `200 Options` |
| `GET /api/tasks/:id?after=<revision>` | Like the state: waits for new log lines when `after` is the newest revision. `200 { revision, task: Task & { prompt, workspace, log } }`. `log` is the end of the log with secrets hidden |
| `GET /api/sessions/:id/screen?after=<revision>` | Like the state: waits for new output. `200 { revision, session, text }`. Needs unlocked terminals. Only a request without `after` counts as use and moves the time when they lock again |
| `PATCH /api/sessions/:id` `{ name }` | `200 { session }`. Needs unlocked terminals |
| `GET /api/conversations?after=<revision>` | Like the state: waits for changes. `200 { revision, conversations }`. Needs unlocked terminals |
| `GET /api/conversations/:tool/:id?after=<revision>` | Like the state: waits for new messages. `200 { revision, conversation, note, text }`, with secrets hidden |
| `PATCH /api/conversations/:tool/:id` `{ name }` | `200 { conversation }`. Not for Antigravity |
| `POST /api/requests` `{ clientId, kind, params }` | `201 { approval }`. The same `clientId` again answers `200` with the same approval |
| `POST /api/approvals/:id/decision` `{ decision, fingerprint }` | `200 { approval }`. `decision` is `approve` or `reject` |
| `POST /api/messages` `{ text, clientId? }` | `202 { delivered }`. A message for the team leader. The same `clientId` is delivered once, so the page can send again when an answer got lost |
| `POST /api/unlock` `{ code }` | `200 { minutes }` |
| `POST /api/lock` | `204` |

| Status | Code | Meaning for the app |
|---|---|---|
| 401 | `session-expired` | Sign in again with the launch data, once |
| 403 | `not-allowed` | This person or action is not allowed. Show the sentence |
| 409 | `already-decided`, `changed` | The answer has the current card in `approval` |
| 423 | `locked` | Ask for the unlock code |
| 429 | `too-many` | Wait for `Retry-After` seconds |
| 503 | `busy` | Try again with backoff |

```ts
interface State {
  revision: string;
  server: { version: string; startedAt: string; running: number; limit: number };
  permissions: { startWork: boolean; startWorkReason: string | null; terminals: "off" | "locked" | "unlocked" };
  tasks: Task[];
  runs: Run[];
  sessions: Session[];
  approvals: Approval[];
}
interface Task {
  id: string; role: string; account: string; provider: "agy" | "claude" | "codex";
  status: "running" | "completed" | "failed" | "cancelled" | "stale";
  startedAt: string; finishedAt: string | null; preview: string; cancellable: boolean; error: string | null;
}
interface Run {
  id: string; teamName: string; goal: string;
  status: "planning" | "planned" | "running" | "reviewing" | "completed" | "failed" | "cancelled" | "stale";
  startedAt: string; finishedAt: string | null; error: string | null;
  tasks: { id: string; title: string; role: string; assignee: string; status: string; tries: number }[];
}
interface Session {
  id: string; name: string; kind: "shell" | "claude" | "codex" | "agy"; host: string | null;
  state: "starting" | "working" | "blocked" | "idle" | "done" | "error" | "stopped"; message: string | null;
  resumable: boolean; folder: string | null;
  autonomy: "plan" | "ask" | "edits" | "guarded" | "auto" | null; effort: "low" | "medium" | "high" | "xhigh" | "max" | null;
}
interface Conversation {
  tool: "claude" | "codex" | "agy"; id: string; account: string; title: string; toolName: string;
  folder: string; folderName: string; updatedAt: string;
  openIn: string | null; working: boolean; movable: boolean;
  autonomy: Session["autonomy"]; effort: Session["effort"];
}
interface Approval {
  id: string;
  kind: "start-task" | "start-team" | "build-plan" | "cancel-task" | "cancel-run" | "session-send" | "session-start" | "session-continue" | "session-interrupt"
    | "session-stop" | "session-resume" | "session-remove" | "session-mode" | "session-keys" | "conversation-remove" | "agent-question";
  state: "pending" | "executing" | "done" | "failed" | "rejected" | "expired" | "withdrawn";
  risk: "normal" | "high";
  title: string;
  facts: { label: string; value: string }[];
  onlyInPanel: boolean;
  details: string | null;
  source: "mini-app" | "panel" | "telegram" | "agent" | "team";
  requestedBy: string; createdAt: string; expiresAt: string;
  decidedBy: string | null; decidedAt: string | null;
  result: { taskId?: string; runId?: string; sessionId?: string } | null; error: string | null;
  fingerprint: string;
}
interface Options {
  roles: { id: string; name: string }[];
  accounts: { id: string; label: string; provider: string; ready: boolean }[];
  teams: { id: string; name: string; workspace: string | null }[];
  workspaces: { path: string; name: string }[];
  modes: ("accept-edits" | "plan")[];
  efforts: ("low" | "medium" | "high")[];
}
```

| Kind | Params | Extra condition |
|---|---|---|
| `start-task` | `role`, `prompt`, `workspace`, `account?`, `mode?`, `effort?` | "Allow starting work" is on; the workspace is one from `Options` |
| `start-team` | `teamId`, `goal`, `workspace?` | "Allow starting work" is on |
| `build-plan` | `runId` | "Allow starting work" is on. Created by the panel itself for every plan that waits for Build |
| `cancel-task` | `taskId` | |
| `cancel-run` | `runId` | |
| `session-send` | `sessionId`, `text` | Terminals are unlocked, like for every kind below. Refused when the same conversation went on in another window |
| `session-start` | `kind`, `workspace`, `name?`, `account?`, `autonomy?`, `effort?`, `prompt?` | |
| `session-continue` | `tool`, `conversationId`, `copy?`, `autonomy?`, `effort?`, `prompt?` | Ends Claude Code in the window that has the conversation open, unless `copy`. Does nothing when it was opened after the card was made, or when the program there is not known |
| `session-interrupt`, `session-stop`, `session-resume`, `session-remove` | `sessionId` | |
| `session-mode` | `sessionId`, `autonomy?`, `effort?` | Presses Shift+Tab until the screen shows the wanted mode; refused while a question is open. A new effort, any change in Codex and "Everything without asking" stop the session and start it again with the same conversation, which the card says |
| `session-keys` | `sessionId`, `keys` (1 to 12) | The screen is still the one from the card |
| `conversation-remove` | `tool`, `conversationId` | The conversation is not open. Not for Antigravity |

## Panel routes

| Route | Answer |
|---|---|
| `GET /api/miniapp` | `MiniAppStatus` |
| `POST /api/miniapp/reconnect` | `MiniAppStatus`. Opens the tunnel again |
| `GET /api/approvals` | `{ pending: Approval[], history: Approval[] }`, newest first |
| `POST /api/approvals/:id/decision` `{ decision, fingerprint }` | `{ approval }` |
| Event `miniapp` | `MiniAppStatus` |
| Event `approvals` | `{ pending: Approval[] }` |

```ts
interface MiniAppStatus {
  enabled: boolean;
  gateway: { listening: boolean; port: number; error: string | null };
  tunnel: {
    state: "off" | "missing" | "starting" | "online" | "reconnecting" | "error";
    mode: "temporary" | "own"; url: string | null; since: string | null;
    restarts: number; lastError: string | null; nextTryAt: string | null; version: string | null;
  };
  access: { who: "allowed-users" | "private-chat" | "nobody"; count: number; reason: string | null };
  button: { state: "off" | "set" | "partly" | "failed"; error: string | null };
}
```

## Approval states

```
            approve              ok
 pending ────────────▶ executing ───▶ done
    │                      └────────▶ failed
    ├── reject ───▶ rejected
    ├── time is over ───▶ expired
    └── already decided somewhere else ───▶ withdrawn
```

- The panel stores what will be done when the request is made. Approving runs exactly that and takes no new input. The card's `fingerprint` is a hash over it, so an approval counts only for the card that was shown.
- Each step is written to `session-audit.jsonl`: requested, approved, rejected, expired, withdrawn, done, failed, with who, where and when. Prompts are not written there, only their length and the fingerprint.
- `approvals.json` keeps the last 200. An approval that was executing when the panel stopped becomes `failed` with a hint to check the task list. Nothing is run twice.

## Limits and failure handling

| Policy | Value |
|---|---|
| Memory per task | `A2A_TASK_MAX_MEMORY_MB`, 8192. The task with everything it started is stopped above it |
| Processor per task | `A2A_TASK_LOW_PRIORITY`, on. `A2A_TASK_MAX_CPU_PERCENT`, off, slows a task down above it (not on Windows) |
| Agents at the same time | `A2A_MAX_CONCURRENT`, 6, over all processes. A team waits, a single task is refused |
| Requests at the gateway | 64 at once, 6 at once per session, 120 per minute per session and 240 more for updates (state, open task, open terminal), 10 sign-ins per minute per address, 64 KB per request |
| Requests from the mini app | 4 at once, the rest wait in the app |
| Tries of a team task | `A2A_TEAM_ATTEMPTS`, 3. Never the same try twice: see below |
| Backoff | 1 s doubling to 5 min for the tunnel, 1 s to 60 s for Telegram, 5 s to 60 s for team tasks, each with up to 25 % random extra |
| Circuit breaker | Opens after 5 failures in a row, lets one try through after 30 s |

A failed team task is tried again differently, depending on why it failed:

| Reason | Next try |
|---|---|
| Connection problem, overloaded service | Same member after a pause, continuing the same conversation when there is one |
| Usage limit, signed out | Another member that may do this role. Without one the task fails |
| Check command failed | Same conversation, with the end of the check's output |
| Anything else | No new try |
