# Security, limits and verification

## Security model

- The server only answers requests whose `Host` header is `127.0.0.1`, `localhost` or `[::1]` on the server port (blocks DNS rebinding).
- No CORS headers are sent.
- Every non-GET request needs the token in `the `token` file in the data folder` (mode 0600, created on first start). Send it as `X-A2A-Token: <token>` or `Authorization: Bearer <token>`. A request with an `Origin` header must be same-origin.
- The panel receives the token inside its own HTML, which only same-origin pages can read.
- The MCP server and the CLI run tasks in-process and do not use the HTTP API. Only `a2a_notify_user`, `a2a_wait_for_user` and `a2a_request_approval` call the running server, with the token from the token file.
- Cancel stops the whole agent process group (SIGTERM, then SIGKILL after 5 seconds). Tasks started before this version run without their own process group, so cancel stops the agent and its descendants by walking the process tree.
- Panel dispatch defaults to "Plan only". "Edit files" lets the agent edit files and run commands in the chosen workspace.

## Limits

Change these in the panel under Settings: they are saved in `settings.json` in the data folder and apply to the next task, without a restart, for the server, the MCP server and the CLI. An environment variable with the same name still works and wins over the saved value; the panel shows it read-only. `0` turns a limit off.

**Settings page.** Changed values are marked and can go back to their default; a value set by an environment variable is marked and read-only (here the update check).

![Settings page](screenshots/23-settings.png)

| Variable | Default | Effect |
|---|---|---|
| `A2A_TASK_TIMEOUT_MS` | `3600000` (60 min) | Stops a task that runs longer than this and marks it failed. |
| `A2A_IDLE_TIMEOUT_MS` | `0` (off) | Stops a task that prints nothing for this long. Off by default because headless `agy` can stay quiet while it works. |
| `A2A_MAX_SESSIONS` | `20` | [Terminal sessions](sessions.md) that can be open at the same time. |
| `A2A_MAX_CONCURRENT` | `6` | Refuses a new task while this many agents are running, across the server, MCP server and CLI. |
| `A2A_MAX_OUTPUT_CHARS` | `200000` | Output kept in memory per task. The log file under `logs/` keeps everything. |
| `A2A_KILL_ESCALATION_MS` | `5000` | Time between SIGTERM and SIGKILL when stopping a task. On Windows a task and everything it started are stopped at once. |
| `A2A_TASK_MAX_MEMORY_MB` | `8192` (8 GB) | Stops a task when it and everything it started use more memory than this, and marks it failed. |
| `A2A_TASK_LOW_PRIORITY` | on | Agents give way to your other programs when the processor is busy. |
| `A2A_TASK_MAX_CPU_PERCENT` | `0` (off) | Slows a task down above this much processor use; 100 is one core. Not on Windows. |
| `A2A_TEAM_ATTEMPTS` | `3` | Tries for one team task, the first included. See [teams](teams.md#when-a-task-fails). |
| `A2A_TEAM_FIX_ROUNDS` | `2` | Rounds of fixes a leader can add after its review. |
| `A2A_APPROVAL_MINUTES` | `10` | How long an [approval request](mini-app.md#approvals) waits for you. |
| `A2A_VERIFY_TIMEOUT_MS` | `600000` (10 min) | Limit for the bridge's own run of a `verification_command`. |
| `A2A_LOG_RETENTION_DAYS` | `14` | Task logs older than this are deleted when a new task starts. |
| `A2A_KEEP_SIGN_INS` | on | Set to `0` to stop the daily check that [keeps sign-ins alive](accounts.md#keeping-sign-ins-alive). |
| `A2A_UPDATE_CHECK` | on | Set to `0` to stop asking npm or GitHub for a newer version (no Update button). `a2a-panel update` still works. |
| `A2A_NPM_REGISTRY` | `https://registry.npmjs.org` | Registry the update check asks when a2a-panel was installed with npm. |
| `A2A_RELEASES_URL` | the releases page of this repository | Page the update check asks for every other installation (Homebrew, installers, Docker, git clone). |
| `A2A_PLUGIN_MARKET` | `market.json` of this repository | List of [plugins](plugins.md) the panel offers. |
| `A2A_PLUGIN_MARKETS` | empty | [Markets of other developers](plugins.md#more-markets), up to 10, separated by commas: `owner/repo` or the https address of a `market.json`. |
| `A2A_NPM_BIN` | the `npm` next to Node.js | npm used to install an update. |

A stopped task shows `failed` with the reason (`Timed out after …` or `No output for …`).

**Running many agents at once.** For 40 agents and tasks that take 3 or 4 hours, set these in Settings:

- **Agents at the same time**: 40 (up to 200). Each running agent is its own Claude Code, Codex or Antigravity process, so memory, CPU and each provider's rate limits set the real ceiling; spread the agents over several accounts.
- **Task time limit**: longer than your longest task, for example 300 minutes, or 0 for no limit. The default of 60 minutes stops longer tasks.
- **Silence limit**: keep it at 0, or set it well above the longest quiet stretch, because agents can think for minutes without printing.
- From Claude Code, start long tasks with `is_async: true` and check them with `a2a_get_task_status`, so no single tool call has to wait hours.

What the server does to stay fast: it reads the process table once per second for all running tasks instead of twice per task, keeps parsed task summaries and team runs until their files change, cleans up old logs at most every 10 minutes, and pushes only changed tasks to the panel; a running task whose only change is more output is pushed at most every 5 seconds, and an open task's log streams by itself. Measured with 40 agents each printing 20 lines a second: the server used about 7% of one CPU core and 136 MB of memory, the task list answered in about 8 ms, and the panel received about 100 KB in 30 seconds. On macOS, start at login (`a2a-panel autostart enable`) runs the server as an interactive process; before 0.4.0 macOS gave it the light background limits on CPU and disk it uses for services that don't say what they are. `a2a-panel server restart` updates an existing start-at-login service.

## Usage tracking and sessions

Tasks run with `--output-format stream-json` (or JSONL streaming for Claude Code and Codex). The bridge turns the event stream into readable text, and records token usage per task and per account.

- `a2a-panel usage` shows totals, a per-role breakdown, and a per-account breakdown, read from `logs/usage.jsonl`. The same data is at `GET /api/usage`.
- Each synchronous MCP result ends with the task's token usage, its conversation id, and `git status` / `git diff --stat` of the workspace, so you can check the work without reading the agent's account.
- Pass `conversation_id` (from an earlier result) to continue that conversation instead of resending context. Pass `model` to pick a model.
- A run whose final status from the agent is not `SUCCESS` is marked failed.

## Verification gate

If a task has a `verification_command` (MCP tool, `/tasks/send`, or JSON-RPC `message/send`), the agent is told to run it, and then **the bridge runs it again itself** in the workspace once the agent has finished successfully.

- Exit code 0: the task stays `completed`.
- Non-zero exit or a timeout (`A2A_VERIFY_TIMEOUT_MS`, default 10 minutes): the task is marked `failed`, and the result includes the command's output tail.
- The result and the log record the outcome as "run by the bridge (not the agent)". `a2a_validate_delivery` uses the same gate.
- If the agent itself failed, the command is not run.
- The command runs through `sh -c` with your user's permissions, like the agent does. Cancelling the task stops it; otherwise the timeout is the limit.

A passing command only proves what that command checks. If the agent also wrote the tests, a green run says little, so review the diff too.

[Back to the README](../README.md)
