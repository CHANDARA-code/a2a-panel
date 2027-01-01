const { test, after, describe } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { marketAddress, marketAddresses, marketLabel } = require('../src/plugin-markets');
const { guardPage } = require('../src/plugin-guard');
const kit = require('../src/plugin-kit');
const { review } = require('../scripts/review-plugins');

const ROOT = path.join(__dirname, '..');
const CLI = path.join(ROOT, 'cli.js');
const SERVER = path.join(ROOT, 'server.js');
const TOKEN = 'm'.repeat(64);
const IS_WIN = process.platform === 'win32';
const PAGE = '<!doctype html><p>hello</p>';
const GITHUB = 'https://raw.githubusercontent.com';

const folders = [];
const servers = new Set();
const programs = new Set();

after(async () => {
  for (const program of programs) program.kill('SIGKILL');
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  await new Promise((resolve) => setTimeout(resolve, 100));
  for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function tempFolder() {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-markets-')));
  folders.push(folder);
  return folder;
}

const plugin = (id, fields = {}) => ({ id, name: id, version: '1.0.0', summary: 'A test plugin.', author: 'Test', license: 'MIT', homepage: 'https://example.com', reads: [], art: '<svg></svg>', ...fields });

async function startMarket(items = []) {
  const market = { items, answer: null, pages: new Map(), hits: [] };
  const server = http.createServer((req, res) => {
    market.hits.push(req.url);
    if (market.answer && market.answer(req, res) !== false) return;
    if (req.url === '/market.json') {
      const plugins = market.items.map((item) => {
        const page = Buffer.from(market.pages.get(item.id) || PAGE);
        return { ...item, bytes: page.length, sha256: crypto.createHash('sha256').update(page).digest('hex') };
      });
      res.end(JSON.stringify({ schema: 1, plugins }));
      return;
    }
    const id = req.url.split('/')[1];
    if (market.items.some((item) => item.id === id)) res.end(market.pages.get(id) || PAGE);
    else res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.add(server);
  market.host = `127.0.0.1:${server.address().port}`;
  market.url = `http://${market.host}/market.json`;
  return market;
}

function envFor(home, main, extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('A2A_')) delete env[key];
  return { ...env, HOME: home, USERPROFILE: home, A2A_REAL_HOME: home, A2A_HOME: path.join(home, 'a2a'), A2A_PLUGIN_MARKET: main, A2A_UPDATE_CHECK: '0', A2A_KEEP_SIGN_INS: '0', NO_COLOR: '1', ...extra };
}

function run(args, env, cwd = ROOT) {
  return new Promise((resolve, reject) => {
    const program = spawn(process.execPath, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    programs.add(program);
    let out = '';
    let err = '';
    program.stdout.on('data', (text) => { out += text; });
    program.stderr.on('data', (text) => { err += text; });
    program.on('error', reject);
    program.on('close', (code) => {
      programs.delete(program);
      resolve({ code, out, err });
    });
  });
}

const cli = (env, cwd, ...args) => run([CLI, 'plugin', ...args], env, cwd);

async function startPanel(main, extra = {}) {
  const home = tempFolder();
  const a2aHome = path.join(home, 'a2a');
  fs.mkdirSync(a2aHome);
  fs.writeFileSync(path.join(a2aHome, 'token'), `${TOKEN}\n`);
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  const env = envFor(home, main, { A2A_PORT: String(port), ...extra });
  const program = spawn(process.execPath, [SERVER], { env, stdio: 'ignore' });
  programs.add(program);
  const base = `http://127.0.0.1:${port}`;
  for (let tries = 0; ; tries++) {
    if (await fetch(`${base}/health`).then((res) => res.ok, () => false)) break;
    assert.ok(tries < 300 && program.exitCode === null, 'the panel starts');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const ask = async (method, address, body, options = {}) => {
    const res = await fetch(`${base}${address}`, {
      method,
      headers: { 'X-A2A-Token': TOKEN, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      ...options
    });
    return { status: res.status, ...(await res.json()) };
  };
  return {
    base, env, home, ask,
    pluginsDir: path.join(a2aHome, 'installed-plugins'),
    settingsFile: path.join(a2aHome, 'settings.json'),
    add: (address) => ask('POST', '/api/plugins/markets', { address }),
    drop: (address) => ask('DELETE', '/api/plugins/markets', { address }),
    list: (refresh = false) => ask('GET', `/api/plugins${refresh ? '?refresh=1' : ''}`),
    install: (id, from) => ask('POST', `/api/plugins/${id}/install${from ? `?market=${encodeURIComponent(from)}` : ''}`),
    async stop() {
      const gone = new Promise((resolve) => program.once('exit', resolve));
      program.kill('SIGKILL');
      await gone;
      programs.delete(program);
    }
  };
}

const ids = (source) => source.plugins.map((item) => item.id);
const oldEnough = () => new Promise((resolve) => setTimeout(resolve, 5100));

test('a market address may be owner/repo, a GitHub page or an https address', () => {
  const same = {
    'You/Plugins': `${GITHUB}/you/plugins/HEAD/market.json`,
    ' you/plugins.git ': `${GITHUB}/you/plugins/HEAD/market.json`,
    'https://github.com/you/plugins': `${GITHUB}/you/plugins/HEAD/market.json`,
    'https://github.com/you/plugins/': `${GITHUB}/you/plugins/HEAD/market.json`,
    'https://www.github.com/you/plugins.git': `${GITHUB}/you/plugins/HEAD/market.json`,
    'https://github.com/You/plugins/blob/main/sub/market.json': `${GITHUB}/you/plugins/main/sub/market.json`,
    [`${GITHUB}/You/Plugins/Main/Market.json`]: `${GITHUB}/you/plugins/Main/Market.json`,
    'https://Example.com/team/market.json#top': 'https://example.com/team/market.json',
    'http://127.0.0.1:8080/market.json': 'http://127.0.0.1:8080/market.json',
    'http://localhost:8080/market.json': 'http://localhost:8080/market.json'
  };
  for (const [typed, address] of Object.entries(same)) assert.strictEqual(marketAddress(typed), address, typed);

  const refused = ['', '   ', null, undefined, 5, {}, 'plugins', './plugins', '../plugins', 'you/..', 'you/.', '-you/plugins', 'you/plug ins', 'a/b,c/d', 'http://example.com/market.json',
    'ftp://example.com/market.json', 'file:///etc/passwd', 'javascript:alert(1)', 'data:application/json,{}', 'https://', 'https://name:secret@example.com/market.json', `https://example.com/${'x'.repeat(300)}`, 'https://example.com/\u0007'];
  for (const typed of refused) assert.throws(() => marketAddress(typed), Error, String(typed));
  assert.throws(() => marketAddress('https://name:secret@example.com/market.json'), (err) => !err.message.includes('secret'));

  assert.deepStrictEqual(marketAddresses('you/one, you/two\nyou/ONE'), [`${GITHUB}/you/one/HEAD/market.json`, `${GITHUB}/you/two/HEAD/market.json`]);
  assert.deepStrictEqual(marketAddresses(null), []);
  assert.throws(() => marketAddresses(Array.from({ length: 11 }, (_, n) => `you/plugins-${n}`).join(',')), /up to 10 markets/);
});

test('the name of a market comes from its address, so it cannot pretend to be another one', () => {
  assert.strictEqual(marketLabel(marketAddress('you/plugins')), 'you/plugins');
  assert.strictEqual(marketLabel(`${GITHUB}/you/plugins/main/market.json`), 'raw.githubusercontent.com/you/plugins/main');
  assert.strictEqual(marketLabel('https://example.com/market.json'), 'example.com');
  assert.strictEqual(marketLabel('https://example.com/chandara-code/a2a-panel/market.json'), 'example.com/chandara-code/a2a-panel');
  assert.strictEqual(marketLabel('https://example.com/list?team=1'), 'example.com/list?team=1');
  assert.match(marketLabel(marketAddress('https://gіthub.com/you/plugins')), /^xn--gthub-[a-z0-9]+\.com\/you\/plugins$/);
  assert.strictEqual(marketLabel('not an address'), 'not an address');
});

describe('markets beside each other', { concurrency: 3 }, () => {
  test('a plugin of an added market is installed and updated only from there', async () => {
    const main = await startMarket([plugin('office')]);
    const one = await startMarket([plugin('clock'), plugin('office', { version: '9.0.0' }), plugin('weather')]);
    const two = await startMarket([plugin('clock', { version: '5.0.0' }), plugin('radio')]);
    const panel = await startPanel(main.url);
    try {
      assert.deepStrictEqual(await panel.add(one.url), { status: 200, url: one.url, label: one.host, offered: 2, ignored: 0 });
      assert.strictEqual((await panel.add(two.url)).status, 200);
      let seen = await panel.list();
      assert.deepStrictEqual(ids(seen.market), ['office']);
      assert.deepStrictEqual(seen.markets.map((source) => [source.label, source.state, ids(source), source.skipped]), [
        [one.host, 'ok', ['clock', 'weather'], ['office']],
        [two.host, 'ok', ['radio'], ['clock']]
      ]);

      const refused = await panel.install('office', one.url);
      assert.deepStrictEqual([refused.status, refused.error], [409, `Another market already has a plugin with the id "office", so the one from ${one.host} cannot be installed`]);
      const { plugin: clock } = await panel.install('clock', one.url);
      assert.deepStrictEqual([clock.version, clock.market, clock.marketLabel], ['1.0.0', one.url, one.host]);
      const { plugin: radio } = await panel.install('radio');
      assert.strictEqual(radio.market, two.url, 'without a market, the only one that has it is used');
      const { plugin: office } = await panel.install('office');
      assert.deepStrictEqual([office.version, office.market, office.marketLabel], ['1.0.0', null, null]);

      const wrong = await panel.install('clock', two.url);
      assert.deepStrictEqual([wrong.status, wrong.error], [409, `"clock" is installed from ${one.host}. Remove it first to install the one from ${two.host}`]);
      const fromMain = await panel.install('clock', main.url);
      assert.match(fromMain.error, /installed from 127\.0\.0\.1:\d+\. Remove it first to install the one from the main market/);

      main.items = [plugin('office', { version: '1.1.0' }), plugin('clock', { version: '7.0.0' })];
      one.items = [plugin('clock', { version: '1.2.0' }), plugin('office', { version: '9.9.0' })];
      await oldEnough();
      seen = await panel.list(true);
      const clockIn = (source) => source.plugins.find((item) => item.id === 'clock');
      assert.deepStrictEqual([clockIn(seen.market).installedVersion, clockIn(seen.market).updateAvailable], ['1.0.0', false], 'the main market offers no update for it');
      assert.deepStrictEqual([clockIn(seen.markets[0]).version, clockIn(seen.markets[0]).updateAvailable], ['1.2.0', true], 'its own market still does');
      assert.strictEqual((await panel.install('clock')).plugin.version, '1.2.0');
      assert.strictEqual((await panel.install('office')).plugin.version, '1.1.0');

      const dropped = await panel.drop(one.url);
      assert.deepStrictEqual([dropped.status, dropped.label, dropped.kept], [200, one.host, ['clock']]);
      seen = await panel.list();
      assert.deepStrictEqual(seen.markets.map((source) => source.label), [two.host]);
      assert.strictEqual(seen.installed.find((item) => item.id === 'clock').marketLabel, one.host);
      assert.strictEqual((await fetch(`${panel.base}/dashboard/plugins/clock/`)).status, 200, 'it can still be opened');
      const noUpdate = await panel.install('clock');
      assert.deepStrictEqual([noUpdate.status, noUpdate.error], [409, `"clock" came from ${one.host}, which is no longer in your list of markets. Add that market again, or remove the plugin`]);
      assert.match((await panel.install('clock', one.url)).error, /is not in your list of markets\. Add it first/);
      assert.strictEqual((await panel.drop(one.url)).status, 404);
    } finally {
      await panel.stop();
    }
  });

  test('a market that is slow, broken or gone does not hold up the others', async () => {
    const main = await startMarket([plugin('office')]);
    const slow = await startMarket([plugin('clock')]);
    const broken = await startMarket([plugin('radio')]);
    const panel = await startPanel(main.url);
    try {
      assert.strictEqual((await panel.add(slow.url)).status, 200);
      assert.strictEqual((await panel.add(broken.url)).status, 200);
      await oldEnough();
      let release;
      slow.answer = (req) => {
        if (req.url !== '/market.json') return false;
        return new Promise((resolve) => { release = resolve; });
      };
      broken.answer = (req, res) => res.writeHead(500).end();
      const events = await fetch(`${panel.base}/api/events`, { headers: { 'X-A2A-Token': TOKEN } });
      const reader = events.body.getReader();
      const started = Date.now();
      let seen = await panel.list(true);
      assert.ok(Date.now() - started < 4000, `answered after ${Date.now() - started} ms`);
      assert.deepStrictEqual(seen.markets.map((source) => [source.state, source.error, ids(source)]), [
        ['loading', null, ['clock']],
        ['error', 'Market answered 500', ['radio']]
      ]);
      assert.deepStrictEqual(ids(seen.market), ['office']);
      assert.ok(release);
      slow.answer = null;
      slow.items = [plugin('clock', { version: '2.0.0' })];
      const late = (async () => {
        let text = '';
        while (!text.includes('event: plugins')) text += new TextDecoder().decode((await reader.read()).value);
      })();
      for (const server of servers) if (`127.0.0.1:${server.address()?.port}` === slow.host) server.closeAllConnections();
      await late;
      await reader.cancel();
      seen = await panel.list();
      assert.strictEqual(seen.markets[0].state, 'error', 'a connection that broke is reported');
      assert.deepStrictEqual(ids(seen.markets[0]), ['clock'], 'and the last list stays');
      const before = slow.hits.length;
      await panel.list();
      assert.strictEqual(slow.hits.length, before, 'a broken market is not asked again at every look');
    } finally {
      await panel.stop();
    }
  });

  test('when the main market does not answer, no other market takes its place', async () => {
    const main = await startMarket([plugin('office')]);
    const other = await startMarket([plugin('office', { version: '9.0.0' }), plugin('clock')]);
    const panel = await startPanel(main.url);
    try {
      assert.strictEqual((await panel.add(other.url)).status, 200);
      main.answer = (req, res) => res.writeHead(503).end();
      const refused = await panel.install('office');
      assert.deepStrictEqual([refused.status, refused.error], [502, 'Market answered 503']);
      assert.ok(!fs.existsSync(path.join(panel.pluginsDir, 'office')));
      assert.strictEqual((await panel.install('clock', other.url)).status, 200, 'a market that is named still works');

      main.answer = null;
      other.answer = (req, res) => res.writeHead(500).end();
      await oldEnough();
      await panel.list(true);
      const missing = await panel.install('nothing-here');
      assert.deepStrictEqual([missing.status, missing.error], [404, `Plugin "nothing-here" was not found in your markets. No answer from ${other.host}`]);
    } finally {
      await panel.stop();
    }
  });
});

test('adding a market is refused with the reason, and nothing is saved', async () => {
  const main = await startMarket([plugin('office')]);
  const good = await startMarket([plugin('clock'), { id: 'Broken' }, plugin('clock')]);
  const page = await startMarket();
  page.answer = (req, res) => res.end('<!doctype html>');
  const missing = await startMarket();
  missing.answer = (req, res) => res.writeHead(404).end();
  const panel = await startPanel(main.url);
  const saved = () => (fs.existsSync(panel.settingsFile) ? JSON.parse(fs.readFileSync(panel.settingsFile, 'utf-8')).A2A_PLUGIN_MARKETS : undefined);
  try {
    const cases = [
      [undefined, 400, /owner\/repo/], ['', 400, /owner\/repo/], [['you/plugins'], 400, /owner\/repo/], ['http://example.com/market.json', 400, /owner\/repo/],
      [main.url, 409, /already your main market/],
      [page.url, 502, /could not be added: Market list is not valid JSON/],
      [missing.url, 502, /Market answered 404\. There must be a public market\.json at that address/]
    ];
    for (const [address, status, reason] of cases) {
      const answer = await panel.add(address);
      assert.strictEqual(answer.status, status, String(address));
      assert.match(answer.error, reason);
    }
    assert.strictEqual((await panel.ask('POST', '/api/plugins/markets', '{broken')).status, 400);
    assert.strictEqual((await panel.ask('POST', '/api/plugins/markets', 'null')).status, 400);
    assert.strictEqual((await panel.ask('GET', '/api/plugins/markets')).status, 405);
    assert.strictEqual((await fetch(`${panel.base}/api/plugins/markets`, { method: 'POST', body: JSON.stringify({ address: good.url }) })).status, 401);
    assert.strictEqual(saved(), undefined);

    const added = await panel.add(good.url);
    assert.deepStrictEqual([added.offered, added.ignored], [1, 2]);
    assert.strictEqual(saved(), good.url);
    const again = await panel.add(good.url);
    assert.deepStrictEqual([again.status, again.error], [409, `${good.host} is already in your list of markets`]);

    const full = Array.from({ length: 10 }, (_, n) => `http://127.0.0.1:9/${n}/market.json`).join(',');
    const settings = await panel.ask('PUT', '/api/settings', { values: { A2A_PLUGIN_MARKETS: full } });
    assert.strictEqual(settings.status, 200);
    assert.match((await panel.add(good.url)).error, /up to 10 markets\. Remove one first/);
    for (const value of ['nonsense', 'http://example.com/market.json', `${full},you/plugins`]) {
      const answer = await panel.ask('PUT', '/api/settings', { values: { A2A_PLUGIN_MARKETS: value } });
      assert.strictEqual(answer.status, 400);
      assert.match(answer.error, /^More plugin markets: /);
    }
    assert.strictEqual(saved(), full);
    assert.strictEqual((await panel.ask('PUT', '/api/settings', { values: { A2A_PLUGIN_MARKETS: 'You/Plugins, you/plugins' } })).status, 200);
    assert.strictEqual(saved(), `${GITHUB}/you/plugins/HEAD/market.json`);
  } finally {
    await panel.stop();
  }
});

test('a user who cancels while a market is being added gets no market', async () => {
  const main = await startMarket([plugin('office')]);
  const slow = await startMarket([plugin('clock')]);
  const waiting = [];
  slow.answer = (req, res) => waiting.push(res);
  const panel = await startPanel(main.url);
  try {
    const cancel = new AbortController();
    const adding = panel.ask('POST', '/api/plugins/markets', { address: slow.url }, { signal: cancel.signal }).then(() => 'added', (err) => err.name);
    while (!waiting.length) await new Promise((resolve) => setTimeout(resolve, 20));
    cancel.abort();
    assert.strictEqual(await adding, 'AbortError');
    await new Promise((resolve) => setTimeout(resolve, 200));
    waiting[0].end(JSON.stringify({ schema: 1, plugins: [] }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.ok(!fs.existsSync(panel.settingsFile));
    assert.deepStrictEqual((await panel.list()).markets, []);
  } finally {
    await panel.stop();
  }
});

test('markets named by an environment variable are used and cannot be changed in the panel', async () => {
  const main = await startMarket([plugin('office')]);
  const other = await startMarket([plugin('clock')]);
  const extra = await startMarket([plugin('radio')]);
  const panel = await startPanel(main.url, { A2A_PLUGIN_MARKETS: `${other.url} ${main.url}` });
  try {
    assert.deepStrictEqual((await panel.list()).markets.map((source) => source.url), [other.url], 'the main market is not listed twice');
    for (const answer of [await panel.add(extra.url), await panel.drop(other.url)]) {
      assert.strictEqual(answer.status, 409);
      assert.match(answer.error, /set by the environment variable A2A_PLUGIN_MARKETS/);
    }
    assert.ok(!extra.hits.length, 'the other address was not asked');
  } finally {
    await panel.stop();
  }
});

test('two installs at once from different markets never mix', async () => {
  const main = await startMarket([plugin('office')]);
  const one = await startMarket([plugin('clock')]);
  const panel = await startPanel(main.url);
  try {
    await panel.add(one.url);
    let hold;
    const held = new Promise((resolve) => { hold = resolve; });
    one.answer = (req, res) => {
      if (!req.url.endsWith('index.html')) return false;
      held.then(() => res.end(PAGE));
      return true;
    };
    const first = panel.install('clock', one.url);
    while (!one.hits.some((url) => url.endsWith('index.html'))) await new Promise((resolve) => setTimeout(resolve, 20));
    const second = await panel.install('clock', main.url);
    assert.deepStrictEqual([second.status, second.error], [409, '"clock" is being installed already. Wait a moment']);

    main.items = [plugin('clock')];
    const fromCli = await cli(panel.env, panel.home, 'install', 'clock', '--market', main.url);
    assert.strictEqual(fromCli.code, 0, fromCli.err);
    hold();
    const late = await first;
    assert.deepStrictEqual([late.status, late.error], [409, '"clock" was installed from the main market in the meantime']);
    const record = JSON.parse(fs.readFileSync(path.join(panel.pluginsDir, 'clock', 'plugin.json'), 'utf-8'));
    assert.strictEqual(record.market, null);
  } finally {
    await panel.stop();
  }
});

test('plugins installed by an older version keep their updates, and a damaged record is repaired', async () => {
  const main = await startMarket([plugin('office', { version: '1.1.0' })]);
  const panel = await startPanel(main.url);
  const file = path.join(panel.pluginsDir, 'office', 'plugin.json');
  try {
    await panel.install('office');
    const { market, ...old } = JSON.parse(fs.readFileSync(file, 'utf-8'));
    assert.strictEqual(market, null);
    fs.writeFileSync(file, JSON.stringify({ ...old, version: '1.0.0' }));
    const seen = await panel.list();
    assert.deepStrictEqual([seen.installed[0].version, seen.installed[0].market, seen.market.plugins[0].updateAvailable], ['1.0.0', null, true]);
    fs.writeFileSync(file, JSON.stringify({ ...old, market: { address: 'x' } }));
    assert.deepStrictEqual((await panel.list()).installed, []);
    assert.strictEqual((await panel.install('office')).plugin.version, '1.1.0');
  } finally {
    await panel.stop();
  }
});

test('the command line adds, shows and removes markets', async () => {
  const main = await startMarket([plugin('office')]);
  const other = await startMarket([plugin('clock', { version: '1.0.0' }), plugin('office'), { id: 'x' }]);
  const empty = await startMarket([]);
  const home = tempFolder();
  const env = envFor(home, main.url);
  const call = (...args) => cli(env, home, ...args);

  assert.match((await call('market', 'list')).out, /Main market [·|] 1 plugin\n[\s\S]*Add one with: a2a-panel plugin market add/);
  const added = await call('market', 'add', other.url);
  assert.strictEqual(added.code, 0, added.err);
  assert.match(added.out, /Added 127\.0\.0\.1:\d+ \(1 plugin: clock\)\n.*same id: office\n.*not valid: 1[\s\S]*did not check/);
  assert.match((await call('market', 'add', empty.url)).out, /\(0 plugins\)/);
  assert.match((await call('market')).out, new RegExp(`${other.host} [·|] 1 plugin`));

  const installed = await call('install', 'clock', `--market=${other.url}`);
  assert.strictEqual(installed.code, 0, installed.err);
  assert.match(installed.out, new RegExp(`Market +${other.host}[\\s\\S]*did not check`));
  other.items = [plugin('clock', { version: '1.5.0' }), plugin('office')];
  const list = (await call('list')).out;
  assert.match(list, /clock v1\.0\.0 [·|] update 1\.5\.0/);
  assert.match(list, /Market \(1\)/);
  assert.match(list, new RegExp(`${other.host} \\(1\\)[\\s\\S]*update from v1\\.0\\.0[\\s\\S]*same id: office`));
  assert.match((await call('install', 'clock')).out, /clock v1\.5\.0/);

  other.answer = (req, res) => res.writeHead(500).end();
  assert.match((await call('market', 'list')).out, /! Market answered 500/);
  const removed = await call('market', 'rm', other.url);
  assert.match(removed.out, /Removed the market 127\.0\.0\.1:\d+\n +Still installed, without updates: clock/);
  assert.match((await call('list')).out, new RegExp(`clock v1\\.5\\.0 [·|] ${other.host}`));
  assert.match((await call('market', 'remove', empty.url)).out, /Removed the market/);
  assert.ok(!('A2A_PLUGIN_MARKETS' in JSON.parse(fs.readFileSync(path.join(home, 'a2a', 'settings.json'), 'utf-8'))));

  const wrong = [['market', 'bogus'], ['market', 'add'], ['market', 'add', 'nonsense'], ['market', 'add', 'a/b', 'c/d'], ['market', 'remove', 'a/b'], ['market', 'list', 'x'], ['install', 'clock', '--market'], ['install', 'clock', '--bogus', 'x'], ['install', 'clock', '--market', '--x']];
  for (const args of wrong) {
    const answer = await call(...args);
    assert.strictEqual(answer.code, 1, args.join(' '));
    assert.match(answer.err, /^\n✗ [^\n]+\n\n$|^\nx [^\n]+\n\n$/, args.join(' '));
  }
});

test('a new plugin passes its own check, works in the closed frame and can be offered in a market', async () => {
  const home = tempFolder();
  const work = tempFolder();
  const env = envFor(home, 'http://127.0.0.1:9/market.json');
  const call = (...args) => cli(env, work, ...args);

  const made = await call('create', 'hello-agents', '--author', 'Dara Example', '--name=Hello you');
  assert.strictEqual(made.code, 0, made.err);
  const folder = path.join(work, 'hello-agents');
  const manifest = JSON.parse(fs.readFileSync(path.join(folder, 'plugin.json'), 'utf-8'));
  assert.deepStrictEqual([manifest.id, manifest.name, manifest.author, manifest.$schema], ['hello-agents', 'Hello you', 'Dara Example', 'https://a2apanel.com/schemas/plugin.json']);
  assert.match(guardPage(fs.readFileSync(path.join(folder, 'index.html'), 'utf-8')).headers['Content-Security-Policy'], /sha256-/);

  const checked = await call('check', 'hello-agents');
  assert.strictEqual(checked.code, 0);
  assert.match(checked.out, /✓ Hello you|OK Hello you/);
  assert.match(checked.out, /summary is still the example[\s\S]*No homepage[\s\S]*1 plugin can be installed/);
  assert.doesNotMatch(checked.out, /mistake|author is still|does not work|never sends/);
  const tried = await call('add', 'hello-agents');
  assert.strictEqual(tried.code, 0, tried.err);

  fs.writeFileSync(path.join(folder, 'index.html'), 'mine');
  const again = await call('create', 'hello-agents');
  assert.strictEqual(again.code, 1);
  assert.match(again.err, /exists already\. Nothing was changed/);
  assert.strictEqual(fs.readFileSync(path.join(folder, 'index.html'), 'utf-8'), 'mine');
  for (const args of [['create'], ['create', 'No Good'], ['create', '../up'], ['create', 'ok-name', '--name', 'x'.repeat(41)], ['create', 'ok-name', '--colour', 'red']]) {
    assert.strictEqual((await call(...args)).code, 1, args.join(' '));
  }
  assert.deepStrictEqual(fs.readdirSync(work), ['hello-agents']);

  fs.mkdirSync(path.join(work, 'docs'));
  const built = await call('build-market', '.');
  assert.strictEqual(built.code, 0, built.err);
  assert.match(built.out, /1 plugin\)\n +hello-agents new, 1\.0\.0\n +reads tasks\n +Folders without a plugin: docs/);
  assert.strictEqual((await call('build-market', '.', '--check')).code, 0);
  fs.writeFileSync(path.join(folder, 'index.html'), 'changed');
  const stale = await call('build-market', '.', '--check');
  assert.strictEqual(stale.code, 1);
  assert.match(stale.err, /missing or out of date/);
  const same = await call('build-market', '.');
  assert.match(same.out, /version is still 1\.0\.0\. Raise it, or nobody gets the update/);
  assert.strictEqual(same.code, 0);
  assert.match((await call('build-market', 'docs')).out, /No plugin folders found/);
  assert.strictEqual((await call('build-market', 'nowhere')).code, 1);
});

function folderWith(files) {
  const folder = path.join(tempFolder(), 'sample');
  fs.mkdirSync(folder);
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(folder, name), typeof text === 'string' ? text : JSON.stringify(text));
  return folder;
}

test('the check names all mistakes at once', async () => {
  const folder = folderWith({ 'plugin.json': { id: 'X', name: '', version: 'one', summary: 5, author: 'a\u202eb', license: 'MIT', homepage: 'http://x', reads: ['files'], services: 'x', accent: 'red', art: 'png' }, 'index.html': '<iframe></iframe>' });
  const { problems, manifest } = kit.inspectPlugin(folder);
  assert.strictEqual(manifest, null);
  assert.deepStrictEqual(problems.map((text) => text.split(' ')[0]), ['id', 'name', 'version', 'summary', 'author', 'homepage', 'reads', 'services', 'accent', 'art', 'index.html']);

  const problemsOf = (files) => kit.inspectPlugin(folderWith(files)).problems;
  assert.deepStrictEqual(problemsOf({}), ['missing plugin.json', 'missing index.html']);
  assert.deepStrictEqual(problemsOf({ 'plugin.json': '{', 'index.html': PAGE }), ['plugin.json is not valid JSON']);
  assert.deepStrictEqual(problemsOf({ 'plugin.json': '[]', 'index.html': PAGE }), ['Manifest must be a JSON object']);
  assert.deepStrictEqual(problemsOf({ 'plugin.json': 'x'.repeat(70000), 'index.html': 'x'.repeat(1024 * 1024 + 1) }), ['plugin.json is larger than 64 KB', 'index.html is larger than 1 MB']);
  const key = `ghp_${'a1'.repeat(15)}`;
  const leaks = problemsOf({ 'plugin.json': plugin('sample', { summary: key }), 'index.html': `<script>const key = "${key}";</script>` });
  assert.deepStrictEqual(leaks.map((text) => text.split(' looks')[0]), ['plugin.json contains something that', 'index.html contains something that']);
  assert.ok(!leaks.join().includes(key));

  const result = await run([CLI, 'plugin', 'check', folder], envFor(tempFolder(), 'http://127.0.0.1:9/market.json'));
  assert.strictEqual(result.code, 1);
  assert.strictEqual(result.out.match(/mistake/g).length, 11);
  assert.match(result.out, /1 of 1 cannot be installed/);
});

test('the check advises on everything that does not work in a closed frame', () => {
  const advice = (html, fields = {}, files = {}) => kit.inspectPlugin(folderWith({ 'plugin.json': plugin('sample', fields), 'index.html': html, ...files })).warnings;
  assert.deepStrictEqual(advice(PAGE), []);
  const cases = [
    ['<script>fetch("/x")</script>', /uses the network/],
    ['<script>new WebSocket("x")</script>', /uses the network/],
    ['<script>localStorage.x = 1</script>', /stores data/],
    ['<script>document.cookie</script>', /stores data/],
    ['<script>eval("1")</script>', /eval, new Function/],
    ['<button onclick="go()">x</button>', /addEventListener/],
    ['<img src="https://example.com/a.png">', /loads a file from the internet/],
    ['<style>@import "x.css";</style>', /loads a style/],
    ['<style>p { background: url(//example.com/a.png) }</style>', /loads a style/],
    [`<script>${'a();'.repeat(300)}</script>`, /Line 1 of index\.html is longer/]
  ];
  for (const [html, reason] of cases) {
    const found = advice(html);
    assert.strictEqual(found.length, 1, html.slice(0, 60));
    assert.match(found[0], reason);
  }
  assert.deepStrictEqual(advice(`<img src="data:image/png;base64,${'A'.repeat(5000)}"><p>Use fetch() or onclick= here</p>`), [], 'pictures inside the file and plain text are fine');
  assert.deepStrictEqual(advice('<script>parent.postMessage({ a2a: 1, type: "ready" }, "*"); use(tasks, title);</script>', { reads: ['tasks', 'titles'] }), []);
  assert.match(advice('<script>"ready"; tasks</script>', { reads: ['tasks', 'sessions', 'approvals'] })[0], /names sessions and approvals, but the page does not use them/);
  assert.match(advice('<script>tasks</script>', { reads: ['tasks'] })[0], /never sends the ready message/);
  assert.match(advice(PAGE, { homepage: null, art: null, author: 'Your name' }).join(), /author is still[\s\S]*No homepage[\s\S]*No art/);
  assert.match(advice(PAGE, {}, { 'app.js': 'x', 'README.md': 'x' })[0], /Left out: app\.js$/);
  assert.match(advice(PAGE, { id: 'other-id' })[0], /folder name must match/);
});

test('a folder of plugins is checked as a whole, and links out of it are refused', { skip: IS_WIN && 'symbolic links need extra rights on Windows' }, () => {
  const work = tempFolder();
  for (const id of ['one-plugin', 'two-plugin']) {
    kit.createPlugin(id, { parent: work, author: 'Test' });
  }
  fs.mkdirSync(path.join(work, 'node_modules'));
  fs.mkdirSync(path.join(work, '.git'));
  assert.deepStrictEqual(kit.inspectFolder(work).map((item) => item.name), ['one-plugin', 'two-plugin']);
  assert.throws(() => kit.inspectFolder(path.join(work, 'none')), /Folder not found/);
  assert.throws(() => kit.createPlugin('three', { parent: path.join(work, 'none') }), /Folder not found/);
  fs.writeFileSync(path.join(work, 'file'), 'x');
  assert.throws(() => kit.inspectPlugin(path.join(work, 'file')), /Not a folder/);
  assert.throws(() => kit.buildMarketData(path.join(work, 'file')), /Not a folder/);
  assert.throws(() => kit.createPlugin('three', { parent: path.join(work, 'file') }), /Could not create/);
  fs.symlinkSync(path.join(work, 'one-plugin'), path.join(work, 'linked'));
  assert.throws(() => kit.buildMarketData(work), /linked: symbolic links are not allowed/);
  assert.throws(() => kit.inspectPlugin(path.join(work, 'linked')), /symbolic links are not allowed/);
});

test('a review shows what changed and stops a change without a new version', async () => {
  const work = tempFolder();
  const before = { schema: 1, plugins: [] };
  const beforeFile = path.join(work, 'before.json');
  const dir = path.join(work, 'plugins');
  fs.mkdirSync(dir);
  const write = (id, fields, html = PAGE) => {
    fs.mkdirSync(path.join(dir, id), { recursive: true });
    fs.writeFileSync(path.join(dir, id, 'plugin.json'), JSON.stringify(plugin(id, fields)));
    fs.writeFileSync(path.join(dir, id, 'index.html'), html);
  };
  const remember = () => fs.writeFileSync(beforeFile, JSON.stringify(kit.buildMarketData(dir)));
  const look = () => review(beforeFile, dir);

  fs.writeFileSync(beforeFile, JSON.stringify(before));
  assert.deepStrictEqual(look(), { text: 'No plugin changed.', failed: false });
  write('clock', { reads: ['tasks'] }, '<script>"ready"; tasks</script>');
  assert.match(look().text, /\| clock \| new \| 1\.0\.0 \| 0\.0 KB \| reads tasks \|/);
  remember();

  write('clock', { reads: ['tasks'], summary: 'Better words.' }, '<script>"ready"; tasks</script>');
  assert.strictEqual(look().failed, false, 'new words alone need no new version');
  write('clock', { reads: ['tasks', 'titles'] }, '<script>"ready"; tasks; title</script>');
  assert.match(look().text, /❌ the plugin changed, but its version is still 1\.0\.0[\s\S]*now also reads titles/);
  assert.strictEqual(look().failed, true);
  write('clock', { version: '0.9.0' });
  assert.match(look().text, /the version went back from 1\.0\.0 to 0\.9\.0/);
  write('clock', { version: '1.1.0', author: 'Mallory <img> | [x](y)', reads: ['accounts'], services: ['openrouter'] }, '<script>"ready"; accounts; fetch("x")</script>');
  const { text, failed } = look();
  assert.strictEqual(failed, false);
  assert.match(text, /1\.0\.0 → 1\.1\.0/);
  assert.match(text, /⚠️ The page uses the network/);
  assert.match(text, /now also reads accounts<br>now also names the services openrouter<br>the author changed from Test to Mallory \\<img\\> \\\| \\\[x\\\]\(y\)/);
  fs.rmSync(path.join(dir, 'clock'), { recursive: true });
  assert.match(look().text, /\| clock \| removed \|/);

  const script = path.join(ROOT, 'scripts', 'review-plugins.js');
  const summary = path.join(work, 'summary.md');
  write('clock', {}, 'changed');
  const result = await run([script, beforeFile, dir], { ...process.env, GITHUB_STEP_SUMMARY: summary });
  assert.strictEqual(result.code, 1);
  assert.strictEqual(fs.readFileSync(summary, 'utf-8'), result.out);
  assert.strictEqual((await run([script], process.env)).code, 1);
  fs.writeFileSync(beforeFile, '{}');
  const broken = await run([script, beforeFile, dir], process.env);
  assert.deepStrictEqual([broken.code, /is not a market list/.test(broken.err)], [1, true]);
});
