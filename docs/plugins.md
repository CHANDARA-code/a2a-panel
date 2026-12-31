# Plugins

Plugins add extra pages to the panel. a2a-panel itself stays small: no plugin comes with it, and each one is downloaded only when you install it.

Open **Plugins** in the panel, pick one and press **Install**. In a terminal:

```bash
a2a-panel plugin list                 # what is installed, and what the market offers
a2a-panel plugin install agent-office
a2a-panel plugin remove agent-office
```

## Agent Office

The first plugin shows your agents as people in a small pixel office. Each project gets a room. They type while they work, call you when they need you, take a break and go home when the work is done.

![Agent Office](screenshots/agent-office.png)

- Click a person to see the task, open it in the panel or say hi. Drag people around if you like; they walk back to their desk.
- The robot at the front desk brings approvals. Click it to open them.
- **People** shows the same as a list, **Demo** plays an example day.
- It rests while you look at another tab, and moves nothing if your system asks for less motion.

## OmniRoute, OpenRouter and 9Router

Three plugins for people who send Claude Code or Codex through a gateway. Install only the one you use:

```bash
a2a-panel plugin install omniroute
a2a-panel plugin install openrouter
a2a-panel plugin install 9router
```

They need a version of a2a-panel after 0.7.0-rc.4. Older versions do not show them.

Each page has the setup steps, **Connect Claude Code** and **Connect Codex**, the state of your accounts with this service, and the tasks that ran through it. The plugin never sees your key: **Connect** opens a window of the panel, and you paste the key there. a2a-panel does not install or start a gateway for you.

Your prompts and your code go through the gateway to the provider that answers. Check that the terms of that provider allow this.

### OmniRoute

[OmniRoute](https://github.com/cheaper-inference/OmniRoute) runs on your computer and picks one of your providers for each request. With Docker, open to this computer only:

```bash
docker run -d --name omniroute --restart unless-stopped --stop-timeout 40 -p 127.0.0.1:20128:20128 -v omniroute-data:/app/data cheaperinference/omniroute:latest
```

Open `http://localhost:20128`, choose a password, connect a provider and create a key under **API Keys**. The account starts with the model `auto`.

### OpenRouter

[OpenRouter](https://openrouter.ai) is a hosted service. Create a key at [openrouter.ai/settings/keys](https://openrouter.ai/settings/keys) and connect it. Every task uses your credits, so give the key a limit.

### 9Router

[9Router](https://github.com/decolua/9router) runs on your computer:

```bash
npm install -g 9router
9router --host 127.0.0.1
```

Open `http://localhost:20128`, sign in with `123456`, change that password, connect a provider and create a key. With Docker, start it with `-e INITIAL_PASSWORD=…`, because 9Router refuses its first password there. The page of the plugin shows the whole command.

OmniRoute and 9Router use the same port. To run both, start one on another port and change the address in its account.

## What a plugin can and cannot do

A plugin is one HTML page. It runs in a closed frame inside the panel:

- It never gets your panel token and cannot call the panel, start tasks or approve anything.
- It has no network access. It cannot load anything from the internet or send anything there.
- It cannot read files, cookies or the storage of the panel.
- It gets only the information it names under `reads`. The market shows this before you install it.
- It may ask the panel to open a task, a session, the approvals or the accounts, and, for the services it names, the window that adds an account or starts a task. The panel then shows its own page, and you decide there.

The browser enforces this with a sandboxed frame and a strict content security policy. In front of every script the panel puts a small guard that takes away what these rules do not cover, such as WebRTC and links.

What remains possible: a plugin can use processor time while its page is open; close the page to stop it. In browsers without the `Connection-Allowlist` header, a plugin that tries to leave its frame can cause one lookup of an outside address. The panel notices this, stops the plugin and tells you.

Every download is compared with the checksum in the market list. If it does not match, nothing is installed.

## Write your own plugin

Create a folder with two files.

`plugin.json`:

```json
{
  "id": "hello-agents",
  "name": "Hello Agents",
  "version": "1.0.0",
  "summary": "Says how many agents are working.",
  "author": "Your name",
  "license": "MIT",
  "homepage": "https://github.com/you/hello-agents",
  "reads": ["tasks"],
  "accent": "#d46f49",
  "art": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 320 180\"><rect width=\"320\" height=\"180\" fill=\"#d46f49\"/></svg>"
}
```

`index.html`, with all styles, scripts and pictures inside the file:

```html
<!doctype html>
<meta charset="utf-8">
<h1 id="count">…</h1>
<script>
  addEventListener("message", (event) => {
    if (event.source !== parent || event.data?.a2a !== 1 || event.data.type !== "state") return;
    const working = event.data.data.tasks.filter((task) => task.status === "running").length;
    document.getElementById("count").textContent = `${working} working`;
  });
  parent.postMessage({ a2a: 1, type: "ready" }, "*");
</script>
```

Try it in your own panel:

```bash
a2a-panel plugin add ./hello-agents
```

Run the same command again after a change, then press **Reload** on the plugin page.

### Fields of `plugin.json`

| Field | Rule |
| --- | --- |
| `id` | 3 to 40 characters: small letters, digits and `-`. At least one letter, and no `-` at the start. |
| `name` | 1 to 40 characters. |
| `version` | Like `1.2.0`. |
| `summary` | 1 to 160 characters. |
| `author`, `license` | 1 to 60 characters. |
| `homepage` | Optional `https://` address. |
| `reads` | Any of `tasks`, `titles`, `sessions`, `approvals`, `accounts`. |
| `services` | Up to 10 ids of account services, like `openrouter`. Needed with `accounts`. `a2a-panel accounts services` lists them. |
| `accent` | Optional colour like `#d46f49`. |
| `art` | Optional SVG picture for the card, up to 12 KB. It is shown as a picture, so scripts in it do not run. It may be animated. |

`index.html` may have up to 1 MB. These things do not work in it:

- `<a>`, `<area>`, `<link>`, `<iframe>`, `<object>`, `<embed>` and `<base>`. Use a `<button>` and the `open` message instead of a link.
- `onclick="…"` and other handlers inside HTML. Use `addEventListener`.
- `eval`, `new Function`, workers, `document.write`, `DOMParser`, and scripts that are created later. `innerHTML` works, without the elements above.
- `localStorage` and cookies.

### Messages

The plugin sends `{ a2a: 1, type: "ready" }` once. The panel answers with a `state` message, and sends a new one when something changes:

```js
{
  a2a: 1,
  type: "state",
  theme: "dark",
  reducedMotion: false,
  data: { tasks: [], sessions: [], approvals: [] }
}
```

A list is there only if the plugin names it in `reads`.

| `reads` | What the plugin gets |
| --- | --- |
| `tasks` | `id`, `role`, `account`, `provider`, `project` (folder name only), `status`, `startedAt`, `finishedAt`, `updatedAt` of the newest 100 tasks. |
| `titles` | Adds `title` to tasks (first 80 characters of the prompt), to sessions (name) and to approvals. Without it these texts stay in the panel. |
| `sessions` | `id`, `kind`, `account`, `project`, `state`, `createdAt`, `updatedAt` of open sessions. |
| `approvals` | `id`, `kind`, `risk`, `createdAt`, `expiresAt` of waiting approvals. |
| `accounts` | `id`, `label`, `service`, `provider`, `model`, `state` of the accounts that use one of its `services`. Never the key, its last characters or the address. The list is `null` when it could not be loaded, and missing until it is loaded. |

Task `status` is `running`, `completed`, `failed`, `cancelled` or `stale`. Session `state` is `starting`, `working`, `blocked` (waits for you), `idle`, `done`, `error` or `stopped`. Account `state` is `signed-in`, `signed-out` (the key does not work), `error` (no answer) or `unknown`.

The plugin may send:

```js
parent.postMessage({ a2a: 1, type: "open", what: "task", id: "a2a_…" }, "*");
parent.postMessage({ a2a: 1, type: "open", what: "session" }, "*");
parent.postMessage({ a2a: 1, type: "open", what: "approvals" }, "*");
```

A plugin that names `services` may also send these three. The ids must belong to its own services:

```js
parent.postMessage({ a2a: 1, type: "open", what: "accounts" }, "*");
parent.postMessage({ a2a: 1, type: "open", what: "connect", id: "openrouter" }, "*");
parent.postMessage({ a2a: 1, type: "open", what: "new-task", id: "openrouter-1" }, "*");
```

The panel follows an `open` message only right after a click or key press in the plugin.

## Add your plugin to the market

The market is the folder [`plugins/`](../plugins) in this repository.

1. Put your two files into `plugins/<id>/`.
2. Run `node scripts/build-market.js`. It checks the files and writes `plugins/market.json`.
3. Open a pull request.

The three gateway plugins are made from the files in `scripts/gateway-plugins/`. Change them there, run `node scripts/build-gateway-plugins.js`, then step 2.

Every plugin is read by a person before it is merged. Minified code is not accepted, because nobody can review it.

To use a different market, set **Plugin market** under Settings to the address of another `market.json`.
