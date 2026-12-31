const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { cannot, findBrowser, noBrowser, openBrowser, removeFolder, sleep } = require('./browser-driver');
const { buildMarketData } = require('../scripts/build-market');

const ROOT = path.join(__dirname, '..');
const MARKET_DIR = path.join(ROOT, 'plugins');
const TOKEN = 'q'.repeat(64);
const missing = !fs.existsSync(path.join(ROOT, 'panel', 'dist', 'index.html')) ? 'the panel is not built (npm run build:panel)'
  : typeof WebSocket === 'undefined' ? 'needs Node 22'
    : noBrowser();
if (missing && process.env.A2A_REQUIRE_BROWSER) throw new Error(`The browser tests must run here, but ${missing}`);
const options = { skip: missing, timeout: 90000 };

const box = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-office-journey-'));
const home = path.join(box, 'home');
const logs = path.join(box, 'logs');
const workspace = path.join(box, 'coffee-shop');
const market = { broken: false };
const officeMarket = () => {
  const { plugins, ...list } = buildMarketData(MARKET_DIR);
  return { ...list, plugins: plugins.filter(({ id }) => id === 'agent-office') };
};
let base;
let env;
let server;
let browser;
let page;

const listen = (target) => new Promise((resolve) => target.listen(0, '127.0.0.1', () => resolve(target.address().port)));

async function freePort() {
  const probe = net.createServer();
  const port = await listen(probe);
  await new Promise((resolve) => probe.close(resolve));
  return port;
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

async function panel(method, url, body) {
  const answer = await fetch(`${base}${url}`, { method, headers: { 'X-A2A-Token': TOKEN, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  assert.ok(answer.ok, `${method} ${url}: ${answer.status}`);
  return answer.json();
}

async function startTask(prompt, role = 'web-engineer', agent = 'keeps-working') {
  fs.writeFileSync(path.join(home, '.agy-mode'), agent);
  const { taskId } = await panel('POST', '/api/tasks', { role, prompt, workspace, account: 'agy' });
  return taskId;
}

function crash(pid) {
  if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/T', '/F']);
  else process.kill(-pid, 'SIGKILL');
}

const cancelTask = (id) => panel('POST', `/api/tasks/${id}/cancel`);

async function inOffice(what, expression, timeoutMs = 15000) {
  let last;
  for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(40)) {
    last = await page.inFrame(expression).catch((err) => err.message);
    if (last === true) return;
  }
  throw new Error(`waited for ${what}, the office shows: ${JSON.stringify(await page.inFrame(`[document.getElementById('hud').innerText, document.getElementById('feed').innerText]`).catch(() => last))}`);
}

const working = (count) => inOffice(`${count} working`, `document.getElementById('hud').textContent.includes('${count} working')`);
const says = (text) => inOffice(`"${text}"`, `document.getElementById('feed').textContent.includes(${JSON.stringify(text)})`);
const frames = () => page.run(`document.querySelectorAll('iframe').length`);
const ready = () => page.until('the office', `!!document.querySelector('iframe.plugin-iframe-ready')`, 15000);

async function openOffice(size = { width: 1280, height: 860 }) {
  page = await browser.openPage(`${base}/dashboard/#plugins/agent-office`, { ...size, phone: false, privateWindow: false });
  await ready();
  await inOffice('the first data', 'started');
}

async function clickPerson(id) {
  await inOffice('the person at the desk', `people.get('task:${id}')?.settled === true && Math.abs(cam.x - cam.toX) < 1 && Math.abs(cam.y - cam.toY) < 1`, 60000);
  const at = await page.inFrame(`(() => { const person = people.get('task:${id}'); return { x: ((person.x - Math.round(cam.x - scene.width / 2)) * scale) / dpr, y: ((person.y - 14 - Math.round(cam.y - scene.height / 2)) * scale) / dpr }; })()`);
  await clickInFrame(at);
}

async function clickInFrame({ x, y }) {
  const frame = await page.run(`(() => { const { left, top } = document.querySelector('iframe').getBoundingClientRect(); return { left, top }; })()`);
  await page.tapAt({ x: frame.left + x, y: frame.top + y });
}

const middleOf = (id) => page.inFrame(`(() => { const { left, top, width, height } = document.getElementById('${id}').getBoundingClientRect(); return { x: left + width / 2, y: top + height / 2 }; })()`);

before(async () => {
  if (missing) return;
  for (const folder of [home, logs, workspace, path.join(box, 'data')]) fs.mkdirSync(folder);
  fs.writeFileSync(path.join(box, 'data', 'token'), TOKEN);
  market.server = http.createServer((req, res) => {
    if (req.url === '/market.json') return res.end(JSON.stringify(officeMarket()));
    if (market.broken || req.url !== '/agent-office/index.html') { res.statusCode = 500; return res.end('broken'); }
    return res.end(fs.readFileSync(path.join(MARKET_DIR, 'agent-office', 'index.html')));
  });
  const marketPort = await listen(market.server);
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const own = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('A2A_') && !key.startsWith('FAKE_')));
  env = {
    ...own, HOME: home, USERPROFILE: home, A2A_REAL_HOME: home, A2A_HOME: path.join(box, 'data'), A2A_LOGS_DIR: logs, A2A_PORT: String(port), A2A_UPDATE_CHECK: '0', A2A_KEEP_SIGN_INS: '0', A2A_LOG_RETENTION_DAYS: '0',
    A2A_PLUGIN_MARKET: `http://127.0.0.1:${marketPort}/market.json`, A2A_TEST_NODE: process.execPath, AGY_BIN: path.join(__dirname, process.platform === 'win32' ? 'fake-agy.cmd' : 'fake-agy.sh')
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
  if (page) await page.close().catch(() => {});
  page = null;
  await stopServer();
  await startServer();
  for (const { id, status } of (await panel('GET', '/api/tasks')).tasks) if (status === 'running') await cancelTask(id).catch(() => {});
});

after(async () => {
  try {
    if (browser) await browser.close();
  } finally {
    await stopServer();
    market.server?.close();
  }
  await removeFolder(box);
});

test('a task that is cancelled: the office says that this person was stopped, and nobody works any more', options, async () => {
  await openOffice();
  await working(0);
  const id = await startTask('Bake the new menu page');
  await working(1);
  await says('Web engineer starts in coffee-shop');
  await cancelTask(id);
  await says('Web engineer was stopped in coffee-shop');
  await working(0);
  await inOffice('an empty office', 'people.size === 0', 60000);
  assert.deepStrictEqual(page.errors, []);
});

test('a task that fails: the office says so, and the person does not come back after Reload', options, async () => {
  await openOffice();
  await startTask('Fix the oven', 'bug-triager', 'failed');
  await says('Bug triager failed in coffee-shop');
  await working(0);
  await page.tap('Reload');
  await sleep(300);
  await ready();
  await inOffice('the data after Reload', 'started && people.size === 0');
  assert.deepStrictEqual(page.errors, []);
});

test('the program of an agent dies in the middle of the work: the office says that the task failed and the desk becomes empty', options, async () => {
  await openOffice();
  const id = await startTask('Bake the new menu page');
  await says('Web engineer starts in coffee-shop');
  crash(Number(fs.readFileSync(path.join(logs, `${id}.pid`), 'utf8')));
  await says('Web engineer failed in coffee-shop');
  await working(0);
  await inOffice('an empty office', 'people.size === 0', 60000);
  assert.deepStrictEqual(page.errors, []);
});

test('a click on a person opens exactly their task, cancelling it there empties the desk, and Back leads to a working office', options, async () => {
  await openOffice();
  await startTask('Paint the walls', 'code-reviewer');
  const id = await startTask('Bake the new menu page');
  await working(2);
  await clickPerson(id);
  await inOffice('the card', `!document.getElementById('card').hidden && document.getElementById('cardTitle').textContent === 'Bake the new menu page'`);
  await clickInFrame(await middleOf('cardOpen'));
  await page.until('the task in the panel', `document.querySelector('.ant-drawer')?.innerText.includes('Bake the new menu page') === true`);
  assert.ok(!(await page.run(`document.querySelector('.ant-drawer').innerText`)).includes('Paint the walls'));
  await page.tap('Cancel', '.ant-drawer');
  await page.tap('Cancel task', '.ant-popover');
  await page.until('the cancelled task', `document.querySelector('.ant-drawer')?.innerText.toLowerCase().includes('cancelled') === true`);
  await page.run(`location.hash = '#plugins/agent-office'`);
  await ready();
  await working(1);
  await inOffice('the empty desk', `!people.has('task:${id}')`, 60000);
  assert.deepStrictEqual(page.errors, []);
});

test('the panel server stops and starts again: the office stays on the screen and then shows new work', options, async () => {
  await openOffice();
  await page.inFrame('window.sameOffice = true');
  await stopServer();
  await sleep(1500);
  assert.strictEqual(await frames(), 1);
  const clockBefore = await page.inFrame('clock');
  await inOffice('people who still move', `clock > ${clockBefore} + 0.2`);
  await startServer();
  await startTask('Bake the new menu page');
  await working(1);
  assert.strictEqual(await page.inFrame('window.sameOffice'), true);
  assert.deepStrictEqual(page.errors, []);
});

test('the browser is offline for a while: afterwards the office gets the newest work without a reload', { ...options, skip: missing || cannot('be offline') }, async () => {
  await openOffice();
  await page.inFrame('window.sameOffice = true');
  await page.network({ offline: true });
  const id = await startTask('Bake the new menu page');
  await sleep(500);
  await cancelTask(id);
  await startTask('Paint the walls', 'code-reviewer');
  await page.network({ offline: false });
  await working(1);
  await says('Code reviewer starts in coffee-shop');
  assert.strictEqual(await page.inFrame('window.sameOffice'), true);
  assert.deepStrictEqual(page.errors, []);
});

test('the plugin is removed in another window: a clear message instead of a broken frame, and the way back works', options, async () => {
  await openOffice();
  await panel('DELETE', '/api/plugins/agent-office');
  await page.shows('Plugin not installed');
  assert.strictEqual(await frames(), 0);
  await page.tap('Back to Plugins');
  await page.shows('Agent Office');
  await page.shows('Install');
  assert.deepStrictEqual(page.errors, []);
});

test('an impatient user: ten quick reloads and ten times back and forth end in one working office', options, async () => {
  await openOffice();
  await startTask('Bake the new menu page');
  await page.run(`(async () => { for (let i = 0; i < 10; i++) { document.querySelector('button[aria-label="Reload"]').click(); await new Promise((resolve) => setTimeout(resolve, 15)); } })()`);
  await page.run(`(async () => { for (let i = 0; i < 10; i++) { location.hash = '#plugins'; await new Promise((resolve) => setTimeout(resolve, 15)); location.hash = '#plugins/agent-office'; await new Promise((resolve) => setTimeout(resolve, 15)); } })()`);
  await ready();
  assert.strictEqual(await frames(), 1);
  await working(1);
  await page.shows('Agent Office');
  assert.ok(!(await page.text()).includes('did not start'));
  assert.deepStrictEqual(page.errors, []);
});

test('light, dark and less motion are followed at once, without loading the office again', { ...options, skip: missing || cannot('change the motion setting') }, async () => {
  await openOffice();
  await page.inFrame('window.sameOffice = true');
  const theme = () => page.inFrame('document.documentElement.dataset.theme');
  const first = await theme();
  const other = first === 'dark' ? 'light' : 'dark';
  await page.run(`document.querySelector('button[aria-label="Switch to ${other} theme"]').click()`);
  await inOffice(`the ${other} office`, `document.documentElement.dataset.theme === '${other}'`);
  await page.run(`document.querySelector('button[aria-label="Switch to ${first} theme"]').click()`);
  await inOffice(`the ${first} office`, `document.documentElement.dataset.theme === '${first}'`);
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await inOffice('less motion', 'reduced === true');
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await inOffice('full motion', 'reduced === false');
  assert.strictEqual(await page.inFrame('window.sameOffice'), true);
  assert.deepStrictEqual(page.errors, []);
});

test('from desktop to phone size and back the same office stays and its picture is never empty', options, async () => {
  await openOffice();
  await startTask('Bake the new menu page');
  await working(1);
  await page.inFrame('window.sameOffice = true');
  for (const [width, height] of [[390, 844], [844, 390], [1280, 860]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await inOffice(`the picture at ${width} px`, `(() => {
      if (Math.abs(stage.width - stage.clientWidth * dpr) > 2 || !stage.width) return false;
      const { data } = screen.getImageData(0, 0, stage.width, stage.height);
      const colours = new Set();
      for (let at = 0; at < data.length; at += 4 * 211) { if (!data[at + 3]) return false; colours.add(data[at] * 65536 + data[at + 1] * 256 + data[at + 2]); }
      return colours.size > 20;
    })()`);
    assert.strictEqual(await frames(), 1);
  }
  assert.strictEqual(await page.inFrame('window.sameOffice'), true);
  assert.deepStrictEqual(page.errors, []);
});

test('the market fails during the installation: the user reads why, and Install works at the next try', options, async () => {
  await panel('DELETE', '/api/plugins/agent-office');
  market.broken = true;
  page = await browser.openPage(`${base}/dashboard/#plugins`, { width: 1280, height: 860, phone: false, privateWindow: false });
  await page.tap('Install');
  await page.until('the reason', `document.querySelector('.ant-message-error')?.innerText.trim().length > 10`);
  assert.deepStrictEqual((await panel('GET', '/api/plugins?installed=1')).installed, []);
  market.broken = false;
  await page.tap('Install');
  await page.tap('Open');
  await ready();
  await inOffice('the data', 'started');
  assert.deepStrictEqual(page.errors, []);
});

test('a slow press on Open right after the installation still opens the plugin', options, async () => {
  await panel('DELETE', '/api/plugins/agent-office');
  page = await browser.openPage(`${base}/dashboard/#plugins`, { width: 1280, height: 860, phone: false, privateWindow: false });
  await page.tap('Install');
  const at = await page.place('Open');
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'left', clickCount: 1 });
  await sleep(450);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, button: 'left', clickCount: 1 });
  await page.until('the page of the plugin', `location.hash === '#plugins/agent-office'`, 5000);
  await ready();
});

test('a message at the top blocks no button in the header', options, async () => {
  page = await browser.openPage(`${base}/dashboard/#settings`, { width: 1280, height: 860, phone: false });
  await page.tap('Copy setup text');
  await page.until('the message', `!!document.querySelector('.ant-message-notice')`);
  await page.run(`scrollTo({ top: 0, behavior: 'instant' })`);
  const button = `document.querySelector('header button[aria-label^="Switch to"]')`;
  const at = await page.until('the header', `(() => { const { left, top, width, height } = ${button}.getBoundingClientRect(); return top >= 0 && { x: left + width / 2, y: top + height / 2 }; })()`);
  const before = await page.run(`${button}.getAttribute('aria-label')`);
  await page.tapAt(at);
  await page.until('the other theme', `${button}.getAttribute('aria-label') !== ${JSON.stringify(before)}`, 1000);
  assert.strictEqual(await page.run(`!!document.querySelector('.ant-message-notice')`), true);
});

test('a browser test may ask thousands of questions and get very long answers', options, async () => {
  const asked = await browser.openPage('about:blank');
  try {
    const answers = await Promise.all(Array.from({ length: 4200 }, (_, index) => asked.run(`${index} + 1`)));
    assert.deepStrictEqual(answers, Array.from({ length: 4200 }, (_, index) => index + 1));
    for (const size of [100, 30000, 400000]) {
      const long = 'é'.repeat(size);
      assert.ok(await asked.run(`${JSON.stringify(long)} + '!'`) === `${long}!`, `${size} letters`);
    }
  } finally {
    await asked.close();
  }
});

test('the browser tests end at once even when the browser leaves another program behind', { ...options, skip: missing || cannot('be started by a script') || (process.platform === 'win32' && 'needs a shell script') }, async () => {
  const wrapper = path.join(box, 'browser.sh');
  fs.writeFileSync(wrapper, `#!/bin/sh\nsleep 40 >/dev/null </dev/null &\nexec "${findBrowser()}" "$@"\n`, { mode: 0o755 });
  const script = `require(${JSON.stringify(path.join(__dirname, 'browser-driver.js'))}).openBrowser().then((browser) => browser.close())`;
  const program = spawn(process.execPath, ['-e', script], { env: { ...process.env, A2A_TEST_BROWSER: wrapper }, stdio: 'ignore' });
  const startedAt = Date.now();
  const code = await new Promise((resolve) => program.once('exit', resolve));
  assert.strictEqual(code, 0);
  assert.ok(Date.now() - startedAt < 30000, `it took ${Date.now() - startedAt} ms`);
});
