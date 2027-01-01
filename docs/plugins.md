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

They need a2a-panel 0.7.0 or newer. Older versions do not show them.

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

## More markets

Other developers can offer plugins in their own market. In the panel, press **Add a market** and enter the GitHub repository as `owner/repo`, or the https address of a `market.json`. In a terminal:

```bash
a2a-panel plugin market add owner/repo
a2a-panel plugin market list
a2a-panel plugin market remove owner/repo
```

This needs a2a-panel 0.8.0 or newer. You can add up to 10 markets.

**a2a-panel does not check the plugins of markets you add.** They run in the same closed frame as all others. Still, look at who offers them and what they want to see.

- The name of a market is always made from its address. A market cannot choose the name of another one.
- Each plugin is updated only from the market it came from.
- If two markets have a plugin with the same id, the main market wins, then the one you added first. The other one is left out, and the page says so.
- If a market does not answer, the others still work.
- When you remove a market, its plugins stay installed without updates.
- An AI that changes your settings needs your approval to add a market.

## Make your own

- [Build a plugin](build-a-plugin.md): two files, from an empty folder to a page in your panel
- [Plugin reference](plugin-reference.md): every field, message and limit
- [Share a plugin](share-a-plugin.md): in your own market, or in the a2a-panel market
