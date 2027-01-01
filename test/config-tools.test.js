const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const readline = require('node:readline');
const { spawn, execFileSync } = require('node:child_process');
const { killProcessTree } = require('../src/platform');
const {
  MODERN_VERSION,
  META_PROTOCOL_VERSION,
  META_CLIENT_CAPABILITIES,
  META_CLIENT_INFO
} = require('../src/mcp-protocol');

const ROOT = path.join(__dirname, '..');
const CLI_PATH = path.join(ROOT, 'cli.js');
const SERVER_PATH = path.join(ROOT, 'server.js');
const FAKE_EXT = process.platform === 'win32' ? '.cmd' : '.sh';
const FAKE_AGY = path.join(__dirname, `fake-agy${FAKE_EXT}`);
const FAKE_CLAUDE = path.join(__dirname, `fake-claude${FAKE_EXT}`);
const FAKE_CODEX = path.join(__dirname, `fake-codex${FAKE_EXT}`);
const TOKEN = 'f'.repeat(64);
const BOT_TOKEN = '123456789:AAH' + 'b'.repeat(32);
const TUNNEL_TOKEN = 'T'.repeat(32) + 'SecretTunnelToken9900';
const RELAY_KEY = 'R'.repeat(32) + 'SecretRelayKey7711';
const API_KEY_SECRET = 'sk-ant-secret-key-' + 'k'.repeat(24);

const FREE_SETTINGS_EXPECTED = new Set([
  'A2A_TASK_TIMEOUT_MS',
  'A2A_IDLE_TIMEOUT_MS',
  'A2A_MAX_CONCURRENT',
  'A2A_MAX_OUTPUT_CHARS',
  'A2A_KILL_ESCALATION_MS',
  'A2A_VERIFY_TIMEOUT_MS',
  'A2A_LOG_RETENTION_DAYS',
  'A2A_MAX_SESSIONS',
  'A2A_KEEP_SIGN_INS',
  'A2A_TASK_MAX_MEMORY_MB',
  'A2A_TASK_MAX_CPU_PERCENT',
  'A2A_TASK_LOW_PRIORITY',
  'A2A_TEAM_ATTEMPTS',
  'A2A_TEAM_FIX_ROUNDS',
  'A2A_UPDATE_CHECK',
  'A2A_TELEGRAM_NOTIFY_TASKS',
  'A2A_TELEGRAM_NOTIFY_RUNS',
  'A2A_TELEGRAM_NOTIFY_SESSIONS',
  'A2A_TELEGRAM_NOTIFY_ACCOUNTS'
]);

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

function modernMeta() {
  return {
    [META_PROTOCOL_VERSION]: MODERN_VERSION,
    [META_CLIENT_CAPABILITIES]: {},
    [META_CLIENT_INFO]: { name: 'config-test-client', version: '1.0.0' }
  };
}

function cleanEnv(extraEnv = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('A2A_')) delete env[key];
  }
  return { ...env, ...extraEnv };
}

async function createSandbox(extraEnv = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-config-tools-test-'));
  tempDirs.push(root);
  const home = path.join(root, 'home');
  const a2aHome = path.join(root, 'a2a');
  const logsDir = path.join(root, 'logs');
  const accountsDir = path.join(root, 'accounts');
  const presetsDir = path.join(root, 'presets');
  const teamsDir = path.join(root, 'teams');
  const sessionsDir = path.join(root, 'sessions');
  const workspace = path.join(root, 'ws');
  const tokenFile = path.join(root, 'token');
  const settingsFile = path.join(a2aHome, 'settings.json');
  const clockFile = path.join(root, 'clock.js');
  const minutesFile = path.join(root, 'minutes-later');

  for (const dir of [home, a2aHome, logsDir, accountsDir, presetsDir, teamsDir, sessionsDir, workspace]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(tokenFile, `${TOKEN}\n`);
  fs.writeFileSync(clockFile, `const fs = require('fs');
const now = Date.now;
let later = 0;
setInterval(() => { try { later = Number(fs.readFileSync(${JSON.stringify(minutesFile)}, 'utf-8')) * 60000 || 0; } catch (err) {} }, 20).unref();
Date.now = () => now() + later;
`);

  const port = await freePort();
  const appPort = await freePort();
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
    AGY_BIN: FAKE_AGY,
    CLAUDE_BIN: FAKE_CLAUDE,
    CODEX_BIN: FAKE_CODEX,
    A2A_TELEGRAM_API: 'http://127.0.0.1:1',
    ...extraEnv
  });

  const sb = {
    root,
    home,
    a2aHome,
    logsDir,
    accountsDir,
    presetsDir,
    teamsDir,
    sessionsDir,
    workspace,
    tokenFile,
    settingsFile,
    clockFile,
    minutesFile,
    port,
    appPort,
    base: `http://127.0.0.1:${port}`,
    token: TOKEN,
    env,
    proc: null,
    output: ''
  };

  sb.startServer = async ({ useClock = false } = {}) => {
    const args = useClock ? ['-r', clockFile, SERVER_PATH] : [SERVER_PATH];
    sb.proc = trackProc(spawn(process.execPath, args, { env: sb.env, stdio: ['ignore', 'pipe', 'pipe'] }));
    for (const stream of [sb.proc.stdout, sb.proc.stderr]) {
      stream.on('data', (chunk) => {
        sb.output += chunk.toString('utf-8');
      });
    }
    await waitFor(async () => {
      try {
        return (await fetch(`${sb.base}/health`)).ok;
      } catch (err) {
        return false;
      }
    });
  };

  sb.stopServer = async () => {
    if (!sb.proc || sb.proc.exitCode !== null) return;
    const done = new Promise((resolve) => sb.proc.once('exit', resolve));
    stopProc(sb.proc);
    await Promise.race([done, new Promise((r) => setTimeout(r, 3000))]);
    if (sb.proc.exitCode === null) {
      try { sb.proc.kill('SIGKILL'); } catch (err) {}
    }
    sb.proc = null;
  };

  sb.authedHeaders = () => ({ 'X-A2A-Token': sb.token, 'Content-Type': 'application/json' });

  sb.pendingApprovals = async () => {
    const res = await fetch(`${sb.base}/api/approvals`, { headers: { 'X-A2A-Token': sb.token } });
    const data = await res.json();
    return data.pending || [];
  };

  sb.decideApproval = async (approval, decision) => {
    const res = await fetch(`${sb.base}/api/approvals/${approval.id}/decision`, {
      method: 'POST',
      headers: sb.authedHeaders(),
      body: JSON.stringify({ decision, fingerprint: approval.fingerprint })
    });
    return { status: res.status, body: await res.json() };
  };

  return sb;
}

function spawnMcp(env) {
  const proc = trackProc(spawn(process.execPath, [CLI_PATH, 'mcp'], {
    env,
    stdio: ['pipe', 'pipe', 'pipe']
  }));
  const responses = new Map();
  let stderr = '';
  proc.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf-8');
  });
  const rl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
  rl.on('line', (line) => {
    try {
      const msg = JSON.parse(line);
      if (Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== null) {
        responses.set(`${typeof msg.id}:${msg.id}`, msg);
      }
    } catch (err) {}
  });
  let nextId = 1;

  function sendRequest(method, params) {
    const id = nextId++;
    const key = `${typeof id}:${id}`;
    responses.delete(key);
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return { id, key, promise: waitFor(() => responses.get(key)) };
  }

  async function callTool(name, args = {}) {
    const { promise } = sendRequest('tools/call', { name, arguments: args, _meta: modernMeta() });
    const msg = await promise;
    assert.strictEqual(msg.error, undefined, JSON.stringify(msg.error));
    return {
      isError: msg.result.isError === true,
      text: msg.result.content && msg.result.content[0] ? msg.result.content[0].text : '',
      raw: msg.result
    };
  }

  function startToolCall(name, args = {}) {
    const { id, promise } = sendRequest('tools/call', { name, arguments: args, _meta: modernMeta() });
    return {
      id,
      promise: promise.then((msg) => ({
        isError: msg.result.isError === true,
        text: msg.result.content && msg.result.content[0] ? msg.result.content[0].text : '',
        raw: msg.result
      }))
    };
  }

  async function close() {
    if (proc.exitCode !== null) return;
    const exited = new Promise((resolve) => proc.once('exit', resolve));
    try { proc.stdin.end(); } catch (err) {}
    await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
    if (proc.exitCode === null) stopProc(proc);
  }

  return { proc, callTool, startToolCall, close, getStderr: () => stderr };
}

function walkFiles(dir) {
  const found = [];
  if (!fs.existsSync(dir)) return found;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) found.push(...walkFiles(full));
    else if (entry.isFile()) found.push(full);
  }
  return found;
}

function sampleSettingValue(setting, sb) {
  if (setting.key === 'A2A_TELEGRAM_BOT_TOKEN') return BOT_TOKEN;
  if (setting.key === 'A2A_TUNNEL_TOKEN') return TUNNEL_TOKEN;
  if (setting.key === 'A2A_MINIAPP_PORT') return sb.appPort;
  if (setting.key === 'A2A_MINIAPP_ENABLED') return true;
  if (setting.key === 'A2A_TELEGRAM_ENABLED') return true;
  if (setting.key === 'A2A_TELEGRAM_CHAT_ID') return '7770001';
  if (setting.key === 'A2A_TELEGRAM_ALLOWED_USER_IDS') return '7770001,7770002';
  if (setting.key === 'A2A_TUNNEL_HOSTNAME') return 'panel.example.com';
  if (setting.key === 'A2A_RELAY_HOST') return 'relay.invalid';
  if (setting.key === 'A2A_RELAY_KEY') return RELAY_KEY;
  if (setting.key === 'A2A_NPM_REGISTRY') return 'https://registry.example.com';
  if (setting.key === 'A2A_PLUGIN_MARKET') return 'https://plugins.example.com/market.json';
  if (setting.key === 'A2A_PLUGIN_MARKETS') return 'https://raw.githubusercontent.com/you/plugins/HEAD/market.json';
  if (setting.type === 'path') return sb.workspace;
  if (setting.type === 'bool') return !setting.default;
  if (setting.type === 'int') {
    const min = setting.min ?? 0;
    const max = setting.max ?? setting.default + 100;
    return setting.default === min ? Math.min(max, min + 1) : Math.max(min, setting.default - 1);
  }
  throw new Error(`No sample value for ${setting.key}`);
}

test('server not running returns a clear message naming a2a-panel server start', async () => {
  const sb = await createSandbox();
  const mcp = spawnMcp(sb.env);
  try {
    const readRes = await mcp.callTool('a2a_config_read', { area: 'overview' });
    assert.strictEqual(readRes.isError, true);
    assert.match(readRes.text, /not reachable/i);
    assert.match(readRes.text, /a2a-panel server start/);

    const changeRes = await mcp.callTool('a2a_config_change', {
      changes: [{ action: 'settings.set', values: { A2A_MAX_CONCURRENT: 4 } }]
    });
    assert.strictEqual(changeRes.isError, true);
    assert.match(changeRes.text, /not reachable/i);
    assert.match(changeRes.text, /a2a-panel server start/);
  } finally {
    await mcp.close();
  }
});

test('GET /api/config and POST /api/config/changes require token and same origin', async () => {
  const sb = await createSandbox();
  await sb.startServer();
  try {
    assert.strictEqual((await fetch(`${sb.base}/api/config`)).status, 401);
    assert.strictEqual((await fetch(`${sb.base}/api/config`, { headers: { 'X-A2A-Token': 'wrong-token' } })).status, 401);
    assert.strictEqual((await fetch(`${sb.base}/api/config`, { headers: { 'X-A2A-Token': sb.token, Origin: 'https://evil.example' } })).status, 403);
    assert.strictEqual((await fetch(`${sb.base}/api/config`, { headers: { 'X-A2A-Token': sb.token } })).status, 200);

    const payload = JSON.stringify({ changes: [{ action: 'settings.set', values: { A2A_MAX_CONCURRENT: 4 } }] });
    assert.strictEqual((await fetch(`${sb.base}/api/config/changes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload })).status, 401);
    assert.strictEqual((await fetch(`${sb.base}/api/config/changes`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-A2A-Token': 'wrong' }, body: payload })).status, 401);
    assert.strictEqual((await fetch(`${sb.base}/api/config/changes`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-A2A-Token': sb.token, Origin: 'https://evil.example' }, body: payload })).status, 403);
  } finally {
    await sb.stopServer();
  }
});

test('every setting key in settings.describe() can be read, free keys apply at once, and every other key requires panel approval', async () => {
  const sb = await createSandbox();
  await sb.startServer();
  const mcp = spawnMcp(sb.env);
  try {
    const cfgRes = await fetch(`${sb.base}/api/config`, { headers: { 'X-A2A-Token': sb.token } });
    const cfg = await cfgRes.json();
    const allSettings = cfg.settings;
    assert.ok(allSettings.length >= 30);

    const settingsText = await mcp.callTool('a2a_config_read', { area: 'settings' });
    assert.strictEqual(settingsText.isError, false);
    for (const s of allSettings) {
      assert.ok(settingsText.text.includes(s.key), `missing ${s.key} in settings read`);
      assert.ok(settingsText.text.includes(s.label), `missing label for ${s.key}`);
      const expectedNeedsApproval = !FREE_SETTINGS_EXPECTED.has(s.key);
      assert.strictEqual(s.needsApproval, expectedNeedsApproval, `needsApproval mismatch for ${s.key}`);
    }

    for (const area of ['overview', 'accounts', 'teams', 'presets', 'services', 'telegram']) {
      const areaRes = await mcp.callTool('a2a_config_read', { area });
      assert.strictEqual(areaRes.isError, false, area);
      assert.ok(areaRes.text.length > 20, area);
    }

    const freeKeys = allSettings.filter((s) => FREE_SETTINGS_EXPECTED.has(s.key));
    const gatedKeys = allSettings.filter((s) => !FREE_SETTINGS_EXPECTED.has(s.key));
    assert.strictEqual(freeKeys.length, FREE_SETTINGS_EXPECTED.size);
    assert.ok(gatedKeys.length >= 16);

    for (const s of freeKeys) {
      const nextVal = sampleSettingValue(s, sb);
      const res = await mcp.callTool('a2a_config_change', {
        changes: [{ action: 'settings.set', values: { [s.key]: nextVal } }]
      });
      assert.strictEqual(res.isError, false, `${s.key}: ${res.text}`);
      assert.ok(res.text.includes(s.label), `${s.key}: ${res.text}`);
      assert.strictEqual((await sb.pendingApprovals()).length, 0, `${s.key} should not create a card`);
      const after = (await (await fetch(`${sb.base}/api/config`, { headers: { 'X-A2A-Token': sb.token } })).json()).settings.find((item) => item.key === s.key);
      assert.strictEqual(after.value, nextVal, `${s.key} value should be updated`);
    }

    const orderedGated = [
      ...gatedKeys.filter((s) => s.key === 'A2A_MINIAPP_PORT'),
      ...gatedKeys.filter((s) => s.key === 'A2A_TUNNEL_HOSTNAME'),
      ...gatedKeys.filter((s) => s.key === 'A2A_MINIAPP_ENABLED'),
      ...gatedKeys.filter((s) => !['A2A_MINIAPP_PORT', 'A2A_TUNNEL_HOSTNAME', 'A2A_MINIAPP_ENABLED', 'A2A_TELEGRAM_ENABLED', 'A2A_TUNNEL_TOKEN'].includes(s.key)),
      ...gatedKeys.filter((s) => s.key === 'A2A_TELEGRAM_ENABLED'),
      ...gatedKeys.filter((s) => s.key === 'A2A_TUNNEL_TOKEN')
    ];

    for (const s of orderedGated) {
      const nextVal = sampleSettingValue(s, sb);
      const beforeCfg = await (await fetch(`${sb.base}/api/config`, { headers: { 'X-A2A-Token': sb.token } })).json();
      const beforeEntry = beforeCfg.settings.find((item) => item.key === s.key);
      const pendingCall = mcp.startToolCall('a2a_config_change', {
        changes: [{ action: 'settings.set', values: { [s.key]: nextVal } }],
        reason: `Test changing ${s.key}`
      });
      const card = await waitFor(async () => (await sb.pendingApprovals()).find((a) => a.kind === 'config-change'));
      assert.match(card.title, /^Change the setup of a2a-panel: 1 change$/);
      assert.strictEqual(card.details, `Test changing ${s.key}`);
      const expectedRisk = s.group === 'telegram' || s.group === 'miniapp' ? 'high' : 'normal';
      assert.strictEqual(card.risk, expectedRisk, `${s.key} risk`);

      const duringCfg = await (await fetch(`${sb.base}/api/config`, { headers: { 'X-A2A-Token': sb.token } })).json();
      const duringEntry = duringCfg.settings.find((item) => item.key === s.key);
      assert.strictEqual(duringEntry.value, beforeEntry.value, `${s.key} must not change before approval`);
      assert.strictEqual(duringEntry.isSet, beforeEntry.isSet, `${s.key} isSet must not change before approval`);

      const decided = await sb.decideApproval(card, 'approve');
      assert.strictEqual(decided.status, 200);
      assert.strictEqual(decided.body.approval.state, 'done', `${s.key}: ${decided.body.approval.error}`);

      const answer = await pendingCall.promise;
      assert.strictEqual(answer.isError, false, `${s.key}: ${answer.text}`);
      assert.match(answer.text, /^APPROVED/);
      assert.ok(answer.text.includes(s.label));
      if (s.type === 'secret') {
        assert.ok(answer.text.includes('new value (hidden)'));
        assert.ok(!answer.text.includes(nextVal));
      }

      const afterCfg = await (await fetch(`${sb.base}/api/config`, { headers: { 'X-A2A-Token': sb.token } })).json();
      const afterEntry = afterCfg.settings.find((item) => item.key === s.key);
      if (s.type === 'secret') {
        assert.strictEqual(afterEntry.isSet, true, `${s.key} should be set`);
        assert.strictEqual(afterEntry.value, '');
      } else {
        assert.strictEqual(afterEntry.value, nextVal, `${s.key} should be updated after approval`);
      }

      if (s.key === 'A2A_MINIAPP_ENABLED' || s.key === 'A2A_TELEGRAM_ENABLED') {
        const offCall = mcp.startToolCall('a2a_config_change', {
          changes: [{ action: 'settings.set', values: { [s.key]: false } }]
        });
        const offCard = await waitFor(async () => (await sb.pendingApprovals()).find((a) => a.kind === 'config-change'));
        await sb.decideApproval(offCard, 'approve');
        await offCall.promise;
      }
    }
  } finally {
    await mcp.close();
    await sb.stopServer();
  }
});

test('validation is atomic: one wrong change in a list of three changes nothing and names the change and reason', async () => {
  const sb = await createSandbox();
  await sb.startServer();
  const mcp = spawnMcp(sb.env);
  try {
    const res = await mcp.callTool('a2a_config_change', {
      changes: [
        { action: 'settings.set', values: { A2A_MAX_CONCURRENT: 3 } },
        { action: 'team.delete', id: 'no-such-team' },
        { action: 'preset.create', id: 'should-not-exist', title: 'Should Not Exist' }
      ]
    });
    assert.strictEqual(res.isError, true);
    assert.match(res.text, /Change 2 \(team\.delete\)/);
    assert.match(res.text, /not found/i);

    const cfg = await (await fetch(`${sb.base}/api/config`, { headers: { 'X-A2A-Token': sb.token } })).json();
    assert.strictEqual(cfg.settings.find((s) => s.key === 'A2A_MAX_CONCURRENT').value, 6);
    assert.strictEqual(cfg.presets.list.length, 0);
    assert.strictEqual((await sb.pendingApprovals()).length, 0);
    assert.strictEqual(fs.existsSync(sb.settingsFile), false);
  } finally {
    await mcp.close();
    await sb.stopServer();
  }
});

test('reject and expiry do not apply changes', async () => {
  const sb = await createSandbox();
  await sb.startServer({ useClock: true });
  const mcp = spawnMcp(sb.env);
  try {
    const rejCall = mcp.startToolCall('a2a_config_change', {
      changes: [
        { action: 'settings.set', values: { A2A_MAX_CONCURRENT: 2 } },
        { action: 'settings.set', values: { A2A_NPM_REGISTRY: 'https://reject.example.com' } }
      ],
      reason: 'Will be rejected'
    });
    const rejCard = await waitFor(async () => (await sb.pendingApprovals()).find((a) => a.kind === 'config-change'));
    assert.strictEqual(rejCard.title, 'Change the setup of a2a-panel: 2 changes');
    assert.strictEqual(rejCard.risk, 'normal');
    const rejDecided = await sb.decideApproval(rejCard, 'reject');
    assert.strictEqual(rejDecided.body.approval.state, 'rejected');
    const rejAns = await rejCall.promise;
    assert.strictEqual(rejAns.isError, false);
    assert.match(rejAns.text, /^REJECTED/);

    const afterReject = await (await fetch(`${sb.base}/api/config`, { headers: { 'X-A2A-Token': sb.token } })).json();
    assert.strictEqual(afterReject.settings.find((s) => s.key === 'A2A_MAX_CONCURRENT').value, 6);
    assert.strictEqual(afterReject.settings.find((s) => s.key === 'A2A_NPM_REGISTRY').value, 'https://registry.npmjs.org');

    const expCall = mcp.startToolCall('a2a_config_change', {
      changes: [{ action: 'settings.set', values: { A2A_NPM_REGISTRY: 'https://expire.example.com' } }],
      reason: 'Will expire'
    });
    const expCard = await waitFor(async () => (await sb.pendingApprovals()).find((a) => a.kind === 'config-change'));
    fs.writeFileSync(sb.minutesFile, '20');
    await waitFor(async () => (await sb.pendingApprovals()).length === 0);
    const expAns = await expCall.promise;
    assert.strictEqual(expAns.isError, false);
    assert.match(expAns.text, /^NO ANSWER/);

    const afterExpire = await (await fetch(`${sb.base}/api/config`, { headers: { 'X-A2A-Token': sb.token } })).json();
    assert.strictEqual(afterExpire.settings.find((s) => s.key === 'A2A_NPM_REGISTRY').value, 'https://registry.npmjs.org');
  } finally {
    await mcp.close();
    await sb.stopServer();
  }
});

test('approving config-change over mini-app or telegram context is refused with 403, while rejecting works', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-config-via-test-'));
  tempDirs.push(tmp);
  const script = `
    const assert = require('node:assert');
    const approvals = require(${JSON.stringify(path.join(ROOT, 'src', 'approvals.js'))});
    const configChanges = require(${JSON.stringify(path.join(ROOT, 'src', 'config-changes.js'))});
    const settings = require(${JSON.stringify(path.join(ROOT, 'src', 'settings.js'))});
    (async () => {
      const first = await configChanges.submitChanges({
        changes: [{ action: 'settings.set', values: { A2A_NPM_REGISTRY: 'https://remote.example.com' } }],
        reason: 'Remote test'
      });
      assert.strictEqual(first.status, 'pending');
      for (const via of ['mini-app', 'telegram', 'other', undefined]) {
        await assert.rejects(
          approvals.decide(first.approval.id, { decision: 'approve', fingerprint: first.approval.fingerprint, by: 'Tester', via }),
          (err) => err.status === 403 && err.code === 'not-allowed' && err.message === 'Approve this in the panel on your computer.'
        );
      }
      assert.strictEqual(approvals.get(first.approval.id).state, 'pending');
      assert.strictEqual(settings.get('A2A_NPM_REGISTRY'), 'https://registry.npmjs.org');

      const rejectedMini = await approvals.decide(first.approval.id, { decision: 'reject', fingerprint: first.approval.fingerprint, by: 'Tester', via: 'mini-app' });
      assert.strictEqual(rejectedMini.state, 'rejected');

      const second = await configChanges.submitChanges({
        changes: [{ action: 'settings.set', values: { A2A_NPM_REGISTRY: 'https://remote2.example.com' } }]
      });
      const rejectedTg = await approvals.decide(second.approval.id, { decision: 'reject', fingerprint: second.approval.fingerprint, by: 'Tester', via: 'telegram' });
      assert.strictEqual(rejectedTg.state, 'rejected');

      const third = await configChanges.submitChanges({
        changes: [{ action: 'settings.set', values: { A2A_NPM_REGISTRY: 'https://panel.example.com' } }]
      });
      const approvedPanel = await approvals.decide(third.approval.id, { decision: 'approve', fingerprint: third.approval.fingerprint, by: 'You, in the panel', via: 'panel' });
      assert.strictEqual(approvedPanel.state, 'done');
      assert.strictEqual(settings.get('A2A_NPM_REGISTRY'), 'https://panel.example.com');
      console.log('OK');
    })().catch((err) => { console.error(err); process.exit(1); });
  `;
  const env = cleanEnv({
    HOME: tmp,
    A2A_HOME: tmp,
    A2A_LOGS_DIR: path.join(tmp, 'logs'),
    A2A_TEAMS_DIR: path.join(tmp, 'teams'),
    A2A_ACCOUNTS_DIR: path.join(tmp, 'accounts'),
    A2A_PRESETS_DIR: path.join(tmp, 'presets'),
    A2A_SETTINGS_FILE: path.join(tmp, 'settings.json')
  });
  const out = execFileSync(process.execPath, ['-e', script], { env, encoding: 'utf-8' });
  assert.strictEqual(out.trim(), 'OK');
});

test('secrets (bot token, tunnel token, API key) never appear in answers, approvals.json, audit log, server output, GET /api/config or any other sandbox file', async () => {
  const sb = await createSandbox();
  await sb.startServer();
  const mcp = spawnMcp(sb.env);
  try {
    const call = mcp.startToolCall('a2a_config_change', {
      changes: [
        { action: 'settings.set', values: { A2A_TELEGRAM_BOT_TOKEN: BOT_TOKEN, A2A_TUNNEL_TOKEN: TUNNEL_TOKEN, A2A_RELAY_KEY: RELAY_KEY } },
        { action: 'account.create', id: 'api-secret-acc', service: 'anthropic', label: 'Anthropic API', apiKey: API_KEY_SECRET }
      ],
      reason: `Configure secrets ${BOT_TOKEN} ${TUNNEL_TOKEN} ${RELAY_KEY} ${API_KEY_SECRET}`
    });

    const card = await waitFor(async () => (await sb.pendingApprovals()).find((a) => a.kind === 'config-change'));
    assert.strictEqual(card.risk, 'high');
    const cardJson = JSON.stringify(card);
    for (const secret of [BOT_TOKEN, TUNNEL_TOKEN, RELAY_KEY, API_KEY_SECRET]) {
      assert.ok(!cardJson.includes(secret), 'secret leaked in approval card');
    }
    assert.ok(card.facts.some((f) => f.label === 'Bot token' && f.value.includes('new value (hidden)')));
    assert.ok(card.facts.some((f) => f.label === 'Tunnel token' && f.value.includes('new value (hidden)')));
    assert.ok(card.facts.some((f) => f.label === 'Account api-secret-acc' && f.value.includes('new value (hidden)')));

    const decided = await sb.decideApproval(card, 'approve');
    assert.strictEqual(decided.status, 200);
    assert.strictEqual(decided.body.approval.state, 'done', decided.body.approval.error);
    const answer = await call.promise;
    assert.strictEqual(answer.isError, false);
    assert.match(answer.text, /^APPROVED/);

    const readOutputs = [];
    for (const area of ['overview', 'settings', 'accounts', 'telegram']) {
      readOutputs.push((await mcp.callTool('a2a_config_read', { area })).text);
    }
    const rawApiConfig = await (await fetch(`${sb.base}/api/config`, { headers: { 'X-A2A-Token': sb.token } })).text();

    const textsToCheck = [
      answer.text,
      JSON.stringify(decided.body),
      ...readOutputs,
      rawApiConfig,
      sb.output,
      mcp.getStderr()
    ];
    for (const secret of [BOT_TOKEN, TUNNEL_TOKEN, RELAY_KEY, API_KEY_SECRET]) {
      for (const blob of textsToCheck) {
        assert.ok(!blob.includes(secret), 'secret leaked in output');
      }
    }

    const allowedSecretFiles = new Set([
      path.resolve(sb.settingsFile),
      path.resolve(path.join(sb.accountsDir, 'api-secret-acc', 'api-key'))
    ]);
    assert.ok(fs.existsSync(sb.settingsFile));
    assert.ok(fs.existsSync(path.join(sb.accountsDir, 'api-secret-acc', 'api-key')));
    assert.ok(fs.existsSync(path.join(sb.a2aHome, 'approvals.json')));
    assert.ok(fs.existsSync(path.join(sb.a2aHome, 'session-audit.jsonl')));

    for (const file of walkFiles(sb.root)) {
      if (allowedSecretFiles.has(path.resolve(file))) continue;
      const content = fs.readFileSync(file, 'utf-8');
      for (const secret of [BOT_TOKEN, TUNNEL_TOKEN, RELAY_KEY, API_KEY_SECRET]) {
        assert.ok(!content.includes(secret), `secret leaked in ${file}`);
      }
    }
  } finally {
    await mcp.close();
    await sb.stopServer();
  }
});

test('a server restart between approval card and approval fails with the exact rule 5 message', async () => {
  const sb = await createSandbox();
  await sb.startServer();
  try {
    const submitRes = await fetch(`${sb.base}/api/config/changes`, {
      method: 'POST',
      headers: sb.authedHeaders(),
      body: JSON.stringify({
        changes: [{ action: 'settings.set', values: { A2A_TELEGRAM_BOT_TOKEN: BOT_TOKEN } }],
        reason: 'Set bot token'
      })
    });
    assert.strictEqual(submitRes.status, 202);
    const { approval } = await submitRes.json();
    assert.strictEqual(approval.state, 'pending');

    await sb.stopServer();
    await sb.startServer();

    const decided = await sb.decideApproval(approval, 'approve');
    assert.strictEqual(decided.status, 200);
    assert.strictEqual(decided.body.approval.state, 'failed');
    assert.strictEqual(decided.body.approval.error, 'Ask the AI to send the change again: the server was restarted in the meantime.');
    assert.strictEqual(fs.existsSync(sb.settingsFile), false);
  } finally {
    await sb.stopServer();
  }
});

test('state changes between card and approval fail cleanly without half-applying', async () => {
  const sb = await createSandbox();
  await sb.startServer();
  const mcp = spawnMcp(sb.env);
  try {
    const createdTeam = await mcp.callTool('a2a_config_change', {
      changes: [{ action: 'team.create', template: 'review-audit', id: 'temp-team', name: 'Temp Team', workspace: sb.workspace }]
    });
    assert.strictEqual(createdTeam.isError, false);

    const pendingCall = mcp.startToolCall('a2a_config_change', {
      changes: [
        { action: 'settings.set', values: { A2A_MAX_CONCURRENT: 2 } },
        { action: 'team.delete', id: 'temp-team' }
      ],
      reason: 'Lower concurrency and remove temp team'
    });
    const card = await waitFor(async () => (await sb.pendingApprovals()).find((a) => a.kind === 'config-change'));

    const delRes = await fetch(`${sb.base}/api/teams/temp-team`, { method: 'DELETE', headers: sb.authedHeaders() });
    assert.strictEqual(delRes.status, 200);

    const decided = await sb.decideApproval(card, 'approve');
    assert.strictEqual(decided.body.approval.state, 'failed');
    assert.match(decided.body.approval.error, /not found/i);

    const answer = await pendingCall.promise;
    assert.strictEqual(answer.isError, true);
    assert.match(answer.text, /FAILED/);

    const cfg = await (await fetch(`${sb.base}/api/config`, { headers: { 'X-A2A-Token': sb.token } })).json();
    assert.strictEqual(cfg.settings.find((s) => s.key === 'A2A_MAX_CONCURRENT').value, 6);
  } finally {
    await mcp.close();
    await sb.stopServer();
  }
});

test('team from template, preset default, account creation with next step, budget set and removed, and deletions', async () => {
  const sb = await createSandbox();
  await sb.startServer();
  const mcp = spawnMcp(sb.env);
  try {
    const setupRes = await mcp.callTool('a2a_config_change', {
      changes: [
        { action: 'team.create', template: 'review-audit', name: 'Review Squad', workspace: sb.workspace },
        { action: 'preset.create', id: 'my-style', template: 'nestjs-react' },
        { action: 'preset.default', id: 'my-style' },
        { action: 'account.create', provider: 'claude', label: 'Work Claude' },
        { action: 'account.update', id: 'claude-2', budget: { period: 'day', tokens: 500000, stop: true } }
      ]
    });
    assert.strictEqual(setupRes.isError, false, setupRes.text);
    assert.match(setupRes.text, /Review Squad/);
    assert.match(setupRes.text, /Default preset: none → my-style/);
    assert.match(setupRes.text, /Sign in: a2a-panel accounts login claude-2/);

    const teamsText = (await mcp.callTool('a2a_config_read', { area: 'teams' })).text;
    assert.match(teamsText, /Review Squad/);
    const presetsText = (await mcp.callTool('a2a_config_read', { area: 'presets' })).text;
    assert.match(presetsText, /my-style \(default\)/);
    const accountsText = (await mcp.callTool('a2a_config_read', { area: 'accounts' })).text;
    assert.match(accountsText, /claude-2 \("Work Claude"\).*500,000 tokens a day, then stop/);
    assert.ok(!accountsText.includes(sb.accountsDir));

    const updateRes = await mcp.callTool('a2a_config_change', {
      changes: [
        { action: 'team.update', id: 'review-audit', maxParallel: 2 },
        { action: 'preset.update', id: 'my-style', title: 'Team Style' },
        { action: 'preset.default', id: null },
        { action: 'account.update', id: 'claude-2', label: 'Primary Claude', budget: { period: 'day', tokens: 400000, stop: true } }
      ]
    });
    assert.strictEqual(updateRes.isError, false, updateRes.text);
    assert.strictEqual((await sb.pendingApprovals()).length, 0);
    const audited = fs.readFileSync(path.join(sb.a2aHome, 'session-audit.jsonl'), 'utf-8').trim().split('\n').map((line) => JSON.parse(line)).filter((entry) => entry.action === 'config-changed');
    assert.strictEqual(audited.length, 2);
    assert.ok(audited[1].changes.some((line) => /Primary Claude/.test(line)));

    const cfgAfterUpdate = await (await fetch(`${sb.base}/api/config`, { headers: { 'X-A2A-Token': sb.token } })).json();
    assert.strictEqual(cfgAfterUpdate.presets.defaultPreset, null);
    assert.strictEqual(cfgAfterUpdate.teams.list.find((t) => t.id === 'review-audit').maxParallel, 2);
    const acc = cfgAfterUpdate.accounts.find((a) => a.id === 'claude-2');
    assert.strictEqual(acc.label, 'Primary Claude');
    assert.strictEqual(acc.budget.tokens, 400000);

    const deleteCall = mcp.startToolCall('a2a_config_change', {
      changes: [
        { action: 'team.delete', id: 'review-audit' },
        { action: 'preset.delete', id: 'my-style' },
        { action: 'account.delete', id: 'claude-2' }
      ],
      reason: 'Clean up test items'
    });
    const delCard = await waitFor(async () => (await sb.pendingApprovals()).find((a) => a.kind === 'config-change'));
    assert.strictEqual(delCard.risk, 'high');
    assert.strictEqual(delCard.title, 'Change the setup of a2a-panel: 3 changes');
    const delDecided = await sb.decideApproval(delCard, 'approve');
    assert.strictEqual(delDecided.body.approval.state, 'done', delDecided.body.approval.error);
    const delAns = await deleteCall.promise;
    assert.match(delAns.text, /^APPROVED/);

    const cfgAfterDelete = await (await fetch(`${sb.base}/api/config`, { headers: { 'X-A2A-Token': sb.token } })).json();
    assert.strictEqual(cfgAfterDelete.teams.list.length, 0);
    assert.strictEqual(cfgAfterDelete.presets.list.length, 0);
    assert.strictEqual(cfgAfterDelete.accounts.find((a) => a.id === 'claude-2'), undefined);
  } finally {
    await mcp.close();
    await sb.stopServer();
  }
});

test('a limit that stops an account is only loosened after approval, making it stricter needs none', async () => {
  const sb = await createSandbox();
  await sb.startServer();
  const mcp = spawnMcp(sb.env);
  const budgetNow = async () => (await (await fetch(`${sb.base}/api/config`, { headers: { 'X-A2A-Token': sb.token } })).json()).accounts.find((a) => a.id === 'claude').budget;
  const change = (budget) => ({ changes: [{ action: 'account.update', id: 'claude', budget }] });
  const day = (tokens, stop) => ({ period: 'day', tokens, stop });
  try {
    for (const budget of [day(900000, false), null, day(500000, true), day(400000, true)]) {
      const res = await mcp.callTool('a2a_config_change', change(budget));
      assert.strictEqual(res.isError, false, res.text);
      assert.deepStrictEqual(await budgetNow(), budget);
    }
    await mcp.callTool('a2a_config_change', change({ period: 'day', tokens: 400000 }));
    assert.deepStrictEqual(await budgetNow(), day(400000, true));
    for (const looser of [day(400001, true), day(400000, false), { period: 'week', tokens: 400000, stop: true }, null]) {
      const call = mcp.startToolCall('a2a_config_change', change(looser));
      const card = await waitFor(async () => (await sb.pendingApprovals())[0]);
      assert.strictEqual(card.onlyInPanel, true);
      assert.match(card.facts[0].value, /^400,000 tokens a day, then stop → /);
      await sb.decideApproval(card, 'reject');
      assert.match((await call.promise).text, /^REJECTED/);
      assert.deepStrictEqual(await budgetNow(), day(400000, true));
    }
    const call = mcp.startToolCall('a2a_config_change', change(null));
    const card = await waitFor(async () => (await sb.pendingApprovals())[0]);
    await sb.decideApproval(card, 'approve');
    assert.match((await call.promise).text, /^APPROVED/);
    assert.strictEqual(await budgetNow(), null);
  } finally {
    await mcp.close();
    await sb.stopServer();
  }
});

test('when the AI stops waiting, its request goes away and nothing changes', async () => {
  const sb = await createSandbox();
  await sb.startServer();
  const mcp = spawnMcp(sb.env);
  const send = (message) => mcp.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  try {
    send({ id: 900, method: 'tools/call', params: { name: 'a2a_config_change', arguments: { changes: [{ action: 'settings.set', values: { A2A_TELEGRAM_BOT_TOKEN: BOT_TOKEN } }] }, _meta: modernMeta() } });
    const card = await waitFor(async () => (await sb.pendingApprovals())[0]);
    send({ method: 'notifications/cancelled', params: { requestId: 900 } });
    await waitFor(async () => (await sb.pendingApprovals()).length === 0);
    const late = await sb.decideApproval(card, 'approve');
    assert.strictEqual(late.status, 409);
    assert.strictEqual(late.body.approval.state, 'withdrawn');
    assert.strictEqual(fs.existsSync(sb.settingsFile), false);
  } finally {
    await mcp.close();
    await sb.stopServer();
  }
});

test('the panel hears about changed presets, teams, accounts and settings', async () => {
  const sb = await createSandbox();
  await sb.startServer();
  const mcp = spawnMcp(sb.env);
  const stream = new AbortController();
  let heard = '';
  try {
    const events = await fetch(`${sb.base}/api/events`, { signal: stream.signal });
    const reading = (async () => {
      for await (const chunk of events.body) heard += Buffer.from(chunk).toString('utf-8');
    })().catch(() => {});
    await waitFor(() => heard.includes('event: hello'));
    const res = await mcp.callTool('a2a_config_change', {
      changes: [
        { action: 'settings.set', values: { A2A_MAX_CONCURRENT: 3 } },
        { action: 'preset.create', id: 'heard', template: 'nestjs-react' },
        { action: 'team.create', template: 'review-audit' },
        { action: 'account.create', provider: 'claude', label: 'Heard' }
      ]
    });
    assert.strictEqual(res.isError, false, res.text);
    for (const name of ['settings', 'presets', 'teams', 'accounts', 'usage']) await waitFor(() => heard.includes(`event: ${name}\n`));
    stream.abort();
    await reading;
  } finally {
    stream.abort();
    await mcp.close();
    await sb.stopServer();
  }
});

test('settings.check validates without writing settings.json and env vars block changes with 409', async () => {
  const sb = await createSandbox({ A2A_KILL_ESCALATION_MS: '2500' });
  await sb.startServer();
  const mcp = spawnMcp(sb.env);
  try {
    const readSettings = await mcp.callTool('a2a_config_read', { area: 'settings' });
    assert.match(readSettings.text, /A2A_KILL_ESCALATION_MS.*source=env \(cannot be changed here\)/);

    const envBlocked = await mcp.callTool('a2a_config_change', {
      changes: [{ action: 'settings.set', values: { A2A_KILL_ESCALATION_MS: 3000 } }]
    });
    assert.strictEqual(envBlocked.isError, true);
    assert.match(envBlocked.text, /environment variable A2A_KILL_ESCALATION_MS/);
    assert.strictEqual(fs.existsSync(sb.settingsFile), false);

    const pureCheckScript = `
      const assert = require('node:assert');
      const fs = require('node:fs');
      const settings = require(${JSON.stringify(path.join(ROOT, 'src', 'settings.js'))});
      const parsed = settings.check({ A2A_MAX_CONCURRENT: '4', A2A_UPDATE_CHECK: 'false', A2A_LOG_RETENTION_DAYS: null });
      assert.deepStrictEqual(parsed, { A2A_MAX_CONCURRENT: 4, A2A_UPDATE_CHECK: false, A2A_LOG_RETENTION_DAYS: null });
      assert.throws(() => settings.check({ A2A_MAX_CONCURRENT: 999 }), settings.SettingsError);
      assert.strictEqual(fs.existsSync(settings.SETTINGS_FILE), false);
      console.log('PURE_OK');
    `;
    const out = execFileSync(process.execPath, ['-e', pureCheckScript], { env: sb.env, encoding: 'utf-8' });
    assert.strictEqual(out.trim(), 'PURE_OK');
  } finally {
    await mcp.close();
    await sb.stopServer();
  }
});

test('accounts read and GET /api/config never expose emails or sign-in folders', async () => {
  const sb = await createSandbox();
  fs.writeFileSync(path.join(sb.accountsDir, 'accounts.json'), JSON.stringify({
    accounts: [],
    systemStatus: { claude: { state: 'signed-in', detail: `Signed in at ${sb.accountsDir}`, email: 'private-user@example.com' } },
    systemLimits: {},
    systemBudgets: {},
    systemIdentities: { claude: { name: 'Private User', email: 'private-identity@example.com' } }
  }));
  await sb.startServer();
  const mcp = spawnMcp(sb.env);
  try {
    const rawApi = await (await fetch(`${sb.base}/api/config`, { headers: { 'X-A2A-Token': sb.token } })).text();
    const accountsRead = (await mcp.callTool('a2a_config_read', { area: 'accounts' })).text;
    const overviewRead = (await mcp.callTool('a2a_config_read', { area: 'overview' })).text;
    for (const blob of [rawApi, accountsRead, overviewRead]) {
      assert.ok(!blob.includes('private-user@example.com'));
      assert.ok(!blob.includes('private-identity@example.com'));
      assert.ok(!blob.includes(sb.accountsDir));
    }
    assert.match(overviewRead, /Accounts: 1 of 3 signed in/);
  } finally {
    await mcp.close();
    await sb.stopServer();
  }
});

test('a half filled own server is reported with the part that is missing, never with the key', async () => {
  const cases = [
    [{ A2A_RELAY_HOST: 'relay.invalid' }, 'A2A_RELAY_KEY', 'Server key (A2A_RELAY_KEY)'],
    [{ A2A_RELAY_KEY: RELAY_KEY }, 'A2A_RELAY_HOST', 'Address of the own server (A2A_RELAY_HOST)']
  ];
  await Promise.all(cases.map(async ([extraEnv, missingKey, missingWords]) => {
    const sb = await createSandbox({ A2A_MINIAPP_ENABLED: 'true', ...extraEnv });
    sb.env.A2A_MINIAPP_PORT = String(sb.appPort);
    await sb.startServer();
    const mcp = spawnMcp(sb.env);
    try {
      const overview = await mcp.callTool('a2a_config_read', { area: 'overview' });
      assert.ok(overview.text.includes(`The connection to the user's own server is incomplete: { action: "settings.set", values: { ${missingKey}: "<value>" } }.`), overview.text);
      const telegramArea = await mcp.callTool('a2a_config_read', { area: 'telegram' });
      assert.ok(telegramArea.text.includes(missingWords), telegramArea.text);
      for (const text of [overview.text, telegramArea.text, sb.output]) assert.ok(!text.includes(RELAY_KEY));
    } finally {
      await mcp.close();
      await sb.stopServer();
    }
  }));
});
