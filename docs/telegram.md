# Telegram remote control

Use a Telegram bot of your own to follow and steer a2a-panel from your phone. a2a-panel asks Telegram for new messages itself (long polling), so no port is opened on your computer and nothing has to be reachable from the internet.

**Set it up** in the panel under Settings (the gear button), Telegram remote control. The page walks you through it:

1. In Telegram, open [@BotFather](https://t.me/BotFather), send `/newbot`, pick a name and a username ending in `bot`, and paste the token it gives you.
2. Open your new bot and press Start (for a group: add the bot and send a message there). Press **Find my chat**: the panel lists the chats that wrote to the bot, with their ids and the people in them. Pick yours.
3. Choose who may control it: the allowed user ids are filled in from that chat (a group chat needs them; a private chat works without). Starting work from Telegram (`/run`, `/team`, the Build button) stays off until you turn it on, and `/run` needs a workspace. Messages for your team leader are delivered either way.
4. Turn it on, save, and press **Send test message**.

![Telegram remote control in Settings](screenshots/24-settings-telegram.png)

The bot only listens to that one chat, ignores other people and other bots, and ignores commands older than 10 minutes (sent while the server was down). If the bot already sends its updates to a webhook, a2a-panel says so and does not take it over; use a separate bot.

**Commands**

| Command | What it does |
|---|---|
| `/status` | Version, uptime, agents running against the limit, team runs, signed-in accounts, leader inbox |
| `/tasks`, `/task <id>` | Latest tasks; one task with the end of its log |
| `/runs`, `/teams` | Latest team runs; your teams |
| `/run <role>[@account] <prompt>` | Start one agent in the configured workspace (needs "Allow starting work") |
| `/team <team id> <goal>` | Plan a team run; the plan arrives with **Build** and **Cancel** buttons |
| `/cancel <task or run id>` | Stop a task or a team run |
| `/usage` | Tokens per account today, with budget use |
| `/do <text>` or any text | A message for your team leader |
| `/app` | Opens the [control page](mini-app.md), once it is set up |

You also get a message when a task finishes (with a Log button), when a team plan is ready (with Build and Cancel), and when a team run ends. Tasks that belong to a team run are reported once, with the run, so six parallel agents don't send six messages.

**Your team leader listens too.** Claude Code (after `a2a-panel init`) and any other MCP client that runs `a2a-panel mcp`, Antigravity included, get three tools:

- `a2a_notify_user(text, choices)` sends you a message; `choices` adds up to six answer buttons.
- `a2a_wait_for_user(timeout_seconds)` waits for your next message, `/do` text or button tap and returns it.
- `a2a_request_approval(title, details, risk)` asks you to approve or reject one risky step, with buttons, and waits for the decision.

Tell your leader, for example: "When you finish a step or need a decision, message me with a2a_notify_user and wait for my answer with a2a_wait_for_user." Messages sent while no leader is waiting are kept (up to 50) until one asks. All three talk to the running server, so the server must be running (`a2a-panel server start` or start at login).

## Control page

The [mini app](mini-app.md) opens inside Telegram and shows your agents, logs, requests that wait for you and your terminal sessions. It needs a Cloudflare tunnel or [your own server](own-server.md) and is off until you turn it on.

## Terminal sessions

You can also use your [terminal sessions](sessions.md) from Telegram: shells and agents on this computer and on your SSH computers. This is off until you turn it on.

> **Whoever has your Telegram account and your unlock code can run any command on these computers.** Terminal text passes through Telegram's servers and is not end-to-end encrypted. Use a private chat, not a group.

**Set it up** in the panel on the computer itself, under Settings, Telegram remote control:

1. Press **Set up unlock code** and add the key to an authenticator app such as Google Authenticator, 1Password or Apple Passwords. Use an app that needs your fingerprint or a PIN, and do not send the key through Telegram.
2. Type the 6-digit code the app shows.
3. Turn on **Control terminals from Telegram** and save.

Then send `/unlock 123456` with the current code to your bot. The bot deletes that message. Control closes again after 30 minutes without use, or with `/lock`.

| You send | What happens |
|---|---|
| `/sessions` | Lists the sessions and shows which ones wait for you. Works while locked |
| `/new claude api ~/code/api` | Starts a session. The types are `shell`, `claude`, `codex` and `agy` |
| `/new shell logs @build-box` | Starts it on the SSH computer `build-box` |
| `/new claude api plan account=claude-2` | A mode (`plan`, `ask`, `edits`, `guarded` or `auto`, see [sessions.md](sessions.md#start-one)), and a certain account |
| Text in the topic of a session | Goes to that session |
| `/use api` | Without topics: your messages go to that session. `/use off` stops that |
| `/screen` | The live screen with buttons for Enter, Esc, arrows, Tab, Ctrl-C, 1, 2, 3, y and n. It follows the session for 2 minutes after your last tap |
| `/get report.pdf` | Sends you a file from the session folder, up to 50 MB |
| A file or a photo | Is saved in the session folder, up to 20 MB. A caption is sent to the agent with the file name |
| `/end`, `/resume api` | Stops or continues a session |

Every session gets its own topic when your chat has topics. a2a-panel asks Telegram to turn them on for a private chat; if that does not work, use `/use`.

You get a message when a session finishes, fails or waits for you. While terminals are locked, it contains only the name and the status.

What protects you:

- 5 wrong codes block unlocking for 15 minutes, then for 1, 4 and 24 hours. A code works only once.
- A button under an old screen presses nothing. It shows the current screen first, so you never answer a question you have not seen. Enter, y, n and the digits are also refused when a new question or a new line in a shell appeared since your screen was updated.
- Text in the topic of a deleted session goes nowhere, and a name that two open sessions share is refused. Text outside the topics goes to your team leader, unless you chose a session with `/use`.
- A message that arrives more than 2 minutes late, for example because the computer was asleep, is not typed.
- Known kinds of keys and passwords are hidden before text is sent. This cannot catch everything, so do not print secrets in a session you watch from Telegram.
- Lost your phone? Press **Lock now** or **Remove code** in the panel, and end the Telegram sessions you do not know.

The bot token is kept in `settings.json` in the data folder (mode 0600) and is never sent back by the API. You can also set every option as an environment variable (`A2A_TELEGRAM_ENABLED`, `A2A_TELEGRAM_BOT_TOKEN`, `A2A_TELEGRAM_CHAT_ID`, `A2A_TELEGRAM_ALLOWED_USER_IDS`, `A2A_TELEGRAM_ALLOW_RUN`, `A2A_TELEGRAM_WORKSPACE`, `A2A_TELEGRAM_NOTIFY_TASKS`, `A2A_TELEGRAM_NOTIFY_RUNS`, `A2A_TELEGRAM_NOTIFY_SESSIONS`, `A2A_TELEGRAM_NOTIFY_ACCOUNTS`, `A2A_TELEGRAM_TERMINALS`, `A2A_TELEGRAM_UNLOCK_MINUTES`). The unlock key is in `remote-lock.json` (mode 0600).

[Back to the README](../README.md)
