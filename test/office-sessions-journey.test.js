const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { findBrowser, openBrowser, removeFolder, sleep } = require('./browser-driver');
const { buildMarketData } = require('../scripts/build-market');

const ROOT = path.join(__dirname, '..');
const MARKET_DIR = path.join(ROOT, 'plugins');
const TOKEN = 'q'.repeat(64);
const OTHER_TOKEN = 'z'.repeat(64);
const missing = !fs.existsSync(path.join(ROOT, 'panel', 'dist', 'index.html')) ? 'the panel is not built (npm run build:panel)'
  : typeof WebSocket === 'undefined' ? 'needs Node 22'
    : !findBrowser() ? 'no Chrome, Chromium or Edge on this computer' : false;
if (missing && process.env.A2A_REQUIRE_BROWSER) throw new Error(`The browser tests must run here, but ${missing}`);
const windows = process.platform === 'win32';
const options = { skip: missing, timeout: 30000 };
const sessionOptions = { skip: missing || (windows && 'terminal sessions need macOS or Linux'), timeout: 30000 };

const box = fs.realpathSync(fs.mkdtempSync(path.join(windows ? require('node:os').tmpdir() : '/tmp', 'a2a-office-sessions-')));
const home = path.join(box, 'home');
const logs = path.join(box, 'logs');
const data = path.join(box, 'data');
const workspace = path.join(box, 'coffee-shop');
const otherShop = path.join(box, 'paint-shop');
const sessionsDir = path.join(box, 'sessions');
const tokenFile = path.join(data, 'token');
const otherTokenFile = path.join(box, 'other-token');
const market = { broken: false };
let base;
let env;
let server;
let browser;
let page;
const pages = [];

const listen = (target) => new Promise((resolve) => target.listen(0, '127.0.0.1', () => resolve(target.address().port)));

async function freePort() {
  for (;;) {
    const probe = net.createServer();
    const port = await listen(probe);
    await new Promise((resolve) => probe.close(resolve));
    if (port !== 5188) return port;
  }
}

function hostSocket() {
  const real = fs.realpathSync(sessionsDir);
  const direct = path.join(real, 'host.sock');
  if (windows || Buffer.byteLength(direct) <= 100) return direct;
  const hash = crypto.createHash('sha256').update(real).digest('hex').slice(0, 24);
  return path.join('/tmp', `a2a-panel-${process.getuid()}`, `${hash}.sock`);
}

function hostCall(method, params = {}) {
  return new Promise((resolve) => {
    let sock;
    try {
      sock = hostSocket();
    } catch (err) {
      resolve(null);
      return;
    }
    const socket = net.connect(sock);
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(null);
    }, 1500);
    const finish = (value) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    socket.once('error', () => finish(null));
    socket.once('connect', () => {
      socket.setEncoding('utf8');
      let pending = '';
      socket.on('data', (chunk) => {
        pending += chunk;
        const line = pending.split('\n').find(Boolean);
        if (!line) return;
        try {
          finish(JSON.parse(line));
        } catch (err) {
          finish(null);
        }
      });
      socket.write(`${JSON.stringify({ id: 1, method, params })}\n`);
    });
  });
}

async function stopHost() {
  const hello = await hostCall('hello');
  const pid = hello && hello.result && hello.result.pid;
  await hostCall('shutdown', { force: true });
  if (!pid) return;
  for (const end = Date.now() + 3000; Date.now() < end; await sleep(40)) {
    try {
      process.kill(pid, 0);
    } catch (err) {
      return;
    }
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch (err) {}
}

function killGroup(pid) {
  const pgid = Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).trim());
  const command = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
  if (!Number.isInteger(pgid) || pgid < 2 || pgid === process.pid || /server\.js|session host/.test(command)) {
    throw new Error('refusing to kill that process group');
  }
  process.kill(-pgid, 'SIGKILL');
  return pgid;
}

async function sessionPid(id) {
  const file = path.join(sessionsDir, 'sessions.json');
  for (const end = Date.now() + 8000; Date.now() < end; await sleep(40)) {
    try {
      const found = JSON.parse(fs.readFileSync(file, 'utf8')).find((item) => item.id === id);
      if (found && found.pid > 1) return found.pid;
    } catch (err) {}
  }
  throw new Error('the session program did not report a process id');
}

async function startServer() {
  server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env, stdio: 'ignore' });
  for (const end = Date.now() + 20000; !(await fetch(`${base}/health`).then((answer) => answer.ok, () => false));) {
    if (Date.now() > end) throw new Error('the server did not start');
    await sleep(50);
  }
}

async function stopServer() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const gone = new Promise((resolve) => server.once('exit', resolve));
  server.kill();
  await gone;
}

async function ask(method, url, body, token = TOKEN) {
  const answer = await fetch(`${base}${url}`, {
    method,
    headers: { 'X-A2A-Token': token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await answer.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (err) {
    data = { error: text.slice(0, 200) };
  }
  return { status: answer.status, data };
}

async function panel(method, url, body) {
  const answer = await ask(method, url, body);
  assert.ok(answer.status >= 200 && answer.status < 300, `${method} ${url}: ${answer.status} ${answer.data && answer.data.error || ''}`);
  return answer.data;
}

async function startSession(name, folder = workspace) {
  const { session } = await panel('POST', '/api/sessions', { name, kind: 'shell', workspace: folder });
  return session;
}

async function stopSession(id) {
  await panel('POST', `/api/sessions/${id}/stop`, {});
}

async function createApproval(title) {
  const { approval } = await panel('POST', '/api/approvals', { title, details: 'Check the oven before anyone starts.', from: 'The baker' });
  return approval;
}

function pullExpiry(ms) {
  const file = path.join(data, 'approvals.json');
  const records = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const record of records) if (record.state === 'pending') record.expiresAt = new Date(Date.now() + ms).toISOString();
  fs.writeFileSync(file, `${JSON.stringify(records, null, 2)}\n`);
}

async function frameUntil(opened, what, expression, timeoutMs = 15000) {
  let last;
  for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(40)) {
    last = await opened.inFrame(expression).catch((err) => err.message);
    if (last === true) return;
  }
  const shown = await opened.inFrame(`[document.getElementById('hud').innerText, document.getElementById('feed').innerText, document.getElementById('empty').hidden, document.getElementById('cardTitle').textContent]`).catch(() => last);
  throw new Error(`waited for ${what}, the office shows: ${JSON.stringify(shown)}`);
}

const personHere = (id) => `people.has('session:${id}') && people.get('session:${id}').settled === true`;
const needYou = (count) => `document.getElementById('hud').textContent.includes('${count} ${count === 1 ? 'needs' : 'need'} you')`;
const working = (count) => `document.getElementById('hud').textContent.includes('${count} working')`;

async function ready(opened) {
  await opened.until('the office', `!!document.querySelector('iframe.plugin-iframe-ready')`, 15000);
}

async function openOffice() {
  const opened = await browser.openPage(`${base}/dashboard/#plugins/agent-office`, { width: 1280, height: 860, phone: false, privateWindow: false });
  pages.push(opened);
  page = opened;
  await opened.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await ready(opened);
  await frameUntil(opened, 'the first data and picture', 'started && currentView !== null');
  await frameUntil(opened, 'less motion', 'reduced === true');
  return opened;
}

async function clickInFrame(opened, at) {
  const frame = await opened.run(`(() => { const { left, top } = document.querySelector('iframe').getBoundingClientRect(); return { left, top }; })()`);
  await opened.tapAt({ x: frame.left + at.x, y: frame.top + at.y });
}

async function clickPerson(opened, id) {
  await frameUntil(opened, 'the person', personHere(id));
  const at = await opened.inFrame(`(() => { const person = people.get('session:${id}'); return { x: ((person.x - Math.round(cam.x - scene.width / 2)) * scale) / dpr, y: ((person.y - 14 - Math.round(cam.y - scene.height / 2)) * scale) / dpr }; })()`);
  await clickInFrame(opened, at);
}

async function clickDesk(opened) {
  await opened.inFrame(`(() => { cam.free = false; const lobby = cellOf(0); cam.toX = lobby.x + 90; cam.toY = lobby.y - 20; return true; })()`);
  await frameUntil(opened, 'the desk in view', 'Math.abs(cam.x - cam.toX) < 1 && Math.abs(cam.y - cam.toY) < 1');
  const at = await opened.inFrame(`(() => { const lobby = cellOf(0); return { x: ((lobby.x + 86 - Math.round(cam.x - scene.width / 2)) * scale) / dpr, y: ((-26 - Math.round(cam.y - scene.height / 2)) * scale) / dpr }; })()`);
  await clickInFrame(opened, at);
}

async function answerStop(opened, choice) {
  await opened.tap('Stop');
  await opened.until('the stop question', `document.body.innerText.includes('Stop this session?')`);
  await pressButton(opened, '.ant-popconfirm-buttons button', choice);
  await opened.until('the question is gone', `!document.body.innerText.includes('Stop this session?')`);
}

async function pressButton(opened, selector, text = '') {
  const find = `[...document.querySelectorAll(${JSON.stringify(selector)})].find((item) => item.textContent.includes(${JSON.stringify(text)}) && !item.disabled)`;
  await opened.until(`the button ${text || selector}`, `!!${find}`);
  let last = null;
  for (const end = Date.now() + 5000; Date.now() < end; await sleep(60)) {
    const at = await opened.run(`(() => { const button = ${find}; button.scrollIntoView({ block: 'nearest' }); const { left, top, width, height } = button.getBoundingClientRect(); return { x: Math.round(left + width / 2), y: Math.round(top + height / 2) }; })()`);
    if (last && last.x === at.x && last.y === at.y) return opened.tapAt(at);
    last = at;
  }
  throw new Error(`the button ${text || selector} never stopped moving`);
}

async function keepVisible(opened) {
  await opened.run(`(() => {
    Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => false });
    Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    return true;
  })()`);
}

const deskLetter = (opened) => opened.inFrame(`(() => {
  const lobby = cellOf(0);
  const x = Math.round((currentView.toX(lobby.x) + 99) * scale);
  const y = Math.round((currentView.toY(lobby.y) - 39) * scale);
  const { data } = screen.getImageData(x - 2, y - 2, 5, 5);
  let paper = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i] > 245 && data[i + 1] > 235 && data[i + 2] > 220 && data[i + 2] < 248) paper += 1;
  return paper > 0;
})()`);

const middleOf = (opened, id) => opened.inFrame(`(() => { const { left, top, width, height } = document.getElementById('${id}').getBoundingClientRect(); return { x: left + width / 2, y: top + height / 2 }; })()`);

async function backToOffice(opened) {
  await opened.run(`location.hash = '#plugins/agent-office'`);
  await ready(opened);
  await frameUntil(opened, 'the office after Back', 'started && currentView !== null');
}

async function cleanSessions() {
  const listed = await ask('GET', '/api/sessions');
  if (listed.status !== 200 || !listed.data || !Array.isArray(listed.data.sessions)) return;
  for (const item of listed.data.sessions) {
    if (item.state !== 'stopped') await ask('POST', `/api/sessions/${item.id}/stop`, {}).catch(() => {});
  }
  const again = await ask('GET', '/api/sessions');
  for (const item of (again.data && again.data.sessions) || []) await ask('DELETE', `/api/sessions/${item.id}`).catch(() => {});
}

before(async () => {
  if (missing) return;
  for (const folder of [home, logs, data, workspace, otherShop, sessionsDir]) fs.mkdirSync(folder);
  fs.writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
  fs.writeFileSync(otherTokenFile, `${OTHER_TOKEN}\n`, { mode: 0o600 });
  market.server = http.createServer((req, res) => {
    if (req.url === '/market.json') return res.end(JSON.stringify(buildMarketData(MARKET_DIR)));
    if (market.broken || req.url !== '/agent-office/index.html') {
      res.statusCode = 500;
      return res.end('broken');
    }
    return res.end(fs.readFileSync(path.join(MARKET_DIR, 'agent-office', 'index.html')));
  });
  const marketPort = await listen(market.server);
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const own = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('A2A_') && !key.startsWith('FAKE_')));
  env = {
    ...own,
    HOME: home,
    USERPROFILE: home,
    A2A_REAL_HOME: home,
    A2A_HOME: data,
    A2A_LOGS_DIR: logs,
    A2A_PORT: String(port),
    A2A_UPDATE_CHECK: '0',
    A2A_KEEP_SIGN_INS: '0',
    A2A_LOG_RETENTION_DAYS: '0',
    A2A_PLUGIN_MARKET: `http://127.0.0.1:${marketPort}/market.json`,
    A2A_TEST_NODE: process.execPath,
    A2A_SESSIONS_DIR: fs.realpathSync(sessionsDir),
    A2A_TOKEN_FILE: tokenFile,
    A2A_SESSION_IDLE_EXIT_MS: '60000',
    SHELL: '/bin/sh'
  };
  await startServer();
  browser = await openBrowser();
});

beforeEach(async () => {
  if (missing) return;
  market.broken = false;
  await panel('POST', '/api/plugins/agent-office/install');
});

afterEach(async () => {
  if (missing) return;
  for (const opened of pages) await opened.close().catch(() => {});
  pages.length = 0;
  page = null;
  await cleanSessions().catch(() => {});
  await stopServer();
  await stopHost();
  env.A2A_TOKEN_FILE = tokenFile;
  fs.rmSync(path.join(data, 'approvals.json'), { force: true });
  fs.rmSync(sessionsDir, { recursive: true, force: true });
  fs.mkdirSync(sessionsDir);
  const outside = hostSocket();
  if (!outside.startsWith(sessionsDir)) fs.rmSync(outside, { force: true });
  await startServer();
});

after(async () => {
  try {
    if (browser) await browser.close();
  } finally {
    await stopServer();
    await stopHost();
    market.server?.close();
  }
  await removeFolder(box);
});

test('a missing folder does not add a person, a session starts and a person appears, and the user stopping it makes the person leave', sessionOptions, async () => {
  const opened = await openOffice();
  await frameUntil(opened, 'an empty office', 'people.size === 0');
  const refused = await ask('POST', '/api/sessions', { name: 'nowhere', kind: 'shell', workspace: path.join(box, 'missing-shop') });
  assert.ok(refused.status >= 400, `a missing folder was accepted: ${refused.status}`);
  await sleep(200);
  await frameUntil(opened, 'still empty', 'people.size === 0');
  const session = await startSession('menu terminal');
  await frameUntil(opened, 'the person', personHere(session.id));
  await frameUntil(opened, 'the arrival', `document.getElementById('feed').textContent.includes('Shell starts in coffee-shop')`);
  await clickPerson(opened, session.id);
  await frameUntil(opened, 'the card', `!document.getElementById('card').hidden && document.getElementById('cardTitle').textContent === 'menu terminal'`);
  await clickInFrame(opened, await middleOf(opened, 'cardOpen'));
  await opened.until('the session in the panel', `location.hash === '#sessions' && [...document.querySelectorAll('h5')].some((item) => item.textContent === 'menu terminal')`);
  await answerStop(opened, 'Stop');
  await opened.until('the stopped session', `!!document.querySelector('button[aria-label="Resume session"]')`);
  await backToOffice(opened);
  await frameUntil(opened, 'nobody left', `people.size === 0 && ${working(0)} && !document.getElementById('empty').hidden`);
  assert.deepStrictEqual(opened.errors, []);
});

test('the session program crashes: the office says so and nobody is left working', sessionOptions, async () => {
  const opened = await openOffice();
  const session = await startSession('oven watch');
  await frameUntil(opened, 'the person', personHere(session.id));
  await panel('POST', `/api/sessions/${session.id}/send`, { text: 'printf "\\033]7501;state=working\\007"' });
  await frameUntil(opened, 'one person working', working(1));
  killGroup(await sessionPid(session.id));
  await frameUntil(opened, 'nobody working', `${working(0)} && !people.has('session:${session.id}') && !document.getElementById('empty').hidden`, 8000);
  assert.ok(await opened.inFrame(`document.getElementById('feed').textContent.includes('Shell session ended in coffee-shop')`));
  let saved;
  for (const end = Date.now() + 8000; Date.now() < end; await sleep(40)) {
    const ended = await ask('GET', '/api/sessions');
    saved = ended.data.sessions.find((item) => item.id === session.id);
    if (saved && saved.state === 'stopped' && /ended|exit/i.test(saved.message || '')) break;
  }
  assert.match(saved && saved.message || '', /ended|exit/i, 'the session host did not record the crash');
  assert.doesNotMatch(saved.message || '', /Stopped by you/);
  assert.deepStrictEqual(opened.errors, []);
});

test('a session is renamed and deleted while its card is open: the card updates or closes, and a bad rename or a live delete does not break the page', sessionOptions, async () => {
  const opened = await openOffice();
  const session = await startSession('menu terminal');
  await frameUntil(opened, 'the person', personHere(session.id));
  await clickPerson(opened, session.id);
  await frameUntil(opened, 'the card', `!document.getElementById('card').hidden && document.getElementById('cardTitle').textContent === 'menu terminal'`);
  const blank = await ask('PATCH', `/api/sessions/${session.id}`, { name: '   ' });
  assert.ok(blank.status >= 400);
  await sleep(300);
  await frameUntil(opened, 'the old card', `!document.getElementById('card').hidden && document.getElementById('cardTitle').textContent === 'menu terminal'`);
  await panel('PATCH', `/api/sessions/${session.id}`, { name: 'evening menu' });
  await frameUntil(opened, 'the new name', `!document.getElementById('card').hidden && document.getElementById('cardTitle').textContent === 'evening menu'`);
  const live = await ask('DELETE', `/api/sessions/${session.id}`);
  assert.strictEqual(live.status, 409);
  await frameUntil(opened, 'the card still open', `!document.getElementById('card').hidden && people.has('session:${session.id}')`);
  await stopSession(session.id);
  await frameUntil(opened, 'the card closed', `document.getElementById('card').hidden && !people.has('session:${session.id}')`);
  await panel('DELETE', `/api/sessions/${session.id}`);
  await frameUntil(opened, 'nobody left', 'people.size === 0');
  assert.deepStrictEqual(opened.errors, []);
});

test('a click opens exactly this session, cancelling the stop keeps the person, and Back leads to a working office', sessionOptions, async () => {
  const opened = await openOffice();
  const other = await startSession('paint terminal', otherShop);
  const session = await startSession('menu terminal');
  await frameUntil(opened, 'both people', `${personHere(session.id)} && ${personHere(other.id)}`);
  await clickPerson(opened, session.id);
  await frameUntil(opened, 'this card', `document.getElementById('cardTitle').textContent === 'menu terminal'`);
  await clickInFrame(opened, await middleOf(opened, 'cardOpen'));
  await opened.until('exactly this session', `location.hash === '#sessions' && [...document.querySelectorAll('h5')].some((item) => item.textContent === 'menu terminal') && ![...document.querySelectorAll('h5')].some((item) => item.textContent === 'paint terminal') && document.querySelector('[aria-pressed="true"]')?.innerText.includes('menu terminal') === true`);
  assert.ok(!(await opened.run(`document.querySelector('h5')?.textContent || ''`)).includes('paint terminal'));
  await answerStop(opened, 'Cancel');
  const still = await panel('GET', '/api/sessions');
  assert.notStrictEqual(still.sessions.find((item) => item.id === session.id).state, 'stopped');
  await backToOffice(opened);
  await frameUntil(opened, 'both people still here', `${personHere(session.id)} && ${personHere(other.id)} && ${working(0)}`);
  assert.deepStrictEqual(opened.errors, []);
});

test('an approval arrives, need you counts it, the front desk shows it, and approving brings the count down', options, async () => {
  const opened = await openOffice();
  await frameUntil(opened, 'nobody needs you', needYou(0));
  assert.strictEqual(await deskLetter(opened), false);
  const approval = await createApproval('Bake the new menu?');
  await frameUntil(opened, 'one needs you', needYou(1));
  for (const end = Date.now() + 5000; !(await deskLetter(opened)); await sleep(40)) assert.ok(Date.now() < end, 'the front desk shows no letter');
  const tasksBefore = await panel('GET', '/api/tasks');
  await panel('POST', `/api/approvals/${approval.id}/decision`, { decision: 'approve', fingerprint: approval.fingerprint });
  await frameUntil(opened, 'nobody needs you', needYou(0));
  const tasksAfter = await panel('GET', '/api/tasks');
  assert.deepStrictEqual(tasksAfter.tasks.map((item) => item.id), tasksBefore.tasks.map((item) => item.id));
  assert.deepStrictEqual(opened.errors, []);
});

test('rejecting an approval brings the count down and nothing starts, a wrong decision leaves it, and it expires', options, async () => {
  const opened = await openOffice();
  const approval = await createApproval('Start the night shift?');
  await frameUntil(opened, 'one needs you', needYou(1));
  const wrong = await ask('POST', `/api/approvals/${approval.id}/decision`, { decision: 'approve', fingerprint: '0'.repeat(32) });
  assert.strictEqual(wrong.status, 409);
  await frameUntil(opened, 'still waiting', needYou(1));
  const unknown = await ask('POST', '/api/approvals/ap_0000000000000000/decision', { decision: 'reject', fingerprint: '0'.repeat(32) });
  assert.strictEqual(unknown.status, 404);
  await frameUntil(opened, 'still waiting after a missing id', needYou(1));
  const tasksBefore = await panel('GET', '/api/tasks');
  await panel('POST', `/api/approvals/${approval.id}/decision`, { decision: 'reject', fingerprint: approval.fingerprint });
  await frameUntil(opened, 'nobody needs you', needYou(0));
  const tasksAfter = await panel('GET', '/api/tasks');
  assert.deepStrictEqual(tasksAfter.tasks.map((item) => item.id), tasksBefore.tasks.map((item) => item.id));
  const sessions = await ask('GET', '/api/sessions');
  assert.strictEqual(((sessions.data && sessions.data.sessions) || []).filter((item) => item.state !== 'stopped').length, 0);
  const expiring = await createApproval('Leave the lights on?');
  await frameUntil(opened, 'the expiring request', needYou(1));
  await stopServer();
  pullExpiry(8000);
  await startServer();
  await frameUntil(opened, 'the request after the restart', needYou(1), 10000);
  await frameUntil(opened, 'the request expired', needYou(0), 12000);
  const left = await panel('GET', '/api/approvals');
  assert.ok(!left.pending.some((item) => item.id === expiring.id));
  assert.deepStrictEqual(opened.errors, []);
});

test('the front desk opens the approvals of the panel, and a click when nothing waits does not open them', options, async () => {
  const opened = await openOffice();
  await frameUntil(opened, 'nobody needs you', needYou(0));
  await clickDesk(opened);
  await sleep(400);
  assert.strictEqual(await opened.run(`!!document.querySelector('.ant-drawer')`), false);
  const approval = await createApproval('Check the front door?');
  await frameUntil(opened, 'one needs you', needYou(1));
  await clickDesk(opened);
  await opened.until('the approvals', `document.querySelector('.ant-drawer')?.innerText.includes('Check the front door?') === true && document.querySelector('.ant-drawer')?.innerText.includes('Approvals') === true`);
  assert.ok(!(await opened.run(`document.querySelector('.ant-drawer').innerText`)).includes('Bake the new menu'));
  assert.deepStrictEqual(opened.errors, []);
});

test('two windows show the same office, and a rejection in one is seen in the other', options, async () => {
  const first = await openOffice();
  const second = await openOffice();
  await keepVisible(first);
  await keepVisible(second);
  await frameUntil(first, 'the first office is quiet', needYou(0));
  await frameUntil(second, 'the second office is quiet', needYou(0));
  const approval = await createApproval('Close the shop?');
  await frameUntil(first, 'the first office counts it', needYou(1));
  await frameUntil(second, 'the second office counts it', needYou(1));
  await first.send('Page.bringToFront');
  await pressButton(first, 'button[aria-label^="Approvals"]');
  await first.until('the request', `document.querySelector('.ant-drawer')?.innerText.includes('Close the shop?') === true`);
  await pressButton(first, '.ant-drawer button', 'Reject');
  await frameUntil(first, 'the first office is clear', needYou(0));
  await frameUntil(second, 'the second office is clear', needYou(0));
  const left = await panel('GET', '/api/approvals');
  assert.ok(!left.pending.some((item) => item.id === approval.id));
  assert.deepStrictEqual(first.errors, []);
  assert.deepStrictEqual(second.errors, []);
});

test('the panel gets a new access token while the office is open: the office stays up to date and a refused action says why', options, async () => {
  const opened = await openOffice();
  await opened.inFrame('window.sameOffice = true');
  await stopServer();
  env.A2A_TOKEN_FILE = otherTokenFile;
  await startServer();
  const { status, data: created } = await ask('POST', '/api/approvals', { title: 'Open the shop?', details: 'New token', from: 'The baker' }, OTHER_TOKEN);
  assert.ok(status < 300, JSON.stringify(created));
  await frameUntil(opened, 'the new request', needYou(1));
  assert.strictEqual(await opened.inFrame('window.sameOffice'), true);
  await pressButton(opened, 'button[aria-label^="Approvals"]');
  await opened.until('the request', `document.querySelector('.ant-drawer')?.innerText.includes('Open the shop?') === true`);
  await pressButton(opened, '.ant-drawer button', 'Reject');
  await opened.until('the reason', `document.body.innerText.includes('Missing or invalid token')`);
  await frameUntil(opened, 'the request still waiting', needYou(1));
  assert.deepStrictEqual(opened.errors, []);
});
