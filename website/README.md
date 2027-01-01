# The website a2apanel.com

Built with [Docusaurus](https://docusaurus.io) and served by [Cloudflare Workers](https://developers.cloudflare.com/workers/static-assets/) as plain files. The documentation comes from [`../docs`](../docs), the plugin pages from [`../plugins`](../plugins) and the changelog from [`../CHANGELOG.md`](../CHANGELOG.md). Edit them there.

## Work on it

Node.js 22 or newer.

```bash
npm ci
npm start
```

| Command | What it does |
|---|---|
| `npm start` | The website on your computer; changes show at once. Search works only after a build |
| `npm run build` | Writes the finished website to `build/`. Stops at a broken link |
| `npm test` | Checks the built website: pages, headers, schemas, and the site in Chrome |
| `npm run preview` | The built website with the same rules as on Cloudflare |

The browser tests start the built website by themselves. To run them against the real one: `A2A_SITE=https://a2apanel.com node --test test/journey.test.mjs`.

## What is where

- `docs-meta.mjs`: title and description of every documentation page. `sidebars.js`: their order.
- `src/pages/`: start page, plugin gallery. `src/css/`: colors and type.
- `src/theme/`: parts of Docusaurus that we replace: the light and dark switch, and the page for missing addresses.
- `scripts/prepare.mjs`: runs before the build and writes the plugin previews and the changelog page.
- `scripts/finish.mjs`: runs after the build and writes the security headers.
- `static/schemas/`: the schemas that editors use for `plugin.json` and `market.json`. `test/schemas.test.mjs` compares them with the rules of the program. Their addresses must never change.
- `www/`: sends `www.a2apanel.com` to `a2apanel.com`.

Plugin previews are the real plugin pages with invented data. They run in a closed frame and cannot reach the network or the website.

## Versions of the documentation

`../docs` is what comes next: readers find it under **Next**, and search engines skip it. The pages in `versioned_docs/` belong to a release. Readers see the newest release first.

When a new minor version is released, for example 0.8.0:

```bash
npm run docs:version -- 0.8
npm run build && npm test
```

Commit the new folder. Patch releases have no pages of their own: correct the pages of their minor version.

## Deploy

Only the maintainer can deploy. It needs a sign-in to the Cloudflare account that owns the domain (`npx wrangler login`).

```bash
npm run deploy
```

It builds, tests, and only then uploads the website and the `www` redirect. To go back to an earlier version: `npx wrangler rollback`.
