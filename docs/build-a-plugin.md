# Build a plugin

A plugin is one folder with two files. You need no framework, no build step and no account.

## Start with a working plugin

```bash
a2a-panel plugin create hello-agents --author "Your name"
a2a-panel plugin add hello-agents
```

The first command makes the folder `hello-agents` with a page that lists the agents at work, in light and dark. The second one puts it into your panel: open **Plugins** and press **Open**. This needs a2a-panel 0.8.0 or newer. With an older version, create the two files below yourself.

After a change, run `plugin add` again and press **Reload** on the plugin page. Before you share it, let a2a-panel look for mistakes:

```bash
a2a-panel plugin check hello-agents
```

It names everything that stops an install, and everything that does not work in a plugin: network requests, storage, `onclick="…"`, data you ask for but never use.

## The two files

`plugin.json`:

```json
{
  "$schema": "https://a2apanel.com/schemas/plugin.json",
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

With the `$schema` line, VS Code and other editors explain each field and mark mistakes while you type.

## What to know before you start

- The page runs in a closed frame: no network, no files, no storage. Everything it shows comes from the panel. See [what a plugin can and cannot do](plugins.md#what-a-plugin-can-and-cannot-do).
- Name only the data you need under `reads`. People see the list before they install.
- `theme` tells you whether the panel is light or dark, and `reducedMotion` whether to keep still.
- Lists can be empty or missing. Show something useful when nobody is working.
- Use real buttons, so the page works with the keyboard and a screen reader.

All fields, messages and limits: [Plugin reference](plugin-reference.md). When it works, [share it](share-a-plugin.md).
