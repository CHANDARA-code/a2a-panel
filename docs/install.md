# Install

Choose the desktop app, the command line program with the web panel, or Docker. All of them have the same features.

## Requirements

- Node.js 18 or newer
- The Antigravity CLI (`agy`), installed and signed in
- Claude Code (for the MCP integration)
- macOS, Linux or Windows

## macOS

**With Homebrew (recommended):**

```bash
# Stable release (installs A2A Panel.app + a2a-panel CLI + Node.js)
brew install --cask CHANDARA-code/tap/a2a-panel

# Or beta / release candidate
brew install --cask CHANDARA-code/tap/a2a-panel-beta
```

If macOS Gatekeeper warns about an unsigned app, run once:

```bash
xattr -dr com.apple.quarantine "/Applications/A2A Panel.app"
```

**Or manually:** download `A2A.Panel_<version>_aarch64.dmg` (Apple Silicon) or `A2A.Panel_<version>_x64.dmg` (Intel) from [GitHub Releases](https://github.com/CHANDARA-code/a2a-panel/releases) and drag **A2A Panel** into `/Applications`.

## Ubuntu / Debian Linux

Download the `.deb` package or portable `.AppImage` from [GitHub Releases](https://github.com/CHANDARA-code/a2a-panel/releases):

```bash
# Option A: .deb package (installs desktop launcher and dependencies)
sudo apt install ./A2A.Panel_<version>_amd64.deb

# Option B: portable AppImage
chmod +x A2A.Panel_<version>_amd64.AppImage
./A2A.Panel_<version>_amd64.AppImage
```

## Windows (10 / 11)

**Option A — 3-click installer (recommended):**
1. Download `A2A.Panel_<version>_x64-setup.exe` (or `.msi`) from [GitHub Releases](https://github.com/CHANDARA-code/a2a-panel/releases).
2. Double-click the installer (**Next → Install → Finish** — no Admin prompt needed).
   > **Note (unsigned builds):** Until Windows Authenticode signing is enabled, Windows Defender SmartScreen shows *"Windows protected your PC"*. Click **More info → Run anyway** (you can verify the file hash against `SHA256SUMS.txt` or `gh attestation verify` first).
3. Ensure Node.js 18+ is installed (`winget install OpenJS.NodeJS.LTS`), then launch **A2A Panel** from the Start Menu.

**Option B — Scoop (auto-verifies SHA-256, no browser SmartScreen prompt):**

```powershell
scoop install https://github.com/CHANDARA-code/a2a-panel/releases/latest/download/a2a-panel-scoop.json
```

## CLI & Web Panel only (macOS, Linux, Windows via npm)

```bash
npm install -g a2a-panel
```

## Docker (nothing to install with npm)

The panel, the server and the agents run in a container. You need Docker and one folder with your projects.

```bash
mkdir a2a-panel && cd a2a-panel
curl -fsSLO https://raw.githubusercontent.com/CHANDARA-code/a2a-panel/main/compose.yaml
echo "A2A_PROJECTS=$HOME/projects" > .env    # the folder your agents may work in
docker compose up -d
```

Open http://localhost:5188/dashboard and sign in to your agents under **Accounts**. Sign-ins, settings, updates, Claude Code and Telegram: [docs/docker.md](docker.md).

## Your own server for the Telegram mini app (optional)

The mini app works through a free Cloudflare tunnel. If you don't want to depend on it, use a small server of yours with Docker and a hostname. In the panel choose **Settings, Telegram mini app, Your own server** and press **Create key**. Then run the commands it shows on your server:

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

It gets its https certificate by itself. Your agents and projects stay on your computer; the server only passes the mini app on. Needs 0.7.0 or newer. Without a domain, updates and more: [docs/own-server.md](own-server.md). Problems: [FAQ](faq.md).

## Update

Your accounts, teams, settings and tasks stay. Running tasks must finish first.

| Installed with | Update |
| :-- | :-- |
| npm | `a2a-panel update` (from a version before 0.7.0: `npm install -g a2a-panel@latest`, then `a2a-panel server restart`) |
| Homebrew | `a2a-panel update` (from a version before 0.7.0: `brew update && brew upgrade --cask a2a-panel`), then quit A2A Panel and open it again |
| Scoop | `scoop update a2a-panel-scoop` ([from a version before 0.7.0](desktop.md#windows-exe--msi--scoop)) |
| `.dmg`, `.exe`, `.msi`, `.deb`, `.AppImage` | Download the new file from [GitHub Releases](https://github.com/CHANDARA-code/a2a-panel/releases/latest) and install it over the old one |
| Docker | `docker compose pull && docker compose up -d` in the folder of your compose file |
| git clone | `git pull && npm run build:panel`, then `a2a-panel server restart` |

`a2a-panel update --check` only looks. The panel shows an **Update** button too. Details: [docs/claude-code-and-cli.md](claude-code-and-cli.md#update).

## Verify download integrity (optional)

Every GitHub Release includes `SHA256SUMS.txt` and Sigstore build provenance attestations (Homebrew and Scoop verify SHA-256 automatically):

```bash
# Cryptographic provenance verification (GitHub CLI)
gh attestation verify <downloaded-installer> --repo CHANDARA-code/a2a-panel

# Or verify SHA-256 checksum
shasum -a 256 -c SHA256SUMS.txt --ignore-missing      # macOS
sha256sum -c SHA256SUMS.txt --ignore-missing          # Ubuntu / Linux
```

## First-time setup

```bash
a2a-panel doctor              # checks Node, agy, sign-in, git and Claude Code
a2a-panel init                # registers the MCP server with Claude Code
a2a-panel autostart enable    # optional: start the server and panel at login
```

Restart Claude Code (or run `/mcp`) afterwards. Then you can ask it to do the rest, for example "Set up my a2a-panel: at most 3 tasks at the same time, and a team that reviews my code". See [Let an AI set up a2a-panel](claude-code-and-cli.md#let-an-ai-set-up-a2a-panel).

From a clone: `git clone https://github.com/CHANDARA-code/a2a-panel.git`, then `npm run build:panel` and use `node cli.js` in place of `a2a-panel`.

Coming from `agy-bridge`? Run `a2a-panel init` once; it replaces the old MCP registration and keeps your `~/.agy-bridge` data.
