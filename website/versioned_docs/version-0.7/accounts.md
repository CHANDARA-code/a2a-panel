# Accounts

Run tasks on multiple signed-in accounts across three agent CLIs: Google Antigravity (`agy`), Claude Code (`claude`), and Codex (`codex`).

Each account is bound to a provider and maintains its own isolated credentials, session state, and configuration directory.

Logos for Antigravity and Codex come from the official editor extension on your machine when installed (nothing is bundled); Claude's logo is the Simple Icons glyph (CC0); otherwise a neutral mark is shown.

## Built-in System Accounts

Three built-in accounts represent your machine's default CLI sign-ins without environment overrides:
- `agy`: Default Antigravity sign-in
- `claude`: Default Claude Code sign-in
- `codex`: Default Codex sign-in

System accounts cannot be modified or deleted. When a task does not specify an account, it defaults to the built-in `agy` account.

## Account Storage and Isolation

Account configurations and profiles are stored under `accounts/` in the data directory (or `A2A_ACCOUNTS_DIR`), created with restricted `0700` directory permissions:
- **Claude Code**: `accounts/<id>/claude` passed as `CLAUDE_CONFIG_DIR`. Tasks remove Anthropic environment tokens (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`) so the profile credentials are used.
- **Codex**: `accounts/<id>/codex` passed as `CODEX_HOME`.
- **Antigravity**: `accounts/<id>/home` passed as `HOME`. The account home links to every entry of your real home except `.gemini` and `Library`. Its `Library` is a real folder linking to your real `~/Library` items except `Keychains` and `Preferences`; its `Preferences` links to your real preferences except `com.apple.security.plist`; and on macOS it gets its own keychain at `Library/Keychains/login.keychain-db` (empty password, unlocked before each run, inside the `0700` account folder). `.gemini` holds only a link `config -> ~/.gemini/config`, so plugins and personas are shared while the sign-in is not.

Adding an account always **adds** a sign-in next to the existing ones: it never replaces your default sign-in or another account's. Your real keychain, its search list and its settings are never modified.

> **Limits of Antigravity isolation:** verified on macOS. On Linux, check that a new account shows signed out before you sign in. Added Antigravity accounts cannot use certificates from your real login keychain (for example iOS code signing); run signed builds on your default Antigravity account.

## Duplicating an account

One account can already run several agents at the same time. Duplicate it to use the same sign-in as several team members, each with its own name, model and role: open the three dots on an account and choose **Duplicate**, or run `a2a-panel accounts duplicate <id> --count 3`. You can make up to 10 copies at once.

- **Nothing to sign in again.** Copies use the sign-in of the original. They are signed in or out together, and deleting a copy never signs out the original. Delete the copies before the original.
- **No extra quota.** Copies share the plan limit and the token budget of the original. To get more quota, add another account.
- **API key accounts:** each copy gets its own copy of the key. If you change the key, change it in every copy.
- **How many agents run at once** is set under Settings, **Agents at the same time** (6 by default).

## Choosing a model

Wherever the panel asks for a model (an account's model, a team leader's model), it offers a list of the models that account can use, so you don't need to know model ids. The list comes from the account's own CLI, run with that account's sign-in, and is kept for 10 minutes (the refresh button asks again):

- **Antigravity**: `agy models`, for example "Gemini 3.8 Flash (High)" or "Claude Opus 4.6 (Thinking)".
- **Codex**: `codex debug models`, without the models Codex marks as hidden.
- **Claude Code**: the aliases its `--help` names (`fable`, `opus`, `sonnet`), each meaning the newest model of that family. You can also type a full model name.

Leaving the field empty uses the account's default model. A model id that is not in the list can still be typed and used.

## Signing In

Use the web panel's Accounts view or the CLI to sign into accounts:

- **Claude Code (`claude`)**: Browser login via `claude auth login`. In non-interactive contexts, it outputs a login URL and prompts for a verification code (`a2a-panel accounts login <id>` or through the panel dialog).
- **Codex (`codex`)**: Browser login opens the OAuth flow and listens on `http://localhost:1455` (one active browser login session allowed at a time due to the fixed port). Codex also supports device code authentication (`--device-auth`) where a URL (`https://auth.openai.com/codex/device`) and a one-time code (e.g. `ABCD-EFGH2`) are displayed.
- **Antigravity (`agy`)**: the panel shows the Google sign-in link; after you sign in, the page shows a code that you paste into the panel. agy only offers this in a terminal, so a2a-panel runs it in a pseudo-terminal (`script`). A Terminal-window sign-in is available as a fallback, and `a2a-panel accounts login <id>` signs in from your own terminal.

## Keeping sign-ins alive

Every sign-in ends at some point. The rules come from Anthropic, OpenAI and Google, and a2a-panel cannot change them. While the panel runs, it checks each sign-in once a day (Settings, **Keep sign-ins alive**, or `A2A_KEEP_SIGN_INS=0` to turn it off).

| Sign-in | How long it lasts | What a2a-panel does |
|---|---|---|
| **Claude Code** | Until a fixed date. Using it does not extend it. | Shows the date, warns 10 days before |
| **Claude, one-year token** | One year | Shows the date, warns 10 days before |
| **Codex** | Renews itself while you use it | Renews it when the last renewal is more than 5 days old, without running a task |
| **Antigravity** | Google does not name a date for it. Google sign-ins in general can stop after 6 months without use. | Uses it once a day, which renews it |
| **API keys** | Until the provider or you end them | Checks the key where the provider has a free check |

- **When a sign-in ends soon or stopped working**, the Accounts page says so at the top, with a link to sign in again. With [Telegram](telegram.md) you also get one message per sign-in.
- **The panel must be running** for this, for example with `a2a-panel autostart enable`. A computer that is off for months cannot renew anything.
- **Without a connection** the last known state stays, and a2a-panel tries again an hour later.
- From the command line, `a2a-panel accounts list` and `a2a-panel accounts check <id>` show the end date.

### One-year token for Claude

Use it to sign in to Claude only once a year. It uses the same plan and the same limits.

1. In a terminal, run `claude setup-token` and approve it in the browser with the Claude account you want to use. The command prints the token.
2. On the Accounts page, open the three dots on an added Claude account and choose **Use a one-year token**. Or run `a2a-panel accounts token <id>` and pipe the token in: `pbpaste | a2a-panel accounts token claude-2`.

- The token is stored in `accounts/<id>/year-token`, readable only by you. It is never shown again, only its last 4 characters.
- The end date counts one year from the moment you save it, so save the token right after you made it.
- It works for accounts you added, not for the default sign-in. Copies of the account use it too.
- Claude's Remote Control and claude.ai connectors do not work with it.
- **Remove one-year token** deletes it from a2a-panel only. The token itself stays valid until its end, so do not share it.

## API key accounts

Besides signing in, an account can use an API key from a model provider. It runs Claude Code or Codex against that provider, so tasks, teams, token usage and budgets work like any other account. Add one under Accounts, Add account, **Use an API key**: pick the service, paste the key, and a2a-panel fills in the base URL and suggested models from the provider's own setup guide and checks the key where the provider has a free check.

| Runs with | Services |
|---|---|
| Claude Code (`claude`) | Anthropic API, DeepSeek, Kimi (Moonshot AI, international and China), Z.ai GLM, Zhipu GLM (China), MiniMax (international and China), Alibaba Cloud Model Studio (Qwen), OpenRouter, xAI (Grok), Volcengine Ark, and any other Anthropic-compatible endpoint such as a LiteLLM gateway |
| Codex (`codex`) | OpenAI API, Kimi, MiniMax, OpenRouter, Groq, and any other endpoint that speaks the OpenAI Responses API |

- The base URLs and suggested models come from each provider's Claude Code or Codex guide as of November 2026. Model names change often; you can edit them, and the model picker lists the provider's current models where it offers a free model list.
- Codex accounts get their own `config.toml` with a `model_providers` entry; Codex only speaks the Responses API, so providers that only offer Chat Completions cannot run through Codex.
- The service logos come from [LobeHub Icons](https://github.com/lobehub/lobe-icons) (MIT, see `panel/src/assets/service-logos/LICENSE`), and the Anthropic API uses the same Claude glyph as Claude Code (Simple Icons, CC0); they are their owners' trademarks and only identify each service.
- Grok runs with Claude Code, not Codex: xAI refuses what Codex sends for its reasoning models. Grok tasks get the Bash, Read, Edit, Write, Glob, Grep, NotebookEdit, WebFetch and TodoWrite tools, because xAI refuses a request that offers a tool without a `required` list.
- Anthropic says Claude Code is only supported on Claude models. Other providers' Claude Code endpoints are provided and supported by those providers.
- From the command line: `a2a-panel accounts services` lists the services, `printf %s "$KEY" | a2a-panel accounts add deepseek-1 --service deepseek` adds one (the key is read from stdin or `A2A_API_KEY`, never from the command line), and `a2a-panel accounts key <id>` replaces a key.

**Choosing a service.** Each service shows its logo and region, grouped by the CLI it runs with. Type a name such as "qwen" or "deepseek" to filter.

![Add an API key account](screenshots/25-api-key-services.png)

**Key accounts next to sign-in accounts.** A key account shows its service, the last 4 characters of the key, its model and whether the key works. Change key replaces it; there is no sign-in.

![API key accounts on the Accounts page](screenshots/26-api-key-accounts.png)

## Names and Profile Pictures

Account cards show the account's real name and email where the provider makes them available:

| Provider | Name | Email | Photo |
|---|---|---|---|
| Antigravity | Google profile | yes | Google profile photo |
| Codex | from the sign-in token | yes (and plan) | none |
| Claude | display name from the account's `.claude.json` | from `claude auth status` (not with a one-year token) | none |

For Codex the name, email and plan are read locally from the id_token in that account's `auth.json`. For Claude the display name is read from `oauthAccount` in the account's own `.claude.json`, only when its email matches. For Antigravity the email is read from the stored sign-in (agy's keychain entry `gemini`, or its older token file; the newest one wins), and the name and photo come from one request to Google's user-info endpoint with that account's own access token, made after a status check; if the token has expired, the name saved earlier is kept. Tokens are never logged, stored elsewhere or returned by the API; only name, email, plan and the photo are saved. A picture you upload always takes precedence, and removing it shows the provider photo again.

Each account can have a custom avatar picture (PNG, JPEG, WebP, max 512 KB) uploaded via the panel UI or `PUT /api/accounts/:id/avatar`. Uploaded images are validated against their magic byte signatures, stored in `accounts/<id>/avatar.<ext>` (or `accounts/.avatars/<id>.<ext>` for built-in accounts), and served with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'`, and `Cache-Control: no-cache` headers. Deleting an account removes its picture.

Everywhere else in the panel (leader and member pickers, team cards, run details, usage cards) an account shows the same name as its card; a label you typed yourself takes precedence.

## Usage & Budgets

The panel tracks token usage across tasks and monitors provider plan quotas and user-defined token budgets:

- **What a token total means**: for every CLI it is new input plus output. New input is input not read from a prompt cache (for Claude Code it includes cache writes; for Codex it is input minus cached input). Cache reads are recorded separately as `cache_read_tokens`, so totals and budgets compare fairly across Antigravity, Claude Code and Codex.
- **Accounts added again**: usage counts for an added account only from the moment it was created, so an account that reuses the id of a deleted one starts at zero.
- **Provider Quotas**:
  - **Claude Code**: Captures rate limit events and displays unified windows (`5-hour`, `7-day`, `7-day Opus`, `7-day Sonnet`) with utilization percentages and reset times. Status turns `limited` if rate limit status is not allowed or the task encounters a usage limit error.
  - **Codex**: Reads rate limits from the task's own session rollout file under `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*-<thread_id>.jsonl` with `5-hour` and `Weekly` windows. Status turns `limited` when a rate limit reached type is reported.
  - **Antigravity**: Antigravity reports token usage only (no proactive quota API); tasks failing with quota exhaustion or resource capacity errors mark the account as `limited`, until the reset time if the message names one.
- **How old a limit is**: limits arrive only with a task, so the panel, the mini app and `a2a-panel usage` show when each one was last checked. After its reset time a limit is marked as out of date and no longer counts. A limit without a known reset time counts for 7 days.
- **`limited` ends** with the next successful task on that account, or when it is out of date.
- **Token Budgets**:
  - Configure period budgets per account (`day`, `week`, or `month`) with a token threshold (minimum 1,000 tokens). Periods start at 00:00 local time (day: today, week: Monday, month: 1st of month).
  - Set `stop: true` to enforce hard stops: tasks dispatched to that account are refused before spawning if the period budget is exhausted.
  - CLI: `a2a-panel accounts budget <id> --period day|week|month --tokens N [--stop]` and `a2a-panel accounts budget <id> --clear`.
- **Cost Caveat**:
  - Reported cost values represent API list-price equivalents (e.g. from Claude's `total_cost_usd` or `modelUsage`). Accounts with another service, such as OpenRouter or DeepSeek, show tokens only, because Claude Code does not know their prices. Subscriptions are billed per plan, not per token.
- **MCP Tool `a2a_account_usage`**:
  - Summarizes usage, quota windows, and budget capacity for each configured account in a single line, allowing a coordinating leader to pick an account with available room.

## CLI Account Commands

```bash
a2a-panel accounts                     # list accounts and their status
a2a-panel accounts add my-claude --provider claude --label "Personal Claude"
a2a-panel accounts login my-claude     # start sign-in flow
a2a-panel accounts check my-claude     # check sign-in status against provider CLI
a2a-panel accounts duplicate my-claude --count 3   # three more agents with the same sign-in
a2a-panel accounts budget my-claude --period day --tokens 50000 --stop
a2a-panel accounts budget my-claude --clear
a2a-panel accounts logout my-claude    # sign out
a2a-panel accounts delete my-claude    # sign the account out, then remove its folder
a2a-panel usage --days 30              # token usage totals, quota windows and budgets
```

The built-in accounts `agy`, `claude` and `codex` are the sign-ins those tools use on this computer, also outside a2a-panel. Signing one of them in or out replaces that sign-in, so the CLI asks for `--yes` (`a2a-panel accounts login claude --yes`) and the panel asks for confirmation. To add another account next to it, use `accounts add` or **Add account** instead.

## Screenshots

Emails are masked in these screenshots.

**Accounts.** Several accounts per CLI, each with its own name, photo, sign-in state and usage. Built-in accounts are your default sign-ins; added accounts sit next to them.

![Accounts page](screenshots/18-accounts.png)

**Add account.** Pick the CLI and sign in with its own login, or use an API key from DeepSeek, Kimi, GLM, MiniMax, Qwen, OpenRouter, Anthropic, OpenAI and others. A new account never replaces an existing sign-in.

![Add account dialog](screenshots/19-add-account.png)

**Usage.** Tokens per account (new input plus output), plan quota where the provider reports it, budgets and daily activity.

![Usage page](screenshots/20-usage.png)

[Back to the README](../README.md)
