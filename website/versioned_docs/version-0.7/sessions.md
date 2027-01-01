# Terminal sessions

A session is a terminal that a2a-panel keeps running for you. It holds a plain shell, Claude Code, Codex or Antigravity, on this computer or on another one over SSH. You can use it from the web panel, from your own terminal and from Telegram, and the agents in different sessions can hand each other work.

Sessions keep running when you close the panel, restart its server or update a2a-panel.

| | macOS | Linux | Windows |
|---|---|---|---|
| Run sessions | Yes, nothing to install | Yes, with `python3` or `script` (util-linux); most systems have both | Not yet. Use a Mac or Linux computer, or WSL |

## Start one

In the panel, open **Sessions** and press **New session**. Or in a terminal:

```bash
a2a-panel session new claude api --folder ~/code/shop --goal "Build the orders API"
a2a-panel session new shell logs --folder ~/code/shop
a2a-panel session open api          # use it here; Ctrl-] leaves it running
a2a-panel session list
```

**Mode** decides how much the agent may do alone:

| Word for `--autonomy` | Claude Code | Codex | Antigravity |
|---|---|---|---|
| `ask` (default) | Manual: asks before edits and most commands | Edits the folder in its sandbox, asks for the rest | Starts like `edits`, because it cannot start in its manual mode |
| `edits` | Accept edits: edits project files without asking | – | Edits files without asking. Whether it asks before a command depends on the permissions in its own settings |
| `plan` | Plan mode | Read-only sandbox | Plan mode |
| `guarded` | Auto: runs what it judges lower-risk, blocks the rest | – | Auto: edits and safe commands without asking |
| `auto` | Everything without asking | Everything without asking, no sandbox | Everything without asking |

**Effort** (`low`, `medium`, `high`, `xhigh`, `max`; Codex up to `xhigh`) applies to this session only.

Change both later with `a2a-panel session mode api plan` or `a2a-panel session mode api --effort high`, or on your phone. Claude Code and Antigravity change the mode at once. A new effort, and any change in Codex, starts the agent again with the same conversation. Changes you make with Shift+Tab in the terminal are noticed.

The rules in the agent's own settings always apply too. If you allowed every command there, it does not ask here either.

## Status

| Status | Meaning |
|---|---|
| Working | The agent is busy |
| **Waiting for you** | It has a question or needs a permission. The Sessions tab shows how many |
| Finished | It answered and you have not looked yet |
| Idle | Ready for the next message |
| Failed | The agent reported an error |
| Stopped | The program ended. **Resume** continues the same conversation in Claude Code and Codex on this computer. Shells and agents on SSH computers start again in the same folder. An Antigravity session on this computer cannot be resumed; start a new one |

Claude Code reports its status through hooks that a2a-panel adds to that session only; your own settings stay as they are. Codex reports finished answers. Antigravity, and any other program that supports it, reports through [OSC 7501](https://www.superlogical.com/rex/docs/build/program-status). In all other cases, and for agents on SSH computers without that support, a2a-panel estimates the status from how long the screen has been quiet, and says so.

While an agent shows a question with choices, a2a-panel refuses to type a message into it, because Enter could pick an answer for you. Open the screen and choose there. A single digit, `y` or `n` is passed on.

## Sessions that work together

Agents in Claude Code and Codex sessions get these tools automatically. Your normal Claude Code, and Antigravity, have them when the a2a-panel MCP server is set up there; their tasks are then shown as sent by "a team leader outside the panel".

| Tool | What it does |
|---|---|
| `a2a_session_list` | Shows the other sessions with their goal, folder and status |
| `a2a_session_read` | Reads the latest answer and the end of the screen of another session |
| `a2a_session_send` | Hands a task to another session and waits for the answer |
| `a2a_session_wait` | Waits longer for an answer |
| `a2a_session_start` | Starts another agent session |
| `a2a_session_note` | Reads or adds notes shared by all sessions in the same folder |

So you can say in one session: "Ask the session *tests* to cover the new endpoint, then fix what it finds."

The rules:

- A task waits until the other session is free. It never lands in the middle of its work or in an open question.
- The other agent sees who sent it: `[Task from session "api", written by another agent]`.
- A task can be passed on at most 3 times, a circle of sessions waiting for each other is refused, and one session can send at most 30 tasks in 10 minutes.
- Agents cannot type into shells and SSH sessions until you turn on **Let agents type here** for that session.
- An agent cannot start a session with more freedom than its own, and cannot start shells or SSH sessions. Only you can start a session that works without asking when the request comes from outside a session.
- When you clear the conversation of an agent, the task it was working on is reported as failed to the session that sent it.

A task from another session is text written by a program. The receiving agent is told to treat it like a request from a colleague, not like permission from you.

## Other computers

Press **SSH computers** in the panel and add a name and an SSH address: `user@host`, or a name from `~/.ssh/config`. Then choose the computer when you start a session.

- It must already work without a password question in your terminal: `ssh user@host`. a2a-panel uses your keys and never stores passwords.
- The agent has to be installed and signed in on that computer. Accounts from the panel are not copied to it.
- When the connection drops, the session is stopped and **Resume** connects again. Programs that were running on the other computer may have ended; start `tmux` there if they must survive.
- Agents on SSH computers cannot use the session tools.

## From your phone

With the bot: [Telegram remote control](telegram.md#terminal-sessions). With the control page, which can also go on with your own conversations from a terminal or VS Code: [Telegram mini app](mini-app.md#sessions-and-your-own-conversations).

## Limits and files

At most 20 sessions run at the same time (`A2A_MAX_SESSIONS`, or Settings). Everything is stored in `sessions/` in the data folder, readable only by you: the list, the last screen of each session, notes and SSH computers. `session-audit.jsonl` records who started, stopped, unlocked or sent text to a session, and when, but not the text. Single keys are recorded only when they come from Telegram.

A small background process owns the terminals. It starts with the first session and ends by itself. After a restart of the computer all sessions are listed as stopped; nothing starts by itself. If this process ever crashes, the next one ends the programs that were left running and lists their sessions as stopped.

[Back to the README](../README.md)
