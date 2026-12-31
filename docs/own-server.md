# Your own server for the mini app

Use the [Telegram mini app](mini-app.md) without Cloudflare. A small server of yours passes everything between your phone and your computer. Your computer connects to the server, so no port is opened on your computer or router.

```
your phone ── Telegram ── https ── your server ══ one outgoing connection ══ your computer
                                   (Docker: Caddy + relay)
```

## What you need

- A Linux server with a **public address**, [Docker](https://docs.docker.com/engine/install/) with Compose (`docker compose version` has to answer), and its ports **80** and **443** open and unused. The smallest size at any provider is enough. Your agents do not run there.
- A **hostname** that points to the server: a DNS record of type A, for example `panel.example.com`. Telegram opens only pages with a real certificate, so an address alone does not work.
- Is the DNS of your domain at Cloudflare? Set this record to **DNS only** (grey cloud). Their proxy (orange cloud) does not let the connection of your computer through.
- No domain? Use a free name with the numbers of your server: for `203.0.113.7` it is `203-0-113-7.sslip.io`. This name depends on the free service [sslip.io](https://sslip.io).

## Set it up

1. In the panel open Settings, **Telegram mini app**, and choose **Your own server**.
2. Enter the hostname and press **Create key**.
3. Press **Copy commands** and run them on your server. They look like this:

   ```bash
   mkdir -p a2a-relay && cd a2a-relay
   curl -fsSLO https://raw.githubusercontent.com/CHANDARA-code/a2a-panel/main/docker/relay/compose.yaml
   cat > .env <<'END'
   A2A_RELAY_HOST=panel.example.com
   A2A_RELAY_KEY=your-key
   END
   chmod 600 .env
   docker compose up -d
   ```

4. Save in the panel. The first certificate takes up to a minute. When the status says **Online through your own server**, open your bot and press **Control**, or send `/app`.

Without the panel page: create a key with `openssl rand -hex 32` and set `A2A_RELAY_HOST` and `A2A_RELAY_KEY` on both sides.

This also works when a2a-panel itself runs [in Docker](docker.md). `cloudflared` is not needed.

## Settings

| Where | Name | Meaning |
|---|---|---|
| Panel and `.env` on the server | `A2A_RELAY_HOST` | The hostname, without `https://` |
| Panel and `.env` on the server | `A2A_RELAY_KEY` | The shared key: 32 to 200 letters, digits, `-` or `_` |
| `.env` on the server | `A2A_VERSION` | Version of the image: `next` (default, the newest test version) or a version such as `0.7.0-rc.4`, the first one with the relay |

## Update, look, stop

Run these in the folder `a2a-relay` on your server:

```bash
docker compose pull && docker compose up -d     # update
docker compose logs -f                          # look at the log
docker compose down                             # stop. Your computer tries again until the server is back
```

## Who can see what

- The connection is encrypted from the phone to your server and from your server to your computer. On the server itself the content is readable, so whoever controls the server could read it. No other company is in between, apart from Telegram, which opens the page.
- The relay stores nothing and does not write requests to its log. It runs without root rights, cannot write into its container and has no port of its own to the outside.
- It leads only to the mini app, never to the panel, just like the Cloudflare tunnel. Who may open the page is still checked on your computer, with the signature from Telegram.
- **Keep the key secret.** Whoever has it can put another computer in your place and show your phone a false page. If it got into wrong hands, create a new key and enter it on both sides.
- Without the key nobody can connect a computer. After 10 wrong keys within a minute an address has to wait.

One server works for one computer. If a second computer connects with the same key, it takes over, and the first one shows why.

## The server already has a web server

Ports 80 and 443 can be used only once. Start only the relay and let your web server pass the hostname on. Create `compose.override.yaml` next to `compose.yaml`:

```yaml
services:
  relay:
    ports:
      - "127.0.0.1:8787:8080"
```

Then run `docker compose up -d relay`. With Caddy the rest is:

```
panel.example.com {
  reverse_proxy 127.0.0.1:8787
}
```

Any other web server works too, if it passes on `Upgrade` connections as for WebSocket, keeps the `Host` header, and sets `X-Forwarded-For` to the address of the visitor. Only Caddy is tested.

## When something does not work

| Message in the panel | What to do |
|---|---|
| … was not found | The DNS record is missing or new. Check it with `nslookup panel.example.com` |
| … goes through the proxy of Cloudflare | Open the DNS record at Cloudflare and set it to **DNS only** (grey cloud) |
| … does not answer | Compare the address in the message with the one of your server. Some internet providers answer with an address of their own when a name does not exist. Then run `docker compose ps` on the server. Open ports 80 and 443 in its firewall, and in the firewall of your provider |
| … has no valid certificate yet | Wait a minute after the first start. Then check that the DNS record points to this server and that port 80 is open. `docker compose logs https` shows the reason |
| Your server does not accept the key | The key in Settings and in `.env` have to be the same. Run `docker compose up -d` after a change of `.env` |
| … answers, but it is not an a2a-panel relay | Another program answers on this hostname |
| The relay on your server has another version | Update it: `docker compose pull && docker compose up -d` |
| Another computer connected to your server with the same key | Press **Reconnect** on the computer you want to use, and turn the mini app off on the other one |

| On the phone | What to do |
|---|---|
| Your computer is not connected | The server works, but your computer is off, asleep or offline, or a2a-panel does not run. It connects again by itself |
