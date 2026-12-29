# Uninstall

Run the steps in this order: the first ones use the `a2a-panel` command, which the later ones remove.

**1. Stop the server and turn off start at login.**

```bash
a2a-panel autostart disable    # removes the LaunchAgent / systemd user service and stops it
a2a-panel server stop          # stops a server you started by hand, if one is running
```

**2. Remove it from Claude Code.**

```bash
claude mcp remove a2a-panel
claude mcp remove agy-bridge   # only if you used the old name
```

Restart Claude Code (or run `/mcp`) so the `a2a_*` tools disappear.

**3. Remove the program.**

```bash
npm uninstall -g a2a-panel     # if you installed it from npm
npm unlink -g a2a-panel        # if you ran "npm link" in a clone
rm -rf ~/path/to/a2a-panel     # if you cloned it: delete the clone folder (this also deletes its data)
```

With Docker, skip these steps and run this in the folder with `compose.yaml`. It also deletes the data of step 4:

```bash
docker compose down --volumes --rmi all
```

**4. Delete your data (optional).** This is your task history, token usage, presets, settings (including a Telegram bot token) and the access token. Keep it if you might reinstall.

| Installed from | Data folder |
|---|---|
| npm | `~/.a2a-panel` (or `~/.agy-bridge` if you used the old name) |
| A clone | the clone folder itself: `logs/`, `presets/`, `token`, `settings.json`, `telegram-*.json`, `server.log`, `server.err` (removed with the folder in step 3) |
| `A2A_HOME` set | the folder it points to |

```bash
rm -rf ~/.a2a-panel ~/.agy-bridge     # npm install data
rm -rf ~/Library/Logs/a2a-panel        # macOS start-at-login logs
```

**5. Project files (optional).** If you added `.agy/preferences/` to a repository, those files belong to that repository. Delete them there if you no longer want them.

Nothing else is installed. `a2a-panel` doesn't change the Antigravity CLI (`agy`), its sign-in, or your Claude Code settings beyond the MCP registration removed in step 2.

[Back to the README](../README.md)
