# Contributing

Contributions are welcome — whether you are adding a new open-source router preset, improving the React web panel, or enhancing the Rust/Tauri desktop app.

| You want to … | Start here |
|---|---|
| make or share a plugin | [Build a plugin](docs/build-a-plugin.md) and [Share a plugin](docs/share-a-plugin.md). You do not need to understand the rest of this repository |
| correct or add documentation | Edit the file in `docs/`. See [Website and documentation](#website-and-documentation) |
| fix a bug | An issue with the label `good first issue` or `help wanted`, or your own. Small fixes need no issue first |
| add a feature | Open an issue first, so that you do not build something that is not merged |

Please follow our [code of conduct](CODE_OF_CONDUCT.md).

## Project layout

- `src/` — Zero-dependency Node.js backend, MCP server, CLI, and HTTP/SSE dashboard server.
- `panel/` — React + TypeScript + Ant Design + Vite frontend shared by both web and desktop.
- `desktop/` — Lightweight Rust + Tauri v2 native desktop wrapper (macOS, Ubuntu, and Windows).
- `packaging/` — Homebrew Cask (macOS), Scoop manifest (Windows), and desktop packaging helpers.
- `plugins/` — The a2a-panel plugin market. `market.json` is written by `node scripts/build-market.js`.
- `docs/` — The documentation, also shown on [a2apanel.com](https://a2apanel.com/docs).
- `website/` — The website a2apanel.com (Docusaurus). Not part of the npm package.
- `test/` — Node.js unit and integration tests using fake CLIs (no real agent quota used).

## Quick setup

```bash
git clone https://github.com/CHANDARA-code/a2a-panel.git a2a-panel
cd a2a-panel
npm --prefix panel ci
npm run test:all
```

The Node backend has zero runtime dependencies. Only `panel/` (React UI + Vitest UI tests) and `desktop/` (Rust/Tauri) manage dependencies in their own folders.

## Running tests

| Command | What it runs |
|---|---|
| `npm run check` | Syntax checks, role/persona consistency, version alignment (`package.json`, `Cargo.toml`, `tauri.conf.json`, Homebrew Cask) |
| `npm run test:journeys` | The mini app and Agent Office in a real browser: slow and broken connections, lost answers, busy teams, cancelled and failed tasks, damaged data. Needs Node 22, Chrome or Edge, and `npm run build:panel` first |
| `npm run test:firefox` | The same browser tests in Firefox |
| `npm run test:safari` | The same browser tests in Safari, on a Mac |
| `npm run test:iphone` | The mini app tests in Safari on a new iPhone simulator, on a Mac with Xcode |
| `npm test` | Backend unit & integration tests (including `test/gateways.test.js` for Free Claude Code, 9Router, Ollama, LiteLLM) |
| `npm run test:ui` | React component & UI interaction tests via Vitest + React Testing Library |
| `npm run test:desktop` | Rust desktop unit tests (`cargo test` in `desktop/`) |
| `npm run test:all` | Runs all of the above in sequence |

A test should be able to fail: verify it fails against the code it covers before relying on it.

### Browser tests in Firefox and Safari

- **Firefox** runs without a window. It is looked for in the usual places; set `A2A_TEST_BROWSER=/path/to/firefox` to use another one.
- **Safari** opens real windows, one test after the other. Allow it once with `safaridriver --enable`, and don't use the Mac during the run: a window that loses the focus makes tests fail.
- **iPhone** creates its own simulator and deletes it at the end. A new simulator keeps the Mac busy for minutes, and the tests wait until it is calm. Plan 10 to 15 minutes and start nothing heavy beside it.
- Tests that a browser can't run are skipped, and the output says why. For example, Safari has no offline mode for tests. Neither browser can pretend to be a slow phone, so that one test runs there at normal speed.
- The tests give all browsers the same commands. What they mean in each browser is in [test/browsers](test/browsers). When a new test needs something a browser can't do, add the reason to `cannot` in the file of that browser, and use it in the test: `skip: missing || cannot('be offline')`.

Pull requests run the tests in Chrome and Firefox. Safari is only tested by hand, so run it before a release.

## Desktop development (macOS, Ubuntu & Windows)

- **Ubuntu**: install WebKitGTK / GTK / AppIndicator dependencies once with `./scripts/install-ubuntu-deps.sh`.
- **macOS**: install Rust (`brew install rustup` or `rustup.rs`) and Node.js (`brew install node`).
- **Windows**: install Visual Studio Build Tools (C++ workload), Rust (`winget install Rustlang.Rustup`), and Node.js (`winget install OpenJS.NodeJS.LTS`).
- Run locally: `npm run dev:desktop`
- Build optimized binary: `npm run build:desktop`
- Check Rust style before opening a PR:
  ```bash
  cargo fmt --manifest-path desktop/Cargo.toml -- --check
  cargo clippy --manifest-path desktop/Cargo.toml --all-targets -- -D warnings
  ```

See [docs/desktop.md](docs/desktop.md) and [docs/gateways.md](docs/gateways.md) for architecture details and how to add a new open-source router in ~15 lines.

## Website and documentation

Write in `docs/`. The website shows these files, so there is no second copy. Words and links must work in both places: link to other pages as `teams.md`, and to other files of the repository as `../plugins`.

```bash
cd website
npm ci
npm start          # the website on http://localhost:3000, with your changes
npm run build
npm test           # links, headers, schemas, and the pages in a real browser
```

- A new page also needs a line in `website/docs-meta.mjs` and in `website/sidebars.js`.
- `docs/` is what comes next. Readers see the pages of the newest release first, which are frozen in `website/versioned_docs`. Correct a mistake in both places.
- How to release a new version of the documentation and how to deploy: [website/README.md](website/README.md).

## Pull requests

- Keep each PR focused on one concern and explain what it fixes or adds.
- Include or update unit/UI/Rust tests for behavior changes.
- Run `npm run test:all` and, for panel changes, `npm --prefix panel run build`.

## CI

Every push and pull request runs `.github/workflows/ci.yml`:
1. Consistency and npm tarball hygiene checks (`npm run check` + `npm pack --dry-run`)
2. Web panel UI tests (`npm --prefix panel run test`) and production build
3. Backend unit/integration test matrix across Ubuntu, macOS, and Windows (Node 20 & 22)
4. Rust formatting, `clippy`, `cargo test`, and optimized release binary build on Ubuntu, macOS, and Windows

A pull request that changes a plugin also gets a list of what changed: version, size, new permissions. Changes to `docs/`, `plugins/` or `website/` build and test the website (`.github/workflows/website.yml`).

## Who decides

[@CHANDARA-code](https://github.com/CHANDARA-code) maintains the project: reviews and merges pull requests, publishes releases and plugins, and owns the accounts for npm, Docker, Homebrew, Scoop and the website. Nobody else has write access. Decisions are made in public issues and pull requests. People who contribute well for some time can become maintainers; they are asked in public, need two-factor authentication, and start with the smallest rights that are enough.

See [RELEASING.md](RELEASING.md) for how version tags publish npm packages, `.dmg` / `.deb` / `AppImage` / `.exe` / `.msi` installers, the Homebrew Cask, and the Windows Scoop manifest.
