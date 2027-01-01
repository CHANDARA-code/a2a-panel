# Open-Source Routers & Local Proxy Gateways

Both the **Web Panel** and the **Desktop App** let you connect local open-source routers and proxy gateways so Claude Code and Codex tasks run through your own free/local/multi-provider setup — with live connection testing and automatic `/v1/models` discovery.

## Supported out of the box

| Service ID | Tool | Engine | Default URL | Key required? |
|---|---|---|---|---|
| `free-claude-code` | [Alishahryar1/free-claude-code](https://github.com/Alishahryar1/free-claude-code) | Claude Code | `http://127.0.0.1:8082` | Optional (`freecc`) |
| `9router` | [decolua/9router](https://github.com/decolua/9router) | Claude Code | `http://localhost:20128` | Yes, unless you turned the key check off in 9Router |
| `9router-codex` | [decolua/9router](https://github.com/decolua/9router) | Codex | `http://localhost:20128/v1` | Yes, unless you turned the key check off in 9Router |
| `omniroute` | [cheaper-inference/OmniRoute](https://github.com/cheaper-inference/OmniRoute) | Claude Code | `http://127.0.0.1:20128` | Required |
| `omniroute-codex` | [cheaper-inference/OmniRoute](https://github.com/cheaper-inference/OmniRoute) | Codex | `http://127.0.0.1:20128/v1` | Required |
| `claude-code-router` | [musistudio/claude-code-router](https://github.com/musistudio/claude-code-router) | Claude Code | `http://127.0.0.1:3456` | Optional (`ccr`) |
| `litellm` | [LiteLLM Proxy](https://docs.litellm.ai/docs/tutorials/claude_responses_api) | Claude Code | `http://127.0.0.1:4000` | Optional (`sk-litellm`) |
| `ollama` | [Ollama](https://docs.ollama.com/integrations/claude-code) | Claude Code | `http://127.0.0.1:11434` | Optional (`ollama`) |
| `custom-anthropic` | Any Anthropic Messages-compatible proxy | Claude Code | Custom | Required |
| `custom-openai` | Any OpenAI Responses-compatible proxy | Codex | Custom | Required |

OmniRoute, OpenRouter and 9Router also have a [plugin](plugins.md#omniroute-openrouter-and-9router): a page with the setup steps, your accounts and their tasks.

## Quick setup in the Web or Desktop App

1. Open the **Accounts** tab and click **Add account**.
2. Choose **Connect an open-source router or local proxy**.
3. Click a quick-pick preset (for example **Free Claude Code** or **9Router (Claude Code)**).
4. Click **Test & discover** next to the Base URL to verify the local proxy is reachable and populate the model picker automatically.
5. Leave the API key blank for default local tokens, or paste your gateway API key if proxy authentication is enabled, then click **Connect and check**.

## Quick setup from the CLI

```bash
# List all cloud providers and open-source local gateways
a2a-panel accounts services

# Connect Free Claude Code (uses default local token "freecc" automatically)
a2a-panel accounts add fcc-1 --service free-claude-code

# Connect 9Router for Claude Code, with the key from its dashboard
printf %s "$NINE_ROUTER_KEY" | a2a-panel accounts add nine-1 --service 9router

# Connect 9Router for Codex
a2a-panel accounts add nine-codex --service 9router-codex --model kr/claude-sonnet-4.5

# Connect OmniRoute for Claude Code and for Codex (model "auto" unless you pass --model)
printf %s "$OMNIROUTE_KEY" | a2a-panel accounts add omni-1 --service omniroute
printf %s "$OMNIROUTE_KEY" | a2a-panel accounts add omni-codex --service omniroute-codex

# Run a delegated task through your local gateway
a2a-panel run web-engineer "Add unit tests for the login form" --account fcc-1
```

## Contributing a new open-source router

Adding another open-source Anthropic or OpenAI-compatible router takes ~15 lines:

1. Add a service entry with `category: 'gateway'` in [`src/api-services.js`](../src/api-services.js).
2. Optionally add a matching icon branch in [`panel/src/components/ServiceLogo.tsx`](../panel/src/components/ServiceLogo.tsx).
3. Add a test case in [`test/gateways.test.js`](../test/gateways.test.js) and run `npm run test:all`.
