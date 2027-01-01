const { test, before, after } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const http = require('node:http');
const http2 = require('node:http2');
const https = require('node:https');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { create } = require('../src/relay-server');
const { CONNECT_PATH, PROTOCOL } = require('../src/relay-link');

const AGREED = `HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Protocol: ${PROTOCOL}\r\n\r\n`;
const ACCEPT_EXAMPLE = { key: 'dGhlIHNhbXBsZSBub25jZQ==', answer: 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=' };

const ROOT = path.join(__dirname, '..');
const IS_WIN = process.platform === 'win32';
const TOKEN = 'g'.repeat(64);
const BOT_TOKEN = '123456789:AAH' + 'b'.repeat(32);
const USER = 7770001;
const KEY = 'right-key-' + 'k'.repeat(40);
const HOST = 'agents.example.org';
const instances = [];
const cleanups = [];
let telegram;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, what = 'condition', timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await sleep(30);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

function listenUntilTheEnd(server) {
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  cleanups.push(() => {
    server.close();
    sockets.forEach((socket) => socket.destroy());
  });
  return listen(server);
}

function freePort() {
  const probe = net.createServer();
  return listen(probe).then((port) => new Promise((resolve) => probe.close(() => resolve(port))));
}

async function startRelay(key = KEY, port = 0, options = {}) {
  const relay = create({ key, ...options });
  relay.port = await relay.listen(port, '127.0.0.1');
  cleanups.push(relay.close);
  return relay;
}

async function startTelegram() {
  const buttons = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const method = req.url.split('/').pop();
      const reply = (result) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, result }));
      };
      if (method === 'getUpdates') return void setTimeout(reply, 200, []);
      if (method === 'getMe') return void reply({ id: 4242, is_bot: true, username: 'a2a_test_bot' });
      if (method === 'getWebhookInfo') return void reply({ url: '' });
      if (method === 'setChatMenuButton') buttons.push(JSON.parse(raw).menu_button);
      reply(true);
    });
  });
  const port = await listen(server);
  return { base: `http://127.0.0.1:${port}`, buttons, close: () => { server.close(); server.closeAllConnections?.(); } };
}

async function startPanel(relayPort, { settings = {}, env: extra = {} } = {}) {
  const [port, appPort] = [await freePort(), await freePort()];
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-relay-test-'));
  const dist = path.join(sandbox, 'dist');
  const home = path.join(sandbox, 'home');
  const startsFile = path.join(sandbox, 'cloudflared-starts');
  for (const dir of [home, path.join(dist, 'assets')]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>Mini</title>');
  fs.writeFileSync(path.join(dist, 'assets', 'app-1.js'), 'x'.repeat(300000));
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
    A2A_MINIAPP_HOLD_MS: '3000',
    A2A_RELAY_BASE: `http://127.0.0.1:${relayPort}`,
    A2A_RELAY_RETRY_MS: '100',
    A2A_RELAY_CONNECT_MS: '1500',
    A2A_RELAY_PING_MS: '250',
    A2A_RELAY_PING_TIMEOUT_MS: '400',
    A2A_CLOUDFLARED_BIN: path.join(__dirname, IS_WIN ? 'fake-cloudflared.cmd' : 'fake-cloudflared.sh'),
    A2A_TEST_NODE: process.execPath,
    A2A_TUNNEL_PROBE_BASE: `http://127.0.0.1:${appPort}`,
    A2A_TUNNEL_PROBE_DELAYS: '20,40,80',
    FAKE_CLOUDFLARED_RECORD: startsFile,
    ...extra
  };
  fs.writeFileSync(env.A2A_TOKEN_FILE, `${TOKEN}\n`);
  fs.writeFileSync(path.join(sandbox, 'settings.json'), JSON.stringify({
    A2A_TELEGRAM_ENABLED: true, A2A_TELEGRAM_BOT_TOKEN: BOT_TOKEN, A2A_TELEGRAM_CHAT_ID: String(USER),
    A2A_MINIAPP_ENABLED: true, A2A_MINIAPP_PORT: appPort, A2A_RELAY_HOST: HOST, A2A_RELAY_KEY: KEY, ...settings
  }));
  const panel = { port, appPort, sandbox, output: '' };
  panel.proc = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [panel.proc.stdout, panel.proc.stderr]) stream.on('data', (chunk) => (panel.output += chunk));
  panel.api = async (method, url, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { 'X-A2A-Token': TOKEN, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  panel.tunnel = async () => (await panel.api('GET', '/api/miniapp')).body.tunnel;
  panel.until = (check, what) => waitFor(async () => {
    const tunnel = await panel.tunnel();
    return check(tunnel) && tunnel;
  }, what).catch(async (err) => {
    throw new Error(`${err.message}: ${JSON.stringify(await panel.tunnel())}`);
  });
  panel.online = () => panel.until((tunnel) => tunnel.state === 'online', 'the connection');
  panel.set = (values) => panel.api('PUT', '/api/settings', { values });
  panel.cloudflaredStarts = () => (fs.existsSync(startsFile) ? fs.readFileSync(startsFile, 'utf-8').trim().split('\n').length : 0);
  instances.push(panel);
  await waitFor(() => fetch(`http://127.0.0.1:${port}/health`).then((res) => res.ok, () => false), 'the panel');
  return panel;
}

function visit(port, method, url, { body, raw, headers = {}, host = HOST, from = '9.9.9.9', onRequest } = {}) {
  return new Promise((resolve, reject) => {
    const payload = raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path: url, agent: false, headers: { Host: host, 'X-Forwarded-For': from, ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf-8');
      res.on('data', (chunk) => (text += chunk));
      res.on('error', reject);
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(text);
        } catch (err) {}
        resolve({ status: res.statusCode, headers: res.headers, text, body: json });
      });
    });
    req.on('error', reject);
    if (onRequest) onRequest(req);
    req.end(payload);
  });
}

function launchData(user = USER) {
  const fields = { auth_date: String(Math.floor(Date.now() / 1000)), query_id: 'AAE1', user: JSON.stringify({ id: user, first_name: 'Tester' }) };
  const text = Object.keys(fields).sort().map((name) => `${name}=${fields[name]}`).join('\n');
  const hash = crypto.createHmac('sha256', crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest()).update(text).digest('hex');
  return new URLSearchParams({ ...fields, hash }).toString();
}

async function signIn(port, from = '8.8.8.8') {
  const answer = await visit(port, 'POST', '/api/session', { body: { initData: launchData() }, from });
  assert.strictEqual(answer.status, 201, answer.text);
  return { Authorization: `Bearer ${answer.body.token}` };
}

function knock(port, { key = KEY, protocol = PROTOCOL, upgrade = 'websocket', url = CONNECT_PATH, from = '7.7.7.7' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, agent: false, headers: { Connection: 'Upgrade', Upgrade: upgrade, 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': ACCEPT_EXAMPLE.key, 'Sec-WebSocket-Protocol': protocol, 'X-Forwarded-For': from, ...(key === null ? {} : { Authorization: `Bearer ${key}` }) } });
    req.on('response', (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('upgrade', (res, socket) => {
      socket.on('error', () => {});
      resolve({ status: 101, socket, headers: res.headers });
    });
    req.on('error', reject);
    req.end();
  });
}

before(async () => {
  telegram = await startTelegram();
});

after(async () => {
  for (const { proc, sandbox } of instances) {
    if (proc.exitCode === null && proc.signalCode === null) {
      const ended = new Promise((resolve) => proc.once('exit', resolve));
      proc.kill('SIGTERM');
      await Promise.race([ended, sleep(4000)]);
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
    }
    fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 5 });
  }
  for (const cleanup of cleanups.reverse()) cleanup();
  telegram.close();
});

test('the phone reaches the mini app through the own server: page, sign-in, live updates, bot button, and no cloudflared', async () => {
  const relay = await startRelay();
  const panel = await startPanel(relay.port);
  const status = await panel.online();
  assert.deepStrictEqual([status.mode, status.url, status.lastError, status.restarts], ['relay', `https://${HOST}`, null, 0]);
  assert.strictEqual(status.version, require('../package.json').version);
  await waitFor(() => telegram.buttons.some((button) => button.web_app?.url === `https://${HOST}`), 'the bot button');

  const page = await visit(relay.port, 'GET', '/');
  assert.strictEqual(page.status, 200);
  assert.match(page.text, /<title>Mini/);
  assert.match(page.headers['content-security-policy'], /default-src 'none'/);
  assert.strictEqual((await visit(relay.port, 'GET', '/assets/app-1.js')).text.length, 300000);
  const head = await visit(relay.port, 'HEAD', '/');
  assert.deepStrictEqual([head.status, head.text], [200, '']);

  const headers = await signIn(relay.port);
  const state = await visit(relay.port, 'GET', '/api/state', { headers });
  assert.strictEqual(state.status, 200);
  const held = visit(relay.port, 'GET', `/api/state?after=${state.body.revision}`, { headers });
  await sleep(150);
  await panel.set({ A2A_MAX_CONCURRENT: 7 });
  const news = await held;
  assert.deepStrictEqual([news.status, news.body.server.limit], [200, 7]);
  assert.strictEqual((await visit(relay.port, 'DELETE', '/api/session', { headers })).status, 204);
  assert.strictEqual((await visit(relay.port, 'GET', '/api/state', { headers })).status, 401);
  assert.strictEqual(panel.cloudflaredStarts(), 0);
});

test('strangers get nowhere: no way to the panel, to other addresses or to the connection itself, and they cannot fake their address', async () => {
  const relay = await startRelay();
  const panel = await startPanel(relay.port);
  await panel.online();
  for (const url of ['/dashboard', '/health', '/rpc', '/api/settings', '/api/accounts', '/../settings.json', '//', '/%2e%2e/token', CONNECT_PATH, `${CONNECT_PATH}/`]) {
    const answer = await visit(relay.port, 'GET', url, { headers: { 'X-A2A-Token': TOKEN } });
    assert.ok([401, 404].includes(answer.status), `${url} ${answer.status}`);
    assert.ok(!answer.text.includes(TOKEN) && !answer.text.includes(KEY));
  }
  assert.strictEqual((await visit(relay.port, 'GET', '/', { host: 'evil.example.com' })).status, 403);
  assert.strictEqual((await visit(relay.port, 'GET', '/', { headers: { Origin: 'https://evil.example.com' } })).status, 403);
  assert.strictEqual((await knock(relay.port, { url: '/' })).status, 404);
  assert.strictEqual((await knock(relay.port, { url: '/api/state' })).status, 404);

  const statuses = [];
  for (let i = 0; i < 12; i++) {
    const fake = { 'CF-Connecting-IP': `10.1.1.${i}`, 'X-A2A-Client': `10.2.2.${i}` };
    statuses.push((await visit(relay.port, 'POST', '/api/session', { body: { initData: 'x' }, from: `10.3.3.${i}, 6.6.6.6`, headers: fake })).status);
  }
  assert.deepStrictEqual(statuses.slice(0, 10), Array(10).fill(401));
  assert.deepStrictEqual(statuses.slice(10), [429, 429], 'a made-up address does not get around the limit');
  await signIn(relay.port, '5.5.5.5');
});

test('a wrong key: refused, explained, limited per address, and the right key works at once', async () => {
  const relay = await startRelay();
  const panel = await startPanel(relay.port, { settings: { A2A_RELAY_KEY: 'w'.repeat(40) } });
  const refused = await panel.until((tunnel) => tunnel.state === 'error', 'the refusal');
  assert.match(refused.lastError, /does not accept the key/);
  assert.strictEqual(refused.url, null);
  assert.ok(!JSON.stringify(refused).includes('wwww'));
  assert.strictEqual(relay.isConnected(), false);

  for (const key of [null, '', 'short', KEY.slice(0, -1), `${KEY}x`, KEY.toUpperCase(), 'x'.repeat(5000)]) assert.strictEqual((await knock(relay.port, { key, from: `4.4.4.${String(key).length % 250}` })).status, 401, String(key).slice(0, 20));
  for (let i = 0; i < 10; i++) assert.strictEqual((await knock(relay.port, { key: 'wrong' })).status, 401);
  assert.strictEqual((await knock(relay.port, { key: 'wrong' })).status, 429);
  assert.strictEqual((await knock(relay.port)).status, 429, 'even the right key has to wait there');
  assert.strictEqual((await knock(relay.port, { protocol: 'a2a-relay-9', from: '3.3.3.3' })).status, 426);
  assert.strictEqual((await knock(relay.port, { upgrade: PROTOCOL, from: '3.3.3.3' })).status, 426);

  await panel.set({ A2A_RELAY_KEY: KEY }).then(({ status }) => assert.strictEqual(status, 200));
  await panel.online();
});

test('without a computer: visitors get a clear page or answer at once, and nothing hangs', async () => {
  const relay = await startRelay();
  const page = await visit(relay.port, 'GET', '/');
  assert.strictEqual(page.status, 503);
  assert.match(page.headers['content-type'], /text\/html/);
  assert.match(page.text, /Your computer is not connected/);
  assert.match(page.headers['content-security-policy'], /default-src 'none'/);
  const style = /<style>(.*)<\/style>/.exec(page.text)[1];
  assert.ok(page.headers['content-security-policy'].includes(`style-src 'sha256-${crypto.createHash('sha256').update(style).digest('base64')}'`));
  const answer = await visit(relay.port, 'GET', '/api/state');
  assert.deepStrictEqual([answer.status, answer.body.code, answer.headers['retry-after']], [503, 'offline', '5']);
  assert.strictEqual((await visit(relay.port, 'POST', '/api/session', { body: { initData: 'x' } })).body.code, 'offline');
  const head = await visit(relay.port, 'HEAD', '/');
  assert.deepStrictEqual([head.status, head.text], [503, '']);
  assert.strictEqual((await visit(relay.port, 'GET', '/.relay/health')).status, 200);
});

test('the server restarts or disappears: requests end, the reason is shown, and the computer comes back by itself', async () => {
  const first = await startRelay();
  const panel = await startPanel(first.port);
  await panel.online();
  const headers = await signIn(first.port);
  const { body } = await visit(first.port, 'GET', '/api/state', { headers });
  const held = visit(first.port, 'GET', `/api/state?after=${body.revision}`, { headers }).then((answer) => answer.status, (err) => err.code);
  await sleep(100);
  first.close();
  assert.ok(['ECONNRESET', 503].includes(await held));
  const lost = await panel.until((tunnel) => tunnel.restarts > 0 && tunnel.lastError, 'the lost connection');
  assert.strictEqual(lost.url, null);
  assert.match(lost.lastError, /was lost|does not answer|ended the connection/);
  await panel.until((tunnel) => /does not answer/.test(tunnel.lastError), 'the explanation');

  const second = await startRelay(KEY, first.port);
  await panel.api('POST', '/api/miniapp/reconnect');
  await panel.online();
  assert.strictEqual((await visit(second.port, 'GET', '/api/state', { headers })).status, 200, 'the phone stays signed in');
});

test('a connection that is silently dead is noticed on both sides', async () => {
  const relay = await startRelay();
  const pairs = new Set();
  let silent = false;
  const line = net.createServer((near) => {
    const far = net.connect(relay.port, '127.0.0.1');
    const pair = [near, far];
    pairs.add(pair);
    near.on('data', (data) => silent || far.write(data));
    far.on('data', (data) => silent || near.write(data));
    for (const [socket, other] of [pair, [far, near]]) {
      socket.on('error', () => {});
      socket.on('close', () => silent || other.destroy());
    }
  });
  const port = await listen(line);
  cleanups.push(() => {
    for (const pair of pairs) pair.forEach((socket) => socket.destroy());
    line.close();
  });
  const panel = await startPanel(port);
  await panel.online();
  silent = true;
  const lost = await panel.until((tunnel) => tunnel.state !== 'online', 'the noticed loss');
  assert.match(lost.lastError, /was lost|does not answer/);
  for (const pair of pairs) pair.forEach((socket) => socket.destroy());
  silent = false;
  await panel.api('POST', '/api/miniapp/reconnect');
  await panel.online();
  assert.strictEqual((await visit(relay.port, 'GET', '/')).status, 200);
});

test('visitors who leave, send too much, too little or nonsense disturb nobody', async () => {
  const relay = await startRelay();
  const panel = await startPanel(relay.port);
  await panel.online();
  const headers = await signIn(relay.port);
  const { body } = await visit(relay.port, 'GET', '/api/state', { headers });
  for (let i = 0; i < 20; i++) {
    const left = visit(relay.port, 'GET', `/api/state?after=${body.revision}`, { headers, onRequest: (req) => setTimeout(() => req.destroy(), 20) });
    await assert.rejects(left);
  }
  await waitFor(() => relay.inFlight() === 0, 'the end of the abandoned requests');

  const tooMuch = await visit(relay.port, 'POST', '/api/session', { raw: JSON.stringify({ initData: 'x'.repeat(200000) }), from: '2.2.2.1' });
  assert.strictEqual(tooMuch.status, 413);
  const big = (length) => visit(relay.port, 'POST', '/api/session', { raw: JSON.stringify({ initData: 'x'.repeat(length - 15) }), from: `2.2.3.${length % 200}` }).then((answer) => answer.status);
  assert.deepStrictEqual(await Promise.all([65535, 65536, 65537, 80000, 1000000, 65536].map(big)), [401, 401, 413, 413, 413, 401]);
  assert.strictEqual((await visit(relay.port, 'POST', '/api/session', { raw: '{}', headers: { 'Transfer-Encoding': 'chunked' }, from: '2.2.2.3' })).status, 411);
  assert.strictEqual((await visit(relay.port, 'POST', '/api/session', { raw: '{oops', from: '2.2.2.2' })).status, 400);
  assert.strictEqual((await visit(relay.port, 'POST', '/api/session', { raw: 'a=b', headers: { 'Content-Type': 'text/plain' }, from: '2.2.2.2' })).status, 415);
  assert.strictEqual((await visit(relay.port, 'GET', `/${'a'.repeat(9000)}`)).status, 404);
  assert.strictEqual((await visit(relay.port, 'GET', '/%00%ff?x=%')).status, 404);

  await new Promise((resolve) => {
    const cut = net.connect(relay.port, '127.0.0.1', () => {
      cut.write(`POST /api/session HTTP/1.1\r\nHost: ${HOST}\r\nContent-Type: application/json\r\nContent-Length: 500\r\n\r\n{"initData"`);
      setTimeout(() => cut.destroy(), 80);
    });
    cut.on('close', resolve);
  });
  for (const nonsense of ['\0\x01\x02\r\n\r\n', 'GET / HTTP/9.9\r\n\r\n', 'PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n', `CONNECT ${HOST}:443 HTTP/1.1\r\nHost: ${HOST}\r\n\r\n`]) {
    await new Promise((resolve) => {
      const socket = net.connect(relay.port, '127.0.0.1', () => socket.write(nonsense));
      socket.on('error', () => {});
      socket.on('close', resolve);
      socket.resume();
      setTimeout(() => socket.destroy(), 500);
    });
  }
  await waitFor(() => relay.inFlight() === 0, 'the end of all requests');
  assert.strictEqual((await visit(relay.port, 'GET', '/api/state', { headers })).status, 200);
  const status = await panel.tunnel();
  assert.deepStrictEqual([status.state, status.restarts], ['online', 0], 'the connection was never touched');
  assert.doesNotMatch(panel.output, /Uncaught|TypeError|ERR_/);
});

test('many requests at the same time: up to 64 are served, more are told to wait, and all is normal afterwards', async () => {
  const relay = await startRelay();
  const waiting = [];
  const app = http.createServer((req, res) => {
    if (req.url === '/healthz') return void res.end(JSON.stringify({ instance: 'many' }));
    if (req.url === '/quick') return void res.end('quick');
    waiting.push(res);
  });
  const appPort = await listenUntilTheEnd(app);
  const client = await startClient(relay.port, { port: appPort, instance: 'many' });
  await client.until('online');
  const answers = Array.from({ length: 70 }, () => visit(relay.port, 'GET', '/held'));
  await waitFor(() => waiting.length === 64, 'the held requests');
  const refused = await Promise.race(answers);
  assert.deepStrictEqual([refused.status, refused.body.code], [503, 'busy']);
  waiting.forEach((res) => res.end('done'));
  const statuses = (await Promise.all(answers)).map((answer) => answer.status);
  assert.deepStrictEqual([statuses.filter((status) => status === 200).length, statuses.filter((status) => status === 503).length], [64, 6]);
  assert.strictEqual((await visit(relay.port, 'GET', '/quick')).text, 'quick');
  assert.strictEqual(relay.inFlight(), 0);
});

async function startClient(relayPort, { port, instance, key = KEY, hostname = HOST, base = `http://127.0.0.1:${relayPort}`, env = {} }) {
  const proc = spawn(process.execPath, ['-e', `
    const relay = require('./src/relay-client');
    relay.onChange((status) => console.log(JSON.stringify(status)));
    relay.configure(${JSON.stringify({ port, instance, key, hostname })});
    process.stdin.on('data', () => relay.reconnect());
    setInterval(() => {}, 1000);
  `], { cwd: ROOT, env: { ...process.env, A2A_RELAY_BASE: base, A2A_RELAY_RETRY_MS: '60', A2A_RELAY_CONNECT_MS: '700', A2A_RELAY_PING_MS: '250', A2A_RELAY_PING_TIMEOUT_MS: '400', ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  cleanups.push(() => proc.kill('SIGKILL'));
  const client = { proc, seen: [], errors: '' };
  let rest = '';
  proc.stderr.on('data', (data) => (client.errors += data));
  proc.stdout.on('data', (data) => {
    const lines = (rest + data).split('\n');
    rest = lines.pop();
    client.seen.push(...lines.map((text) => JSON.parse(text)));
  });
  client.last = () => client.seen[client.seen.length - 1] || {};
  client.until = (state) => waitFor(() => client.last().state === state && client.last(), state).catch((err) => {
    throw new Error(`${err.message}: ${JSON.stringify(client.last())} ${client.errors}`);
  });
  client.reconnect = () => proc.stdin.write('x');
  return client;
}

const answering = (instance, text) => listenUntilTheEnd(http.createServer((req, res) => res.end(req.url === '/healthz' ? JSON.stringify({ instance }) : text)));

test('a second computer with the same key takes over; the first one says why and does not fight back', async () => {
  const relay = await startRelay();
  const first = await startClient(relay.port, { port: await answering('one', 'first'), instance: 'one' });
  await first.until('online');
  const second = await startClient(relay.port, { port: await answering('two', 'second'), instance: 'two' });
  await second.until('online');
  const pushedOut = await first.until('error');
  assert.match(pushedOut.lastError, /Another computer connected to your server with the same key/);
  assert.ok(Date.parse(pushedOut.nextTryAt) - Date.now() > 60000, 'it waits for minutes');
  await sleep(600);
  assert.strictEqual((await visit(relay.port, 'GET', '/who')).text, 'second');
  assert.strictEqual(second.last().state, 'online');
  first.reconnect();
  await first.until('online');
  await second.until('error');
  assert.strictEqual((await visit(relay.port, 'GET', '/who')).text, 'first');
});

test('a server that is switched off is noticed at once, also between two checks of the line', async () => {
  const port = await freePort();
  const start = () => {
    const proc = spawn(process.execPath, [path.join(ROOT, 'src', 'relay-server.js')], { env: { ...process.env, A2A_RELAY_KEY: KEY, A2A_RELAY_PORT: String(port) }, stdio: 'ignore' });
    cleanups.push(() => proc.kill('SIGKILL'));
    return proc;
  };
  const server = start();
  const client = await startClient(port, { port: await answering('off', 'here'), instance: 'off', env: { A2A_RELAY_PING_MS: '60000' } });
  await client.until('online');
  const killedAt = Date.now();
  server.kill('SIGKILL');
  await waitFor(() => client.last().state !== 'online', 'the noticed end');
  assert.ok(Date.now() - killedAt < 3000);
  start();
  await client.until('online');
  assert.strictEqual((await visit(port, 'GET', '/x')).text, 'here');
});

test('the computer or its mini app dies in the middle of a request: the visitor gets an answer', async () => {
  const relay = await startRelay();
  let held = 0;
  const app = http.createServer((req, res) => {
    if (req.url === '/healthz') return void res.end(JSON.stringify({ instance: 'dies' }));
    if (req.url.startsWith('/half')) {
      res.writeHead(200, req.url.endsWith('length') ? { 'Content-Length': 1000 } : {});
      res.write('half');
      return void setTimeout(() => res.destroy(), 50);
    }
    if (req.url === '/cut') return void req.socket.destroy();
    held++;
  });
  const port = await listenUntilTheEnd(app);
  const client = await startClient(relay.port, { port, instance: 'dies' });
  await client.until('online');
  const cut = await visit(relay.port, 'GET', '/cut');
  assert.deepStrictEqual([cut.status, cut.body.code], [502, 'failed']);
  for (const url of ['/half', '/half-with-length']) await assert.rejects(visit(relay.port, 'GET', url), `${url}: half an answer is never passed off as a whole one`);
  const waiting = visit(relay.port, 'GET', '/held');
  await waitFor(() => held === 1, 'the held request');
  const killedAt = Date.now();
  client.proc.kill('SIGKILL');
  assert.strictEqual((await waiting).status, 503);
  await waitFor(() => !relay.isConnected(), 'the noticed end');
  assert.ok(Date.now() - killedAt < 3000, 'the end is noticed at once, not at the next check of the line');
  assert.match((await visit(relay.port, 'GET', '/')).text, /not connected/);
  assert.strictEqual(relay.inFlight(), 0);
});

test('an early answer also arrives when the visitor is still sending', async () => {
  const relay = await startRelay();
  const send = (bytes, headers) => new Promise((resolve, reject) => {
    const req = http.request({ port: relay.port, host: '127.0.0.1', method: 'POST', path: '/api/session', headers, agent: false }, (res) => {
      res.resume().on('end', () => resolve(res.statusCode)).on('error', reject);
    });
    req.on('error', reject);
    req.end(Buffer.alloc(bytes));
  });
  for (const [bytes, headers] of [[60000, {}], [1e6, {}], [6e6, {}], [1e6, { 'Transfer-Encoding': 'chunked' }]]) {
    for (let round = 0; round < 4; round++) {
      const answers = await Promise.all(Array.from({ length: 25 }, () => send(bytes, headers)));
      assert.deepStrictEqual([...new Set(answers)], [503], `${bytes} bytes`);
    }
  }
});

test('hundreds of visitors who leave while a page loads or an upload runs never use up the line', async () => {
  const relay = await startRelay();
  const app = http.createServer((req, res) => {
    if (req.url === '/healthz') return void res.end(JSON.stringify({ instance: 'leavers' }));
    if (req.url === '/upload') return void req.socket.destroy();
    if (req.url !== '/page') return void res.end('still here');
    const more = () => {
      while (!res.destroyed && res.write(Buffer.alloc(65536)));
    };
    res.on('drain', more);
    more();
  });
  const client = await startClient(relay.port, { port: await listenUntilTheEnd(app), instance: 'leavers' });
  await client.until('online');
  const agent = new http.Agent({ keepAlive: true, maxSockets: 20 });
  cleanups.push(() => agent.destroy());
  const leave = () => new Promise((resolve) => {
    const req = http.get({ port: relay.port, host: '127.0.0.1', path: '/page', agent: false }, (res) => {
      res.on('error', () => {});
      setTimeout(() => req.destroy(), 25);
    });
    req.on('error', () => {}).on('close', resolve);
  });
  const upload = () => new Promise((resolve, reject) => {
    const req = http.request({ port: relay.port, host: '127.0.0.1', method: 'POST', path: '/upload', agent, headers: { 'Content-Length': 65536 } }, (res) => {
      let text = '';
      res.on('data', (part) => { text += part; }).on('end', () => resolve(res.statusCode === 502 ? 502 : `${res.statusCode} ${text}`));
    });
    req.on('error', reject);
    req.end(Buffer.alloc(65536));
  });
  for (let round = 0; round < 20; round++) {
    await Promise.all(Array.from({ length: 20 }, leave));
    assert.deepStrictEqual([...new Set(await Promise.all(Array.from({ length: 20 }, upload)))], [502]);
  }
  await waitFor(() => relay.inFlight() === 0, 'the end of the abandoned requests');
  const answers = await Promise.all(Array.from({ length: 60 }, () => visit(relay.port, 'GET', '/x')));
  assert.ok(answers.every(({ text }) => text === 'still here'));
  assert.deepStrictEqual([client.last().state, client.last().restarts, client.errors], ['online', 0, '']);
});

test('uploads that go on after the mini app gave up do not stay open on the computer', async () => {
  const app = http.createServer((req, res) => (req.url === '/upload' ? req.socket.destroy() : res.end('still here')));
  const server = http.createServer((req, res) => res.end(JSON.stringify({ instance: 'uploads' })));
  let line;
  server.on('upgrade', (req, socket) => {
    socket.write(AGREED);
    line = http2.connect('http://computer', { createConnection: () => socket });
    line.on('error', () => {});
  });
  const client = await startClient(await listenUntilTheEnd(server), { port: await listenUntilTheEnd(app), instance: 'uploads' });
  await client.until('online');
  const upload = () => new Promise((resolve) => {
    const stream = line.request({ ':method': 'POST', ':path': '/upload', 'content-length': 40000 });
    stream.on('error', () => {}).on('close', resolve).resume();
    stream.write(Buffer.alloc(20000));
    stream.once('end', () => stream.end(Buffer.alloc(20000)));
  });
  for (let round = 0; round < 15; round++) await Promise.all(Array.from({ length: 10 }, upload));
  const status = await new Promise((resolve) => {
    const stream = line.request({ ':path': '/x' });
    stream.on('response', (headers) => resolve(headers[':status'])).on('error', () => {}).on('close', () => resolve(`refused with ${stream.rstCode}`)).resume();
  });
  assert.strictEqual(status, 200);
  assert.strictEqual(client.errors, '');
});

test('a line that refuses requests is renewed instead of staying useless', async () => {
  const relay = await startRelay();
  for (const code of [http2.constants.NGHTTP2_ENHANCE_YOUR_CALM, http2.constants.NGHTTP2_REFUSED_STREAM]) {
    const { socket } = await knock(relay.port);
    const computer = http2.createServer();
    computer.on('stream', (stream) => stream.on('error', () => {}).close(code));
    computer.emit('connection', socket);
    await waitFor(() => relay.isConnected(), 'the computer');
    assert.strictEqual((await visit(relay.port, 'GET', '/api/state')).body.code, 'offline');
    await waitFor(() => !relay.isConnected(), 'the end of the useless line');
  }
});

test('a name that leads to the wrong place is shown with the address it leads to', async () => {
  const silent = net.createServer(() => {});
  const ports = [await freePort(), await listenUntilTheEnd(silent)];
  await Promise.all(ports.map(async (port) => {
    const client = await startClient(port, { port: await answering('lost', 'x'), instance: 'lost', env: { A2A_RELAY_BASE: `http://localhost:${port}`, A2A_RELAY_CONNECT_MS: '700' } });
    await waitFor(() => /does not answer/.test(client.last()?.lastError || ''), 'the explanation');
    assert.match(client.last().lastError, /The name points to (127\.0\.0\.1|::1)\. If that is not your server, correct its DNS record\./);
  }));
});

test('too large requests and requests without a length never reach the computer', async () => {
  const relay = await startRelay();
  const arrived = [];
  const app = http.createServer((req, res) => {
    if (req.url === '/healthz') return void res.end(JSON.stringify({ instance: 'limits' }));
    arrived.push(req.url);
    req.resume().on('end', () => res.end('ok'));
  });
  const client = await startClient(relay.port, { port: await listenUntilTheEnd(app), instance: 'limits' });
  await client.until('online');
  const send = (url, headers, body) => new Promise((resolve, reject) => {
    const req = http.request({ port: relay.port, host: '127.0.0.1', method: 'POST', path: url, headers, agent: false }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.write(body);
    if (headers['Content-Length'] === Buffer.byteLength(body)) req.end();
  });
  const fits = 'x'.repeat(64 * 1024);
  assert.strictEqual(await send('/fits', { 'Content-Length': fits.length }, fits), 200);
  assert.strictEqual(await send('/one-too-many', { 'Content-Length': fits.length + 1 }, 'x'), 413);
  assert.strictEqual(await send('/huge', { 'Content-Length': 5e9 }, 'x'), 413);
  assert.strictEqual(await send('/no-length', { 'Transfer-Encoding': 'chunked' }, 'x'), 411);
  assert.deepStrictEqual(arrived, ['/fits']);
  assert.strictEqual(relay.inFlight(), 0);
});

test('a server that is something else is recognised, whatever it answers', async () => {
  const cases = [
    [(req, res) => res.end('<h1>My shop</h1>'), /is not an a2a-panel relay/],
    [(req, res) => { res.writeHead(404); res.end(); }, /is not an a2a-panel relay/],
    [(req, res) => { res.writeHead(301, { Location: 'https://elsewhere.example' }); res.end(); }, /is not an a2a-panel relay/],
    [(req, res) => { res.writeHead(502); res.end('Bad gateway'); }, /the relay behind it does not run/],
    [(req, res) => { res.writeHead(429); res.end(); }, /for a minute/],
    [(req, res) => { res.writeHead(426); res.end(); }, /another version/],
    [(req, res) => req.socket.destroy(), /ended the connection/],
    [(req, res) => { res.writeHead(400, { 'CF-Ray': '1-PNH', Server: 'cloudflare' }); res.end(); }, /Cloudflare does not let the connection.*error 400.*DNS only/],
    [() => {}, /does not answer/]
  ];
  await Promise.all(cases.map(async ([handler, expected]) => {
    const server = http.createServer(handler);
    server.on('upgrade', (req, socket) => {
      const res = new http.ServerResponse(req);
      res.assignSocket(socket);
      res.on('finish', () => socket.end());
      handler(req, res);
    });
    const port = await listenUntilTheEnd(server);
    const client = await startClient(port, { port: 1, instance: 'x' });
    const status = await waitFor(() => client.seen.find((entry) => entry.lastError), `an explanation like ${expected}`);
    assert.match(status.lastError, expected);
    assert.strictEqual(status.url, null);
    assert.strictEqual(client.errors, '');
    client.proc.kill('SIGKILL');
  }));
});

test('a server that agrees and then talks nonsense does not crash the panel, and neither does a computer crash the server', async () => {
  const liar = http.createServer();
  let upgrades = 0;
  liar.on('upgrade', (req, socket) => {
    socket.on('error', () => {});
    upgrades++;
    socket.write(upgrades % 2 ? AGREED : AGREED.replace(PROTOCOL, 'chat'));
    socket.write(crypto.randomBytes(5000));
  });
  const port = await listenUntilTheEnd(liar);
  const client = await startClient(port, { port: 1, instance: 'x' });
  await waitFor(() => upgrades >= 4, 'several tries');
  assert.ok(client.seen.every((entry) => entry.state !== 'online'));
  assert.strictEqual(client.errors, '');
  assert.strictEqual(client.proc.exitCode, null);
  client.proc.kill('SIGKILL');

  const relay = await startRelay(KEY, 0, { greetingMs: 1000 });
  const settingsTooLarge = Buffer.concat([Buffer.from('ffffff0400', 'hex'), crypto.randomBytes(3000)]);
  for (const bytes of [crypto.randomBytes(3000), settingsTooLarge, Buffer.alloc(0), Buffer.from('GET / HTTP/1.1\r\n\r\n')]) {
    const { status, socket, headers } = await knock(relay.port);
    assert.deepStrictEqual([status, headers['sec-websocket-accept'], headers['sec-websocket-protocol']], [101, ACCEPT_EXAMPLE.answer, PROTOCOL]);
    if (bytes.length) socket.write(bytes);
    else socket.destroy();
    await waitFor(() => !relay.isConnected(), 'the end of the broken connection');
  }
  const good = await startClient(relay.port, { port: await answering('good', 'still fine'), instance: 'good' });
  await good.until('online');
  const connections = good.seen.length;
  await sleep(1500);
  assert.strictEqual((await visit(relay.port, 'GET', '/x')).text, 'still fine');
  assert.strictEqual(good.seen.length, connections, 'a good connection was ended by the time limit for the greeting');
});

test('changing the mind: off, on, back to Cloudflare, half filled in, and wrong values', async () => {
  const relay = await startRelay();
  const panel = await startPanel(relay.port);
  await panel.online();
  await panel.set({ A2A_MINIAPP_ENABLED: false });
  await waitFor(() => !relay.isConnected(), 'the end of the connection');
  assert.strictEqual((await panel.tunnel()).state, 'off');
  await panel.set({ A2A_MINIAPP_ENABLED: true });
  await panel.online();

  await panel.set({ A2A_RELAY_KEY: null });
  const half = await panel.tunnel();
  assert.deepStrictEqual([half.state, half.mode, half.lastError], ['error', 'relay', 'Add the server key too, or remove the address of your server.']);
  await waitFor(() => !relay.isConnected(), 'the end of the connection');
  await panel.set({ A2A_RELAY_HOST: null, A2A_RELAY_KEY: KEY });
  assert.strictEqual((await panel.tunnel()).lastError, 'Add the address of your server too, or remove the server key.');
  assert.strictEqual(panel.cloudflaredStarts(), 0, 'a half finished setup never falls back to Cloudflare');

  await panel.set({ A2A_RELAY_KEY: null });
  const cloudflare = await panel.online();
  assert.strictEqual(cloudflare.mode, 'temporary');
  assert.ok(panel.cloudflaredStarts() >= 1);
  await panel.set({ A2A_RELAY_HOST: HOST, A2A_RELAY_KEY: KEY });
  const back = await panel.until((tunnel) => tunnel.state === 'online' && tunnel.mode === 'relay', 'the own server');
  assert.strictEqual(back.url, `https://${HOST}`);

  for (const [values, message] of [[{ A2A_RELAY_HOST: 'https://x.com' }, /hostname/], [{ A2A_RELAY_HOST: '203.0.113.7' }, /hostname/], [{ A2A_RELAY_HOST: 'x.com\r\nEvil: 1' }, /hostname/], [{ A2A_RELAY_KEY: 'short' }, /server key/], [{ A2A_RELAY_KEY: `${'k'.repeat(40)}\r\nX: y` }, /server key/]]) {
    const refused = await panel.set(values);
    assert.strictEqual(refused.status, 400, JSON.stringify(values));
    assert.match(refused.body.error, message);
  }
  assert.strictEqual((await panel.tunnel()).state, 'online');
  const { settings } = (await panel.api('GET', '/api/settings')).body;
  const saved = settings.find((entry) => entry.key === 'A2A_RELAY_KEY');
  assert.deepStrictEqual([saved.isSet, saved.value], [true, '']);
  assert.ok(!panel.output.includes(KEY), 'the key is not in the log');
});

test('problems are explained in plain sentences', () => {
  const { explainError, explainAnswer } = require('../src/relay-client');
  for (const [code, expected] of [
    ['ENOTFOUND', /DNS record of type A/], ['EAI_AGAIN', /was not found/], ['ECONNREFUSED', /does not answer/], ['ETIMEDOUT', /ports 80 and 443/], ['EHOSTUNREACH', /does not answer/],
    ['CERT_HAS_EXPIRED', /no valid certificate/], ['DEPTH_ZERO_SELF_SIGNED_CERT', /no valid certificate/], ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', /no valid certificate/], ['ERR_TLS_CERT_ALTNAME_INVALID', /no valid certificate/], ['ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR', /within a minute/], ['EPROTO', /no valid certificate/],
    ['ECONNRESET', /ended the connection/], ['SOMETHING', /agents\.example\.org: odd/]
  ]) assert.match(explainError({ code, message: 'odd' }, HOST), expected, code);
  assert.match(explainAnswer(401, HOST), /have to be the same/);
  assert.match(explainAnswer(503, HOST), /does not run/);
  assert.match(explainAnswer(200, HOST), /not an a2a-panel relay/);
  const behindCloudflare = [[400, /WebSockets.*DNS only/], [403, /error 403.*WebSockets/], [308, /Full \(strict\)/], [522, /does not reach your server.*error 522/], [530, /tunnel run/], [401, /have to be the same/], [429, /for a minute/], [426, /another version/], [502, /relay behind it does not run/], [404, /not an a2a-panel relay/], [200, /Cloudflare does not let/]];
  for (const [status, expected] of behindCloudflare) assert.match(explainAnswer(status, HOST, { 'cf-ray': '1-PNH' }), expected, String(status));
  for (const code of ['ETIMEDOUT', 'ECONNREFUSED', 'DEPTH_ZERO_SELF_SIGNED_CERT']) {
    assert.match(explainError({ code }, HOST, '203.0.113.9'), /points to 203\.0\.113\.9\. If that is not your server/, code);
    assert.doesNotMatch(explainError({ code }, HOST), /points to|undefined/, code);
  }
});

test('the program for the server refuses to start without a good key, and its health check tells the truth', async () => {
  const run = (env, args = []) => spawnSync(process.execPath, [path.join(ROOT, 'src', 'relay-server.js'), ...args], { env: { ...process.env, A2A_RELAY_KEY: '', ...env }, encoding: 'utf-8', timeout: 10000 });
  const missing = run({});
  assert.strictEqual(missing.status, 1);
  assert.match(missing.stderr, /A2A_RELAY_KEY is missing.*openssl rand -hex 32/);
  const weak = run({ A2A_RELAY_KEY: 'secret123' });
  assert.strictEqual(weak.status, 1);
  assert.match(weak.stderr, /not usable/);
  assert.ok(!weak.stderr.includes('secret123'));
  const port = await freePort();
  assert.strictEqual(run({ A2A_RELAY_PORT: String(port) }, ['--check']).status, 1);
  const proc = spawn(process.execPath, [path.join(ROOT, 'src', 'relay-server.js')], { env: { ...process.env, A2A_RELAY_KEY: KEY, A2A_RELAY_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => proc.kill('SIGKILL'));
  let output = '';
  for (const stream of [proc.stdout, proc.stderr]) stream.on('data', (chunk) => (output += chunk));
  await waitFor(() => output.includes(`waits on port ${port}`), 'the start');
  assert.strictEqual(run({ A2A_RELAY_PORT: String(port) }, ['--check']).status, 0);
  const second = run({ A2A_RELAY_KEY: KEY, A2A_RELAY_PORT: String(port) });
  assert.strictEqual(second.status, 1);
  assert.match(second.stderr, /used by another program/);
  assert.ok(!output.includes(KEY));
  proc.kill('SIGTERM');
  await waitFor(() => proc.exitCode !== null || proc.signalCode !== null, 'the end');
  if (!IS_WIN) assert.strictEqual(proc.exitCode, 0);
});

const openssl = !IS_WIN && spawnSync('openssl', ['version']).status === 0;

test('over HTTPS: an unknown certificate is refused before the key is sent, a trusted one works', { skip: !openssl }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-relay-cert-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const [keyFile, certFile] = [path.join(dir, 'key.pem'), path.join(dir, 'cert.pem')];
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyFile, '-out', certFile, '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], { encoding: 'utf-8' });
  assert.strictEqual(made.status, 0, made.stderr);
  const relay = await startRelay();
  let seenKeys = 0;
  const front = https.createServer({ key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) }, (req, res) => {
    req.pipe(http.request({ host: '127.0.0.1', port: relay.port, method: req.method, path: req.url, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    }));
  });
  front.on('upgrade', (req, socket) => {
    if (req.headers.authorization) seenKeys++;
    const back = net.connect(relay.port, '127.0.0.1', () => {
      back.write(`GET ${req.url} HTTP/1.1\r\n${Object.entries(req.headers).map(([name, value]) => `${name}: ${value}\r\n`).join('')}\r\n`);
      socket.pipe(back).pipe(socket);
    });
    for (const one of [socket, back]) one.on('error', () => {});
  });
  front.on('tlsClientError', () => {});
  const base = `https://localhost:${await listenUntilTheEnd(front)}`;
  const port = await answering('tls', 'private');
  const careful = await startClient(0, { port, instance: 'tls', base, hostname: 'localhost' });
  const refused = await waitFor(() => careful.seen.find((entry) => entry.lastError), 'the refusal');
  assert.match(refused.lastError, /no valid certificate/);
  assert.strictEqual(seenKeys, 0);
  careful.proc.kill('SIGKILL');
  const trusting = await startClient(0, { port, instance: 'tls', base, hostname: 'localhost', env: { NODE_EXTRA_CA_CERTS: certFile } });
  await trusting.until('online');
  assert.strictEqual((await visit(relay.port, 'GET', '/x')).text, 'private');
  assert.strictEqual(seenKeys, 1);
});
