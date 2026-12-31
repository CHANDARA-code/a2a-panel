const { describe, test, after } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { killProcessTree } = require('../src/platform');
const { GUARD, guardPage } = require('../src/plugin-guard');

const ROOT = path.join(__dirname, '..');
const SERVER_PATH = path.join(ROOT, 'server.js');
const CLI_PATH = path.join(ROOT, 'cli.js');
const IS_WIN = process.platform === 'win32';
const IS_ROOT = !IS_WIN && typeof process.getuid === 'function' && process.getuid() === 0;
const CHMOD_SKIP = IS_WIN
  ? 'Windows does not enforce POSIX chmod folder permissions'
  : IS_ROOT
    ? 'root bypasses POSIX folder permission checks'
    : false;
const TOKEN = 'e'.repeat(64);

const trackedDirs = new Set();
const trackedProcs = new Set();
const trackedServers = new Set();
const trackedSockets = new Set();

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  trackedDirs.add(dir);
  return dir;
}

function restoreWritable(target) {
  if (IS_WIN || !target) return;
  try {
    const stat = fs.lstatSync(target);
    if (stat.isDirectory()) {
      fs.chmodSync(target, 0o700);
      for (const name of fs.readdirSync(target)) {
        restoreWritable(path.join(target, name));
      }
    } else if (stat.isFile()) {
      fs.chmodSync(target, 0o600);
    }
  } catch (err) {}
}

function removeTempDir(dir) {
  if (!dir) return;
  trackedDirs.delete(dir);
  restoreWritable(dir);
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch (err) {}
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
  for (const sock of [...trackedSockets]) {
    try { sock.destroy(); } catch (err) {}
  }
  for (const srv of [...trackedServers]) {
    try { srv.closeAllConnections(); } catch (err) {}
    try { srv.close(); } catch (err) {}
  }
  for (const proc of [...trackedProcs]) stopProc(proc);
  await new Promise((r) => setTimeout(r, 150));
  for (const proc of [...trackedProcs]) {
    try { proc.kill('SIGKILL'); } catch (err) {}
  }
  for (const dir of [...trackedDirs].reverse()) {
    removeTempDir(dir);
  }
});

function sampleManifest(overrides = {}) {
  return {
    id: 'agent-office',
    name: 'Agent Office',
    version: '1.0.0',
    summary: 'Shows agents working in an office.',
    author: 'Test Author',
    license: 'MIT',
    homepage: 'https://github.com/example/agent-office',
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

function createServerLayout(prefix = 'a2a-plugins-err-') {
  const root = makeTempDir(prefix);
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
  return {
    root,
    home,
    a2aHome,
    logsDir,
    accountsDir,
    presetsDir,
    teamsDir,
    pluginsDir,
    tokenFile,
    settingsFile
  };
}

async function startMarketServer(handler) {
  const hits = [];
  const sockets = new Set();
  const timers = new Set();
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    handler(req, res, { hits, timers });
  });
  server.on('connection', (sock) => {
    sockets.add(sock);
    trackedSockets.add(sock);
    sock.once('close', () => {
      sockets.delete(sock);
      trackedSockets.delete(sock);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  trackedServers.add(server);
  const { port } = server.address();
  return {
    server,
    hits,
    timers,
    port,
    base: `http://127.0.0.1:${port}`,
    url: `http://127.0.0.1:${port}/market.json`,
    close: () => new Promise((resolve) => {
      for (const t of timers) clearTimeout(t);
      timers.clear();
      for (const s of sockets) {
        try { s.destroy(); } catch (err) {}
      }
      trackedServers.delete(server);
      try { server.closeAllConnections(); } catch (err) {}
      server.close(() => resolve());
    })
  };
}

async function startPanelServer(marketUrl, options = {}) {
  const layout = options.layout || createServerLayout(options.prefix);
  const pluginsDir = options.pluginsDir || layout.pluginsDir;
  const port = await freePort();
  const env = cleanEnv({
    HOME: layout.home,
    USERPROFILE: layout.home,
    A2A_REAL_HOME: layout.home,
    A2A_HOME: layout.a2aHome,
    A2A_LOGS_DIR: layout.logsDir,
    A2A_TOKEN_FILE: layout.tokenFile,
    A2A_SETTINGS_FILE: layout.settingsFile,
    A2A_ACCOUNTS_DIR: layout.accountsDir,
    A2A_PRESETS_DIR: layout.presetsDir,
    A2A_TEAMS_DIR: layout.teamsDir,
    A2A_PLUGINS_DIR: pluginsDir,
    A2A_PLUGIN_MARKET: marketUrl,
    A2A_PORT: String(port),
    A2A_UPDATE_CHECK: '0',
    A2A_KEEP_SIGN_INS: '0',
    ...(options.extraEnv || {})
  });
  const proc = spawn(process.execPath, [SERVER_PATH], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  trackedProcs.add(proc);
  proc.once('exit', () => trackedProcs.delete(proc));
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
    layout,
    root: layout.root,
    a2aHome: layout.a2aHome,
    pluginsDir,
    port,
    base,
    env,
    proc,
    stop: async () => {
      if (proc.exitCode !== null) return;
      const done = new Promise((resolve) => proc.once('exit', resolve));
      stopProc(proc);
      await Promise.race([done, new Promise((r) => setTimeout(r, 3000))]);
      if (proc.exitCode === null) {
        try { proc.kill('SIGKILL'); } catch (err) {}
        await Promise.race([done, new Promise((r) => setTimeout(r, 1000))]);
      }
    }
  };
}

function rawHttpRequest(port, { method = 'GET', reqPath = '/', headers = {}, body = null, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { ...headers };
    let payload = null;
    if (body !== null && body !== undefined) {
      payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf-8');
      if (reqHeaders['Content-Length'] === undefined && reqHeaders['content-length'] === undefined) {
        reqHeaders['Content-Length'] = payload.length;
      }
    }
    let settled = false;
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers: reqHeaders,
      agent: false
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf-8')
        });
      });
      res.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      req.destroy();
      reject(new Error(`HTTP request timed out: ${method} ${reqPath}`));
    }, timeoutMs);
    req.on('socket', (sock) => {
      if (!trackedSockets.has(sock)) {
        trackedSockets.add(sock);
        sock.once('close', () => trackedSockets.delete(sock));
      }
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    if (payload) req.write(payload);
    req.end();
  });
}

function runNode(scriptPath, args, env, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    trackedProcs.add(child);
    child.once('exit', () => trackedProcs.delete(child));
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

function stripAnsi(text) {
  return String(text || '').replace(/\x1b\[[0-9;]*m/g, '');
}

function assertReadableError(message, context) {
  assert.strictEqual(typeof message, 'string', `${context}: error must be a string`);
  const trimmed = message.trim();
  assert.ok(trimmed.length >= 5, `${context}: error must be a readable sentence, got ${JSON.stringify(message)}`);
  assert.ok(!trimmed.includes('\n'), `${context}: error must be a single line, got ${JSON.stringify(message)}`);
  assert.ok(!/\bat\s+\S+\s*\(/.test(trimmed), `${context}: error must not contain a stack trace, got ${JSON.stringify(message)}`);
}

function listTempEntries(pluginsDir) {
  if (!fs.existsSync(pluginsDir)) return [];
  return fs.readdirSync(pluginsDir).filter((name) => name.startsWith('.') || name.includes('.tmp-') || name.includes('.old-'));
}

function seedInstalledPlugin(pluginsDir, manifest, htmlBuf, source = 'market') {
  const dir = path.join(pluginsDir, manifest.id);
  fs.mkdirSync(dir, { recursive: true });
  const record = {
    ...manifest,
    bytes: htmlBuf.length,
    sha256: sha256(htmlBuf),
    source,
    installedAt: new Date().toISOString()
  };
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(record, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'index.html'), htmlBuf);
}

async function assertHealthy(base) {
  const res = await fetch(`${base}/health`);
  assert.strictEqual(res.status, 200);
  const body = await res.json();
  assert.strictEqual(body.status, 'healthy');
}

describe('plugin error, cancellation and interruption handling', { concurrency: 6 }, () => {
  test('case 1: client closing connection mid-install leaves a clean state and next install succeeds', async () => {
    const html = Buffer.from('<!doctype html><meta charset="utf-8"><body><h1>Agent Office</h1></body>', 'utf-8');
    let pageStartedResolve;
    const pageStarted = new Promise((resolve) => { pageStartedResolve = resolve; });
    let allowFinishResolve;
    const allowFinish = new Promise((resolve) => { allowFinishResolve = resolve; });
    let slowOnce = true;

    const market = await startMarketServer((req, res) => {
      if (req.url === '/market.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          schema: 1,
          plugins: [makeMarketEntry(sampleManifest(), html)]
        }));
        return;
      }
      if (req.url === '/agent-office/index.html') {
        if (slowOnce) {
          slowOnce = false;
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': html.length });
          res.write(html.subarray(0, 20));
          pageStartedResolve();
          allowFinish.then(() => {
            if (!res.destroyed && !res.writableEnded) res.end(html.subarray(20));
          });
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const srv = await startPanelServer(market.url);
    let cancelReq;
    try {
      const closedByClient = new Promise((resolve) => {
        cancelReq = http.request({
          host: '127.0.0.1',
          port: srv.port,
          path: '/api/plugins/agent-office/install',
          method: 'POST',
          headers: { 'X-A2A-Token': TOKEN }
        });
        cancelReq.on('socket', (sock) => {
          if (!trackedSockets.has(sock)) {
            trackedSockets.add(sock);
            sock.once('close', () => trackedSockets.delete(sock));
          }
        });
        cancelReq.on('error', () => resolve());
        cancelReq.on('close', () => resolve());
        cancelReq.end();
      });

      await pageStarted;
      cancelReq.destroy();
      await closedByClient;
      allowFinishResolve();
      await new Promise((r) => setTimeout(r, 200));

      assert.deepStrictEqual(listTempEntries(srv.pluginsDir), []);
      const listed = await (await fetch(`${srv.base}/api/plugins?installed=1`)).json();
      const onDisk = fs.existsSync(srv.pluginsDir) ? fs.readdirSync(srv.pluginsDir) : [];
      assert.deepStrictEqual(listed.installed.map((p) => p.id), onDisk);

      if (listed.installed.length === 1) {
        const pageRes = await rawHttpRequest(srv.port, { reqPath: '/dashboard/plugins/agent-office/' });
        assert.strictEqual(pageRes.status, 200);
        assert.strictEqual(pageRes.body.split(GUARD).join(''), html.toString('utf-8'));
      } else {
        assert.deepStrictEqual(listed.installed, []);
        assert.deepStrictEqual(onDisk, []);
        const pageRes = await rawHttpRequest(srv.port, { reqPath: '/dashboard/plugins/agent-office/' });
        assert.strictEqual(pageRes.status, 404);
      }

      const nextRes = await fetch(`${srv.base}/api/plugins/agent-office/install`, {
        method: 'POST',
        headers: { 'X-A2A-Token': TOKEN }
      });
      assert.strictEqual(nextRes.status, 200);
      assert.deepStrictEqual(listTempEntries(srv.pluginsDir), []);
      const finalPage = await rawHttpRequest(srv.port, { reqPath: '/dashboard/plugins/agent-office/' });
      assert.strictEqual(finalPage.status, 200);
      assert.strictEqual(finalPage.body.split(GUARD).join(''), html.toString('utf-8'));
      await assertHealthy(srv.base);
    } finally {
      allowFinishResolve();
      if (cancelReq) {
        try { cancelReq.destroy(); } catch (err) {}
      }
      await srv.stop();
      await market.close();
      removeTempDir(srv.root);
    }
  });

  test('case 2: broken, oversized, empty, error and timed-out market pages fail cleanly and preserve old versions', async () => {
    const htmlV1 = Buffer.from('<!doctype html><meta charset="utf-8"><body><p>stable version 1</p></body>', 'utf-8');
    const htmlV2 = Buffer.from('<!doctype html><meta charset="utf-8"><body><p>new version 2 payload</p></body>', 'utf-8');
    const modes = ['half', 'extra', 'endless', 'empty', 'http404', 'http500', 'slow'];

    const layout = createServerLayout('a2a-plugins-case2-');
    const v1Entries = modes.map((mode) => makeMarketEntry(
      sampleManifest({ id: `upd-${mode}`, name: `Upd ${mode}`, version: '1.0.0' }),
      htmlV1
    ));

    const goodMarket = await startMarketServer((req, res) => {
      if (req.url === '/market.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ schema: 1, plugins: v1Entries }));
        return;
      }
      if (/^\/upd-[a-z0-9]+\/index\.html$/.test(req.url)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(htmlV1);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const setupSrv = await startPanelServer(goodMarket.url, { layout });
    try {
      const installs = await Promise.all(modes.map((mode) => fetch(`${setupSrv.base}/api/plugins/upd-${mode}/install`, {
        method: 'POST',
        headers: { 'X-A2A-Token': TOKEN }
      })));
      for (const r of installs) assert.strictEqual(r.status, 200);
    } finally {
      await setupSrv.stop();
      await goodMarket.close();
    }

    const v2Entries = [];
    for (const mode of modes) {
      v2Entries.push(makeMarketEntry(sampleManifest({ id: `new-${mode}`, name: `New ${mode}`, version: '2.0.0' }), htmlV2));
      v2Entries.push(makeMarketEntry(sampleManifest({ id: `upd-${mode}`, name: `Upd ${mode}`, version: '2.0.0' }), htmlV2));
    }

    const activeIntervals = new Set();
    const brokenMarket = await startMarketServer((req, res, { timers }) => {
      if (req.url === '/market.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ schema: 1, plugins: v2Entries }));
        return;
      }
      const match = req.url.match(/^\/(?:new|upd)-([a-z0-9]+)\/index\.html$/);
      if (!match) {
        res.writeHead(404);
        res.end('missing');
        return;
      }
      const mode = match[1];
      if (mode === 'half') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': htmlV2.length });
        res.write(htmlV2.subarray(0, Math.floor(htmlV2.length / 2)), () => {
          res.destroy();
        });
        return;
      }
      if (mode === 'extra') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(Buffer.concat([htmlV2, Buffer.from('<!-- extra unexpected trailing bytes -->')]));
        return;
      }
      if (mode === 'endless') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Transfer-Encoding': 'chunked' });
        const chunk = Buffer.alloc(64 * 1024, 0x61);
        const interval = setInterval(() => {
          if (res.destroyed || res.writableEnded) {
            clearInterval(interval);
            activeIntervals.delete(interval);
            return;
          }
          res.write(chunk);
        }, 5);
        activeIntervals.add(interval);
        const stop = () => {
          clearInterval(interval);
          activeIntervals.delete(interval);
        };
        req.on('close', stop);
        res.on('close', stop);
        res.on('error', stop);
        return;
      }
      if (mode === 'empty') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': 0 });
        res.end();
        return;
      }
      if (mode === 'http404') {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
        return;
      }
      if (mode === 'http500') {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Server error');
        return;
      }
      if (mode === 'slow') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': htmlV2.length });
        res.write(htmlV2.subarray(0, 10));
        const t = setTimeout(() => {
          timers.delete(t);
          if (!res.destroyed && !res.writableEnded) res.end(htmlV2.subarray(10));
        }, 15000);
        timers.add(t);
        req.on('close', () => {
          clearTimeout(t);
          timers.delete(t);
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const srv = await startPanelServer(brokenMarket.url, { layout });
    try {
      const fastModes = modes.filter((m) => m !== 'slow');
      const runMode = async (mode) => {
        const [freshRes, updRes] = await Promise.all([
          fetch(`${srv.base}/api/plugins/new-${mode}/install`, { method: 'POST', headers: { 'X-A2A-Token': TOKEN } }),
          fetch(`${srv.base}/api/plugins/upd-${mode}/install`, { method: 'POST', headers: { 'X-A2A-Token': TOKEN } })
        ]);
        const freshBody = await freshRes.json();
        const updBody = await updRes.json();

        assert.ok(
          (freshRes.status >= 400 && freshRes.status < 500) || freshRes.status === 502,
          `new-${mode}: expected 4xx or 502, got ${freshRes.status}`
        );
        assertReadableError(freshBody.error, `new-${mode}`);

        assert.ok(
          (updRes.status >= 400 && updRes.status < 500) || updRes.status === 502,
          `upd-${mode}: expected 4xx or 502, got ${updRes.status}`
        );
        assertReadableError(updBody.error, `upd-${mode}`);

        assert.strictEqual(fs.existsSync(path.join(srv.pluginsDir, `new-${mode}`)), false, `new-${mode} must not be installed`);
        const freshPage = await rawHttpRequest(srv.port, { reqPath: `/dashboard/plugins/new-${mode}/` });
        assert.strictEqual(freshPage.status, 404, `new-${mode} page must not exist`);

        const oldPage = await rawHttpRequest(srv.port, { reqPath: `/dashboard/plugins/upd-${mode}/` });
        assert.strictEqual(oldPage.status, 200, `upd-${mode} old version must remain usable`);
        assert.strictEqual(oldPage.body.split(GUARD).join(''), htmlV1.toString('utf-8'), `upd-${mode} content must stay v1`);
      };

      await Promise.all([
        ...fastModes.map((mode) => runMode(mode)),
        runMode('slow')
      ]);

      assert.deepStrictEqual(listTempEntries(srv.pluginsDir), []);
      const listed = await (await fetch(`${srv.base}/api/plugins?installed=1`)).json();
      assert.deepStrictEqual(
        listed.installed.map((p) => `${p.id}@${p.version}`).sort(),
        modes.map((m) => `upd-${m}@1.0.0`).sort()
      );
      await assertHealthy(srv.base);
    } finally {
      for (const interval of activeIntervals) clearInterval(interval);
      activeIntervals.clear();
      await srv.stop();
      await brokenMarket.close();
      removeTempDir(layout.root);
    }
  });

  test('case 3: ten simultaneous installs of the same plugin all succeed and deduplicate market page fetches', async () => {
    const html = Buffer.from('<!doctype html><meta charset="utf-8"><body><h1>Concurrent Office</h1></body>', 'utf-8');
    const market = await startMarketServer((req, res, { timers }) => {
      if (req.url === '/market.json') {
        const t = setTimeout(() => {
          timers.delete(t);
          if (res.destroyed || res.writableEnded) return;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            schema: 1,
            plugins: [makeMarketEntry(sampleManifest(), html)]
          }));
        }, 80);
        timers.add(t);
        return;
      }
      if (req.url === '/agent-office/index.html') {
        const t = setTimeout(() => {
          timers.delete(t);
          if (res.destroyed || res.writableEnded) return;
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(html);
        }, 150);
        timers.add(t);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const srv = await startPanelServer(market.url);
    try {
      const responses = await Promise.all(Array.from({ length: 10 }, () => fetch(`${srv.base}/api/plugins/agent-office/install`, {
        method: 'POST',
        headers: { 'X-A2A-Token': TOKEN }
      })));
      const bodies = await Promise.all(responses.map((r) => r.json()));

      for (let i = 0; i < responses.length; i++) {
        assert.strictEqual(responses[i].status, 200, `install #${i} status`);
        assert.strictEqual(bodies[i].plugin.id, 'agent-office');
        assert.strictEqual(bodies[i].plugin.version, '1.0.0');
        assert.strictEqual(bodies[i].plugin.sha256, sha256(html));
      }

      assert.strictEqual(market.hits.filter((u) => u === '/market.json').length, 1);
      assert.strictEqual(market.hits.filter((u) => u === '/agent-office/index.html').length, 1);
      assert.deepStrictEqual(listTempEntries(srv.pluginsDir), []);

      const pageRes = await rawHttpRequest(srv.port, { reqPath: '/dashboard/plugins/agent-office/' });
      assert.strictEqual(pageRes.status, 200);
      assert.strictEqual(pageRes.body.split(GUARD).join(''), html.toString('utf-8'));
      await assertHealthy(srv.base);
    } finally {
      await srv.stop();
      await market.close();
      removeTempDir(srv.root);
    }
  });

  test('case 4: concurrent install+remove and update+remove over 20 rounds always end in a clean matching state', async () => {
    const htmlV1 = Buffer.from('<!doctype html><meta charset="utf-8"><body><p>office v1</p></body>', 'utf-8');
    const htmlV2 = Buffer.from('<!doctype html><meta charset="utf-8"><body><p>office v2 updated</p></body>', 'utf-8');
    let delayMs = 10;

    const market = await startMarketServer((req, res, { timers }) => {
      if (req.url === '/market.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          schema: 1,
          plugins: [makeMarketEntry(sampleManifest({ version: '2.0.0' }), htmlV2)]
        }));
        return;
      }
      if (req.url === '/agent-office/index.html') {
        const t = setTimeout(() => {
          timers.delete(t);
          if (res.destroyed || res.writableEnded) return;
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(htmlV2);
        }, delayMs);
        timers.add(t);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const srv = await startPanelServer(market.url);
    try {
      const verifyCleanState = async (roundLabel) => {
        assert.deepStrictEqual(listTempEntries(srv.pluginsDir), [], `${roundLabel}: temp files left behind`);
        const diskEntries = fs.existsSync(srv.pluginsDir) ? fs.readdirSync(srv.pluginsDir).sort() : [];
        const listed = await (await fetch(`${srv.base}/api/plugins?installed=1`)).json();
        const listIds = listed.installed.map((p) => p.id).sort();
        assert.deepStrictEqual(listIds, diskEntries, `${roundLabel}: list must match disk`);

        const pageRes = await rawHttpRequest(srv.port, { reqPath: '/dashboard/plugins/agent-office/' });
        if (diskEntries.length === 1) {
          assert.deepStrictEqual(diskEntries, ['agent-office'], roundLabel);
          assert.strictEqual(listed.installed[0].version, '2.0.0', roundLabel);
          assert.strictEqual(pageRes.status, 200, roundLabel);
          assert.strictEqual(pageRes.body.split(GUARD).join(''), htmlV2.toString('utf-8'), roundLabel);
        } else {
          assert.deepStrictEqual(diskEntries, [], roundLabel);
          assert.strictEqual(pageRes.status, 404, roundLabel);
        }
      };

      for (let i = 0; i < 20; i++) {
        if (fs.existsSync(path.join(srv.pluginsDir, 'agent-office'))) {
          await fetch(`${srv.base}/api/plugins/agent-office`, { method: 'DELETE', headers: { 'X-A2A-Token': TOKEN } });
        }
        delayMs = (i % 4) * 5;
        const removeDelay = (i % 3) * 6;
        const [insRes, delRes] = await Promise.all([
          fetch(`${srv.base}/api/plugins/agent-office/install`, { method: 'POST', headers: { 'X-A2A-Token': TOKEN } }),
          (async () => {
            if (removeDelay > 0) await new Promise((r) => setTimeout(r, removeDelay));
            return fetch(`${srv.base}/api/plugins/agent-office`, { method: 'DELETE', headers: { 'X-A2A-Token': TOKEN } });
          })()
        ]);
        assert.strictEqual(insRes.status, 200, `install+remove round ${i}`);
        assert.ok(delRes.status === 200 || delRes.status === 404, `install+remove round ${i} delete status ${delRes.status}`);
        await verifyCleanState(`install+remove round ${i}`);
      }

      for (let i = 0; i < 20; i++) {
        seedInstalledPlugin(srv.pluginsDir, sampleManifest({ version: '1.0.0' }), htmlV1, 'market');
        delayMs = (i % 4) * 5;
        const removeDelay = (i % 3) * 6;
        const [updRes, delRes] = await Promise.all([
          fetch(`${srv.base}/api/plugins/agent-office/install`, { method: 'POST', headers: { 'X-A2A-Token': TOKEN } }),
          (async () => {
            if (removeDelay > 0) await new Promise((r) => setTimeout(r, removeDelay));
            return fetch(`${srv.base}/api/plugins/agent-office`, { method: 'DELETE', headers: { 'X-A2A-Token': TOKEN } });
          })()
        ]);
        assert.strictEqual(delRes.status, 200, `update+remove round ${i}`);
        assert.ok(updRes.status === 200 || updRes.status === 409, `update+remove round ${i} update status ${updRes.status}`);
        await verifyCleanState(`update+remove round ${i}`);
        assert.ok(!fs.existsSync(path.join(srv.pluginsDir, 'agent-office')), `update+remove round ${i}: a removed plugin came back`);
      }

      await assertHealthy(srv.base);
    } finally {
      await srv.stop();
      await market.close();
      removeTempDir(srv.root);
    }
  });

  test('case 4b: a plugin removed while its update is loading stays removed, from the panel and the command line, and can be installed again', async () => {
    const oldPage = Buffer.from('<!doctype html><p>office v1</p>');
    const newPage = Buffer.from('<!doctype html><p>office v2</p>');
    let waiting = [];
    const market = await startMarketServer((req, res) => {
      if (req.url === '/market.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ schema: 1, plugins: [makeMarketEntry(sampleManifest({ version: '2.0.0' }), newPage)] }));
        return;
      }
      waiting.push(() => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(newPage);
      });
    });
    const srv = await startPanelServer(market.url);
    const headers = { 'X-A2A-Token': TOKEN };
    const startInstall = () => fetch(`${srv.base}/api/plugins/agent-office/install`, { method: 'POST', headers });
    const installed = async () => (await (await fetch(`${srv.base}/api/plugins?installed=1`)).json()).installed.map(({ version }) => version);
    const removals = {
      panel: async () => assert.strictEqual((await fetch(`${srv.base}/api/plugins/agent-office`, { method: 'DELETE', headers })).status, 200),
      'command line': async () => {
        const removed = await runNode(CLI_PATH, ['plugin', 'remove', 'agent-office'], srv.env);
        assert.strictEqual(removed.code, 0, removed.stdout + removed.stderr);
      }
    };
    try {
      for (const [name, removePlugin] of Object.entries(removals)) {
        seedInstalledPlugin(srv.pluginsDir, sampleManifest(), oldPage);
        waiting = [];
        const update = startInstall();
        await waitFor(() => waiting.length === 1);
        await removePlugin();
        assert.deepStrictEqual(await installed(), [], name);
        waiting[0]();
        const answer = await update;
        const { error } = await answer.json();
        assert.strictEqual(answer.status, 409, name);
        assertReadableError(error, name);
        assert.match(error, /removed/);
        assert.deepStrictEqual(await installed(), [], name);
        assert.deepStrictEqual(fs.readdirSync(srv.pluginsDir), [], name);
        assert.strictEqual((await fetch(`${srv.base}/dashboard/plugins/agent-office/`)).status, 404, name);
      }

      seedInstalledPlugin(srv.pluginsDir, sampleManifest(), oldPage);
      waiting = [];
      const cancelled = startInstall();
      await waitFor(() => waiting.length === 1);
      await removals.panel();
      const again = startInstall();
      await waitFor(() => waiting.length === 2);
      waiting[0]();
      assert.strictEqual((await cancelled).status, 409);
      waiting[1]();
      assert.strictEqual((await again).status, 200);
      assert.deepStrictEqual(await installed(), ['2.0.0']);
      assert.deepStrictEqual(listTempEntries(srv.pluginsDir), []);
    } finally {
      await srv.stop();
      await market.close();
      removeTempDir(srv.root);
    }
  });

  test('case 5: removing twice, removing never-installed and installing missing plugin return 404 cleanly', async () => {
    const html = Buffer.from('<!doctype html><meta charset="utf-8"><body><p>office</p></body>', 'utf-8');
    const market = await startMarketServer((req, res) => {
      if (req.url === '/market.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          schema: 1,
          plugins: [makeMarketEntry(sampleManifest(), html)]
        }));
        return;
      }
      if (req.url === '/agent-office/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const srv = await startPanelServer(market.url);
    try {
      const neverDel = await fetch(`${srv.base}/api/plugins/never-installed`, {
        method: 'DELETE',
        headers: { 'X-A2A-Token': TOKEN }
      });
      assert.strictEqual(neverDel.status, 404);
      const neverBody = await neverDel.json();
      assertReadableError(neverBody.error, 'remove never installed');
      assert.match(neverBody.error, /not installed/i);

      const missingIns = await fetch(`${srv.base}/api/plugins/not-in-catalog/install`, {
        method: 'POST',
        headers: { 'X-A2A-Token': TOKEN }
      });
      assert.strictEqual(missingIns.status, 404);
      const missingBody = await missingIns.json();
      assertReadableError(missingBody.error, 'install missing from market');
      assert.match(missingBody.error, /not found/i);

      const ins = await fetch(`${srv.base}/api/plugins/agent-office/install`, {
        method: 'POST',
        headers: { 'X-A2A-Token': TOKEN }
      });
      assert.strictEqual(ins.status, 200);

      const firstDel = await fetch(`${srv.base}/api/plugins/agent-office`, {
        method: 'DELETE',
        headers: { 'X-A2A-Token': TOKEN }
      });
      assert.strictEqual(firstDel.status, 200);

      const secondDel = await fetch(`${srv.base}/api/plugins/agent-office`, {
        method: 'DELETE',
        headers: { 'X-A2A-Token': TOKEN }
      });
      assert.strictEqual(secondDel.status, 404);
      const secondBody = await secondDel.json();
      assertReadableError(secondBody.error, 'remove twice');
      assert.match(secondBody.error, /not installed/i);

      await assertHealthy(srv.base);
    } finally {
      await srv.stop();
      await market.close();
      removeTempDir(srv.root);
    }
  });

  test('case 6a: file blocking the plugins folder fails cleanly and recovers once removed', async () => {
    const html = Buffer.from('<!doctype html><meta charset="utf-8"><body><p>recovered</p></body>', 'utf-8');
    const market = await startMarketServer((req, res) => {
      if (req.url === '/market.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          schema: 1,
          plugins: [makeMarketEntry(sampleManifest(), html)]
        }));
        return;
      }
      if (req.url === '/agent-office/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const srv = await startPanelServer(market.url);
    try {
      fs.writeFileSync(srv.pluginsDir, 'not a directory');

      const listedWhileBlocked = await fetch(`${srv.base}/api/plugins?installed=1`);
      assert.strictEqual(listedWhileBlocked.status, 200);
      assert.deepStrictEqual(await listedWhileBlocked.json(), { installed: [] });

      const failedInstall = await fetch(`${srv.base}/api/plugins/agent-office/install`, {
        method: 'POST',
        headers: { 'X-A2A-Token': TOKEN }
      });
      assert.ok(failedInstall.status >= 400, `expected error status, got ${failedInstall.status}`);
      const errBody = await failedInstall.json();
      assertReadableError(errBody.error, 'install with file blocking plugins dir');
      await assertHealthy(srv.base);

      fs.unlinkSync(srv.pluginsDir);

      const okInstall = await fetch(`${srv.base}/api/plugins/agent-office/install`, {
        method: 'POST',
        headers: { 'X-A2A-Token': TOKEN }
      });
      assert.strictEqual(okInstall.status, 200);
      const pageRes = await rawHttpRequest(srv.port, { reqPath: '/dashboard/plugins/agent-office/' });
      assert.strictEqual(pageRes.status, 200);
      assert.strictEqual(pageRes.body.split(GUARD).join(''), html.toString('utf-8'));
      await assertHealthy(srv.base);
    } finally {
      await srv.stop();
      await market.close();
      removeTempDir(srv.root);
    }
  });

  test('case 6b: unwritable parent preventing plugins folder creation fails cleanly and recovers', { skip: CHMOD_SKIP }, async () => {
    const html = Buffer.from('<!doctype html><meta charset="utf-8"><body><p>after chmod</p></body>', 'utf-8');
    const market = await startMarketServer((req, res) => {
      if (req.url === '/market.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          schema: 1,
          plugins: [makeMarketEntry(sampleManifest(), html)]
        }));
        return;
      }
      if (req.url === '/agent-office/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const layout = createServerLayout('a2a-plugins-ro-parent-');
    const roParent = path.join(layout.a2aHome, 'locked-parent');
    fs.mkdirSync(roParent, { recursive: true });
    const pluginsDir = path.join(roParent, 'installed-plugins');
    fs.chmodSync(roParent, 0o500);

    const srv = await startPanelServer(market.url, { layout, pluginsDir });
    try {
      const failedInstall = await fetch(`${srv.base}/api/plugins/agent-office/install`, {
        method: 'POST',
        headers: { 'X-A2A-Token': TOKEN }
      });
      assert.ok(failedInstall.status >= 400, `expected error status, got ${failedInstall.status}`);
      const errBody = await failedInstall.json();
      assertReadableError(errBody.error, 'install with unwritable parent');
      await assertHealthy(srv.base);

      fs.chmodSync(roParent, 0o700);

      const okInstall = await fetch(`${srv.base}/api/plugins/agent-office/install`, {
        method: 'POST',
        headers: { 'X-A2A-Token': TOKEN }
      });
      assert.strictEqual(okInstall.status, 200);
      const pageRes = await rawHttpRequest(srv.port, { reqPath: '/dashboard/plugins/agent-office/' });
      assert.strictEqual(pageRes.status, 200);
      assert.strictEqual(pageRes.body.split(GUARD).join(''), html.toString('utf-8'));
      await assertHealthy(srv.base);
    } finally {
      try { fs.chmodSync(roParent, 0o700); } catch (err) {}
      await srv.stop();
      await market.close();
      removeTempDir(layout.root);
    }
  });

  test('case 6c: read-only plugins folder refuses remove until write rights return', { skip: CHMOD_SKIP }, async () => {
    const peerHtml = Buffer.from('<!doctype html><meta charset="utf-8"><body><p>peer</p></body>', 'utf-8');
    const market = await startMarketServer((req, res) => {
      if (req.url === '/market.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          schema: 1,
          plugins: [makeMarketEntry(sampleManifest({ id: 'keep-peer', name: 'Keep Peer' }), peerHtml)]
        }));
        return;
      }
      if (req.url === '/keep-peer/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(peerHtml);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const srv = await startPanelServer(market.url);
    try {
      const seedRes = await fetch(`${srv.base}/api/plugins/keep-peer/install`, {
        method: 'POST',
        headers: { 'X-A2A-Token': TOKEN }
      });
      assert.strictEqual(seedRes.status, 200);

      fs.chmodSync(srv.pluginsDir, 0o500);

      const failedDel = await fetch(`${srv.base}/api/plugins/keep-peer`, {
        method: 'DELETE',
        headers: { 'X-A2A-Token': TOKEN }
      });
      assert.ok(failedDel.status >= 400, `expected error removing from read-only plugins folder, got ${failedDel.status}`);
      assertReadableError((await failedDel.json()).error, 'remove from read-only plugins folder');
      await assertHealthy(srv.base);

      const stillUsable = await rawHttpRequest(srv.port, { reqPath: '/dashboard/plugins/keep-peer/' });
      assert.strictEqual(stillUsable.status, 200);

      fs.chmodSync(srv.pluginsDir, 0o700);

      const okDel = await fetch(`${srv.base}/api/plugins/keep-peer`, {
        method: 'DELETE',
        headers: { 'X-A2A-Token': TOKEN }
      });
      assert.strictEqual(okDel.status, 200);
      await assertHealthy(srv.base);
    } finally {
      try { fs.chmodSync(srv.pluginsDir, 0o700); } catch (err) {}
      await srv.stop();
      await market.close();
      removeTempDir(srv.root);
    }
  });

  test('case 6d: a plugins folder that lost its write rights is repaired by the next install', { skip: CHMOD_SKIP }, async () => {
    const html = Buffer.from('<!doctype html><meta charset="utf-8"><body><p>ro install test</p></body>', 'utf-8');
    const market = await startMarketServer((req, res) => {
      if (req.url === '/market.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          schema: 1,
          plugins: [makeMarketEntry(sampleManifest(), html)]
        }));
        return;
      }
      if (req.url === '/agent-office/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const srv = await startPanelServer(market.url);
    try {
      fs.mkdirSync(srv.pluginsDir, { recursive: true, mode: 0o700 });
      fs.chmodSync(srv.pluginsDir, 0o500);

      const okIns = await fetch(`${srv.base}/api/plugins/agent-office/install`, {
        method: 'POST',
        headers: { 'X-A2A-Token': TOKEN }
      });
      assert.strictEqual(okIns.status, 200);
      await assertHealthy(srv.base);
    } finally {
      try { fs.chmodSync(srv.pluginsDir, 0o700); } catch (err) {}
      await srv.stop();
      await market.close();
      removeTempDir(srv.root);
    }
  });

  test('case 7: SIGKILL during a slow install leaves a clean restart where list and install work', async () => {
    const html = Buffer.from('<!doctype html><meta charset="utf-8"><body><h1>Survived Kill</h1></body>', 'utf-8');
    let stallFirst = true;
    let downloadStartedResolve;
    const downloadStarted = new Promise((resolve) => { downloadStartedResolve = resolve; });

    const market = await startMarketServer((req, res, { timers }) => {
      if (req.url === '/market.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          schema: 1,
          plugins: [makeMarketEntry(sampleManifest(), html)]
        }));
        return;
      }
      if (req.url === '/agent-office/index.html') {
        if (stallFirst) {
          stallFirst = false;
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': html.length });
          res.write(html.subarray(0, 16), () => downloadStartedResolve());
          const t = setTimeout(() => {
            timers.delete(t);
            if (!res.destroyed && !res.writableEnded) res.end(html.subarray(16));
          }, 15000);
          timers.add(t);
          req.on('close', () => {
            clearTimeout(t);
            timers.delete(t);
          });
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const layout = createServerLayout('a2a-plugins-sigkill-');
    const srv1 = await startPanelServer(market.url, { layout });
    let srv2 = null;
    try {
      const inflight = fetch(`${srv1.base}/api/plugins/agent-office/install`, {
        method: 'POST',
        headers: { 'X-A2A-Token': TOKEN }
      }).catch(() => null);

      await downloadStarted;
      const exited = new Promise((resolve) => srv1.proc.once('exit', resolve));
      srv1.proc.kill('SIGKILL');
      await exited;
      await inflight;

      srv2 = await startPanelServer(market.url, { layout });

      const listed = await fetch(`${srv2.base}/api/plugins?installed=1`);
      assert.strictEqual(listed.status, 200);
      assert.deepStrictEqual(await listed.json(), { installed: [] });

      const fullList = await fetch(`${srv2.base}/api/plugins`);
      assert.strictEqual(fullList.status, 200);
      const fullBody = await fullList.json();
      assert.deepStrictEqual(fullBody.installed, []);
      assert.strictEqual(fullBody.market.state, 'ok');

      const missingPage = await rawHttpRequest(srv2.port, { reqPath: '/dashboard/plugins/agent-office/' });
      assert.strictEqual(missingPage.status, 404);

      const insRes = await fetch(`${srv2.base}/api/plugins/agent-office/install`, {
        method: 'POST',
        headers: { 'X-A2A-Token': TOKEN }
      });
      assert.strictEqual(insRes.status, 200);

      const pageRes = await rawHttpRequest(srv2.port, { reqPath: '/dashboard/plugins/agent-office/' });
      assert.strictEqual(pageRes.status, 200);
      assert.strictEqual(pageRes.body.split(GUARD).join(''), html.toString('utf-8'));
      assert.deepStrictEqual(listTempEntries(srv2.pluginsDir), []);
      await assertHealthy(srv2.base);
    } finally {
      await srv1.stop();
      if (srv2) await srv2.stop();
      await market.close();
      removeTempDir(layout.root);
    }
  });

  test('case 8: damaged plugin files on disk do not crash the server, spare other plugins, and reinstall repairs them', async () => {
    const officeHtml = Buffer.from('<!doctype html><meta charset="utf-8"><body><h1>Office</h1></body>', 'utf-8');
    const peerHtml = Buffer.from('<!doctype html><meta charset="utf-8"><body><h1>Healthy Peer</h1></body>', 'utf-8');
    const market = await startMarketServer((req, res) => {
      if (req.url === '/market.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          schema: 1,
          plugins: [
            makeMarketEntry(sampleManifest({ id: 'agent-office', name: 'Agent Office' }), officeHtml),
            makeMarketEntry(sampleManifest({ id: 'healthy-peer', name: 'Healthy Peer' }), peerHtml)
          ]
        }));
        return;
      }
      if (req.url === '/agent-office/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(officeHtml);
        return;
      }
      if (req.url === '/healthy-peer/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(peerHtml);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const srv = await startPanelServer(market.url);
    try {
      for (const id of ['agent-office', 'healthy-peer']) {
        const res = await fetch(`${srv.base}/api/plugins/${id}/install`, {
          method: 'POST',
          headers: { 'X-A2A-Token': TOKEN }
        });
        assert.strictEqual(res.status, 200);
      }

      const officeDir = path.join(srv.pluginsDir, 'agent-office');
      const manifestPath = path.join(officeDir, 'plugin.json');
      const htmlPath = path.join(officeDir, 'index.html');

      const damages = [
        ['deleted index.html', () => fs.unlinkSync(htmlPath)],
        ['empty plugin.json', () => fs.writeFileSync(manifestPath, '')],
        ['broken JSON in plugin.json', () => fs.writeFileSync(manifestPath, '{not-valid-json')],
        ['folder instead of index.html', () => { fs.rmSync(htmlPath, { recursive: true, force: true }); fs.mkdirSync(htmlPath); }],
        ['folder instead of plugin.json', () => { fs.rmSync(manifestPath, { recursive: true, force: true }); fs.mkdirSync(manifestPath); }]
      ];

      for (const [label, corrupt] of damages) {
        corrupt();

        const brokenPage = await rawHttpRequest(srv.port, { reqPath: '/dashboard/plugins/agent-office/' });
        assert.strictEqual(brokenPage.status, 404, `${label}: broken plugin page should return 404`);
        assertReadableError(brokenPage.body, `${label}: broken page body`);

        const peerPage = await rawHttpRequest(srv.port, { reqPath: '/dashboard/plugins/healthy-peer/' });
        assert.strictEqual(peerPage.status, 200, `${label}: other plugin must still work`);
        assert.strictEqual(peerPage.body.split(GUARD).join(''), peerHtml.toString('utf-8'), label);

        const listed = await (await fetch(`${srv.base}/api/plugins?installed=1`)).json();
        assert.deepStrictEqual(listed.installed.map((p) => p.id), ['healthy-peer'], `${label}: damaged plugin excluded from list`);

        const repaired = await fetch(`${srv.base}/api/plugins/agent-office/install`, {
          method: 'POST',
          headers: { 'X-A2A-Token': TOKEN }
        });
        assert.strictEqual(repaired.status, 200, `${label}: reinstall must repair`);

        const fixedPage = await rawHttpRequest(srv.port, { reqPath: '/dashboard/plugins/agent-office/' });
        assert.strictEqual(fixedPage.status, 200, `${label}: repaired page must return 200`);
        assert.strictEqual(fixedPage.body.split(GUARD).join(''), officeHtml.toString('utf-8'), label);

        const listedAfter = await (await fetch(`${srv.base}/api/plugins?installed=1`)).json();
        assert.deepStrictEqual(listedAfter.installed.map((p) => p.id).sort(), ['agent-office', 'healthy-peer'], label);
        assert.deepStrictEqual(listTempEntries(srv.pluginsDir), [], label);
        await assertHealthy(srv.base);
      }
    } finally {
      await srv.stop();
      await market.close();
      removeTempDir(srv.root);
    }
  });

  test('case 9a: strange ids, disallowed methods and bad tokens all return 4xx and keep server healthy', async () => {
    const html = Buffer.from('<!doctype html><meta charset="utf-8"><body><p>office</p></body>', 'utf-8');
    const market = await startMarketServer((req, res) => {
      if (req.url === '/market.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          schema: 1,
          plugins: [makeMarketEntry(sampleManifest(), html)]
        }));
        return;
      }
      if (req.url === '/agent-office/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const srv = await startPanelServer(market.url);
    try {
      const badIds = ['..', '%2e%2e%2f', 'AgentOffice', 'a'.repeat(200), 'bad%00id'];
      for (const id of badIds) {
        const postRes = await rawHttpRequest(srv.port, {
          method: 'POST',
          reqPath: `/api/plugins/${id}/install`,
          headers: { 'X-A2A-Token': TOKEN }
        });
        assert.ok(postRes.status >= 400 && postRes.status < 500, `POST bad id ${id}: got ${postRes.status}`);

        const delRes = await rawHttpRequest(srv.port, {
          method: 'DELETE',
          reqPath: `/api/plugins/${id}`,
          headers: { 'X-A2A-Token': TOKEN }
        });
        assert.ok(delRes.status >= 400 && delRes.status < 500, `DELETE bad id ${id}: got ${delRes.status}`);

        const pageRes = await rawHttpRequest(srv.port, {
          method: 'GET',
          reqPath: `/dashboard/plugins/${id}/`
        });
        assert.ok(pageRes.status >= 400 && pageRes.status < 500, `GET page bad id ${id}: got ${pageRes.status}`);
      }

      for (const method of ['PUT', 'PATCH']) {
        for (const reqPath of ['/api/plugins', '/api/plugins/agent-office/install', '/api/plugins/agent-office']) {
          const res = await rawHttpRequest(srv.port, {
            method,
            reqPath,
            headers: { 'X-A2A-Token': TOKEN }
          });
          assert.strictEqual(res.status, 405, `${method} ${reqPath}: got ${res.status}`);
        }
      }

      const authCases = [
        { method: 'POST', reqPath: '/api/plugins/agent-office/install', headers: {} },
        { method: 'POST', reqPath: '/api/plugins/agent-office/install', headers: { 'X-A2A-Token': 'wrong-token' } },
        { method: 'POST', reqPath: '/api/plugins/agent-office/install', headers: { Authorization: 'Bearer wrong-token' } },
        { method: 'DELETE', reqPath: '/api/plugins/agent-office', headers: {} },
        { method: 'DELETE', reqPath: '/api/plugins/agent-office', headers: { 'X-A2A-Token': 'wrong-token' } },
        { method: 'DELETE', reqPath: '/api/plugins/agent-office', headers: { Authorization: 'Bearer wrong-token' } }
      ];
      for (const reqCase of authCases) {
        const res = await rawHttpRequest(srv.port, reqCase);
        assert.strictEqual(res.status, 401, `${reqCase.method} ${reqCase.reqPath} auth: got ${res.status}`);
      }

      await assertHealthy(srv.base);
    } finally {
      await srv.stop();
      await market.close();
      removeTempDir(srv.root);
    }
  });

  test('case 9b: a broken JSON body on install is ignored and the server stays healthy', async () => {
    const html = Buffer.from('<!doctype html><meta charset="utf-8"><body><p>office</p></body>', 'utf-8');
    const market = await startMarketServer((req, res) => {
      if (req.url === '/market.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          schema: 1,
          plugins: [makeMarketEntry(sampleManifest(), html)]
        }));
        return;
      }
      if (req.url === '/agent-office/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const srv = await startPanelServer(market.url);
    try {
      const brokenBodyRes = await rawHttpRequest(srv.port, {
        method: 'POST',
        reqPath: '/api/plugins/agent-office/install',
        headers: { 'X-A2A-Token': TOKEN, 'Content-Type': 'application/json' },
        body: '{not-valid-json'
      });
      await assertHealthy(srv.base);
      assert.strictEqual(brokenBodyRes.status, 200);
    } finally {
      await srv.stop();
      await market.close();
      removeTempDir(srv.root);
    }
  });

  test('case 9c: a 5 MB body on install is ignored or refused and the server stays healthy', async () => {
    const html = Buffer.from('<!doctype html><meta charset="utf-8"><body><p>office</p></body>', 'utf-8');
    const market = await startMarketServer((req, res) => {
      if (req.url === '/market.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          schema: 1,
          plugins: [makeMarketEntry(sampleManifest(), html)]
        }));
        return;
      }
      if (req.url === '/agent-office/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const srv = await startPanelServer(market.url);
    try {
      const bigBodyRes = await rawHttpRequest(srv.port, {
        method: 'POST',
        reqPath: '/api/plugins/agent-office/install',
        headers: { 'X-A2A-Token': TOKEN, 'Content-Type': 'application/json' },
        body: Buffer.alloc(5 * 1024 * 1024, 0x61)
      }).catch((err) => ({ status: err.code }));
      await assertHealthy(srv.base);
      assert.ok([200, 413, 'EPIPE', 'ECONNRESET'].includes(bigBodyRes.status), `got ${bigBodyRes.status}`);
    } finally {
      await srv.stop();
      await market.close();
      removeTempDir(srv.root);
    }
  });

  test('case 10: 200 quick list and page requests during an update never observe a mixed version', async () => {
    const htmlV1 = Buffer.from(`<!doctype html><meta charset="utf-8"><body><h1>V1</h1><p>${'OLD_VERSION_1_'.repeat(2000)}</p></body>`, 'utf-8');
    const htmlV2 = Buffer.from(`<!doctype html><meta charset="utf-8"><body><h1>V2</h1><p>${'NEW_VERSION_2_'.repeat(2000)}</p></body>`, 'utf-8');
    const expectedV1 = guardPage(htmlV1.toString('utf-8')).html.toString('utf-8');
    const expectedV2 = guardPage(htmlV2.toString('utf-8')).html.toString('utf-8');

    const layout = createServerLayout('a2a-plugins-case10-');
    seedInstalledPlugin(layout.pluginsDir, sampleManifest({ version: '1.0.0' }), htmlV1, 'market');

    const market = await startMarketServer((req, res, { timers }) => {
      if (req.url === '/market.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          schema: 1,
          plugins: [makeMarketEntry(sampleManifest({ version: '2.0.0' }), htmlV2)]
        }));
        return;
      }
      if (req.url === '/agent-office/index.html') {
        const t = setTimeout(() => {
          timers.delete(t);
          if (res.destroyed || res.writableEnded) return;
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(htmlV2);
        }, 80);
        timers.add(t);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const srv = await startPanelServer(market.url, { layout });
    try {
      const updatePromise = fetch(`${srv.base}/api/plugins/agent-office/install`, {
        method: 'POST',
        headers: { 'X-A2A-Token': TOKEN }
      });

      const pageStatuses = [];
      const listStatuses = [];
      let sawV1 = 0;
      let sawV2 = 0;

      for (let wave = 0; wave < 10; wave++) {
        const batch = [];
        for (let j = 0; j < 10; j++) {
          batch.push(
            rawHttpRequest(srv.port, { reqPath: '/dashboard/plugins/agent-office/' }).then((res) => {
              pageStatuses.push(res.status);
              assert.strictEqual(res.status, 200);
              if (res.body === expectedV1) sawV1++;
              else if (res.body === expectedV2) sawV2++;
              else assert.fail(`mixed or corrupted page body received (length ${res.body.length})`);
            }),
            fetch(`${srv.base}/api/plugins?installed=1`).then(async (res) => {
              listStatuses.push(res.status);
              assert.strictEqual(res.status, 200);
              const data = await res.json();
              assert.strictEqual(data.installed.length, 1);
              assert.strictEqual(data.installed[0].id, 'agent-office');
              assert.ok(
                data.installed[0].version === '1.0.0' || data.installed[0].version === '2.0.0',
                `unexpected version ${data.installed[0].version}`
              );
            })
          );
        }
        await Promise.all(batch);
        if (wave < 9) await new Promise((r) => setTimeout(r, 15));
      }

      const updateRes = await updatePromise;
      assert.strictEqual(updateRes.status, 200);
      assert.strictEqual((await updateRes.json()).plugin.version, '2.0.0');

      assert.strictEqual(pageStatuses.length, 100);
      assert.strictEqual(listStatuses.length, 100);
      assert.strictEqual(sawV1 + sawV2, 100);
      assert.ok(sawV1 > 0 && sawV2 > 0, `expected to observe both v1 (${sawV1}) and v2 (${sawV2}) across update`);

      const finalPage = await rawHttpRequest(srv.port, { reqPath: '/dashboard/plugins/agent-office/' });
      assert.strictEqual(finalPage.status, 200);
      assert.strictEqual(finalPage.body, expectedV2);
      await assertHealthy(srv.base);
    } finally {
      await srv.stop();
      await market.close();
      removeTempDir(layout.root);
    }
  });

  test('case 11a: CLI plugin add/remove errors return non-zero, one clear sentence, and no stack trace', async () => {
    const layout = createServerLayout('a2a-plugins-cli-err-');
    const closedPort = await freePort();
    const env = cleanEnv({
      HOME: layout.home,
      USERPROFILE: layout.home,
      A2A_HOME: layout.a2aHome,
      A2A_PLUGINS_DIR: layout.pluginsDir,
      A2A_SETTINGS_FILE: layout.settingsFile,
      A2A_PLUGIN_MARKET: `http://127.0.0.1:${closedPort}/market.json`,
      A2A_UPDATE_CHECK: '0',
      NO_COLOR: '1'
    });

    try {
      const missingRes = await runNode(CLI_PATH, ['plugin', 'add', path.join(layout.root, 'does-not-exist')], env);
      assert.notStrictEqual(missingRes.code, 0);
      assertReadableError(stripAnsi(missingRes.stderr), 'cli add missing folder');

      const unknownRemove = await runNode(CLI_PATH, ['plugin', 'remove', 'unknown-plugin'], env);
      assert.notStrictEqual(unknownRemove.code, 0);
      assertReadableError(stripAnsi(unknownRemove.stderr), 'cli remove unknown plugin');

      const noMarketInstall = await runNode(CLI_PATH, ['plugin', 'install', 'agent-office'], env);
      assert.notStrictEqual(noMarketInstall.code, 0);
      assertReadableError(stripAnsi(noMarketInstall.stderr), 'cli install with unreachable market');
    } finally {
      removeTempDir(layout.root);
    }
  });

  test('case 11b: CLI plugin add on a folder without rights returns non-zero, one clear sentence, and no stack trace', { skip: CHMOD_SKIP }, async () => {
    const layout = createServerLayout('a2a-plugins-cli-noperm-');
    const lockedDir = path.join(layout.root, 'locked-plugin');
    fs.mkdirSync(lockedDir, { recursive: true });
    fs.writeFileSync(path.join(lockedDir, 'plugin.json'), JSON.stringify(sampleManifest(), null, 2));
    fs.writeFileSync(path.join(lockedDir, 'index.html'), '<!doctype html><body><p>locked</p></body>');
    fs.chmodSync(lockedDir, 0o000);

    const env = cleanEnv({
      HOME: layout.home,
      USERPROFILE: layout.home,
      A2A_HOME: layout.a2aHome,
      A2A_PLUGINS_DIR: layout.pluginsDir,
      A2A_SETTINGS_FILE: layout.settingsFile,
      A2A_UPDATE_CHECK: '0',
      NO_COLOR: '1'
    });

    try {
      const res = await runNode(CLI_PATH, ['plugin', 'add', lockedDir], env);
      assert.notStrictEqual(res.code, 0);
      const errText = stripAnsi(res.stderr).trim();
      assertReadableError(errText, 'cli add folder without rights');
      assert.doesNotMatch(errText, /not found/i, `folder without rights should report permission failure, got ${JSON.stringify(errText)}`);
    } finally {
      try { fs.chmodSync(lockedDir, 0o700); } catch (err) {}
      removeTempDir(layout.root);
    }
  });

  test('case 11c: CLI plugin list without a market says so and still works', async () => {
    const layout = createServerLayout('a2a-plugins-cli-nomarket-');
    fs.writeFileSync(layout.settingsFile, JSON.stringify({ A2A_PLUGIN_MARKET: '' }));
    const env = cleanEnv({
      HOME: layout.home,
      USERPROFILE: layout.home,
      A2A_HOME: layout.a2aHome,
      A2A_PLUGINS_DIR: layout.pluginsDir,
      A2A_SETTINGS_FILE: layout.settingsFile,
      A2A_UPDATE_CHECK: '0',
      NO_COLOR: '1'
    });

    try {
      const res = await runNode(CLI_PATH, ['plugin', 'list'], env);
      assert.strictEqual(res.code, 0);
      const output = stripAnsi(res.stdout);
      assert.match(output, /Installed plugins \(0\)/);
      assert.match(output, /Plugin market address is empty/);
      assert.doesNotMatch(output + res.stderr, /\n\s+at /);
    } finally {
      removeTempDir(layout.root);
    }
  });
});
