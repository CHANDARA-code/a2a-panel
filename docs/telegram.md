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

You also get a message when a task finishes (with a Log button), when a team plan is ready (with Build and Cancel), and when a team run ends. Tasks that belong to a team run are reported once, with the run, so six parallel agents don't send six messages.

**Your team leader listens too.** Claude Code (after `a2a-panel init`) and any other MCP client that runs `a2a-panel mcp`, Antigravity included, get two tools:

- `a2a_notify_user(text, choices)` sends you a message; `choices` adds up to six answer buttons.
- `a2a_wait_for_user(timeout_seconds)` waits for your next message, `/do` text or button tap and returns it.

Tell your leader, for example: "When you finish a step or need a decision, message me with a2a_notify_user and wait for my answer with a2a_wait_for_user." Messages sent while no leader is waiting are kept (up to 50) until one asks. Both tools talk to the running server, so the server must be running (`a2a-panel server start` or start at login).

The bot token is kept in `settings.json` in the data folder (mode 0600) and is never sent back by the API. You can also set every option as an environment variable (`A2A_TELEGRAM_ENABLED`, `A2A_TELEGRAM_BOT_TOKEN`, `A2A_TELEGRAM_CHAT_ID`, `A2A_TELEGRAM_ALLOWED_USER_IDS`, `A2A_TELEGRAM_ALLOW_RUN`, `A2A_TELEGRAM_WORKSPACE`, `A2A_TELEGRAM_NOTIFY_TASKS`, `A2A_TELEGRAM_NOTIFY_RUNS`).

[Back to the README](../README.md)
