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
- **Web panel**: live logs, dispatch, cancel and re-run, with light and dark themes.
- **Accounts**: several Antigravity, Claude Code and Codex sign-ins, each isolated, plus API key accounts (DeepSeek, Kimi, GLM, Qwen, OpenRouter, OpenAI and more).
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
npm test          # fake agents, temp folders; uses no agent quota
npm run check     # roles, templates and package consistency
```

See [CHANGELOG.md](CHANGELOG.md) for release notes. MIT licensed.
