# Desktop App (Rust + Tauri v2)

`a2a-panel` ships a lightweight native desktop application built with **Rust** and **Tauri v2**. Unlike Electron apps, it uses your operating system's native WebView (WKWebView on macOS, WebKitGTK on Ubuntu, WebView2 on Windows) and zero heavy HTTP/compression crates in Rust, keeping the release binary tiny (~2–3 MB stripped) and memory footprint minimal.

## Features

- **Native system tray / menu bar**: Show/hide the panel, open in your browser, restart the local server, or quit cleanly.
- **Smart daemon attachment**: Attaches to an existing `a2a-panel` server on `127.0.0.1:5188` if one is already running (e.g., via `a2a-panel autostart enable`), or manages a private background Node process that shuts down cleanly when you quit the app.
- **macOS, Ubuntu & Windows native UX**: Closing the window hides to the menu bar on macOS (`Cmd+Q` quits); `.deb` and `AppImage` integrate cleanly with Ubuntu desktops; NSIS `.exe` (LZMA-compressed) and `.msi` installers run cleanly on Windows 10/11 with `CREATE_NO_WINDOW` background daemon spawning.
- **Same security model**: Binds strictly to loopback (`127.0.0.1`, `localhost`, or `::1`), preserves `X-A2A-Token` CSRF protection, and validates external URLs before opening.

## Install

### macOS (Homebrew)

Install directly from the official Homebrew Tap (`CHANDARA-code/homebrew-tap`):

```bash
# Stable release:
brew install --cask CHANDARA-code/tap/a2a-panel

# Beta / release candidate:
brew install --cask CHANDARA-code/tap/a2a-panel-beta
```

This installs **A2A Panel.app** into `/Applications`, ensures `node` is installed, and links the `a2a-panel` CLI into your `PATH`. The app is not signed: if macOS refuses to open it, run `xattr -dr com.apple.quarantine "/Applications/A2A Panel.app"` once.

Update: `a2a-panel update`, then quit A2A Panel and open it again.

### Ubuntu (`.deb` / `AppImage`)

Download the `.deb` or `.AppImage` from the [GitHub Releases](https://github.com/CHANDARA-code/a2a-panel/releases) page:

```bash
# Debian / Ubuntu .deb package:
sudo apt install ./A2A.Panel_<version>_amd64.deb

# Or run the portable AppImage directly:
chmod +x A2A.Panel_<version>_amd64.AppImage
./A2A.Panel_<version>_amd64.AppImage
```

### Windows (`.exe` / `.msi` / Scoop)

Download the LZMA-compressed NSIS installer (`A2A.Panel_<version>_x64-setup.exe`) or enterprise MSI (`A2A.Panel_<version>_x64_en-US.msi`) from [GitHub Releases](https://github.com/CHANDARA-code/a2a-panel/releases), or install via [Scoop](https://scoop.sh):

```powershell
scoop install https://github.com/CHANDARA-code/a2a-panel/releases/latest/download/a2a-panel-scoop.json
scoop update a2a-panel-scoop       # update
scoop uninstall a2a-panel-scoop    # remove the app; your data stays
```

Installed with Scoop before 0.7.0? `scoop update` then stops with "Uninstaller … is missing". Quit A2A Panel and run this once. Your accounts, settings and tasks stay:

```powershell
$old = "$env:LOCALAPPDATA\A2A Panel\uninstall.exe"
Copy-Item $old (scoop prefix a2a-panel-scoop)
Start-Process $old -ArgumentList '/S' -Wait
scoop update a2a-panel-scoop
```

Windows 10/11 already includes Microsoft Edge WebView2 (the installer uses Tauri's tiny bootstrapper if missing) and requires Node.js 18+ (`winget install OpenJS.NodeJS.LTS`).

## Build from source

### Prerequisites

- **Node.js 18+** (`brew install node`, `sudo apt install nodejs npm`, or `winget install OpenJS.NodeJS.LTS`)
- **Rust 1.88+** (`curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh` or `winget install Rustlang.Rustup`)
- **Ubuntu only**: install native WebKitGTK / GTK / AppIndicator libraries:
  ```bash
  ./scripts/install-ubuntu-deps.sh
  ```
- **Windows only**: Visual Studio Build Tools with "Desktop development with C++" (`winget install Microsoft.VisualStudio.2022.BuildTools`) and WebView2 Runtime (pre-installed on Windows 10/11).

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

# 4. Build platform installers (.dmg on macOS, .deb + .AppImage on Ubuntu, .exe + .msi on Windows)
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
- `strip = true` — strips symbols and debug info from the final binary
- `default-features = false` on `tauri` — drops `compression` (brotli) and `dynamic-acl` to shave hundreds of KB while preserving native WebView and tray support
- Pure `std::net::TcpStream` health check with `TCP_NODELAY` and cached `SocketAddr` — sub-millisecond loopback probes with zero HTTP/TLS crate bloat
- Windows `embedBootstrapper` + LZMA NSIS compression — avoids bundling a 150 MB fixed WebView2 runtime

## Binary Integrity & Tamper Protection

Every official desktop release is protected by three verification layers:

1. **Cryptographic Build Provenance (Sigstore / GitHub Artifact Attestations)**:
   Verify any downloaded `.dmg`, `.deb`, `.AppImage`, `.exe`, or `.msi` was built unmodified by GitHub Actions from `CHANDARA-code/a2a-panel`:
   ```bash
   gh attestation verify <downloaded-installer> --repo CHANDARA-code/a2a-panel
   ```
2. **SHA-256 Checksums (`SHA256SUMS.txt` + Automatic Package Manager Verification)**:
   - **Homebrew** (`a2a-panel.rb`) and **Scoop** (`a2a-panel-scoop.json`) automatically verify SHA-256 hashes before installing and abort if any byte differs.
   - Manual verification:
     ```bash
     # macOS
     shasum -a 256 -c SHA256SUMS.txt --ignore-missing
     # Ubuntu / Linux
     sha256sum -c SHA256SUMS.txt --ignore-missing
     # Windows (PowerShell)
     (Get-FileHash .\A2A.Panel_<version>_x64-setup.exe -Algorithm SHA256).Hash
     ```
3. **Built-in Runtime Bundle Integrity Check**:
   During desktop packaging, `integrity.sha256.json` records the SHA-256 hash of every bundled backend file, and the manifest's own SHA-256 is compiled directly into the Rust binary (`A2A_BUNDLE_MANIFEST_SHA256`). On startup, the Rust desktop binary verifies the manifest and every bundled file before launching `node`, refusing to execute if anything on disk was tampered with.
