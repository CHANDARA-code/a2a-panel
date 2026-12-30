const { test, before, after } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const dgram = require('node:dgram');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { codeFor } = require('../src/remote-lock');

const ROOT = path.join(__dirname, '..');
const IS_WIN = process.platform === 'win32';
const TOKEN = 'g'.repeat(64);
const BOT_TOKEN = '123456789:AAH' + 'b'.repeat(32);
const GROUP = -100555;
const USER = 7770001;
const SECOND = 7770002;
const STRANGER = 7770003;
const instances = [];
let telegram;
let main;

const script = (name) => path.join(__dirname, IS_WIN ? `${name}.cmd` : `${name}.sh`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, what = 'condition', timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await sleep(40);
  }
  throw new Error(`timed out waiting for ${what}`);
}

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

function startTelegram() {
  const state = { calls: [], updates: [], next: 1, unreachable: new Set() };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const method = req.url.split('/').pop();
      const body = raw ? JSON.parse(raw) : {};
      const reply = (result) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, result }));
      };
      if (method === 'getUpdates') {
        state.updates = state.updates.filter((update) => update.update_id >= (body.offset || 0));
        setTimeout(() => reply(state.updates), state.updates.length ? 0 : 60);
        return;
      }
      state.calls.push({ method, body });
      if (method === 'getMe') return void reply({ id: 4242, is_bot: true, username: 'a2a_test_bot' });
      if (method === 'getWebhookInfo') return void reply({ url: '' });
      if (method === 'setChatMenuButton' && state.unreachable.has(body.chat_id)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, description: 'Bad Request: chat not found' }));
        return;
      }
      if (method === 'sendMessage') return void reply({ message_id: state.next + 1000, chat: { id: body.chat_id } });
      reply(true);
    });
  });
  const push = (update) => state.updates.push({ update_id: state.next++, ...update });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    state,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => server.close(),
    of: (method) => state.calls.filter((call) => call.method === method).map((call) => call.body),
    message: (text, { user = USER, chat = GROUP, type = 'supergroup' } = {}) => push({ message: { message_id: state.next, date: Math.floor(Date.now() / 1000), chat: { id: chat, type }, from: { id: user, is_bot: false, first_name: 'Tester' }, text } }),
    tap: (data, { user = USER } = {}) => push({ callback_query: { id: `cq${state.next}`, from: { id: user, is_bot: false, first_name: 'Tester' }, message: { message_id: 1, chat: { id: GROUP, type: 'supergroup' } }, data } })
  })));
}

async function startInstance({ settings = {}, env: extra = {} } = {}) {
  const [port, appPort] = [await freePort(), await freePort()];
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-miniapp-test-'));
  const workspace = path.join(sandbox, 'ws');
  const home = path.join(sandbox, 'home');
  const dist = path.join(sandbox, 'dist');
  for (const dir of [workspace, home, path.join(dist, 'assets')]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>Mini</title><meta name="a2a-token" content="__A2A_TOKEN__">');
  fs.writeFileSync(path.join(dist, 'assets', 'app-1.js'), 'console.log(1)');
  fs.writeFileSync(path.join(dist, 'secret.txt'), 'secret');
  fs.writeFileSync(path.join(dist, 'notes.js'), 'secret');
  const modeFile = path.join(sandbox, 'cloudflared-mode');
  const minutesFile = path.join(sandbox, 'minutes-later');
  const clock = path.join(sandbox, 'clock.js');
  fs.writeFileSync(clock, `const fs = require('fs');
const now = Date.now;
let later = 0;
setInterval(() => { try { later = Number(fs.readFileSync(${JSON.stringify(minutesFile)}, 'utf-8')) * 60000 || 0; } catch (err) {} }, 20).unref();
Date.now = () => now() + later;
`);
  const record = path.join(sandbox, 'cloudflared-starts');
  const env = {
    ...process.env,
    HOME: home,
    A2A_PORT: String(port),
    A2A_HOME: sandbox,
    A2A_TOKEN_FILE: path.join(sandbox, 'token'),
    A2A_LOGS_DIR: path.join(sandbox, 'logs'),
    A2A_ACCOUNTS_DIR: path.join(sandbox, 'accounts'),
    A2A_TEAMS_DIR: path.join(sandbox, 'teams'),
    A2A_REAL_HOME: home,
    A2A_UPDATE_CHECK: '0',
    A2A_KEEP_SIGN_INS: '0',
    A2A_TELEGRAM_API: telegram.base,
    A2A_MINIAPP_DIST: dist,
    A2A_MINIAPP_HOLD_MS: '1500',
    A2A_CLOUDFLARED_BIN: script('fake-cloudflared'),
    A2A_TEST_NODE: process.execPath,
    A2A_TUNNEL_PROBE_BASE: `http://127.0.0.1:${appPort}`,
    A2A_TUNNEL_PROBE_DELAYS: '20,40,80',
    A2A_TUNNEL_RETRY_MS: '100',
    A2A_TUNNEL_LOST_MS: '600',
    A2A_TUNNEL_CONNECT_MS: '4000',
    FAKE_CLOUDFLARED_MODE_FILE: modeFile,
    FAKE_CLOUDFLARED_RECORD: record,
    SECRET_OF_THE_USER: 'do-not-pass-on',
    AGY_BIN: script('fake-agy'),
    CLAUDE_BIN: script('fake-claude'),
    CODEX_BIN: script('fake-codex'),
    FAKE_AGY_MODE: 'stream',
    ...extra
  };
  fs.writeFileSync(env.A2A_TOKEN_FILE, `${TOKEN}\n`);
  fs.writeFileSync(path.join(sandbox, 'settings.json'), JSON.stringify({
    A2A_TELEGRAM_ENABLED: true, A2A_TELEGRAM_BOT_TOKEN: BOT_TOKEN, A2A_TELEGRAM_CHAT_ID: String(GROUP), A2A_TELEGRAM_ALLOWED_USER_IDS: `${USER},${SECOND}`,
    A2A_TELEGRAM_ALLOW_RUN: true, A2A_TELEGRAM_WORKSPACE: workspace, A2A_MINIAPP_ENABLED: true, A2A_MINIAPP_PORT: appPort, ...settings
  }));
  const instance = { base: `http://127.0.0.1:${port}`, port, appPort, sandbox, workspace, env, modeFile, output: '' };
  instance.start = async () => {
    instance.proc = spawn(process.execPath, ['-r', clock, path.join(ROOT, 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const stream of [instance.proc.stdout, instance.proc.stderr]) stream.on('data', (chunk) => (instance.output += chunk));
    await waitFor(() => fetch(`${instance.base}/health`).then((res) => res.ok, () => false), 'server');
  };
  instance.mode = (mode) => fs.writeFileSync(modeFile, mode);
  instance.minutesLater = async (minutes) => {
    fs.writeFileSync(minutesFile, String(minutes));
    await sleep(120);
  };
  instance.starts = () => (fs.existsSync(record) ? fs.readFileSync(record, 'utf-8').trim().split('\n').map((line) => JSON.parse(line)) : []);
  instance.panel = async (method, url, body) => {
    const res = await fetch(instance.base + url, { method, headers: { 'X-A2A-Token': TOKEN, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  instance.status = async () => (await instance.panel('GET', '/api/miniapp')).body;
  instance.online = () => waitFor(async () => {
    const status = await instance.status();
    return status.tunnel.state === 'online' && status;
  }, 'the tunnel');
  instance.app = (method, url, { token, body, raw, host, headers = {} } = {}) => new Promise((resolve, reject) => {
    const payload = raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port: appPort, method, path: url,
      headers: { Host: host || instance.host || `127.0.0.1:${appPort}`, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }
    }, (res) => {
      let text = '';
      res.setEncoding('utf-8');
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(text);
        } catch (err) {}
        resolve({ status: res.statusCode, headers: res.headers, text, body: json });
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
  instance.signIn = async (user = USER, address) => {
    const answer = await instance.app('POST', '/api/session', { body: { initData: launchData({ id: user, first_name: 'Tester' }) }, headers: { 'CF-Connecting-IP': address || `10.0.0.${instance.address = (instance.address || 0) + 1}` } });
    assert.strictEqual(answer.status, 201, answer.text);
    return answer.body.token;
  };
  instances.push(instance);
  await instance.start();
  return instance;
}

function launchData(user, { token = BOT_TOKEN } = {}) {
  const fields = { auth_date: String(Math.floor(Date.now() / 1000)), query_id: 'AAE1', user: JSON.stringify(user) };
  const text = Object.keys(fields).sort().map((name) => `${name}=${fields[name]}`).join('\n');
  const hash = crypto.createHmac('sha256', crypto.createHmac('sha256', 'WebAppData').update(token).digest()).update(text).digest('hex');
  return new URLSearchParams({ ...fields, hash }).toString();
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return false;
  }
};

before(async () => {
  telegram = await startTelegram();
  main = await startInstance();
  main.host = new URL((await main.online()).tunnel.url).host;
});

function stopSessionHost(sandbox) {
  return new Promise((resolve) => {
    const socket = net.connect(path.join(sandbox, 'sessions', 'host.sock'));
    socket.on('error', resolve);
    socket.on('close', resolve);
    socket.on('data', () => {});
    socket.write(`${JSON.stringify({ id: 1, method: 'shutdown', params: { force: true } })}\n`);
    setTimeout(() => socket.destroy(), 2000).unref();
  });
}

after(async () => {
  if (!IS_WIN) await stopSessionHost(main.sandbox);
  for (const instance of instances) {
    for (const { pid } of instance.starts()) if (alive(pid)) process.kill(pid, 'SIGKILL');
    if (!IS_WIN && instance.proc.exitCode === null && instance.proc.signalCode === null) {
      instance.proc.kill('SIGTERM');
      await waitFor(() => instance.proc.exitCode !== null || instance.proc.signalCode !== null, 'the end of the server', 5000).catch(() => {});
    }
    instance.proc.kill('SIGKILL');
    fs.rmSync(instance.sandbox, { recursive: true, force: true, maxRetries: 5 });
  }
  telegram.close();
});

test('the tunnel leads only to the mini app port, without the user\'s own environment, and the bot button follows', async () => {
  const [start] = main.starts();
  assert.ok(start.args.includes(`http://127.0.0.1:${main.appPort}`));
  assert.ok(!start.args.join(' ').includes(String(main.port)));
  assert.ok(!start.env.includes('SECRET_OF_THE_USER') && !start.env.some((name) => name.startsWith('A2A_TELEGRAM')));
  const status = await waitFor(async () => {
    const now = await main.status();
    return now.button.state === 'set' && now;
  }, 'the button');
  assert.deepStrictEqual(status.access, { who: 'allowed-users', count: 2, reason: null });
  assert.strictEqual(status.tunnel.version, '2026.11.0');
  const buttons = telegram.of('setChatMenuButton');
  assert.deepStrictEqual(buttons.map((button) => button.chat_id), [USER, SECOND]);
  assert.deepStrictEqual(buttons[0].menu_button, { type: 'web_app', text: 'Control', web_app: { url: `https://${main.host}` } });
});

test('through the tunnel nobody reaches the panel, its token, other files or another address', async () => {
  const page = await main.app('GET', '/');
  assert.strictEqual(page.status, 200);
  assert.ok(!page.text.includes(TOKEN));
  assert.match(page.headers['content-security-policy'], /default-src 'none'; script-src 'self' https:\/\/telegram\.org;/);
  assert.ok(!page.headers['content-security-policy'].includes('unsafe'));
  assert.strictEqual(page.headers['cache-control'], 'no-store');
  assert.strictEqual((await main.app('GET', '/assets/app-1.js')).status, 200);

  const token = await main.signIn();
  for (const url of ['/dashboard', '/dashboard/', '/health', '/tasks', '/rpc', '/secret.txt', '/notes.js', '/assets/..%2fnotes.js', '/assets/../secret.txt', '/assets/..%2fsecret.txt', '/../../../settings.json', '/assets/', '/.well-known/agent-card.json']) {
    const answer = await main.app('GET', url, { token });
    assert.strictEqual(answer.status, 404, url);
    assert.ok(!answer.text.includes(TOKEN));
  }
  for (const [method, url] of [['GET', '/api/settings'], ['PUT', '/api/settings'], ['GET', '/api/accounts'], ['POST', '/api/tasks'], ['GET', '/api/events'], ['POST', '/api/approvals'], ['GET', '/api/tasks/..%2f..%2fsettings'], ['POST', '/rpc'], ['POST', '/']]) {
    const answer = await main.app(method, url, { token, body: method === 'GET' ? undefined : {} });
    assert.ok([404, 405].includes(answer.status), `${method} ${url} ${answer.status}`);
  }
  const quiet = main.output.length;
  for (const url of ['//', '//:x', 'http://[']) assert.strictEqual((await main.app('GET', url)).status, 404, url);
  await new Promise((resolve) => {
    const cut = net.connect(main.appPort, '127.0.0.1', () => {
      cut.write(`POST /api/session HTTP/1.1\r\nHost: 127.0.0.1:${main.appPort}\r\nContent-Type: application/json\r\nContent-Length: 50\r\nCF-Connecting-IP: 5.5.5.5\r\n\r\n{`);
      setTimeout(() => cut.destroy(), 100);
    });
    cut.on('close', () => setTimeout(resolve, 100));
  });
  assert.doesNotMatch(main.output.slice(quiet), /\[A2A Mini App\]/, 'strangers cannot fill the log');
  assert.strictEqual((await main.app('GET', '/api/state', { headers: { 'X-A2A-Token': TOKEN, Authorization: `Bearer ${TOKEN}` } })).status, 401);
  assert.strictEqual((await main.app('GET', '/', { host: 'evil.example.com' })).status, 403);
  assert.strictEqual((await main.app('GET', '/api/state', { token, headers: { Origin: 'https://evil.example.com' } })).status, 403);
  assert.strictEqual((await main.app('POST', '/api/lock', { token, headers: { Origin: `https://${main.host}` } })).status, 204);
  assert.notStrictEqual((await fetch(`${main.base}/dashboard`)).status, 403);
  const viaPanelPort = await new Promise((resolve) => http.get({ host: '127.0.0.1', port: main.port, path: '/dashboard', headers: { Host: main.host } }, (res) => resolve(res.statusCode)));
  assert.strictEqual(viaPanelPort, 403);
});

test('sign-in: strangers, forged data, wrong formats and too many tries are refused; sign-out ends the session', async () => {
  const from = (ip) => ({ 'CF-Connecting-IP': ip });
  const signIn = (body, headers) => main.app('POST', '/api/session', { body, headers });
  const stranger = await signIn({ initData: launchData({ id: STRANGER, first_name: 'Eve' }) }, from('1.1.1.1'));
  assert.strictEqual(stranger.status, 403);
  assert.strictEqual(stranger.body.code, 'not-allowed');
  const forged = await signIn({ initData: launchData({ id: USER }, { token: '987654321:AAH' + 'z'.repeat(32) }) }, from('1.1.1.1'));
  assert.strictEqual(forged.status, 401);
  assert.strictEqual(forged.body.code, 'session-expired');
  assert.strictEqual((await signIn({}, from('1.1.1.1'))).status, 401);
  assert.strictEqual((await main.app('POST', '/api/session', { raw: '{oops', headers: from('1.1.1.1') })).status, 400);
  assert.strictEqual((await main.app('POST', '/api/session', { raw: '[]', headers: from('1.1.1.1') })).status, 400);
  assert.strictEqual((await main.app('POST', '/api/session', { raw: 'initData=x', headers: { ...from('1.1.1.1'), 'Content-Type': 'text/plain' } })).status, 415);
  assert.strictEqual((await main.app('POST', '/api/session', { raw: JSON.stringify({ initData: 'x'.repeat(70000) }), headers: from('1.1.1.1') })).status, 413);

  const statuses = [];
  for (let i = 0; i < 12; i++) statuses.push((await signIn({ initData: 'x' }, from('2.2.2.2'))).status);
  assert.deepStrictEqual(statuses, [...Array(10).fill(401), 429, 429]);
  const blocked = await signIn({ initData: 'x' }, from('2.2.2.2'));
  assert.ok(Number(blocked.headers['retry-after']) > 0);

  const token = await main.signIn();
  assert.strictEqual((await main.app('GET', '/api/state', { token })).status, 200);
  assert.strictEqual((await main.app('DELETE', '/api/session', { token })).status, 204);
  const gone = await main.app('GET', '/api/state', { token, headers: from('3.3.3.3') });
  assert.strictEqual(gone.status, 401);
  assert.strictEqual(gone.body.code, 'session-expired');
});

test('usage is shown without private account data, and the page is told when it changes', async () => {
  assert.strictEqual((await main.app('GET', '/api/usage')).status, 401);
  const token = await main.signIn();
  const { status, body } = await main.app('GET', '/api/usage', { token });
  assert.strictEqual(status, 200);
  const agy = body.accounts.find((account) => account.id === 'agy');
  assert.deepStrictEqual(Object.keys(agy).sort(), ['budget', 'budgetUsed', 'id', 'label', 'last7d', 'limits', 'provider', 'sharesSignInWith', 'today']);
  assert.strictEqual(agy.budget, null);

  const { revision, usageStamp } = (await main.app('GET', '/api/state', { token })).body;
  const held = main.app('GET', `/api/state?after=${revision}`, { token });
  await sleep(100);
  assert.strictEqual((await main.panel('PUT', '/api/accounts/agy/budget', { period: 'day', tokens: 5000, stop: false })).status, 200);
  const woken = await held;
  assert.strictEqual(woken.status, 200);
  assert.notStrictEqual(woken.body.usageStamp, usageStamp);
  const after = (await main.app('GET', '/api/usage', { token })).body.accounts.find((account) => account.id === 'agy');
  assert.deepStrictEqual([after.budget.tokens, after.budgetUsed.percent], [5000, 0]);
  await main.panel('DELETE', '/api/accounts/agy/budget');
});

test('from request to result: the card, the held state request, the approval, the task and its log', async () => {
  const token = await main.signIn();
  const options = (await main.app('GET', '/api/options', { token })).body;
  assert.ok(options.roles.some((role) => role.id === 'web-engineer'));
  assert.deepStrictEqual(options.workspaces[0], { path: main.workspace, name: 'ws' });
  assert.ok(!JSON.stringify(options).includes('apiKey'));

  const first = (await main.app('GET', '/api/state', { token })).body;
  assert.deepStrictEqual(first.permissions, { startWork: true, startWorkReason: null, terminals: 'off' });
  const quietSince = Date.now();
  const quiet = await main.app('GET', `/api/state?after=${first.revision}`, { token });
  assert.strictEqual(quiet.status, 204);
  assert.ok(Date.now() - quietSince > 1200);

  const held = main.app('GET', `/api/state?after=${first.revision}`, { token });
  await sleep(100);
  const body = { clientId: 'client-abc-1', kind: 'start-task', params: { role: 'web-engineer', prompt: 'Fix it, my key is sk-abcdefghijklmnopqrstuvwx', workspace: main.workspace } };
  const created = await main.app('POST', '/api/requests', { token, body });
  assert.strictEqual(created.status, 201);
  const repeated = await main.app('POST', '/api/requests', { token, body });
  assert.strictEqual(repeated.status, 200);
  assert.strictEqual(repeated.body.approval.id, created.body.approval.id);
  const woken = await held;
  assert.strictEqual(woken.status, 200);
  assert.strictEqual(woken.body.approvals[0].id, created.body.approval.id);
  assert.strictEqual(woken.body.tasks.length, 0);

  const { id, fingerprint } = created.body.approval;
  const decide = (more) => main.app('POST', `/api/approvals/${id}/decision`, { token, body: { decision: 'approve', fingerprint, ...more } });
  const changed = await decide({ fingerprint: 'a'.repeat(32) });
  assert.strictEqual(changed.status, 409);
  assert.strictEqual(changed.body.code, 'changed');
  assert.strictEqual(changed.body.approval.id, id);
  const done = await decide();
  assert.strictEqual(done.status, 200);
  assert.strictEqual(done.body.approval.state, 'done');
  assert.strictEqual((await decide()).body.code, 'already-decided');

  const { taskId } = done.body.approval.result;
  const task = await waitFor(async () => {
    const answer = await main.app('GET', `/api/tasks/${taskId}`, { token });
    return answer.body.task.status === 'completed' && answer.body.task;
  }, 'the task');
  assert.match(task.log, /plain passthrough line/);
  assert.ok(!JSON.stringify(task).includes('sk-abcdefghijklmnopqrstuvwx'));
  const live = await waitFor(async () => {
    const state = (await main.app('GET', '/api/state', { token })).body;
    return state.tasks.some((entry) => entry.id === taskId && entry.status === 'completed') && state;
  }, 'the state');
  assert.ok(!JSON.stringify(live.tasks).includes('sk-abcdefghijklmnopqrstuvwx'));
  assert.strictEqual((await main.app('GET', '/api/tasks/a2a_missing', { token })).status, 404);
  const outside = await main.app('POST', '/api/requests', { token, body: { ...body, clientId: 'client-abc-2', params: { ...body.params, workspace: os.homedir() } } });
  assert.strictEqual(outside.status, 403);
  assert.strictEqual((await main.app('POST', '/api/requests', { token, body: { ...body, clientId: 'client-abc-3', kind: 'agent-question', params: { title: 'x' } } })).status, 400);

  const message = await main.app('POST', '/api/messages', { token, body: { text: 'Please hurry' } });
  assert.deepStrictEqual([message.status, message.body], [202, { delivered: false }]);
  const inbox = await main.panel('POST', '/api/telegram/inbox/wait', { timeoutSeconds: 1 });
  assert.deepStrictEqual(inbox.body.messages.map((entry) => [entry.text, entry.from]), [['Please hurry', 'Tester']]);
});

test('an open task page hears about new log lines at once, and only then', async () => {
  const token = await main.signIn();
  const modeOfAgent = path.join(main.sandbox, 'home', '.agy-mode');
  fs.writeFileSync(modeOfAgent, 'busy');
  let id;
  try {
    ({ id } = (await main.panel('POST', '/api/tasks', { role: 'web-engineer', prompt: 'Count', workspace: main.workspace, assignee: 'agy' })).body.task || {});
    if (!id) id = (await main.panel('GET', '/api/tasks')).body.tasks.find((task) => task.status === 'running').id;
    const look = (after) => main.app('GET', `/api/tasks/${id}${after === undefined ? '' : `?after=${after}`}`, { token });
    let known = (await look()).body;
    assert.match(known.revision, /^[0-9a-f]{24}$/);
    let news = 0;
    for (let i = 0; i < 6 && news < 2; i++) {
      const answer = await look(known.revision);
      if (answer.status === 204) continue;
      assert.strictEqual(answer.status, 200);
      assert.notStrictEqual(answer.body.revision, known.revision);
      assert.notStrictEqual(answer.body.task.log, known.task.log);
      known = answer.body;
      news++;
    }
    assert.strictEqual(news, 2);
    await main.panel('POST', `/api/tasks/${id}/cancel`);
    const ended = await waitFor(async () => {
      const answer = await look(known.revision);
      if (answer.status === 200) known = answer.body;
      return known.task.status !== 'running' && known;
    }, 'the end of the task');
    const startedAt = Date.now();
    const state = main.app('GET', `/api/state?after=${(await main.app('GET', '/api/state', { token })).body.revision}`, { token });
    await waitFor(async () => (await look(ended.revision)).status === 204, 'a quiet task page');
    assert.ok(Date.now() - startedAt > 1200);
    await state;
  } finally {
    if (id) await main.panel('POST', `/api/tasks/${id}/cancel`);
    fs.rmSync(modeOfAgent, { force: true });
  }
});

test('a message that is sent again with the same id arrives once', async () => {
  const token = await main.signIn();
  const say = (text, clientId, as = token) => main.app('POST', '/api/messages', { token: as, body: { text, clientId } });
  const first = await say('Only once', 'message-0001');
  assert.strictEqual(first.status, 202);
  assert.deepStrictEqual((await say('Only once', 'message-0001')).body, first.body);
  assert.strictEqual((await say('Only once', 'message-0002')).status, 202);
  assert.strictEqual((await say('From someone else', 'message-0001', await main.signIn(SECOND))).status, 202);
  assert.strictEqual((await say('', 'message-0003')).status, 400);
  assert.strictEqual((await say('Now with text', 'message-0003')).status, 202);
  for (const bad of ['short', 'has spaces in it', 7]) assert.strictEqual((await say('No', bad)).status, 400);
  const inbox = await main.panel('POST', '/api/telegram/inbox/wait', { timeoutSeconds: 1 });
  assert.deepStrictEqual(inbox.body.messages.map(({ text }) => text), ['Only once', 'Only once', 'From someone else', 'Now with text']);
});

test('limits: only the newest held request per session waits, and 120 requests and 240 updates per minute are the maximum', async () => {
  const token = await main.signIn(SECOND);
  const { revision } = (await main.app('GET', '/api/state', { token })).body;
  const older = main.app('GET', `/api/state?after=${revision}`, { token });
  await sleep(80);
  const newer = main.app('GET', `/api/state?after=${revision}`, { token });
  const startedAt = Date.now();
  assert.strictEqual((await older).status, 204);
  assert.ok(Date.now() - startedAt < 1000);
  await newer;
  const statuses = [];
  for (let i = 0; i < 125; i++) statuses.push((await main.app('GET', '/api/options', { token })).status);
  assert.ok(statuses.slice(0, 110).every((status) => status === 200));
  assert.strictEqual(statuses[124], 429);
  const updates = [];
  for (let i = 0; i < 245; i++) updates.push((await main.app('GET', '/api/state', { token })).status);
  assert.ok(updates.slice(0, 230).every((status) => status === 200), 'updates have their own limit');
  assert.strictEqual(updates[244], 429);
  assert.strictEqual((await main.app('GET', '/api/state', { token: await main.signIn() })).status, 200);
});

test('an agent asks for approval: it waits, the chat shows buttons, a stranger cannot press them, the answer arrives', async () => {
  const asked = await main.panel('POST', '/api/approvals', { title: 'Delete <old> data?', details: 'rm -rf build', risk: 'high', from: 'Claude Code' });
  assert.strictEqual(asked.status, 201);
  const { id, fingerprint } = asked.body.approval;
  const waiting = main.panel('POST', `/api/approvals/${id}/wait`, { timeoutSeconds: 20 });
  const chat = await waitFor(() => telegram.of('sendMessage').find((message) => /Delete &lt;old&gt; data/.test(message.text)), 'the chat message');
  const [approve, reject] = chat.reply_markup.inline_keyboard[0];
  assert.strictEqual(approve.callback_data, `ay:${id}:${fingerprint}`);
  assert.ok(Buffer.byteLength(approve.callback_data) <= 64 && Buffer.byteLength(reject.callback_data) <= 64);
  telegram.tap(approve.callback_data, { user: STRANGER });
  telegram.tap(`ay:${id}:${'0'.repeat(32)}`);
  await waitFor(() => telegram.of('answerCallbackQuery').some((answer) => /not the one you saw/.test(answer.text)), 'the refusal');
  assert.strictEqual((await main.panel('GET', '/api/approvals')).body.pending[0].id, id);
  telegram.tap(approve.callback_data);
  const answer = await waiting;
  assert.strictEqual(answer.body.approval.state, 'done');
  assert.strictEqual(answer.body.approval.decidedBy, 'Tester');
  await waitFor(() => telegram.of('editMessageText').some((edit) => /Approved by Tester/.test(edit.text)), 'the edited message');

  assert.strictEqual((await main.panel('POST', '/api/approvals', { title: '' })).status, 400);
  assert.strictEqual((await main.panel('POST', '/api/approvals', { title: 'x', minutes: 0 })).status, 400);
  assert.strictEqual((await main.panel('GET', '/api/approvals/nothing')).status, 404);
  assert.strictEqual((await fetch(`${main.base}/api/approvals`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"title":"x"}' })).status, 401);

  const second = (await main.panel('POST', '/api/approvals', { title: 'And this?' })).body.approval;
  const inPanel = await main.panel('POST', `/api/approvals/${second.id}/decision`, { decision: 'reject', fingerprint: second.fingerprint });
  assert.strictEqual(inPanel.body.approval.state, 'rejected');
  assert.strictEqual((await main.panel('POST', `/api/approvals/${second.id}/decision`, { decision: 'approve', fingerprint: second.fingerprint })).status, 409);
});

test('the approval tool: approved, rejected, no answer, and withdrawn when the agent stops waiting', async () => {
  const mcp = spawn(process.execPath, [path.join(ROOT, 'mcp-server.js')], { env: main.env, stdio: ['pipe', 'pipe', 'ignore'] });
  const replies = new Map();
  readline.createInterface({ input: mcp.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    if (message.id !== undefined) replies.set(message.id, message);
  });
  const write = (message) => mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const ask = (id, args) => write({ id, method: 'tools/call', params: { name: 'a2a_request_approval', arguments: args } });
  const answered = async (id) => (await waitFor(() => replies.get(id), `answer ${id}`)).result;
  const card = (title) => waitFor(async () => (await main.panel('GET', '/api/approvals')).body.pending.find((entry) => entry.title === title), title);
  const decide = ({ id, fingerprint }, decision) => main.panel('POST', `/api/approvals/${id}/decision`, { decision, fingerprint });
  try {
    ask(1, { title: 'Publish version 9?', details: 'npm publish', risk: 'high' });
    const publish = await card('Publish version 9?');
    assert.strictEqual(publish.risk, 'high');
    await sleep(200);
    assert.strictEqual(replies.has(1), false);
    await decide(publish, 'approve');
    assert.match((await answered(1)).content[0].text, /^APPROVED by You, in the panel at 20/);

    ask(2, { title: 'Drop the table?' });
    await decide(await card('Drop the table?'), 'reject');
    assert.match((await answered(2)).content[0].text, /^REJECTED .*Do not do this step/);

    ask(3, { title: 'Still there?' });
    const left = await card('Still there?');
    write({ method: 'notifications/cancelled', params: { requestId: 3 } });
    const gone = await waitFor(async () => (await main.panel('GET', '/api/approvals')).body.history.find((entry) => entry.id === left.id), 'the withdrawn card');
    assert.strictEqual(gone.state, 'withdrawn');
    assert.match(gone.error, /does not wait for this anymore/);
    assert.strictEqual((await decide(left, 'approve')).status, 409);

    for (const [id, args] of [[4, { title: 'x', timeout_minutes: 0 }], [5, { title: ' ' }], [6, { title: 'x', risk: 'extreme' }]]) {
      ask(id, args);
      const refused = await waitFor(() => replies.get(id), `refusal ${id}`);
      assert.ok(refused.error || refused.result.isError, JSON.stringify(refused));
    }
    assert.deepStrictEqual((await main.panel('GET', '/api/approvals')).body.pending, []);
    ask(7, { title: 'Nobody is there?', timeout_minutes: 1 });
    const late = await card('Nobody is there?');
    assert.ok(Date.parse(late.expiresAt) - Date.now() <= 60000);
    mcp.stdin.end();
    await waitFor(async () => (await main.panel('GET', '/api/approvals')).body.history.find((entry) => entry.id === late.id)?.state === 'withdrawn', 'the card of the closed agent');
    await waitFor(() => mcp.exitCode !== null, 'the end of the tool server');
  } finally {
    mcp.kill();
  }
});

test('a team from the phone: the leader plans, the plan is a card of its own, a run can be stopped', async () => {
  const plan = {
    summary: 'One step',
    tasks: [{ id: 't1', title: 'Build the page', assignee: 'agy', role: 'web-engineer', prompt: 'Build the page', acceptance_criteria: ['page ok'], verification_command: 'exit 0', depends_on: [] }]
  };
  const text = '```json\n' + JSON.stringify(plan) + '\n```';
  const leader = path.join(main.sandbox, 'home', '.claude');
  fs.mkdirSync(leader, { recursive: true });
  fs.writeFileSync(path.join(leader, '.claude-replay'), `${[
    { type: 'system', subtype: 'init', session_id: 'sess-phone' },
    { type: 'assistant', message: { content: [{ type: 'text', text }] } },
    { type: 'result', subtype: 'success', is_error: false, result: text, usage: { input_tokens: 5, output_tokens: 5 } }
  ].map((line) => JSON.stringify(line)).join('\n')}\n`);
  assert.strictEqual((await main.panel('POST', '/api/teams', { id: 'shop', name: 'Shop team', leader: { account: 'claude' }, members: [{ account: 'agy', roles: ['web-engineer'] }] })).status, 201);

  const token = await main.signIn();
  let requests = 0;
  const request = (kind, params) => main.app('POST', '/api/requests', { token, body: { clientId: `team-client-${++requests}`, kind, params } });
  const approve = async ({ id, fingerprint }) => (await main.app('POST', `/api/approvals/${id}/decision`, { token, body: { decision: 'approve', fingerprint } })).body.approval;
  const runOf = async (id) => (await main.panel('GET', `/api/team-runs/${id}`)).body.run;
  const planCard = () => waitFor(async () => (await main.app('GET', '/api/state', { token })).body.approvals.find((entry) => entry.kind === 'build-plan' && entry.state === 'pending'), 'the plan card');

  for (const [params, status] of [
    [{ goal: 'x' }, 400],
    [{ teamId: 'missing', goal: 'x' }, 400],
    [{ teamId: 'shop', goal: ' ' }, 400],
    [{ teamId: 'shop', goal: '--dangerous' }, 400],
    [{ teamId: 'shop', goal: 'x', workspace: os.homedir() }, 403]
  ]) assert.strictEqual((await request('start-team', params)).status, status, JSON.stringify(params));
  for (const kind of ['cancel-run', 'build-plan']) assert.strictEqual((await request(kind, { runId: 'run_1_missing' })).status, 400, kind);

  const goal = await request('start-team', { teamId: 'shop', goal: 'Make a shop' });
  assert.strictEqual(goal.status, 201, goal.text);
  assert.strictEqual(goal.body.approval.title, 'Let Shop team plan');
  assert.deepStrictEqual((await main.panel('GET', '/api/team-runs?team=shop')).body.runs, []);
  const { runId } = (await approve(goal.body.approval)).result;
  const card = await planCard();
  assert.strictEqual(card.risk, 'high');
  assert.match(card.details, /Command that runs on your computer: exit 0/);
  const waiting = await runOf(runId);
  assert.deepStrictEqual([waiting.status, waiting.tasks[0].status], ['planned', 'pending']);
  assert.strictEqual((await approve(card)).state, 'done');
  const built = await waitFor(async () => {
    const run = await runOf(runId);
    return run.status === 'completed' && run;
  }, 'the built plan');
  assert.strictEqual(built.tasks[0].status, 'completed');
  assert.strictEqual((await request('cancel-run', { runId })).status, 400);

  const again = await approve((await request('start-team', { teamId: 'shop', goal: 'Make a second shop' })).body.approval);
  const open = again.result.runId;
  const unused = await planCard();
  const stop = (await request('cancel-run', { runId: open })).body.approval;
  assert.strictEqual(stop.title, 'Stop the run of Shop team');
  assert.strictEqual((await runOf(open)).status, 'planned');
  assert.strictEqual((await approve(stop)).state, 'done');
  assert.strictEqual((await runOf(open)).status, 'cancelled');
  const history = await waitFor(async () => (await main.panel('GET', '/api/approvals')).body.history.find((entry) => entry.id === unused.id), 'the void plan card');
  assert.strictEqual(history.state, 'withdrawn');
});

test('a batch starts through the panel, never through the tunnel', async () => {
  const tasks = [{ id: 'one', role: 'web-engineer', prompt: 'First' }, { id: 'two', role: 'test-engineer', prompt: 'Second', depends_on: ['one'] }];
  const started = await main.panel('POST', '/api/batches', { title: 'Two steps', workspace: main.workspace, tasks });
  assert.strictEqual(started.status, 202, JSON.stringify(started.body));
  const run = await waitFor(async () => {
    const { body } = await main.panel('GET', `/api/team-runs/${started.body.run.id}`);
    return body.run.status === 'completed' && body.run;
  }, 'the batch');
  assert.deepStrictEqual(run.tasks.map((task) => [task.id, task.status, task.tries]), [['one', 'completed', 1], ['two', 'completed', 1]]);
  assert.strictEqual((await main.panel('POST', '/api/batches', { workspace: main.workspace, tasks: [] })).status, 400);
  assert.strictEqual((await main.panel('GET', '/api/batches')).status, 405);
  assert.strictEqual((await fetch(`${main.base}/api/batches`, { method: 'POST', body: '{}' })).status, 401);
  const token = await main.signIn();
  assert.ok([404, 405].includes((await main.app('POST', '/api/batches', { token, body: { workspace: main.workspace, tasks } })).status));
  const { body } = await main.app('GET', '/api/state', { token });
  assert.strictEqual(body.runs.find((entry) => entry.id === run.id).tasks[1].tries, 1);
});

test('/app: a button in the private chat of an allowed person, a hint in the group, nothing for strangers', async () => {
  const count = telegram.of('sendMessage').length;
  const later = () => telegram.of('sendMessage').slice(count).filter((message) => !message.text.includes('run_'));
  telegram.message('/app', { user: STRANGER, chat: STRANGER, type: 'private' });
  telegram.message('/run web-engineer do it', { user: USER, chat: USER, type: 'private' });
  telegram.message('/app');
  telegram.message('/start app', { user: USER, chat: USER, type: 'private' });
  const button = await waitFor(() => later().find((message) => message.chat_id === String(USER)), 'the button');
  assert.deepStrictEqual(button.reply_markup.inline_keyboard[0][0].web_app, { url: `https://${main.host}` });
  const hint = await waitFor(() => later().find((message) => message.chat_id === String(GROUP)), 'the hint');
  assert.strictEqual(hint.reply_markup.inline_keyboard[0][0].url, 'https://t.me/a2a_test_bot?start=app');
  assert.strictEqual(later().length, 2);
});

test('terminals: hidden until set up, locked until the code is right, and wrong codes are counted', { skip: IS_WIN }, async () => {
  const setup = (await main.panel('POST', '/api/remote-lock/setup', {})).body;
  const code = (shift = 0) => codeFor(setup.secret, Math.floor(Date.now() / 30000) + shift);
  assert.strictEqual((await main.panel('POST', '/api/remote-lock/confirm', { code: code(-1) })).status, 200);
  await main.panel('PUT', '/api/settings', { values: { A2A_TELEGRAM_TERMINALS: true } });
  const created = await main.panel('POST', '/api/sessions', { name: 'mini', kind: 'shell', workspace: main.workspace });
  assert.strictEqual(created.status, 201, JSON.stringify(created.body));
  const { id } = created.body.session;
  try {
    const token = await main.signIn();
    const state = await waitFor(async () => {
      const now = (await main.app('GET', '/api/state', { token })).body;
      return now.sessions.length && now;
    }, 'the session');
    assert.strictEqual(state.permissions.terminals, 'locked');
    assert.strictEqual(state.sessions[0].message, null);
    const send = (text, clientId) => main.app('POST', '/api/requests', { token, body: { clientId, kind: 'session-send', params: { sessionId: id, text } } });
    assert.strictEqual((await main.app('GET', `/api/sessions/${id}/screen`, { token })).status, 423);
    assert.strictEqual((await send('echo no', 'client-term-0')).status, 423);
    const wrong = await main.app('POST', '/api/unlock', { token, body: { code: '000000' } });
    assert.deepStrictEqual([wrong.status, wrong.body.code], [403, 'wrong-code']);
    assert.strictEqual((await main.app('POST', '/api/unlock', { token, body: { code: code() } })).status, 200);

    const other = await main.signIn(SECOND);
    assert.strictEqual((await main.app('GET', `/api/sessions/${id}/screen`, { token: other })).status, 423);

    await waitFor(async () => (await main.app('GET', `/api/sessions/${id}/screen`, { token })).body.text.trim(), 'the prompt');
    await sleep(500);
    const card = (await send('echo mini-$((40+2))', 'client-term-1')).body.approval;
    assert.strictEqual(card.risk, 'high');
    const stale = (await send('echo stale', 'client-term-2')).body.approval;
    const approve = (approval) => main.app('POST', `/api/approvals/${approval.id}/decision`, { token, body: { decision: 'approve', fingerprint: approval.fingerprint } });
    assert.strictEqual((await approve(card)).body.approval.state, 'done');
    await waitFor(async () => /mini-42/.test((await main.app('GET', `/api/sessions/${id}/screen`, { token })).body.text), 'the output');
    const refused = (await approve(stale)).body.approval;
    assert.strictEqual(refused.state, 'failed');
    assert.match(refused.error, /screen changed/);

    const look = (after) => main.app('GET', `/api/sessions/${id}/screen${after === undefined ? '' : `?after=${after}`}`, { token });
    const quiet = await waitFor(async () => {
      const { revision } = (await look()).body;
      return (await look(revision)).status === 204 && revision;
    }, 'a quiet screen');
    const held = look(quiet);
    await sleep(300);
    const askedAt = Date.now();
    assert.strictEqual((await approve((await send('echo held-$((6*7))', 'client-term-4')).body.approval)).body.approval.state, 'done');
    const woken = await held;
    assert.strictEqual(woken.status, 200);
    assert.ok(Date.now() - askedAt < 1300, 'the output itself wakes the page');
    await waitFor(async () => /held-42/.test((await look()).body.text), 'the new output');

    await main.minutesLater(20);
    assert.strictEqual((await look()).status, 200);
    await main.minutesLater(40);
    assert.strictEqual((await look('')).status, 200, 'a person who opens the page keeps the terminals open');
    assert.strictEqual((await look(quiet)).status, 200);
    await main.minutesLater(51);
    assert.strictEqual((await look('')).status, 423, 'a page that only updates itself does not');
    assert.strictEqual((await main.app('POST', '/api/unlock', { token, body: { code: code(102) } })).status, 200);
    await main.minutesLater(0);

    const locked = (await send('echo locked', 'client-term-3')).body.approval;
    assert.strictEqual((await main.app('POST', '/api/lock', { token })).status, 204);
    assert.strictEqual((await approve(locked)).status, 423);
    assert.ok(!/echo (stale|locked)/.test(JSON.stringify((await main.panel('GET', `/api/sessions`)).body)));
  } finally {
    await main.panel('POST', `/api/sessions/${id}/stop`, {});
    await main.panel('DELETE', `/api/sessions/${id}`);
  }
});

test('the tunnel heals itself: crash, lost connection, and gives a changed address to the bot', async () => {
  const instance = await startInstance();
  const first = await instance.online();
  instance.mode('crash');
  await waitFor(() => instance.starts().length === 2 || null, 'a restart');
  instance.mode('ok');
  const second = await waitFor(async () => {
    const status = await instance.status();
    return status.tunnel.state === 'online' && status.tunnel.url !== first.tunnel.url && status;
  }, 'a new address');
  assert.ok(second.tunnel.restarts >= 1);
  await waitFor(() => telegram.of('setChatMenuButton').some((button) => button.menu_button.web_app && button.menu_button.web_app.url === second.tunnel.url), 'the new button');

  instance.mode('lost');
  await waitFor(async () => (await instance.status()).tunnel.state === 'reconnecting', 'the lost state');
  const count = instance.starts().length;
  instance.mode('back');
  await instance.online();
  assert.strictEqual(instance.starts().length, count);

  instance.mode('lost');
  await waitFor(() => instance.starts().length > count, 'a restart after a long loss');
  instance.mode('ok');
  await instance.online();
  const { pid } = instance.starts().pop();
  assert.ok(alive(pid));
  const off = await instance.panel('PUT', '/api/settings', { values: { A2A_MINIAPP_ENABLED: false } });
  assert.strictEqual(off.status, 200);
  await waitFor(() => !alive(pid), 'the end of cloudflared');
  assert.strictEqual((await instance.status()).tunnel.state, 'off');
  await assert.rejects(instance.app('GET', '/healthz'));
  await waitFor(() => telegram.of('setChatMenuButton').some((button) => button.menu_button.type === 'default'), 'the button to go away');
});

test('own address: the token is not on the command line, wrong settings are explained, a wrong target is noticed', async () => {
  const tunnelToken = `eyJ${'a'.repeat(100)}`;
  const instance = await startInstance({ settings: { A2A_TUNNEL_HOSTNAME: 'panel.example.com' } });
  assert.match((await instance.status()).tunnel.lastError, /tunnel token too/);
  assert.strictEqual(instance.starts().length, 0);

  await instance.panel('PUT', '/api/settings', { values: { A2A_TUNNEL_TOKEN: tunnelToken } });
  const online = await instance.online();
  assert.strictEqual(online.tunnel.url, 'https://panel.example.com');
  assert.strictEqual(online.tunnel.mode, 'own');
  const [start] = instance.starts();
  assert.strictEqual(start.token, tunnelToken);
  assert.ok(!start.args.join(' ').includes('eyJ') && start.args.includes('run'));
  assert.ok(!instance.output.includes(tunnelToken));
  assert.ok(!JSON.stringify((await instance.panel('GET', '/api/settings')).body).includes(tunnelToken));
  assert.strictEqual((await instance.app('GET', '/', { host: 'panel.example.com' })).status, 200);
  assert.strictEqual((await instance.app('GET', '/', { host: main.host })).status, 403);

  instance.mode('refuse');
  await instance.panel('POST', '/api/miniapp/reconnect', {});
  const refused = await waitFor(async () => {
    const { tunnel } = await instance.status();
    return tunnel.state === 'error' && tunnel;
  }, 'the error');
  assert.match(refused.lastError, /does not accept the tunnel token/);
  assert.ok(Date.parse(refused.nextTryAt) > Date.now() - 5000);
  const wrong = await startInstance({ settings: { A2A_TUNNEL_HOSTNAME: 'panel.example.com', A2A_TUNNEL_TOKEN: tunnelToken }, env: { A2A_TUNNEL_PROBE_BASE: main.base } });
  const elsewhere = await waitFor(async () => {
    const { tunnel } = await wrong.status();
    return tunnel.state === 'error' && tunnel;
  }, 'the wrong target');
  assert.match(elsewhere.lastError, new RegExp(`http://localhost:${wrong.appPort}`));

  const lost = await startInstance({ env: { A2A_TUNNEL_PROBE_BASE: 'http://127.0.0.1:1' } });
  const unpublished = await waitFor(async () => {
    const { tunnel } = await lost.status();
    return tunnel.restarts >= 2 && tunnel.lastError && tunnel;
  }, 'another try');
  assert.match(unpublished.lastError, /did not lead back/);
  assert.strictEqual(unpublished.url, null);
  assert.strictEqual((await lost.status()).button.state, 'off');
});

test('an address that Cloudflare never publishes is explained and replaced', async () => {
  const names = [];
  const dns = dgram.createSocket('udp4');
  dns.on('message', (query, from) => {
    names.push(query.subarray(12).toString('latin1'));
    const answer = Buffer.from(query);
    answer.writeUInt16BE(0x8183, 2);
    dns.send(answer, from.port, from.address);
  });
  await new Promise((resolve) => dns.bind(0, '127.0.0.1', resolve));
  const instance = await startInstance({ env: { A2A_TUNNEL_PROBE_BASE: '', A2A_TUNNEL_DNS: `127.0.0.1:${dns.address().port}` } });
  const { tunnel } = await waitFor(async () => {
    const status = await instance.status();
    return status.tunnel.restarts >= 1 && status.tunnel.lastError && status;
  }, 'the next address');
  assert.match(tunnel.lastError, /did not publish its temporary address/);
  assert.strictEqual(tunnel.url, null);
  await waitFor(() => names.some((name) => name.includes('fake-address-2')), 'a check of the second address');
  dns.close();
});

test('problems are explained: cloudflared missing, port in use, nobody allowed, no private chat yet', async () => {
  const blocker = http.createServer();
  const busyPort = await new Promise((resolve) => blocker.listen(0, '127.0.0.1', () => resolve(blocker.address().port)));
  const instance = await startInstance({ settings: { A2A_TELEGRAM_ALLOWED_USER_IDS: '' }, env: { A2A_CLOUDFLARED_BIN: path.join(os.tmpdir(), 'no-such-cloudflared') } });
  const missing = await instance.status();
  assert.strictEqual(missing.tunnel.state, 'missing');
  assert.strictEqual(missing.access.who, 'nobody');
  assert.match(missing.access.reason, /Allowed user ids/);
  await instance.panel('PUT', '/api/settings', { values: { A2A_MINIAPP_PORT: busyPort } });
  assert.match((await instance.status()).gateway.error, /used by another program/);
  blocker.close();

  telegram.state.unreachable.add(SECOND);
  const partly = await startInstance();
  await partly.online();
  const { button } = await waitFor(async () => {
    const status = await partly.status();
    return status.button.state === 'partly' && status;
  }, 'the button state');
  assert.match(button.error, /press Start/);
  telegram.state.unreachable.clear();
});

test('messages of cloudflared are turned into plain sentences', () => {
  const { explain, notReached } = require('../src/tunnel');
  assert.match(notReached({ ok: false, unknown: true }), /did not publish/);
  assert.match(notReached({ ok: false }), /did not lead back/);
  assert.match(explain('2026-12-30T04:11:47Z ERR Provided Tunnel token is not valid.'), /does not accept the tunnel token/);
  assert.match(explain('2026-12-30T04:11:47Z ERR failed to request quick Tunnel: 429 Too Many Requests'), /refuses more temporary addresses/);
  assert.match(explain('2026-12-30T04:11:47Z ERR dial tcp: lookup api.trycloudflare.com: no such host'), /Check the internet connection/);
  assert.strictEqual(explain('2026-12-30T04:11:47Z INF fine\n2026-12-30T04:11:48Z ERR Something new port=1429 happened'), 'Something new port=1429 happened');
  assert.strictEqual(explain(''), 'cloudflared stopped.');
});

test('stopping the server ends cloudflared, and one left over after a crash is ended at the next start', { skip: IS_WIN }, async () => {
  const instance = await startInstance();
  await instance.online();
  const killed = instance.starts().pop().pid;
  instance.proc.kill('SIGKILL');
  await sleep(200);
  assert.ok(alive(killed));
  await instance.start();
  await instance.online();
  await waitFor(() => !alive(killed), 'the end of the left-over tunnel');
  const current = instance.starts().pop().pid;
  instance.proc.kill('SIGTERM');
  await waitFor(() => !alive(current), 'the end of the tunnel');
});
