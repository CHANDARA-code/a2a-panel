# Web panel

Open `http://127.0.0.1:5188/dashboard` (or run `a2a-panel dashboard`).

- Pages: Tasks, Sessions, Teams, Accounts, Usage, Presets, [Plugins](plugins.md) and Settings (the gear button). Updates are pushed to the page over one event stream, so an idle panel sends no repeating requests. After the first full list, the stream sends only the tasks that changed, and an open task's log loads only the new output.
- Settings includes **Copy setup text** to copy a safe setup guide (no tokens, ids or addresses) for Claude Code, Codex or Antigravity to help configure Telegram, the mini app and the tunnel or your own server.
- Update button: when there is a newer version, the header shows "Update to x.y.z". For a global npm install, Update now installs it and restarts the server (refused while tasks or team runs are running), and the page reloads on the new version. For Homebrew, the installers, Docker and a git clone it shows what to do. The check asks npm or GitHub at most every 6 hours; `A2A_UPDATE_CHECK=0` turns it off. In a terminal: [`a2a-panel update`](claude-code-and-cli.md#update).
- Monitor: stat cards, status filter, search, per-task detail with live log. Works on mobile.
- Control: dispatch a task (specialist, workspace, prompt, preset, plan/edit mode, effort), preview the exact prompt, cancel a running task, run a task again.
- Usage button in the header: the account closest to a plan limit or budget, orange from 70% and red from 90%. Without a known limit it shows today's tokens. Click it for all accounts.
- Clear history: tick the tasks you no longer need, or **Select all** that match the current filter and search (on every page), then **Remove selected**. Their logs are deleted for good. A running task cannot be selected; cancel it first. Token usage totals and budgets stay as they are. Old logs are also deleted on their own after the number of days under Settings.
- Presets: create, edit and preview your preference files (see [Presets](presets.md)).
- Built with React, Vite and Ant Design in `panel/`. Light and dark themes.
- Tasks started from Claude Code (MCP) or the CLI show up too, because the panel reads the task logs and PID files in `logs/`.
- The live log shows each tool the agent runs, with its main argument, for example `[tool] run_command: npm test` or `[tool] read_file: /path/to/file.ts`. A tool call that fails shows as `[error] <tool>: <args> (<reason>)`. If `agy` reports denied actions, the task output ends with `[A2A] Antigravity denied these actions: …`.

**Tasks page.** Each task shows the account that ran it, with its picture.

![Tasks page](screenshots/17-tasks.png)

## Keep the panel running after a restart

By default the server runs until you stop it or restart your computer. To have the dashboard at `http://127.0.0.1:5188/dashboard` every time you log in, turn on start at login:

```bash
a2a-panel autostart enable
```

This installs a per-user service and starts the server right away. It needs no `sudo`.

| | macOS | Linux | Windows |
|---|---|---|---------|
| Service | LaunchAgent `~/Library/LaunchAgents/com.a2a-panel.server.plist` | systemd user service `~/.config/systemd/user/a2a-panel.service` | Startup launcher `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\a2a-panel-server.vbs` |
| Starts | when you log in | when you log in, or at boot after `sudo loginctl enable-linger $USER` | when you log in (toggleable in Task Manager → Startup apps) |
| Logs | `~/Library/Logs/a2a-panel/server.log` and `server.err` (also in Console.app) | `server.log` and `server.err` in the data folder | `server.log` and `server.err` in the data folder |
| If it crashes | restarted automatically (after up to 30 seconds) | restarted automatically after 30 seconds | starts once per login |

Check it and control it:

```bash
a2a-panel autostart            # on/off, running or not, PID, service file, log file
a2a-panel status               # server status, including "At login"
a2a-panel server restart       # with start at login on, these control the service
a2a-panel server stop          # stops it until your next login
a2a-panel autostart disable    # stop it and stop starting it at login
```

Things to know:

- **Saved environment.** A login service doesn't get your shell's `PATH`. `enable` saves your current `PATH`, plus any `A2A_*` and `AGY_BIN` variables, so the server can find `agy` and the tools a task runs (Node.js, git, npm). Run `a2a-panel autostart enable` again after you change any of these, switch Node.js versions (for example with nvm), or move the project folder. To see the file it would write without installing anything, run `a2a-panel autostart enable --dry-run`.
- **macOS "Background Items Added".** macOS shows this notification the first time, listed under "node". If the server doesn't start, open **System Settings → General → Login Items & Extensions** and make sure **node** is allowed under **Allow in the Background**. Then run `a2a-panel server restart`.
- **One server at a time.** `enable` stops a server you started earlier with `a2a-panel server start`, so the two don't compete for port 5188.
- **Claude Code doesn't need it.** The MCP integration runs tasks over stdio. Start at login is only for the web panel and the HTTP / JSON-RPC API.

Rebuild after changing the UI:

```bash
cd panel
npm ci          # first time only (installs exactly what package-lock.json lists)
npm run build   # type-checks, then writes panel/dist
```

`npm run dev` serves the UI on port 5173 with `/api` proxied to the server. Set `VITE_A2A_TOKEN` to the contents of `token` for write calls in dev.

## Example: building an eMenu with the team

This walkthrough built an eMenu app (NestJS API + React web) in an empty git repository at `~/Downloads/emenu`. All the coding and testing was done by Antigravity agents.

1. Two tasks were sent in parallel with `POST /tasks/send` and `"async": true`. The `api-engineer` built the NestJS backend in `api/`, and the `web-engineer` built the React + Vite frontend in `web/`. Each task had a `verification_command` (`cd api && npm run build && npm test`, `cd web && npm run build && npm test -- --run`).
2. Both agents finished in about 10–12 minutes. The bridge then ran each verification command itself, and both passed: 32 API tests and 24 web tests.
3. A `code-reviewer` task in `plan` mode then reviewed both halves without editing files, and reported 13 findings ranked by severity.

**Overview while a task runs.** Stat cards, status filter, search and the task table. Running tasks have a Cancel button.

![Overview while a task is running](screenshots/01-overview-running.png)

**Status filter.** The "Running" filter while the `api-engineer` and `web-engineer` worked in parallel.

![Running filter](screenshots/02-filter-running.png)

**Task detail with live log.** Click a task to open its details, prompt and live log. Each tool call appears as it happens.

![Task detail with live log](screenshots/03-task-detail-live-log.png)

**New task.** Pick a specialist, workspace, prompt, mode (plan only or edit files) and effort.

![New task dialog](screenshots/04-new-task-dialog.png)

**All tasks completed.**

![Overview after all tasks completed](screenshots/05-overview-completed.png)

**Completed task.** Finish time, exit code and the full result. The code review's findings are at the end of the log.

![Completed task detail](screenshots/06-task-detail-completed.png)

**Dark theme.**

![Dark theme](screenshots/07-dark-theme.png)

**Mobile layout.**

<img src="screenshots/08-mobile.png" alt="Mobile layout" width="320">

**The result.** The customer menu and the kitchen order board the agents built:

![eMenu customer menu](screenshots/emenu-menu.png)

![eMenu kitchen board](screenshots/emenu-kitchen.png)

[Back to the README](../README.md)
