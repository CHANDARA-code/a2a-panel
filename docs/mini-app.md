# Telegram mini app

A control page for your agents that opens inside Telegram: see what runs, read logs, start work, answer requests. It reaches your computer through a Cloudflare tunnel or [your own server](own-server.md), so no port is opened on your computer or router.

```
your phone ── Telegram ── Cloudflare or your own server ── mini app gateway (this computer)
```

## Set it up

1. Connect your bot first: see [telegram.md](telegram.md).
2. Install `cloudflared`, the program that opens the tunnel. With [your own server](own-server.md) you don't need it:

   | System | Command |
   |---|---|
   | macOS | `brew install cloudflared` |
   | Windows | `winget install Cloudflare.cloudflared` |
   | Linux | [Download from Cloudflare](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/) |

3. In the panel open Settings, **Telegram mini app**, turn it on and save. When the status says that the page is online, open your bot and press **Control** next to the message field, or send `/app`.

If your bot works in a group, add your Telegram user id under **Allowed user ids**, and open a private chat with the bot once and press Start. Telegram opens a control page only from a private chat.

### Let an AI help you

In the panel under Settings, press **Copy setup text** in the card **Set up Telegram and the mini app with an AI** and paste it into Claude Code, Codex or Antigravity. It lists every step, marks what is already done on this computer, and contains no tokens, ids or addresses.

### Three ways to reach your computer

| | Temporary address | Your own address | Your own server |
|---|---|---|---|
| Needs | Nothing | A free Cloudflare account and a domain there | A small server with Docker, and a hostname |
| Uses Cloudflare | Yes | Yes | No |
| Address | New at every start. The button in the bot is updated for you | Always the same | Always the same |
| Reliability | For trying. Cloudflare promises nothing, and sometimes an address never becomes reachable. The panel then asks for another one | For daily use | For daily use, as reliable as your server |
| Guide | Nothing to do | Below | [Your own server](own-server.md) |

For your own address at Cloudflare:

1. In the Cloudflare dashboard open Networks, Tunnels and create a tunnel. Copy its token, the long text after `--token`.
2. Add a public hostname, for example `panel.example.com`, with the service `http://localhost:5189`.
3. Enter the hostname and the token in the panel and save.

Send only this port to a tunnel, never the panel's own port 5188. The panel is made for this computer only and refuses requests from other addresses.

## What you can do

| Page | What it shows |
|---|---|
| Overview | Running agents and team runs, the latest finished ones, logs |
| Approvals | Requests that wait for you, and what was decided |
| New | Start one agent, let a team plan, or write to your team leader |
| Sessions | Your terminal sessions, and your own Claude Code, Codex and Antigravity conversations, after you entered the code from your authenticator app. See [below](#sessions-and-your-own-conversations) |
| Usage | Tokens, plan limits and budgets per account, the account closest to its limit first |

Changes appear by themselves, without reloading.

## Sessions and your own conversations

Turn on **Control terminals from Telegram** under Settings and enter the 6-digit code from your authenticator app. See [telegram.md](telegram.md#terminal-sessions).

| You can | Claude Code | Codex | Antigravity |
|---|---|---|---|
| Start a session, read it live, write, interrupt, stop, start it again, rename and delete it | Yes | Yes | Yes, but a stopped one starts again only if it was a continued conversation |
| Change the mode while it runs | Yes, at once | Yes, it restarts and keeps its conversation | Yes, at once |
| Change the effort while it runs | Yes, it restarts and keeps its conversation | Yes, same | Only in a continued conversation |
| See the conversations you had in a terminal or VS Code, and go on with the same one | Yes | Yes | Yes. Shows only your messages |
| See that a conversation is still open on your computer, and move it to the phone | Yes, from VS Code and a terminal | No. Close it on the computer first | No. Close it on the computer first |
| Rename and delete a conversation | Yes | Yes | No |

**On this computer** lists your newest conversations. **Move here and continue** ends Claude Code in the VS Code tab or terminal, and the same conversation goes on in a session on your phone. Two programs cannot write to one conversation without splitting it, so it moves instead of being open in both. To go back, stop the session on the phone, then write in the same VS Code tab, or run `claude --resume` in the same folder. **Leave it there and continue a copy** does not touch the window.

A deleted Claude Code conversation is moved to `deleted-conversations` in the data folder. A deleted Codex conversation is archived; `codex unarchive` brings it back.

### Mode and effort

A session shows its mode and effort. Press **Change** to choose another one:

| Mode | The agent |
|---|---|
| Manual | Asks before edits and most commands |
| Accept edits | Edits and deletes project files without asking |
| Plan | Explores and presents a plan before editing |
| Auto | Runs what it judges lower-risk, blocks the rest, rarely asks |
| Everything without asking | Can delete files and run any command. A high risk request |

Changing to **Everything without asking** starts the agent again with the same conversation. The other modes of Claude Code and Antigravity change while it works.

Codex has its own three: work in this folder, read only, everything without asking. Antigravity cannot start in Manual, but can be switched to it while it runs.

A conversation that you move or continue keeps the mode and effort it had. The mode inside a VS Code window can only be changed in VS Code. The effort applies to this session only; your default in Claude Code stays as it is.

While the agent has a question open, its mode cannot be changed. Answer first: with text, a number, or the keys under **Answer with keys**.

## Approvals

Only a message to your team leader and a new name for a session or conversation take effect at once. Everything else that changes something needs two steps. Each request becomes a card that shows exactly what will be done: the agent, account, folder, rights and full text. It happens only after **Approve**.

These need an approval:

- starting an agent or a team
- building the plan of a team
- stopping a task or a team run
- starting, continuing, moving, interrupting, stopping and deleting a session, sending text or keys to it, and changing its mode or effort
- deleting a conversation
- anything an agent asks for with the tool `a2a_request_approval`
- larger changes of the setup by an AI. You can approve these only in the panel on your computer, see [Let an AI set up a2a-panel](claude-code-and-cli.md#let-an-ai-set-up-a2a-panel)

What to know:

- Cards marked **High risk** run commands on your computer directly. They ask a second time.
- A card is void after 10 minutes (Settings, **Approvals expire after**). Plans wait for 24 hours.
- If a plan or a terminal changes after you saw it, the approval does nothing and tells you so.
- You can also decide in the panel (bell button). Requests from agents come to your Telegram chat too, with buttons.
- Every step is recorded in `session-audit.jsonl` in your data folder: who, when, from where and the result. Your prompts are not written there.

## Who can open it

Telegram signs who opened the page, and the panel checks this signature with your bot token. Only the allowed user ids get in (or you alone, when the bot works in a private chat). A copied link is useless without that.

The page can reach only what is listed here. Of your accounts it shows the name, tokens, limits and budget. Sign-ins, settings, keys and the rest of the panel cannot be reached through the tunnel or your server. Text that looks like a password or key is hidden in logs.

Whoever controls your unlocked phone and your Telegram account can use the page. Terminal sessions and your own conversations also need the code from your authenticator app. If your phone is lost: turn the mini app off in the panel, and end the Telegram sessions of that phone.

Your agents' texts pass through Cloudflare, encrypted on the way to and from it. Cloudflare could technically read them. With [your own server](own-server.md) they pass only through that server.

## When something does not work

| Message | What to do |
|---|---|
| cloudflared is not installed | Install it, then press **Reconnect** |
| Cloudflare did not publish its temporary address | A problem at Cloudflare, or your internet provider blocks `trycloudflare.com`. The panel tries again by itself. Your own address avoids it |
| … does not lead to the mini app | The public hostname in the Cloudflare dashboard needs the service `http://localhost:5189` |
| Cloudflare does not accept the tunnel token | Copy the token again |
| Your Telegram account is not allowed | Add the number from the message to **Allowed user ids** |
| This page was open for too long | Close the page and open it again from the bot |

Messages about your own server are explained in [own-server.md](own-server.md#when-something-does-not-work).

In Docker, `cloudflared` is not part of the image. Use [your own server](own-server.md) there.
