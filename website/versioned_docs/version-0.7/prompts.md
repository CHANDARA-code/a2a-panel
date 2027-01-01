# Prompts you can copy

Paste one into Claude Code (or any program that uses the a2a-panel MCP server) in your project and replace the parts in `<...>`. For a long list of work in a file, see [long-running orchestration](#long-running-orchestration) below.

What makes a task work well:

- **The agent sees only its task text.** Give it the goal, the files, your rules and what "done" means.
- **One task, one set of files.** Agents share your folder, so two of them should never edit the same file at the same time.
- **Add a check.** With a `verification_command`, a2a-panel runs your test or build command itself after the agent says it is done.
- **Use `plan` mode for questions and reviews**, so nothing is changed.

## Start here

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

## Build

### 2. Plan first, build after my OK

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

### 3. One feature: API, page and tests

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

### 4. A screen for phone and desktop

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

## Fix

### 5. Find and fix a bug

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

### 6. Make the failing tests pass

```text
The command "<test command>" fails. Make it pass without weakening the tests.

1. Run it once and group the failures by cause.
2. Give each group to its own agent with a2a_run_batch, with the exact error text, the
   files and the command that runs only those tests as verification_command.
3. Rules: fix the code, not the test, unless the test is clearly wrong. Then explain
   why. No skipped tests, no longer time limits, no deleted checks.
4. Run the full command again at the end and show me the result.
```

### 7. Clean up code without changing what it does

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

### 8. Update dependencies

```text
Update the outdated packages in this project.

1. List them in a table: package, now, newest, breaking changes that affect our code.
2. Update small and safe ones together. Give every major update its own task, one after
   the other, because they share the lock file.
3. verification_command for each: "<install, build and test command>". If one cannot
   be updated, go back to the old version and tell me why.
4. Don't add packages. Don't commit.
```

## Check

### 9. Review my changes before I commit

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

### 10. Security check

```text
Let the security-auditor check <folder or feature> with mode "plan".
Look at: sign-in and access rights, input from users, secrets in the code or logs,
file paths and commands built from input, and outdated packages.

For each problem I need: how an attacker would use it, how bad it is, file and line,
and the smallest fix. Check the serious ones yourself. Ask me before you let anyone
fix something. Never print a secret, name only the file.
```

### 11. Add tests where they matter

```text
Find the code in <folder> that would hurt most if it broke and has no tests.

1. Show me the 5 to 8 most important gaps in a table.
2. Give each gap to a test-engineer with a2a_run_batch, one test file per task.
3. Every test must fail when the code is broken on purpose. The agent tries that once,
   puts the code back and reports it.
4. Tests must not need the internet, real accounts or a fixed order.
```

### 12. Make it faster

```text
<page, command or endpoint> is slow: <what you see>.

1. Let the web-performance-auditor (or api-engineer for a server) measure first and
   change nothing: numbers, how they were measured, and the 3 biggest causes.
2. Fix one cause at a time, in the order of the biggest gain. Measure again after each
   fix in the same way.
3. Undo a change that brings nothing. Show me a table: before, after, what changed.
```

## Understand

### 13. Explain a project I don't know

```text
I am new to this project. Start these at the same time with
a2a_dispatch_to_antigravity, is_async=true and mode "plan":
- solution-architect: the main parts and how a request goes through them
- devops-engineer: how to install, start, test and release it
- code-reviewer: the 5 places where a beginner breaks something

Put the answers together on one page with file paths. Try the install and test
commands yourself and correct what does not work. Mark what you are not sure about.
```

### 14. Make the docs match the code

```text
Compare <README or docs folder> with the code.

1. Let a code-reviewer list every wrong or missing statement with mode "plan":
   commands, options, defaults, file names, screenshots.
2. Check the list, then let one agent correct the docs. Short sentences, no new claims.
3. Every command in the docs must have been run once. Tell me which ones could not
   be tried.
```

### 15. Get a second opinion

```text
Question: <a decision, for example "SQLite or Postgres for this app?">

Ask two accounts of different companies (see a2a_list_accounts), at the same time and
with mode "plan". Give both the same text: the question, our situation, and the files
to read. Don't tell them that another agent is asked.

Then show me where they agree, where they disagree, who has the better reasons in our
code, and your own recommendation in one sentence.
```

## Save and control

### 16. Save my Claude quota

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

### 17. Work while I am away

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

### 18. Prepare a release, publish nothing

```text
Prepare version <x.y.z>.

Let the release-manager check: version numbers in all files, changelog from the
commits since the last tag, the full tests, the build, and what is inside the package.
Give any fix to the right engineer.

Do not tag, push or publish. Give me the exact commands to publish, what cannot be
undone, and a list of what was not checked.
```

### 19. Set up a2a-panel for me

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

## Long-running orchestration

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
