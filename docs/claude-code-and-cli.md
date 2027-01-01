# Claude Code and the command line

## Claude Code Integration

Claude Code automatically connects to the `a2a-panel` MCP server (`a2a-panel mcp` over stdio) on startup once you have run `a2a-panel init`.

### MCP protocol versions

a2a-panel supports the current MCP version `2026-07-28` and the older versions `2024-11-05` to `2025-11-25`. Claude Code chooses the right one by itself.

With Claude Code 2.1.304 or newer in a terminal, or 2.1.331 or newer in VS Code:

- **Background tasks:** Claude keeps working while an agent, a team or another session does its job, and gets the result by itself. Before, Claude had to wait or ask again and again. `/tasks` in Claude Code shows them. The same task is in the panel and in Telegram.
- **Stop:** stopping it in `/tasks`, in the panel or in Telegram stops the agent.
- **Finished results stay available for 24 hours**, also after a restart of Claude Code.

With other programs and older versions, calls wait for the result, show their progress if the program supports that, and stop the agent when you cancel them.

### MCP Tools

It provides Claude Code with the following tools:

- `a2a_dispatch_to_antigravity(role, task_description, workspace_path, mode, effort, model, conversation_id, acceptance_criteria, verification_command, preset, is_async, account)`
- `a2a_list_expert_agents()`
- `a2a_list_accounts()`
- `a2a_account_usage()`
- `a2a_list_presets()`
- `a2a_get_task_status(task_id)`: status, error and the end of the output. While the task runs, `lastActivity` and `silentSeconds` show whether it is still working, and `logFile` holds the complete output
- `a2a_cancel_task(task_id)`
- `a2a_validate_delivery(task_summary, acceptance_criteria, verification_command, workspace_path, account)`
- `a2a_list_teams()`, `a2a_run_team(team, goal, workspace_path, mode, is_async)`, `a2a_get_team_run(run_id)`, `a2a_cancel_team_run(run_id)`
- `a2a_run_batch(tasks, title, workspace_path, max_parallel, is_async)`: up to 12 tasks with one call, without a planning agent (see [Teams](teams.md#batches-without-a-leader))
- `a2a_session_list`, `a2a_session_read`, `a2a_session_send`, `a2a_session_wait`, `a2a_session_start`, `a2a_session_note`: see and use the other [terminal sessions](sessions.md)
- `a2a_notify_user(text, choices)` and `a2a_wait_for_user(timeout_seconds)`: talk to you on Telegram (see [Telegram remote control](telegram.md))
- `a2a_request_approval(title, details, risk, timeout_minutes)`: ask you to approve one risky step, and wait for your decision (see [Approvals](mini-app.md#approvals))
- `a2a_config_read(area)` and `a2a_config_change(changes, reason)`: read and change the setup of a2a-panel (see [below](#let-an-ai-set-up-a2a-panel))

### In Claude Code, you can:
> "Design the database schema, then delegate the API endpoints to the Antigravity api-engineer and have the test-engineer cover them."


### Let an AI set up a2a-panel

Say what you want in Claude Code, Codex, Antigravity or any other program that uses the a2a-panel MCP server:

> "Set up my a2a-panel: at most 3 tasks at the same time, stop my Claude account at 2 million tokens a day, and make a team that reviews the code in ~/shop."

| Changes at once | Needs your approval |
|---|---|
| Limits for tasks, teams and sessions, and which Telegram messages you get | Everything else in Settings: Telegram, the mini app, the tunnel, your own server, programs, addresses |
| Creating and changing teams and presets, the default preset | Deleting a team, a preset or an account |
| Adding an account you sign in to yourself, its name, model and budget | Adding an account with an API key or its own address |
| Making a budget stricter | Removing or loosening a budget that stops the account |

- The AI checks all changes first. If one is wrong, none is made.
- One card shows all changes of a request, old and new value. Approve it in the panel on your computer (bell button). From the phone and Telegram you can only reject it.
- The AI cannot read keys, tokens, email addresses or sign-in folders. A key or token you give it is hidden on the card and in the records, but it stays in your chat with the AI. If you do not want that, enter it in the panel.
- Signing in to an account stays your step. The AI tells you the command.
- What was changed is recorded in `session-audit.jsonl` in your data folder.
- The card protects against mistakes, not against an AI that runs commands without asking: such an AI can change files of your user, also those of a2a-panel.

## Command line

The package installs the `a2a-panel` command (also available as `a2a`):

```bash
# List available Antigravity developer roles & specialties
a2a-panel list

# Check A2A server status & agent readiness
a2a-panel status

# Open the web task panel (monitor, dispatch, cancel)
a2a-panel dashboard

# Start / Stop the HTTP & JSON-RPC daemon (listening on port 5188)
a2a-panel server start
a2a-panel server stop
```

Example `a2a-panel server start` output:

```text
✓ A2A Panel 0.7.0 is running

  Panel      http://127.0.0.1:5188/dashboard
  Host       127.0.0.1:5188, only reachable from this computer
  Service    background process, PID 64647
  Agents     Claude Code, Codex signed in · Antigravity signed out
  Telegram   off
  Logs       ~/.a2a-panel/server.log

  Next
    a2a-panel dashboard          open the panel in your browser
    a2a-panel status             see what is running
    a2a-panel server stop        stop the server
    a2a-panel autostart enable   start it at every login
```

```bash

# Start the daemon and dashboard automatically at login (macOS, Linux and Windows)
a2a-panel autostart enable
a2a-panel autostart            # status
a2a-panel autostart disable

# Manage signed-in accounts (see docs/accounts.md)
a2a-panel accounts                     # list
a2a-panel accounts add work-claude --provider claude --label "Work Claude"
a2a-panel accounts login work-claude
a2a-panel accounts check work-claude
a2a-panel accounts logout work-claude
a2a-panel accounts delete work-claude

# Terminal sessions that keep running (see docs/sessions.md)
a2a-panel session new claude api --folder ~/code/shop
a2a-panel session open api        # Ctrl-] leaves it running
a2a-panel session list

# Install the newest version (see "Update" below)
a2a-panel update
a2a-panel update --check         # only look

# Dispatch a task directly from terminal
a2a-panel run web-engineer "Create a user avatar component"
a2a-panel run test-engineer "Write unit tests for the auth service"
a2a-panel run code-reviewer "Review the latest changes in git"
a2a-panel run web-engineer "Add a settings page" --preset my-team
a2a-panel run web-engineer "Create avatar" --account work-claude

# Manage preference presets (see [Presets](presets.md))
a2a-panel presets                      # list
a2a-panel presets templates
a2a-panel presets new my-team --template nestjs-react
a2a-panel presets default my-team      # or: a2a-panel presets default none
a2a-panel presets show my-team

# Extra pages for the panel (see docs/plugins.md)
a2a-panel plugin list
a2a-panel plugin install agent-office
a2a-panel plugin remove agent-office
a2a-panel plugin market add owner/repo # plugins of another developer
a2a-panel plugin create my-plugin      # make your own; "a2a-panel plugin" shows all commands
```

[Back to the README](../README.md)

### Update

`a2a-panel update` (or `a2a-panel upgrade`) finds out how this copy was installed:

| Installed with | What it does |
|---|---|
| npm | Installs the newest version and restarts the server if it runs in the background |
| Homebrew | Runs `brew update` and `brew upgrade --cask`. Then quit A2A Panel and open it again |
| Installer, Docker, git clone, pnpm | Changes nothing and shows the steps for this installation |

- It refuses while tasks or team runs are running. [Terminal sessions](sessions.md) keep running during an update.
- It never asks for more rights than your user has. If the folder belongs to an administrator, it shows the command with `sudo`.
- Ctrl-C stops it. It then says which version you have.
- It ends with exit code 0 when you have the newest version, and with another code when nothing was installed although there is a newer one.
- It also works when automatic checks are turned off (`A2A_UPDATE_CHECK=0`).
- Programs that already use the MCP server, such as an open Claude Code, get the new version after a restart.
- Test versions: `npm install -g a2a-panel@next`.
