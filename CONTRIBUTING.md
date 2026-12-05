# Contributing

Contributions are welcome — whether you are adding a new open-source router preset, improving the React web panel, or enhancing the Rust/Tauri desktop app.

## Project layout

- `src/` — Zero-dependency Node.js backend, MCP server, CLI, and HTTP/SSE dashboard server.
- `panel/` — React + TypeScript + Ant Design + Vite frontend shared by both web and desktop.
- `desktop/` — Lightweight Rust + Tauri v2 native desktop wrapper (macOS & Ubuntu).
- `packaging/` — Homebrew Cask formula and desktop packaging helpers.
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
| `npm test` | Backend unit & integration tests (including `test/gateways.test.js` for Free Claude Code, 9Router, Ollama, LiteLLM) |
| `npm run test:ui` | React component & UI interaction tests via Vitest + React Testing Library |
| `npm run test:desktop` | Rust desktop unit tests (`cargo test` in `desktop/`) |
| `npm run test:all` | Runs all of the above in sequence |

A test should be able to fail: verify it fails against the code it covers before relying on it.

## Desktop development (macOS & Ubuntu)

- **Ubuntu**: install WebKitGTK / GTK / AppIndicator dependencies once with `./scripts/install-ubuntu-deps.sh`.
- **macOS**: install Rust (`brew install rustup` or `rustup.rs`) and Node.js (`brew install node`).
- Run locally: `npm run dev:desktop`
- Build optimized binary: `npm run build:desktop`
- Check Rust style before opening a PR:
  ```bash
  cargo fmt --manifest-path desktop/Cargo.toml -- --check
  cargo clippy --manifest-path desktop/Cargo.toml --all-targets -- -D warnings
  ```

See [docs/desktop.md](docs/desktop.md) and [docs/gateways.md](docs/gateways.md) for architecture details and how to add a new open-source router in ~15 lines.

## Pull requests

- Keep each PR focused on one concern and explain what it fixes or adds.
- Include or update unit/UI/Rust tests for behavior changes.
- Run `npm run test:all` and, for panel changes, `npm --prefix panel run build`.

## CI

Every push and pull request runs `.github/workflows/ci.yml`:
1. Consistency and npm tarball hygiene checks (`npm run check` + `npm pack --dry-run`)
2. Web panel UI tests (`npm --prefix panel run test`) and production build
3. Backend unit/integration test matrix across Ubuntu, macOS, and Windows (Node 20 & 22)
4. Rust formatting, `clippy`, `cargo test`, and optimized release binary build on Ubuntu and macOS

See [RELEASING.md](RELEASING.md) for how version tags publish npm packages, `.dmg` / `.deb` / `AppImage` installers, and the updated Homebrew Cask.
