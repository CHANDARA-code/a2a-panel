const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { noBrowser, openBrowser, removeFolder, sleep } = require('./browser-driver');
const { buildMarketData } = require('../scripts/build-market');

const ROOT = path.join(__dirname, '..');
const MARKET_DIR = path.join(ROOT, 'plugins');
const TOKEN = 'w'.repeat(64);
const GOOD_KEY = 'good-gateway-key-1234';
const GATEWAYS = [
  { id: 'omniroute', name: 'OmniRoute', claude: 'http://127.0.0.1:20128', codex: 'http://127.0.0.1:20128/v1' },
  { id: 'openrouter', name: 'OpenRouter' },
  { id: '9router', name: '9Router', claude: 'http://localhost:20128', codex: 'http://localhost:20128/v1' }
];
const missing = !fs.existsSync(path.join(ROOT, 'panel', 'dist', 'index.html')) ? 'the panel is not built (npm run build:panel)'
  : typeof WebSocket === 'undefined' ? 'needs Node 22' : noBrowser();
if (missing && process.env.A2A_REQUIRE_BROWSER) throw new Error(`The browser tests must run here, but ${missing}`);

const box = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-gateway-journey-'));
const workspace = path.join(box, 'tea-shop');
const cleanups = [];
let gateway;
let gatewayUrl;
let gatewayPort;
let pagesUrl;
let base;
let browser;

const listen = (server, port = 0) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', () => resolve(server.address().port));
});
const program = (name) => path.join(__dirname, `${name}${process.platform === 'win32' ? '.cmd' : '.sh'}`);
const headers = { 'X-A2A-Token': TOKEN, 'Content-Type': 'application/json' };
const call = async (method, url, body) => {
  const res = await fetch(`${base}${url}`, { method, headers, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const accountIds = async () => (await call('GET', '/api/accounts')).body.accounts.filter(({ apiKey }) => apiKey).map(({ id }) => id);

function startGateway(port) {
  const server = http.createServer((req, res) => {
    const key = (req.headers.authorization || '').replace(/^Bearer /, '');
    res.setHeader('Content-Type', 'application/json');
    if (key !== GOOD_KEY) res.statusCode = 401;
    res.end(JSON.stringify(key === GOOD_KEY ? { data: [{ id: 'auto' }, { id: 'cc/claude-sonnet' }] } : { error: { message: 'Invalid API key' } }));
  });
  gateway = server;
  return listen(server, port);
}

function stopGateway() {
  return new Promise((resolve) => {
    gateway.close(resolve);
    gateway.closeAllConnections();
  });
}

before(async () => {
  if (missing) return;
  fs.mkdirSync(workspace);
  gatewayPort = await startGateway(0);
  gatewayUrl = `http://127.0.0.1:${gatewayPort}`;
  cleanups.push(() => gateway.close());

  const market = http.createServer((req, res) => {
    if (req.url === '/market.json') return res.end(JSON.stringify(buildMarketData(MARKET_DIR)));
    const file = path.join(MARKET_DIR, req.url);
    if (!/^\/[a-z0-9-]+\/index\.html$/.test(req.url) || !fs.existsSync(file)) { res.statusCode = 404; return res.end(); }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.end(fs.readFileSync(file));
  });
  pagesUrl = `http://127.0.0.1:${await listen(market)}`;
  cleanups.push(() => market.close());

  const probe = net.createServer();
  const port = await listen(probe);
  await new Promise((resolve) => probe.close(resolve));
  const data = path.join(box, 'data');
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'token'), TOKEN);
  const own = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('A2A_')));
  const env = {
    ...own, HOME: box, USERPROFILE: box, A2A_REAL_HOME: box, A2A_HOME: data, A2A_LOGS_DIR: path.join(box, 'logs'), A2A_PORT: String(port),
    A2A_UPDATE_CHECK: '0', A2A_KEEP_SIGN_INS: '0', A2A_LOG_RETENTION_DAYS: '0', A2A_PLUGIN_MARKET: `${pagesUrl}/market.json`,
    AGY_BIN: program('fake-agy'), CLAUDE_BIN: program('fake-claude'), CODEX_BIN: program('fake-codex'), FAKE_CLAUDE_MODE: 'stream', FAKE_CODEX_MODE: 'stream'
  };
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env, stdio: 'ignore' });
  cleanups.push(() => server.kill());
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/health`)).ok) break;
    } catch (err) {}
    await sleep(100);
  }
  for (const { id } of GATEWAYS) assert.strictEqual((await call('POST', `/api/plugins/${id}/install`)).status, 200, id);
  browser = await openBrowser();
});

after(async () => {
  try {
    if (browser) await browser.close();
  } finally {
    for (const cleanup of cleanups.reverse()) cleanup();
  }
  await sleep(200);
  await removeFolder(box);
});

async function openPlugin(id, options = {}) {
  const page = await browser.openPage(`${base}/dashboard/#plugins/${id}`, { width: 1280, height: 900, phone: false, ...options });
  await page.until('the plugin', `document.querySelector('iframe.plugin-iframe-ready') !== null`);
  await insidePlugin(page, 'the accounts', `document.getElementById('status').textContent !== 'Checking your accounts…'`);
  return page;
}

async function insidePlugin(page, what, expression, timeoutMs = 10000) {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(30)) {
    const value = await page.inFrame(expression);
    if (value) return value;
  }
  throw new Error(`waited ${timeoutMs} ms for ${what}. The plugin shows:\n${String(await page.inFrame('document.body.innerText')).slice(0, 700)}`);
}

async function tapInPlugin(page, spot) {
  const frame = await page.run(`(() => { const { left, top } = document.querySelector('iframe.plugin-iframe').getBoundingClientRect(); return { left, top }; })()`);
  await page.inFrame(`window.clicks ??= (addEventListener('click', () => { window.clicks += 1; }, true), 0); window.clicks = 0; true`);
  for (let attempt = 1; attempt <= 10; attempt++) {
    await page.tapAt({ x: frame.left + spot.x, y: frame.top + spot.y });
    for (let i = 0; i < 10; i++) {
      if (await page.inFrame('window.clicks')) return attempt;
      await sleep(30);
    }
  }
  throw new Error('the plugin never received the click');
}

async function pressInPlugin(page, text) {
  const spot = await insidePlugin(page, `the button "${text}"`, `(() => {
    const button = [...document.querySelectorAll('button')].find((item) => item.textContent.trim() === ${JSON.stringify(text)});
    if (!button) return null;
    button.scrollIntoView({ block: 'center' });
    const { left, top, width, height } = button.getBoundingClientRect();
    return height ? { x: left + width / 2, y: top + height / 2 } : null;
  })()`);
  await tapInPlugin(page, spot);
}

const DIALOG = `[...document.querySelectorAll('[role="dialog"]')].find((item) => item.getBoundingClientRect().height > 0)`;
const field = (id) => `(${DIALOG})?.querySelector('#${id}')`;
const closed = (page) => page.until('the closed dialog', `!(${DIALOG})`);
const fill = async (page, id, value) => {
  await page.until(`the field ${id}`, `Boolean(${field(id)})`);
  await page.run(`(() => { const input = ${field(id)}; input.focus(); input.select(); })()`);
  await page.send('Input.insertText', { text: value });
};
const say = (page, message) => page.inFrame(`parent.postMessage(${JSON.stringify({ a2a: 1, type: 'open', ...message })}, '*')`);

async function openRaw(id, { width = 1100, height = 900 } = {}) {
  const page = await browser.openPage(`${pagesUrl}/${id}/index.html`, { width, height, phone: width < 600 });
  await page.until('the page', `document.readyState === 'complete' && typeof show === 'function'`);
  await page.run(`window.asked = []; addEventListener('message', ({ data }) => { if (data?.type === 'open') asked.push(data); });`);
  page.state = (data, { theme = 'light', reducedMotion = true } = {}) => page.run(`new Promise((resolve) => { postMessage(${JSON.stringify({ a2a: 1, type: 'state', theme, reducedMotion, data })}, '*'); setTimeout(resolve, 30); })`);
  page.press = async (text) => {
    await page.tap(text);
    await sleep(30);
  };
  return page;
}

const account = (fields = {}) => ({ id: 'omni-1', label: 'Work', service: 'omniroute', provider: 'claude', model: 'auto', state: 'signed-in', ...fields });
const task = (fields = {}) => ({ id: 'a2a_1', role: 'web-engineer', account: 'omni-1', provider: 'claude', project: 'tea-shop', status: 'running', startedAt: '2026-12-31T10:00:00.000Z', finishedAt: null, updatedAt: '2026-12-31T10:00:00.000Z', ...fields });

for (const { id, name } of GATEWAYS) {
  test(`${name}: the page guides from "nothing connected" to ready, and says what is wrong`, { skip: missing, timeout: 90000 }, async () => {
    const page = await openRaw(id);
    const status = () => page.run(`document.getElementById('status').textContent`);
    const open = () => page.run(`document.getElementById('setup').open`);

    assert.strictEqual(await status(), 'Checking your accounts…');
    await page.state({ tasks: [] });
    assert.strictEqual(await status(), 'Checking your accounts…');
    await page.state({ tasks: [], accounts: null });
    assert.strictEqual(await status(), 'Accounts not available');
    assert.strictEqual(await open(), false);

    await page.state({ tasks: [], accounts: [] });
    assert.strictEqual(await status(), 'Not connected yet');
    assert.strictEqual(await open(), true, 'the steps are open for a new user');

    await page.state({ tasks: [], accounts: [account({ state: 'signed-out' })] });
    assert.strictEqual(await status(), 'Needs a new key');
    await page.shows('Key does not work');
    await page.shows('use Change key');
    await page.state({ tasks: [], accounts: [account({ state: 'error' })] });
    assert.strictEqual(await status(), 'Needs a look');
    await page.shows(`${name} did not answer`);
    await page.state({ tasks: [], accounts: [account({ state: 'unknown' }), account({ id: 'b' }), account({ id: 'c' })] });
    assert.strictEqual(await status(), '2 accounts ready');
    assert.deepStrictEqual(page.errors, []);
    await page.close();
  });
}

test('the buttons ask the panel for exactly one thing each', { skip: missing, timeout: 90000 }, async () => {
  const page = await openRaw('omniroute');
  await page.state({ tasks: [task(), task({ id: 'a2a_2', account: 'someone-else' })], accounts: [account()] });
  await page.press('Connect Claude Code');
  await page.press('Connect Codex');
  await page.press('Manage accounts');
  await page.press('Give it a task');
  await page.press('Open');
  assert.deepStrictEqual((await page.run('asked')).map(({ what, id }) => [what, id ?? null]), [
    ['connect', 'omniroute'], ['connect', 'omniroute-codex'], ['accounts', null], ['new-task', 'omni-1'], ['task', 'a2a_1']
  ]);
  assert.strictEqual(await page.run(`document.querySelectorAll('#tasks li').length`), 1, 'only tasks of its own accounts');
  await page.close();
});

test('broken and hostile data shows as plain text or not at all', { skip: missing, timeout: 90000 }, async () => {
  const page = await openRaw('9router');
  const evil = '<img src=x onerror="window.hacked=1"><script>window.hacked=1</script>';
  for (const data of [null, 'text', 7, [], {}, { accounts: 'x', tasks: 5 }, { accounts: {}, tasks: null }, { accounts: [null, 1, 'a', [], {}, { id: 5 }], tasks: [null, {}, { id: 'a', account: {} }] }]) await page.state(data);
  assert.strictEqual(await page.run(`document.getElementById('status').textContent`), 'Not connected yet');

  await page.state({
    accounts: [account({ id: evil, label: evil, model: evil, provider: 'constructor', state: '__proto__' }), account({ id: 'plain', label: '   ', model: null, provider: 9, state: 'toString' })],
    tasks: [task({ account: evil, role: evil, project: evil, status: 'constructor', startedAt: 'not a date' }), task({ id: 'x', account: 'plain', role: null, project: 4, status: null, startedAt: null })]
  });
  await page.shows('onerror=');
  await page.shows('Not checked yet');
  await page.shows('default model');
  assert.deepStrictEqual(await page.run(`[document.querySelectorAll('main img, main script').length, window.hacked ?? null, document.body.innerText.includes('Invalid Date'), document.body.innerText.includes('undefined')]`), [0, null, false, false]);

  await page.state({ accounts: Array.from({ length: 300 }, (_, n) => account({ id: `a${n}`, label: `Account ${n} ${'x'.repeat(70)}` })), tasks: Array.from({ length: 100 }, (_, n) => task({ id: `t${n}`, account: 'a1' })) });
  assert.deepStrictEqual(await page.run(`[document.querySelectorAll('#accounts li').length, document.querySelectorAll('#tasks li').length, document.querySelector('#numbers strong').textContent]`), [300, 5, '100']);
  await page.run(`postMessage({ a2a: 2, type: 'state', data: { accounts: [] } }, '*'); postMessage('noise', '*'); postMessage(null, '*');`);
  await sleep(60);
  assert.strictEqual(await page.run(`document.querySelectorAll('#accounts li').length`), 300);
  assert.deepStrictEqual(page.errors, []);
  await page.close();
});

test('the keyboard place survives updates, and moves to the heading when its row is gone', { skip: missing, timeout: 90000 }, async () => {
  const page = await openRaw('omniroute');
  const focused = () => page.run(`document.activeElement.dataset.key || document.activeElement.id`);
  await page.state({ tasks: [task()], accounts: [account(), account({ id: 'omni-2', label: 'Home' })] });
  await page.run(`document.querySelector('[data-key="task omni-2"]').focus()`);
  await page.state({ tasks: [task()], accounts: [account({ state: 'error' }), account({ id: 'omni-2', label: 'Home', state: 'error' })] });
  assert.strictEqual(await focused(), 'task omni-2');
  await page.state({ tasks: [task()], accounts: [account()] });
  assert.strictEqual(await focused(), 'accounts-title');
  await page.run(`document.querySelector('[data-key="open a2a_1"]').focus()`);
  await page.state({ tasks: [], accounts: [account()] });
  assert.strictEqual(await focused(), 'accounts-title');
  assert.strictEqual(await page.run(`document.getElementById('work').hidden`), true);

  await page.run(`document.getElementById('setup').open = true; document.querySelector('code.command').focus()`);
  await page.run(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
  assert.match(await page.run('getSelection().toString()'), /^docker run -d --name omniroute .*127\.0\.0\.1:20128:20128/);
  await page.shows('Selected. Copy it now');
  await page.state({ tasks: [], accounts: [account()] });
  assert.match(await page.run('getSelection().toString()'), /^docker run/, 'an update does not lose the selection');
  await page.close();
});

test('the page fits a small phone in both colours, and nothing moves with reduced motion', { skip: missing, timeout: 90000 }, async () => {
  for (const { id } of GATEWAYS) {
    const page = await openRaw(id, { width: 360, height: 740 });
    for (const theme of ['light', 'dark']) {
      await page.state({ tasks: [task({ project: 'p'.repeat(90) })], accounts: [account({ label: 'L'.repeat(80), model: 'm'.repeat(120) })] }, { theme, reducedMotion: theme === 'light' });
      await page.run(`document.getElementById('setup').open = true`);
      const { wide, small, moving } = await page.run(`({
        wide: document.documentElement.scrollWidth - innerWidth,
        small: [...document.querySelectorAll('button')].filter((item) => item.getBoundingClientRect().height && item.getBoundingClientRect().height < 40).length,
        moving: document.querySelectorAll('animateMotion').length
      })`);
      assert.ok(wide <= 0, `${id} ${theme}: ${wide} px too wide`);
      assert.strictEqual(small, 0, `${id} ${theme}: buttons are large enough to tap`);
      assert.strictEqual(moving, theme === 'light' ? 0 : 5);
      assert.ok(await page.run(`(() => { const art = document.querySelector('svg.art').getBoundingClientRect(); return [...document.querySelectorAll('.pulse')].every((dot) => dot.getBoundingClientRect().left > art.left + art.width / 6); })()`), 'every dot is on its line from the start');
    }
    await page.close();
  }
});

for (const { id, claude, codex } of GATEWAYS) {
  test(`${id}: Connect opens the right form in the panel, and Cancel saves nothing`, { skip: missing, timeout: 90000 }, async () => {
    const page = await openPlugin(id);
    for (const [button, service, address] of [['Connect Claude Code', id, claude], ['Connect Codex', `${id}-codex`, codex]]) {
      await pressInPlugin(page, button);
      await page.until('the account id', `${field('id')}?.value === '${service}-1'`);
      if (address) await page.until('the address', `${field('baseUrl')}?.value === '${address}'`);
      await page.tap('Cancel', '[role="dialog"]');
      await closed(page);
      await sleep(550);
    }
    assert.deepStrictEqual(await accountIds(), []);
    assert.strictEqual(await page.inFrame(`document.getElementById('status').textContent`), 'Not connected yet');
    assert.deepStrictEqual(page.errors, []);
    await page.close();
  });
}

test('without a click, or for the service of another plugin, the panel opens nothing', { skip: missing, timeout: 90000 }, async () => {
  const page = await openPlugin('omniroute');
  await say(page, { what: 'connect', id: 'omniroute' });
  await say(page, { what: 'accounts' });
  await sleep(300);
  assert.strictEqual(await page.run(`!(${DIALOG})`), true);
  assert.strictEqual(await page.run('location.hash'), '#plugins/omniroute');

  await insidePlugin(page, 'the steps', `(() => { document.getElementById('intro').addEventListener('click', () => { for (const id of ['openrouter', '9router-codex', 'constructor', '', null]) parent.postMessage({ a2a: 1, type: 'open', what: 'connect', id }, '*'); }); return true; })()`);
  const spot = await page.inFrame(`(() => { const { left, top } = document.getElementById('intro').getBoundingClientRect(); return { x: left + 5, y: top + 5 }; })()`);
  await tapInPlugin(page, spot);
  await sleep(300);
  assert.strictEqual(await page.run(`!(${DIALOG})`), true);
  await page.close();
});

test('from Connect to a finished task, with a missing key, a wrong key and a stopped gateway on the way', { skip: missing, timeout: 120000 }, async () => {
  const page = await openPlugin('omniroute');
  const status = (text) => insidePlugin(page, `"${text}"`, `document.getElementById('status').textContent === ${JSON.stringify(text)}`);

  await pressInPlugin(page, 'Connect Claude Code');
  await page.until('the form', `${field('id')}?.value === 'omniroute-1'`);
  await page.tap('Connect and check', '[role="dialog"]');
  await page.until('a message about the missing key', `(${DIALOG}).querySelector('.ant-form-item-explain-error') !== null`);
  assert.deepStrictEqual(await accountIds(), []);

  await fill(page, 'baseUrl', gatewayUrl);
  await fill(page, 'key', 'wrong-gateway-key');
  await page.tap('Connect and check', '[role="dialog"]');
  await closed(page);
  await status('Needs a new key');
  await insidePlugin(page, 'the reason', `document.body.innerText.includes('Key does not work')`);

  assert.strictEqual((await call('PUT', '/api/accounts/omniroute-1/api-key', { key: GOOD_KEY })).status, 200);
  await status('1 account ready');
  await stopGateway();
  await call('POST', '/api/accounts/omniroute-1/check', {});
  await status('Needs a look');
  await insidePlugin(page, 'the reason', `document.body.innerText.includes('OmniRoute did not answer')`);
  await startGateway(gatewayPort);
  await call('POST', '/api/accounts/omniroute-1/check', {});
  await status('1 account ready');

  await pressInPlugin(page, 'Give it a task');
  await page.until('the account in the task form', `(${DIALOG})?.innerText.includes('OmniRoute (Claude Code)')`);
  await fill(page, 'workspace', workspace);
  await fill(page, 'prompt', 'Write the menu');
  await page.run(`(${DIALOG}).querySelector('.ant-modal-footer .ant-btn-primary, .ant-drawer-footer .ant-btn-primary').click()`);
  await page.until('the started task', `!(${DIALOG}) || (${DIALOG}).innerText.includes('Write the menu')`);
  for (let i = 0; i < 100 && !(await call('GET', '/api/tasks')).body.tasks.some((item) => item.account === 'omniroute-1' && item.status === 'completed'); i++) await sleep(100);
  await page.run(`location.hash = '#plugins/omniroute'`);
  await insidePlugin(page, 'the finished task', `document.querySelector('#tasks li')?.innerText.includes('tea-shop') && document.querySelector('#tasks li').innerText.includes('Done')`);

  assert.strictEqual((await call('DELETE', '/api/accounts/omniroute-1')).status, 200);
  await status('Not connected yet');
  assert.deepStrictEqual(page.errors, []);
  await page.close();
});

test('the plugin is removed while its form is open: the form goes away and nothing breaks', { skip: missing, timeout: 90000 }, async () => {
  const page = await openPlugin('9router');
  await pressInPlugin(page, 'Connect Codex');
  await page.until('the form', `${field('id')}?.value === '9router-codex-1'`);
  assert.strictEqual((await call('DELETE', '/api/plugins/9router')).status, 200);
  await page.until('the message', `document.querySelector('iframe.plugin-iframe') === null`);
  await closed(page);
  assert.deepStrictEqual(await accountIds(), []);
  assert.deepStrictEqual(page.errors, []);
  assert.strictEqual((await call('POST', '/api/plugins/9router/install')).status, 200);
  await page.close();
});

test('in full screen, Connect leaves full screen so that the form can be seen', { skip: missing, timeout: 90000 }, async () => {
  const page = await openPlugin('openrouter');
  await page.tap('Full screen');
  const entered = await page.until('full screen', `document.fullscreenElement !== null`, 5000).catch(() => false);
  if (entered) await sleep(300);
  await pressInPlugin(page, 'Connect Claude Code');
  await page.until('the form', `${field('id')}?.value === 'openrouter-1'`);
  await page.until('the end of full screen', 'document.fullscreenElement === null', 3000);
  assert.ok(entered, 'this browser can show a plugin in full screen');
  await page.tap('Cancel', '[role="dialog"]');
  await closed(page);
  await page.close();
});
