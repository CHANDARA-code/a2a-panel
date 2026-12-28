const { test, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const net = require('node:net');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const cleanups = [];

after(() => {
  for (const fn of cleanups.reverse()) {
    try {
      fn();
    } catch (err) {}
  }
});

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function startMockGateway(models = ['claude-sonnet-4-5']) {
  const server = http.createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: models.map((id) => ({ id })) }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      const close = () => server.close();
      cleanups.push(close);
      resolve({ baseUrl: `http://127.0.0.1:${port}`, close });
    })
  );
}

async function startServerFrom(serverJs, env, port) {
  const proc = spawn(process.execPath, [serverJs], {
    env: { ...env, A2A_PORT: String(port), A2A_UPDATE_CHECK: '0' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stderr = '';
  proc.stderr.on('data', (d) => (stderr += d.toString()));
  cleanups.push(() => {
    try {
      proc.kill('SIGKILL');
    } catch (err) {}
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (proc.exitCode !== null) throw new Error(`server exited early (${proc.exitCode}): ${stderr}`);
    try {
      if ((await fetch(`${base}/health`)).ok) return { base, proc };
    } catch (err) {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`server did not become healthy at ${base}: ${stderr}`);
}

function unpackNpmTarball(destDir) {
  const packDir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-pack-'));
  cleanups.push(() => fs.rmSync(packDir, { recursive: true, force: true }));
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const out = execFileSync(npmCmd, ['pack', '--silent', '--ignore-scripts', '--pack-destination', packDir], {
    cwd: ROOT,
    encoding: 'utf-8',
    shell: process.platform === 'win32'
  }).trim();
  const tgz = path.join(packDir, out.split(/\r?\n/).pop().trim());
  const installDir = path.join(destDir, 'node_modules', 'a2a-panel');
  fs.mkdirSync(installDir, { recursive: true });
  execFileSync('tar', ['-xzf', tgz, '--strip-components=1', '-C', installDir], { stdio: 'pipe' });
  return installDir;
}

test('fresh install from npm tarball boots on empty HOME, serves dashboard assets, and connects Free Claude Code', async () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-fresh-npm-'));
  cleanups.push(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  const fakeHome = path.join(sandbox, 'empty-home');
  fs.mkdirSync(fakeHome);

  const installedDir = unpackNpmTarball(sandbox);
  const port = await freePort();
  const gateway = await startMockGateway(['claude-sonnet-4-5', 'free-coder-1']);

  const env = {
    ...process.env,
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    A2A_REAL_HOME: fakeHome
  };
  delete env.A2A_HOME;
  delete env.A2A_TOKEN_FILE;
  delete env.A2A_LOGS_DIR;
  delete env.A2A_ACCOUNTS_DIR;

  const { base, proc } = await startServerFrom(path.join(installedDir, 'server.js'), env, port);

  // 1. Fresh ~/.a2a-panel and token created automatically with no ENOENT crash
  const dataDir = path.join(fakeHome, '.a2a-panel');
  const tokenFile = path.join(dataDir, 'token');
  assert.ok(fs.existsSync(tokenFile), 'fresh install must create ~/.a2a-panel/token automatically');
  const token = fs.readFileSync(tokenFile, 'utf-8').trim();
  assert.ok(token.length >= 32);

  // 2. Dashboard HTML + bundled JS/CSS assets load cleanly with injected token
  const dashRes = await fetch(`${base}/dashboard`);
  assert.strictEqual(dashRes.status, 200);
  const html = await dashRes.text();
  assert.ok(html.includes(token), 'dashboard HTML must inject auth token');
  assert.ok(!html.includes('__A2A_TOKEN__'), 'placeholder token must be replaced');
  const assetMatch = html.match(/\/dashboard\/assets\/[^"']+\.js/);
  assert.ok(assetMatch, 'dashboard HTML must reference built Vite asset');
  const assetRes = await fetch(`${base}${assetMatch[0]}`);
  assert.strictEqual(assetRes.status, 200);

  // 3. Gateway probe + account creation work end-to-end on fresh install
  const probe = await (await fetch(`${base}/api/api-services/probe`, {
    method: 'POST',
    headers: { 'X-A2A-Token': token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ service: 'free-claude-code', baseUrl: gateway.baseUrl })
  })).json();
  assert.strictEqual(probe.reachable, true);
  assert.strictEqual(probe.state, 'signed-in');
  assert.deepStrictEqual(probe.models.map((m) => m.id), ['claude-sonnet-4-5', 'free-coder-1']);

  const createRes = await fetch(`${base}/api/accounts`, {
    method: 'POST',
    headers: { 'X-A2A-Token': token, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'fcc-fresh',
      apiKey: { service: 'free-claude-code', baseUrl: gateway.baseUrl }
    })
  });
  assert.strictEqual(createRes.status, 201);
  const created = await createRes.json();
  assert.strictEqual(created.account.status.state, 'signed-in');

  proc.kill('SIGTERM');
});

test('desktop bundle install writes user data to ~/.a2a-panel and never inside the app bundle', async () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-desktop-bundle-'));
  cleanups.push(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  const fakeHome = path.join(sandbox, 'home');
  fs.mkdirSync(fakeHome);

  // Stage desktop backend via the real bundler script
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'prepare-desktop-bundle.js')], { cwd: ROOT, stdio: 'pipe' });
  const stagedSrc = path.join(ROOT, 'desktop', 'resources', 'backend');
  const bundleCopy = path.join(sandbox, 'A2A Panel.app', 'Contents', 'Resources', 'backend');
  fs.cpSync(stagedSrc, bundleCopy, { recursive: true });

  const port = await freePort();
  const env = {
    ...process.env,
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    A2A_REAL_HOME: fakeHome
  };
  delete env.A2A_HOME;
  delete env.A2A_TOKEN_FILE;

  const { base, proc } = await startServerFrom(path.join(bundleCopy, 'server.js'), env, port);
  assert.ok((await fetch(`${base}/health`)).ok);
  assert.ok(fs.existsSync(path.join(fakeHome, '.a2a-panel', 'token')), 'desktop bundle must store token in ~/.a2a-panel');
  assert.ok(!fs.existsSync(path.join(bundleCopy, 'token')), 'desktop bundle must never write token into app resources');

  proc.kill('SIGTERM');
});

test('existing v0.5.2 user upgrade preserves token, accounts, teams, presets, and settings without data loss', async () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-upgrade-v052-'));
  cleanups.push(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  const fakeHome = path.join(sandbox, 'home');
  const dataDir = path.join(fakeHome, '.a2a-panel');
  fs.mkdirSync(path.join(dataDir, 'accounts', 'deepseek-old'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'teams'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'presets', 'my-stack'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'logs'), { recursive: true });

  const existingToken = 'e'.repeat(64);
  fs.writeFileSync(path.join(dataDir, 'token'), existingToken + '\n', { mode: 0o600 });
  fs.writeFileSync(path.join(dataDir, 'accounts', 'deepseek-old', 'api-key'), 'sk-existing-user-key-9999\n', { mode: 0o600 });
  fs.writeFileSync(
    path.join(dataDir, 'accounts', 'accounts.json'),
    JSON.stringify({
      accounts: [
        {
          id: 'deepseek-old',
          provider: 'claude',
          label: 'My Existing DeepSeek',
          model: 'deepseek-flash[1m]',
          createdAt: '2026-10-01T00:00:00.000Z',
          signedInHere: true,
          status: { state: 'signed-in', detail: 'Saved', email: null, plan: null, checkedAt: '2026-10-01T00:00:00.000Z', warning: null },
          limits: null,
          budget: { period: 'month', tokens: 500000, stop: false },
          apiKey: { service: 'deepseek', baseUrl: null, fastModel: null, last4: '9999' }
        }
      ],
      systemStatus: {},
      systemLimits: {},
      systemBudgets: {},
      systemIdentities: {}
    }, null, 2)
  );
  fs.writeFileSync(
    path.join(dataDir, 'teams', 'core-team.json'),
    JSON.stringify({
      id: 'core-team',
      name: 'Core Team',
      description: 'Pre-upgrade team',
      leader: { account: 'claude', model: null, effort: 'high', instructions: '' },
      members: [{ account: 'deepseek-old', roles: ['web-engineer'], notes: '' }],
      preset: 'my-stack',
      workspace: null,
      maxParallel: 2,
      review: true,
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z'
    }, null, 2)
  );
  fs.writeFileSync(path.join(dataDir, 'presets', 'my-stack', 'preset.json'), JSON.stringify({ title: 'My Stack', description: 'Keep me' }));
  fs.writeFileSync(path.join(dataDir, 'presets', 'my-stack', 'rules.md'), '# Always keep tests passing\n');
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ A2A_MAX_CONCURRENT: 5 }));

  const installedDir = unpackNpmTarball(sandbox);
  const port = await freePort();
  const gateway = await startMockGateway(['kr/claude-sonnet-4.5']);
  const env = {
    ...process.env,
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    A2A_REAL_HOME: fakeHome
  };
  delete env.A2A_HOME;
  delete env.A2A_TOKEN_FILE;

  const { base, proc } = await startServerFrom(path.join(installedDir, 'server.js'), env, port);

  // 1. Existing token still works and was not overwritten
  assert.strictEqual(fs.readFileSync(path.join(dataDir, 'token'), 'utf-8').trim(), existingToken);

  // 2. Existing accounts, teams, presets, and settings all preserved
  const accountsRes = await (await fetch(`${base}/api/accounts`)).json();
  const oldAcc = accountsRes.accounts.find((a) => a.id === 'deepseek-old');
  assert.ok(oldAcc, 'existing account must survive upgrade');
  assert.strictEqual(oldAcc.label, 'My Existing DeepSeek');
  assert.strictEqual(oldAcc.apiKey.last4, '9999');
  assert.strictEqual(oldAcc.budget.tokens, 500000);

  const teamsRes = await (await fetch(`${base}/api/teams`)).json();
  assert.ok(teamsRes.teams.some((t) => t.id === 'core-team'), 'existing team must survive upgrade');

  const presetsRes = await (await fetch(`${base}/api/presets`)).json();
  assert.ok(presetsRes.presets.some((p) => p.id === 'my-stack'), 'existing preset must survive upgrade');

  const settingsRes = await (await fetch(`${base}/api/settings`)).json();
  const maxConc = settingsRes.settings.find((s) => s.key === 'A2A_MAX_CONCURRENT');
  assert.strictEqual(maxConc.value, 5);

  // 3. Adding a new 9Router account preserves existing accounts cleanly
  const addRes = await fetch(`${base}/api/accounts`, {
    method: 'POST',
    headers: { 'X-A2A-Token': existingToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'nine-after-upgrade',
      apiKey: { service: '9router', baseUrl: gateway.baseUrl }
    })
  });
  assert.strictEqual(addRes.status, 201);
  const afterAccounts = (await (await fetch(`${base}/api/accounts`)).json()).accounts;
  assert.ok(afterAccounts.some((a) => a.id === 'deepseek-old'));
  assert.ok(afterAccounts.some((a) => a.id === 'nine-after-upgrade'));

  proc.kill('SIGTERM');
});

test('legacy ~/.agy-bridge user upgrade keeps existing data directory', async () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-legacy-bridge-'));
  cleanups.push(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  const fakeHome = path.join(sandbox, 'home');
  const legacyDir = path.join(fakeHome, '.agy-bridge');
  fs.mkdirSync(legacyDir, { recursive: true });
  const legacyToken = 'l'.repeat(64);
  fs.writeFileSync(path.join(legacyDir, 'token'), legacyToken + '\n', { mode: 0o600 });

  const installedDir = unpackNpmTarball(sandbox);
  const port = await freePort();
  const env = {
    ...process.env,
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    A2A_REAL_HOME: fakeHome
  };
  delete env.A2A_HOME;
  delete env.A2A_TOKEN_FILE;

  const { base, proc } = await startServerFrom(path.join(installedDir, 'server.js'), env, port);
  const html = await (await fetch(`${base}/dashboard`)).text();
  assert.ok(html.includes(legacyToken), 'legacy ~/.agy-bridge token must stay in use');
  assert.ok(!fs.existsSync(path.join(fakeHome, '.a2a-panel')), 'must not fork a second data dir when ~/.agy-bridge exists');

  proc.kill('SIGTERM');
});

test('update-homebrew-cask.js updates sha256 without corrupting arch line', () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-cask-test-'));
  cleanups.push(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  const caskOut = path.join(sandbox, 'a2a-panel.rb');
  fs.copyFileSync(path.join(ROOT, 'packaging', 'homebrew', 'a2a-panel.rb'), caskOut);
  const armSha = 'a'.repeat(64);
  const x64Sha = 'b'.repeat(64);
  execFileSync(
    process.execPath,
    [path.join(ROOT, 'scripts', 'update-homebrew-cask.js'), '--version', '0.6.0-rc.1', '--arm64', armSha, '--x64', x64Sha, '--out', caskOut],
    { stdio: 'pipe' }
  );
  const rendered = fs.readFileSync(caskOut, 'utf-8');
  assert.ok(rendered.includes('arch arm: "aarch64", intel: "x64"'), 'arch mapping must remain intact');
  assert.ok(rendered.includes(`sha256 arm:   "${armSha}"`), 'arm64 sha256 must be replaced');
  assert.ok(rendered.includes(`intel: "${x64Sha}"`), 'x64 sha256 must be replaced');
});

test('the release build hides signing settings that are not set up from Tauri', { skip: process.platform === 'win32' }, () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-signing-test-'));
  cleanups.push(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  const workflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf-8').replace(/\r\n/g, '\n');
  const step = workflow.split('- name: Build Tauri bundles\n')[1].split('\n      - name: ')[0];
  const script = step.split('run: |\n')[1].replace(/^ {10}/gm, '').replace(/\$\{\{[^}]*\}\}/g, 'x');
  const names = [...step.matchAll(/^ +(APPLE_[A-Z_]+): /gm)].map((match) => match[1]);
  assert.strictEqual(names.length, 6);
  fs.writeFileSync(path.join(sandbox, 'tauri'), '#!/bin/sh\nenv | grep "^APPLE_" | sort\nexit 0\n', { mode: 0o755 });
  const build = (value) => execFileSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
    encoding: 'utf-8',
    env: { PATH: `${sandbox}${path.delimiter}${process.env.PATH}`, RUNNER_OS: 'macOS', ...Object.fromEntries(names.map((name) => [name, value])) }
  });
  assert.strictEqual(build(''), '');
  assert.deepStrictEqual(build('set').trim().split('\n'), names.map((name) => `${name}=set`).sort());
});
