# Docker

Run a2a-panel without `npm install -g`. The panel, the server, your terminal sessions and the agents run in one container. Your projects stay in their folder on your computer.

## Start

You need Docker with Compose (Docker Desktop, or Docker Engine 25 or newer on Linux).

```bash
mkdir a2a-panel && cd a2a-panel
curl -fsSLO https://raw.githubusercontent.com/CHANDARA-code/a2a-panel/main/compose.yaml
echo "A2A_PROJECTS=$HOME/projects" > .env
docker compose up -d
```

Then open http://localhost:5188/dashboard. The first start also installs Claude Code and Codex, which takes about a minute. Watch it with `docker compose logs -f`.

- **Test versions:** add `A2A_VERSION=next` to `.env`. You then always get the newest version, test versions included.
- **From a clone:** run `docker compose up -d --build` in the clone to build the image yourself.
- **a2a-panel is already installed on this computer?** Both use port 5188. Add another port to `.env`, for example `A2A_PORT=5190`, and open http://localhost:5190/dashboard.

## Settings in `.env`

| Name | Default | Meaning |
|---|---|---|
| `A2A_PROJECTS` | none, required | The one folder your agents may work in, as a full path. It has the same path inside the container, so tasks can use the paths you know |
| `A2A_AGENTS` | `claude codex` | Agents to install at the first start: `claude`, `codex`, `agy`. Empty installs none |
| `A2A_PORT` | `5188` | Port on your computer |
| `A2A_VERSION` | `latest` | `latest`, `next` or a version such as `0.7.0` |
| `A2A_UID`, `A2A_GID` | owner of `A2A_PROJECTS` | The user the agents run as, so that new files belong to you. Never root |
| `A2A_PROJECTS_IN_CONTAINER` | same as `A2A_PROJECTS` | Needed on Windows, see below |
| `TZ` | `UTC` | Your time zone, for example `Asia/Phnom_Penh` |

Run `docker compose up -d` after a change.

**Windows:** the folder needs a Linux path inside the container. Not tested on a Windows computer yet:

```text
A2A_PROJECTS=C:\Users\me\projects
A2A_PROJECTS_IN_CONTAINER=/projects
```

## Agents and sign-ins

The image does not contain Claude Code, Codex or Antigravity. They are installed from their makers and kept in the volume `a2a-panel_home`, together with your sign-ins and all a2a-panel data. A new container continues with them.

Sign in on the **Accounts** page:

- **Claude Code:** open the link, sign in, paste the code.
- **Codex:** open the link and enter the code that the panel shows.
- **Antigravity (`agy`):** open the link, sign in, paste the code. Not fully tested yet: Antigravity normally keeps its sign-in in a system password store, which the container does not have. If it asks again after a restart, use Claude Code or Codex.
- **API keys** work as usual.

Your existing sign-ins on your computer are not used and not changed.

```bash
docker compose exec a2a-panel a2a-agents              # update the installed agents
docker compose exec a2a-panel a2a-agents agy          # add one
docker compose exec a2a-panel a2a-panel status        # every a2a-panel command works like this
docker compose exec -u a2a a2a-panel bash             # a shell as the agents' user
```

Always add `-u a2a` when you start something other than `a2a-panel` or `a2a-agents`. Without it, the command runs as root in the container.

## Claude Code on your computer as team leader

Claude Code outside the container can use the a2a-panel tools inside it:

```bash
claude mcp add --scope user a2a-panel -- docker exec -i a2a-panel a2a-panel mcp
```

If you registered an npm installation before, run `claude mcp remove a2a-panel` first. Your project must be inside `A2A_PROJECTS`.

## Telegram, sessions and other computers

Telegram and terminal sessions work as described in [telegram.md](telegram.md) and [sessions.md](sessions.md); no port has to be opened. Shells and agents started there run inside the container. The [Telegram mini app](mini-app.md) works in Docker through [your own server](own-server.md). The image does not contain `cloudflared`, so the Cloudflare ways are not available there.

To reach other computers over SSH, add your keys in a file `compose.override.yaml` next to `compose.yaml`:

```yaml
services:
  a2a-panel:
    volumes:
      - ~/.ssh:/home/a2a/.ssh:ro
```

Agents in the container can then use these keys too.

Sessions end when the container stops. Claude Code sessions can be continued afterwards.

## Ollama and other gateways on your computer

Inside the container, `localhost` is the container. Use `http://host.docker.internal:11434` as the base URL. On Linux, the gateway must also listen on Docker's network, not only on `127.0.0.1`.

## Update, stop, remove

```bash
docker compose pull && docker compose up -d     # update
docker compose down                             # stop; your data stays
docker compose down --volumes                   # stop and delete sign-ins, history and settings
```

`a2a-panel update` inside the container shows whether there is a newer version and the command above. A container cannot update itself.

## Safety

- **Only your computer can open the panel.** Whoever can open it can start agents and commands. `compose.yaml` therefore publishes the port on `127.0.0.1` only. On Linux, the container also refuses connections that do not come from your computer.
- **Do not publish the port on other addresses**, for example with `-p 5188:5188` in a `docker run` command. Docker Desktop hides where a connection comes from, so the container cannot refuse other computers there. To use a2a-panel from elsewhere, use Telegram or an SSH tunnel.
- Agents run without permission prompts, as on your computer, but they only see `A2A_PROJECTS` and what is in the container. Give them a projects folder, not your whole home folder.
- The container runs without extra rights, and agents never run as root. Do not add the Docker socket (`/var/run/docker.sock`): it gives full control over your computer.

If the panel does not open and `docker compose logs` says `Refused a connection from`, your Docker uses another internal address. If that address is your own computer, add it to `.env` as `A2A_DOCKER_CLIENTS=<address>`.

## Limits

- In the container, Codex can only work without asking, because its sandbox needs rights that containers do not get. Tasks that may edit files work, and so do sessions started with `auto`. Codex refuses read-only tasks, sessions that ask first, and the leader role of a team, which plans read-only. Use Claude Code for these.
- Mobile and desktop builds that need Xcode, Android Studio or a screen do not work in the container.
- Other tools your projects need (Python, Java, databases) are not in the image. Build your own on top of it:

  ```dockerfile
  FROM ghcr.io/chandara-code/a2a-panel:latest
  RUN apt-get update && apt-get install -y python3-venv && rm -rf /var/lib/apt/lists/*
  ```
