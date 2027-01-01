# Teams

A **Team** organizes coding work by separating the planning and execution into distinct accounts:
- **Leader account**: Read-only, turns a goal into a short task plan (and optionally reviews the final work). It runs with `persona: false` and minimal output to keep planning token-efficient.
- **Member accounts (developers)**: Specialist accounts (`agy`, `claude`, `codex`) that code and test specific tasks using their own quotas. Each developer only receives its own task prompt, acceptance criteria, overall goal, and outputs from tasks it explicitly depends on.

## Why Teams Save Tokens

In traditional multi-agent orchestration, the orchestrator keeps all agent context, file contents, and intermediate test runs in its context window, rapidly consuming context and token quota. With Teams:
1. The **leader** only produces a structured JSON plan (and a concise final review if requested).
2. Each **developer** spends its own isolated provider quota and sees only what it needs to execute its assigned task.
3. Intermediate file changes, logs, and tool calls never re-enter the leader's context window.

## Team templates

The quickest way to build a team: in the panel choose **Teams → New team** and pick a template, or run `a2a-panel teams new <id> --template <template>`. A template fills in the description, the leader's instructions and effort, the members' roles and notes, the parallel limit and leader review. It then picks your accounts:

- The leader is an account of the suggested CLI that does not lead another team yet, so a second team gets a different leader (for example `claude` leads the iOS team and `claude-2` the Android team).
- Each member gets a different signed-in account, preferring the CLI the template suggests. With fewer accounts than members, the remaining roles are merged into the last member.

Everything stays editable before you save.

| Template | Leader (suggested) | Members (roles) |
|---|---|---|
| `web-app` Web app (full stack) | Claude | web-engineer, api-engineer, test-engineer |
| `ios-app` iOS app (SwiftUI) | Claude | mobile-engineer ×2, test-engineer |
| `android-app` Android app (Kotlin, Compose) | Claude | mobile-engineer ×2, test-engineer |
| `flutter-app` Cross-platform app (Flutter) | Codex | mobile-engineer ×2, test-engineer |
| `api-service` Backend API | Claude | api-engineer ×2, test-engineer + security-auditor |
| `bug-fix` Bug fix squad | Claude | bug-triager, a fixer (any engineering role), test-engineer; one step at a time |
| `review-audit` Review and audit | Claude | code-reviewer, security-auditor, web-performance-auditor; read-only |
| `master-coordinator` Master coordinator | Claude | lead-software-engineer, test-engineer, code-reviewer; checks every result and repairs what fails |
| `release-prep` Release preparation | Claude | release-manager, test-engineer, devops-engineer; nothing is published |

Templates are JSON files in `team-templates/`; `npm run check` validates their roles, CLIs and limits. API: `GET /api/team-templates` and `GET /api/team-templates/:id/draft` (a ready-to-save team with your accounts filled in).

## Example: Claude Leads iOS Development with Two Antigravity Developers

Imagine an iOS app project where you want Claude Code to architect and coordinate tasks, while two Antigravity developer accounts do the actual Swift and UI implementation:

```json
{
  "id": "ios-squad",
  "name": "iOS Squad",
  "description": "Native iOS Swift & SwiftUI engineering squad",
  "leader": {
    "account": "claude",
    "model": null,
    "effort": "medium",
    "instructions": "Decompose into standalone SwiftUI and core data tasks."
  },
  "members": [
    { "account": "agy-dev1", "roles": ["mobile-engineer"], "notes": "SwiftUI and view models" },
    { "account": "agy-dev2", "roles": ["test-engineer", "api-engineer"], "notes": "Networking and unit tests" }
  ],
  "workspace": "/Users/developer/projects/MyApp",
  "maxParallel": 2,
  "review": true
}
```

## Plan-First vs. Plan-and-Build

- **Plan-first (`mode: "plan"`)**: The leader generates the task plan and stops at status `planned`. You can inspect the task breakdown, assignees, and dependencies before executing with `a2a-panel teams execute <runId>` or through the web dashboard.
- **Plan-and-build (`mode: "accept-edits"`)**: The leader generates the plan and the scheduler immediately starts executing tasks across available members as dependencies are satisfied.

## When a task fails

A failed task is tried again, up to 3 tries in total (Settings, **Tries per team task**). No try repeats the one before:

| Why it failed | Next try |
|---|---|
| Connection problem, overloaded service | The same member after a pause, in the same conversation |
| Usage limit, signed out | Another member that may do this role and has its own sign-in |
| Check command failed | The same conversation, with the end of the check's output |
| Anything else | None |

When a task cannot be saved, tasks that don't need it still finish, and the run names the exact cause.

With leader review on, the leader can also add tasks that fix what it found, up to 2 rounds (Settings, **Fix rounds after a review**). These tasks run without asking you again, and a2a-panel does not run their check commands itself, because you did not see them in the plan.

## Batches without a leader

If you already know the tasks, your team leader can start up to 12 at once with the tool `a2a_run_batch`. No planning agent is needed, which saves tokens. Tasks can depend on each other and are tried again like team tasks. After a usage limit, a task moves only to another account named in the batch. If a task names no account, any account of the same CLI as your default account can take over.

API: `POST /api/batches` with `workspace`, `tasks` and optionally `title` and `maxParallel`.

## Concurrency and the Same-Folder Warning

- `maxParallel` (1 to 4, default 1): Limits how many developer tasks run concurrently.
- **Same-folder warning**: Tasks that do not have `depends_on` relationships can run simultaneously in the same workspace directory. To prevent conflicting edits to the same files, assign developers separate files or chain dependent tasks using `depends_on`.

## Leader Review

When `review: true` is enabled and at least one task completes, the leader runs a review step upon task completion. The leader inspects `git status` and `git diff --stat` (max 2000 characters) and returns a verdict (`Verdict: ACCEPTED` or `Verdict: REVISION NEEDED`) with up to 10 findings.

## CLI Team Commands

```bash
a2a-panel teams                                   # list configured developer teams
a2a-panel teams show ios-squad                    # inspect team configuration
a2a-panel teams new ios-squad --file team.json    # create team from JSON file
a2a-panel teams templates                         # list team templates
a2a-panel teams new ios --template ios-app        # create a team from a template, accounts picked for you
a2a-panel teams delete ios-squad                  # delete team
a2a-panel teams run ios-squad "Add dark mode"     # run team (foreground progress tracking)
a2a-panel teams run ios-squad "Add dark mode" --plan # plan only
a2a-panel teams runs                              # list recent team runs
a2a-panel teams execute <runId>                   # execute a planned run
```

## MCP Tools for Claude Code

When connected via MCP, Claude Code can inspect and drive teams using:
- `a2a_list_teams()`: List configured teams, their leaders, and member roles.
- `a2a_run_team(team, goal, workspace_path, mode, is_async)`: Start a team run (returns a compact summary to save tokens).
- `a2a_get_team_run(run_id)`: Check plan progress, task statuses, token counts, and review results.
- `a2a_cancel_team_run(run_id)`: Cancel an active team run and its running developer tasks.

## Screenshots

**Teams.** Each team has a leader account with its own instructions and member accounts with roles. Here Claude leads the iOS team and Codex leads the Android team.

![Teams page](screenshots/21-teams.png)

**A plan waiting for approval.** In plan-first mode the Claude leader read the workspace and split the goal into three tasks for two accounts, with dependencies. Nothing is built until you press "Build this plan".

![Team run with a plan](screenshots/22-team-run.png)

[Back to the README](../README.md)
