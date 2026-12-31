const { test, after } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { killProcessTree } = require('../src/platform');
const { GUARD, guardPage, pageProblem } = require('../src/plugin-guard');

const ROOT = path.join(__dirname, '..');
const SERVER_PATH = path.join(ROOT, 'server.js');
const CLI_PATH = path.join(ROOT, 'cli.js');
const BUILD_MARKET_PATH = path.join(ROOT, 'scripts', 'build-market.js');
const IS_WIN = process.platform === 'win32';
const TOKEN = 'p'.repeat(64);

const EXPECTED_CSP = /^sandbox allow-scripts; default-src 'none'; script-src (?:'none'|'sha256-[A-Za-z0-9+/=]{44}'(?: 'sha256-[A-Za-z0-9+/=]{44}')*); style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; webrtc 'block'; require-trusted-types-for 'script'; trusted-types default$/;
const EXPECTED_PERMISSIONS = 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=(), clipboard-read=(), clipboard-write=(), serial=(), hid=(), bluetooth=()';

const tempDirs = [];
const activeProcs = new Set();
const activeServers = new Set();

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('A2A_')) delete env[key];
  }
  return { ...env, ...extra };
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

async function waitFor(check, timeoutMs = 15000, stepMs = 40) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error('Timed out waiting for condition');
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
  for (const srv of [...activeServers]) {
    try { srv.close(); } catch (err) {}
  }
  for (const proc of [...activeProcs]) stopProc(proc);
  await new Promise((r) => setTimeout(r, 150));
  for (const proc of [...activeProcs]) {
    try { proc.kill('SIGKILL'); } catch (err) {}
  }
  for (const dir of tempDirs.reverse()) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (err) {}
  }
});

function sampleManifest(overrides = {}) {
  return {
    id: 'hello-agents',
    name: 'Hello Agents',
    version: '1.0.0',
    summary: 'Shows how many agents are working.',
    author: 'Test Author',
    license: 'MIT',
    homepage: 'https://github.com/example/hello-agents',
    reads: ['tasks'],
    accent: '#d46f49',
    art: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',
    ...overrides
  };
}

function makeMarketEntry(manifest, htmlBuf) {
  return {
    ...manifest,
    bytes: htmlBuf.length,
    sha256: sha256(htmlBuf)
  };
}

async function startMarketServer(handler) {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    handler(req, res, hits);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  activeServers.add(server);
  const { port } = server.address();
  return {
    server,
    hits,
    base: `http://127.0.0.1:${port}`,
    url: `http://127.0.0.1:${port}/market.json`,
    close: () => new Promise((resolve) => {
      activeServers.delete(server);
      server.close(() => resolve());
    })
  };
}

async function startPanelServer(marketUrl, extraEnv = {}) {
  const root = makeTempDir('a2a-plugins-srv-');
  const home = path.join(root, 'home');
  const a2aHome = path.join(root, 'a2a');
  const logsDir = path.join(a2aHome, 'logs');
  const accountsDir = path.join(a2aHome, 'accounts');
  const presetsDir = path.join(a2aHome, 'presets');
  const teamsDir = path.join(a2aHome, 'teams');
  const pluginsDir = path.join(a2aHome, 'installed-plugins');
  const tokenFile = path.join(a2aHome, 'token');
  const settingsFile = path.join(a2aHome, 'settings.json');
  for (const dir of [home, a2aHome, logsDir, accountsDir, presetsDir, teamsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(tokenFile, `${TOKEN}\n`);
  const port = await freePort();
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
    A2A_PLUGINS_DIR: pluginsDir,
    A2A_PLUGIN_MARKET: marketUrl,
    A2A_PORT: String(port),
    A2A_UPDATE_CHECK: '0',
    A2A_KEEP_SIGN_INS: '0',
    ...extraEnv
  });
  const proc = spawn(process.execPath, [SERVER_PATH], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  activeProcs.add(proc);
  proc.once('exit', () => activeProcs.delete(proc));
  let output = '';
  proc.stdout.on('data', (d) => { output += d.toString('utf-8'); });
  proc.stderr.on('data', (d) => { output += d.toString('utf-8'); });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => {
    if (proc.exitCode !== null) throw new Error(`server exited (${proc.exitCode}): ${output}`);
    try {
      return (await fetch(`${base}/health`)).ok;
    } catch (err) {
      return false;
    }
  });
  return {
    root,
    a2aHome,
    pluginsDir,
    port,
    base,
    env,
    proc,
    explain: (err) => {
      const cause = err.cause ? ` (${err.cause.code || err.cause.message})` : '';
      err.message += `${cause}\nserver: exit code ${proc.exitCode}, signal ${proc.signalCode}, output: ${output.slice(-1500)}`;
      return err;
    },
    stop: async () => {
      if (proc.exitCode !== null) return;
      const done = new Promise((resolve) => proc.once('exit', resolve));
      stopProc(proc);
      await Promise.race([done, new Promise((r) => setTimeout(r, 3000))]);
      if (proc.exitCode === null) {
        try { proc.kill('SIGKILL'); } catch (err) {}
      }
    }
  };
}

function runNode(scriptPath, args, env, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf-8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf-8'); });
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (err) {}
      reject(new Error(`Command timed out: ${scriptPath} ${args.join(' ')}`));
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

function runPluginsSnippet(code, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', code], {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf-8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf-8'); });
    child.on('error', reject);
    child.on('close', (codeNum) => resolve({ code: codeNum, stdout, stderr }));
  });
}

function rawHttpGet(port, reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method: 'GET' }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf-8')
      }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('checkManifest validates every field, strips extras, and rejects bad values', () => {
  const { checkManifest, PluginError } = require('../src/plugins');

  const cleaned = checkManifest({
    ...sampleManifest(),
    reads: ['tasks', 'tasks', 'sessions'],
    extraField: 'should-be-dropped',
    nested: { a: 1 }
  });
  assert.deepStrictEqual(Object.keys(cleaned).sort(), [
    'accent', 'art', 'author', 'homepage', 'id', 'license', 'name', 'reads', 'services', 'summary', 'version'
  ]);
  assert.deepStrictEqual(cleaned.reads, ['tasks', 'sessions']);
  assert.strictEqual(cleaned.extraField, undefined);

  const minimal = checkManifest({
    id: 'abc',
    name: 'A',
    version: '0.1.0',
    summary: 'S',
    author: 'Me',
    license: 'MIT',
    reads: []
  });
  assert.strictEqual(minimal.homepage, null);
  assert.strictEqual(minimal.accent, null);
  assert.strictEqual(minimal.art, null);
  assert.deepStrictEqual(minimal.reads, []);
  assert.deepStrictEqual(minimal.services, []);

  const invalidCases = [
    null,
    [],
    sampleManifest({ id: '' }),
    sampleManifest({ id: 'ab' }),
    sampleManifest({ id: '-abc' }),
    sampleManifest({ id: 'Upper' }),
    sampleManifest({ id: '../x' }),
    sampleManifest({ id: 'x/y' }),
    sampleManifest({ id: 'a'.repeat(41) }),
    sampleManifest({ name: '' }),
    sampleManifest({ name: 'a'.repeat(41) }),
    sampleManifest({ name: 'bad\nname' }),
    sampleManifest({ name: 'bad\x00name' }),
    sampleManifest({ version: 'v1.0.0' }),
    sampleManifest({ version: '1.0' }),
    sampleManifest({ summary: 'a'.repeat(161) }),
    sampleManifest({ summary: 'line1\rline2' }),
    sampleManifest({ author: '' }),
    sampleManifest({ author: 'a'.repeat(61) }),
    sampleManifest({ license: '' }),
    sampleManifest({ license: 'a'.repeat(61) }),
    sampleManifest({ homepage: 'http://example.com' }),
    sampleManifest({ homepage: 'javascript:alert(1)' }),
    sampleManifest({ homepage: 'https://user:pass@example.com' }),
    sampleManifest({ reads: 'tasks' }),
    sampleManifest({ reads: ['tasks', 'secrets'] }),
    sampleManifest({ accent: 'red' }),
    sampleManifest({ accent: '#12345' }),
    sampleManifest({ accent: '#123456;color:red' }),
    sampleManifest({ art: '<div>not svg</div>' }),
    sampleManifest({ art: '<svg>' + 'x'.repeat(12 * 1024) + '</svg>' }),
    sampleManifest({ art: '<svg>\x00</svg>' })
  ];

  for (const candidate of invalidCases) {
    assert.throws(
      () => checkManifest(candidate),
      (err) => err instanceof PluginError && err.code === 400,
      `expected rejection for ${JSON.stringify(candidate)?.slice(0, 80)}`
    );
  }
});

test('end-to-end HTTP API: list, install, frame headers without token, update, wrong checksum keeps old version, tampered disk file, auth and removal', async () => {
  const htmlV1 = Buffer.from('<!doctype html><meta charset="utf-8"><title>V1</title><body>__A2A_TOKEN__ v1</body>', 'utf-8');
  const htmlV2 = Buffer.from('<!doctype html><meta charset="utf-8"><title>V2</title><body>updated v2</body>', 'utf-8');
  const htmlBadUtf8 = Buffer.from([0x3c, 0x68, 0x31, 0x3e, 0xff, 0xfe, 0x3c, 0x2f, 0x68, 0x31, 0x3e]);
  const htmlShared = Buffer.from('<!doctype html><body>shared</body>', 'utf-8');

  let officeVersion = '1.0.0';
  let officeHtml = htmlV1;
  let officeMarketHtml = htmlV1;
  let marketDelayMs = 80;
  let downloadDelayMs = 0;

  const market = await startMarketServer((req, res) => {
    const respond = () => {
      if (req.url === '/market.json') {
        const officeEntry = makeMarketEntry(sampleManifest({ id: 'agent-office', name: 'Agent Office', version: officeVersion }), officeMarketHtml);
        const dupOffice = makeMarketEntry(sampleManifest({ id: 'agent-office', name: 'Duplicate Office', version: '9.9.9' }), htmlV2);
        const invalidEntry = { id: 'BAD_ID', name: 'Broken' };
        const bigEntry = { ...sampleManifest({ id: 'too-big', name: 'Too Big' }), bytes: 100, sha256: sha256(Buffer.alloc(100, 0x61)) };
        const badUtf8Entry = makeMarketEntry(sampleManifest({ id: 'bad-utf8', name: 'Bad UTF8' }), htmlBadUtf8);
        const redirectEntry = makeMarketEntry(sampleManifest({ id: 'bad-redirect', name: 'Bad Redirect' }), htmlV1);
        const sharedEntry = makeMarketEntry(sampleManifest({ id: 'shared-dl', name: 'Shared Download' }), htmlShared);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          schema: 1,
          plugins: [officeEntry, dupOffice, invalidEntry, bigEntry, badUtf8Entry, redirectEntry, sharedEntry]
        }));
        return;
      }
      if (req.url === '/agent-office/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(officeHtml);
        return;
      }
      if (req.url === '/too-big/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Transfer-Encoding': 'chunked' });
        const chunk = Buffer.alloc(64 * 1024, 0x61);
        for (let i = 0; i < 17; i++) res.write(chunk);
        res.end();
        return;
      }
      if (req.url === '/bad-utf8/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(htmlBadUtf8);
        return;
      }
      if (req.url === '/bad-redirect/index.html') {
        res.writeHead(302, { Location: 'http://example.com/evil.html' });
        res.end();
        return;
      }
      if (req.url === '/shared-dl/index.html') {
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(htmlShared);
        }, downloadDelayMs);
        return;
      }
      res.writeHead(404);
      res.end('missing');
    };
    if (req.url === '/market.json' && marketDelayMs > 0) setTimeout(respond, marketDelayMs);
    else respond();
  });

  const srv = await startPanelServer(market.url);
  try {
    const installedOnly = await fetch(`${srv.base}/api/plugins?installed=1`);
    assert.strictEqual(installedOnly.status, 200);
    assert.deepStrictEqual(await installedOnly.json(), { installed: [] });
    assert.strictEqual(market.hits.length, 0);

    const [p1, p2, p3] = await Promise.all([
      fetch(`${srv.base}/api/plugins`).then((r) => r.json()),
      fetch(`${srv.base}/api/plugins`).then((r) => r.json()),
      fetch(`${srv.base}/api/plugins`).then((r) => r.json())
    ]);
    assert.strictEqual(market.hits.filter((u) => u === '/market.json').length, 1);
    assert.strictEqual(p1.market.state, 'ok');
    assert.strictEqual(p1.market.error, null);
    assert.ok(p1.market.fetchedAt);
    assert.strictEqual(p1.market.plugins.filter((p) => p.id === 'agent-office').length, 1);
    assert.strictEqual(p1.market.plugins.some((p) => p.id === 'BAD_ID'), false);
    assert.strictEqual(p2.market.plugins.length, p1.market.plugins.length);
    assert.strictEqual(p3.market.plugins.length, p1.market.plugins.length);

    await fetch(`${srv.base}/api/plugins`);
    await fetch(`${srv.base}/api/plugins?refresh=1`);
    assert.strictEqual(market.hits.filter((u) => u === '/market.json').length, 1);

    assert.strictEqual((await fetch(`${srv.base}/api/plugins/agent-office/install`, { method: 'POST' })).status, 401);
    assert.strictEqual((await fetch(`${srv.base}/api/plugins/agent-office/install`, {
      method: 'POST',
      headers: { 'X-A2A-Token': TOKEN, Origin: 'https://evil.example' }
    })).status, 403);
    assert.strictEqual((await fetch(`${srv.base}/api/plugins/agent-office`, { method: 'DELETE' })).status, 401);
    assert.strictEqual((await fetch(`${srv.base}/api/plugins/agent-office`, {
      method: 'DELETE',
      headers: { 'X-A2A-Token': TOKEN, Origin: 'https://evil.example' }
    })).status, 403);

    for (const badPath of [
      '/api/plugins/UPPER/install',
      '/api/plugins/..%2fx/install',
      '/api/plugins/x/y/install',
      '/api/plugins//install'
    ]) {
      const badRes = await fetch(`${srv.base}${badPath}`, { method: 'POST', headers: { 'X-A2A-Token': TOKEN } });
      assert.strictEqual(badRes.status, 400, badPath);
      assert.ok((await badRes.json()).error);
    }

    const notFound = await fetch(`${srv.base}/api/plugins/not-in-market/install`, {
      method: 'POST',
      headers: { 'X-A2A-Token': TOKEN }
    });
    assert.strictEqual(notFound.status, 404);

    const sseController = new AbortController();
    const sseEvents = [];
    const ssePromise = (async () => {
      try {
        const res = await fetch(`${srv.base}/api/events`, { signal: sseController.signal });
        const decoder = new TextDecoder();
        let buf = '';
        for await (const chunk of res.body) {
          buf += decoder.decode(chunk, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n\n')) !== -1) {
            const block = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            const evLine = block.split('\n').find((l) => l.startsWith('event:'));
            if (evLine) sseEvents.push(evLine.slice(6).trim());
          }
        }
      } catch (err) {}
    })();
    await waitFor(() => sseEvents.includes('hello'));

    const installRes = await fetch(`${srv.base}/api/plugins/agent-office/install`, {
      method: 'POST',
      headers: { 'X-A2A-Token': TOKEN }
    });
    assert.strictEqual(installRes.status, 200);
    const { plugin } = await installRes.json();
    assert.strictEqual(plugin.id, 'agent-office');
    assert.strictEqual(plugin.version, '1.0.0');
    assert.strictEqual(plugin.source, 'market');
    assert.strictEqual(plugin.bytes, htmlV1.length);
    assert.strictEqual(plugin.sha256, sha256(htmlV1));
    assert.ok(plugin.installedAt);
    await waitFor(() => sseEvents.includes('plugins'));
    sseController.abort();
    await ssePromise;

    if (!IS_WIN) {
      const dirMode = fs.statSync(path.join(srv.pluginsDir, 'agent-office')).mode & 0o777;
      const jsonMode = fs.statSync(path.join(srv.pluginsDir, 'agent-office', 'plugin.json')).mode & 0o777;
      const htmlMode = fs.statSync(path.join(srv.pluginsDir, 'agent-office', 'index.html')).mode & 0o777;
      assert.strictEqual(dirMode, 0o700);
      assert.strictEqual(jsonMode, 0o600);
      assert.strictEqual(htmlMode, 0o600);
    }

    const redirectRes = await rawHttpGet(srv.port, '/dashboard/plugins/agent-office');
    assert.strictEqual(redirectRes.status, 308);
    assert.strictEqual(redirectRes.headers.location, '/dashboard/plugins/agent-office/');

    const pageRes = await rawHttpGet(srv.port, '/dashboard/plugins/agent-office/');
    assert.strictEqual(pageRes.status, 200);
    assert.strictEqual(pageRes.headers['content-type'], 'text/html; charset=utf-8');
    assert.strictEqual(pageRes.headers['cache-control'], 'no-store');
    assert.strictEqual(pageRes.headers['x-content-type-options'], 'nosniff');
    assert.strictEqual(pageRes.headers['referrer-policy'], 'no-referrer');
    assert.strictEqual(pageRes.headers['x-frame-options'], 'SAMEORIGIN');
    assert.strictEqual(pageRes.headers['cross-origin-resource-policy'], 'same-origin');
    assert.strictEqual(pageRes.headers['permissions-policy'], EXPECTED_PERMISSIONS);
    assert.match(pageRes.headers['content-security-policy'], EXPECTED_CSP);
    assert.strictEqual(pageRes.headers['connection-allowlist'], '()');
    assert.strictEqual(pageRes.headers['x-dns-prefetch-control'], 'off');
    assert.strictEqual(pageRes.body.split(GUARD).join(''), htmlV1.toString('utf-8'));
    assert.ok(!pageRes.body.includes(TOKEN));
    assert.ok(pageRes.body.includes('__A2A_TOKEN__'));

    for (const missingPage of ['/dashboard/plugins/missing-one/', '/dashboard/plugins/UPPER/', '/dashboard/plugins/agent-office/extra']) {
      const r = await rawHttpGet(srv.port, missingPage);
      assert.strictEqual(r.status, 404, missingPage);
      assert.match(r.headers['content-type'], /^text\/plain/);
      assert.ok(!r.body.includes(TOKEN));
    }

    const tooBig = await fetch(`${srv.base}/api/plugins/too-big/install`, { method: 'POST', headers: { 'X-A2A-Token': TOKEN } });
    assert.strictEqual(tooBig.status, 502);
    assert.match((await tooBig.json()).error, /larger than/);

    const badUtf8 = await fetch(`${srv.base}/api/plugins/bad-utf8/install`, { method: 'POST', headers: { 'X-A2A-Token': TOKEN } });
    assert.strictEqual(badUtf8.status, 502);
    assert.match((await badUtf8.json()).error, /UTF-8/);

    const badRedir = await fetch(`${srv.base}/api/plugins/bad-redirect/install`, { method: 'POST', headers: { 'X-A2A-Token': TOKEN } });
    assert.strictEqual(badRedir.status, 502);
    assert.match((await badRedir.json()).error, /https/i);

    downloadDelayMs = 120;
    const beforeShared = market.hits.filter((u) => u === '/shared-dl/index.html').length;
    const [d1, d2] = await Promise.all([
      fetch(`${srv.base}/api/plugins/shared-dl/install`, { method: 'POST', headers: { 'X-A2A-Token': TOKEN } }),
      fetch(`${srv.base}/api/plugins/shared-dl/install`, { method: 'POST', headers: { 'X-A2A-Token': TOKEN } })
    ]);
    assert.strictEqual(d1.status, 200);
    assert.strictEqual(d2.status, 200);
    assert.strictEqual(market.hits.filter((u) => u === '/shared-dl/index.html').length - beforeShared, 1);

    officeHtml = Buffer.from('<!doctype html><body>tampered bytes</body>', 'utf-8');
    const badHash = await fetch(`${srv.base}/api/plugins/agent-office/install`, { method: 'POST', headers: { 'X-A2A-Token': TOKEN } });
    assert.strictEqual(badHash.status, 502);
    const stillV1 = await rawHttpGet(srv.port, '/dashboard/plugins/agent-office/');
    assert.strictEqual(stillV1.status, 200);
    assert.strictEqual(stillV1.body, htmlV1.toString('utf-8'));

    officeVersion = '2.0.0';
    officeHtml = htmlV2;
    officeMarketHtml = htmlV2;
    marketDelayMs = 0;

    await new Promise((r) => setTimeout(r, 5100));
    const refreshed = await (await fetch(`${srv.base}/api/plugins?refresh=1`)).json();
    const offer = refreshed.market.plugins.find((p) => p.id === 'agent-office');
    assert.strictEqual(offer.version, '2.0.0');
    assert.strictEqual(offer.installedVersion, '1.0.0');
    assert.strictEqual(offer.updateAvailable, true);

    const updatedRes = await fetch(`${srv.base}/api/plugins/agent-office/install`, {
      method: 'POST',
      headers: { 'X-A2A-Token': TOKEN }
    });
    assert.strictEqual(updatedRes.status, 200);
    assert.strictEqual((await updatedRes.json()).plugin.version, '2.0.0');
    const pageV2 = await rawHttpGet(srv.port, '/dashboard/plugins/agent-office/');
    assert.strictEqual(pageV2.status, 200);
    assert.strictEqual(pageV2.body, htmlV2.toString('utf-8'));

    fs.writeFileSync(path.join(srv.pluginsDir, 'agent-office', 'index.html'), '<!doctype html><body>edited on disk</body>');
    const refusedTampered = await rawHttpGet(srv.port, '/dashboard/plugins/agent-office/');
    assert.strictEqual(refusedTampered.status, 404);
    assert.ok(!refusedTampered.body.includes('edited on disk'));

    const delRes = await fetch(`${srv.base}/api/plugins/agent-office`, {
      method: 'DELETE',
      headers: { 'X-A2A-Token': TOKEN }
    });
    assert.strictEqual(delRes.status, 200);
    assert.deepStrictEqual(await delRes.json(), { removed: true });
    assert.strictEqual(fs.existsSync(path.join(srv.pluginsDir, 'agent-office')), false);

    const delAgain = await fetch(`${srv.base}/api/plugins/agent-office`, {
      method: 'DELETE',
      headers: { 'X-A2A-Token': TOKEN }
    });
    assert.strictEqual(delAgain.status, 404);
  } catch (err) {
    throw srv.explain(err);
  } finally {
    await srv.stop();
    await market.close();
  }
});

test('market down keeps the last good list, and market redirect to a forbidden address fails cleanly', async () => {
  const html = Buffer.from('<!doctype html><body>ok</body>', 'utf-8');
  let mode = 'ok';
  const market = await startMarketServer((req, res) => {
    if (mode === 'redirect') {
      res.writeHead(302, { Location: 'http://example.com/market.json' });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      schema: 1,
      plugins: [makeMarketEntry(sampleManifest({ id: 'keep-me', name: 'Keep Me', version: '1.0.0' }), html)]
    }));
  });

  const srv = await startPanelServer(market.url);
  try {
    const first = await (await fetch(`${srv.base}/api/plugins`)).json();
    assert.strictEqual(first.market.state, 'ok');
    assert.strictEqual(first.market.plugins.length, 1);
    const firstFetchedAt = first.market.fetchedAt;

    await market.close();
    await new Promise((r) => setTimeout(r, 5100));

    const down = await (await fetch(`${srv.base}/api/plugins?refresh=1`)).json();
    assert.strictEqual(down.market.state, 'error');
    assert.ok(down.market.error && down.market.error.length > 0);
    assert.strictEqual(down.market.fetchedAt, firstFetchedAt);
    assert.strictEqual(down.market.plugins.length, 1);
    assert.strictEqual(down.market.plugins[0].id, 'keep-me');
  } finally {
    await srv.stop();
  }

  mode = 'redirect';
  const redirMarket = await startMarketServer((req, res) => {
    res.writeHead(302, { Location: 'http://example.com/market.json' });
    res.end();
  });
  const srv2 = await startPanelServer(redirMarket.url);
  try {
    const res = await (await fetch(`${srv2.base}/api/plugins`)).json();
    assert.strictEqual(res.market.state, 'error');
    assert.match(res.market.error, /https/i);
    assert.deepStrictEqual(res.market.plugins, []);
  } finally {
    await srv2.stop();
    await redirMarket.close();
  }
});

test('addFolder, local updateAvailable suppression, and symlink protection', async () => {
  const root = makeTempDir('a2a-plugins-local-');
  const pluginsDir = path.join(root, 'installed-plugins');
  const srcFolder = path.join(root, 'my-plugin');
  fs.mkdirSync(srcFolder, { recursive: true });
  const html = Buffer.from('<!doctype html><body>local v1</body>', 'utf-8');
  fs.writeFileSync(path.join(srcFolder, 'plugin.json'), JSON.stringify(sampleManifest({ id: 'local-one', name: 'Local One', version: '1.0.0' }), null, 2));
  fs.writeFileSync(path.join(srcFolder, 'index.html'), html);

  const market = await startMarketServer((req, res) => {
    const newerHtml = Buffer.from('<!doctype html><body>market v2</body>', 'utf-8');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      schema: 1,
      plugins: [makeMarketEntry(sampleManifest({ id: 'local-one', name: 'Local One', version: '2.0.0' }), newerHtml)]
    }));
  });

  const env = cleanEnv({
    A2A_HOME: root,
    A2A_PLUGINS_DIR: pluginsDir,
    A2A_PLUGIN_MARKET: market.url,
    A2A_SETTINGS_FILE: path.join(root, 'settings.json')
  });

  const added = await runPluginsSnippet(`
    const assert = require('node:assert');
    const plugins = require(${JSON.stringify(path.join(ROOT, 'src', 'plugins.js'))});
    const rec = plugins.addFolder(${JSON.stringify(srcFolder)});
    assert.strictEqual(rec.id, 'local-one');
    assert.strictEqual(rec.source, 'local');
    assert.strictEqual(plugins.list().length, 1);
    assert.strictEqual(plugins.page('local-one').html.toString('utf-8'), '<!doctype html><body>local v1</body>');
    console.log('OK');
  `, env);
  assert.strictEqual(added.code, 0, added.stderr);
  assert.strictEqual(added.stdout.trim(), 'OK');

  const srv = await startPanelServer(market.url, { A2A_PLUGINS_DIR: pluginsDir });
  try {
    const listed = await (await fetch(`${srv.base}/api/plugins`)).json();
    const offer = listed.market.plugins.find((p) => p.id === 'local-one');
    assert.strictEqual(offer.installedVersion, '1.0.0');
    assert.strictEqual(offer.updateAvailable, false);
  } finally {
    await srv.stop();
    await market.close();
  }

  if (!IS_WIN) {
    const linkDir = path.join(root, 'link-plugin');
    fs.symlinkSync(srcFolder, linkDir);

    const fileLinkDir = path.join(root, 'file-link-plugin');
    fs.mkdirSync(fileLinkDir, { recursive: true });
    fs.writeFileSync(path.join(fileLinkDir, 'plugin.json'), JSON.stringify(sampleManifest({ id: 'link-file' }), null, 2));
    fs.symlinkSync(path.join(srcFolder, 'index.html'), path.join(fileLinkDir, 'index.html'));

    const victimDir = path.join(root, 'outside-victim');
    fs.mkdirSync(victimDir, { recursive: true });
    fs.writeFileSync(path.join(victimDir, 'keep.txt'), 'safe');
    fs.symlinkSync(victimDir, path.join(pluginsDir, 'evil-link'));

    const symCheck = await runPluginsSnippet(`
      const assert = require('node:assert');
      const plugins = require(${JSON.stringify(path.join(ROOT, 'src', 'plugins.js'))});
      assert.throws(() => plugins.addFolder(${JSON.stringify(linkDir)}), (e) => e instanceof plugins.PluginError && e.code === 400);
      assert.throws(() => plugins.addFolder(${JSON.stringify(fileLinkDir)}), (e) => e instanceof plugins.PluginError && e.code === 400);
      assert.strictEqual(plugins.list().some((p) => p.id === 'evil-link'), false);
      assert.strictEqual(plugins.page('evil-link'), null);
      assert.throws(() => plugins.remove('evil-link'), (e) => e instanceof plugins.PluginError && e.code === 400);
      console.log('SYMLINK_OK');
    `, env);
    assert.strictEqual(symCheck.code, 0, symCheck.stderr);
    assert.strictEqual(symCheck.stdout.trim(), 'SYMLINK_OK');
    assert.strictEqual(fs.readFileSync(path.join(victimDir, 'keep.txt'), 'utf-8'), 'safe');
  }
});

test('CLI plugin commands work without a server and return proper exit codes', async () => {
  const root = makeTempDir('a2a-plugins-cli-');
  const pluginsDir = path.join(root, 'installed-plugins');
  const localFolder = path.join(root, 'local-cli-plugin');
  fs.mkdirSync(localFolder, { recursive: true });
  const localHtml = Buffer.from('<!doctype html><body>from cli local</body>', 'utf-8');
  fs.writeFileSync(path.join(localFolder, 'plugin.json'), JSON.stringify(sampleManifest({ id: 'cli-local', name: 'CLI Local' }), null, 2));
  fs.writeFileSync(path.join(localFolder, 'index.html'), localHtml);

  const marketHtml = Buffer.from('<!doctype html><body>from cli market</body>', 'utf-8');
  const market = await startMarketServer((req, res) => {
    if (req.url === '/market.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        schema: 1,
        plugins: [makeMarketEntry(sampleManifest({ id: 'cli-market', name: 'CLI Market' }), marketHtml)]
      }));
      return;
    }
    if (req.url === '/cli-market/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(marketHtml);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const env = cleanEnv({
    HOME: root,
    USERPROFILE: root,
    A2A_HOME: root,
    A2A_PLUGINS_DIR: pluginsDir,
    A2A_PLUGIN_MARKET: market.url,
    A2A_SETTINGS_FILE: path.join(root, 'settings.json')
  });

  try {
    const listedEmpty = await runNode(CLI_PATH, ['plugin', 'list'], env);
    assert.strictEqual(listedEmpty.code, 0, listedEmpty.stderr);
    assert.ok(listedEmpty.stdout.includes('No plugins installed'));
    assert.ok(listedEmpty.stdout.includes('cli-market'));

    const installed = await runNode(CLI_PATH, ['plugin', 'install', 'cli-market'], env);
    assert.strictEqual(installed.code, 0, installed.stderr);
    assert.ok(installed.stdout.includes('cli-market'));

    const added = await runNode(CLI_PATH, ['plugin', 'add', localFolder], env);
    assert.strictEqual(added.code, 0, added.stderr);
    assert.ok(added.stdout.includes('cli-local'));

    const listedFull = await runNode(CLI_PATH, ['plugin', 'list'], env);
    assert.strictEqual(listedFull.code, 0, listedFull.stderr);
    assert.ok(listedFull.stdout.includes('Installed plugins (2)'));
    assert.ok(listedFull.stdout.includes('cli-market'));
    assert.ok(listedFull.stdout.includes('cli-local'));

    const removed = await runNode(CLI_PATH, ['plugin', 'remove', 'cli-market'], env);
    assert.strictEqual(removed.code, 0, removed.stderr);
    assert.ok(removed.stdout.includes('cli-market'));

    const removeMissing = await runNode(CLI_PATH, ['plugin', 'remove', 'cli-market'], env);
    assert.strictEqual(removeMissing.code, 1);
    assert.ok(removeMissing.stderr.includes('not installed'));

    const badSub = await runNode(CLI_PATH, ['plugin', 'bogus'], env);
    assert.strictEqual(badSub.code, 1);
    assert.ok(badSub.stderr.includes('Unknown plugin command'));

    const missingArg = await runNode(CLI_PATH, ['plugin', 'install'], env);
    assert.strictEqual(missingArg.code, 1);

    const missingFolder = await runNode(CLI_PATH, ['plugin', 'add', path.join(root, 'nope')], env);
    assert.strictEqual(missingFolder.code, 1);
  } finally {
    await market.close();
  }
});

test('scripts/build-market.js builds deterministic market.json, supports empty markets, validates folders, and checks drift with --check', async () => {
  const env = cleanEnv();

  const emptyDir = makeTempDir('a2a-market-empty-');
  const emptyBuild = await runNode(BUILD_MARKET_PATH, [emptyDir], env);
  assert.strictEqual(emptyBuild.code, 0, emptyBuild.stderr);
  const emptyText = fs.readFileSync(path.join(emptyDir, 'market.json'), 'utf-8');
  assert.strictEqual(emptyText, '{\n  "schema": 1,\n  "plugins": []\n}\n');
  const emptyCheck = await runNode(BUILD_MARKET_PATH, [emptyDir, '--check'], env);
  assert.strictEqual(emptyCheck.code, 0, emptyCheck.stderr);

  const marketDir = makeTempDir('a2a-market-full-');
  const betaHtml = Buffer.from('<!doctype html><body>beta</body>', 'utf-8');
  const alphaHtml = Buffer.from('<!doctype html><body>alpha</body>', 'utf-8');
  fs.mkdirSync(path.join(marketDir, 'beta-one'));
  fs.mkdirSync(path.join(marketDir, 'alpha-one'));
  fs.writeFileSync(path.join(marketDir, 'beta-one', 'plugin.json'), JSON.stringify(sampleManifest({ id: 'beta-one', name: 'Beta' }), null, 2));
  fs.writeFileSync(path.join(marketDir, 'beta-one', 'index.html'), betaHtml);
  fs.writeFileSync(path.join(marketDir, 'alpha-one', 'plugin.json'), JSON.stringify(sampleManifest({ id: 'alpha-one', name: 'Alpha' }), null, 2));
  fs.writeFileSync(path.join(marketDir, 'alpha-one', 'index.html'), alphaHtml);

  const checkMissing = await runNode(BUILD_MARKET_PATH, [marketDir, '--check'], env);
  assert.strictEqual(checkMissing.code, 1);
  assert.strictEqual(fs.existsSync(path.join(marketDir, 'market.json')), false);

  const built1 = await runNode(BUILD_MARKET_PATH, [marketDir], env);
  assert.strictEqual(built1.code, 0, built1.stderr);
  const text1 = fs.readFileSync(path.join(marketDir, 'market.json'), 'utf-8');
  assert.ok(text1.endsWith('\n'));
  const parsed = JSON.parse(text1);
  assert.strictEqual(parsed.schema, 1);
  assert.deepStrictEqual(parsed.plugins.map((p) => p.id), ['alpha-one', 'beta-one']);
  assert.strictEqual(parsed.plugins[0].bytes, alphaHtml.length);
  assert.strictEqual(parsed.plugins[0].sha256, sha256(alphaHtml));
  assert.strictEqual(parsed.plugins[1].bytes, betaHtml.length);
  assert.strictEqual(parsed.plugins[1].sha256, sha256(betaHtml));
  assert.strictEqual(parsed.generatedAt, undefined);
  assert.strictEqual(parsed.builtAt, undefined);

  const built2 = await runNode(BUILD_MARKET_PATH, [marketDir], env);
  assert.strictEqual(built2.code, 0, built2.stderr);
  assert.strictEqual(fs.readFileSync(path.join(marketDir, 'market.json'), 'utf-8'), text1);

  const checkOk = await runNode(BUILD_MARKET_PATH, [marketDir, '--check'], env);
  assert.strictEqual(checkOk.code, 0, checkOk.stderr);

  fs.writeFileSync(path.join(marketDir, 'alpha-one', 'index.html'), '<!doctype html><body>changed</body>');
  const checkDrift = await runNode(BUILD_MARKET_PATH, [marketDir, '--check'], env);
  assert.strictEqual(checkDrift.code, 1);
  assert.strictEqual(fs.readFileSync(path.join(marketDir, 'market.json'), 'utf-8'), text1);

  const mismatchDir = makeTempDir('a2a-market-mismatch-');
  fs.mkdirSync(path.join(mismatchDir, 'wrong-folder'));
  fs.writeFileSync(path.join(mismatchDir, 'wrong-folder', 'plugin.json'), JSON.stringify(sampleManifest({ id: 'right-id' })));
  fs.writeFileSync(path.join(mismatchDir, 'wrong-folder', 'index.html'), alphaHtml);
  const mismatchRes = await runNode(BUILD_MARKET_PATH, [mismatchDir], env);
  assert.strictEqual(mismatchRes.code, 1);
  assert.match(mismatchRes.stderr, /folder name must match/);

  const oversizeDir = makeTempDir('a2a-market-big-');
  fs.mkdirSync(path.join(oversizeDir, 'huge-one'));
  fs.writeFileSync(path.join(oversizeDir, 'huge-one', 'plugin.json'), JSON.stringify(sampleManifest({ id: 'huge-one' })));
  fs.writeFileSync(path.join(oversizeDir, 'huge-one', 'index.html'), Buffer.alloc(1024 * 1024 + 1, 0x61));
  const oversizeRes = await runNode(BUILD_MARKET_PATH, [oversizeDir], env);
  assert.strictEqual(oversizeRes.code, 1);
  assert.match(oversizeRes.stderr, /larger than 1 MB/);
});

test('the guard comes before every script, and only guarded scripts are allowed', () => {
  const { html, headers } = guardPage('<!doctype html>\r\n<script>one()</script><script type="module">\r\n"use strict";two()</script><script type="application/json">{"three":3}</script><SCRIPT>four()</SCRIPT >');
  const text = html.toString();
  assert.ok(text.includes(`<script>${GUARD}one()</script>`));
  assert.ok(text.includes(`<script type="module">"use strict";${GUARD}\n"use strict";two()</script>`));
  assert.ok(text.includes('<script type="application/json">{"three":3}</script>'));
  assert.ok(text.includes(`${GUARD}four()</script>`));
  assert.ok(!text.includes('\r'));
  const allowed = headers['Content-Security-Policy'].match(/'sha256-[^']+'/g);
  const expected = [`${GUARD}one()`, `"use strict";${GUARD}\n"use strict";two()`, `${GUARD}four()`].map((code) => `'sha256-${crypto.createHash('sha256').update(code).digest('base64')}'`);
  assert.deepStrictEqual(allowed, expected);
  assert.ok(!headers['Content-Security-Policy'].includes("script-src 'unsafe-inline'"));
  assert.ok(guardPage('<p>no script</p>').headers['Content-Security-Policy'].includes("script-src 'none'"));
});

test('plugins also start when git gave the panel Windows line endings', () => {
  const dir = makeTempDir('a2a-plugin-crlf-');
  const source = fs.readFileSync(path.join(ROOT, 'src', 'plugin-guard.js'), 'utf-8').replace(/\r?\n/g, '\r\n');
  fs.writeFileSync(path.join(dir, 'plugin-guard.js'), source);
  const { html, headers } = require(path.join(dir, 'plugin-guard.js')).guardPage('<script>\r\none()\r\n</script>');
  const text = html.toString();
  assert.ok(!text.includes('\r'));
  const asTheBrowserReadsIt = text.replace(/\r\n?/g, '\n').match(/<script>([\s\S]*)<\/script>/)[1];
  assert.ok(headers['Content-Security-Policy'].includes(`'sha256-${crypto.createHash('sha256').update(asTheBrowserReadsIt).digest('base64')}'`));
});

test('pages with links, frames, outside scripts or strange characters are refused', () => {
  for (const html of ['<a href="x">', '<A\nHREF=x>', '<link rel=preconnect href=//x>', '<iframe/srcdoc=x>', '<object data=x>', '<embed src=x>', '<base href=x>', '<area href=x>', '<frameset>', '<script src="https://x">', "<script async src='x'>".concat('</script>'), 'a\0b']) {
    const page = html.startsWith('<script src') ? `${html}</script>` : html;
    assert.ok(pageProblem(page), page);
  }
  for (const html of ['<article><aside><abbr>fine</abbr></aside></article>', '<audio></audio><b>1 <a2</b>', '<script>const linked = 1 < 2;</script>', '<basefont>']) assert.strictEqual(pageProblem(html), null, html);
});

test('the guard takes away links, frames, connections and new documents, and leaves the rest alone', async () => {
  const home = makeTempDir('a2a-plugin-guard-');
  const code = `
    const assert = require('node:assert');
    const { guard, BANNED_TAGS } = require('./src/plugin-guard');
    class Element {
      constructor(name) { this.name = name; this.html = ''; }
      get localName() { return this.name; }
      get innerHTML() { return this.html; }
      set innerHTML(html) { this.html = html; }
      get outerHTML() { return this.html; }
      set outerHTML(html) { this.html = html; }
      insertAdjacentHTML(place, html) { this.html += html; }
      setHTMLUnsafe(html) { this.html = html; }
      setHTML(html) { this.html = html; }
    }
    class ShadowRoot { get innerHTML() { return this.html; } set innerHTML(html) { this.html = html; } setHTMLUnsafe(html) { this.html = html; } }
    class Document {
      createElement(name) { return new Element(String(name).toLowerCase()); }
      createElementNS(space, name) { return new Element(String(name)); }
      write() {} writeln() {} execCommand() {}
      static parseHTMLUnsafe() {}
    }
    class DOMImplementation { createDocument() {} }
    class Range { createContextualFragment(html) { return html; } }
    let policy = null;
    const trustedTypes = { createPolicy(name, rules) { assert.strictEqual(name, 'default'); policy = rules; } };
    Object.assign(globalThis, { Element, ShadowRoot, Document, DOMImplementation, Range, trustedTypes, RTCPeerConnection: class {}, webkitRTCPeerConnection: class {}, DOMParser: class {}, HTMLAnchorElement: class {}, HTMLDivElement: class {} });
    guard(BANNED_TAGS);
    const first = Document.prototype.createElement;
    guard(BANNED_TAGS);
    assert.strictEqual(Document.prototype.createElement, first);

    for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'DOMParser', 'HTMLAnchorElement']) {
      assert.strictEqual(globalThis[name], undefined, name);
      assert.strictEqual(Reflect.set(globalThis, name, 1), false, name);
    }
    assert.ok(HTMLDivElement);

    const page = new Document();
    const box = page.createElement('div');
    const shadow = new ShadowRoot();
    const range = new Range();
    const refused = (what, run) => assert.throws(run, (err) => err instanceof TypeError && /is not available in plugins/.test(err.message), what);
    for (const tag of BANNED_TAGS) {
      refused(tag, () => page.createElement(tag.toUpperCase()));
      refused(tag, () => page.createElementNS('http://www.w3.org/2000/svg', tag));
      for (const end of ['>', ' x>', '/>', '\\n>', '\\t>']) refused(tag + end, () => { box.innerHTML = '<b></b><' + tag + end; });
    }
    const link = '<p><A href=x>';
    refused('outerHTML', () => { box.outerHTML = link; });
    refused('shadow', () => { shadow.innerHTML = link; });
    refused('insertAdjacentHTML', () => box.insertAdjacentHTML('beforeend', link));
    refused('setHTMLUnsafe', () => box.setHTMLUnsafe(link));
    refused('shadow setHTMLUnsafe', () => shadow.setHTMLUnsafe(link));
    refused('fragment', () => range.createContextualFragment(link));
    refused('policy', () => policy.createHTML(link));
    refused('setHTML', () => box.setHTML('<b>'));
    refused('write', () => page.write('x'));
    refused('writeln', () => page.writeln('x'));
    refused('execCommand', () => page.execCommand('createLink'));
    refused('createDocument', () => new DOMImplementation().createDocument());
    refused('parseHTMLUnsafe', () => Document.parseHTMLUnsafe('x'));
    assert.strictEqual(box.innerHTML, '');

    const fine = '<article><abbr>1 <a2 and <b>bold</b></abbr></article>';
    assert.strictEqual(page.createElement('canvas').localName, 'canvas');
    box.innerHTML = fine;
    assert.strictEqual(box.innerHTML, fine);
    box.insertAdjacentHTML('beforeend', '<i></i>');
    assert.strictEqual(box.innerHTML, fine + '<i></i>');
    assert.strictEqual(range.createContextualFragment(fine), fine);
    assert.strictEqual(policy.createHTML(fine), fine);
    console.log('all checked');
  `;
  const result = await runPluginsSnippet(code, cleanEnv({ A2A_HOME: home, HOME: home }));
  assert.strictEqual(result.stderr, '');
  assert.strictEqual(result.stdout.trim(), 'all checked');
});

test('a folder that is not a proper plugin is refused with the reason', { skip: IS_WIN && 'symbolic links need extra rights on Windows' }, async () => {
  const home = makeTempDir('a2a-plugin-refused-');
  const page = '<!doctype html><p>hi</p>';
  const folder = (name, files) => {
    const dir = path.join(home, name);
    fs.mkdirSync(dir);
    for (const [file, content] of Object.entries(files)) {
      if (content === 'folder') fs.mkdirSync(path.join(dir, file));
      else fs.writeFileSync(path.join(dir, file), content);
    }
    return dir;
  };
  const manifest = JSON.stringify(sampleManifest());
  const withHomepage = (homepage) => folder(`homepage-${Math.random().toString(16).slice(2)}`, { 'plugin.json': JSON.stringify(sampleManifest({ homepage })), 'index.html': page });
  fs.writeFileSync(path.join(home, 'file.txt'), 'x');
  fs.symlinkSync(home, path.join(home, 'linked'));
  const cases = [
    ['', 'Folder path is required'],
    [path.join(home, 'nowhere'), 'Folder not found'],
    [path.join(home, 'file.txt', 'inside'), 'Could not read folder'],
    [path.join(home, 'file.txt'), 'Path is not a folder'],
    [path.join(home, 'linked'), 'Plugin folder cannot be a symbolic link'],
    [folder('empty', {}), 'plugin.json not found in folder'],
    [folder('manifest-folder', { 'plugin.json': 'folder' }), 'plugin.json must be a regular file'],
    [folder('manifest-large', { 'plugin.json': ' '.repeat(300 * 1024) }), 'plugin.json is too large'],
    [folder('no-page', { 'plugin.json': manifest }), 'index.html not found in folder'],
    [folder('page-folder', { 'plugin.json': manifest, 'index.html': 'folder' }), 'index.html must be a regular file'],
    [folder('page-large', { 'plugin.json': manifest, 'index.html': 'x'.repeat(1024 * 1024 + 1) }), 'index.html is larger than 1 MB'],
    [folder('not-json', { 'plugin.json': '{', 'index.html': page }), 'plugin.json is not valid JSON'],
    [withHomepage(5), 'homepage must be an https:// address'],
    [withHomepage('  '), 'homepage must be an https:// address'],
    [withHomepage('not an address'), 'homepage must be an https:// address'],
    [withHomepage('http://example.com'), 'homepage must be an https:// address']
  ];
  const code = `
    const plugins = require('./src/plugins');
    const reasons = JSON.parse(process.env.CASES).map((folder) => { try { plugins.addFolder(folder); return 'added'; } catch (err) { return err.message; } });
    for (const id of ['../x', '', null]) { try { plugins.remove(id); reasons.push('removed'); } catch (err) { reasons.push(err.message); } }
    try { plugins.remove('not-there'); } catch (err) { reasons.push(err.message); }
    console.log(JSON.stringify({ reasons, installed: plugins.list() }));
  `;
  const result = await runPluginsSnippet(code, cleanEnv({ A2A_HOME: path.join(home, 'data'), HOME: home, CASES: JSON.stringify(cases.map(([dir]) => dir)) }));
  assert.strictEqual(result.stderr, '');
  const { reasons, installed } = JSON.parse(result.stdout);
  assert.deepStrictEqual(reasons, [...cases.map(([, reason]) => reason), 'Invalid plugin id', 'Invalid plugin id', 'Invalid plugin id', 'Plugin "not-there" is not installed']);
  assert.deepStrictEqual(installed, []);
});

test('a broken market is explained in plain words and never installs anything', async () => {
  const home = makeTempDir('a2a-plugin-broken-');
  const answers = {
    '/teapot': (res) => res.writeHead(418).end('no'),
    '/text': (res) => res.end('hello'),
    '/old': (res) => res.end(JSON.stringify({ schema: 9, plugins: [] })),
    '/loop': (res) => res.writeHead(302, { location: '/loop' }).end(),
    '/nowhere': (res) => res.writeHead(302).end(),
    '/bad-address': (res) => res.writeHead(302, { location: 'http://[' }).end()
  };
  const market = await startMarketServer((req, res) => answers[req.url](res));
  const cases = [
    ['', 'Plugin market address is empty'],
    [`${market.base}/teapot`, 'Market answered 418'],
    [`${market.base}/text`, 'Market list is not valid JSON'],
    [`${market.base}/old`, 'Market list has an unsupported format'],
    [`${market.base}/loop`, 'Too many redirects'],
    [`${market.base}/nowhere`, 'Redirect response had no location'],
    [`${market.base}/bad-address`, 'Invalid redirect address'],
    ['nonsense', 'Invalid market address'],
    ['https://user:secret@example.com/market.json', 'Market address must not include credentials']
  ];
  const code = `
    const settings = require('./src/settings');
    const plugins = require('./src/plugins');
    const cases = JSON.parse(process.env.CASES);
    let address = '';
    const read = settings.get;
    settings.get = (key) => (key === 'A2A_PLUGIN_MARKET' ? address : read(key));
    (async () => {
      const seen = [];
      for (address of cases) {
        const market = await plugins.market();
        const install = await plugins.install('agent-office').then(() => 'installed', (err) => err.message);
        seen.push([market.state, market.error, install, market.plugins.length]);
      }
      console.log(JSON.stringify({ seen, installed: plugins.list() }));
    })();
  `;
  const result = await runPluginsSnippet(code, cleanEnv({ A2A_HOME: home, HOME: home, CASES: JSON.stringify(cases.map(([address]) => address)) }));
  await market.close();
  assert.strictEqual(result.stderr, '');
  const { seen, installed } = JSON.parse(result.stdout);
  assert.deepStrictEqual(seen, cases.map(([, reason]) => ['error', reason, reason, 0]));
  assert.deepStrictEqual(installed, []);
});

test('an update that cannot be put in place keeps the installed version', async () => {
  const home = makeTempDir('a2a-plugin-restore-');
  const source = path.join(home, 'source');
  fs.mkdirSync(source);
  const write = (version, text) => {
    fs.writeFileSync(path.join(source, 'plugin.json'), JSON.stringify(sampleManifest({ version })));
    fs.writeFileSync(path.join(source, 'index.html'), `<!doctype html><p>${text}</p>`);
  };
  write('1.0.0', 'first');
  const code = `
    const fs = require('node:fs');
    const path = require('node:path');
    const platform = require('./src/platform');
    const move = platform.replaceFile;
    let blocked = false;
    platform.replaceFile = (from, to) => {
      if (blocked && path.basename(from).includes('.tmp-')) throw new Error('disk is full');
      return move(from, to);
    };
    const plugins = require('./src/plugins');
    const source = process.env.SOURCE;
    const { id } = plugins.addFolder(source);
    fs.writeFileSync(path.join(source, 'plugin.json'), fs.readFileSync(path.join(source, 'plugin.json'), 'utf-8').replace('1.0.0', '2.0.0'));
    blocked = true;
    let error = null;
    try { plugins.addFolder(source); } catch (err) { error = err.message; }
    console.log(JSON.stringify({ error, versions: plugins.list().map((item) => item.version), page: plugins.page(id).html.toString().includes('first'), files: fs.readdirSync(plugins.PLUGINS_DIR) }));
  `;
  const result = await runPluginsSnippet(code, cleanEnv({ A2A_HOME: path.join(home, 'data'), HOME: home, SOURCE: source }));
  assert.strictEqual(result.stderr, '');
  assert.deepStrictEqual(JSON.parse(result.stdout), { error: 'disk is full', versions: ['1.0.0'], page: true, files: [sampleManifest().id] });
});

test('after a power cut during an update or a removal the plugin is complete or gone, and nothing is left behind', async () => {
  const home = makeTempDir('a2a-plugin-power-');
  const source = path.join(home, 'source');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'plugin.json'), JSON.stringify(sampleManifest()));
  fs.writeFileSync(path.join(source, 'index.html'), '<p>office</p>');
  const code = `
    const fs = require('fs');
    const path = require('path');
    const plugins = require('./src/plugins');
    const { id } = plugins.addFolder(process.env.SOURCE);
    const at = (name) => path.join(plugins.PLUGINS_DIR, name);
    const names = () => plugins.list().map((item) => item.id);
    const early = Date.now() - 120000;
    const seen = {};
    fs.renameSync(at(id), at('.' + id + '.old-' + early + '-aaaaaaaa'));
    fs.mkdirSync(at('.' + id + '.tmp-' + early + '-aaaaaaaa'));
    seen.updateCut = [names(), fs.readdirSync(plugins.PLUGINS_DIR), plugins.page(id).html.toString().includes('office')];
    fs.cpSync(at(id), at('.' + id + '.old-' + early + '-bbbbbbbb'), { recursive: true });
    seen.updateDone = [names(), fs.readdirSync(plugins.PLUGINS_DIR)];
    fs.mkdirSync(at('.' + id + '.tmp-' + Date.now() + '-cccccccc'));
    fs.mkdirSync(at('.my-own-folder'));
    seen.running = [names(), fs.readdirSync(plugins.PLUGINS_DIR).length];
    fs.rmdirSync(at('.my-own-folder'));
    fs.readdirSync(plugins.PLUGINS_DIR).filter((name) => name.includes('.tmp-')).forEach((name) => fs.rmdirSync(at(name)));
    fs.renameSync(at(id), at('.' + id + '.gone-' + early + '-dddddddd'));
    seen.removeCut = [names(), fs.readdirSync(plugins.PLUGINS_DIR)];
    plugins.addFolder(process.env.SOURCE);
    fs.cpSync(at(id), at('.' + id + '.old-' + early + '-eeeeeeee'), { recursive: true });
    fs.cpSync(at(id), at('.' + id + '-two.old-' + Date.now() + '-ffffffff'), { recursive: true });
    plugins.remove(id);
    seen.removedAfterCut = [names(), fs.readdirSync(plugins.PLUGINS_DIR).length];
    console.log(JSON.stringify({ id, seen }));
  `;
  const result = await runPluginsSnippet(code, cleanEnv({ A2A_HOME: path.join(home, 'data'), HOME: home, SOURCE: source }));
  assert.strictEqual(result.stderr, '');
  const { id, seen } = JSON.parse(result.stdout);
  assert.deepStrictEqual(seen, { updateCut: [[id], [id], true], updateDone: [[id], [id]], running: [[id], 3], removeCut: [[], []], removedAfterCut: [[], 1] });
});

test('the plugin API answers wrong methods and wrong ids clearly, and the command line shows help and updates', async () => {
  const htmlBuf = Buffer.from('<p>small</p>');
  const id = sampleManifest().id;
  let version = '1.0.0';
  const market = await startMarketServer((req, res) => {
    if (req.url === '/market.json') return res.end(JSON.stringify({ schema: 1, plugins: [makeMarketEntry(sampleManifest({ version }), htmlBuf)] }));
    return res.end(htmlBuf);
  });
  const srv = await startPanelServer(market.url);
  const ask = async (method, address) => {
    const res = await fetch(`${srv.base}${address}`, { method, headers: { 'X-A2A-Token': TOKEN } });
    return [res.status, (await res.json()).error];
  };
  try {
    assert.deepStrictEqual(await ask('POST', '/api/plugins'), [405, 'Method not allowed']);
    assert.deepStrictEqual(await ask('GET', `/api/plugins/${id}/install`), [405, 'Method not allowed']);
    assert.deepStrictEqual(await ask('GET', `/api/plugins/${id}`), [405, 'Method not allowed']);
    assert.deepStrictEqual(await ask('POST', '/api/plugins/%E0%A4%A/install'), [400, 'Invalid plugin id']);
    assert.deepStrictEqual(await ask('DELETE', '/api/plugins/%E0%A4%A'), [400, 'Invalid plugin id']);
  } finally {
    await srv.stop();
  }
  const home = makeTempDir('a2a-plugin-cli-help-');
  const env = cleanEnv({ A2A_HOME: home, HOME: home, A2A_PLUGIN_MARKET: market.url, NO_COLOR: '1' });
  const help = await runNode(CLI_PATH, ['plugin'], env);
  assert.strictEqual(help.code, 0);
  assert.match(help.stdout, /a2a-panel plugin install <id>/);
  const installed = await runNode(CLI_PATH, ['plugin', 'install', id], env);
  assert.strictEqual(installed.code, 0);
  assert.match(installed.stdout, new RegExp(`${htmlBuf.length} B`));
  version = '1.1.0';
  const list = await runNode(CLI_PATH, ['plugin', 'list', '--refresh'], env);
  assert.match(list.stdout, /update 1\.1\.0/);
  assert.match(list.stdout, /update from v1\.0\.0/);
  await market.close();
  const empty = await startMarketServer((req, res) => res.end('hello'));
  const broken = await runNode(CLI_PATH, ['plugin', 'list'], { ...env, A2A_PLUGIN_MARKET: empty.url });
  assert.match(broken.stdout, /Market list is not valid JSON/);
  assert.match(broken.stdout, /No plugins offered/);
  await empty.close();
});

test('a plugin that reads accounts names its services, and ids may start with a digit', () => {
  const { checkManifest, PluginError } = require('../src/plugins');
  const good = checkManifest(sampleManifest({ id: '9router', reads: ['accounts', 'tasks'], services: ['9router', '9router', '9router-codex'] }));
  assert.deepStrictEqual([good.id, good.reads, good.services], ['9router', ['accounts', 'tasks'], ['9router', '9router-codex']]);

  const refused = [
    [{ reads: ['accounts'] }, /must name its services/],
    [{ reads: ['accounts'], services: [] }, /must name its services/],
    ...['openrouter', {}, 5, [5], [null], [''], ['A'], ['-x'], ['a b'], ['../x'], ['x'.repeat(41)], Array.from({ length: 11 }, (_, n) => `service-${n}`)]
      .map((services) => [{ reads: ['accounts'], services }, /services must be a list/]),
    ...['123', '-abc', '9R', '9_r', '..', '9/router', 'ab'].map((id) => [{ id }, /at least one letter/])
  ];
  for (const [fields, reason] of refused) {
    assert.throws(() => checkManifest(sampleManifest(fields)), (err) => err instanceof PluginError && err.code === 400 && reason.test(err.message), JSON.stringify(fields));
  }
});

test('the gateway plugins in the market are built from their source and stay readable', () => {
  const { outdatedFiles } = require('../scripts/build-gateway-plugins');
  const { getService } = require('../src/api-services');
  assert.deepStrictEqual(outdatedFiles(), []);
  const { plugins } = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins', 'market.json'), 'utf-8'));
  for (const id of ['omniroute', 'openrouter', '9router']) {
    const plugin = plugins.find((item) => item.id === id);
    assert.deepStrictEqual(plugin.reads, ['tasks', 'accounts']);
    assert.deepStrictEqual(plugin.services.map((service) => getService(service).engine), ['claude', 'codex']);
    const html = fs.readFileSync(path.join(ROOT, 'plugins', id, 'index.html'), 'utf-8');
    assert.doesNotMatch(html, /__[A-Z_]+__/, 'no placeholder is left');
    assert.ok(html.split('\n').every((line) => line.length < 900), 'no minified lines');
  }

  const copy = makeTempDir('a2a-gateway-plugins-');
  fs.cpSync(path.join(ROOT, 'plugins'), path.join(copy, 'plugins'), { recursive: true });
  fs.appendFileSync(path.join(copy, 'plugins', 'omniroute', 'index.html'), ' ');
  fs.rmSync(path.join(copy, 'plugins', '9router', 'plugin.json'));
  assert.deepStrictEqual(outdatedFiles(copy).map(({ file }) => file.split(path.sep).join('/')), ['plugins/omniroute/index.html', 'plugins/9router/plugin.json']);
});
