# Plugin reference

Everything a plugin may contain, receive and send. New here? Start with [Build a plugin](build-a-plugin.md).

## Fields of `plugin.json`

| Field | Rule |
| --- | --- |
| `$schema` | Optional. `https://a2apanel.com/schemas/plugin.json` lets your editor check the file. |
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

## Limits of `index.html`

`index.html` may have up to 1 MB. These things do not work in it:

- `<a>`, `<area>`, `<link>`, `<iframe>`, `<object>`, `<embed>` and `<base>`. Use a `<button>` and the `open` message instead of a link.
- `onclick="…"` and other handlers inside HTML. Use `addEventListener`.
- `eval`, `new Function`, workers, `document.write`, `DOMParser`, and scripts that are created later. `innerHTML` works, without the elements above.
- `localStorage` and cookies.

## Messages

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

## Commands for plugin authors

| Command | What it does |
| --- | --- |
| `a2a-panel plugin create <id>` | Makes a folder with a working plugin. `--name` and `--author` fill in those fields. It never overwrites a folder. |
| `a2a-panel plugin add <folder>` | Installs the plugin from the folder into your panel. |
| `a2a-panel plugin check <folder>` | Checks one plugin, or all plugins in a folder. **mistake** stops an install, **advice** does not. Ends with exit code 1 if there is a mistake, so you can use it in CI. |
| `a2a-panel plugin build-market <folder>` | Checks all plugin folders in it and writes `market.json`. Says when a plugin changed but kept its version. `--check` writes nothing and fails if `market.json` is out of date. |

These commands need a2a-panel 0.8.0 or newer.

## `market.json`

`build-market` writes this file. Do not edit it by hand:

```json
{
  "schema": 1,
  "plugins": [
    { "id": "hello-agents", "name": "Hello Agents", "version": "1.0.0", "…": "all fields of plugin.json", "bytes": 1834, "sha256": "…" }
  ]
}
```

- The page of each plugin is loaded from `<id>/index.html` beside `market.json`. If its size or checksum differs, nothing is installed.
- A list may have up to 500 plugins and 1 MB. Entries with a mistake are left out.
- Schema: `https://a2apanel.com/schemas/market.json`.
