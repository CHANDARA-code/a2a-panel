const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const out = require('../src/cli-output');
const { printDoctor } = require('../src/setup');
const { processExists } = require('../src/platform');

const ROOT = path.join(__dirname, '..');
const CLI = path.join(ROOT, 'cli.js');
const PKG_VERSION = require('../package.json').version;
const ANSI_RE = /\x1b\[[0-9;]*m/;

const trackedPids = new Set();
const tempDirs = [];
const activeServers = [];

after(() => {
  for (const srv of activeServers) {
    try {
      srv.close();
    } catch (err) {}
  }
  for (const pid of trackedPids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch (err) {}
  }
  for (const dir of tempDirs.reverse()) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (err) {}
  }
});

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

function makeSandbox(port, extraEnv = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-cli-out-'));
  tempDirs.push(root);
  const home = path.join(root, 'home');
  const a2aHome = path.join(home, '.a2a-panel');
  const logsDir = path.join(a2aHome, 'logs');
  const accountsDir = path.join(a2aHome, 'accounts');
  const presetsDir = path.join(a2aHome, 'presets');
  const teamsDir = path.join(a2aHome, 'teams');
  const sessionsDir = path.join(a2aHome, 'sessions');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(a2aHome, { recursive: true });

  const env = { ...process.env };
  delete env.NO_COLOR;
  delete env.FORCE_COLOR;
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    A2A_REAL_HOME: home,
    A2A_PORT: String(port),
    A2A_HOST: '127.0.0.1',
    A2A_HOME: a2aHome,
    A2A_LOGS_DIR: logsDir,
    A2A_TOKEN_FILE: path.join(a2aHome, 'token'),
    A2A_SETTINGS_FILE: path.join(a2aHome, 'settings.json'),
    A2A_ACCOUNTS_DIR: accountsDir,
    A2A_PRESETS_DIR: presetsDir,
    A2A_TEAMS_DIR: teamsDir,
    A2A_SESSIONS_DIR: sessionsDir,
    A2A_UPDATE_CHECK: '0'
  }, extraEnv);

  return { root, home, a2aHome, logsDir, accountsDir, presetsDir, teamsDir, sessionsDir, env };
}

function runCli(args, env, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf-8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf-8'); });
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch (err) {}
      reject(new Error(`CLI timed out (${args.join(' ')}):\nstdout: ${stdout}\nstderr: ${stderr}`));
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

function readPid(a2aHome) {
  const file = path.join(a2aHome, 'server.pid');
  if (!fs.existsSync(file)) return null;
  const pid = parseInt(fs.readFileSync(file, 'utf-8').trim(), 10);
  if (Number.isInteger(pid) && pid > 0) {
    trackedPids.add(pid);
    return pid;
  }
  return null;
}

function writeAccountsStore(accountsDir, store) {
  fs.mkdirSync(accountsDir, { recursive: true });
  fs.writeFileSync(path.join(accountsDir, 'accounts.json'), JSON.stringify(store, null, 2));
}

test('cli-output helpers handle color rules, Windows ASCII marks, padding, paths and durations', () => {
  assert.strictEqual(out.useColor({ isTTY: false }, {}), false);
  assert.strictEqual(out.useColor({ isTTY: true }, {}), true);
  assert.strictEqual(out.useColor({ isTTY: true }, { NO_COLOR: '1' }), false);
  assert.strictEqual(out.useColor({ isTTY: true }, { TERM: 'dumb' }), false);
  assert.strictEqual(out.useColor({ isTTY: false }, { FORCE_COLOR: '1' }), true);
  assert.strictEqual(out.useColor({ isTTY: true }, { FORCE_COLOR: '0' }), false);

  assert.deepStrictEqual(out.getMarks({}, 'win32'), { ok: 'OK', warn: '!', fail: 'x', dot: '*' });
  assert.deepStrictEqual(out.getMarks({ WT_SESSION: '1' }, 'win32'), { ok: '✓', warn: '!', fail: '✗', dot: '●' });
  assert.deepStrictEqual(out.getMarks({ TERM_PROGRAM: 'vscode' }, 'win32'), { ok: '✓', warn: '!', fail: '✗', dot: '●' });
  assert.deepStrictEqual(out.getMarks({}, 'darwin'), { ok: '✓', warn: '!', fail: '✗', dot: '●' });

  const colored = out.createOutput({ stream: { isTTY: true }, env: {}, platform: 'darwin' });
  const plain = out.createOutput({ stream: { isTTY: false }, env: {}, platform: 'darwin' });
  assert.strictEqual(colored.visibleLength(colored.green('hello')), 5);
  assert.strictEqual(colored.stripAnsi(colored.padEnd(colored.cyan('Panel'), 10)), 'Panel     ');
  assert.strictEqual(ANSI_RE.test(plain.ok('ready')), false);
  assert.strictEqual(ANSI_RE.test(colored.ok('ready')), true);

  const fieldsText = plain.fields([['Panel', 'http://127.0.0.1:5188'], ['Empty', ''], ['Skip', null], ['Telegram', 'off']]);
  assert.ok(fieldsText.includes('Panel'));
  assert.ok(fieldsText.includes('Telegram'));
  assert.ok(!fieldsText.includes('Empty'));
  assert.ok(!fieldsText.includes('Skip'));

  assert.strictEqual(out.homePath('/Users/alice/.a2a-panel/server.log', '/Users/alice'), '~/.a2a-panel/server.log');
  assert.strictEqual(out.homePath('/Users/alice2/.a2a-panel/server.log', '/Users/alice'), '/Users/alice2/.a2a-panel/server.log');
  assert.strictEqual(out.homePath('/Users/alice', '/Users/alice'), '~');

  assert.strictEqual(out.duration(42), '42 s');
  assert.strictEqual(out.duration(180), '3 min');
  assert.strictEqual(out.duration(7500), '2 h 5 min');
  assert.strictEqual(out.duration(7200), '2 h');
  assert.strictEqual(out.duration(90000), '1 d 1 h');

  const now = Date.now();
  assert.strictEqual(out.relativeTime(new Date(now - 2000).toISOString(), now), 'just now');
  assert.strictEqual(out.relativeTime(new Date(now - 5 * 60 * 1000).toISOString(), now), '5 min ago');
});

test('server start, already running, status, restart, stop and stale pid lifecycle', async () => {
  const port = await freePort();
  const box = makeSandbox(port);
  writeAccountsStore(box.accountsDir, {
    accounts: [
      {
        id: 'work-claude',
        provider: 'claude',
        label: 'Work (secret-work@example.com)',
        status: {
          state: 'signed-in',
          detail: 'Signed in as secret-work@example.com',
          email: 'secret-work@example.com'
        },
        identity: { email: 'secret-work@example.com' }
      }
    ],
    systemStatus: {
      claude: { state: 'signed-in', detail: 'Signed in as personal@example.com', email: 'personal@example.com' },
      codex: { state: 'signed-in', detail: 'Signed in' },
      agy: { state: 'signed-out', detail: 'Not signed in' }
    },
    systemLimits: {},
    systemBudgets: {},
    systemIdentities: {
      claude: { email: 'personal@example.com' }
    }
  });

  const offline = await runCli(['status'], box.env);
  assert.strictEqual(offline.code, 0);
  assert.ok(offline.stdout.includes('A2A Panel is not running'));
  assert.ok(offline.stdout.includes('a2a-panel server start'));
  assert.ok(offline.stdout.includes('MCP'));
  assert.strictEqual(ANSI_RE.test(offline.stdout), false);
  assert.ok(!offline.stdout.includes('secret-work@example.com'));
  assert.ok(!offline.stdout.includes('personal@example.com'));

  const started = await runCli(['server', 'start'], box.env);
  assert.strictEqual(started.code, 0, `server start failed: ${started.stderr}\n${started.stdout}`);
  assert.strictEqual(ANSI_RE.test(started.stdout), false);
  const pid1 = readPid(box.a2aHome);
  assert.ok(pid1, 'server.pid must be created');
  assert.ok(started.stdout.includes(`A2A Panel ${PKG_VERSION} is running`));
  assert.ok(started.stdout.includes(`http://127.0.0.1:${port}/dashboard`));
  assert.ok(started.stdout.includes(`127.0.0.1:${port}, only reachable from this computer`));
  assert.ok(started.stdout.includes(`background process, PID ${pid1}`));
  assert.ok(started.stdout.includes('Claude Code, Codex signed in'));
  assert.ok(started.stdout.includes('Antigravity signed out'));
  assert.ok(started.stdout.includes('Telegram'));
  assert.ok(started.stdout.includes('Logs'));
  assert.ok(!started.stdout.includes('secret-work@example.com'));
  assert.ok(!started.stdout.includes('personal@example.com'));

  const healthRes = await fetch(`http://127.0.0.1:${port}/health`);
  assert.strictEqual(healthRes.status, 200);
  const health = await healthRes.json();
  assert.strictEqual(health.status, 'healthy');
  assert.strictEqual(health.service, 'antigravity-a2a-protocol-server');
  assert.strictEqual(health.pid, pid1);
  assert.strictEqual(health.panelVersion, PKG_VERSION);

  const second = await runCli(['server', 'start'], box.env);
  assert.strictEqual(second.code, 0);
  assert.ok(second.stdout.includes('already running'));
  assert.ok(second.stdout.includes(`PID ${pid1}`));

  const online = await runCli(['status'], box.env);
  assert.strictEqual(online.code, 0);
  assert.ok(online.stdout.includes(`A2A Panel ${PKG_VERSION} is running`));
  assert.ok(online.stdout.includes(`http://127.0.0.1:${port}/dashboard`));
  assert.ok(online.stdout.includes(`PID ${pid1}`));
  assert.ok(!online.stdout.includes('secret-work@example.com'));
  assert.ok(!online.stdout.includes('personal@example.com'));

  const colored = await runCli(['status'], { ...box.env, FORCE_COLOR: '1' });
  assert.strictEqual(colored.code, 0);
  assert.strictEqual(ANSI_RE.test(colored.stdout), true);

  const noColor = await runCli(['status'], { ...box.env, NO_COLOR: '1', FORCE_COLOR: '1' });
  assert.strictEqual(noColor.code, 0);
  assert.strictEqual(ANSI_RE.test(noColor.stdout), false);

  const restarted = await runCli(['server', 'restart'], box.env);
  assert.strictEqual(restarted.code, 0, `server restart failed: ${restarted.stderr}`);
  const pid2 = readPid(box.a2aHome);
  assert.ok(pid2 && pid2 !== pid1, 'restart must spawn a new server pid');
  assert.ok(restarted.stdout.includes('restarted'));
  assert.ok(!restarted.stdout.includes('Stopped A2A Panel'), 'restart must show one combined result, not two');
  assert.ok(restarted.stdout.includes(`PID ${pid2}`));

  const stopped = await runCli(['server', 'stop'], box.env);
  assert.strictEqual(stopped.code, 0);
  assert.ok(stopped.stdout.includes(`PID ${pid2}`));
  assert.strictEqual(processExists(pid2), false);
  assert.strictEqual(fs.existsSync(path.join(box.a2aHome, 'server.pid')), false);

  fs.writeFileSync(path.join(box.a2aHome, 'server.pid'), String(pid2));
  const stale = await runCli(['server', 'stop'], box.env);
  assert.strictEqual(stale.code, 0);
  assert.ok(stale.stdout.toLowerCase().includes('not running'));
  assert.strictEqual(fs.existsSync(path.join(box.a2aHome, 'server.pid')), false);
});

test('server stop leaves programs alone that it did not start', async () => {
  const port = await freePort();
  const box = makeSandbox(port);
  const pidFile = path.join(box.a2aHome, 'server.pid');
  const alive = (child) => child.exitCode === null && child.signalCode === null;
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: box.env, stdio: 'ignore' });
  try {
    fs.mkdirSync(box.a2aHome, { recursive: true });
    let health = null;
    for (let i = 0; i < 100 && !health; i++) {
      health = await fetch(`http://127.0.0.1:${port}/health`).then((res) => res.json(), () => null);
      if (!health) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.strictEqual(health.pid, server.pid);

    for (const saved of [null, other.pid]) {
      for (const command of ['stop', 'restart']) {
        if (saved) fs.writeFileSync(pidFile, String(saved));
        const res = await runCli(['server', command], box.env);
        assert.strictEqual(res.code, 1);
        assert.ok(res.stderr.includes(`A2A Panel is running (PID ${server.pid}), but "a2a-panel server start" did not start it`));
        assert.strictEqual(fs.existsSync(pidFile), false);
      }
    }
    const inDocker = await runCli(['server', 'stop'], { ...box.env, A2A_DOCKER: '1' });
    assert.strictEqual(inDocker.code, 1);
    assert.ok(inDocker.stderr.includes('docker compose down'));
    const status = await runCli(['server', 'status'], { ...box.env, A2A_DOCKER: '1' });
    assert.strictEqual(status.code, 0);
    assert.match(status.stdout, /Service +Docker container/);
    assert.ok(!status.stdout.includes('a2a-panel server stop'));
    assert.ok(alive(server) && alive(other));

    server.kill();
    await new Promise((resolve) => server.once('exit', resolve));
    fs.writeFileSync(pidFile, String(other.pid));
    const stale = await runCli(['server', 'stop'], box.env);
    assert.strictEqual(stale.code, 0);
    assert.ok(stale.stdout.includes('was not running'));
    assert.strictEqual(fs.existsSync(pidFile), false);
    assert.ok(alive(other));
  } finally {
    server.kill();
    other.kill();
  }
});

test('status says so when the running server has another version than the command', async () => {
  const port = await freePort();
  const box = makeSandbox(port);
  let panelVersion;
  const old = http.createServer((req, res) => {
    res.writeHead(req.url === '/health' ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'healthy', service: 'antigravity-a2a-protocol-server', panelVersion }));
  });
  await new Promise((resolve) => old.listen(port, '127.0.0.1', resolve));
  activeServers.push(old);
  const unnamed = (await runCli(['status'], box.env)).stdout;
  assert.ok(unnamed.includes('A2A Panel is running\n'));
  assert.ok(unnamed.includes(`The server is an older version, this command is ${PKG_VERSION}. Run "a2a-panel server restart"`));
  panelVersion = '0.6.9';
  const named = (await runCli(['server', 'start'], box.env)).stdout;
  assert.ok(named.includes('A2A Panel 0.6.9 is already running'));
  assert.ok(named.includes('The server is version 0.6.9'));
  panelVersion = PKG_VERSION;
  assert.ok(!(await runCli(['status'], box.env)).stdout.includes('server restart'));
});

test('server start waits while a stopped server still lets go of its port', async () => {
  const port = await freePort();
  const box = makeSandbox(port);
  const closing = net.createServer((socket) => socket.destroy());
  await new Promise((resolve) => closing.listen(port, '127.0.0.1', resolve));
  setTimeout(() => closing.close(), 1200);
  const started = await runCli(['server', 'start'], box.env);
  readPid(box.a2aHome);
  assert.strictEqual(started.code, 0, started.stderr);
  assert.ok(started.stdout.includes('is running'));
  assert.strictEqual((await runCli(['server', 'stop'], box.env)).code, 0);
});

test('run explains why a task cannot start', async () => {
  const box = makeSandbox(await freePort());
  for (const extra of [[], ['--async']]) {
    const res = await runCli(['run', 'code-reviewer', 'look', '--workspace', path.join(box.root, 'missing'), ...extra], box.env);
    assert.strictEqual(res.code, 1);
    assert.strictEqual(res.stderr.trim(), `Error: Workspace does not exist: ${path.join(box.root, 'missing')}`);
  }
});

test('dashboard prints the address when no browser can be opened', { skip: process.platform === 'win32' }, async () => {
  const port = await freePort();
  const box = makeSandbox(port);
  const res = await runCli(['dashboard'], { ...box.env, PATH: box.a2aHome });
  assert.strictEqual(res.code, 0);
  assert.strictEqual(res.stderr, '');
  assert.strictEqual(res.stdout.trim(), `http://127.0.0.1:${port}/dashboard`);
});

test('server start fails cleanly when port is taken by another program', async () => {
  const port = await freePort();
  const box = makeSandbox(port);

  const other = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', service: 'some-other-service' }));
  });
  await new Promise((resolve) => other.listen(port, '127.0.0.1', resolve));
  activeServers.push(other);

  try {
    const res = await runCli(['server', 'start'], box.env);
    assert.strictEqual(res.code, 1);
    const combined = `${res.stdout}\n${res.stderr}`;
    assert.ok(combined.includes(`Port ${port} is used by another program`));
    assert.ok(combined.includes('A2A_PORT='));
    assert.ok(combined.includes('a2a-panel server start'));
    assert.strictEqual(fs.existsSync(path.join(box.a2aHome, 'server.pid')), false);
  } finally {
    other.close();
  }
});

test('server start fails cleanly when server crashes at start and shows new server.err lines only', async () => {
  const port = await freePort();
  const box = makeSandbox(port);
  const badTokenPath = path.join(box.a2aHome, 'token-as-dir');
  fs.mkdirSync(badTokenPath, { recursive: true });
  fs.writeFileSync(path.join(box.a2aHome, 'server.err'), 'OLD_ERROR_FROM_PREVIOUS_RUN\n');

  const res = await runCli(['server', 'start'], { ...box.env, A2A_TOKEN_FILE: badTokenPath });
  assert.strictEqual(res.code, 1);
  const combined = `${res.stdout}\n${res.stderr}`;
  assert.ok(combined.includes('failed to start') || combined.includes('exited'));
  assert.ok(combined.includes('server.err'));
  assert.ok(!combined.includes('OLD_ERROR_FROM_PREVIOUS_RUN'), 'must only show lines added since this start');
  assert.strictEqual(fs.existsSync(path.join(box.a2aHome, 'server.pid')), false);
});

test('help fits in 100 columns, lists all commands, and server help and unknown subcommands behave properly', async () => {
  const port = await freePort();
  const box = makeSandbox(port);

  const help = await runCli(['help'], box.env);
  assert.strictEqual(help.code, 0);
  assert.strictEqual(ANSI_RE.test(help.stdout), false);
  assert.ok(!help.stdout.includes('===='));
  assert.ok(!help.stdout.includes('----'));

  const lines = help.stdout.split(/\r?\n/);
  for (const line of lines) {
    assert.ok(line.length <= 100, `help line exceeds 100 chars (${line.length}): ${line}`);
  }

  for (const heading of ['Start here', 'Tasks', 'Accounts', 'Teams', 'Presets', 'Sessions', 'Server', 'Other']) {
    assert.ok(help.stdout.includes(heading), `missing heading: ${heading}`);
  }

  const expectedCommands = [
    'a2a-panel status',
    'a2a-panel dashboard',
    'a2a-panel doctor',
    'a2a-panel init',
    'a2a-panel list',
    'a2a-panel run ',
    'a2a-panel tasks',
    'a2a-panel logs',
    'a2a-panel usage',
    'a2a-panel accounts [list]',
    'a2a-panel accounts add',
    'a2a-panel accounts key',
    'a2a-panel accounts services',
    'a2a-panel accounts budget',
    'a2a-panel accounts login',
    'a2a-panel accounts check',
    'a2a-panel accounts logout',
    'a2a-panel accounts delete',
    'a2a-panel teams [list]',
    'a2a-panel teams show',
    'a2a-panel teams templates',
    'a2a-panel teams new',
    'a2a-panel teams delete',
    'a2a-panel teams run',
    'a2a-panel teams runs',
    'a2a-panel teams execute',
    'a2a-panel presets [list]',
    'a2a-panel presets show',
    'a2a-panel presets templates',
    'a2a-panel presets new',
    'a2a-panel presets default',
    'a2a-panel presets delete',
    'a2a-panel session list',
    'a2a-panel session new',
    'a2a-panel session open',
    'a2a-panel session send',
    'a2a-panel session read',
    'a2a-panel session stop',
    'a2a-panel session resume',
    'a2a-panel session delete',
    'a2a-panel session notes',
    'a2a-panel server start',
    'a2a-panel server stop',
    'a2a-panel server restart',
    'a2a-panel server run',
    'a2a-panel autostart [status]',
    'a2a-panel autostart enable',
    'a2a-panel autostart disable',
    'a2a-panel mcp',
    'a2a-panel version',
    'a2a-panel help'
  ];
  for (const cmd of expectedCommands) {
    assert.ok(help.stdout.includes(cmd), `missing command in help: ${cmd}`);
  }

  for (const arg of ['--help', 'help']) {
    const srvHelp = await runCli(['server', arg], box.env);
    assert.strictEqual(srvHelp.code, 0);
    assert.ok(srvHelp.stdout.includes('a2a-panel server start'));
    assert.ok(srvHelp.stdout.includes('a2a-panel server stop'));
    assert.ok(!srvHelp.stdout.includes('a2a-panel presets'));
    assert.ok(!srvHelp.stdout.includes('a2a-panel teams'));
  }

  const badServer = await runCli(['server', 'bogus'], box.env);
  assert.strictEqual(badServer.code, 1);
  const badCombined = `${badServer.stdout}\n${badServer.stderr}`;
  assert.ok(badCombined.includes('bogus'));
  assert.ok(badCombined.includes('server start'));
  assert.ok(badCombined.includes('server stop'));
  assert.ok(badCombined.includes('server restart'));
  assert.ok(badCombined.includes('server run'));
});

test('list, tasks, autostart status, doctor grouping and machine-readable commands work as expected', async () => {
  const port = await freePort();
  const box = makeSandbox(port);

  const listRes = await runCli(['list'], box.env);
  assert.strictEqual(listRes.code, 0);
  assert.strictEqual(ANSI_RE.test(listRes.stdout), false);
  assert.ok(listRes.stdout.includes('web-engineer'));
  assert.ok(!listRes.stdout.includes('----'));

  fs.mkdirSync(box.logsDir, { recursive: true });
  fs.writeFileSync(path.join(box.logsDir, 'task-sample-123.log'), 'sample output\n');
  const tasksRes = await runCli(['tasks'], box.env);
  assert.strictEqual(tasksRes.code, 0);
  assert.strictEqual(ANSI_RE.test(tasksRes.stdout), false);
  assert.ok(tasksRes.stdout.includes('task-sample-123'));
  assert.ok(tasksRes.stdout.includes('a2a-panel logs'));
  assert.ok(!tasksRes.stdout.includes('----'));

  const autoStatus = await runCli(['autostart', 'status'], box.env);
  assert.strictEqual(autoStatus.code, 0);
  assert.ok(autoStatus.stdout.includes('Start at login is off'));

  const verRes = await runCli(['version'], box.env);
  assert.strictEqual(verRes.code, 0);
  assert.strictEqual(verRes.stdout.trim(), PKG_VERSION);

  const dashRes = await runCli(['dashboard', '--no-open'], box.env);
  assert.strictEqual(dashRes.code, 0);
  assert.strictEqual(dashRes.stdout.trim(), `http://127.0.0.1:${port}/dashboard`);

  const logs = [];
  const origLog = console.log;
  console.log = (...args) => logs.push(args.join(' '));
  try {
    const okFail = printDoctor([
      { level: 'ok', label: 'Node.js', detail: 'v22.0.0' },
      { level: 'warn', label: 'git', detail: 'not found' },
      { level: 'fail', label: 'Antigravity CLI (agy)', detail: 'missing' }
    ]);
    assert.strictEqual(okFail, false);
    const rendered = logs.join('\n');
    const failIdx = rendered.indexOf('Required problems');
    const warnIdx = rendered.indexOf('Warnings');
    const passIdx = rendered.indexOf('Passed');
    assert.ok(failIdx > -1 && warnIdx > failIdx && passIdx > warnIdx, 'doctor must group fail -> warn -> ok');
    assert.ok(rendered.includes('Antigravity CLI (agy)') && rendered.includes('missing'));
    assert.ok(rendered.includes('git') && rendered.includes('not found'));
    assert.ok(rendered.includes('Node.js') && rendered.includes('v22.0.0'));

    logs.length = 0;
    const okPass = printDoctor([
      { level: 'ok', label: 'Node.js', detail: 'v22.0.0' }
    ]);
    assert.strictEqual(okPass, true);
  } finally {
    console.log = origLog;
  }
});
