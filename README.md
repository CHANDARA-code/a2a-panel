# a2a-panel

[![npm version](https://img.shields.io/npm/v/a2a-panel?logo=npm&color=cb3837)](https://www.npmjs.com/package/a2a-panel)
[![npm downloads](https://img.shields.io/npm/dm/a2a-panel?logo=npm&color=cb3837)](https://www.npmjs.com/package/a2a-panel)

Delegate coding work from **Claude Code** to a team of **Google Antigravity** (`agy`) specialists, or to teams that mix Antigravity, Claude Code and Codex accounts, and watch and control it from a web panel or from Telegram.

Claude Code stays the team leader: it plans, splits the work and reviews the result. The heavy reading, editing and test running happens in the delegated agents, on their own quota instead of your Claude context. Claude reads back a short result: status, token usage, a `git` change summary and the tail of the output.

**Watch the 2-minute overview** (with sound):

https://github.com/user-attachments/assets/9fc3335d-5e1a-44a3-8db2-5e69468beff8

![Tasks page](docs/screenshots/17-tasks.png)

## Features

- **13 specialist roles**: `solution-architect`, `web-engineer`, `api-engineer`, `mobile-engineer`, `desktop-engineer`, `lead-software-engineer`, `test-engineer`, `bug-triager`, `code-reviewer`, `security-auditor`, `web-performance-auditor`, `devops-engineer`, `release-manager`.
- **Desktop App (Rust + Tauri v2)**: tiny native binary (~2–3 MB) with system tray, auto-managed local server, macOS Homebrew Cask, Ubuntu `.deb` / `AppImage`, and Windows `.exe` / `.msi` / Scoop support.
- **Web panel**: live logs, dispatch, cancel and re-run, with light and dark themes.
- **Accounts & open-source routers**: several Antigravity, Claude Code and Codex sign-ins, cloud API keys (DeepSeek, Kimi, GLM, Qwen, OpenRouter, OpenAI), plus first-class local proxy support for **Free Claude Code**, **9Router**, **Claude Code Router**, **LiteLLM**, **Ollama**, and custom gateways with live `/v1/models` discovery.
- **Teams**: a leader account plans, member accounts build, each on its own quota.
- **Token usage and budgets**: per task, role and account, with provider quota windows.
- **Presets**: your coding style and stack as markdown, sent to the specialists they apply to.
- **Telegram remote control**: check on agents, start work, approve plans and answer your leader from your phone.
- **Safe process control**: timeouts, a concurrency cap, and cancel stops the whole process tree.
- **Standard interfaces**: an MCP server for Claude Code and an A2A-style HTTP / JSON-RPC server.

## Requirements

- Node.js 18 or newer
- The Antigravity CLI (`agy`), installed and signed in
- Claude Code (for the MCP integration)
- macOS, Linux or Windows

## Install

```bash
npm install -g a2a-panel
a2a-panel doctor              # checks Node, agy, sign-in, git and Claude Code
a2a-panel init                # registers the MCP server with Claude Code
a2a-panel autostart enable    # optional: start the server and panel at login
```

Restart Claude Code (or run `/mcp`) afterwards.

From a clone: `git clone https://github.com/CHANDARA-code/a2a-panel.git`, then `npm run build:panel` and use `node cli.js` in place of `a2a-panel`.

Coming from `agy-bridge`? Run `a2a-panel init` once; it replaces the old MCP registration and keeps your `~/.agy-bridge` data.

## Safety

Tasks run agents without permission prompts, so a task can edit files and run commands in its workspace. Read [SECURITY.md](SECURITY.md) before you point it at a workspace you care about, and use `plan` mode when nothing should change.

## Quick start

In Claude Code:

> "Design the database schema, then delegate the API endpoints to the Antigravity api-engineer and have the test-engineer cover them."

From the terminal:

```bash
a2a-panel run web-engineer "Create a user avatar component"
a2a-panel dashboard           # opens http://127.0.0.1:5188/dashboard
a2a-panel usage               # token usage per role and account
```

## Usage: long-running orchestration

For a backlog of work, keep the tasks in a `TASKS.md` file in your project, then open Claude Code or Antigravity (the VS Code extension or the terminal) in that project and give the leader one prompt like this:

```text
Please go ahead with TASKS.md!
Continue with orchestration for me, do not ask me to say continue!
Use a2a-panel as much as possible!
Notes:
- claude-0 to claude-N use Opus 5.5, medium effort
- agy-0 to agy-N use 3.8 Flash, high effort
- When a claude or agy account reaches its usage limit, set a scheduler to resume
  once the limit resets, and continue our tasks in parallel as much as possible
- Pause all tasks around 9:00 PM, 27 Oct 2026
```

Adjust it to your setup:

- **Account names**: use the names shown on the panel's Accounts page or by `a2a_list_accounts` (for example `claude`, `claude-2`, `agy`, `agy-2`). Leave out a CLI you don't want used, for example "do not use agy".
- **Models and effort**: pick per account family; the leader passes them on when it dispatches.
- **Usage limits**: the leader can check `a2a_account_usage`, move work to accounts with quota left, and schedule a wake-up for the reset time of the limited ones.
- **Stop time**: give a date and time when the leader should pause everything, so work doesn't run on unattended.

Watch progress in the panel (`a2a-panel dashboard`) or from Telegram, and cancel any task there.

## How it works

```
 Claude Code (leader)          Telegram (your phone)
        | MCP stdio                   | long polling, no open port
        v                             v
 a2a-panel MCP server  <---->  a2a-panel server (127.0.0.1:5188)
                                web panel, tasks, teams, usage
        \                             /
         v                           v
   Antigravity, Claude Code and Codex agents, one account each
```

## Documentation

| Page | What's in it |
|---|---|
| [Claude Code and the command line](docs/claude-code-and-cli.md) | MCP tools and every CLI command |
| [Desktop app (Rust + Tauri)](docs/desktop.md) | Native macOS (Homebrew), Ubuntu (`.deb` / `AppImage`) & Windows (`.exe` / `.msi` / Scoop) desktop app |
| [Open-source routers & local gateways](docs/gateways.md) | Free Claude Code, 9Router, Claude Code Router, LiteLLM, Ollama setup |
| [Web panel](docs/panel.md) | The panel, start at login, a full walkthrough with screenshots |
| [Accounts](docs/accounts.md) | Multiple sign-ins, isolation, API key accounts, usage and budgets |
| [Teams](docs/teams.md) | Leader and members, templates, plan-first runs, review |
| [Presets](docs/presets.md) | Your preferences as markdown files per role |
| [Telegram remote control](docs/telegram.md) | Bot setup, commands, talking to your team leader |
| [Security, limits and verification](docs/limits-and-safety.md) | Security model, settings and limits, usage tracking, verification gate |
| [HTTP and JSON-RPC API](docs/api.md) | Endpoints and the event stream |
| [Uninstall](docs/uninstall.md) | Removing the server, MCP registration, program and data |

## Development

```bash
npm run test:all     # consistency check + Node unit tests + React UI tests + Rust desktop tests
npm run test:ui      # React UI component tests (Vitest + Testing Library)
npm run test:desktop # Rust desktop unit tests
npm run build:desktop # build optimized Rust/Tauri desktop binary
```

See [CHANGELOG.md](CHANGELOG.md) for release notes. MIT licensed.
