cask "a2a-panel" do
  arch arm: "aarch64", intel: "x64"

  version "0.6.0-rc.1"
  sha256 arm:   "REPLACE_WITH_ARM64_DMG_SHA256",
         intel: "REPLACE_WITH_X64_DMG_SHA256"

  url "https://github.com/CHANDARA-code/a2a-panel/releases/download/v#{version}/A2A.Panel_#{version}_#{arch}.dmg",
      verified: "github.com/CHANDARA-code/a2a-panel/"
  name "A2A Panel"
  desc "Lightweight Rust/Tauri desktop app for multi-agent orchestration with Claude Code, Antigravity, Codex, Free Claude Code, and 9Router"
  homepage "https://github.com/CHANDARA-code/a2a-panel"

  depends_on macos: ">= :big_sur"
  depends_on formula: "node"

  app "A2A Panel.app"
  binary "#{appdir}/A2A Panel.app/Contents/Resources/backend/cli.js", target: "a2a-panel"

  postflight do
    set_permissions "#{appdir}/A2A Panel.app/Contents/Resources/backend/cli.js", "+x"
  end

  zap trash: [
    "~/.a2a-panel",
    "~/Library/Application Support/io.github.chandara-code.a2a-panel",
    "~/Library/Caches/io.github.chandara-code.a2a-panel",
    "~/Library/Preferences/io.github.chandara-code.a2a-panel.plist",
  ]

  caveats <<~EOS
    If macOS Gatekeeper warns about an unsigned app, run once:
      xattr -dr com.apple.quarantine "#{appdir}/A2A Panel.app"

    Verify your local CLI setup anytime with:
      a2a-panel doctor
  EOS
end
