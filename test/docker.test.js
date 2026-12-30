const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { gateways, allowedClients, createForwarder } = require('../docker/start');

const ROOT = path.join(__dirname, '..');
const ROUTES = [
  'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT',
  'eth0\t00000000\t010012AC\t0003\t0\t0\t0\t00000000\t0\t0\t0',
  'eth0\t000012AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0',
  ''
].join('\n');

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

test('only the Docker gateway may reach the panel', () => {
  assert.deepStrictEqual(gateways(ROUTES), ['172.18.0.1']);
  const allowed = allowedClients({ routeTable: ROUTES, kernel: '6.8.0-1021-azure' });
  assert.strictEqual(allowed.check('172.18.0.1'), true);
  for (const address of ['172.18.0.5', '192.168.1.20', '192.168.65.1', '10.0.0.7', '127.0.0.1']) assert.strictEqual(allowed.check(address), false, address);
  assert.strictEqual(allowedClients({}).check('172.18.0.1'), false);
});

test('Docker Desktop reaches the panel from its own network, on Mac and Windows', () => {
  for (const kernel of ['6.12.54-linuxkit', '6.6.87.2-microsoft-standard-WSL2']) {
    const allowed = allowedClients({ routeTable: ROUTES, kernel });
    assert.strictEqual(allowed.check('192.168.65.1'), true, kernel);
    assert.strictEqual(allowed.check('192.168.1.20'), false, kernel);
  }
});

test('extra addresses can be allowed, and wide or broken ones are refused', () => {
  const allowed = allowedClients({ routeTable: ROUTES, extra: '10.1.2.3, 192.168.99.0/24' });
  assert.strictEqual(allowed.check('10.1.2.3'), true);
  assert.strictEqual(allowed.check('192.168.99.200'), true);
  assert.strictEqual(allowed.check('10.1.2.4'), false);
  for (const extra of ['0.0.0.0/0', '10.0.0.0/33', 'everyone', '10.0.0.1/', '::1']) assert.throws(() => allowedClients({ extra }), /A2A_DOCKER_CLIENTS/, extra);
});

test('the forwarder passes allowed connections on and closes all others', async () => {
  let requests = 0;
  const upstream = http.createServer((req, res) => {
    requests++;
    req.resume();
    req.on('end', () => res.end(`hello ${req.headers.host}`));
  });
  const port = await listen(upstream);
  const refused = [];
  const open = createForwarder({ port, allowed: allowedClients({ extra: '127.0.0.1' }) });
  const closed = createForwarder({ port, allowed: allowedClients({ routeTable: ROUTES }), onRefused: (address) => refused.push(address) });
  const openPort = await listen(open);
  const closedPort = await listen(closed);
  try {
    const answer = await fetch(`http://127.0.0.1:${openPort}/`, { method: 'POST', body: 'x'.repeat(200000) });
    assert.strictEqual(await answer.text(), `hello 127.0.0.1:${openPort}`);
    await assert.rejects(fetch(`http://127.0.0.1:${closedPort}/`));
    assert.deepStrictEqual([...new Set(refused)], ['127.0.0.1']);
    assert.strictEqual(requests, 1);
  } finally {
    for (const server of [open, closed, upstream]) {
      server.close();
      if (server.closeAllConnections) server.closeAllConnections();
    }
  }
});

test('the forwarder survives a server that is not there', async () => {
  const unused = net.createServer();
  const port = await listen(unused);
  await new Promise((resolve) => unused.close(resolve));
  const forwarder = createForwarder({ port, allowed: allowedClients({ extra: '127.0.0.1' }) });
  const openPort = await listen(forwarder);
  await assert.rejects(fetch(`http://127.0.0.1:${openPort}/`));
  await assert.rejects(fetch(`http://127.0.0.1:${openPort}/`));
  forwarder.close();
});

test('inside Docker Codex refuses read-only work and work that asks first, because it could keep neither', () => {
  const run = (docker) => JSON.parse(execFileSync(process.execPath, ['-e', `
    const providers = require('./src/providers');
    const sessions = require('./src/session-agents');
    const attempt = (build) => { try { return build().join(' ').replace(/['\\\\]/g, ''); } catch (err) { return err.message.slice(0, 41); } };
    const task = (mode) => attempt(() => providers.buildCommand('codex', { prompt: 'x', mode, workspace: '/tmp' }).args);
    const session = (autonomy, host) => attempt(() => sessions.buildCommand({ id: 's', kind: 'codex', name: 'n', autonomy, workspace: '~', host, target: 'me@example.com' }));
    const flags = (text) => (text.match(/-s read-only|--sandbox [a-z-]+|--ask-for-approval [a-z-]+|--dangerously-bypass-approvals-and-sandbox|^Codex cannot .*/g) || []).join(' ');
    console.log(JSON.stringify([task('plan'), task('accept-edits'), session('plan'), session('ask'), session('auto'), session('plan', 'box')].map(flags)));
  `], { encoding: 'utf-8', cwd: ROOT, env: { ...process.env, CODEX_BIN: process.execPath, A2A_DOCKER: docker } }));
  const refusal = 'Codex cannot work read-only inside Docker';
  const bypass = '--dangerously-bypass-approvals-and-sandbox';
  const readOnly = '--ask-for-approval on-request --sandbox read-only';
  assert.deepStrictEqual(run('1'), [refusal, bypass, refusal, 'Codex cannot ask before it acts inside Do', bypass, readOnly]);
  assert.deepStrictEqual(run(''), ['-s read-only', bypass, readOnly, '--ask-for-approval on-request --sandbox workspace-write', bypass, readOnly]);
});

test('inside Docker the panel names the Docker update command, offers sign-ins that work there and accepts gateways on your computer', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-docker-'));
  const run = (docker) => JSON.parse(execFileSync(process.execPath, ['-e', `
    const accounts = require('./src/accounts');
    const save = (baseUrl) => { try { accounts.createAccount({ id: 'g' + Math.random().toString(36).slice(2, 8), provider: 'claude', model: 'qwen3', apiKey: { service: 'ollama', baseUrl, key: 'local-key' } }); return 'saved'; } catch (err) { return err.message.slice(0, 40); } };
    const result = [save('http://host.docker.internal:11434'), save('http://host.docker.internal.example.com'), save('http://192.168.1.5:11434')];
    const { PROVIDERS } = require('./src/providers');
    const signIn = ['claude', 'codex', 'agy'].map((id) => PROVIDERS[id].loginMethods.join('+'));
    require('./src/updates').checkForUpdate().then((info) => console.log(JSON.stringify({ result, signIn, install: info.install, command: info.command, canUpdate: info.canUpdate })));
  `], {
    encoding: 'utf-8',
    cwd: ROOT,
    env: { ...process.env, HOME: home, A2A_HOME: home, A2A_ACCOUNTS_DIR: path.join(home, 'accounts'), A2A_SETTINGS_FILE: path.join(home, 'settings.json'), A2A_UPDATE_CHECK: 'false', A2A_DOCKER: docker }
  }));
  const refusal = 'The base URL must be an https:// address';
  assert.deepStrictEqual(run('1'), { result: ['saved', refusal, refusal], signIn: ['browser', 'device', 'browser'], install: 'docker', command: 'docker compose pull && docker compose up -d', canUpdate: false });
  const outside = run('');
  assert.strictEqual(outside.result[0], refusal);
  assert.deepStrictEqual(outside.signIn, ['browser+terminal', 'browser+device+terminal', 'browser+terminal']);
});

test('the image gets every file the npm package has, and the compose file keeps the panel on this computer', () => {
  const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf-8').replace(/\r\n/g, '\n');
  const dockerfile = read('Dockerfile');
  for (const file of require('../package.json').files) assert.ok(dockerfile.includes(file), `${file} is missing in the Dockerfile`);
  assert.match(read('.gitattributes'), /^docker\/\*\.sh text eol=lf$/m);
  const compose = read('compose.yaml');
  const ports = compose.match(/ports:\n((?:\s+- .*\n)+)/)[1].trim().split('\n');
  assert.deepStrictEqual(ports.map((line) => line.trim()), ['- "127.0.0.1:${A2A_PORT:-5188}:${A2A_PORT:-5188}"']);
  assert.doesNotMatch(compose, /docker\.sock|privileged|network_mode/);
  assert.match(compose, /cap_drop: \[ALL\]/);
  assert.match(compose, /no-new-privileges:true/);
});
