# Quick start

From nothing to a finished task, in six steps.

## 1. Install

```bash
npm install -g a2a-panel
```

Homebrew, Scoop, Docker and the desktop app: [Install](install.md).

## 2. Check your computer

```bash
a2a-panel doctor
```

It looks at Node.js, the agent programs, your sign-ins, git and Claude Code, and says what is missing and how to fix it.

## 3. Connect Claude Code

```bash
a2a-panel init
```

Then restart Claude Code, or run `/mcp` in it. `a2a-panel` is in the list when it worked.

## 4. Open the panel

```bash
a2a-panel server start
a2a-panel dashboard
```

The panel is at `http://127.0.0.1:5188/dashboard`. To start the server at every login: `a2a-panel autostart enable`.

## 5. Give away the first task

Open Claude Code in a project with git, and start with something that changes nothing:

```text
Use a2a-panel: let a code-reviewer look at this project in plan mode and name the
three biggest problems, with file and line. Change nothing.
```

The task appears in the panel at once, with its log. When it is done, Claude reads the short result and answers you.

You can also start it without Claude:

```bash
a2a-panel run code-reviewer "Name the three biggest problems in this project" --mode plan
```

## 6. Let a team work

```text
Build <your feature>. Split it into small tasks and hand them out with a2a-panel, at
most 3 at the same time. Every task gets its own files and a test command. Then check
the changes and run all tests yourself.
```

## Next

- [Prompts you can copy](prompts.md): 19 starting points for features, bugs, reviews and releases
- [Accounts](accounts.md): add more sign-ins, so work continues when one reaches its limit
- [Telegram mini app](mini-app.md): watch and approve from your phone
- [Security, limits and verification](limits-and-safety.md): what agents may do, and how to limit it
