<p align="center">
  <img src="desktop/icons/icon.png" alt="A2A Panel logo" width="96" height="96" />
</p>

<h1 align="center">a2a-panel</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/a2a-panel"><img src="https://img.shields.io/npm/v/a2a-panel?logo=npm&color=cb3837" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/a2a-panel"><img src="https://img.shields.io/npm/dm/a2a-panel?logo=npm&color=cb3837" alt="npm downloads" /></a>
</p>

<p align="center">
  <a href="https://a2apanel.com">Website</a> ·
  <a href="https://a2apanel.com/docs">Documentation</a> ·
  <a href="https://a2apanel.com/plugins">Plugins</a> ·
  <a href="docs/build-a-plugin.md">Build a plugin</a>
</p>

[![Poster: "Ask once. A whole office gets to work." A pixel art office at dusk, where every person is a coding agent at work on a project. Outside, a person approves a request on the phone.](docs/posters/office.png)](docs/posters/office.png)

Delegate coding work from **Claude Code** to a team of **Google Antigravity** (`agy`) specialists, or to teams that mix Antigravity, Claude Code and Codex accounts, and watch and control it from a web panel or from Telegram.

Claude Code stays the team leader: it plans, splits the work and reviews the result. The heavy reading, editing and test running happens in the delegated agents, on their own quota instead of your Claude context. Claude reads back a short result: status, token usage, a `git` change summary and the tail of the output.

**Watch the 2-minute overview** (with sound):

https://github.com/user-attachments/assets/9fc3335d-5e1a-44a3-8db2-5e69468beff8

![Tasks page](docs/screenshots/17-tasks.png)

## Features

[![Poster: "What a2a-panel can do". A building with four floors and sixteen rooms, one for each feature. The list below has the same features as text.](docs/posters/features.png)](docs/posters/features.png)

- **13 specialist roles**: `solution-architect`, `web-engineer`, `api-engineer`, `mobile-engineer`, `desktop-engineer`, `lead-software-engineer`, `test-engineer`, `bug-triager`, `code-reviewer`, `security-auditor`, `web-performance-auditor`, `devops-engineer`, `release-manager`.
- **Desktop App (Rust + Tauri v2)**: tiny native binary (~2–3 MB) with system tray, auto-managed local server, macOS Homebrew Cask, Ubuntu `.deb` / `AppImage`, and Windows `.exe` / `.msi` / Scoop support.
- **Web panel**: live logs, dispatch, cancel and re-run, with light and dark themes.
- **Accounts & open-source routers**: several Antigravity, Claude Code and Codex sign-ins, cloud API keys (DeepSeek, Kimi, GLM, Qwen, OpenRouter, OpenAI), plus first-class local proxy support for **Free Claude Code**, **9Router**, **OmniRoute**, **Claude Code Router**, **LiteLLM**, **Ollama**, and custom gateways with live `/v1/models` discovery.
- **Teams**: a leader account plans, member accounts build, each on its own quota.
- **Token usage and budgets**: per task, role and account, with provider quota windows.
- **Presets**: your coding style and stack as markdown, sent to the specialists they apply to.
- **Terminal sessions**: shells and agents that keep running, on this computer or over SSH. Agents in different sessions can hand each other tasks and share notes.
- **Telegram remote control**: check on agents, start work, approve plans, answer your leader and, with an unlock code, use your terminal sessions from your phone.
- **Telegram mini app**: a control page inside Telegram with live status, logs and approval cards. It reaches your computer without an open port, through a Cloudflare tunnel or your own server.
- **Your own server instead of Cloudflare**: a small Docker setup on a server of yours connects your phone with your computer. See [docs/own-server.md](docs/own-server.md).
- **Approvals**: agents ask before a risky step, and you decide in the panel or on your phone.
- **Setup by asking**: tell your AI what you want, and it sets limits, budgets, teams, presets and accounts. Risky changes wait for your approval.
- **Teams that repair themselves**: a failed task is tried again in a different way, and the leader can order fixes after its review.
- **Plugins**: extra pages for the panel from an open market, each downloaded only when you install it. The first one, **Agent Office**, shows your agents as people in a small pixel office. **OmniRoute**, **OpenRouter** and **9Router** help you run Claude Code and Codex through these gateways.
- **Safe process control**: timeouts, memory and processor limits per task, a concurrency cap, and cancel stops the whole process tree.
- **Standard interfaces**: an MCP server for Claude Code and an A2A-style HTTP / JSON-RPC server.

## Requirements

- Node.js 18 or newer
- The Antigravity CLI (`agy`), installed and signed in
- Claude Code (for the MCP integration)
- macOS, Linux or Windows

## Install

Choose either the **Desktop App** (includes the native Rust/Tauri app + `a2a-panel` backend) or the **CLI & Web Panel** via npm.

### macOS

**With Homebrew (recommended):**

```bash
# Stable release (installs A2A Panel.app + a2a-panel CLI + Node.js)
brew install --cask CHANDARA-code/tap/a2a-panel

# Or beta / release candidate
brew install --cask CHANDARA-code/tap/a2a-panel-beta
```

If macOS Gatekeeper warns about an unsigned app, run once:

```bash
xattr -dr com.apple.quarantine "/Applications/A2A Panel.app"
```

**Or manually:** download `A2A.Panel_<version>_aarch64.dmg` (Apple Silicon) or `A2A.Panel_<version>_x64.dmg` (Intel) from [GitHub Releases](https://github.com/CHANDARA-code/a2a-panel/releases) and drag **A2A Panel** into `/Applications`.

### Ubuntu / Debian Linux

Download the `.deb` package or portable `.AppImage` from [GitHub Releases](https://github.com/CHANDARA-code/a2a-panel/releases):

```bash
# Option A: .deb package (installs desktop launcher and dependencies)
sudo apt install ./A2A.Panel_<version>_amd64.deb

# Option B: portable AppImage
chmod +x A2A.Panel_<version>_amd64.AppImage
./A2A.Panel_<version>_amd64.AppImage
```

### Windows (10 / 11)

**Option A — 3-click installer (recommended):**
1. Download `A2A.Panel_<version>_x64-setup.exe` (or `.msi`) from [GitHub Releases](https://github.com/CHANDARA-code/a2a-panel/releases).
2. Double-click the installer (**Next → Install → Finish** — no Admin prompt needed).
   > **Note (unsigned builds):** Until Windows Authenticode signing is enabled, Windows Defender SmartScreen shows *"Windows protected your PC"*. Click **More info → Run anyway** (you can verify the file hash against `SHA256SUMS.txt` or `gh attestation verify` first).
3. Ensure Node.js 18+ is installed (`winget install OpenJS.NodeJS.LTS`), then launch **A2A Panel** from the Start Menu.

**Option B — Scoop (auto-verifies SHA-256, no browser SmartScreen prompt):**

```powershell
scoop install https://github.com/CHANDARA-code/a2a-panel/releases/latest/download/a2a-panel-scoop.json
```

### CLI & Web Panel only (macOS, Linux, Windows via npm)

```bash
npm install -g a2a-panel
```

### Docker (nothing to install with npm)

The panel, the server and the agents run in a container. You need Docker and one folder with your projects.

```bash
mkdir a2a-panel && cd a2a-panel
curl -fsSLO https://raw.githubusercontent.com/CHANDARA-code/a2a-panel/main/compose.yaml
echo "A2A_PROJECTS=$HOME/projects" > .env    # the folder your agents may work in
docker compose up -d
```

Open http://localhost:5188/dashboard and sign in to your agents under **Accounts**. Sign-ins, settings, updates, Claude Code and Telegram: [docs/docker.md](docs/docker.md).

### Your own server for the Telegram mini app (optional)

The mini app works through a free Cloudflare tunnel. If you don't want to depend on it, use a small server of yours with Docker and a hostname. In the panel choose **Settings, Telegram mini app, Your own server** and press **Create key**. Then run the commands it shows on your server:

```bash
mkdir -p a2a-relay && cd a2a-relay
curl -fsSLO https://raw.githubusercontent.com/CHANDARA-code/a2a-panel/main/docker/relay/compose.yaml
cat > .env <<'END'
A2A_RELAY_HOST=panel.example.com
A2A_RELAY_KEY=your-key
END
chmod 600 .env
docker compose up -d
```

It gets its https certificate by itself. Your agents and projects stay on your computer; the server only passes the mini app on. Needs 0.7.0 or newer. Without a domain, updates and more: [docs/own-server.md](docs/own-server.md). Problems: [FAQ](#faq).

### Update

Your accounts, teams, settings and tasks stay. Running tasks must finish first.

| Installed with | Update |
| :-- | :-- |
| npm | `a2a-panel update` (from a version before 0.7.0: `npm install -g a2a-panel@latest`, then `a2a-panel server restart`) |
| Homebrew | `a2a-panel update` (from a version before 0.7.0: `brew update && brew upgrade --cask a2a-panel`), then quit A2A Panel and open it again |
| Scoop | `scoop update a2a-panel-scoop` ([from a version before 0.7.0](docs/desktop.md#windows-exe--msi--scoop)) |
| `.dmg`, `.exe`, `.msi`, `.deb`, `.AppImage` | Download the new file from [GitHub Releases](https://github.com/CHANDARA-code/a2a-panel/releases/latest) and install it over the old one |
| Docker | `docker compose pull && docker compose up -d` in the folder of your compose file |
| git clone | `git pull && npm run build:panel`, then `a2a-panel server restart` |

`a2a-panel update --check` only looks. The panel shows an **Update** button too. Details: [docs/claude-code-and-cli.md](docs/claude-code-and-cli.md#update).

### Verify download integrity (optional)

Every GitHub Release includes `SHA256SUMS.txt` and Sigstore build provenance attestations (Homebrew and Scoop verify SHA-256 automatically):

```bash
# Cryptographic provenance verification (GitHub CLI)
gh attestation verify <downloaded-installer> --repo CHANDARA-code/a2a-panel

# Or verify SHA-256 checksum
shasum -a 256 -c SHA256SUMS.txt --ignore-missing      # macOS
sha256sum -c SHA256SUMS.txt --ignore-missing          # Ubuntu / Linux
```

### First-time setup

```bash
a2a-panel doctor              # checks Node, agy, sign-in, git and Claude Code
a2a-panel init                # registers the MCP server with Claude Code
a2a-panel autostart enable    # optional: start the server and panel at login
```

Restart Claude Code (or run `/mcp`) afterwards. Then you can ask it to do the rest, for example "Set up my a2a-panel: at most 3 tasks at the same time, and a team that reviews my code". See [Let an AI set up a2a-panel](docs/claude-code-and-cli.md#let-an-ai-set-up-a2a-panel).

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

More: [19 prompts you can copy](#prompts-you-can-copy) for features, bugs, reviews, tests and releases.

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

## Prompts you can copy

Paste one into Claude Code (or any program that uses the a2a-panel MCP server) in your project and replace the parts in `<...>`. For a long list of work in a file, see [long-running orchestration](#usage-long-running-orchestration) above.

What makes a task work well:

- **The agent sees only its task text.** Give it the goal, the files, your rules and what "done" means.
- **One task, one set of files.** Agents share your folder, so two of them should never edit the same file at the same time.
- **Add a check.** With a `verification_command`, a2a-panel runs your test or build command itself after the agent says it is done.
- **Use `plan` mode for questions and reviews**, so nothing is changed.

### 1. Finish a goal with all my agents

The one to start with. It works for most goals.

```text
Goal: <what you want built or fixed>

You are the team leader. Finish this goal with my a2a-panel agents in parallel.

1. List my accounts with a2a_list_accounts and check a2a_account_usage. Use the
   signed-in accounts that have room left. Give no tasks to the account you run on.
2. Split the goal into small independent tasks. Show me a table (task, account,
   role, files), then start without waiting for me.
3. Start the tasks with a2a_dispatch_to_antigravity and is_async=true, several at
   once. Keep at most 6 running. When one finishes, start the next.
4. All agents share this folder. Give each task its own files. If two tasks need
   the same file, run them one after the other.
5. An agent sees only its task text. Include the goal, file paths, rules,
   acceptance_criteria and a verification_command.
6. Check progress with a2a_get_task_status. If an account reaches its usage limit,
   give the task to another account.
7. Rules for every agent: <your rules, for example "pnpm only">. No commit, push,
   deploy, database migration or production change.
8. At the end, review the diffs, run the tests and the build, fix problems, and
   report what is done, what failed and what you did not check.

Don't ask me to say "continue".
```

### Build

<details>
<summary><b>2. Plan first, build after my OK</b></summary>

```text
Goal: <what you want built>

1. Give the solution-architect this goal with a2a_dispatch_to_antigravity and
   mode "plan", so nothing is changed. Ask for: the approach, the files to change,
   the risks, and a list of small tasks with their order.
2. Check the plan against the code yourself. Then show me the task table and your
   open questions, and wait for my OK.
3. After my OK, start the tasks with a2a_run_batch. Use depends_on for the order and
   give every task acceptance_criteria and a verification_command.
4. Review the diffs and tell me where the result differs from the plan.
```

</details>

<details>
<summary><b>3. One feature: API, page and tests</b></summary>

```text
Feature: <what the user can do when it is finished>

Use a2a_run_batch with these tasks. Agree on the API contract first and paste it
into all three prompts.
- api-engineer: the endpoint and its data, in <backend folder>
- web-engineer: the page or component, in <frontend folder>, depends on the API task
- test-engineer: tests for the normal case, wrong input and errors, depends on both

Every task gets its own files, acceptance_criteria and the verification_command
"<test command>". When all are done, start the app, try the feature once yourself
and report what you saw.
```

</details>

<details>
<summary><b>4. A screen for phone and desktop</b></summary>

```text
Screen: <name and purpose>
Design or example: <file, link or description>

Give this to one web-engineer (or mobile-engineer for an app). The task text must
include: the components we already have in <folder>, the data it shows, and the
loading, empty and error states.
Acceptance criteria: works from 360 px to 1440 px wide, can be used with the
keyboard, has no new dependency, and the build passes.
Then let a code-reviewer check it with mode "plan" and send real problems back to the
same agent with its conversation_id.
```

</details>

### Fix

<details>
<summary><b>5. Find and fix a bug</b></summary>

```text
Bug: <what happens>
Expected: <what should happen>
How to see it: <steps, error text or log file>

1. Give this to the bug-triager. It must make the bug happen, then find the root cause
   with file and line, and show how it knows. It must not change any file yet.
2. Check the cause yourself in the code. If it does not explain the bug, send it back.
3. Let the right engineer make the smallest fix, and let the test-engineer add a
   test that fails without the fix and passes with it.
4. Run the full tests and tell me the cause in two sentences.
```

</details>

<details>
<summary><b>6. Make the failing tests pass</b></summary>

```text
The command "<test command>" fails. Make it pass without weakening the tests.

1. Run it once and group the failures by cause.
2. Give each group to its own agent with a2a_run_batch, with the exact error text, the
   files and the command that runs only those tests as verification_command.
3. Rules: fix the code, not the test, unless the test is clearly wrong. Then explain
   why. No skipped tests, no longer time limits, no deleted checks.
4. Run the full command again at the end and show me the result.
```

</details>

<details>
<summary><b>7. Clean up code without changing what it does</b></summary>

```text
Clean up <file or folder>: <what bothers you, for example "too long, three copies of
the same logic">.

1. If the behaviour is not covered by tests, let the test-engineer write them first.
2. Let the lead-software-engineer do the clean-up in small steps. The tests must pass
   after each step, and public names and outputs stay the same.
3. Let a code-reviewer compare before and after with mode "plan" and look only for
   changed behaviour.
4. Report how many lines went away and what you left alone on purpose.
```

</details>

<details>
<summary><b>8. Update dependencies</b></summary>

```text
Update the outdated packages in this project.

1. List them in a table: package, now, newest, breaking changes that affect our code.
2. Update small and safe ones together. Give every major update its own task, one after
   the other, because they share the lock file.
3. verification_command for each: "<install, build and test command>". If one cannot
   be updated, go back to the old version and tell me why.
4. Don't add packages. Don't commit.
```

</details>

### Check

<details>
<summary><b>9. Review my changes before I commit</b></summary>

```text
Review my uncommitted changes. Start these at the same time with
a2a_dispatch_to_antigravity, is_async=true and mode "plan", so nothing is changed:
- code-reviewer: bugs, missing cases, needless complexity
- security-auditor: input checks, access rights, secrets
- test-engineer: what is not tested

Each one reports file, line, what goes wrong and how to see it. Style remarks don't
count. Check every finding in the code yourself, drop the wrong ones, and give me one
list with the worst first. Change nothing.
```

</details>

<details>
<summary><b>10. Security check</b></summary>

```text
Let the security-auditor check <folder or feature> with mode "plan".
Look at: sign-in and access rights, input from users, secrets in the code or logs,
file paths and commands built from input, and outdated packages.

For each problem I need: how an attacker would use it, how bad it is, file and line,
and the smallest fix. Check the serious ones yourself. Ask me before you let anyone
fix something. Never print a secret, name only the file.
```

</details>

<details>
<summary><b>11. Add tests where they matter</b></summary>

```text
Find the code in <folder> that would hurt most if it broke and has no tests.

1. Show me the 5 to 8 most important gaps in a table.
2. Give each gap to a test-engineer with a2a_run_batch, one test file per task.
3. Every test must fail when the code is broken on purpose. The agent tries that once,
   puts the code back and reports it.
4. Tests must not need the internet, real accounts or a fixed order.
```

</details>

<details>
<summary><b>12. Make it faster</b></summary>

```text
<page, command or endpoint> is slow: <what you see>.

1. Let the web-performance-auditor (or api-engineer for a server) measure first and
   change nothing: numbers, how they were measured, and the 3 biggest causes.
2. Fix one cause at a time, in the order of the biggest gain. Measure again after each
   fix in the same way.
3. Undo a change that brings nothing. Show me a table: before, after, what changed.
```

</details>

### Understand

<details>
<summary><b>13. Explain a project I don't know</b></summary>

```text
I am new to this project. Start these at the same time with
a2a_dispatch_to_antigravity, is_async=true and mode "plan":
- solution-architect: the main parts and how a request goes through them
- devops-engineer: how to install, start, test and release it
- code-reviewer: the 5 places where a beginner breaks something

Put the answers together on one page with file paths. Try the install and test
commands yourself and correct what does not work. Mark what you are not sure about.
```

</details>

<details>
<summary><b>14. Make the docs match the code</b></summary>

```text
Compare <README or docs folder> with the code.

1. Let a code-reviewer list every wrong or missing statement with mode "plan":
   commands, options, defaults, file names, screenshots.
2. Check the list, then let one agent correct the docs. Short sentences, no new claims.
3. Every command in the docs must have been run once. Tell me which ones could not
   be tried.
```

</details>

<details>
<summary><b>15. Get a second opinion</b></summary>

```text
Question: <a decision, for example "SQLite or Postgres for this app?">

Ask two accounts of different companies (see a2a_list_accounts), at the same time and
with mode "plan". Give both the same text: the question, our situation, and the files
to read. Don't tell them that another agent is asked.

Then show me where they agree, where they disagree, who has the better reasons in our
code, and your own recommendation in one sentence.
```

</details>

### Save and control

<details>
<summary><b>16. Save my Claude quota</b></summary>

```text
Goal: <what you want done>

You only plan and review. Don't read big files, don't edit and don't run long commands
yourself. Agents do that.

1. Check a2a_account_usage and prefer accounts with the most room.
2. Start all tasks in one a2a_run_batch call instead of many single calls.
3. Ask every agent for a short answer: what changed, which check ran, what is open.
4. Read only the diff summary, and open a file only when something looks wrong.
5. For corrections, continue the same agent with its conversation_id.
```

</details>

<details>
<summary><b>17. Work while I am away</b></summary>

```text
Goal: <what you want done>
I am away until <time>. Reach me on Telegram.

1. Work on your own with my agents. Use a2a_notify_user when a big step is done, when
   you are blocked, and at the end.
2. If you need a decision, send the question with choices and wait with
   a2a_wait_for_user. Work on something else until I answer, if you can.
3. Before anything that cannot be undone (delete, publish, deploy, spend money), use
   a2a_request_approval. No answer means no.
4. Stop starting new tasks at <time> and send me a summary.
```

</details>

<details>
<summary><b>18. Prepare a release, publish nothing</b></summary>

```text
Prepare version <x.y.z>.

Let the release-manager check: version numbers in all files, changelog from the
commits since the last tag, the full tests, the build, and what is inside the package.
Give any fix to the right engineer.

Do not tag, push or publish. Give me the exact commands to publish, what cannot be
undone, and a list of what was not checked.
```

</details>

<details>
<summary><b>19. Set up a2a-panel for me</b></summary>

```text
Set up my a2a-panel. Read the current setup first and show me what you will change.

- At most <3> tasks at the same time
- Stop my account <claude-2> at <2 million> tokens a day
- A team "<shop>" for <~/projects/shop>: <claude> leads and reviews, <agy> and
  <agy-2> build
- A preset with my style: <for example "TypeScript, no comments, small functions">

Tell me which changes wait for my approval in the panel and which sign-ins I have to
do myself.
```

</details>

## FAQ

<details>
<summary>Do I need a server or Cloudflare at all?</summary>

No. The panel on your computer and the Telegram bot work without both. Only the **mini app**, the control page on your phone, needs a way to your computer: a free Cloudflare tunnel or [your own server](docs/own-server.md).

</details>

<details>
<summary>My server already uses the ports 80 and 443</summary>

Start only the relay on another local port and let your web server pass the hostname on. Ready settings for Caddy, nginx and OpenResty: [The server already has a web server](docs/own-server.md#the-server-already-has-a-web-server).

</details>

<details>
<summary>My server is at home, behind a router</summary>

`curl -4 https://ifconfig.co/port/443` on the server shows whether it can be reached from the internet. If not, forward the ports 80 and 443 in your router, or [let a tunnel lead to the relay](docs/own-server.md#the-server-is-at-home-or-cannot-be-reached-from-the-internet).

</details>

<details>
<summary>My domain is at Cloudflare: grey or orange cloud?</summary>

Grey (**DNS only**). Then only your own server is between your phone and your computer. Connections through Cloudflare work too, but then Cloudflare can read them.

</details>

<details>
<summary>The panel says my hostname does not answer, and names an address I don't know</summary>

The DNS record is probably missing. Some internet providers answer with an address of their own instead of "not found". Ask another DNS server: `dig @1.1.1.1 +short panel.example.com`. If it prints nothing, add a record of type A with the address of your server.

</details>

<details>
<summary>No valid certificate</summary>

Wait a minute after the first start. Then check that the DNS record points to your server and that port 80 is open. `docker compose logs https` shows the reason.

</details>

<details>
<summary>Docker is installed, but does not work</summary>

`docker: command not found` over ssh on a Mac: `export PATH="$PATH:/usr/local/bin:/opt/homebrew/bin"`. Commands that hang and never answer: quit Docker Desktop and open it again.

</details>

<details>
<summary>How do I remove my own server again?</summary>

`docker compose down --volumes --rmi all` in the folder `a2a-relay`, then delete the folder and the DNS record. In the panel switch the mini app off or back to Cloudflare.

</details>

More messages and what to do: [Your own server](docs/own-server.md#when-something-does-not-work).

## How it works

```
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

## Documentation

| Page | What's in it |
|---|---|
| [Claude Code and the command line](docs/claude-code-and-cli.md) | MCP tools and every CLI command |
| [Docker](docs/docker.md) | Run it in a container: agents, sign-ins, projects, updates and limits |
| [Desktop app (Rust + Tauri)](docs/desktop.md) | Native macOS (Homebrew), Ubuntu (`.deb` / `AppImage`) & Windows (`.exe` / `.msi` / Scoop) desktop app |
| [Open-source routers & local gateways](docs/gateways.md) | Free Claude Code, 9Router, OmniRoute, Claude Code Router, LiteLLM, Ollama setup |
| [Web panel](docs/panel.md) | The panel, start at login, a full walkthrough with screenshots |
| [Accounts](docs/accounts.md) | Multiple sign-ins, isolation, API key accounts, usage and budgets |
| [Teams](docs/teams.md) | Leader and members, templates, plan-first runs, review |
| [Presets](docs/presets.md) | Your preferences as markdown files per role |
| [Terminal sessions](docs/sessions.md) | Shells and agents that keep running, teamwork between them, SSH computers |
| [Telegram remote control](docs/telegram.md) | Bot setup, commands, talking to your team leader, terminals on your phone |
| [Telegram mini app](docs/mini-app.md) | Control page on your phone, Cloudflare tunnel, approvals |
| [Your own server](docs/own-server.md) | The mini app without Cloudflare: a small Docker relay on your server |
| [Plugins](docs/plugins.md) | The market, markets of other people, what a plugin can and cannot do |
| [Build a plugin](docs/build-a-plugin.md) | From an empty folder to a page in your panel, with the [reference](docs/plugin-reference.md) and how to [share it](docs/share-a-plugin.md) |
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
