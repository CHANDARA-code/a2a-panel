# Changelog

All notable changes to a2a-panel are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- **Plugins of other developers**: add a market of your own or of someone else with its GitHub name, in the panel under **Plugins → Add a market** or with `a2a-panel plugin market add owner/repo`. Each plugin shows where it comes from, and it gets updates only from there. Plugins of added markets are not checked by the a2a-panel project. See [docs/plugins.md](docs/plugins.md).
- **Commands for people who make plugins**: `a2a-panel plugin create` writes a working plugin to start from, `plugin add` tries it in your panel, `plugin check` finds mistakes, and `plugin build-market` writes the list for your own market. See [docs/build-a-plugin.md](docs/build-a-plugin.md) and [docs/share-a-plugin.md](docs/share-a-plugin.md).
- **Website**: [a2apanel.com](https://a2apanel.com) with the documentation of each version and a preview of every plugin.
- Schemas for `plugin.json` and `market.json`, so that editors complete and check them.

### Changed

- `plugin.json` is checked field by field, and the message names what is wrong.

## [0.7.0] - 2027-01-01

Everything from the five test versions below, for people who update from 0.6.0. Coming from 0.5.2? You also get [0.6.0](https://github.com/CHANDARA-code/a2a-panel/releases/tag/v0.6.0). Your accounts, teams, presets, settings and tasks stay.

### Added

- **Terminal sessions**: shells, Claude Code, Codex and Antigravity in terminals that keep running when the panel is closed, restarted or updated, on this computer or on any computer you reach with SSH. Agents in different sessions can hand each other tasks and share notes. For macOS and Linux. See [docs/sessions.md](https://github.com/CHANDARA-code/a2a-panel/blob/v0.7.0/docs/sessions.md).
- **Telegram mini app**: a control page on your phone with live status, logs, new tasks, sessions, usage and approvals. Go on with the Claude Code, Codex and Antigravity conversations you started in a terminal or VS Code. Off by default. See [docs/mini-app.md](https://github.com/CHANDARA-code/a2a-panel/blob/v0.7.0/docs/mini-app.md).
- **Two ways to reach your computer**: a Cloudflare tunnel, or a small server of your own with Docker. Neither opens a port on your computer. See [docs/own-server.md](https://github.com/CHANDARA-code/a2a-panel/blob/v0.7.0/docs/own-server.md).
- **Terminals in Telegram**: write to a session, watch its screen, press keys and copy files. Off by default, and opened with a 6-digit code from an authenticator app.
- **Approvals**: agents ask before a risky step. You decide in the panel, the mini app or the Telegram chat, and every step is recorded.
- **Setup by asking an AI**: Claude Code, Codex, Antigravity and other MCP programs can read and change settings, teams, presets, accounts and budgets. Risky changes wait for your approval.
- **Plugins**: extra pages from an open market, downloaded only when you install them. **Agent Office** shows your agents as people in a small pixel office. **OmniRoute**, **OpenRouter** and **9Router** help you run Claude Code and Codex through these gateways. See [docs/plugins.md](https://github.com/CHANDARA-code/a2a-panel/blob/v0.7.0/docs/plugins.md).
- **Docker**: run a2a-panel without `npm install -g`, for Intel/AMD and ARM. See [docs/docker.md](https://github.com/CHANDARA-code/a2a-panel/blob/v0.7.0/docs/docker.md).
- **Teams repair themselves**: a failed task is tried again in a different way, and the leader can add up to 2 rounds of fixes. New team template **Master coordinator**, and `a2a_run_batch` for up to 12 tasks at once.
- **Background tasks in Claude Code**: Claude keeps working while an agent, a team or another session does its job, and gets the result by itself. Needs Claude Code 2.1.304 or newer in a terminal.
- **`a2a-panel update`**: installs the newest version with npm or Homebrew and restarts the server. For other installations it shows the steps. See [docs/claude-code-and-cli.md](https://github.com/CHANDARA-code/a2a-panel/blob/v0.7.0/docs/claude-code-and-cli.md#update).
- **Duplicate an account**: use one sign-in as several agents, each with its own name, model and role.
- **Sign-ins that last**: the panel renews Codex and Antigravity in time and warns 10 days before a Claude sign-in ends. Added Claude accounts can use a one-year token.
- **Limits per task**: agents that use more than 8 GB of memory are stopped, and agents give way to your other programs.
- The header shows the version of the panel and the account closest to a limit or budget.

### Changed

- Clearer command line output, and `a2a-panel server status`.
- OpenRouter with Codex starts with the newest GPT Sol model.

### Fixed

- Cancel stops an agent that is started by your own script under another name, and a cancelled team run always ends as cancelled.
- Two programs that change accounts at the same moment no longer lose each other's changes.
- An account no longer stays "limited" or "Signed in" when that is not true anymore, and old plan limits are marked as out of date.
- 9Router: the panel notices a missing or wrong key. Before, the account looked ready and every task failed.
- Windows: saving no longer fails when a virus scanner holds the file for a moment, and cancelling a task stops everything it started at once.
- Safari: the Accounts page shows the name of each account.
- Scoop on Windows: `scoop update` and `scoop uninstall` work. Before, both stopped with "Uninstaller is missing". If you installed an older version with Scoop, follow [these steps](https://github.com/CHANDARA-code/a2a-panel/blob/main/docs/desktop.md#windows-exe--msi--scoop) once.
- Your own server: it notices within 10 seconds when a connection with the right key sends only broken data. Before, a server with Node.js 20 kept it for up to 30 seconds and your computer counted as connected.
- After an installation with Homebrew, Docker, an installer or from a git clone, the panel looks for updates on GitHub, where these versions come from, and shows the right steps.

The test versions below list all fixes.

### Security

- Commands that an agent runs no longer see the API key of its account. Before, a command that prints its environment could put the key into the log and send it to the model.
- Stopping a task only stops programs that belong to it. Before, an unrelated program on Windows could be stopped when it got a reused process number.
- Agents, check commands and terminal sessions do not get the token of your Cloudflare tunnel.

### Known limits

- Terminal sessions do not run on Windows.
- In Docker, Codex cannot work read-only or ask first.
- Windows: PowerShell commands that Claude Code runs can still see the API key of their account. Its Bash commands cannot.
- The installers are not signed. macOS and Windows show a warning at the first start; the README explains what to do.

## [0.7.0-rc.5] - 2027-01-01

### Added

- **Three gateway plugins** in the market: OmniRoute, OpenRouter and 9Router. Each one shows how to set the gateway up, connects Claude Code or Codex to it, and lists your accounts there with their tasks. Install only the one you use. See [docs/plugins.md](https://github.com/CHANDARA-code/a2a-panel/blob/main/docs/plugins.md).
- **OmniRoute** as an account service for Claude Code and Codex.
- Plugins can name the account services they are for. They then see the name, model and state of these accounts, never the key, and can ask the panel to open its own window to add an account or start a task.
- The id of a plugin may start with a digit.

### Changed

- OpenRouter with Codex starts with the newest GPT Sol model, so you no longer have to type one.

### Security

- Commands that an agent runs no longer see the API key of its account. Before, a command that prints its environment could put the key into the log and send it to the model. A Codex task that was stopped could also leave the key in a file inside the account's private folder.

### Fixed

- 9Router: the panel now notices a missing or wrong key. Before, the account looked ready and every task failed.
- When you add, change, check or delete an account, all open pages of the panel show it at once. Before, a second window kept the old state.
- An address where another program answers is no longer taken for a working gateway.
- A plugin in full screen that opens a task, a session or the approvals leaves full screen first. Before, the panel opened them behind the plugin.
- An agent that stops waiting in the moment its question is created no longer leaves an open question on your phone and in the panel. Before, you could still approve it, although nobody waited for the answer.
- Plugins follow "less motion" also when you switch it on in the moment a plugin opens.
- OpenRouter and other services: the usage page no longer shows a price that Claude Code only guessed. A free model could show 0.12 dollars.
- Answers of Claude Code through another service no longer start with a technical line about an unknown model.
- When a service refuses a Codex task, you see its message instead of the raw answer with its internal user id.
- **Open** works right after you install a plugin. Before, a click during the short animation could be lost: a slow press in Chrome, sometimes any click in Firefox.

## [0.7.0-rc.4] - 2026-12-31

### Added

- **Your own server for the mini app**: use the Telegram mini app without Cloudflare. A small server of yours with Docker passes everything between your phone and your computer. The panel creates the key and shows the commands to copy. See [docs/own-server.md](https://github.com/CHANDARA-code/a2a-panel/blob/main/docs/own-server.md).
- The mini app now also works when a2a-panel runs in Docker, through your own server.
- Your own server can stand behind a web server that is already there (Caddy, nginx, OpenResty) or behind a tunnel, for example at home.
- README: a FAQ about the mini app and your own server.
- Settings: `A2A_RELAY_HOST`, `A2A_RELAY_KEY`.

### Changed

- Agents, check commands and terminal sessions no longer get the token of your Cloudflare tunnel when you set it as an environment variable.

### Fixed

- Agents give way to your other programs also when they are started by a small script. Before, macOS sometimes lost their lower priority while the script was starting them.
- A team run that you cancel from the command line or from another program always ends as cancelled. Before, it could end as failed, and the next agent of the run could still start.
- The buttons at the top of the panel work while a short message like "Log copied" is shown. Before, clicks beside the message were lost for about 3 seconds.
- Safari: the Accounts page shows the name of each account. Before, it showed only "...".
- Windows: stopping a task never ends another program that got the number of a just ended child program in that moment.

## [0.7.0-rc.3] - 2026-12-31

### Added

- **Plugin market**: a new Plugins page in the panel. A plugin adds its own page, is one HTML file, and is downloaded only when you install it, so the panel stays small. Install, update and remove with one click or with `a2a-panel plugin`. Anyone can write one and add it to the market. See [docs/plugins.md](https://github.com/CHANDARA-code/a2a-panel/blob/main/docs/plugins.md).
- **Agent Office**, the first plugin: your agents are people in a small pixel office. They type while they work, wave when they need you, take a break and go home when the work is done. Click a person to open the task or session. It keeps going when a task fails, is cancelled or ends at once, when the panel restarts and when data is damaged.
- Plugins run in a closed frame. They get only the data shown on their card, never the token or logs, and they cannot start or approve anything. The panel stops a plugin that tries to open another page.
- Setting: `A2A_PLUGIN_MARKET`.

### Fixed

- **Move here** ends only Claude Code in the other window. Before, another program could be taken for Claude Code when "claude" was only part of a folder name in its command.
- Stopping a task, or cancelling a sign-in on Windows, only stops programs that belong to it. Computers reuse process numbers. Before, an older, unrelated program on Windows could be stopped too, and the harder second stop after a cancel could reach a new agent that got the same number.

## [0.7.0-rc.2] - 2026-12-30

### Added

- **Telegram mini app**: a control page inside Telegram with live status, logs, new tasks, terminal sessions and approvals. It reaches your computer through a Cloudflare tunnel, so no port is opened, and cannot reach the rest of the panel. Off by default. See [docs/mini-app.md](https://github.com/CHANDARA-code/a2a-panel/blob/main/docs/mini-app.md).
- **Your own conversations on the phone**: the mini app lists the Claude Code, Codex and Antigravity conversations you had in a terminal or VS Code. Read them, go on with the same conversation, rename or delete them. One that is still open in VS Code or a terminal moves to the phone, and back.
- **Sessions from the phone**: start, write, interrupt, stop, start again, rename and delete them in the mini app, and answer menus with keys.
- **Mode and effort**: choose Manual, Accept edits, Plan, Auto or Everything without asking, and the effort, when you start a session, in the panel and in the mini app. Change them later in the mini app or with `a2a-panel session mode`.
- **Setup by asking an AI**: Claude Code, Codex, Antigravity and other MCP programs can read and change the settings, teams, presets, accounts and budgets with the new tools `a2a_config_read` and `a2a_config_change`. Changes that open access, delete something or carry a key wait for your approval in the panel. See [docs/claude-code-and-cli.md](https://github.com/CHANDARA-code/a2a-panel/blob/main/docs/claude-code-and-cli.md#let-an-ai-set-up-a2a-panel).
- **Copy setup text for an AI**: Settings now has a button to copy a setup guide (without tokens, ids, hostnames or paths) for Claude Code, Codex or Antigravity to help configure the Telegram bot, mini app and Cloudflare tunnel (`GET /api/setup-guide`).
- **Approvals**: every action from the mini app becomes a card that shows exactly what will be done, and runs only after Approve. Agents can ask too, with the new tool `a2a_request_approval`. Decide in the panel, the mini app or the Telegram chat. Every step is recorded.
- **Teams repair themselves**: a failed team task is tried again in a different way, depending on why it failed. After its review, the leader can add up to 2 rounds of fixes. See [docs/teams.md](https://github.com/CHANDARA-code/a2a-panel/blob/main/docs/teams.md#when-a-task-fails).
- **Batches**: `a2a_run_batch` runs up to 12 tasks with one call and without a planning agent.
- Team template **Master coordinator**: small checkable tasks, every result verified, failures diagnosed and repaired.
- **Limits per task**: agents that use more than 8 GB of memory are stopped, and agents give way to your other programs. A processor limit can be turned on.
- `/app` in Telegram opens the mini app.
- **Usage in the header**: every page of the panel shows the account closest to a plan limit or budget. Click it for all accounts.
- **Usage in the mini app**: tokens, plan limits and budgets per account.
- Settings: `A2A_MINIAPP_ENABLED`, `A2A_TUNNEL_HOSTNAME`, `A2A_TUNNEL_TOKEN`, `A2A_MINIAPP_PORT`, `A2A_CLOUDFLARED_BIN`, `A2A_APPROVAL_MINUTES`, `A2A_TASK_MAX_MEMORY_MB`, `A2A_TASK_MAX_CPU_PERCENT`, `A2A_TASK_LOW_PRIORITY`, `A2A_TEAM_ATTEMPTS`, `A2A_TEAM_FIX_ROUNDS`.
- **Keeping sign-ins alive**: while the panel runs, it checks each sign-in once a day. That renews Codex and Antigravity before they get too old. See [docs/accounts.md](https://github.com/CHANDARA-code/a2a-panel/blob/main/docs/accounts.md#keeping-sign-ins-alive).
- The Accounts page shows when a Claude sign-in ends and warns 10 days before. A line at the top lists the sign-ins that end soon or stopped working, and Telegram sends one message for each.
- **One-year token for Claude**: added Claude accounts can use the token from `claude setup-token`, so you sign in once a year (three dots on an account, or `a2a-panel accounts token`).
- Settings: `A2A_KEEP_SIGN_INS`, `A2A_TELEGRAM_NOTIFY_ACCOUNTS`.

### Changed

- When Telegram is busy, messages wait as long as Telegram asks and are sent again. Before, they failed.
- When all agent slots are busy, the final review of a team waits for a free one. Before, the run ended without a review.

### Fixed

- Old plan limits no longer look current. The Usage page, `a2a-panel usage` and `a2a_account_usage` show when a limit was last checked, and mark it as out of date after its reset time.
- Approvals: the history starts with the newest decision. Before, an old request disappeared from the list right after you decided it.
- A Claude Code session that was stopped before its first message can be started again. Before, it ended at once with "No conversation found".
- A session at a menu, for example an update question at the start, can be answered by sending the number. Before, the number waited until the agent was ready, which never happened.
- Cancel stops an agent that is started by your own script under another name. Before, the panel answered that the task was not running, while the agent went on. Such tasks also count for the limit of parallel tasks now, and are not shown as stale.
- Two programs that change accounts at the same moment, for example the panel and a command in the terminal, no longer lose each other's changes. Before, a new account could disappear.
- An account no longer stays "limited" forever. The next successful task ends it.
- A Claude account that only got a warning about its limit is no longer shown as limited.
- An account no longer stays "Signed in" for weeks after its sign-in ended. A Claude task that fails because the sign-in reached its time limit now marks the account as signed out.
- A Codex sign-in that OpenAI does not accept anymore is found by **Check**. Before, only a failed task showed it.

## [0.7.0-rc.1] - 2026-12-30

### Added

- **Terminal sessions**: shells, Claude Code, Codex and Antigravity in terminals that keep running when the panel is closed, restarted or updated. Use them on the new Sessions page, with `a2a-panel session` or from Telegram. For macOS and Linux; Windows cannot run sessions yet. See [docs/sessions.md](docs/sessions.md).
- **Sessions that work together**: agents see the other sessions, read their latest answer, hand them tasks, get the answer back and share notes per folder (`a2a_session_list`, `a2a_session_read`, `a2a_session_send`, `a2a_session_wait`, `a2a_session_start`, `a2a_session_note`).
- **Other computers**: sessions on any computer you reach with SSH, with your own keys.
- **Terminals in Telegram**: start sessions, write to them, watch the live screen, press keys and copy files in both directions. Off by default, and opened with a 6-digit code from an authenticator app.
- Messages when a session finishes, fails or waits for you.
- **Docker**: run a2a-panel without `npm install -g`, with the image `ghcr.io/chandara-code/a2a-panel` for Intel/AMD and ARM. See [docs/docker.md](https://github.com/CHANDARA-code/a2a-panel/blob/main/docs/docker.md).
- **Background tasks in Claude Code**: a2a-panel supports the MCP version `2026-07-28`. Claude keeps working while an agent, a team or another session does its job, and gets the result by itself. Needs Claude Code 2.1.304 or newer in a terminal. Older versions work as before.
- Claude Code shows the progress of long calls, and cancelling a call there stops the agent.
- Claude gets short instructions for choosing a role and an account, and for checking delegated work.
- `a2a-panel server status`.
- **Duplicate an account**: use one sign-in as several agents, each with its own name, model and role in a team (three dots on an account, or `a2a-panel accounts duplicate`). Copies share the usage limit and token budget of the original.
- The panel shows its version next to the name. Click it for the latest release, how a2a-panel was installed, how long it has been running, and to check for updates.
- Settings: `A2A_MAX_SESSIONS`, `A2A_TELEGRAM_TERMINALS`, `A2A_TELEGRAM_UNLOCK_MINUTES`, `A2A_TELEGRAM_NOTIFY_SESSIONS`.

### Changed

- Clearer command line output. `a2a-panel server start` and `a2a-panel status` show the panel address, host, service, agents, Telegram, log file and next steps. Colors are off when the output goes to a file or `NO_COLOR` is set.

### Fixed

- On Windows, stopping a task is no longer sometimes refused with "Task process is not running" while it still runs.
- In windows narrower than 1200 pixels, the panel's menu no longer slides under the buttons on the right.
- `a2a_cancel_task` says so when a task had already ended. Before, it answered "cancelled".
- `a2a-panel server start` says that the server is running only after it answers. When it cannot start, it shows the reason. Before, it always said "started".
- `a2a-panel server stop` never stops another program that got the saved process number, and says so when the server was started in another way.
- `a2a-panel run` shows a short reason when a task cannot start, not a program error.
- `a2a-panel dashboard` no longer ends with an error on computers without a browser.

- Windows: saving accounts, settings and teams no longer fails when another program, such as a virus scanner, holds the file for a moment.
- Windows: stopping an agent can no longer stop a2a-panel itself when Windows reuses a process number.
- Windows: cancelling a task stops everything it started at once. Before, commands could go on for 5 seconds, or until they ended by themselves when Windows did not answer which processes were running.

## [0.6.0] - 2026-12-28

Everything from the two release candidates below, for people who update from 0.5.2.

### Added

- **Desktop app** for macOS (Apple Silicon and Intel), Ubuntu and Windows, built with Rust and Tauri. It has a menu bar or tray icon, contains the local server and restarts it when it stops. It needs Node.js 18 or newer. See [docs/desktop.md](https://github.com/CHANDARA-code/a2a-panel/blob/v0.6.0/docs/desktop.md).
- **Open-source routers and local gateways** as account services: Free Claude Code, 9Router, Claude Code Router, LiteLLM, Ollama and your own Anthropic or OpenAI compatible endpoint. The panel asks the endpoint which models it offers.
- **xAI (Grok)** as an API key service, run with Claude Code.
- **Clear task history**: select finished tasks on the Tasks page and remove them with their logs. Running tasks and token usage totals are kept. `DELETE /api/tasks` does the same.
- `a2a_get_task_status` shows what a running task did last, how long it has been quiet and where its complete log is.
- Search and pages in the Accounts and Usage views, limits on stored tasks and usage history, and quicker recovery of the live view after the computer slept.

### Fixed

- A task whose agent stopped with an error now says why, in the MCP result, the API, the CLI, Telegram and the panel.
- A Codex task that loses its connection for a moment, reconnects and finishes is no longer marked failed.
- Workspace changes of a task list only what changed while it ran.

### Security

- The desktop app checks its bundled files on every start. Installers come with `SHA256SUMS.txt` and build provenance attestations.
- Requests to cloud metadata addresses are blocked, and security events are written to a log only you can read.
- serde_json 1.0.157 in the desktop app ([RUSTSEC-2026-0650](https://rustsec.org/advisories/RUSTSEC-2026-0650), [RUSTSEC-2026-0649](https://rustsec.org/advisories/RUSTSEC-2026-0649), [RUSTSEC-2026-0659](https://rustsec.org/advisories/RUSTSEC-2026-0659)), and Vite 8.3.8 for building the panel ([GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7)).

### Known limits

- The installers are not signed. macOS and Windows show a warning at the first start; the README explains what to do.

## [0.6.0-rc.2] - 2026-12-28

### Added

- Clear task history: tick tasks on the Tasks page, or select all that match the current filter and search, and remove them with their logs. Running tasks are kept, and so are token usage totals. `DELETE /api/tasks` does the same.
- xAI (Grok) as an API key service. It runs with Claude Code and offers only the built-in tools xAI accepts, because xAI refuses a whole request when one tool definition has no `required` list. Accounts that reach `https://api.x.ai` through "Other Anthropic-compatible API" get the same tools.
- `a2a_get_task_status` shows what a running task did last (`lastActivity`), how long it has been quiet (`silentSeconds`) and where its complete output is (`logFile`).

### Fixed

- A task whose agent stopped with an error code now says why, in the MCP result, the API, the CLI, Telegram and the panel. Before, the result was "(No output returned)" and the reason was dropped.
- A Codex task that lost its connection for a moment, reconnected and finished is completed. Before, it was marked failed. Reconnects are now written to the task log.
- Workspace changes list only what changed while the task ran. Before, edits that were already there were listed as if the agent had made them, even for a read-only review.
- The Homebrew cask no longer triggers deprecation warnings in Homebrew 7.

### Security

- The panel is built with Vite 8.3.8, which fixes a critical hole in Vite's development server ([GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7)). Only people who run the panel's development server from source were affected; the released packages do not contain Vite.
- The desktop app uses serde_json 1.0.157, which fixes three published problems, one of them a crash on crafted JSON ([RUSTSEC-2026-0650](https://rustsec.org/advisories/RUSTSEC-2026-0650), [RUSTSEC-2026-0649](https://rustsec.org/advisories/RUSTSEC-2026-0649), [RUSTSEC-2026-0659](https://rustsec.org/advisories/RUSTSEC-2026-0659)).

## [0.6.0-rc.1] - 2026-12-05

### Added

- **Lightweight Native Desktop App (Rust + Tauri v2)**: tiny installers (`~3–4.4 MB` binary) for macOS (Apple Silicon & Intel `.dmg` + Homebrew Cask), Ubuntu (`.deb` / `.AppImage`), and Windows (`.exe` NSIS installer + Scoop manifest), with system tray menu, native branding, and bundled local backend.
- **Open-Source Routers & Local Gateways**: first-class support in Web, Desktop, and CLI for Free Claude Code, 9Router (Claude Code & Codex), Claude Code Router, LiteLLM, Ollama, and custom Anthropic/OpenAI endpoints with live `/v1/models` endpoint probing (`POST /api/api-services/probe`).
- **OWASP Top 10 Desktop & Server Hardening**: compile-time SHA-256 tamper protection of all bundled backend files on every startup, Sigstore build provenance attestations, `SHA256SUMS.txt` release checksums, WebView origin/navigation guards, dynamic-linker env stripping (`NODE_OPTIONS`/`LD_PRELOAD`/`DYLD_*`), SSRF cloud-metadata blocking, rotating owner-only security audit log, and CI `npm audit` + `cargo-audit` (RustSec).
- **1,000-Account & 24/7 Stability**: 24/7 Rust desktop watchdog with automatic backend crash recovery, bounded task/cache memory (`pruneCompletedTasks`, `usage.jsonl` 90-day auto-rotation, FIFO cache caps), $O(N + M)$ pre-indexed usage aggregation, concurrency-capped account checks, dead SSE client reaping, React `ErrorBoundary`, exponential-backoff SSE sleep/wake recovery, and search + pagination in Accounts and Usage views.

## [0.5.2] - 2026-12-05

### Added

- README: added a "Usage: long-running orchestration" guide showing how to run a `TASKS.md` backlog across multiple accounts with usage-limit scheduling and a stop time, plus npm version and downloads badges.

## [0.5.1] - 2026-12-01

### Changed

- Shorter README: an overview, install and quick start, with the detailed guides moved to `docs/` (Claude Code and CLI, web panel, accounts, teams, presets, Telegram, security and limits, API, uninstall).

## [0.5.0] - 2026-12-01

### Added

- Windows support: the server, panel, CLI, accounts and agent runs work on Windows. Agent CLIs are found through `PATH` and `PATHEXT` (including `.cmd` shims), stopping a task ends its whole process tree, and `a2a-panel autostart enable` adds a Startup launcher (`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\a2a-panel-server.vbs`) that starts the server when you log in.
- CI runs the tests on `windows-latest` as well as macOS and Linux.

### Changed

- The test suite uses Node-based fake CLIs, so it runs the same on every platform.
- The panel builds with TypeScript 7.

### Fixed

- On macOS, a newly added Antigravity account gets its own keychain again. A missing import made the keychain setup fail silently.

## [0.4.0] - 2026-11-01

### Added

- Settings page (the gear button in the panel header): time limits, agents at the same time, output kept per task, stop grace period, check command limit, log retention and the update check, saved in `settings.json` in the data folder (mode 0600) and applied to the next task without a restart. An environment variable still wins and shows read-only. `GET /api/settings`, `PUT /api/settings`.
- Telegram remote control: connect your own bot in Settings with a step-by-step guide (BotFather token, Find my chat, allowed users, test message). Commands `/status`, `/tasks`, `/task`, `/runs`, `/teams`, `/run`, `/team`, `/cancel`, `/usage`, `/do`; messages when a task finishes, a team plan is ready (with Build and Cancel buttons) and a team run ends. Only the chosen chat and allowed users are answered, and starting work from Telegram is off until you turn it on. The server polls Telegram, so no port is opened.
- MCP tools `a2a_notify_user` and `a2a_wait_for_user`: the team leader (Claude Code, or Antigravity and any other MCP client running `a2a-panel mcp`) can message you on Telegram, with answer buttons, and wait for your reply.
- API key accounts: add an account with a key from DeepSeek, Kimi (Moonshot AI), Z.ai or Zhipu GLM, MiniMax, Alibaba Cloud Model Studio (Qwen), OpenRouter, Volcengine Ark, Anthropic or any Anthropic-compatible endpoint (runs with Claude Code), or from OpenAI, Kimi, MiniMax, OpenRouter, Groq or any OpenAI Responses-compatible endpoint (runs with Codex). The service list shows each provider's logo (from LobeHub Icons, MIT). Base URL and suggested models are filled in from each provider's guide, the key is checked where the provider offers a free check, and the model picker lists the provider's models. The key stays in the account folder (0600) and is never returned. `GET /api/api-services`, `PUT /api/accounts/:id/api-key`, `a2a-panel accounts services`, `accounts add <id> --service <service>` and `accounts key <id>` (key from stdin or `A2A_API_KEY`).
- `GET /api/tasks/:id/log?from=<offset>` returns only the log output after that byte offset, and `GET /api/tasks/:id/log/stream` pushes new output as it is written; the task drawer uses the stream.
- Team templates: web app, iOS, Android, Flutter, backend API, bug fix squad, review and audit, and release preparation. Pick one under Teams → New team or with `a2a-panel teams new <id> --template <template>`; the leader goes to an account of the suggested CLI that leads no other team yet, and each member gets its own signed-in account. `GET /api/team-templates`, `GET /api/team-templates/:id/draft`, `a2a-panel teams templates`.

### Changed

- Faster with many agents running: one process table read per second for all running tasks instead of two `ps` calls per task, task summaries and usage records parsed again only when their files change, the event stream sends only the tasks that changed after the first full list, and an open task's log loads only new output. With 6 agents writing output, the stream sent 62 KB instead of 1 MB in 30 seconds and the task list answered in about 10 ms instead of 50 to 100 ms.
- With 40 agents running: one `ps` call for a newly started agent instead of a full process table read, no `PATH` search on every liveness check, old-log cleanup at most every 10 minutes, team runs parsed only when their file changes, running tasks whose only change is more output pushed at most every 5 seconds, and only the running durations in the panel update every second instead of the whole list. Measured with 40 agents each printing 20 lines a second: server CPU 2.1 s instead of 3.1 s per 30 seconds, task list 8 ms instead of 25 ms, 136 MB instead of 180 MB, and the panel received 102 KB instead of 425 KB.
- Settings: "Agents at the same time" goes up to 200; a limit set by an environment variable outside the allowed range is clamped to it instead of being ignored.
- On macOS the start-at-login service runs as an interactive process (`ProcessType`), so macOS no longer applies background CPU and disk limits to it. `a2a-panel server start` and `restart` update an existing service file.
- The default limit of agents at the same time is 6 (was 4).

### Fixed

- `npm run check` checks the syntax of the files in `src/` again (it only looked at the top-level entry files since the move).
- A task that has just finished no longer shows as stale for a moment while its result is written.
- The header no longer shows a negative uptime ("up -1s") right after the panel connects.

## [0.3.0] - 2026-10-31

### Added

- Multiple accounts per agent CLI: Antigravity (`agy`), Claude Code (`claude`) and Codex (`codex`), each isolated in its own folder (per-account `HOME`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`). Your existing sign-ins appear as the built-in default accounts, and adding an account never replaces one.
- Sign-in from the panel: Codex browser or device code, Claude browser with paste-code, Antigravity Google link with paste-code (run in a pseudo-terminal), and a Terminal-window fallback for all.
- Tasks run on any account (`account` on the MCP dispatch tool, `/tasks/send`, JSON-RPC, the panel and `a2a-panel run --account`), with Claude Code and Codex stream parsing, per-account token usage, and accounts marked signed out when a task proves the sign-in is gone.
- Per-account keychain and keychain settings for Antigravity accounts on macOS, so signing in never asks to reset your keychain.
- Real names and photos on account cards: Google name and photo for Antigravity, name, email and plan from the Codex sign-in, email for Claude.
- Add account with provider logos: one click creates the account and starts sign-in; unfinished sign-ins are removed. Antigravity and Codex logos come from their editor extensions on your machine (`GET /api/providers/:id/icon`); Claude's logo is the Simple Icons glyph (CC0).
- Teams: a leader account plans a goal into tasks for member accounts and roles, with plan-first review (instructions and check commands shown before you build), dependencies, a parallel limit, optional leader review, MCP tools `a2a_list_teams`, `a2a_run_team`, `a2a_get_team_run`, `a2a_cancel_team_run` and `a2a-panel teams` commands.
- MCP tool `a2a_list_accounts`; CLI `a2a-panel accounts` commands.
- Role `release-manager`: semver bumps, version consistency, changelogs and package contents; it runs dry-runs and stops before any irreversible publish, tag push or production deploy. `devops-engineer` now covers CI/CD, deployment and operations.
- Model picker: the account and team leader model fields list the models that account can use (`agy models`, `codex debug models`, Claude Code's aliases) instead of asking for a model id; any id can still be typed. `GET /api/accounts/:id/models`.
- Update button: the panel header shows "Update to x.y.z" when npm has a newer version. Update now installs it with `npm install -g` and restarts the server (refused while work is running), and the page reloads on the new version; git clones get the commands instead. `GET /api/version`, `POST /api/update`, a `version` event on the stream, and `A2A_UPDATE_CHECK=0` to turn the check off.
- Preset template `engineering-practices`: a core working-discipline file for every role plus one guide per area (web, API, mobile, desktop, testing, debugging, security, git), each sent only to the roles that need it.
- Per-account Usage Monitor (`src/usage.js`) tracking token budgets, usage records with models breakdown, and provider plan quota snapshots.
- Quota snapshot extraction for Claude Code (`rate_limit_event` and `modelUsage`), Codex (`rate_limits` from task's own rollout file), and Antigravity (capacity exhaustion failure detection).
- Account budgets with period windows (`day`, `week`, `month`) starting at 00:00 local time, and optional hard stop enforcement refusing tasks before spawn.
- Account profile pictures (`PUT/GET/DELETE /api/accounts/:id/avatar`) with byte signature verification (PNG, JPEG, WebP, max 512 KB), isolated storage, strict security headers, and automatic deletion on account removal.
- HTTP API endpoints `GET /api/usage/accounts`, `PUT /api/accounts/:id/budget`, `DELETE /api/accounts/:id/budget`, and avatar endpoints.
- MCP tool `a2a_account_usage` reporting single-line account capacity and quota status.
- CLI commands: `a2a-panel usage [--days N]` per-account breakdown and `a2a-panel accounts budget <id> (--period ... --tokens ... [--stop] | --clear)`.

### Changed

- The panel gets updates pushed over one event stream (`GET /api/events`) instead of polling, so an idle panel makes no repeating requests.
- The web, API, mobile, desktop, bug-triager and code-reviewer personas spell out what to check before, during and after the work, and how to report it.
- The `nestjs-react`, `nextjs-fullstack` and `flutter-mobile` preset templates follow the versions already in the project (`package.json`, `pubspec.lock`) and name the current majors for new projects (Ant Design 6, Next.js 16, NestJS 12, PostgreSQL 18, Riverpod 3, Freezed 3 or later) instead of older pinned ones. Each adds a `security.md` for its stack, a "Done means" check list, the stack pitfalls agents get wrong most often (unregistered NestJS modules, unauthenticated server actions, stale generated Dart code, Freezed 3 without `.when()`), and targets `release-manager`. Existing project conventions now take precedence over a template's style rules.
- Source files moved into `src/`. `cli.js`, `server.js` and `mcp-server.js` stay at the top level as entry points that load `src/`, so existing start-at-login services, Claude Code MCP registrations and `node cli.js` commands keep working unchanged.

### Fixed

- A team plan approved in one place (panel, CLI or Claude Code) shows as built everywhere and can only be built once; cancelling and building the same plan at the same moment cannot both win.
- Deleting a team that is running is refused, and a run no longer crashes its process when its team changes or an error happens while a task finishes.
- A run finishes only after its review ends, and the parallel limit holds even when a task cannot start.
- Cancelling a run from another process keeps all of its tasks cancelled.
- Unknown task modes and efforts are refused everywhere (REST, JSON-RPC, MCP, CLI) instead of running Claude or Codex with full permissions; an account's saved model is validated too.
- Signing a built-in account in again asks for confirmation in the panel and `--yes` in the CLI, because it replaces the sign-in that tool uses on this computer; never-checked accounts are checked when the Accounts page opens.
- Deleting a Claude or Codex account signs it out first, so Claude's keychain entry for that account is removed too.
- A status check no longer overwrites a rename or budget made while it ran; `a2a-panel accounts login` keeps the new status.
- Sign-out reports a failure instead of marking the account signed out, and no longer blocks the server.
- Usage recorded before accounts existed counts for the default Antigravity account in the Usage page and budgets; Codex quota is read from the account's folder even when `CODEX_HOME` is set.
- Sign-in processes are stopped when the server stops; closing the dialog during a Terminal-window sign-in keeps the new account.
- Claude sign-in failures are recognised only by Claude's own error wording, so a task's text cannot sign an account out.
- A task on a signed-out Antigravity account no longer waits at agy's sign-in prompt until the time limit.
- A running verification command can be cancelled.
- Antigravity sign-in from the panel runs agy's local `/help` command instead of a model prompt, so it uses no tokens and finishes a few seconds after the code is pasted; the dialog shows that the code was sent and can't send it twice.
- Antigravity accounts show the Google name and photo: the sign-in is read from the keychain entry agy really uses, and the newest stored sign-in wins over an old token file; a later check with an expired token keeps the name.
- Claude Code accounts show the Claude display name from their own `.claude.json`.
- Token totals mean the same for every CLI (new input plus output, cache reads separate); Claude Code and Codex totals no longer include cache reads.
- An account that reuses a deleted account's id no longer inherits its usage or budget spend.
- Closing the sign-in window while a finished sign-in is being checked no longer deletes the new account; cancelling a finished sign-in no longer rewrites its result.
- Leader and member pickers, team cards, run details, usage cards and dialogs show each account's profile name (a custom label still wins), and the Accounts page and avatars share one account request.
- A leader plan whose task prompts contain code blocks is read correctly; before, a ``` inside a prompt failed the run with "Invalid JSON in leader output".
- The team run details drawer is wider and gives task titles room instead of wrapping them one letter per line.
- Sign-in codes are hidden from sign-in output for every provider; a sign-in that ignores SIGTERM is killed; a missing CLI no longer stops the server.
- Codex keeps showing signed out after a task proves its stored sign-in was rejected, until you sign in again.
- Leader-written verification commands run on the host only after explicit plan approval in plan-first mode, preventing untrusted command execution.
- Path traversal through run IDs by validating `^run_\d+_[a-z0-9]+$` on all run endpoints and operations.
- Scheduler deadlock by propagating skipped task dependencies until reaching a fixed point.
- Stale overwrites in parallel task execution by maintaining a single active in-memory run state per process.
- Team and run listings failing completely when any single file contains malformed JSON by skipping corrupt files in list functions.

## [0.2.0] - 2026-10-26

### Added

- Start at login: `a2a-panel autostart enable | disable | status`. It installs a per-user LaunchAgent on macOS, or a systemd user service on Linux, so the server and web dashboard come back after a restart and after a crash. It saves your `PATH` and any `A2A_*` / `AGY_BIN` variables, so tasks still find `agy`, Node.js and git. `enable --dry-run` prints the service file without installing it.
- On macOS, start-at-login logs go to `~/Library/Logs/a2a-panel/`.
- README: a "Keep the panel running after a restart" guide and an "Uninstall" section.
- This changelog. `npm run check` now fails if the version in `package.json` has no entry here, and the GitHub Release uses that entry as its notes.

### Changed

- With start at login turned on, `a2a-panel server start | stop | restart` control the login service, so a second server is never started next to it.
- `a2a-panel status` shows whether the server starts at login, plus the dashboard URL.

## [0.1.0] - 2026-10-26

First release on npm.

### Added

- Twelve Antigravity specialist roles, which Claude Code calls through the MCP server and other clients through the A2A HTTP / JSON-RPC server.
- Web task panel (React, Vite, Ant Design): live logs, dispatch, cancel and re-run, light and dark themes, mobile layout.
- Presets: your coding style, frontend and API libraries and default technology choices, kept as markdown files. Each file can be limited to certain specialists, and a repository can override them in `.agy/preferences/`. Presets start empty. Three starter templates: `nestjs-react`, `nextjs-fullstack`, `flutter-mobile`.
- Verification gate: the bridge runs `verification_command` itself and fails the task when it fails.
- Token usage per task and per role, conversation resume, a workspace change summary, timeouts, a concurrency cap and process-group cancel.
- `doctor` and `init` commands.

### Changed

- Renamed from `agy-bridge` to `a2a-panel`, for both the package and the command. `init` replaces an old `agy-bridge` MCP registration, and npm installs keep using an existing `~/.agy-bridge` data folder.

### Fixed

- Task logs show each tool call with its argument, failed tool steps, and actions `agy` denied.
- `GET /tasks/:id` and JSON-RPC `tasks/get` return usage, verification, conversation id and changes for async tasks.

[Unreleased]: https://github.com/CHANDARA-code/a2a-panel/compare/v0.7.0...HEAD
[0.7.0]: https://github.com/CHANDARA-code/a2a-panel/releases/tag/v0.7.0
[0.7.0-rc.5]: https://github.com/CHANDARA-code/a2a-panel/releases/tag/v0.7.0-rc.5
[0.7.0-rc.4]: https://github.com/CHANDARA-code/a2a-panel/releases/tag/v0.7.0-rc.4
[0.7.0-rc.3]: https://github.com/CHANDARA-code/a2a-panel/releases/tag/v0.7.0-rc.3
[0.7.0-rc.2]: https://github.com/CHANDARA-code/a2a-panel/releases/tag/v0.7.0-rc.2
[0.7.0-rc.1]: https://github.com/CHANDARA-code/a2a-panel/releases/tag/v0.7.0-rc.1
[0.6.0]: https://github.com/CHANDARA-code/a2a-panel/releases/tag/v0.6.0
[0.6.0-rc.2]: https://github.com/CHANDARA-code/a2a-panel/releases/tag/v0.6.0-rc.2
[0.6.0-rc.1]: https://github.com/CHANDARA-code/a2a-panel/releases/tag/v0.6.0-rc.1
[0.5.2]: https://github.com/CHANDARA-code/a2a-panel/releases/tag/v0.5.2
[0.5.1]: https://github.com/CHANDARA-code/a2a-panel/releases/tag/v0.5.1
[0.5.0]: https://github.com/CHANDARA-code/a2a-panel/releases/tag/v0.5.0
[0.4.0]: https://github.com/CHANDARA-code/a2a-panel/releases/tag/v0.4.0
[0.3.0]: https://github.com/CHANDARA-code/a2a-panel/releases/tag/v0.3.0
[0.2.0]: https://github.com/CHANDARA-code/a2a-panel/releases/tag/v0.2.0
[0.1.0]: https://www.npmjs.com/package/a2a-panel/v/0.1.0
