# Claude Code and the command line

## Claude Code Integration

Claude Code automatically connects to the `a2a-panel` MCP server (`a2a-panel mcp` over stdio) on startup once you have run `a2a-panel init`.

### MCP Protocol Support

The stdio MCP server is dual-era:

- **MCP `2026-07-28` (modern)**: serves requests statelessly using per-request `_meta` (`io.modelcontextprotocol/protocolVersion`, `io.modelcontextprotocol/clientCapabilities`, optional `io.modelcontextprotocol/clientInfo`), implements `server/discover` with capabilities, `instructions`, and cache hints (`ttlMs`, `cacheScope`), includes `resultType` and server identity in every result, and advertises the MCP Tasks extension (`io.modelcontextprotocol/tasks`).
- **Legacy handshake (`2024-11-05`, `2025-03-26`, `2025-06-18`, `2025-11-25`)**: negotiates the requested version during `initialize` (falling back to `2025-11-25` for unknown versions) and keeps `ping`.
- **MCP Tasks extension (`io.modelcontextprotocol/tasks`)**: when a `2026-07-28` client declares `io.modelcontextprotocol/tasks` in `clientCapabilities.extensions`, long-running calls (`a2a_dispatch_to_antigravity` without `is_async: true`, `a2a_validate_delivery`, `a2a_run_team` without `is_async: true`, and waiting `a2a_session_send` calls) return a `CreateTaskResult` immediately using the same task/run/message ID shown in the panel and Telegram. Clients poll `tasks/get` (which continues to work from saved logs and records after a server restart) and cancel via `tasks/cancel`. Clients without the extension keep the blocking or `is_async` behavior.
- **Progress and cancellation**: blocking calls emit throttled `notifications/progress` updates (at most every 5 seconds) when `_meta.progressToken` is provided, and stop work without sending a response when `notifications/cancelled` arrives.
- **Structured tool metadata and outputs**: every tool declares a `title` and behavior `annotations`, and status/listing/dispatch tools return machine-readable `structuredContent` matching their `outputSchema` (without exposing account email addresses) alongside plain text content.

### MCP Tools

It provides Claude Code with the following tools:

- `a2a_dispatch_to_antigravity(role, task_description, workspace_path, mode, effort, model, conversation_id, acceptance_criteria, verification_command, preset, is_async, account)`
- `a2a_list_expert_agents()`
- `a2a_list_accounts()`
- `a2a_account_usage()`
- `a2a_list_presets()`
- `a2a_get_task_status(task_id)`: status, error and the end of the output. While the task runs, `lastActivity` and `silentSeconds` show whether it is still working, and `logFile` holds the complete output (not needed for polling when the client uses MCP tasks)
- `a2a_cancel_task(task_id)`
- `a2a_validate_delivery(task_summary, acceptance_criteria, verification_command, workspace_path, account)`
- `a2a_list_teams()`, `a2a_run_team(team, goal, workspace_path, mode, is_async)`, `a2a_get_team_run(run_id)`, `a2a_cancel_team_run(run_id)`
- `a2a_session_list`, `a2a_session_read`, `a2a_session_send`, `a2a_session_wait`, `a2a_session_start`, `a2a_session_note`: see and use the other [terminal sessions](sessions.md)
- `a2a_notify_user(text, choices)` and `a2a_wait_for_user(timeout_seconds)`: talk to you on Telegram (see [Telegram remote control](telegram.md))

### In Claude Code, you can:
> "Design the database schema, then delegate the API endpoints to the Antigravity api-engineer and have the test-engineer cover them."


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
```

[Back to the README](../README.md)
