# Share a plugin

There are two ways. You can use both.

| | Your own market | The a2a-panel market |
| --- | --- | --- |
| Who decides | You | We read every version before it is merged |
| Who sees it | People who add your market | Everyone, and [a2apanel.com/plugins](https://a2apanel.com/plugins) |
| What people are told | "a2a-panel did not check this plugin" | Nothing extra |
| Good for | Your team, experiments, many quick versions | Plugins that are useful to many people |

## Your own market

A market is a public GitHub repository, or any https address. Nobody has to approve it. You and the people who use it need a2a-panel 0.8.0 or newer.

1. Create a repository, for example `you/my-plugins`, and put each plugin into its own folder:

   ```text
   my-plugins/
   ├── hello-agents/
   │   ├── plugin.json
   │   └── index.html
   └── market.json      (written in the next step)
   ```

2. Write the list, then commit and push everything:

   ```bash
   a2a-panel plugin build-market .
   ```

3. Tell people to add your market. In the panel: **Plugins → Add a market**, then `you/my-plugins`. Or in a terminal:

   ```bash
   a2a-panel plugin market add you/my-plugins
   a2a-panel plugin install hello-agents
   ```

`market.json` must be in the main folder of the default branch. Is it somewhere else, or not on GitHub? Then people add its full address, like `https://example.com/plugins/market.json`.

**Updates**: raise `version` in `plugin.json`, run `build-market`, push. GitHub may show the old files for up to 5 minutes. In this time an install can say that the checksum does not match; nothing is installed then.

**Check every push** with GitHub Actions. Save this as `.github/workflows/check.yml`:

```yaml
name: check
on: [push, pull_request]
permissions:
  contents: read
jobs:
  plugins:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 22
      - run: npx --yes a2a-panel plugin check .
      - run: npx --yes a2a-panel plugin build-market . --check
```

## The a2a-panel market

The market is the folder [`plugins/`](../plugins) in this repository.

1. Fork the repository and make your plugin in `plugins/`:

   ```bash
   git clone https://github.com/YOU/a2a-panel.git
   cd a2a-panel/plugins
   node ../cli.js plugin create hello-agents --author "Your name"
   ```

2. Try it in your panel with `node ../cli.js plugin add hello-agents`.
3. In the main folder, run `node cli.js plugin check plugins`, then `node scripts/build-market.js`.
4. Open a pull request with the [plugin checklist](../.github/PULL_REQUEST_TEMPLATE/plugin.md) as its text. The checks run by themselves and list what changed.

### What we accept

- It does what its summary says, and it is useful to people who do not know you.
- The code can be read: no minified code, and no packed or encoded code. Pictures and fonts as `data:` are fine.
- It asks only for data it shows or uses.
- It works with the keyboard, in light and dark, on a phone, and when the lists are empty or missing.
- It has an open-source license, and you may share everything in it. No logos or names that make people think it comes from someone else.
- No advertising, and no begging for stars, money or sign-ups.

### After it is in

- **Updates** go the same way: a pull request with a higher `version`. We read each one. A change without a higher version is refused by the checks.
- **It is yours.** Only you, or someone you name in the pull request, may change it. We change it ourselves only to fix a security problem or to keep it working with a new a2a-panel, and we tell you.
- **Handing it over**: say so in an issue from your account. Without a reply from you for 60 days, someone else may take over a broken plugin under a new id.
- **Removal**: ask for it at any time. We also remove plugins that break these rules, are not safe, or stay broken for 60 days. People who installed it keep it until they remove it, but get no updates.
- **Moving from your market**: people who installed it from your market remove it once and install it again. An update never switches to another market by itself.

The three gateway plugins are made from the files in `scripts/gateway-plugins/`. Change them there and run `node scripts/build-gateway-plugins.js` first.

## Report a plugin

Something harmful or misleading in a plugin? [Report it](https://github.com/CHANDARA-code/a2a-panel/issues/new?template=plugin_report.yml). If the report explains how to attack people, use [a private report](https://github.com/CHANDARA-code/a2a-panel/security/advisories/new) instead. We can remove a plugin only from the a2a-panel market. For another market, also write to its owner.
