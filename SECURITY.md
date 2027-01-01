# Security

## What a2a-panel does with your machine

a2a-panel starts agent CLIs in headless/automated modes without interactive confirmation prompts. Delegated tasks can read and write files and run shell commands in the workspace you give them, without a prompt. Only delegate work, and only open workspaces, that you would let an unattended script touch:

- **Google Antigravity (`agy`)**: Starts with `--dangerously-skip-permissions` in edit mode, or `--mode plan` when planning.
- **Claude Code (`claude`)**: Starts with `--dangerously-skip-permissions` in edit mode, or `--permission-mode dontAsk` with read-only tools (`Read`, `Glob`, `Grep`, `Bash(git status:*)`, `Bash(git diff:*)`, `Bash(git log:*)`, `Bash(ls:*)`) in plan mode.
- **Codex (`codex`)**: Starts with `--dangerously-bypass-approvals-and-sandbox` in edit mode, or `-s read-only` in plan mode.

Use `--mode plan` for work that must not change anything.

## Account credentials and isolation

- The accounts directory (`A2A_ACCOUNTS_DIR` or `<DATA_DIR>/accounts`) stores CLI credentials and session tokens. It is created with permission mode `0700` so only the owner can read or write to it.
- **Claude Code**: Uses `CLAUDE_CONFIG_DIR` per account and strips `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, and `CLAUDE_CODE_OAUTH_TOKEN` from the task process environment so stored profile credentials take effect.
- **Codex**: Uses `CODEX_HOME` per account.
- **Antigravity**: each account has its own home that links to your real home except `.gemini` and `Library`; its `Library` excludes `Keychains` and has its own `Preferences` without `com.apple.security.plist`. On macOS each account gets its own keychain file with an empty password inside the `0700` account folder, so its sign-in is protected by file permissions only (like Codex's `auth.json`). agy may also store the sign-in in `.gemini/antigravity-cli/antigravity-oauth-token` inside the account home. Your real keychain, search list and keychain settings are never modified. Verified on macOS; on Linux, check that a new account shows signed out before signing in.

## API key accounts

- An API key is stored in `api-key` inside that account's folder (mode `0600`, folder `0700`). It is never written to `accounts.json`, never returned by the API (only its last 4 characters are shown), and never accepted on the command line, where other users could see it in the process list.
- When a task runs, the key is passed to Claude Code or Codex in an environment variable (`ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, `CODEX_API_KEY` or `A2A_PROVIDER_API_KEY`). Commands that the agent runs do not get this variable: for Codex through its `shell_environment_policy` (and without its shell snapshots, which would save the key in a file), for Claude Code through `CLAUDE_ENV_FILE`. This stops a key from landing in an output or a log by accident. It is not a wall: an agent runs as your user and could open the key file, and hooks, MCP servers and PowerShell commands that Claude Code starts still get the variable. Key variables from your shell (`ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `OPENAI_API_KEY`, …) are removed from those tasks so they cannot leak to another provider.
- To check a key, the server sends it only to that provider's own model or key endpoint over HTTPS. Base URLs must be `https://`, except `http://localhost` for a local gateway.

## Account names and photos

- To show real names and photos, a2a-panel reads the sign-in each tool stored for that account: the id_token claims in Codex's `auth.json` (read locally), the `oauthAccount` display name in Claude Code's `.claude.json` (no tokens), and agy's stored token (keychain item `gemini` or the account's token file, whichever is newer), whose access token is sent only to `https://www.googleapis.com/oauth2/v3/userinfo`.
- Tokens are never logged, copied, or returned by any API. Only name, email, plan and the photo are saved.
- Photos are downloaded only over HTTPS from `*.googleusercontent.com`, without credentials or redirects, limited to 512 KB and type-checked by their bytes like uploads.
- The access token is never refreshed by a2a-panel; when it has expired, the name saved earlier is kept.

## Update check

- To show the Update button, the server asks for the newest version at most every 6 hours: `https://registry.npmjs.org/a2a-panel/latest` (or `A2A_NPM_REGISTRY`) after an installation with npm, and `https://github.com/CHANDARA-code/a2a-panel/releases/latest` for Homebrew, the installers, Docker and a git clone. The request carries no account, token or task data. Set `A2A_UPDATE_CHECK=0` to turn it off.
- `a2a-panel update` asks the same address, and only when you run it. It installs with npm or Homebrew, never with more rights than your user has.
- Update now (`POST /api/update`) needs the panel token like every other change. It only runs for a global npm install, installs the exact version the registry reported (checked against a semver pattern) with `npm install -g`, is refused while tasks or team runs are running, and then restarts the server through its login service or `a2a-panel server start`.

## Profile pictures and media security

- Account profile pictures uploaded to the panel (`PUT /api/accounts/:id/avatar`) are type-checked by their magic byte signatures (PNG, JPEG, WebP) rather than file extensions or client-provided MIME types.
- Decoded image payload size is restricted to a maximum of 512 KB, and executable or scriptable formats (such as SVG) are strictly forbidden.
- Avatars are served with `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'` to prevent browser MIME-sniffing and cross-site script execution.
- Deleting an account immediately removes its associated profile image.

## Task session isolation and quota tracking

- Codex quota snapshots are parsed exclusively from the task's own session rollout file (`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*-<session_id>.jsonl`) matching the thread ID from `thread.started`. Rollout files for other sessions or thread IDs are never read or attributed to the task.

## Team runs

Leader plans are untrusted text: a leader model reads repository content that could contain prompt injection. Plan-first mode shows every instruction and check command for review before execution. The bridge executes leader-written verification commands only after you explicitly approve a plan; in unapproved or accept-edits runs, verification commands are not run directly by the bridge on the host and are instead passed to the developer task as instructions.

## Settings and Telegram remote control

- Settings changed in the panel are saved in `settings.json` in the data folder with mode `0600`. `PUT /api/settings` needs the panel token. An environment variable with the same name wins and cannot be changed from the panel.
- The Telegram bot token is never returned by `GET /api/settings` or any other endpoint (the panel only learns whether one is saved), and Telegram errors are reported without the request URL that contains it.
- The server reaches Telegram by long polling `api.telegram.org`; it opens no port and accepts no webhook. It refuses a bot that has a webhook set.
- Messages and button taps are acted on only when they come from the configured chat id, from a person (not a bot), and from one of the allowed user ids. With no allowed ids, only a private chat with the bot is answered; a group chat is ignored until you add ids. Everything else is ignored and counted. Commands older than 10 minutes are ignored.
- Starting work (`/run`, `/team`, the Build button) is off until you turn on "Allow starting work from Telegram". `/run` uses only the workspace set in Settings; `/team` plans first and builds only after Build is pressed. Anyone who can write in that chat as an allowed user can then start agents with the same permissions as the panel, so keep the chat private and the allowed ids short. Messages for the team leader (`/do`, free text, answer buttons) are delivered whether or not starting work is on; your leader has its own tools to start agents, so treat those messages like instructions you type yourself.
- Messages you send to the team leader are stored in `telegram-inbox.json` (mode `0600`, at most 50) until the leader reads them through `a2a_wait_for_user`, which, like `a2a_notify_user`, needs the panel token.

## Terminal sessions

- A session is a real terminal with your user's permissions. The panel token opens it: every `/api/sessions` request needs the token, `GET` included. The live event stream of the panel (`GET /api/events`) needs no token, like the task list: other programs on this computer can read the names, goals, folders, status and the start of the latest answer of your sessions there, but not their screens, and they cannot type. See "Not safe on a shared machine" below.
- The background process that owns the terminals listens on a Unix socket with mode `0600` in a `0700` folder. It opens no network port.
- Tasks between sessions are untrusted text. They carry the name of the sender, can be passed on at most 3 times, and are limited to 30 in 10 minutes per session. Agents cannot type into shells or SSH sessions unless you allow it for that session, and cannot start sessions with more freedom than their own; a request from outside a session can never start one that works without asking. A session that runs without asking can still act on such a task, so use "Do it without asking" only for work you would let run alone.
- Control characters are removed from messages before they are typed, so a text cannot contain terminal commands of its own. No message is typed into an open question.
- SSH sessions use your own `ssh` and its settings, including host key checks. No passwords are stored, and addresses that look like options are refused.
- The background process does not take over the sign-in values of the account that started it, so a shell session never contains the key of another account.
- Saved screens can contain what you typed or printed. They are stored with mode `0600` and removed when you delete the session.

**From Telegram**

- Off by default. Turning it on needs an unlock code from an authenticator app (RFC 6238), which can only be set up in the panel. The key is stored in `remote-lock.json` with mode `0600`.
- A code works once. 5 wrong codes block unlocking for 15 minutes, then 1, 4 and 24 hours. Control closes after 30 minutes without use and when the server restarts.
- This protects against a stolen Telegram account. It does not protect against someone who already controls the computer, or who has both your Telegram account and your authenticator app.
- Bot chats are not end-to-end encrypted. Known kinds of secrets are hidden before sending, but this cannot catch all of them.
- `session-audit.jsonl` (mode `0600`) records starts, stops, unlocks, wrong codes, messages and keys pressed in Telegram, without the text. Keys typed in the panel or in your own terminal are not recorded.

`src/vendor/xterm` contains unmodified builds of `@xterm/headless` 6.0.0 and `@xterm/addon-serialize` 0.14.0 (MIT), so installing a2a-panel still downloads no dependencies.

## Telegram mini app and Cloudflare tunnel

- Off by default. The tunnel never leads to the panel itself, because the panel hands its token to every page it serves. It leads to a second listener on `127.0.0.1` (port 5189) that knows only the few routes of the mini app. Accounts, settings, keys, files and the panel token cannot be reached through it. The same is true for your own server.
- Opening the page needs launch data signed by Telegram for your bot (HMAC-SHA256, at most 15 minutes old) from an allowed user id. The page then gets a random session token that is kept only in memory: 2 hours without use, 12 hours at most, ended by a restart. An id you remove from the list is out at once.
- Requests with another `Host` or `Origin` are refused. The page runs under a strict Content-Security-Policy and can only be framed by Telegram.
- Limits: 64 requests at once, 6 per session, 120 per minute per session, 10 sign-ins per minute per address, 64 KB per request.
- Everything that starts, stops or types something needs an approval. Only a message to your team leader is delivered at once, as in the chat. What will be done is stored when the request is made and shown on the card; approving takes no new input and counts only for the card that was shown. Permissions are checked again when you approve. After a restart nothing runs twice.
- `session-audit.jsonl` records each request and decision with person, time and place, without prompt text.
- The tunnel token is passed to `cloudflared` in an environment variable, not on the command line, and is never returned by the API. `cloudflared` does not get the rest of your environment.
- Cloudflare ends the encryption on its servers and could read what passes through the tunnel. Known kinds of secrets are hidden first, but this cannot catch all of them.
- Whoever holds your unlocked phone can use the page. Terminal sessions also need the unlock code.
- `a2a_request_approval` relies on the agent asking. It does not stop an agent that never asks, so it does not replace `plan` mode.

## Your own server for the mini app

- Used instead of Cloudflare when `A2A_RELAY_HOST` and `A2A_RELAY_KEY` are set. If only one of them is set, the mini app stays off and says why. It never falls back to Cloudflare.
- Your computer opens one outgoing https connection to your server and checks its certificate. No port is opened on your computer. The connection leads only to the mini app gateway described above.
- The key (at least 32 characters) is compared in constant time and is never returned by the API or written to a log. Wrong keys get no information, and an address has to wait after 10 of them within a minute.
- Whoever has the key can take the place of your computer and show your phone a false page. They cannot reach your computer with it.
- The encryption ends on your server, so whoever controls that server could read what passes through. The relay stores nothing and does not log requests.
- The relay passes on only a fixed list of request headers and tells your computer the address of the visitor itself. Limits: 64 requests at once, 64 KB per request, 60 seconds for an answer.
- The container runs without root rights, without extra capabilities and with a read-only file system.
- If you set this key or the token of the Cloudflare tunnel as an environment variable, agents, check commands and terminal sessions do not get it. A saved key is in `settings.json`, readable only by your user. Programs you run as this user, agents included, could open that file.

## The local HTTP server

- It listens on `127.0.0.1` only and rejects requests whose `Host` header is not local.
- It sends no CORS headers.
- Every non-GET request needs the token in the `token` file in the data folder (mode 0600, created on first start).
- The server refuses to start on any address except loopback (`127.0.0.1`, `localhost`, `::1`).
- Do not forward the port to a network or the internet. The mini app uses its own listener, see above.

### In Docker

- The server still listens on `127.0.0.1` only, inside the container. A small forwarder passes on connections that come from Docker's own gateway, which is your computer, and refuses all others, for example from other containers.
- `compose.yaml` publishes the port on `127.0.0.1` only. Docker Desktop hides where a connection comes from, so there this setting is the only protection against other computers. Do not change it.
- Agents run as the owner of your projects folder, never as root, and the container has no extra rights. They see the projects folder and the container, not the rest of your computer.
- Never add the Docker socket to the container.

### Not safe on a shared machine

The web panel is served with its token embedded, and `GET` requests need no token. Any process or user on the same machine that can reach `127.0.0.1:5188` can load `/dashboard`, read the token, and start agents as you. Browsers on other sites are blocked (Host check, no CORS, same-origin check), but other local users are not. Do not run the HTTP server on a machine you share with people you do not trust. The MCP server that Claude Code starts does not open a port, so it is not affected.

## Desktop App & OWASP Top 10 Hardening

The Rust + Tauri v2 desktop application and local HTTP server enforce defense-in-depth aligned with the **OWASP Top 10**:

| OWASP Category | Implemented Controls |
|---|---|
| **A01: Broken Access Control** | Strict loopback-only binding (`127.0.0.1` / `localhost` / `::1`), Host & Same-Origin enforcement, Tauri static capabilities (`desktop/capabilities/default.json`), WebView navigation lock (`on_navigation` + `on_new_window`), and caller-origin verification (`verify_ipc_caller`) inside every privileged Rust IPC command. |
| **A02: Cryptographic Failures** | 256-bit `crypto.randomBytes(32)` auth token, constant-time comparisons (`crypto.timingSafeEqual` in Node, `ct_eq` in Rust), owner-only permissions (`0700` dirs, `0600` token / API keys / settings / audit log), and HTTPS-only remote API checks. |
| **A03: Injection** | Zero shell interpolation (`execFile` / `Command::new` arg arrays everywhere), strict URL parsing rejecting control chars and embedded credentials (`is_safe_external_url`, `validBaseUrl`), and **zero `'unsafe-inline'` scripts** in both Web and Desktop splash CSP (`desktop/ui/boot.js`). |
| **A04: Insecure Design** | `withGlobalTauri: false`, DevTools disabled in release builds, `restart_server` IPC rate-limiting (2s cooldown), explicit `plan` mode for read-only runs, and isolated per-account profiles. |
| **A05: Security Misconfiguration** | Hardened headers (`Content-Security-Policy` with `object-src 'none'`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, `COOP`, `CORP`), plus stripping `NODE_OPTIONS`, `LD_PRELOAD`, `LD_LIBRARY_PATH`, and `DYLD_*` injection variables before spawning the bundled Node backend. |
| **A06: Vulnerable & Outdated Components** | Zero runtime npm dependencies in the Node backend, minimal Rust crate graph (`default-features = false` on Tauri), Dependabot weekly checks for `npm`, `cargo`, and `github-actions`, plus `npm audit` and `RustSec` (`rustsec/audit-check`) in CI. |
| **A07: Identification & Authentication Failures** | Mandatory token on every non-GET request, strict local origin checks, no secrets ever written to `accounts.json` or returned by API responses, and clean session sign-out/cleanup. |
| **A08: Software & Data Integrity Failures** | Compile-time embedded SHA-256 manifest (`integrity.sha256.json` → `A2A_BUNDLE_MANIFEST_SHA256`) verified by Rust (with symlink & path-traversal rejection) before executing bundled JS, `SHA256SUMS.txt`, automatic Homebrew/Scoop SHA-256 verification, and Sigstore cryptographic build provenance (`actions/attest-build-provenance@v2`). |
| **A09: Security Logging & Monitoring Failures** | Secret-free local security audit trail (`~/.a2a-panel/security-audit.jsonl`, mode `0600`, auto-rotated at 512 KB) recording startup, integrity verification/failures, blocked navigations/URLs, and IPC denials, plus `[A2A Security]` warnings on rejected HTTP host/origin/auth attempts. |
| **A10: Server-Side Request Forgery (SSRF)** | Allowlisted `https://` + loopback `http://` base URLs, explicit blocklist for cloud metadata hosts (`169.254.169.254`, `169.254.170.2`, `[fd00:ec2::254]`, `metadata.google.internal`, `metadata.goog`), credentialed URL rejection, and `redirect: 'manual'` on all key/gateway probes to prevent 302 redirect bypasses. |

## Reporting a vulnerability

Please open a private security advisory on the GitHub repository rather than a public issue. Include the version, what you did, and what happened.
