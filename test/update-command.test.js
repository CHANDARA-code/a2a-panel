const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { processStart } = require('../src/platform');
const { stopOwnPrograms } = require('./own-programs');

const ROOT = path.join(__dirname, '..');
const CURRENT = require('../package.json').version;
const NEWER = '99.1.0';
const WINDOWS = process.platform === 'win32';
const POSIX_ONLY = WINDOWS && 'needs macOS or Linux';
const AS_USER = WINDOWS || process.getuid() === 0 ? 'needs a normal user on macOS or Linux' : false;
const SERVICE = 'antigravity-a2a-protocol-server';

const boxes = [];
const servers = [];
const programs = [];

after(() => {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  stopOwnPrograms(programs);
  for (const box of boxes) {
    fs.chmodSync(box.modules, 0o755);
    fs.rmSync(box.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

function track(pid) {
  programs.push({ pid, start: processStart(pid) });
  return pid;
}

async function listen(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return server.address().port;
}

async function newestVersions({ npm = CURRENT, github = CURRENT, status = 200 } = {}) {
  const asked = [];
  const port = await listen((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    if (req.url === '/releases/latest') {
      res.writeHead(302, { location: `https://github.com/CHANDARA-code/a2a-panel/releases/tag/v${github}` });
      res.end();
      return;
    }
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ version: npm }));
  });
  return { asked, env: { A2A_NPM_REGISTRY: `http://127.0.0.1:${port}`, A2A_RELEASES_URL: `http://127.0.0.1:${port}/releases` } };
}

const RECORDING_CLI = `
const fs = require('fs');
fs.appendFileSync(process.env.FAKE_RESTART_LOG, process.argv.slice(2).join(' ') + '\\n');
console.log('NEW VERSION RESTARTED');
process.exit(Number(process.env.FAKE_RESTART_EXIT || 0));
`;

const BREW = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_BREW_LOG, args.join(' ') + '\\n');
console.log('brew says hello');
const manifest = path.join(process.env.FAKE_PACKAGE_ROOT, 'package.json');
if (args[0] === 'upgrade' && process.env.FAKE_BREW_VERSION) fs.writeFileSync(manifest, JSON.stringify({ version: process.env.FAKE_BREW_VERSION }));
if (args[0] === 'upgrade' && process.env.FAKE_BREW_BREAKS) fs.rmSync(manifest);
process.exit(args[0] === process.env.FAKE_BREW_FAILS ? 1 : 0);
`;

function install(kind, env = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-update-')));
  const modules = path.join(root, 'lib', 'node_modules');
  const desktop = ['desktop', 'homebrew', 'beta'].includes(kind);
  const folder = desktop ? path.join(root, 'A2A Panel.app', 'Contents', 'Resources', 'backend') : path.join(modules, 'a2a-panel');
  const home = path.join(root, 'home');
  const data = path.join(home, '.a2a-panel');
  const prefix = path.join(root, 'homebrew');
  const logs = path.join(data, 'logs');
  for (const dir of [modules, folder, logs, path.join(prefix, 'bin')]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ name: 'a2a-panel', version: CURRENT }));
  fs.writeFileSync(path.join(folder, 'cli.js'), RECORDING_CLI);
  if (desktop) fs.writeFileSync(path.join(folder, '.desktop-bundle'), '');
  if (kind === 'source') fs.mkdirSync(path.join(folder, '.git'));
  if (kind === 'homebrew' || kind === 'beta') {
    fs.mkdirSync(path.join(prefix, 'Caskroom', kind === 'beta' ? 'a2a-panel-beta' : 'a2a-panel', CURRENT), { recursive: true });
    fs.writeFileSync(path.join(prefix, 'bin', 'brew'), BREW, { mode: 0o755 });
  }
  const own = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('A2A_') && key !== 'SUDO_USER'));
  const box = {
    root, modules, folder, home, data, logs, prefix,
    npmLog: path.join(root, 'npm.log'),
    brewLog: path.join(root, 'brew.log'),
    restartLog: path.join(root, 'restart.log')
  };
  box.env = {
    ...own,
    NO_COLOR: '1',
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    A2A_REAL_HOME: home,
    A2A_HOME: data,
    A2A_LOGS_DIR: logs,
    A2A_PORT: '1',
    A2A_NPM_BIN: path.join(__dirname, WINDOWS ? 'fake-npm.cmd' : 'fake-npm.sh'),
    HOMEBREW_PREFIX: prefix,
    FAKE_PACKAGE_ROOT: folder,
    FAKE_NPM_ROOT: kind === 'npm' ? modules : path.join(root, 'elsewhere'),
    FAKE_NPM_LOG: box.npmLog,
    FAKE_NPM_VERSION: NEWER,
    FAKE_BREW_LOG: box.brewLog,
    FAKE_RESTART_LOG: box.restartLog,
    ...(kind === 'docker' ? { A2A_DOCKER: '1' } : {}),
    ...env
  };
  boxes.push(box);
  return box;
}

const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : '');
const installed = (box) => JSON.parse(read(path.join(box.folder, 'package.json'))).version;

function start(box, args, options = {}) {
  const child = spawn(process.execPath, ['-r', path.join(__dirname, 'fake-install.js'), path.join(ROOT, 'cli.js'), ...args], {
    cwd: box.root,
    env: box.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options
  });
  const result = { child, text: '' };
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { result.text += chunk; });
  result.done = new Promise((resolve) => child.on('close', (code) => resolve({ code, text: result.text })));
  return result;
}

const run = (box, ...args) => start(box, args).done;

async function waitFor(check, what) {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function runningServer(box, pid) {
  box.env.A2A_PORT = String(await listen((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', service: SERVICE }));
  }));
  if (pid) fs.writeFileSync(path.join(box.data, 'server.pid'), String(pid));
}

test('update installs exactly the newest version with npm, also when automatic checks are off', async () => {
  const { asked, env } = await newestVersions({ npm: NEWER });
  const box = install('npm', { ...env, A2A_UPDATE_CHECK: '0' });
  const { code, text } = await run(box, 'update');
  assert.strictEqual(code, 0, text);
  assert.strictEqual(read(box.npmLog), `ARGV: cache add a2a-panel@${NEWER}\nARGV: install -g --prefer-offline a2a-panel@${NEWER}\n`);
  assert.deepStrictEqual(asked, ['GET /a2a-panel/latest']);
  assert.match(text, /added 1 package/, 'the output of npm is hidden');
  assert.ok(text.includes(`Updated A2A Panel ${CURRENT} to ${NEWER}`), text);
  assert.strictEqual(read(box.restartLog), '', 'a server was started although none was running');
  assert.doesNotMatch(text, /old version/);
});

test('update restarts a server in the background with the new version, and says when that fails', async () => {
  const { env } = await newestVersions({ npm: NEWER });
  const box = install('npm', env);
  await runningServer(box, process.pid);
  const good = await run(box, 'upgrade');
  assert.strictEqual(good.code, 0, good.text);
  assert.strictEqual(read(box.restartLog), 'server restart\n');
  assert.match(good.text, /NEW VERSION RESTARTED/);

  const failing = install('npm', { ...env, FAKE_RESTART_EXIT: '3' });
  await runningServer(failing, process.pid);
  const bad = await run(failing, 'update');
  assert.strictEqual(bad.code, 1);
  assert.ok(bad.text.includes(`Version ${NEWER} is installed, but the server did not restart (exit code 3)`), bad.text);
  assert.match(bad.text, /a2a-panel server restart/);
});

test('update does not touch a server in the foreground or one it would start as administrator', async () => {
  const { env } = await newestVersions({ npm: NEWER });
  const foreground = install('npm', env);
  await runningServer(foreground);
  const asAdministrator = install('npm', { ...env, SUDO_USER: 'somebody' });
  await runningServer(asAdministrator, process.pid);
  for (const box of [foreground, asAdministrator]) {
    const { code, text } = await run(box, 'update');
    assert.strictEqual(code, 0, text);
    assert.match(text, /The server still runs the old version\. Restart it/);
    assert.strictEqual(read(box.restartLog), '');
  }
});

test('update changes nothing when there is no newer version', async () => {
  const same = install('npm', (await newestVersions()).env);
  const upToDate = await run(same, 'update');
  assert.strictEqual(upToDate.code, 0);
  assert.ok(upToDate.text.includes(`A2A Panel ${CURRENT} is the newest version`), upToDate.text);

  const ahead = install('npm', (await newestVersions({ npm: '0.0.1' })).env);
  const test = await run(ahead, 'update');
  assert.strictEqual(test.code, 0);
  assert.ok(test.text.includes(`A2A Panel ${CURRENT} is newer than the latest release (0.0.1)`), test.text);
  assert.match(test.text, /a2a-panel@next/);
  assert.strictEqual(read(same.npmLog) + read(ahead.npmLog), '');
});

test('update --check only looks, and a wrong option does nothing', async () => {
  const { asked, env } = await newestVersions({ npm: NEWER });
  const box = install('npm', env);
  const help = await run(box, 'update', '--help');
  assert.strictEqual(help.code, 0);
  assert.match(help.text, /a2a-panel update --check/);
  const wrong = await run(box, 'update', '--chek');
  assert.strictEqual(wrong.code, 1);
  assert.match(wrong.text, /Unknown option "--chek"/);
  assert.deepStrictEqual(asked, []);

  const look = await run(box, 'update', '--check');
  assert.strictEqual(look.code, 0);
  assert.ok(look.text.includes(`Version ${NEWER} is available. You have ${CURRENT}.`), look.text);
  assert.match(look.text, /Installed with npm/);
  assert.strictEqual(read(box.npmLog), '');
  assert.strictEqual(installed(box), CURRENT);
});

test('update stops with a clear reason when the newest version is not known', async () => {
  const broken = await newestVersions({ npm: 'latest; rm -rf /' });
  const failing = await newestVersions({ npm: NEWER, status: 503 });
  const cases = [
    [broken.env, /no valid version/],
    [failing.env, /answered 503/],
    [{ A2A_NPM_REGISTRY: 'http://127.0.0.1:1' }, /bad port|ECONNREFUSED/]
  ];
  for (const [env, reason] of cases) {
    const box = install('npm', env);
    const { code, text } = await run(box, 'update');
    assert.strictEqual(code, 1);
    assert.match(text, /Could not look for a newer version/);
    assert.match(text, reason);
    assert.ok(text.includes(`You have version ${CURRENT}`), text);
    assert.strictEqual(read(box.npmLog), '');
  }
});

test('update reports an npm that fails, breaks the installation or installs somewhere else', async () => {
  const { env } = await newestVersions({ npm: NEWER });
  const cases = [
    [{ FAKE_NPM_DOWNLOAD_EXIT: '4' }, [/npm could not download the update \(exit code 4\)/, /You still have version/]],
    [{ FAKE_NPM_EXIT: '7', FAKE_NPM_VERSION: '' }, [/npm could not install the update \(exit code 7\)/, /You still have version/]],
    [{ FAKE_NPM_EXIT: '1', FAKE_NPM_VERSION: '', FAKE_NPM_BREAKS: '1' }, [/The installation is not complete/]],
    [{ FAKE_NPM_VERSION: '' }, [/npm finished, but this copy is still version/, /npm root -g/]]
  ];
  for (const [extra, expected] of cases) {
    const box = install('npm', { ...env, ...extra });
    await runningServer(box, process.pid);
    const { code, text } = await run(box, 'update');
    assert.strictEqual(code, 1, text);
    for (const pattern of expected) assert.match(text, pattern);
    assert.ok(text.includes(extra.FAKE_NPM_BREAKS || extra.FAKE_NPM_VERSION === '' && !extra.FAKE_NPM_EXIT ? `npm install -g a2a-panel@${NEWER}` : 'a2a-panel update '), text);
    assert.doesNotMatch(text, /Updated A2A Panel/);
    assert.strictEqual(read(box.restartLog), '', 'the server was restarted after a failed update');
    if (extra.FAKE_NPM_DOWNLOAD_EXIT) assert.doesNotMatch(read(box.npmLog), /install/, 'npm replaced the old version without a complete download');
  }
});

test('update waits for running tasks and team runs', async () => {
  const { env } = await newestVersions({ npm: NEWER });
  const box = install('npm', env);
  const task = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  track(task.pid);
  fs.writeFileSync(path.join(box.logs, 'busy.pid'), String(task.pid));
  fs.writeFileSync(path.join(box.logs, 'busy.start'), processStart(task.pid));
  const refused = await run(box, 'update');
  assert.strictEqual(refused.code, 1);
  assert.match(refused.text, /1 task\(s\) and 0 team run\(s\) are still running/);
  assert.strictEqual(read(box.npmLog), '');

  const ended = new Promise((resolve) => task.on('close', resolve));
  task.kill('SIGKILL');
  await ended;
  const { code, text } = await run(box, 'update');
  assert.strictEqual(code, 0, text);
});

test('update says what to do when the folder belongs to an administrator', { skip: AS_USER }, async () => {
  const { env } = await newestVersions({ npm: NEWER });
  const box = install('npm', env);
  fs.chmodSync(box.modules, 0o555);
  const { code, text } = await run(box, 'update');
  assert.strictEqual(code, 1);
  assert.ok(text.includes(`your user may not write to ${box.modules}`), text);
  assert.ok(text.includes(`sudo npm install -g a2a-panel@${NEWER}`), text);
  assert.strictEqual(read(box.npmLog), '');
});

test('Ctrl-C and a stop signal end the installation and say which version is left', { skip: POSIX_ONLY }, async () => {
  const { env } = await newestVersions({ npm: NEWER });
  for (const [signal, step] of [['SIGINT', 'cache'], ['SIGINT', 'install'], ['SIGTERM', 'cache'], ['SIGTERM', 'install']]) {
    const box = install('npm', { ...env, FAKE_NPM_STUCK: step });
    await runningServer(box, process.pid);
    const update = start(box, ['update'], { detached: true });
    track(update.child.pid);
    await waitFor(() => read(box.npmLog).includes(`ARGV: ${step}`), `npm ${step}`);
    process.kill(signal === 'SIGINT' ? -update.child.pid : update.child.pid, signal);
    const { code, text } = await update.done;
    assert.strictEqual(code, 130, text);
    assert.match(text, /Update cancelled/);
    assert.ok(text.includes(`You still have version ${CURRENT}`), text);
    assert.strictEqual(installed(box), CURRENT);
    assert.strictEqual(read(box.restartLog), '');
  }
});

test('an npm that ends from Ctrl-C before the command notices it is a cancelled update, not a failed one', async () => {
  const { env } = await newestVersions({ npm: NEWER });
  const box = install('npm', { ...env, FAKE_NPM_DOWNLOAD_EXIT: '130' });
  const { code, text } = await run(box, 'update');
  assert.strictEqual(code, 130, text);
  assert.match(text, /Update cancelled/);
  assert.ok(text.includes(`You still have version ${CURRENT}`), text);
  assert.doesNotMatch(read(box.npmLog), /install/);
});

test('copies that cannot update themselves show the right steps and ask the right place', async () => {
  const cases = [
    ['docker', { github: NEWER }, [/docker compose pull && docker compose up -d/, /in the folder of your compose file/]],
    ['source', { github: NEWER }, [/git pull && npm run build:panel/, /a2a-panel server restart/]],
    ['desktop', { github: NEWER }, [/github\.com\/CHANDARA-code\/a2a-panel\/releases\/latest/, /quit A2A Panel/]],
    ['other', { npm: NEWER }, [new RegExp(`pnpm add -g a2a-panel@${NEWER}`), new RegExp(`npm install -g a2a-panel@${NEWER}`)]]
  ];
  for (const [kind, versions, expected] of cases) {
    const { asked, env } = await newestVersions(versions);
    const box = install(kind, env);
    const { code, text } = await run(box, 'update');
    assert.strictEqual(code, 1, text);
    assert.ok(text.includes(`Version ${NEWER} is available, but this copy cannot update itself`), text);
    for (const pattern of expected) assert.match(text, pattern);
    assert.deepStrictEqual(asked, [kind === 'other' ? 'GET /a2a-panel/latest' : 'HEAD /releases/latest']);
    assert.strictEqual(read(box.npmLog), '');
  }
});

test('the newest release on GitHub must have a valid version', async () => {
  for (const github of ['', 'latest', '1.0.0%20--force']) {
    const { code, text } = await run(install('docker', (await newestVersions({ github })).env), 'update');
    assert.strictEqual(code, 1);
    assert.match(text, /GitHub returned no valid version \(302\)/);
  }
});

test('update uses Homebrew for the app from the Homebrew tap', { skip: POSIX_ONLY }, async () => {
  for (const [kind, cask] of [['homebrew', 'a2a-panel'], ['beta', 'a2a-panel-beta']]) {
    const box = install(kind, { ...(await newestVersions()).env, FAKE_BREW_VERSION: NEWER });
    await runningServer(box, process.pid);
    const { code, text } = await run(box, 'update');
    assert.strictEqual(code, 0, text);
    assert.strictEqual(read(box.brewLog), `update\nupgrade --cask ${cask}\n`);
    assert.match(text, /brew says hello/);
    assert.ok(text.includes(`Updated A2A Panel ${CURRENT} to ${NEWER}`), text);
    assert.match(text, /Quit A2A Panel and open it again/);
    assert.strictEqual(read(box.restartLog), 'server restart\n');
    assert.strictEqual(read(box.npmLog), '');
  }
});

test('Homebrew without a newer version says so, also when GitHub has one or does not answer', { skip: POSIX_ONLY }, async () => {
  const offline = { A2A_RELEASES_URL: 'http://127.0.0.1:1/releases' };
  for (const env of [(await newestVersions()).env, offline]) {
    const { code, text } = await run(install('homebrew', env), 'update');
    assert.strictEqual(code, 0, text);
    assert.ok(text.includes(`A2A Panel ${CURRENT} is the newest version`), text);
  }

  const { env } = await newestVersions({ github: NEWER });
  const late = await run(install('homebrew', env), 'update');
  assert.strictEqual(late.code, 1);
  assert.ok(late.text.includes(`Version ${NEWER} is out, but Homebrew still offers ${CURRENT} as "a2a-panel"`), late.text);
  assert.match(late.text, /Try again later/);

  const beta = await run(install('beta', env), 'update');
  assert.strictEqual(beta.code, 1);
  assert.match(beta.text, /brew uninstall --cask a2a-panel-beta/);
  assert.match(beta.text, /brew install --cask CHANDARA-code\/tap\/a2a-panel/);
  assert.doesNotMatch(beta.text, /zap/);
});

test('update reports a Homebrew that fails, is missing or loses the app', { skip: POSIX_ONLY }, async () => {
  const { env } = await newestVersions();
  const cases = [
    [{ FAKE_BREW_FAILS: 'update' }, /Homebrew could not look for updates \(exit code 1\)/, 'update\n'],
    [{ FAKE_BREW_FAILS: 'upgrade' }, /You still have version/, 'update\nupgrade --cask a2a-panel\n'],
    [{ FAKE_BREW_BREAKS: '1' }, /The installation is not complete/, 'update\nupgrade --cask a2a-panel\n']
  ];
  for (const [extra, reason, calls] of cases) {
    const box = install('homebrew', { ...env, ...extra });
    const { code, text } = await run(box, 'update');
    assert.strictEqual(code, 1);
    assert.match(text, reason);
    assert.match(text, extra.FAKE_BREW_BREAKS ? /brew update && brew upgrade --cask a2a-panel +repair it/ : /a2a-panel update +try again/);
    assert.strictEqual(read(box.brewLog), calls);
  }
  const missing = install('homebrew', env);
  fs.rmSync(path.join(missing.prefix, 'bin', 'brew'));
  const { code, text } = await run(missing, 'update');
  assert.strictEqual(code, 1);
  assert.match(text, /brew" was not found/);
});

test('a real server comes back with the new version and the same data', async () => {
  const { env } = await newestVersions({ npm: NEWER });
  const box = install('npm', env);
  for (const item of ['cli.js', 'server.js', 'mcp-server.js', 'package.json', 'agent-card.json', 'agent.json', 'src', 'personas', 'preset-templates', 'team-templates']) {
    fs.cpSync(path.join(ROOT, item), path.join(box.folder, item), { recursive: true });
  }
  const port = await listen(() => {});
  await new Promise((resolve) => servers.pop().close(resolve));
  box.env.A2A_PORT = String(port);
  const cli = (...args) => {
    const child = spawn(process.execPath, [path.join(box.folder, 'cli.js'), ...args], { cwd: box.root, env: box.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { text += chunk; });
    return new Promise((resolve) => child.on('exit', (code) => setTimeout(() => resolve({ code, text }), 50)));
  };
  const pid = () => Number(read(path.join(box.data, 'server.pid')));
  const version = async () => (await (await fetch(`http://127.0.0.1:${port}/api/version`)).json()).current;

  const started = await cli('server', 'start');
  const before = track(pid());
  assert.strictEqual(started.code, 0, started.text);
  assert.strictEqual(await version(), CURRENT);
  fs.writeFileSync(path.join(box.data, 'settings.json'), JSON.stringify({ A2A_MAX_TASKS: 3 }));

  const updated = await cli('update');
  const afterwards = track(pid());
  assert.strictEqual(updated.code, 0, updated.text);
  assert.notStrictEqual(afterwards, before);
  assert.strictEqual(await version(), NEWER);
  assert.match(updated.text, /restarted/);
  assert.deepStrictEqual(JSON.parse(read(path.join(box.data, 'settings.json'))), { A2A_MAX_TASKS: 3 });
  const stopped = await cli('server', 'stop');
  assert.strictEqual(stopped.code, 0, stopped.text);
});
