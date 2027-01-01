# Making a2a-panel a more standard package

Research from 1 January 2027, after the release of 0.7.0. It compares the project with what npm, the MCP registry, GitHub, the OpenSSF and large plugin markets ask for today, and says what I decided and why.

## In short

1. **Publishing**: no npm token at all. GitHub sends the package to npm, and you approve it with your second factor. The workflow is ready; it needs a one-time setup.
2. **Plugins**: anyone can run their own market, and nobody has to ask us. Our own market stays small and reviewed. This is built.
3. **Security basics**: one setting is missing that really matters. Our security page sends people to a private report form that is switched off.
4. **Visibility**: list a2a-panel in the official MCP registry with the next npm release. The file for it is ready.
5. **Signed installers**: the largest gap for normal users, and the only one that may cost money. Apply to SignPath for Windows first.

The list of what needs you is [at the end](#what-needs-you).

## Where the project stands

Measured on 1 January 2027.

| Area | Today | Common standard | Gap |
|---|---|---|---|
| npm package | 0.7.0, no dependencies, 153 files, published by hand | Published by CI, with provenance | Yes |
| Downloads page | Checksums and GitHub attestations for every file | The same, and releases that cannot be changed | Small |
| Installers | Not signed by Apple or Microsoft | Signed | Yes |
| `main` branch | 6 required checks, no force push | The same, plus a review by a second person | Not possible with one maintainer |
| Secrets | Secret scanning and push protection on | The same | No |
| Security reports | SECURITY.md exists, private reports are **off** | Private reports on | **Yes** |
| Dependencies | Weekly update pull requests, audit in CI | The same, plus automatic security updates | Small |
| MCP registry | Not listed | Listed | Yes |
| Documentation | 24 pages in the repository | A website with versions and search | Closed: [a2apanel.com](https://a2apanel.com) |
| Community files | Code of conduct and support page were missing | Present | Closed |
| Plugins | One market, in our repository | Anyone can offer plugins | Closed |

## Decisions

### 1. Publish to npm without a token

**What changed in the world.** npm [revoked all classic tokens](https://github.blog/changelog/2025-11-05-npm-classic-tokens-revoked-session-based-auth-and-cli-token-management-now-available/) in December 2025, and tokens that can publish now last 90 days at most. The recommended way is [trusted publishing](https://docs.npmjs.com/trusted-publishers): npm accepts a package because it comes from one named workflow in one named repository. It adds provenance by itself, so everyone can see which commit a package was built from. On top of it there is [staged publishing](https://docs.npmjs.com/staged-publishing): the package waits at npm until a maintainer approves it with two-factor authentication.

**Decision: both together.** Trusted publishing alone would mean that whoever can push a tag can publish. With staging, a stolen GitHub account is not enough. It costs you one click per release, less than today.

**Done:** `release.yml` uses it, and the old token path is gone. It does nothing until you switch it on. **Not tested:** a real run is only possible after the setup on npmjs.com.

### 2. Be in the official MCP registry

The [registry](https://modelcontextprotocol.io/registry/quickstart) is the list that MCP programs and other directories read. It is still a preview. It checks the owner: the npm package must name the same `mcpName` as the registry entry.

**Decision:** use the name `io.github.CHANDARA-code/a2a-panel`. It needs only a GitHub sign-in. A name from our own domain would look nicer, but needs a key that someone must keep safe. Publish by hand at first; automate it when the registry is out of preview.

**Done:** `server.json` and `mcpName`, and a check that both have the version of the package. **Open:** 0.7.0 on npm does not have `mcpName`, so this needs the next release.

### 3. Plugins: open for all, with one reviewed market

Three ways of others, and what I took from each:

| Who | How they do it | What I took |
|---|---|---|
| [Claude Code](https://code.claude.com/docs/en/plugin-marketplaces) | Anyone hosts a market in a repository and people add `owner/repo` | The same, with the same short address |
| [Obsidian](https://obsidian.md/blog/future-of-plugins/) | One central list. Since May 2026 every version is checked automatically, not only the first | Every version is checked, not only the first |
| [Open VSX](https://blogs.eclipse.org/post/christopher-guindon/strengthening-supply-chain-security-open-vsx) | Open upload. In 2026 it added checks before publishing, for copied names and leaked keys | Names that cannot be faked, a check for keys, and checks that say no when they cannot finish |

**Decision: no upload server and no accounts.** A market is a file in a public repository. That costs nothing, has no passwords to lose, and nobody waits for us. We can do this because a plugin is weak on purpose: one page in a closed frame, without network, files or the panel token. An editor extension can read your disk; a plugin here cannot.

What protects users when anyone can offer a plugin:

- The name of a market comes from its address, so a market cannot pretend to be another one.
- Our market wins when two plugins have the same id.
- A plugin gets updates only from the market it came from.
- The panel says "a2a-panel did not check this plugin" before the first install.
- Every download must match its checksum.
- An AI cannot add a market without your approval.

**Done:** own markets in the panel and the command line; commands to create, try, check and offer a plugin; schemas for editors; a gallery with live previews; rules for acceptance, ownership and removal; a form to report a plugin; and a table in every pull request that shows what a plugin changed. See [Build a plugin](build-a-plugin.md) and [Share a plugin](share-a-plugin.md).

**Left out on purpose:** ratings and download counts (they need a server and can be faked), paid plugins, and plugins that run code outside the closed frame. The last one would take away the reason why an open market is safe here.

### 4. Security basics

I used two lists of the Open Source Security Foundation: the [OSPS Baseline](https://baseline.openssf.org/versions/2026-08-28-checklist.md), with three levels, and the automatic [Scorecard](https://github.com/ossf/scorecard/blob/main/docs/checks.md).

- **Level 1** is almost met. Open: private reports, and `http://a2apanel.com` should lead to `https`.
- **Level 2** needs more writing: how fast we answer a security report, and a sign-off from contributors that they may give us their code. Worth it when other people contribute often.
- **Level 3** needs a second maintainer who approves changes. Not possible today, and pretending would be worse than saying so.

**Decision:** finish level 1 now, then apply for the free [Best Practices badge](https://openssf.org/best-practices-badge/). Add Scorecard later: with one maintainer and a young repository, its number would look worse than the project is.

**Done:** the release workflow uses exact commits of all outside actions, so a changed tag of someone else cannot reach a release. CONTRIBUTING says who decides, SUPPORT says which versions get fixes.

### 5. Releases that cannot be changed

GitHub can [lock a release](https://docs.github.com/en/code-security/supply-chain-security/understanding-your-software-supply-chain/immutable-releases): its tag and files then stay as they are forever. **Decision: switch it on before 0.8.0.** Our workflow uploads all files before the release becomes public, so it should work without a change. After that, a mistake in a release needs a new version, as on npm.

**Versions and changelog stay by hand.** Tools like release-please write the changelog from commit messages. Ours is written for users and reads better. The checks already stop a release without an entry.

### 6. Signed installers

Unsigned programs show a warning on Windows and macOS. Many people stop there.

| | Cost | What speaks against it |
|---|---|---|
| [SignPath Foundation](https://signpath.org/terms.html) (Windows) | Free for open source | They decide, and Windows shows their name as the publisher. Needs a signing policy on the website and a manual approval per release |
| [Microsoft Artifact Signing](https://azure.microsoft.com/en-us/products/artifact-signing) (Windows) | About 10 dollars a month | I could not confirm that a private person in your country can sign up |
| Apple Developer Program (macOS) | 99 dollars a year | The only way for macOS |

**Decision:** apply to SignPath first. Buy the Apple membership when enough Mac users choose the desktop app; Homebrew and npm work without it.

### 7. Website and documentation

**Decision:** [Docusaurus](https://docusaurus.io), because versions of the documentation are built in. The pages stay in `docs/`, so there is one source. The website is plain files on Cloudflare, where [requests for such files are free](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/).

**Left out:** a blog (an empty one looks abandoned) and translations. Khmer documentation would be a good first step later, together with the Khmer videos.

## What needs you

These are settings of your accounts, or they cost money. I did not change them.

**Now, a few minutes**

1. GitHub → **Settings → Advanced Security → Private vulnerability reporting**: enable. Enable **Dependabot security updates** on the same page.
2. Cloudflare → `a2apanel.com` → **SSL/TLS → Edge Certificates → Always Use HTTPS**: on.
3. GitHub → the gear next to **About**: set the website to `https://a2apanel.com`.
4. GitHub → **Issues → Labels**: create the label `plugin`. The report form for plugins uses it.

**With the next release, 0.8.0**

5. GitHub → **Settings → General → Releases**: enable release immutability.
6. Set up npm publishing: four steps in [RELEASING.md](../RELEASING.md#one-time-setup-for-npm-publishing). Do it right before the release, because npm drops the setup when nothing is published within 2 days.
7. Publish to the MCP registry: three commands in [RELEASING.md](../RELEASING.md#mcp-registry).

Plugin markets and the new plugin commands reach users only with this release.

**Later**

8. Apply to SignPath, then decide about Apple.
9. Create an address such as `security@a2apanel.com`. Cloudflare can forward it to your mailbox for free.
10. Apply for the Best Practices badge.
11. Find a second maintainer. This closes more gaps than any tool: reviews, holidays, and a lost phone.
