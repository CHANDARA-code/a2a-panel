const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { killProcessTree } = require('../src/platform');
const { buildSetupGuide } = require('../src/setup-guide');
const { FREE_SETTINGS } = require('../src/config-changes');
const settings = require('../src/settings');
const { CLOUDFLARED_INSTALL } = require('../src/tunnel');

const ROOT = path.join(__dirname, '..');
const SERVER_PATH = path.join(ROOT, 'server.js');
const TOKEN = 'a'.repeat(64);
const BOT_TOKEN = '987654321:AAZSecretSetupGuideBotToken1234567890';
const TUNNEL_TOKEN = 'Z'.repeat(30) + 'SecretSetupGuideTunnelToken12345';
const TUNNEL_HOST = 'secret-guide.internal.example.com';
const CHAT_ID = '-1009988776655';
const USER_IDS = '5544332211,6655443322';

const spawnedProcs = new Set();
const tempDirs = [];

function trackProc(proc) {
  spawnedProcs.add(proc);
  proc.once('exit', () => spawnedProcs.delete(proc));
  return proc;
}

function stopProc(proc) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  try {
    if (proc.pid) killProcessTree(proc.pid, 'SIGTERM');
    else proc.kill('SIGTERM');
  } catch (err) {
    try { proc.kill('SIGKILL'); } catch (killErr) {}
  }
}

after(async () => {
  for (const proc of [...spawnedProcs]) stopProc(proc);
  await new Promise((r) => setTimeout(r, 150));
  for (const proc of [...spawnedProcs]) {
    try { proc.kill('SIGKILL'); } catch (err) {}
  }
  for (const dir of tempDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (err) {}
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

async function waitFor(check, timeoutMs = 15000, stepMs = 40) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error('Timed out waiting for condition');
}

function cleanEnv(extraEnv = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('A2A_')) delete env[key];
  }
  return { ...env, ...extraEnv };
}

function baseState(overrides = {}) {
  return {
    version: '0.7.0-rc.1',
    platform: 'darwin',
    panelPort: 5188,
    miniAppPort: 5189,
    telegramEnabled: false,
    telegramState: 'off',
    botTokenSet: false,
    chatIdSet: false,
    chatType: null,
    allowedUsersCount: 0,
    allowRun: false,
    workspaceSet: false,
    miniAppEnabled: false,
    cloudflaredFound: false,
    tunnelMode: 'temporary',
    tunnelHostnameSet: false,
    tunnelTokenSet: false,
    tunnelState: 'off',
    unlockConfigured: false,
    terminalsEnabled: false,
    settings: settings.describe(),
    ...overrides
  };
}

function sectionOf(markdown, heading) {
  const start = markdown.indexOf(heading);
  assert.notStrictEqual(start, -1, `missing heading: ${heading}`);
  const rest = markdown.slice(start + heading.length);
  const nextHeading = rest.search(/\n## /);
  return nextHeading === -1 ? rest.trim() : rest.slice(0, nextHeading).trim();
}

test('fresh state renders exact sections, plain status, JSON snippet and no finished steps', () => {
  const text = buildSetupGuide(baseState());
  const topHeadings = text.match(/^#{1,2} .+$/gm);
  assert.deepStrictEqual(topHeadings, [
    '# Set up a2a-panel: Telegram bot, mini app and its connection',
    '## Rules',
    '## Now on this computer',
    '## Steps',
    '## Settings',
    '## When something does not work'
  ]);

  assert.ok(text.includes('http://127.0.0.1:5188/dashboard'));
  assert.ok(text.includes('Send only port 5189 to a tunnel, never the panel port 5188.'));
  assert.ok(text.includes('a2a_config_read'));
  assert.ok(text.includes('a2a_config_change'));
  assert.ok(text.includes('bell button'));
  assert.ok(text.includes('area "telegram"'));
  assert.ok(text.includes('a2a-panel 0.7.0-rc.1 on macOS'));
  assert.ok(text.includes('Bot token: not set'));
  assert.ok(text.includes('Chat: not set'));
  assert.ok(text.includes('Allowed people: none'));
  assert.ok(text.includes('Starting work from Telegram: off'));
  assert.ok(text.includes('Workspace: not set'));
  assert.ok(text.includes('Mini app: off'));
  assert.ok(text.includes('cloudflared: not found'));
  assert.ok(text.includes('Address: temporary'));
  assert.ok(text.includes('Tunnel: off'));
  assert.ok(text.includes('Unlock code for terminals: not set up'));
  assert.ok(text.includes('Terminals: off'));

  assert.ok(text.includes('{"changes":[{"action":"settings.set","values":{"A2A_TELEGRAM_ENABLED":true,"A2A_MINIAPP_ENABLED":true}}],"reason":"Open the mini app"}'));
  assert.ok(!/### \d+\. .+\. Done\./.test(text));

  const troubleshoot = sectionOf(text, '## When something does not work').split('\n').filter((line) => line.trim().length > 0);
  assert.ok(troubleshoot.length > 0 && troubleshoot.length <= 6);
});

test('finished state marks steps 2 through 8 as Done and reflects incomplete edge cases', () => {
  const finished = buildSetupGuide(baseState({
    telegramEnabled: true,
    telegramState: 'listening',
    botTokenSet: true,
    chatIdSet: true,
    chatType: 'private',
    allowedUsersCount: 1,
    allowRun: true,
    workspaceSet: true,
    miniAppEnabled: true,
    cloudflaredFound: true,
    tunnelMode: 'own',
    tunnelHostnameSet: true,
    tunnelTokenSet: true,
    tunnelState: 'online',
    unlockConfigured: true,
    terminalsEnabled: true
  }));

  assert.ok(finished.includes('### 1. MCP tools\n'));
  for (const heading of [
    '### 2. Bot. Done.',
    '### 3. Chat and people. Done.',
    '### 4. cloudflared. Done.',
    '### 5. Turn it on. Done.',
    '### 6. Address. Done.',
    '### 7. Terminals on the phone. Done.',
    '### 8. Check. Done.'
  ]) {
    assert.ok(finished.includes(heading), `expected heading: ${heading}`);
  }

  const groupWithoutUsers = buildSetupGuide(baseState({
    chatIdSet: true,
    chatType: 'group',
    allowedUsersCount: 0
  }));
  assert.ok(!groupWithoutUsers.includes('### 3. Chat and people. Done.'));

  const incompleteOwn = buildSetupGuide(baseState({
    miniAppEnabled: true,
    tunnelMode: 'own',
    tunnelHostnameSet: true,
    tunnelTokenSet: false
  }));
  assert.ok(!incompleteOwn.includes('### 6. Address. Done.'));

  const tempEnabled = buildSetupGuide(baseState({
    miniAppEnabled: true,
    tunnelMode: 'temporary',
    tunnelState: 'online',
    telegramState: 'listening'
  }));
  assert.ok(tempEnabled.includes('### 6. Address. Done.'));
  assert.ok(tempEnabled.includes('### 8. Check. Done.'));
});

test('includes only the cloudflared install command for the given platform', () => {
  const mac = buildSetupGuide(baseState({ platform: 'darwin' }));
  assert.ok(mac.includes(CLOUDFLARED_INSTALL.darwin.command));
  assert.ok(!mac.includes(CLOUDFLARED_INSTALL.win32.command));
  assert.ok(!mac.includes(CLOUDFLARED_INSTALL.linux.link));

  const win = buildSetupGuide(baseState({ platform: 'win32' }));
  assert.ok(win.includes(CLOUDFLARED_INSTALL.win32.command));
  assert.ok(!win.includes(CLOUDFLARED_INSTALL.darwin.command));
  assert.ok(!win.includes(CLOUDFLARED_INSTALL.linux.link));

  const linux = buildSetupGuide(baseState({ platform: 'linux' }));
  assert.ok(linux.includes(CLOUDFLARED_INSTALL.linux.link));
  assert.ok(!linux.includes(CLOUDFLARED_INSTALL.darwin.command));
  assert.ok(!linux.includes(CLOUDFLARED_INSTALL.win32.command));
});

test('settings table matches settings.describe() and FREE_SETTINGS with hidden secrets', () => {
  const described = settings.describe().filter((entry) => entry.group === 'telegram' || entry.group === 'miniapp');
  const text = buildSetupGuide(baseState({ settings: settings.describe() }));
  const table = sectionOf(text, '## Settings');

  assert.ok(described.length > 0);
  for (const entry of described) {
    const row = table.split('\n').find((line) => line.startsWith(`| \`${entry.key}\` |`));
    assert.ok(row, `missing table row for ${entry.key}`);
    const expectedApproval = FREE_SETTINGS.has(entry.key) ? 'applies at once' : 'needs approval';
    assert.ok(row.includes(entry.label), `missing label for ${entry.key}`);
    assert.ok(row.endsWith(`| ${expectedApproval} |`), `wrong approval column for ${entry.key}: ${row}`);
    if (entry.type === 'secret') {
      assert.ok(row.includes('enter it in the panel'), `secret row should tell user to enter in panel: ${row}`);
    }
  }
});

test('GET /api/setup-guide enforces token and origin and never leaks private values', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-setup-guide-test-'));
  tempDirs.push(root);
  const home = path.join(root, 'home');
  const a2aHome = path.join(root, 'a2a');
  const logsDir = path.join(root, 'logs');
  const accountsDir = path.join(root, 'accounts');
  const presetsDir = path.join(root, 'presets');
  const teamsDir = path.join(root, 'teams');
  const sessionsDir = path.join(root, 'sessions');
  const workspace = path.join(root, 'secret-workspace-folder');
  const fakeCloudflared = path.join(root, 'secret-cloudflared-bin');
  const tokenFile = path.join(root, 'token');
  const settingsFile = path.join(a2aHome, 'settings.json');

  for (const dir of [home, a2aHome, logsDir, accountsDir, presetsDir, teamsDir, sessionsDir, workspace]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(fakeCloudflared, '#!/bin/sh\necho "cloudflared version 2026.1.0"\n', { mode: 0o755 });
  fs.writeFileSync(tokenFile, `${TOKEN}\n`);
  fs.writeFileSync(settingsFile, JSON.stringify({
    A2A_TELEGRAM_ENABLED: false,
    A2A_TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    A2A_TELEGRAM_CHAT_ID: CHAT_ID,
    A2A_TELEGRAM_ALLOWED_USER_IDS: USER_IDS,
    A2A_TELEGRAM_WORKSPACE: workspace,
    A2A_TUNNEL_HOSTNAME: TUNNEL_HOST,
    A2A_TUNNEL_TOKEN: TUNNEL_TOKEN,
    A2A_CLOUDFLARED_BIN: fakeCloudflared,
    A2A_MINIAPP_ENABLED: false,
    A2A_MINIAPP_PORT: 5299
  }, null, 2));

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const env = cleanEnv({
    HOME: home,
    USERPROFILE: home,
    A2A_REAL_HOME: home,
    A2A_HOME: a2aHome,
    A2A_LOGS_DIR: logsDir,
    A2A_TOKEN_FILE: tokenFile,
    A2A_SETTINGS_FILE: settingsFile,
    A2A_ACCOUNTS_DIR: accountsDir,
    A2A_PRESETS_DIR: presetsDir,
    A2A_TEAMS_DIR: teamsDir,
    A2A_SESSIONS_DIR: sessionsDir,
    A2A_PORT: String(port),
    A2A_TELEGRAM_API: 'http://127.0.0.1:1'
  });

  const proc = trackProc(spawn(process.execPath, [SERVER_PATH], { env, stdio: ['ignore', 'pipe', 'pipe'] }));
  try {
    await waitFor(async () => {
      try {
        return (await fetch(`${base}/health`)).ok;
      } catch (err) {
        return false;
      }
    });

    assert.strictEqual((await fetch(`${base}/api/setup-guide`)).status, 401);
    assert.strictEqual((await fetch(`${base}/api/setup-guide`, { headers: { 'X-A2A-Token': 'wrong-token' } })).status, 401);
    assert.strictEqual((await fetch(`${base}/api/setup-guide`, { headers: { 'X-A2A-Token': TOKEN, Origin: 'https://evil.example' } })).status, 403);
    assert.strictEqual((await fetch(`${base}/api/setup-guide`, { method: 'POST', headers: { 'X-A2A-Token': TOKEN } })).status, 405);

    const res = await fetch(`${base}/api/setup-guide`, { headers: { 'X-A2A-Token': TOKEN } });
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(typeof body.text, 'string');

    assert.ok(body.text.includes(`http://127.0.0.1:${port}/dashboard`));
    assert.ok(body.text.includes('Send only port 5299 to a tunnel'));
    assert.ok(body.text.includes('Bot token: set'));
    assert.ok(body.text.includes('Chat: set (group)'));
    assert.ok(body.text.includes('Allowed people: 2'));
    assert.ok(body.text.includes('Workspace: set'));
    assert.ok(body.text.includes('Address: own address'));
    assert.ok(body.text.includes('### 2. Bot. Done.'));
    assert.ok(body.text.includes('### 3. Chat and people. Done.'));
    assert.ok(body.text.includes('### 6. Address. Done.'));

    for (const secret of [
      BOT_TOKEN,
      TUNNEL_TOKEN,
      TUNNEL_HOST,
      CHAT_ID,
      '5544332211',
      '6655443322',
      workspace,
      fakeCloudflared,
      root,
      home,
      'secret-workspace-folder',
      'secret-cloudflared-bin'
    ]) {
      assert.ok(!body.text.includes(secret), `leaked private value: ${secret}`);
    }
    assert.ok(!/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(body.text));
  } finally {
    const done = new Promise((resolve) => proc.once('exit', resolve));
    stopProc(proc);
    await Promise.race([done, new Promise((r) => setTimeout(r, 3000))]);
    if (proc.exitCode === null) {
      try { proc.kill('SIGKILL'); } catch (err) {}
    }
  }
});

test('the guide for an own server needs no cloudflared and is only done when hostname and key are there', () => {
  const own = (overrides) => buildSetupGuide(baseState({ miniAppEnabled: true, tunnelMode: 'relay', ...overrides }));
  const complete = own({ relayHostSet: true, relayKeySet: true });
  assert.ok(complete.includes('Address: own server'));
  assert.ok(complete.includes('### 4. cloudflared. Done.'));
  assert.ok(complete.includes('### 6. Address. Done.'));
  assert.ok(complete.includes('do not ask for it in the chat'));

  for (const half of [{ relayHostSet: true, relayKeySet: false }, { relayHostSet: false, relayKeySet: true }]) {
    const text = own(half);
    assert.ok(text.includes('### 6. Address\n'), JSON.stringify(half));
    assert.ok(!text.includes('### 6. Address. Done.'));
  }
});
