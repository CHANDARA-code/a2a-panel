# Research for 0.7: live sessions, remote control and session teamwork

Date: 2026-12-28. Status: research and design, written before any 0.7 code.

**Goal for 0.7**

1. a2a-panel keeps many terminal sessions running, similar to [Rex](https://www.superlogical.com/rex/docs/what-is-rex).
2. You control those sessions, on this computer and on your other computers, from Telegram.
3. Sessions know about each other: they can read each other's context and hand each other work.

## Summary

- **It is feasible without giving up "no runtime dependencies".** Python or the `script` tool, one of which is normally already on macOS and Linux, can host a real terminal for Node.js. Both worked on macOS here.
- **Session teamwork works in practice.** A real Claude Code session, driven from outside, reported when it started, worked and finished. It accepted a task labelled as coming from another session and returned the answer in 1.4 seconds.
- **One Telegram bot can cover all your computers.** The panel's computer opens sessions on the others over SSH, with the keys you already use. Nothing has to be opened to the internet.
- **The main risk is security, not technology.** A terminal in Telegram means that whoever controls your Telegram account controls your computers. It should be off by default and need a second code to unlock.
- **Windows cannot host sessions in 0.7.** It needs a native component. A Windows computer can still be reached over SSH.

## What Rex is

Rex is a terminal app plus a server that keeps the terminals running. Close the app, and the work continues; open it on another device, and everything is where you left it.

| Rex idea | How Rex does it | Useful for a2a-panel? |
|---|---|---|
| Sessions outlive the app | A separate server owns the terminals | Yes, this is the base for everything else |
| "Who needs me?" | Programs report `idle`, `working`, `blocked`, `done` or `error` with an escape sequence ([OSC 7501](https://www.superlogical.com/rex/docs/build/program-status)) | Yes, and it is an open protocol, so we can read it too |
| Restore after a reboot | Programs report how to resume them ([OSC 7577](https://www.superlogical.com/rex/docs/build/program-resume)); Rex runs only commands that a trust rule allows | Partly: we know how to resume our three agents without it |
| Agents can use it | A CLI (`rex send`, `capture`, `wait`, `split`) plus a skill for Claude Code, Codex and Antigravity | Yes, through the MCP server a2a-panel already has, plus the CLI |
| An agent knows where it is | Each terminal gets `REX_BLOCK` and `REX_SERVER` | Yes, same method |
| Other computers | SSH (recommended), Tailscale, or plain HTTP | Yes, SSH |
| Phone access | An iPhone and iPad app | We use Telegram, which also covers Android |

Two limits matter to us:

- **Rex cannot be built in.** It is free, but [its source is closed](https://flaviocopes.com/rex/). We can follow its open protocols and ideas, not include its code.
- **Rex has no user check of its own yet.** Its docs say that "[a connection to a server can do anything that server can](https://www.superlogical.com/rex/docs/linux/remote-access)" and recommend SSH until that changes. We should not copy an open network port.

## What already exists for Telegram

| | Agents | Session teamwork | Several computers | Needs |
|---|---|---|---|---|
| [CCGram](https://github.com/alexei-led/ccgram) (MIT) | Claude Code, Codex, Gemini, Pi, shell | Not found in its guides | Not described; it controls the computer it runs on | Python 3.14 and tmux or similar |
| [Claude Code channels](https://code.claude.com/docs/en/channels) | Claude Code only | No | No | Bun, research preview |
| [Claude Code Remote Control](https://code.claude.com/docs/en/remote-control) | Claude Code only | No | Yes, in the Claude app | Paid Claude plan |
| a2a-panel 0.6 | Claude Code, Codex, Antigravity, several accounts | Team runs only | No | Node.js |
| **a2a-panel 0.7 (proposed)** | The same, plus shell | **Yes** | **Yes, over SSH** | Node.js |

Worth copying from CCGram: one Telegram topic per session, so each chat thread is one terminal.

What makes 0.7 different is the combination: several accounts and agents, sessions that work together, and one bot for all computers.

## What Telegram allows

| Fact | Effect on the design |
|---|---|
| Bots can create topics in a private chat ([Bot API 9.4](https://core.telegram.org/bots/api-changelog)) and switch topic mode on themselves with `setMySettings` ([10.5](https://core.telegram.org/bots/api-changelog), November 2026) | One topic per session without extra setup in BotFather |
| Private-chat topics [stopped working for some hours](https://github.com/tdlib/telegram-bot-api/issues/847) on 8 May 2026 | Everything must also work without topics |
| [About 1 message per second](https://core.telegram.org/bots/faq) in one chat, 20 per minute in a group | Edit one "live screen" message instead of sending new ones |
| Bots can download files up to [20 MB](https://core.telegram.org/bots/api#getfile) and send up to [50 MB](https://core.telegram.org/bots/api#senddocument) | File transfer works, with these limits |
| Only one program can read a bot's messages at a time | One bot cannot be shared by several panels, which is why other computers go through SSH |
| Chats with bots are not end-to-end encrypted | Terminal text passes through Telegram's servers, so it needs a clear warning |

## What I tested

All on macOS 26.4 with Node.js 26, on 2026-12-28.

| Question | Result |
|---|---|
| Can Python host a terminal for Node.js? | Yes: size changes, Ctrl-C, exit codes and Khmer text or emoji are all correct; 10 MB in 0.5 s |
| Can the system's `script` tool do it? | Yes, with two small workarounds; 10 MB in 0.6 s |
| Can `expect`? | It damaged Khmer text and emoji, so it is rejected |
| Can Node.js read the screen of a full-screen app? | Yes, with `@xterm/headless` (MIT, 183 KB, no dependencies); 10 MB in 0.2 s |
| Can we see a Claude Code session's status? | Yes, through hooks passed for that session only; your own settings are not changed |
| Can we hand it a task and get the answer? | Yes; the finish signal contains the reply text, so no screen reading is needed |
| Is it safe to press Enter for the user? | **No.** Claude Code's "Do you trust this folder?" starts on "No, exit". Pressing Enter ended the session |

Tested later, while building it, on the same day and Mac:

| Question | Result |
|---|---|
| Can two Claude Code sessions work together? | Yes: one asked the other, got the answer and reported it, in 7 seconds |
| Does Antigravity work? | Yes. It reports its own status through OSC 7501, so no estimate is needed |
| Does Codex work? | It starts and gets the text. No real answer yet: the Codex sign-in on this Mac has expired |
| Do SSH sessions work? | Yes, against a private SSH server on the same Mac: folder, Khmer text, size changes, a dropped connection, resume, and Claude Code |
| Do sessions survive a panel restart? | Yes, and an open page reconnects by itself |
| Can text answer a question by accident? | It could: a message was typed into the folder question of Codex. Messages are now refused while a question is open |

Not tested yet: a real Telegram bot. The Telegram part was tested against a stand-in for Telegram's servers.

## Proposed design

```
 Telegram (phone)          Web panel              Claude Code, Codex, Antigravity
        │                      │                              │
        └──────────► a2a-panel server ◄──── MCP tools and CLI ┘
                               │  private local socket
                         session host  (keeps running when the panel restarts or updates)
              ┌────────────────┼─────────────────┬────────────────┐
         claude "api"     codex "tests"     shell "logs"     ssh "build-box"
```

### 1. Session host

A small background process owns all terminals, separate from the panel server. Restarting or updating the panel does not stop your sessions.

- Session types: shell, Claude Code, Codex, Antigravity. Each agent session can use any account in the panel.
- Each session runs on this computer or on a saved SSH computer.
- After a reboot, sessions are listed as stopped with a **Resume** button. Agents continue the same conversation (`claude --resume`, `codex resume`, `agy --conversation`); shells open in the same folder. Nothing restarts by itself.

### 2. Status

Every session shows one state: starting, working, **waiting for you**, idle, finished or failed.

| Agent | Source of the status |
|---|---|
| Claude Code | Hooks for that session |
| Codex | Its `notify` command, which needs no extra approval; its hooks must be [trusted by hand](https://developers.openai.com/codex/hooks) first |
| Antigravity | It sends OSC 7501 by itself |
| Any program | OSC 7501, when the program sends it |

### 3. Session teamwork

New MCP tools, with matching CLI commands (`a2a-panel session …`):

| Tool | What it does |
|---|---|
| `a2a_session_list` | Shows the other sessions: name, agent, folder, goal, status |
| `a2a_session_read` | Reads another session's latest answer or screen |
| `a2a_session_send` | Hands a task to another session and can wait for the answer |
| `a2a_session_start` | Starts a new session |
| `a2a_session_note` | Adds to notes shared by all sessions in the same project |

Rules that keep this under control:

- A task waits until the other session is idle; it never interrupts typing.
- Every task shows which session sent it.
- A chain of tasks stops after 3 steps, so two agents cannot keep each other busy forever.
- Agents cannot type into shell or SSH sessions unless you allow it for that session.

### 4. Telegram

| You send | Result |
|---|---|
| `/sessions` | All sessions and which ones wait for you |
| `/new claude api ~/code/api` | Starts a session, with its own topic |
| `/new shell logs @build-box` | Starts a shell on another computer |
| Text in a session's topic | Goes to that session |
| `/screen` | Live screen with buttons: Enter, Esc, arrows, Ctrl-C, Stop |
| `/get <file>`, or send a file | Copies a file from or to the session's folder |
| `/unlock <code>`, `/lock` | Opens or closes terminal control |

You also get a message when a session finishes or needs you. Without topics, `/use <name>` chooses the session.

### 5. Web panel

A **Sessions** page with a list, live terminals and a "waiting for you" filter, plus settings for SSH computers and Telegram terminal control.

## Security

| Risk | Protection in 0.7 |
|---|---|
| Someone takes over your Telegram account | Terminal control needs a 6-digit code from an authenticator app, and locks again after 30 minutes without use |
| Code guessing | 5 wrong codes block unlocking for 15 minutes, then 1, 4 and 24 hours, and send a warning |
| A button under an old screen | It presses nothing and shows the current screen first |
| Feature on by accident | Off by default; it can only be turned on in the panel on the computer itself |
| Passwords or keys shown in Telegram | Known key formats are hidden before sending. This cannot catch everything |
| An agent reads a malicious file and passes orders on | Sender labels, the 3-step limit, no access to shells by default |
| No trace of what happened | A local log of every start, stop, unlock and remote input, without the typed text |
| Other computers | Your existing SSH keys only; no passwords stored, no new open ports |

This protects against a stolen Telegram account. It does not protect against someone who already controls your computer.

## Not in 0.7

- Hosting sessions on Windows. It needs [ConPTY](https://github.com/microsoft/node-pty) through a native package; `node-pty` alone is 64 MB unpacked.
- Split panes, scripting in Lua, mouse control of the desktop, or an app of our own.
- Several panels sharing one bot.

## Build order

1. Session host, with tests for macOS and Linux.
2. Agent sessions, status and resume.
3. Session teamwork: MCP tools and CLI.
4. Sessions page in the panel.
5. Telegram control with the unlock code.
6. SSH computers.
7. Security review, live test with a real bot, documentation.
8. Release **0.7.0-rc.1** under npm's `next` tag, then the final 0.7.0.

**About the release:** 0.6.0 was never published as a final version, so `latest` is still 0.5.2. The final 0.7.0 will therefore bring people all of 0.6 as well. The Windows test failure seen on `main` on 2026-12-28 should be explained before that.

## Choices to confirm

I will build with these defaults unless you say otherwise:

| Choice | Default | Alternative |
|---|---|---|
| Unlock code for terminals in Telegram | On, cannot be turned off | Optional |
| Other computers | SSH from the panel's computer | A panel and a bot on each computer |
| Agents typing into shell sessions | Not allowed unless you turn it on | Always allowed |
| First release | 0.7.0-rc.1 on `next` | 0.7.0 on `latest` directly |

## Sources

- Rex docs: [What's Rex](https://www.superlogical.com/rex/docs/what-is-rex), [Agents](https://www.superlogical.com/rex/docs/automate/agent-skill), [CLI](https://www.superlogical.com/rex/docs/automate/cli), [Session Restore](https://www.superlogical.com/rex/docs/features/session-restore), [Remote Access](https://www.superlogical.com/rex/docs/linux/remote-access), [Program Status Protocol](https://www.superlogical.com/rex/docs/build/program-status), [Program Resume Protocol](https://www.superlogical.com/rex/docs/build/program-resume)
- Rex reviews: [Flavio Copes](https://flaviocopes.com/rex/), [Kunal Ganglani](https://www.kunalganglani.com/blog/rex-terminal-ai-agent-multiplexer)
- Telegram: [Bot API](https://core.telegram.org/bots/api), [changelog](https://core.telegram.org/bots/api-changelog), [bot FAQ](https://core.telegram.org/bots/faq), [topic failure report](https://github.com/tdlib/telegram-bot-api/issues/847)
- Similar tools: [CCGram](https://github.com/alexei-led/ccgram), [Claude Code channels](https://code.claude.com/docs/en/channels), [Claude Code Remote Control](https://code.claude.com/docs/en/remote-control)
- Codex: [hooks](https://developers.openai.com/codex/hooks)
- Terminal libraries: [xterm.js](https://github.com/xtermjs/xterm.js), [node-pty](https://github.com/microsoft/node-pty)
