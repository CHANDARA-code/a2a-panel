# What is a2a-panel?

a2a-panel lets one coding agent lead a team of others. You ask Claude Code. It plans, splits the work and hands the tasks to agents that run Google Antigravity, Claude Code or Codex, each on its own account and its own quota. You watch and control all of it in a web panel, or on your phone with Telegram.

![Tasks in the panel](screenshots/17-tasks.png)

## Why use it

- **Your Claude context stays small.** Reading many files, editing and running tests happens in the other agents. Claude gets back a short result: the status, the tokens used, what changed in `git`, and the end of the output.
- **Work runs side by side.** Several agents work at the same time, each with its own files.
- **You keep control.** Every task has a live log and a cancel button. Agents can ask before a risky step, and you answer in the panel or on your phone.
- **It stays on your computer.** The panel listens on `127.0.0.1`. Your sign-ins, logs and settings are files in your own user folder.

## How the parts fit together

```text
 Claude Code (leader)          Telegram (your phone)
        | MCP stdio                   | bot: long polling, no open port
        |                             | mini app: Cloudflare or your own server
        v                             v
 a2a-panel MCP server  <---->  a2a-panel server (127.0.0.1:5188)
                                web panel, tasks, teams, usage
        \                             /
         v                           v
   Antigravity, Claude Code and Codex agents, one account each
```

| Part | What it does |
|---|---|
| **MCP server** | Gives Claude Code, and other programs that know MCP, the tools to start tasks, teams and sessions |
| **Server** | Runs the tasks, keeps the logs and serves the panel and the [API](api.md) |
| **Panel** | The page in your browser or in the desktop app |
| **Command line** | `a2a-panel` does the same from a terminal and from scripts |

## Words you will meet

| Word | Meaning |
|---|---|
| **Task** | One job for one agent, with its own log and result |
| **Role** | What the agent is good at, for example `web-engineer` or `test-engineer`. There are 13 |
| **Account** | One sign-in to Antigravity, Claude Code or Codex, or one API key. See [Accounts](accounts.md) |
| **Team** | One account plans and reviews, other accounts build. See [Teams](teams.md) |
| **Preset** | Your coding style and tools, written once and sent along with tasks. See [Presets](presets.md) |
| **Session** | A terminal that keeps running, with a shell or an agent inside. See [Terminal sessions](sessions.md) |
| **Plugin** | An extra page for the panel. See [Plugins](plugins.md) |

## Before you start

Tasks run agents without permission prompts, so a task can change files and run commands in its folder. Read [Security, limits and verification](limits-and-safety.md) before you use a folder you care about, and choose `plan` mode when nothing should change.

Ready? [Install it](install.md), then do the [quick start](quick-start.md).
