const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const TOKEN = 'g'.repeat(64);
let fakeFcc;
let fake9Router;
let fakeOllama;
let main;

const authed = () => ({ 'X-A2A-Token': TOKEN, 'Content-Type': 'application/json' });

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

function startMockGateway({ expectedKey = null, modelsPayload, pathMatch = '/v1/models' }) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization || '';
    const bearer = auth.replace(/^Bearer\s+/i, '');
    const apiKey = req.headers['x-api-key'] || '';
    const key = bearer || apiKey;
    seen.push({ url: req.url, key });
    if (req.url !== pathMatch) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }
    if (expectedKey && key !== expectedKey) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(modelsPayload));
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ seen, port, baseUrl: `http://127.0.0.1:${port}`, close: () => server.close() });
    })
  );
}

async function startInstance() {
  const port = await freePort();
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-gateway-test-'));
  const workspace = path.join(sandbox, 'ws');
  const home = path.join(sandbox, 'home');
  fs.mkdirSync(workspace);
  fs.mkdirSync(home);
  const env = {
    ...process.env,
    HOME: home,
    A2A_PORT: String(port),
    A2A_HOME: sandbox,
    A2A_TOKEN_FILE: path.join(sandbox, 'token'),
    A2A_LOGS_DIR: path.join(sandbox, 'logs'),
    A2A_ACCOUNTS_DIR: path.join(sandbox, 'accounts'),
    A2A_PRESETS_DIR: path.join(sandbox, 'presets'),
    A2A_TEAMS_DIR: path.join(sandbox, 'teams'),
    A2A_REAL_HOME: home,
    A2A_UPDATE_CHECK: '0',
    AGY_BIN: path.join(__dirname, process.platform === 'win32' ? 'fake-agy.cmd' : 'fake-agy.sh'),
    CLAUDE_BIN: path.join(__dirname, process.platform === 'win32' ? 'fake-claude.cmd' : 'fake-claude.sh'),
    CODEX_BIN: path.join(__dirname, process.platform === 'win32' ? 'fake-codex.cmd' : 'fake-codex.sh'),
    FAKE_ARGS_FILE: path.join(sandbox, 'fake_args.log'),
    FAKE_CLAUDE_MODE: 'stream',
    FAKE_CODEX_MODE: 'stream',
    ANTHROPIC_API_KEY: 'sk-leaked-from-shell-must-not-pass'
  };
  fs.writeFileSync(env.A2A_TOKEN_FILE, TOKEN + '\n');
  const proc = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env, stdio: 'ignore' });
  const instance = { base: `http://127.0.0.1:${port}`, sandbox, workspace, env, proc };
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${instance.base}/health`)).ok) return instance;
    } catch (err) {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('server did not start');
}

async function waitFor(check, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('timed out');
}

const post = async (url, body, headers = authed()) => {
  const res = await fetch(main.base + url, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};

const put = async (url, body) => {
  const res = await fetch(main.base + url, { method: 'PUT', headers: authed(), body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};

async function runTask(account) {
  const { body } = await post('/api/tasks', { role: 'web-engineer', prompt: 'verify gateway env', workspace: main.workspace, mode: 'plan', account });
  return waitFor(async () => {
    const task = (await (await fetch(`${main.base}/api/tasks`)).json()).tasks.find((t) => t.id === body.taskId);
    return task && task.status !== 'running' ? task : null;
  });
}

before(async () => {
  fakeFcc = await startMockGateway({
    expectedKey: 'freecc',
    modelsPayload: { data: [{ id: 'claude-sonnet-4-5' }, { id: 'nvidia/llama-3.3-70b' }] }
  });
  fake9Router = await startMockGateway({
    expectedKey: '9r-secret-key',
    modelsPayload: { data: [{ id: 'kr/claude-sonnet-4.5' }, { id: 'combo/fast-free' }] }
  });
  fakeOllama = await startMockGateway({
    expectedKey: null,
    modelsPayload: { models: [{ name: 'qwen2.5-coder:32b' }, { name: 'deepseek-r1:14b' }] }
  });
  main = await startInstance();
});

after(async () => {
  if (main && main.proc && main.proc.exitCode === null) {
    await new Promise((resolve) => {
      const killTimer = setTimeout(() => {
        try {
          main.proc.kill('SIGKILL');
        } catch (err) {}
        resolve();
      }, 2000);
      main.proc.once('exit', () => {
        clearTimeout(killTimer);
        resolve();
      });
      try {
        main.proc.kill('SIGTERM');
      } catch (err) {
        clearTimeout(killTimer);
        resolve();
      }
    });
  }
  fs.rmSync(main.sandbox, { recursive: true, force: true });
  fakeFcc.close();
  fake9Router.close();
  fakeOllama.close();
});

test('api-services exposes Free Claude Code, 9Router, and open-source gateway metadata safely', async () => {
  const { services } = await (await fetch(`${main.base}/api/api-services`)).json();
  const byId = Object.fromEntries(services.map((s) => [s.id, s]));

  for (const id of ['free-claude-code', '9router', '9router-codex', 'claude-code-router', 'litellm', 'ollama']) {
    assert.ok(byId[id], `missing gateway service ${id}`);
    assert.strictEqual(byId[id].category, 'gateway');
    assert.strictEqual(byId[id].keyOptional, true);
    assert.strictEqual(byId[id].probeSupported, true);
  }
  assert.strictEqual(byId['free-claude-code'].baseUrl, 'http://127.0.0.1:8082');
  assert.strictEqual(byId['free-claude-code'].defaultKey, 'freecc');
  assert.strictEqual(byId['9router'].baseUrl, 'http://localhost:20128');
  assert.strictEqual(byId['9router-codex'].baseUrl, 'http://localhost:20128/v1');
  assert.strictEqual(byId['9router-codex'].engine, 'codex');
  assert.ok(!JSON.stringify(services).includes('keyVar'));
});

test('Free Claude Code account works with optional default key, discovers models, and sets gateway env', async () => {
  const created = await post('/api/accounts', {
    id: 'fcc-1',
    label: 'Free Claude Code',
    apiKey: { service: 'free-claude-code', baseUrl: fakeFcc.baseUrl }
  });
  assert.strictEqual(created.status, 201, JSON.stringify(created.body));
  const account = created.body.account;
  assert.strictEqual(account.provider, 'claude');
  assert.strictEqual(account.status.state, 'signed-in');
  assert.match(account.status.detail, /2 models discovered/);
  assert.strictEqual(account.apiKey.last4, 'eecc');

  const models = await (await fetch(`${main.base}/api/accounts/fcc-1/models`)).json();
  assert.deepStrictEqual(models.models.map((m) => m.id), ['claude-sonnet-4-5', 'nvidia/llama-3.3-70b']);

  fs.writeFileSync(main.env.FAKE_ARGS_FILE, '');
  const task = await runTask('fcc-1');
  assert.strictEqual(task.status, 'completed');
  const logged = fs.readFileSync(main.env.FAKE_ARGS_FILE, 'utf-8');
  assert.match(logged, /ANTHROPIC_AUTH_TOKEN_SET: yes/);
  assert.match(logged, /ANTHROPIC_API_KEY_SET: no/);
  assert.ok(logged.includes(`ANTHROPIC_BASE_URL: ${fakeFcc.baseUrl}`));
});

test('9Router works for Claude Code (with auth check) and Codex (with config.toml)', async () => {
  // Wrong key -> signed-out
  const bad = await post('/api/accounts', {
    id: 'nine-claude',
    apiKey: { service: '9router', baseUrl: fake9Router.baseUrl, key: 'wrong' }
  });
  assert.strictEqual(bad.status, 201);
  assert.strictEqual(bad.body.account.status.state, 'signed-out');
  assert.match(bad.body.account.status.detail, /rejected the API key/);

  // Replace with valid key -> signed-in + models discovered
  const fixed = await put('/api/accounts/nine-claude/api-key', { key: '9r-secret-key' });
  assert.strictEqual(fixed.status, 200);
  assert.strictEqual(fixed.body.account.status.state, 'signed-in');
  assert.match(fixed.body.account.status.detail, /2 models discovered/);

  // Codex / OpenAI-compatible 9Router endpoint
  const codex = await post('/api/accounts', {
    id: 'nine-codex',
    model: 'kr/claude-sonnet-4.5',
    apiKey: { service: '9router-codex', baseUrl: `${fake9Router.baseUrl}/v1`, key: '9r-secret-key' }
  });
  assert.strictEqual(codex.status, 201, JSON.stringify(codex.body));
  assert.strictEqual(codex.body.account.provider, 'codex');
  assert.strictEqual(codex.body.account.status.state, 'signed-in');
  const toml = fs.readFileSync(path.join(main.sandbox, 'accounts', 'nine-codex', 'codex', 'config.toml'), 'utf-8');
  assert.ok(toml.includes(`base_url = "${fake9Router.baseUrl}/v1"`));
  assert.match(toml, /^wire_api = "responses"$/m);
});

test('POST /api/api-services/probe discovers Ollama/gateway models, requires auth, and blocks unsafe URLs', async () => {
  // Missing token -> 401
  const noAuth = await post('/api/api-services/probe', { service: 'free-claude-code', baseUrl: fakeFcc.baseUrl }, { 'Content-Type': 'application/json' });
  assert.strictEqual(noAuth.status, 401);

  // Non-loopback http:// -> 400 (SSRF protection)
  const badUrl = await post('/api/api-services/probe', { service: 'free-claude-code', baseUrl: 'http://169.254.169.254' });
  assert.strictEqual(badUrl.status, 400);
  assert.match(badUrl.body.error, /https/);

  // Ollama shape `{ models: [{ name }] }`
  const ollamaProbe = await post('/api/api-services/probe', { service: 'ollama', baseUrl: fakeOllama.baseUrl });
  assert.strictEqual(ollamaProbe.status, 200);
  assert.strictEqual(ollamaProbe.body.reachable, true);
  assert.strictEqual(ollamaProbe.body.state, 'signed-in');
  assert.deepStrictEqual(ollamaProbe.body.models.map((m) => m.id), ['qwen2.5-coder:32b', 'deepseek-r1:14b']);

  // Unreachable local port -> reachable: false, helpful error
  const deadPort = await freePort();
  const deadProbe = await post('/api/api-services/probe', { service: 'litellm', baseUrl: `http://127.0.0.1:${deadPort}` });
  assert.strictEqual(deadProbe.status, 200);
  assert.strictEqual(deadProbe.body.reachable, false);
  assert.strictEqual(deadProbe.body.state, 'error');
  assert.match(deadProbe.body.detail, /Make sure LiteLLM Proxy is running/);
});

test('CLI lists open-source gateways and adds Free Claude Code without requiring piped key', async () => {
  const cli = (args) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'cli.js'), 'accounts', ...args], { env: main.env });
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (out += c));
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(out))));
    child.stdin.end('');
  });

  const servicesOut = await cli(['services']);
  assert.match(servicesOut, /free-claude-code/);
  assert.match(servicesOut, /9router/);
  assert.match(servicesOut, /key optional/);

  const addOut = await cli(['add', 'fcc-cli', '--service', 'free-claude-code', '--base-url', fakeFcc.baseUrl]);
  assert.match(addOut, /Created API key account "fcc-cli" \(Free Claude Code/);
  assert.match(addOut, /2 models discovered/);
});

test('OWASP A05 & A10: blocks cloud metadata SSRF, embedded credentials, HTTP redirects, and sends hardened headers', async () => {
  // Cloud metadata endpoints blocked even over HTTPS
  for (const url of [
    'https://169.254.169.254/latest/meta-data',
    'https://metadata.google.internal/computeMetadata',
    'https://user:pass@api.example.com'
  ]) {
    const res = await post('/api/api-services/probe', { service: 'custom-anthropic', baseUrl: url });
    assert.strictEqual(res.status, 400, `expected 400 for ${url}`);
  }

  // Redirects (302 -> metadata) must NOT be followed
  let targetHit = false;
  const redirector = http.createServer((req, res) => {
    if (req.url === '/secret') {
      targetHit = true;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'leaked' }] }));
      return;
    }
    res.writeHead(302, { Location: `http://127.0.0.1:${redirector.address().port}/secret` });
    res.end();
  });
  await new Promise((resolve) => redirector.listen(0, '127.0.0.1', resolve));
  try {
    const probe = await post('/api/api-services/probe', {
      service: 'free-claude-code',
      baseUrl: `http://127.0.0.1:${redirector.address().port}`
    });
    assert.strictEqual(probe.status, 200);
    assert.strictEqual(probe.body.state, 'error');
    assert.match(probe.body.detail, /Redirects are disabled/);
    assert.strictEqual(targetHit, false, 'probe must never follow HTTP redirects');
  } finally {
    redirector.close();
  }

  // Hardened dashboard security headers
  const dash = await fetch(`${main.base}/dashboard`);
  assert.strictEqual(dash.status, 200);
  assert.strictEqual(dash.headers.get('x-frame-options'), 'DENY');
  assert.strictEqual(dash.headers.get('x-content-type-options'), 'nosniff');
  assert.strictEqual(dash.headers.get('cross-origin-opener-policy'), 'same-origin');
  assert.strictEqual(dash.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.match(dash.headers.get('permissions-policy') || '', /camera=\(\)/);
  assert.match(dash.headers.get('content-security-policy') || '', /object-src 'none'/);
});

test('probe validation, HTTP error/empty-body handling, x-api-key header, optional key spaces, and CLI missing key', async () => {
  const unknownSvc = await post('/api/api-services/probe', { service: 'nonexistent-service', baseUrl: fakeFcc.baseUrl });
  assert.strictEqual(unknownSvc.status, 400);
  assert.match(unknownSvc.body.error, /Unknown API service/);

  const invalidUrl = await post('/api/api-services/probe', { service: 'custom-anthropic', baseUrl: 'https://example.com:99999' });
  assert.strictEqual(invalidUrl.status, 400);
  assert.match(invalidUrl.body.error, /not a valid URL/);

  const badGatewayKey = await post('/api/accounts', {
    id: 'fcc-bad-key',
    apiKey: { service: 'free-claude-code', baseUrl: fakeFcc.baseUrl, key: 'bad key' }
  });
  assert.strictEqual(badGatewayKey.status, 400);
  assert.match(badGatewayKey.body.error, /1 to 1024 characters without spaces/);

  let mode = 'empty';
  const receivedHeaders = [];
  const edgeServer = http.createServer((req, res) => {
    receivedHeaders.push(req.headers);
    if (mode === 'empty') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (mode === 'status503') {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unavailable' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'claude-sonnet-4-6', display_name: 'Claude Sonnet 4.6' }] }));
  });
  await new Promise((resolve) => edgeServer.listen(0, '127.0.0.1', resolve));
  const edgeBase = `http://127.0.0.1:${edgeServer.address().port}`;
  const prevCheckUrl = process.env.A2A_API_CHECK_URL;
  try {
    const emptyProbe = await post('/api/api-services/probe', { service: 'free-claude-code', baseUrl: edgeBase });
    assert.strictEqual(emptyProbe.status, 200);
    assert.strictEqual(emptyProbe.body.reachable, true);
    assert.strictEqual(emptyProbe.body.state, 'signed-in');
    assert.deepStrictEqual(emptyProbe.body.models, []);

    mode = 'status503';
    const errProbe = await post('/api/api-services/probe', { service: 'free-claude-code', baseUrl: edgeBase });
    assert.strictEqual(errProbe.status, 200);
    assert.strictEqual(errProbe.body.reachable, true);
    assert.strictEqual(errProbe.body.state, 'error');
    assert.match(errProbe.body.detail, /answered HTTP 503/);

    mode = 'anthropic';
    process.env.A2A_API_CHECK_URL = `${edgeBase}/v1/models`;
    const apiServices = require('../src/api-services');
    const anthropicProbe = await apiServices.probeEndpoint({
      service: apiServices.getService('anthropic'),
      baseUrl: null,
      key: 'sk-ant-test-key-123456'
    });
    assert.strictEqual(anthropicProbe.reachable, true);
    assert.strictEqual(anthropicProbe.state, 'signed-in');
    assert.deepStrictEqual(anthropicProbe.models, [{ id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' }]);
    const lastHeaders = receivedHeaders[receivedHeaders.length - 1];
    assert.strictEqual(lastHeaders['x-api-key'], 'sk-ant-test-key-123456');
    assert.strictEqual(lastHeaders['anthropic-version'], '2023-06-01');
  } finally {
    if (prevCheckUrl === undefined) delete process.env.A2A_API_CHECK_URL;
    else process.env.A2A_API_CHECK_URL = prevCheckUrl;
    edgeServer.close();
  }

  const cliEnv = { ...main.env };
  delete cliEnv.A2A_API_KEY;
  const cliResult = await new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'cli.js'), 'accounts', 'add', 'ds-missing-key', '--service', 'deepseek'], { env: cliEnv });
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (out += c));
    child.on('close', (code) => resolve({ code, out }));
    child.stdin.end('');
  });
  assert.notStrictEqual(cliResult.code, 0);
  assert.match(cliResult.out, /Pipe the API key in/);
});

test('OmniRoute runs Claude Code and Codex, and needs a key', async () => {
  const { services } = await (await fetch(`${main.base}/api/api-services`)).json();
  const [claude, codex] = ['omniroute', 'omniroute-codex'].map((id) => services.find((service) => service.id === id));
  assert.deepStrictEqual([claude.engine, claude.baseUrl, claude.keyOptional, claude.models.main], ['claude', 'http://127.0.0.1:20128', false, 'auto']);
  assert.deepStrictEqual([codex.engine, codex.baseUrl, codex.keyOptional, codex.models.main], ['codex', 'http://127.0.0.1:20128/v1', false, 'auto']);

  const omni = await startMockGateway({ expectedKey: 'omni-secret-key', modelsPayload: { object: 'list', data: [{ id: 'auto' }, { id: 'cc/claude-sonnet' }] } });
  try {
    const noKey = await post('/api/accounts', { id: 'omni-none', apiKey: { service: 'omniroute', baseUrl: omni.baseUrl } });
    assert.strictEqual(noKey.status, 400);
    assert.match(noKey.body.error, /Paste the API key/);
    const wrongEngine = await post('/api/accounts', { id: 'omni-wrong', provider: 'codex', apiKey: { service: 'omniroute', baseUrl: omni.baseUrl, key: 'omni-secret-key' } });
    assert.strictEqual(wrongEngine.status, 400);
    assert.match(wrongEngine.body.error, /runs with Claude Code, not Codex/);
    assert.deepStrictEqual(omni.seen, [], 'nothing is asked before the input is right');

    const made = await post('/api/accounts', { id: 'omni-claude', apiKey: { service: 'omniroute', baseUrl: omni.baseUrl, key: 'omni-secret-key' } });
    assert.strictEqual(made.status, 201, JSON.stringify(made.body));
    assert.deepStrictEqual([made.body.account.status.state, made.body.account.model, made.body.account.apiKey.fastModel], ['signed-in', 'auto', null]);
    const task = await runTask('omni-claude');
    assert.strictEqual(task.status, 'completed');
    const seen = fs.readFileSync(main.env.FAKE_ARGS_FILE, 'utf-8').split('ARGV: ').at(-1);
    assert.ok(seen.includes(`ANTHROPIC_BASE_URL: ${omni.baseUrl}\n`), 'Claude Code talks to the gateway');
    assert.match(seen, /ANTHROPIC_AUTH_TOKEN_SET: yes/);
    assert.match(seen, /ANTHROPIC_API_KEY_SET: no/, 'a key from the shell is not used by mistake');
    assert.match(seen, /ANTHROPIC_MODEL: auto|--model auto/);

    const viaCodex = await post('/api/accounts', { id: 'omni-codex', apiKey: { service: 'omniroute-codex', baseUrl: `${omni.baseUrl}/v1`, key: 'omni-secret-key' } });
    assert.strictEqual(viaCodex.status, 201, JSON.stringify(viaCodex.body));
    assert.deepStrictEqual([viaCodex.body.account.status.state, viaCodex.body.account.model], ['signed-in', 'auto']);
    const toml = fs.readFileSync(path.join(main.sandbox, 'accounts', 'omni-codex', 'codex', 'config.toml'), 'utf-8');
    assert.ok(toml.includes(`base_url = "${omni.baseUrl}/v1"`));
    assert.ok(!toml.includes('omni-secret-key'), 'the key is not in the config file');
  } finally {
    omni.close();
  }
});

test('a gateway that is wrong, broken, slow to start or gone is named in plain words', async () => {
  let reply = (res) => res.end('{}');
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    reply(res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const check = async (id) => (await (await fetch(`${main.base}/api/accounts/${id}/check`, { method: 'POST', headers: authed(), body: '{}' })).json()).account.status;
  try {
    const cases = {
      'omniroute': [
        [(res) => { res.statusCode = 401; res.end('{"error":"no"}'); }, 'signed-out', /rejected the API key/],
        [(res) => { res.statusCode = 403; res.end(); }, 'signed-out', /HTTP 403/],
        [(res) => { res.statusCode = 500; res.end('boom'); }, 'error', /answered HTTP 500/],
        [(res) => { res.statusCode = 404; res.end('<html>'); }, 'error', /answered HTTP 404/],
        [(res) => { res.setHeader('Content-Type', 'text/html'); res.end('<html>my router</html>'); }, 'error', /not like OmniRoute.*another program may use it/],
        [(res) => res.end(''), 'error', /not like OmniRoute/],
        [(res) => res.end('{"data":[{"id":"auto"'), 'error', /not like OmniRoute/],
        [(res) => { res.writeHead(302, { Location: '/login' }); res.end(); }, 'error', /Redirects are disabled/],
        [(res) => res.destroy(), 'error', /Could not reach OmniRoute.*Make sure OmniRoute/],
        [(res) => res.end('{"data":[null,5,{"id":7},{"id":"auto"}]}'), 'signed-in', /1 model discovered/]
      ]
    };
    for (const [service, answers] of Object.entries(cases)) {
      [reply] = answers[0];
      const { status, body } = await post('/api/accounts', { id: 'omni-edge', apiKey: { service, baseUrl, key: 'omni-secret-key' } });
      assert.strictEqual(status, 201, JSON.stringify(body));
      for (const [next, state, detail] of answers) {
        reply = next;
        const result = await check('omni-edge');
        assert.strictEqual(result.state, state, result.detail);
        assert.match(result.detail, detail);
        assert.ok(!result.detail.includes('omni-secret-key'));
      }
    }
    assert.deepStrictEqual([...new Set(hits)].sort(), ['/v1/messages', '/v1/models'], 'redirects are never followed');
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    assert.match((await check('omni-edge')).detail, /Could not reach OmniRoute .* Make sure OmniRoute .* is running at/);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('a gateway that shows its models to everyone is still asked whether the key works, without using a model', async () => {
  const asked = [];
  let answer = (key) => (key === 'nine-real-key' ? 400 : 401);
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const key = (req.headers.authorization || '').replace('Bearer ', '');
      asked.push(`${req.method} ${req.url} ${body}`);
      const status = req.url.endsWith('/models') ? 200 : answer(key);
      if (!status) return res.destroy();
      res.writeHead(status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(status === 200 ? { data: [{ id: 'kr/one' }] } : { error: { message: 'x' } }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const root = `http://127.0.0.1:${server.address().port}`;
  const probe = async (service, key, baseUrl = root) => (await post('/api/api-services/probe', { service, baseUrl, key })).body;
  try {
    for (const [service, baseUrl, path] of [['9router', root, '/v1/messages'], ['9router', `${root}/v1/`, '/v1/messages'], ['9router-codex', `${root}/v1`, '/v1/responses'], ['omniroute', root, '/v1/messages'], ['omniroute-codex', `${root}/v1`, '/v1/responses']]) {
      asked.length = 0;
      const none = await probe(service, undefined, baseUrl);
      assert.strictEqual(none.state, 'signed-out', `${service}: ${none.detail}`);
      assert.match(none.detail, /is running at .* but it wants a key\. Copy the key from its dashboard/);
      assert.match((await probe(service, 'nine-wrong-key', baseUrl)).detail, /does not accept this key/);
      const good = await probe(service, 'nine-real-key', baseUrl);
      assert.deepStrictEqual([good.state, good.models.length], ['signed-in', 1]);
      assert.deepStrictEqual([...new Set(asked)], ['GET /v1/models ', `POST ${path} {}`], 'an empty request never reaches a provider');
    }
    for (const status of [200, 404, 429, 500, 0]) {
      answer = () => status;
      assert.strictEqual((await probe('9router', 'nine-real-key')).state, 'signed-in', `HTTP ${status} says nothing about the key`);
    }
    answer = () => 401;
    assert.strictEqual((await probe('free-claude-code', undefined)).state, 'signed-in', 'other gateways are not asked');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('open pages hear about every real change of an account, and about nothing else', async () => {
  const omni = await startMockGateway({ expectedKey: 'omni-secret-key', modelsPayload: { data: [{ id: 'auto' }] } });
  const stream = new AbortController();
  let heard = '';
  const res = await fetch(`${main.base}/api/events`, { headers: authed(), signal: stream.signal });
  const reading = (async () => {
    try {
      for await (const chunk of res.body) heard += Buffer.from(chunk).toString();
    } catch (err) {}
  })();
  const announced = async (step) => {
    heard = '';
    const status = await step();
    await new Promise((resolve) => setTimeout(resolve, 250));
    return [status, (heard.match(/^event: accounts$/gm) || []).length];
  };
  const send = async (method, url, body) => (await fetch(main.base + url, { method, headers: authed(), body: body && JSON.stringify(body) })).status;
  try {
    await waitFor(() => heard.includes('event: hello'));
    assert.deepStrictEqual(await announced(() => send('POST', '/api/accounts', { id: 'heard-1', apiKey: { service: 'omniroute', baseUrl: omni.baseUrl, key: 'omni-wrong-key' } })), [201, 1]);
    assert.deepStrictEqual(await announced(() => send('GET', '/api/accounts')), [200, 0]);
    assert.deepStrictEqual(await announced(() => send('POST', '/api/accounts/heard-1/check', {})), [200, 0], 'the same result is no news, so pages cannot refresh in a circle');
    assert.deepStrictEqual(await announced(() => send('PUT', '/api/accounts/heard-1/api-key', { key: 'omni-secret-key' })), [200, 1]);
    assert.deepStrictEqual(await announced(() => send('PUT', '/api/accounts/heard-1/api-key', { key: 'x' })), [400, 0], 'a refused change is no news');
    assert.deepStrictEqual(await announced(() => send('PUT', '/api/accounts/heard-1', { label: 'Tea shop' })), [200, 1]);
    assert.deepStrictEqual(await announced(() => send('DELETE', '/api/accounts/no-such-account')), [404, 0]);
    assert.deepStrictEqual(await announced(() => send('DELETE', '/api/accounts/heard-1')), [200, 1]);
  } finally {
    stream.abort();
    await reading;
    omni.close();
  }
});
