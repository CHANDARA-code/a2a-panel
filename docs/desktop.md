# Desktop App (Rust + Tauri v2)

`a2a-panel` ships a lightweight native desktop application built with **Rust** and **Tauri v2**. Unlike Electron apps, it uses your operating system's native WebView (WKWebView on macOS, WebKitGTK on Ubuntu) and zero heavy HTTP crates in Rust, keeping the release binary tiny (~3.2 MB stripped on Apple Silicon) and memory footprint minimal.

## Features

- **Native system tray / menu bar**: Show/hide the panel, open in your browser, restart the local server, or quit cleanly.
- **Smart daemon attachment**: Attaches to an existing `a2a-panel` server on `127.0.0.1:5188` if one is already running (e.g., via `a2a-panel autostart enable`), or manages a private background Node process that shuts down cleanly when you quit the app.
- **macOS & Ubuntu native UX**: Closing the window hides to the menu bar on macOS (`Cmd+Q` quits); `.deb` and `AppImage` bundles integrate cleanly with Ubuntu desktops.
- **Same security model**: Binds strictly to loopback (`127.0.0.1`, `localhost`, or `::1`), preserves `X-A2A-Token` CSRF protection, and validates external URLs before opening.

## Install

### macOS (Homebrew)

Install from a GitHub release using the included Homebrew Cask formula (`packaging/homebrew/a2a-panel.rb`):

```bash
# From a release artifact or tap:
brew install --cask packaging/homebrew/a2a-panel.rb
```

This installs **A2A Panel.app** into `/Applications`, ensures `node` is installed, and links the `a2a-panel` CLI into your `PATH`.

### Ubuntu (`.deb` / `AppImage`)

Download the `.deb` or `.AppImage` from the [GitHub Releases](https://github.com/CHANDARA-code/a2a-panel/releases) page:

```bash
# Debian / Ubuntu .deb package:
sudo apt install ./A2A.Panel_<version>_amd64.deb

# Or run the portable AppImage directly:
chmod +x A2A.Panel_<version>_amd64.AppImage
./A2A.Panel_<version>_amd64.AppImage
```

## Build from source

### Prerequisites

- **Node.js 18+** (`brew install node` or `sudo apt install nodejs npm`)
- **Rust 1.88+** (`curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh` or `brew install rustup`)
- **Ubuntu only**: install native WebKitGTK / GTK / AppIndicator libraries:
  ```bash
  ./scripts/install-ubuntu-deps.sh
  ```

### Development & optimized release build

```bash
# 1. Install and build the web panel
npm --prefix panel ci
npm --prefix panel run build

# 2. Run in development mode
npm run dev:desktop

# 3. Build an optimized small release binary
npm run build:desktop
ls -lh desktop/target/release/a2a-panel-desktop

# 4. Build platform installers (.dmg on macOS, .deb + .AppImage on Ubuntu)
cargo install tauri-cli --version "^2" --locked
npm run build:desktop:prepare
cd desktop && cargo tauri build
```

## Binary size & performance optimizations

The release profile in `desktop/Cargo.toml` is tuned for minimal footprint and fast startup:

- `opt-level = "z"` — optimizes generated machine code for size
- `lto = "fat"` — whole-program link-time optimization and dead-code elimination
- `codegen-units = 1` — maximizes inlining and optimization opportunities
- `panic = "abort"` — removes unwinding tables
- `strip = "symbols"` — strips debug symbols from the final binary
- Pure `std::net::TcpStream` health check — avoids pulling in heavy HTTP/TLS Rust crates
