# Telegram mini app

A control page for your agents that opens inside Telegram: see what runs, read logs, start work, answer requests. It reaches your computer through a Cloudflare tunnel, so no port is opened on your computer or router.

```
your phone ── Telegram ── Cloudflare ── tunnel ── mini app gateway (this computer)
```

## Set it up

1. Connect your bot first: see [telegram.md](telegram.md).
2. Install `cloudflared`, the program that opens the tunnel:

   | System | Command |
   |---|---|
   | macOS | `brew install cloudflared` |
   | Windows | `winget install Cloudflare.cloudflared` |
   | Linux | [Download from Cloudflare](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/) |

3. In the panel open Settings, **Telegram mini app**, turn it on and save. When the status says that the page is online, open your bot and press **Control** next to the message field, or send `/app`.

If your bot works in a group, add your Telegram user id under **Allowed user ids**, and open a private chat with the bot once and press Start. Telegram opens a control page only from a private chat.

### Temporary or own address

| | Temporary address | Your own address |
|---|---|---|
| Needs | Nothing | A free Cloudflare account and a domain there |
| Address | New at every start. The button in the bot is updated for you | Always the same |
| Reliability | For trying. Cloudflare promises nothing, and sometimes an address never becomes reachable. The panel then asks for another one | For daily use |

For your own address:

1. In the Cloudflare dashboard open Networks, Tunnels and create a tunnel. Copy its token, the long text after `--token`.
2. Add a public hostname, for example `panel.example.com`, with the service `http://localhost:5189`.
3. Enter the hostname and the token in the panel and save.

Send only this port to the tunnel, never the panel's own port 5188. The panel is made for this computer only and refuses requests from other addresses.

## What you can do

| Page | What it shows |
|---|---|
| Overview | Running agents and team runs, the latest finished ones, logs |
| Approvals | Requests that wait for you, and what was decided |
| New | Start one agent, let a team plan, or write to your team leader |
| Sessions | Your terminal sessions, after you entered the code from your authenticator app |
| Usage | Tokens, plan limits and budgets per account, the account closest to its limit first |

Changes appear by themselves, without reloading.

## Approvals

Only a message to your team leader is sent at once. Everything else that changes something needs two steps. Each request becomes a card that shows exactly what will be done: the agent, account, folder, rights and full text. It happens only after **Approve**.

These need an approval:

- starting an agent or a team
- building the plan of a team
- stopping a task or a team run
- sending text to a terminal session
- anything an agent asks for with the tool `a2a_request_approval`

What to know:

- Cards marked **High risk** run commands on your computer directly. They ask a second time.
- A card is void after 10 minutes (Settings, **Approvals expire after**). Plans wait for 24 hours.
- If a plan or a terminal changes after you saw it, the approval does nothing and tells you so.
- You can also decide in the panel (bell button). Requests from agents come to your Telegram chat too, with buttons.
- Every step is recorded in `session-audit.jsonl` in your data folder: who, when, from where and the result. Your prompts are not written there.

## Who can open it

Telegram signs who opened the page, and the panel checks this signature with your bot token. Only the allowed user ids get in (or you alone, when the bot works in a private chat). A copied link is useless without that.

The page can reach only what is listed here. Of your accounts it shows the name, tokens, limits and budget. Sign-ins, settings, keys and the rest of the panel cannot be reached through the tunnel. Text that looks like a password or key is hidden in logs.

Whoever controls your unlocked phone and your Telegram account can use the page. Terminal sessions also need the code from your authenticator app. If your phone is lost: turn the mini app off in the panel, and end the Telegram sessions of that phone.

Your agents' texts pass through Cloudflare, encrypted on the way to and from it. Cloudflare could technically read them.

## When something does not work

| Message | What to do |
|---|---|
| cloudflared is not installed | Install it, then press **Reconnect** |
| Cloudflare did not publish its temporary address | A problem at Cloudflare. The panel tries again by itself. Your own address avoids it |
| … does not lead to the mini app | The public hostname in the Cloudflare dashboard needs the service `http://localhost:5189` |
| Cloudflare does not accept the tunnel token | Copy the token again |
| Your Telegram account is not allowed | Add the number from the message to **Allowed user ids** |
| This page was open for too long | Close the page and open it again from the bot |

In Docker, `cloudflared` is not part of the image, so the mini app is not available there.
