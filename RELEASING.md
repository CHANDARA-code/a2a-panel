# Releasing

Releases are cut by pushing a version tag. The pipeline in `.github/workflows/release.yml` does the rest.

## Cut a release

1. Make sure `main` is green in CI. Safari is not part of CI: on a Mac, also run `npm run test:safari` and `npm run test:iphone`.
2. Set the new version in `package.json` (for example `0.2.0`, or `0.2.0-rc.1` for a pre-release), for example with `npm version 0.2.0 --no-git-tag-version`. Set the same version in both places in `server.json`.
3. In `CHANGELOG.md`, move the items under `[Unreleased]` into a new `## [0.2.0] - YYYY-MM-DD` section, and update the links at the bottom. `npm run check` fails if the version has no entry. The GitHub Release uses that entry as its notes.
4. Commit these files.
5. Tag and push:

   ```bash
   git tag v0.2.0
   git push origin v0.2.0
   ```

The tag must equal `v` plus the `package.json` version, or the pipeline stops before it builds anything.

## What the pipeline does

1. **build**: checks the tag against `package.json`, runs `npm run check`, runs UI tests (`panel`), builds the web panel, runs the full test suite, and packs the npm tarball.
2. **desktop-build**: builds Ubuntu (`.deb`, `.AppImage`), macOS (`arm64` & `x64` `.dmg`), and Windows (`x64` `.exe` NSIS & `.msi`) installers.
3. **github-release**: creates a GitHub Release for the tag with generated notes and attaches the npm tarball, desktop installers, `SHA256SUMS.txt`, `a2a-panel.rb` (Homebrew Cask), and `a2a-panel-scoop.json` (Windows Scoop manifest). A version with a `-` in it (such as `0.6.0-rc.1`) is marked as a pre-release.
4. **homebrew-tap**: if `HOMEBREW_TAP_TOKEN` is set (a fine-grained PAT with `Contents: Read & Write` on `CHANDARA-code/homebrew-tap`), automatically publishes `Casks/a2a-panel.rb` (stable) or `Casks/a2a-panel-beta.rb` (pre-release) to `CHANDARA-code/homebrew-tap`.
5. **docker-image**: builds the container image for Intel/AMD and ARM and pushes it to `ghcr.io/chandara-code/a2a-panel` with the tags `<version>` and `next`, plus `latest` for a version without a `-`. The first push creates the package as **private**. Make it public once, in the package's settings on GitHub under **Danger Zone → Change visibility**; this cannot be undone.
6. **npm-publish**: sends that same tarball to npm, where it waits. It is public only after you approve it with your second factor. Pre-releases get the tag `next`, others `latest`. Does nothing until the setup below is done; until then, publish from your computer: download `a2a-panel-<version>.tgz` from the GitHub release, then `npm publish a2a-panel-<version>.tgz` (pre-releases: `--tag next`).

## One-time setup for npm publishing

The workflow uses [trusted publishing](https://docs.npmjs.com/trusted-publishers) with [staged publishing](https://docs.npmjs.com/staged-publishing): npm accepts packages from this workflow without any token, and nothing goes public without you. No secret is stored on GitHub.

1. On npmjs.com, open the package `a2a-panel` → **Settings** → **Trusted publisher** → **GitHub Actions**. Owner `CHANDARA-code`, repository `a2a-panel`, workflow `release.yml`, environment `npm-publish`. Under **Allowed actions**, leave `npm publish` and `npm dist-tag` switched off: `npm stage publish` is always allowed, and it is all this workflow needs.
2. On GitHub, open **Settings → Secrets and variables → Actions → Variables** and add `NPM_TRUSTED_PUBLISHING` with the value `true`.
3. Publish a release within 2 days. Otherwise npm drops the setup of step 1, and you create it again.
4. When the first release worked: on npmjs.com, under **Publishing access**, choose **Require two-factor authentication and disallow tokens**.

After a release, approve it on npmjs.com under **Staged Packages**, or with `npm stage list a2a-panel` and `npm stage approve <stage-id>`. Look at the version, the tag and the files first: a published version cannot be replaced.

## MCP registry

`server.json` describes the MCP server for the [official registry](https://modelcontextprotocol.io/registry/quickstart), where MCP programs look for servers. The registry checks that `mcpName` in the published npm package is the same as `name` in `server.json`, so publish to npm first:

```bash
brew install mcp-publisher
mcp-publisher login github
mcp-publisher publish
```

A version in the registry cannot be changed later. `npm run check` makes sure that `server.json` has the version of `package.json`.

## Website

When a new minor version is out, freeze its documentation and deploy. See [website/README.md](website/README.md).

## Code signing (removes Windows SmartScreen & macOS Gatekeeper warnings)

Without an Authenticode / Apple Developer certificate, Windows shows **"Windows protected your PC" (Microsoft Defender SmartScreen)** and macOS shows a Gatekeeper warning on downloaded installers. The release workflow activates signing automatically once secrets are added:

### Windows (Authenticode)
- **Free for open-source projects:** Apply to [SignPath Foundation](https://signpath.org/) (free trusted Windows code signing for public OSI-licensed repos).
- **Or Microsoft Cloud (~$9.99/mo):** [Azure Trusted Signing](https://azure.microsoft.com/en-us/products/trusted-signing) (Microsoft-issued certs with fast SmartScreen reputation).
- **Or standard `.pfx` certificate (Certum Open Source / Sectigo / DigiCert):**
  1. Base64-encode your `.pfx` file (`base64 -i cert.pfx | pbcopy` on macOS, or `[Convert]::ToBase64String([IO.File]::ReadAllBytes("cert.pfx"))` in PowerShell).
  2. Add GitHub Actions secrets **`WINDOWS_CERT_BASE64`** and **`WINDOWS_CERT_PASSWORD`**.
  3. `release.yml` automatically imports the certificate into the runner's `CurrentUser\My` store, signs both `a2a-panel-desktop.exe` and the NSIS/MSI installer with SHA-256 + DigiCert RFC 3161 timestamp, and deletes the temporary `.pfx`.

### macOS (Developer ID + Notarization)
Add these GitHub Actions secrets (Tauri v2 picks them up automatically during `tauri build`):
- **`APPLE_CERTIFICATE`** (base64-encoded `.p12` Developer ID Application certificate)
- **`APPLE_CERTIFICATE_PASSWORD`**
- **`APPLE_SIGNING_IDENTITY`** (e.g. `Developer ID Application: Your Name (TEAMID)`)
- **`APPLE_ID`**, **`APPLE_PASSWORD`** (app-specific password), and **`APPLE_TEAM_ID`** for Apple Notarization

## If a release fails

- Failed before the GitHub Release: fix the problem, delete the tag (`git push origin :refs/tags/v0.2.0` and `git tag -d v0.2.0`), and tag again.
- Published to npm by mistake: npm does not allow re-publishing a version. Publish a new patch version and deprecate the bad one with `npm deprecate`.
