const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { spawn, execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const CLI_PATH = path.join(ROOT, 'cli.js');
const SERVER_PATH = path.join(ROOT, 'server.js');
const MCP_PATH = path.join(ROOT, 'mcp-server.js');
const FAKE_AGENT = path.join(__dirname, 'fake-session-agent.js');
const IS_WIN = process.platform === 'win32';
const TOKEN = 's'.repeat(64);

const { SessionTerminal, support, terminalTool, parseProgramStatus, cleanTyped, shellQuote } = require('../src/session-terminal');
const { buildCommand, sessionEnv, HOST_TARGET, CONVERSATION_ID } = require('../src/session-agents');
const { modeOnScreen } = require('../src/session-modes');
const { resolveExecutable } = require('../src/platform');

const cleanups = [];

after(async () => {
  for (const fn of cleanups.reverse()) {
    try {
      await fn();
    } catch (err) {}
  }
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check, timeoutMs = 15000, stepMs = 40) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await sleep(stepMs);
  }
  throw lastError || new Error(`Timed out after ${timeoutMs}ms`);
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

function makeTempDir(prefix) {
  const base = IS_WIN ? os.tmpdir() : '/tmp';
  return fs.realpathSync(fs.mkdtempSync(path.join(base, prefix)));
}

function makeWrapper(binDir, name) {
  const file = path.join(binDir, name);
  const content = `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" "$@"\n`;
  fs.writeFileSync(file, content, { mode: 0o755 });
  return file;
}

function connectSocket(sockPath) {
  return new Promise((resolve) => {
    const socket = net.connect(sockPath);
    socket.once('connect', () => {
      socket.setEncoding('utf8');
      let nextId = 1;
      let pending = '';
      const inflight = new Map();
      const listeners = new Map();
      socket.on('data', (chunk) => {
        const lines = (pending + chunk).split('\n');
        pending = lines.pop();
        for (const line of lines) {
          if (!line) continue;
          const msg = JSON.parse(line);
          if (msg.event) {
            for (const fn of listeners.get(msg.event) || []) fn(msg);
            continue;
          }
          const req = inflight.get(msg.id);
          if (!req) continue;
          inflight.delete(msg.id);
          if (msg.error !== undefined) {
            const err = new Error(msg.error);
            err.code = msg.code;
            req.reject(err);
          } else {
            req.resolve(msg.result);
          }
        }
      });
      const failAll = () => {
        for (const req of inflight.values()) req.reject(new Error('closed'));
        inflight.clear();
      };
      socket.on('error', failAll);
      socket.on('close', failAll);
      resolve({
        socket,
        request(method, params = {}) {
          const id = nextId++;
          return new Promise((resolveReq, rejectReq) => {
            inflight.set(id, { resolve: resolveReq, reject: rejectReq });
            socket.write(`${JSON.stringify({ id, method, params })}\n`);
          });
        },
        on(event, fn) {
          if (!listeners.has(event)) listeners.set(event, new Set());
          listeners.get(event).add(fn);
        },
        close() {
          socket.destroy();
        }
      });
    });
    socket.once('error', () => resolve(null));
  });
}

async function shutdownHostBySocket(sockPath) {
  const conn = await connectSocket(sockPath);
  if (!conn) return;
  let pid = null;
  try {
    const info = await conn.request('hello');
    pid = info.pid;
    await conn.request('shutdown', { force: true });
  } catch (err) {}
  conn.close();
  if (pid) {
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      try {
        process.kill(pid, 0);
      } catch (err) {
        return;
      }
      await sleep(40);
    }
    try {
      process.kill(pid, 'SIGKILL');
    } catch (err) {}
  }
}

function createSandbox(extraEnv = {}) {
  const root = makeTempDir('a2a-st-');
  const workspace = path.join(root, 'ws');
  const home = path.join(root, 'home');
  const binDir = path.join(root, 'bin');
  const sessionsDir = path.join(root, 'sessions');
  const tokenFile = path.join(root, 'token');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
  const env = {
    ...process.env,
    HOME: home,
    A2A_HOME: root,
    A2A_REAL_HOME: home,
    A2A_TOKEN_FILE: tokenFile,
    A2A_SETTINGS_FILE: path.join(root, 'settings.json'),
    A2A_LOGS_DIR: path.join(root, 'logs'),
    A2A_ACCOUNTS_DIR: path.join(root, 'accounts'),
    A2A_PRESETS_DIR: path.join(root, 'presets'),
    A2A_TEAMS_DIR: path.join(root, 'teams'),
    A2A_SESSIONS_DIR: sessionsDir,
    A2A_REMOTE_LOCK_FILE: path.join(root, 'remote-lock.json'),
    A2A_UPDATE_CHECK: '0',
    A2A_SESSION_QUIET_MS: '400',
    A2A_SESSION_START_MS: '1200',
    A2A_SESSION_IDLE_EXIT_MS: '30000',
    SHELL: '/bin/sh',
    ...extraEnv
  };
  if (!IS_WIN) {
    env.CLAUDE_BIN = extraEnv.CLAUDE_BIN || makeWrapper(binDir, 'claude');
    env.CODEX_BIN = extraEnv.CODEX_BIN || makeWrapper(binDir, 'codex');
    env.AGY_BIN = extraEnv.AGY_BIN || makeWrapper(binDir, 'agy');
  }
  const sockPath = path.join(sessionsDir, 'host.sock');
  const procs = [];
  const pidsToKill = [];
  const cleanup = async () => {
    if (!IS_WIN) await shutdownHostBySocket(sockPath);
    for (const pid of pidsToKill) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch (err) {}
      try {
        process.kill(pid, 'SIGKILL');
      } catch (err) {}
    }
    for (const p of procs) {
      if (p.exitCode === null && p.signalCode === null) {
        try {
          p.kill('SIGTERM');
        } catch (err) {}
      }
    }
    const deadline = Date.now() + 1500;
    while (Date.now() < deadline && procs.some((p) => p.exitCode === null && p.signalCode === null)) {
      await sleep(30);
    }
    for (const p of procs) {
      if (p.exitCode === null && p.signalCode === null) {
        try {
          p.kill('SIGKILL');
        } catch (err) {}
      }
    }
    fs.rmSync(root, { recursive: true, force: true });
  };
  cleanups.push(cleanup);
  return { root, workspace, home, binDir, sessionsDir, sockPath, env, procs, pidsToKill, cleanup };
}

async function startHostProcess(sandbox, extraEnv = {}) {
  const env = { ...sandbox.env, ...extraEnv };
  const child = spawn(process.execPath, [CLI_PATH, 'session', 'host'], { env, stdio: 'ignore' });
  sandbox.procs.push(child);
  const conn = await waitFor(() => connectSocket(sandbox.sockPath), 8000);
  return { child, conn };
}

async function startServer(sandbox, extraEnv = {}) {
  const port = await freePort();
  const env = { ...sandbox.env, A2A_PORT: String(port), ...extraEnv };
  const proc = spawn(process.execPath, [SERVER_PATH], { env, stdio: 'ignore' });
  sandbox.procs.push(proc);
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => {
    try {
      return (await fetch(`${base}/health`)).ok;
    } catch (err) {
      return false;
    }
  }, 10000);
  return { port, base, proc, env };
}

function runCli(args, env, cwd) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function runNodeScript(code, env) {
  return execFileSync(process.execPath, ['-e', code], { encoding: 'utf8', cwd: ROOT, env });
}

function runNodeScriptAsync(code, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', code], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (codeExit) => {
      if (codeExit === 0) resolve(stdout);
      else reject(new Error(stderr || `Exited with ${codeExit}`));
    });
  });
}

function authedHeaders(extra = {}) {
  return { 'X-A2A-Token': TOKEN, 'Content-Type': 'application/json', ...extra };
}

async function readSse(url, headers, onEvent, controller) {
  const res = await fetch(url, { headers, signal: controller.signal });
  assert.strictEqual(res.status, 200);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let eventName = 'message';
  let dataLines = [];
  while (true) {
    let chunk;
    try {
      chunk = await reader.read();
    } catch (err) {
      if (controller.signal.aborted) return;
      throw err;
    }
    if (chunk.done) break;
    buf += decoder.decode(chunk.value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).replace(/\r$/, '');
      buf = buf.slice(idx + 1);
      if (line === '') {
        if (dataLines.length) {
          const payload = dataLines.join('\n');
          let parsed = payload;
          try {
            parsed = JSON.parse(payload);
          } catch (err) {}
          const stop = onEvent(eventName, parsed);
          eventName = 'message';
          dataLines = [];
          if (stop === true) {
            controller.abort();
            return;
          }
        }
        continue;
      }
      if (line.startsWith(':')) continue;
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
  }
}

test('parseProgramStatus, cleanTyped and shellQuote cover limits, control chars and paste escaping', () => {
  assert.strictEqual(parseProgramStatus(null), null);
  assert.strictEqual(parseProgramStatus(123), null);
  assert.strictEqual(parseProgramStatus('?'), null);
  assert.strictEqual(parseProgramStatus(' ? '), null);
  assert.strictEqual(parseProgramStatus('state=working:' + 'a'.repeat(4097)), null);
  assert.strictEqual(parseProgramStatus('state=bogus'), null);
  assert.strictEqual(parseProgramStatus(''), null);

  for (const state of ['idle', 'working', 'done', 'blocked', 'error', 'clear']) {
    const parsed = parseProgramStatus(`state=${state}`);
    assert.strictEqual(parsed.state, state);
    assert.strictEqual(parsed.id, '');
    assert.strictEqual(parsed.kind, null);
    assert.strictEqual(parsed.message, '');
  }

  for (const kind of ['permission', 'question', 'auth']) {
    const parsed = parseProgramStatus(`state=blocked:kind=${kind}`);
    assert.strictEqual(parsed.kind, kind);
  }
  assert.strictEqual(parseProgramStatus('state=blocked:kind=other').kind, null);
  assert.strictEqual(parseProgramStatus('state=working:kind=permission').kind, null);

  const validId = parseProgramStatus('state=working:id=a/b/c/d/e/f/g/h');
  assert.strictEqual(validId.id, 'a/b/c/d/e/f/g/h');
  assert.strictEqual(parseProgramStatus('state=working:id=a/b/c/d/e/f/g/h/i'), null);
  assert.strictEqual(parseProgramStatus(`state=working:id=${'a'.repeat(33)}`), null);
  assert.strictEqual(parseProgramStatus('state=working:id=bad,id'), null);

  const msg = Buffer.from('Hello\u200b\ufeff\u202e world', 'utf8').toString('base64');
  assert.strictEqual(parseProgramStatus(`state=done:msg=${msg}`).message, 'Hello world');
  assert.strictEqual(parseProgramStatus('state=done:msg=not.base64'), null);
  assert.strictEqual(parseProgramStatus(`state=done:msg=${Buffer.from('x'.repeat(2050), 'utf8').toString('base64')}`), null);
  assert.ok(parseProgramStatus(`state=done:msg=${Buffer.from('x'.repeat(2049), 'utf8').toString('base64')}`));

  for (const bad of ['\x00', '\x07', '\x0a', '\x0d', '\x1b', '\x7f', '\u0085', '\u009b']) {
    const encoded = Buffer.from(`ok${bad}bad`, 'utf8').toString('base64');
    assert.strictEqual(parseProgramStatus(`state=done:msg=${encoded}`), null);
  }

  assert.strictEqual(cleanTyped('a\r\nb\rc\td\n'), 'a\nb\nc\td\n');
  assert.strictEqual(cleanTyped('hi\x1b[201~there\x00\x07\x7f\u009b!'), 'hi[201~there!');
  assert.strictEqual(shellQuote("it's a test"), "'it'\\''s a test'");
  assert.strictEqual(shellQuote(''), "''");
});

test('buildCommand and sessionEnv build local and SSH commands and clean environment', async () => {
  const sandbox = createSandbox();
  const baseEnv = {
    PATH: process.env.PATH,
    HOME: sandbox.home,
    CLAUDECODE: '1',
    TMUX: '/tmp/tmux',
    NO_COLOR: '1',
    A2A_TELEGRAM_BOT_TOKEN: 'secret-token',
    A2A_SESSION_ID: 'old_id',
    A2A_SESSION_NAME: 'old_name'
  };

  const shCmd = buildCommand({ kind: 'shell', workspace: sandbox.workspace });
  assert.strictEqual(shCmd[1], '-l');

  const claudeNew = buildCommand({ id: 's_123456', name: 'api', kind: 'claude', autonomy: 'ask', model: 'claude-sonnet-4', conversationId: 'conv-12345678' });
  assert.ok(claudeNew.includes('--session-id'));
  assert.ok(claudeNew.includes('--settings'));
  assert.ok(claudeNew.includes('--mcp-config'));
  assert.ok(claudeNew.includes('--append-system-prompt'));
  assert.ok(claudeNew.includes('--allowedTools'));
  assert.ok(claudeNew.includes('--permission-mode'));
  assert.ok(claudeNew.includes('default'));
  assert.ok(claudeNew.includes('--model'));
  assert.ok(claudeNew.includes('claude-sonnet-4'));

  const claudeResume = buildCommand({ id: 's_123456', name: 'api', kind: 'claude', autonomy: 'auto', conversationId: 'conv-12345678' }, { resume: true });
  assert.ok(claudeResume.includes('--resume'));
  assert.ok(claudeResume.includes('--dangerously-skip-permissions'));

  const claudePlan = buildCommand({ id: 's_123456', name: 'api', kind: 'claude', autonomy: 'plan', conversationId: 'conv-12345678' });
  assert.strictEqual(claudePlan[claudePlan.indexOf('--permission-mode') + 1], 'plan');

  const codexNew = buildCommand({ id: 's_123456', name: 'cx', kind: 'codex', autonomy: 'plan', model: 'gpt-5' });
  assert.ok(codexNew.some((a) => a.startsWith('notify=')));
  assert.ok(codexNew.includes('read-only'));
  assert.ok(codexNew.includes('--model'));

  const codexResume = buildCommand({ id: 's_123456', name: 'cx', kind: 'codex', autonomy: 'auto', conversationId: 'thread-12345678' }, { resume: true });
  assert.strictEqual(codexResume[1], 'resume');
  assert.strictEqual(codexResume[2], 'thread-12345678');
  assert.ok(codexResume.includes('--dangerously-bypass-approvals-and-sandbox'));

  const codexAsk = buildCommand({ id: 's_123456', name: 'cx', kind: 'codex', autonomy: 'ask' });
  assert.ok(codexAsk.includes('workspace-write'));

  const agyPlan = buildCommand({ id: 's_123456', name: 'ag', kind: 'agy', autonomy: 'plan', conversationId: 'agy-conv-123456' }, { resume: true });
  assert.ok(agyPlan.includes('--conversation'));
  assert.ok(agyPlan.includes('--mode'));
  assert.ok(agyPlan.includes('plan'));
  assert.ok(buildCommand({ id: 's_123456', name: 'ag', kind: 'agy', autonomy: 'auto' }).includes('--dangerously-skip-permissions'));
  const modeOf = (kind, autonomy, flag) => {
    const command = buildCommand({ id: 's_123456', name: 'ag', kind, autonomy, conversationId: 'conv-12345678' });
    return command[command.indexOf(flag) + 1];
  };
  assert.deepStrictEqual(['ask', 'edits', 'plan', 'guarded'].map((autonomy) => modeOf('agy', autonomy, '--mode')), ['plan', 'accept-edits', 'plan', 'auto'], 'Antigravity cannot start in its manual mode, so the stricter plan mode is used');
  assert.deepStrictEqual(['ask', 'edits', 'plan', 'guarded'].map((autonomy) => modeOf('claude', autonomy, '--permission-mode')), ['default', 'acceptEdits', 'plan', 'auto']);
  assert.ok(buildCommand({ id: 's_123456', name: 'ag', kind: 'agy', autonomy: 'plan', effort: 'high' }).join(' ').includes('--effort high'));

  const line = '─'.repeat(100);
  const claude = (footer) => modeOnScreen('claude', `answer\n${line}\n❯ Try "fix typecheck errors"\n${line}\n  ${footer} · ← for agents            ◐ medium · /effort\n\n`, true);
  assert.deepStrictEqual(['⏸ manual mode on · ? for shortcuts', '⏵⏵ accept edits on (shift+tab to cycle)', '⏸ plan mode on (shift+tab to cycle)', '⏵⏵ auto mode on (shift+tab to cycle)', '⏵⏵ bypass permissions on (shift+tab to cycle)', '? for shortcuts', 'esc to interrupt'].map(claude), ['ask', 'edits', 'plan', 'guarded', 'auto', 'ask', null]);
  assert.strictEqual(modeOnScreen('claude', '⏵⏵ auto mode on\n⏸ plan mode on', false), 'plan', 'the footer is the lowest line');
  const agy = (footer, startedFree = false) => modeOnScreen('agy', `> \n${line}\n? for shortcuts                    ${footer}\n`, startedFree);
  assert.deepStrictEqual(['auto · Gemini Helium · high', 'plan · Gemini Helium · high', 'Gemini Helium · high', 'accept-edits · Gemini Helium · high', 'Working'].map((footer) => agy(footer)), ['guarded', 'plan', 'ask', 'edits', null]);
  assert.strictEqual(agy('auto · Gemini Helium · high', true), 'auto');
  assert.deepStrictEqual([modeOnScreen('agy', '', false), modeOnScreen('codex', 'plan · x · high', false)], [null, null]);

  const again = new SessionTerminal({ cols: 80, rows: 10, restore: '❯ 1. Yes\r\n  2. No\r\nEnter to confirm\r\n  ⏸ plan mode on\r\n' });
  assert.match(await again.text(10), /plan mode on/);
  assert.strictEqual(await again.text(10, { own: true }), '', 'what an earlier start left on the screen is not its state now');
  assert.strictEqual(await again.showsChoice(), false);

  const sshShell = buildCommand({ kind: 'shell', host: 'box', target: 'dev@box.local', workspace: '~' });
  assert.strictEqual(sshShell[0], 'ssh');
  assert.ok(sshShell[sshShell.length - 1].includes('cd "$HOME"'));

  const sshSub = buildCommand({ kind: 'claude', host: 'box', target: 'dev@box.local', workspace: '~/my app', autonomy: 'ask' });
  assert.ok(sshSub[sshSub.length - 1].includes('cd "$HOME"/\'my app\''));
  assert.ok(sshSub[sshSub.length - 1].includes('claude'));

  const sshAbs = buildCommand({ kind: 'shell', host: 'box', target: 'box1', workspace: '/opt/work' });
  assert.ok(sshAbs[sshAbs.length - 1].includes("cd '/opt/work'"));

  assert.throws(() => buildCommand({ kind: 'shell', host: 'box', target: 'bad;rm -rf /', workspace: '~' }), /invalid address/);
  assert.strictEqual(HOST_TARGET.test('user@host-1.example'), true);
  assert.strictEqual(HOST_TARGET.test('-oProxyCommand=x'), false);
  assert.strictEqual(CONVERSATION_ID.test('conv-12345678'), true);
  assert.strictEqual(CONVERSATION_ID.test('short'), false);

  const envOut = sessionEnv({ id: 's_abcdef12', name: 'my-shell', kind: 'shell', host: null }, baseEnv);
  assert.strictEqual(envOut.CLAUDECODE, undefined);
  assert.strictEqual(envOut.TMUX, undefined);
  assert.strictEqual(envOut.NO_COLOR, undefined);
  assert.strictEqual(envOut.A2A_TELEGRAM_BOT_TOKEN, undefined);
  assert.strictEqual(envOut.TERM, 'xterm-256color');
  assert.strictEqual(envOut.COLORTERM, 'truecolor');
  assert.ok(envOut.LANG);
  assert.strictEqual(envOut.A2A_SESSION_ID, 's_abcdef12');
  assert.strictEqual(envOut.A2A_SESSION_NAME, 'my-shell');
  assert.strictEqual(envOut.A2A_PANEL_CLI, CLI_PATH);

  const acctScript = runNodeScript(`
    const { sessionEnv } = require('./src/session-agents');
    const env = sessionEnv({ id: 's_123456', name: 'c', kind: 'claude', account: 'claude', host: null }, { HOME: process.env.HOME });
    let threw = false;
    try { sessionEnv({ id: 's_123456', name: 'c', kind: 'claude', account: 'missing-acc', host: null }, { HOME: process.env.HOME }); } catch (e) { threw = /does not exist/.test(e.message); }
    console.log(JSON.stringify({ ok: Boolean(env.A2A_SESSION_ID), threw }));
  `, sandbox.env);
  assert.deepStrictEqual(JSON.parse(acctScript), { ok: true, threw: true });
});

test('API returns not supported when PTY tool is unavailable and enforces token/origin on GET', async () => {
  const sandbox = createSandbox({ A2A_SESSION_PTY: 'unsupported-tool' });
  const server = await startServer(sandbox, { A2A_SESSION_PTY: 'unsupported-tool' });

  const noTok = await fetch(`${server.base}/api/sessions`);
  assert.strictEqual(noTok.status, 401);

  const badOrigin = await fetch(`${server.base}/api/sessions`, { headers: { 'X-A2A-Token': TOKEN, Origin: 'http://evil.example' } });
  assert.strictEqual(badOrigin.status, 401);

  const res = await fetch(`${server.base}/api/sessions`, { headers: authedHeaders() });
  assert.strictEqual(res.status, 200);
  const body = await res.json();
  assert.strictEqual(body.supported, false);
  assert.ok(typeof body.reason === 'string' && body.reason.length > 0);
  assert.deepStrictEqual(body.sessions, []);
  assert.deepStrictEqual(body.hosts, []);

  const createRes = await fetch(`${server.base}/api/sessions`, {
    method: 'POST',
    headers: authedHeaders(),
    body: JSON.stringify({ kind: 'shell', name: 'sh', workspace: sandbox.workspace })
  });
  assert.strictEqual(createRes.status, 501);
});

test('socketPath supports short paths directly and hashes long paths under /tmp', { skip: IS_WIN }, () => {
  const sandbox = createSandbox();
  const shortOut = runNodeScript(`console.log(require('./src/session-paths').socketPath());`, sandbox.env).trim();
  assert.strictEqual(shortOut, path.join(sandbox.sessionsDir, 'host.sock'));

  const longDir = path.join(sandbox.root, 'a'.repeat(50), 'b'.repeat(50), 'sessions');
  const longOut = runNodeScript(`console.log(require('./src/session-paths').socketPath());`, { ...sandbox.env, A2A_SESSIONS_DIR: longDir }).trim();
  assert.ok(longOut.startsWith(path.join('/tmp', `a2a-panel-${process.getuid()}`)));
  assert.ok(longOut.endsWith('.sock'));
  assert.ok(Buffer.byteLength(longOut) <= 100);
});

const AVAILABLE_TOOLS = IS_WIN ? [] : ['python3', 'script'].filter((name) => {
  const found = resolveExecutable(name, ['/usr/bin', '/bin', '/usr/local/bin']);
  return found && found !== name;
});

for (const toolName of AVAILABLE_TOOLS) {
  test(`SessionTerminal (${toolName}): split UTF-8, resize, Ctrl-C, exit code, stubborn kill, OSC 7501, paste escape stripping`, { skip: IS_WIN }, async () => {
    const prevPty = process.env.A2A_SESSION_PTY;
    process.env.A2A_SESSION_PTY = toolName;
    const activeTerms = [];
    try {
      assert.strictEqual(terminalTool(), toolName);
      assert.strictEqual(support().supported, true);

      const utf8Out = [];
      let utf8Code = null;
      const utf8Term = new SessionTerminal({
        command: [process.execPath, '-e', `
          const buf = Buffer.from('សួស្តី 🎉 end\\n', 'utf8');
          let i = 0;
          const t = setInterval(() => {
            process.stdout.write(buf.subarray(i, i + 1));
            i++;
            if (i >= buf.length) { clearInterval(t); process.exit(42); }
          }, 12);
        `],
        cwd: ROOT,
        env: process.env,
        onData: (d) => utf8Out.push(d),
        onExit: (c) => { utf8Code = c; }
      });
      activeTerms.push(utf8Term);
      await waitFor(() => utf8Code !== null, 10000);
      assert.strictEqual(utf8Code, 42);
      const joined = utf8Out.join('');
      assert.ok(joined.includes('សួស្តី 🎉 end'));
      assert.ok(!joined.includes('\uFFFD'));

      const statuses = [];
      let oscReply = '';
      let resizedTo = '';
      let pasteHex = '';
      let gotSigint = false;
      let interactiveCode = null;
      const interactiveScript = `
        process.stdin.setRawMode(true);
        process.stdin.resume();
        process.stdout.write('\\x1b[?2004h');
        process.stdout.write('\\x1b]7501;?\\x07');
        process.stdout.write('\\x1b]7501;state=blocked:kind=permission:msg=' + Buffer.from('Need ok').toString('base64') + '\\x07');
        process.stdout.write('\\x1b]7501;state=invalid\\x07');
        process.stdout.write('READY\\n');
        process.on('SIGWINCH', () => {
          process.stdout.write('SIZE:' + process.stdout.columns + 'x' + process.stdout.rows + '\\n');
        });
        let raw = '';
        let gotOsc = false;
        process.stdin.on('data', (chunk) => {
          const s = chunk.toString('utf8');
          if (s.includes('\\x03')) {
            process.stdout.write('GOT_SIGINT\\n');
            process.exit(0);
          }
          raw += s;
          if (!gotOsc && raw.includes('7501;?:states=')) {
            gotOsc = true;
            process.stdout.write('OSC_OK\\n');
            raw = '';
          }
          if (raw.includes('after') && raw.includes('\\r')) {
            process.stdout.write('PASTE_HEX:' + Buffer.from(raw, 'utf8').toString('hex') + '\\n');
            raw = '';
          }
        });
      `;
      const term = new SessionTerminal({
        command: [process.execPath, '-e', interactiveScript],
        cwd: ROOT,
        env: process.env,
        cols: 80,
        rows: 24,
        onStatus: (st) => statuses.push(st),
        onData: (d) => {
          oscReply += d;
          const sizeMatch = [...oscReply.matchAll(/SIZE:(\d+x\d+)/g)].at(-1);
          if (sizeMatch) resizedTo = sizeMatch[1];
          const pasteMatch = oscReply.match(/PASTE_HEX:([0-9a-f]+)/);
          if (pasteMatch) pasteHex = pasteMatch[1];
          if (oscReply.includes('GOT_SIGINT')) gotSigint = true;
        },
        onExit: (c) => { interactiveCode = c; }
      });
      activeTerms.push(term);

      await waitFor(() => oscReply.includes('READY') && oscReply.includes('OSC_OK') && term.tty, 8000);
      assert.strictEqual(statuses.length, 1);
      assert.deepStrictEqual(statuses[0], { state: 'blocked', id: '', kind: 'permission', message: 'Need ok' });

      assert.strictEqual(term.resize(80, 24), false);
      assert.strictEqual(term.resize(112, 34), true);
      await waitFor(() => resizedTo === '112x34', 5000);

      await term.type('before\x1b[201~after', { paste: true, submit: true });
      await waitFor(() => pasteHex.length > 0, 5000);
      const pasted = Buffer.from(pasteHex, 'hex').toString('utf8');
      assert.ok(pasted.includes('\x1b[200~before[201~after\x1b[201~'));
      assert.ok(!pasted.includes('before\x1b[201~after'));

      const snap = await term.snapshot();
      assert.strictEqual(snap.cols, 112);
      assert.strictEqual(snap.rows, 34);
      assert.ok(snap.data.includes('READY'));

      term.write('\x03');
      await waitFor(() => gotSigint && interactiveCode === 0, 5000);

      let errExit = null;
      const badTerm = new SessionTerminal({
        command: [process.execPath, '-e', 'console.log(1)'],
        cwd: path.join('/tmp', `no-such-dir-${Date.now()}-${Math.random()}`),
        env: process.env,
        onData: () => {},
        onExit: (c) => { errExit = c; }
      });
      activeTerms.push(badTerm);
      await waitFor(() => errExit !== null, 5000);
      assert.strictEqual(errExit, 127);

      let stubbornExited = false;
      const stubborn = new SessionTerminal({
        command: [process.execPath, '-e', `
          process.on('SIGHUP', () => {});
          process.on('SIGTERM', () => {});
          console.log('STUBBORN_READY');
          setInterval(() => {}, 1000);
        `],
        cwd: ROOT,
        env: process.env,
        onData: () => {},
        onExit: () => { stubbornExited = true; }
      });
      activeTerms.push(stubborn);
      await waitFor(async () => (await stubborn.text(20)).includes('STUBBORN_READY') && stubborn.pid, 5000);
      stubborn.stop();
      await waitFor(() => stubbornExited, 8000);
      assert.ok(stubborn.exited);
    } finally {
      for (const t of activeTerms) {
        try {
          t.kill();
        } catch (err) {}
      }
      if (prevPty === undefined) delete process.env.A2A_SESSION_PTY;
      else process.env.A2A_SESSION_PTY = prevPty;
    }
  });
}

test('SessionHost: invalid inputs, limits, rename, notes, computers, stop/resume with old text, delete, SIGKILL recovery, permissions, audit', { skip: IS_WIN }, async () => {
  const sandbox = createSandbox({ A2A_MAX_SESSIONS: '2' });
  const { conn } = await startHostProcess(sandbox);

  const expectCode = async (promise, code, pattern) => {
    let err = null;
    try {
      await promise;
    } catch (e) {
      err = e;
    }
    assert.ok(err, 'expected request to fail');
    assert.strictEqual(err.code, code);
    if (pattern) assert.match(err.message, pattern);
  };

  await expectCode(conn.request('unknown_method'), 404);
  await expectCode(conn.request('create', { kind: 'bogus', workspace: sandbox.workspace }), 400);
  await expectCode(conn.request('create', { kind: 'shell', autonomy: 'bogus', workspace: sandbox.workspace }), 400);
  await expectCode(conn.request('create', { kind: 'shell', model: 'bad model; rm', workspace: sandbox.workspace }), 400);
  await expectCode(conn.request('create', { kind: 'shell', workspace: 'relative/path' }), 400);
  await expectCode(conn.request('create', { kind: 'shell', workspace: path.join(sandbox.root, 'missing-dir') }), 400);
  const notDir = path.join(sandbox.root, 'a-file');
  fs.writeFileSync(notDir, 'x');
  await expectCode(conn.request('create', { kind: 'shell', workspace: notDir }), 400);
  await expectCode(conn.request('create', { kind: 'claude', account: 'no-such-account', workspace: sandbox.workspace }), 404);
  await expectCode(conn.request('create', { kind: 'claude', account: 'codex', workspace: sandbox.workspace }), 404);
  await expectCode(conn.request('create', { kind: 'shell', host: 'missing-box', workspace: '~' }), 404);

  await expectCode(conn.request('setHosts', { hosts: 'not-array' }), 400);
  await expectCode(conn.request('setHosts', { hosts: [{ label: '-bad', target: 'a@b' }] }), 400);
  await expectCode(conn.request('setHosts', { hosts: [{ label: 'box', target: 'bad;cmd' }] }), 400);
  await expectCode(conn.request('setHosts', { hosts: [{ label: 'box', target: 'a@b' }, { label: 'BOX', target: 'c@d' }] }), 400);
  const hostsRes = await conn.request('setHosts', { hosts: [{ label: 'build-box', target: 'dev@build.local' }] });
  assert.deepStrictEqual(hostsRes.hosts, [{ label: 'build-box', target: 'dev@build.local' }]);
  await expectCode(conn.request('create', { kind: 'shell', host: 'build-box', workspace: '/tmp/\x07bad' }), 400);

  const { session: s1 } = await conn.request('create', { kind: 'shell', name: 'shell-one', workspace: sandbox.workspace, goal: 'Run checks', source: 'panel' });
  const { session: s2 } = await conn.request('create', { kind: 'agy', name: 'agy-one', workspace: sandbox.workspace, source: 'panel' });
  await expectCode(conn.request('create', { kind: 'shell', name: 'shell-three', workspace: sandbox.workspace }), 429);

  await expectCode(conn.request('update', { id: s1.id, name: '   ' }), 400);
  const { session: renamed } = await conn.request('update', { id: s1.id, name: 'renamed-shell', goal: 'Updated goal', source: 'panel' });
  assert.strictEqual(renamed.name, 'renamed-shell');
  assert.strictEqual(renamed.goal, 'Updated goal');

  await expectCode(conn.request('addNote', { workspace: sandbox.workspace, text: '   ' }), 400);
  const { note } = await conn.request('addNote', { workspace: sandbox.workspace, text: 'Shared note text' });
  assert.strictEqual(note.from, 'You');
  const notesList = await conn.request('notes', { workspace: sandbox.workspace });
  assert.strictEqual(notesList.notes.length, 1);
  assert.strictEqual(notesList.notes[0].text, 'Shared note text');
  assert.deepStrictEqual(await conn.request('removeNote', { id: note.id }), { ok: true });
  await expectCode(conn.request('removeNote', { id: note.id }), 404);

  const secretTyped = 'SUPER_SECRET_TYPED_999';
  await conn.request('send', { id: s1.id, text: `echo BEFORE_STOP_MARKER_${secretTyped}`, source: 'panel' });
  await conn.request('input', { id: s1.id, data: `echo INPUT_${secretTyped}\r`, source: 'telegram' });
  await waitFor(async () => {
    const r = await conn.request('read', { id: s1.id, lines: 40 });
    return r.text.includes(`BEFORE_STOP_MARKER_${secretTyped}`) && r.text.includes(`INPUT_${secretTyped}`);
  }, 8000);

  await expectCode(conn.request('remove', { id: s1.id }), 409);
  await expectCode(conn.request('resume', { id: s1.id }), 409);
  await expectCode(conn.request('shutdown', { force: false }), 409);

  await conn.request('stop', { id: s1.id, source: 'panel' });
  await waitFor(async () => (await conn.request('list')).sessions.find((x) => x.id === s1.id).state === 'stopped', 8000);
  await expectCode(conn.request('stop', { id: s1.id }), 409);
  await expectCode(conn.request('send', { id: s1.id, text: 'hi' }), 409);
  await expectCode(conn.request('input', { id: s1.id, data: 'hi' }), 409);
  await expectCode(conn.request('resize', { id: s1.id, cols: 10, rows: 20 }), 400);

  const stoppedRead = await conn.request('read', { id: s1.id, lines: 40 });
  assert.ok(stoppedRead.text.includes('BEFORE_STOP_MARKER'));

  await conn.request('stop', { id: s2.id, source: 'panel' });
  await waitFor(async () => (await conn.request('list')).sessions.find((x) => x.id === s2.id).state === 'stopped', 8000);
  assert.strictEqual((await conn.request('list')).sessions.find((x) => x.id === s2.id).resumable, false);
  await expectCode(conn.request('resume', { id: s2.id }), 409);
  assert.deepStrictEqual(await conn.request('remove', { id: s2.id }), { ok: true });

  const { session: resumed } = await conn.request('resume', { id: s1.id, source: 'panel' });
  assert.strictEqual(resumed.state, 'idle');
  const afterResume = await conn.request('read', { id: s1.id, lines: 50 });
  assert.ok(afterResume.text.includes('BEFORE_STOP_MARKER'));

  const { session: dup1 } = await conn.request('create', { kind: 'shell', name: 'renamed-shell', workspace: sandbox.workspace, source: 'panel' });
  await expectCode(conn.request('read', { id: 'renamed-shell', lines: 5 }), 409);
  await conn.request('stop', { id: dup1.id, source: 'panel' });
  await conn.request('remove', { id: dup1.id });

  const attached = await conn.request('attach', { id: s1.id });
  assert.strictEqual(attached.live, true);
  assert.deepStrictEqual(await conn.request('detach', { id: s1.id }), { ok: true });

  await conn.request('send', { id: s1.id, text: 'echo SHELL_PID:$$', source: 'panel' });
  const shellPid = await waitFor(async () => {
    const r = await conn.request('read', { id: s1.id, lines: 30 });
    const m = r.text.match(/SHELL_PID:(\d+)/);
    return m ? Number(m[1]) : null;
  }, 5000);
  sandbox.pidsToKill.push(shellPid);

  await waitFor(() => fs.existsSync(path.join(sandbox.sessionsDir, 'sessions.json')), 5000);

  assert.strictEqual(fs.statSync(sandbox.sessionsDir).mode & 0o777, 0o700);
  for (const file of [
    sandbox.sockPath,
    path.join(sandbox.sessionsDir, 'sessions.json'),
    path.join(sandbox.sessionsDir, 'notes.json'),
    path.join(sandbox.sessionsDir, 'computers.json'),
    path.join(sandbox.sessionsDir, `${s1.id}.screen`),
    path.join(sandbox.root, 'session-audit.jsonl')
  ]) {
    assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600, `${file} mode should be 0600`);
  }

  const auditRaw = fs.readFileSync(path.join(sandbox.root, 'session-audit.jsonl'), 'utf8');
  assert.ok(auditRaw.includes('"action":"start"'));
  assert.ok(auditRaw.includes('"action":"send"'));
  assert.ok(auditRaw.includes('"action":"input"'));
  assert.ok(auditRaw.includes('"action":"stop"'));
  assert.ok(auditRaw.includes('"action":"resume"'));
  assert.ok(auditRaw.includes('"action":"delete"'));
  assert.ok(!auditRaw.includes(secretTyped));

  const badSock = net.connect(sandbox.sockPath);
  await new Promise((resolve) => badSock.once('connect', resolve));
  badSock.write('{not-json\n');
  await new Promise((resolve) => badSock.once('close', resolve));

  const hello = await conn.request('hello');
  conn.close();
  process.kill(hello.pid, 'SIGKILL');
  await waitFor(() => {
    try {
      process.kill(hello.pid, 0);
      return false;
    } catch (err) {
      return true;
    }
  }, 5000);

  const { conn: conn2 } = await startHostProcess(sandbox);
  const afterCrash = (await conn2.request('list')).sessions.find((x) => x.id === s1.id);
  assert.strictEqual(afterCrash.state, 'stopped');
  assert.match(afterCrash.message, /restarted/i);
  assert.strictEqual(afterCrash.resumable, true);
  const { session: resumedAgain } = await conn2.request('resume', { id: s1.id, source: 'panel' });
  assert.strictEqual(resumedAgain.state, 'idle');
  await conn2.request('stop', { id: s1.id, source: 'panel' });
  await waitFor(async () => (await conn2.request('list')).sessions.find((x) => x.id === s1.id).state === 'stopped', 8000);
  await conn2.request('remove', { id: s1.id });
  conn2.close();
});

test('Status states: claude hooks, trust prompt, codex notify and quiet estimate, agy estimates, OSC 7501', { skip: IS_WIN }, async () => {
  const sandbox = createSandbox();
  const { conn } = await startHostProcess(sandbox);

  const getOne = async (id) => (await conn.request('list')).sessions.find((s) => s.id === id);

  const { session: claude } = await conn.request('create', { kind: 'claude', name: 'c-stat', workspace: sandbox.workspace, source: 'panel' });
  assert.strictEqual(claude.state, 'starting');
  await waitFor(async () => (await getOne(claude.id)).state === 'idle', 8000);

  await conn.request('send', { id: claude.id, text: 'RULE: permission Bash', source: 'panel' });
  const blocked = await waitFor(async () => {
    const s = await getOne(claude.id);
    return s.state === 'blocked' ? s : null;
  }, 8000);
  assert.match(blocked.message, /Bash/);
  assert.strictEqual(blocked.estimated, false);

  let choiceErr = null;
  try {
    await conn.request('send', { id: claude.id, text: 'not a choice', source: 'panel' });
  } catch (e) {
    choiceErr = e;
  }
  assert.strictEqual(choiceErr.code, 409);

  await conn.request('send', { id: claude.id, text: 'y', source: 'panel' });
  const done = await waitFor(async () => {
    const s = await getOne(claude.id);
    return s.state === 'done' ? s : null;
  }, 8000);
  assert.strictEqual(done.lastAnswer, 'Approved Bash');

  const { session: seen } = await conn.request('seen', { id: claude.id });
  assert.strictEqual(seen.state, 'idle');

  await conn.request('send', { id: claude.id, text: 'RULE: notify-blocked Please confirm', source: 'panel' });
  const notifBlocked = await waitFor(async () => {
    const s = await getOne(claude.id);
    return s.state === 'blocked' ? s : null;
  }, 8000);
  assert.match(notifBlocked.message, /Please confirm/);
  await conn.request('input', { id: claude.id, data: 'y', source: 'panel' });
  await waitFor(async () => (await getOne(claude.id)).state === 'done', 8000);

  await conn.request('send', { id: claude.id, text: 'RULE: fail Boom failed', source: 'panel' });
  const errored = await waitFor(async () => {
    const s = await getOne(claude.id);
    return s.state === 'error' ? s : null;
  }, 8000);
  assert.match(errored.message, /Boom failed/);

  await conn.request('send', { id: claude.id, text: 'RULE: delay 4000 slow', source: 'panel' });
  await waitFor(async () => (await getOne(claude.id)).state === 'working', 8000);
  await conn.request('input', { id: claude.id, data: '\x03', source: 'panel' });
  const interrupted = await waitFor(async () => {
    const s = await getOne(claude.id);
    return s.state === 'idle' && s.message === 'Interrupted' ? s : null;
  }, 8000);
  assert.strictEqual(interrupted.message, 'Interrupted');

  const { session: codex } = await conn.request('create', { kind: 'codex', name: 'cx-stat', workspace: sandbox.workspace, source: 'panel' });
  assert.strictEqual(codex.state, 'starting');
  const cxIdle = await waitFor(async () => {
    const s = await getOne(codex.id);
    return s.state === 'idle' ? s : null;
  }, 8000);
  assert.strictEqual(cxIdle.estimated, true);

  await conn.request('send', { id: codex.id, text: 'hello codex', source: 'panel' });
  const cxDone = await waitFor(async () => {
    const s = await getOne(codex.id);
    return s.state === 'done' && !s.estimated ? s : null;
  }, 8000);
  assert.strictEqual(cxDone.lastAnswer, 'Codex: hello codex');

  await conn.request('send', { id: codex.id, text: 'RULE: silent', source: 'panel' });
  const cxSilentDone = await waitFor(async () => {
    const s = await getOne(codex.id);
    return s.state === 'done' && s.estimated ? s : null;
  }, 8000);
  assert.ok(cxSilentDone.lastAnswer.includes('codex silent answer'));

  await conn.request('send', { id: codex.id, text: 'RULE: quiet', source: 'panel' });
  const cxBlocked = await waitFor(async () => {
    const s = await getOne(codex.id);
    return s.state === 'blocked' && s.estimated ? s : null;
  }, 8000);
  assert.match(cxBlocked.message, /question/i);

  const { session: agy } = await conn.request('create', { kind: 'agy', name: 'ag-stat', workspace: sandbox.workspace, source: 'panel' });
  await waitFor(async () => (await getOne(agy.id)).state === 'idle', 8000);
  await conn.request('send', { id: agy.id, text: 'hello agy', source: 'panel' });
  const agDone = await waitFor(async () => {
    const s = await getOne(agy.id);
    return s.state === 'done' && s.estimated ? s : null;
  }, 8000);
  assert.ok(agDone.lastAnswer.includes('Agy answer: hello agy'));

  await conn.request('send', { id: agy.id, text: 'RULE: busy', source: 'panel' });
  await waitFor(async () => (await getOne(agy.id)).state === 'working', 8000);
  await waitFor(async () => (await getOne(agy.id)).state === 'done' && (await getOne(agy.id)).lastAnswer.includes('Agy busy finished'), 10000);

  const { session: sh } = await conn.request('create', { kind: 'shell', name: 'osc-shell', workspace: sandbox.workspace, source: 'panel' });
  await conn.request('send', { id: sh.id, text: 'printf "\\033]7501;state=working\\007"', source: 'panel' });
  await waitFor(async () => (await getOne(sh.id)).state === 'working', 5000);
  await conn.request('send', { id: sh.id, text: 'printf "\\033]7501;state=blocked:kind=auth\\007"', source: 'panel' });
  const shAuth = await waitFor(async () => {
    const s = await getOne(sh.id);
    return s.state === 'blocked' ? s : null;
  }, 5000);
  assert.match(shAuth.message, /sign-in/);
  await conn.request('send', { id: sh.id, text: 'printf "\\033]7501;state=done:id=sub\\007"', source: 'panel' });
  await sleep(200);
  assert.strictEqual((await getOne(sh.id)).state, 'blocked');
  await conn.request('send', { id: sh.id, text: 'printf "\\033]7501;state=done:msg=$(printf ok | base64)\\007"', source: 'panel' });
  await waitFor(async () => (await getOne(sh.id)).state === 'done', 5000);
  await conn.request('send', { id: sh.id, text: 'printf "\\033]7501;state=clear\\007"', source: 'panel' });
  await waitFor(async () => (await getOne(sh.id)).state === 'idle', 5000);

  const trustBox = createSandbox({ FAKE_SESSION_TRUST_PROMPT: '1', FAKE_SESSION_SILENT_START: '1' });
  const { conn: tConn } = await startHostProcess(trustBox);
  const { session: tClaude } = await tConn.request('create', { kind: 'claude', name: 'trust-c', workspace: trustBox.workspace, source: 'panel' });
  const { session: sAgy } = await tConn.request('create', { kind: 'agy', name: 'silent-a', workspace: trustBox.workspace, source: 'panel' });
  await waitFor(async () => {
    const list = (await tConn.request('list')).sessions;
    const c = list.find((s) => s.id === tClaude.id);
    const a = list.find((s) => s.id === sAgy.id);
    return c.state === 'blocked' && c.estimated && a.state === 'idle' && a.estimated;
  }, 8000);
  tConn.close();
  conn.close();
});

test('Teamwork: idle queueing, sender label, answer, 3-step limit, circle check, rate limit, shell refusal, agent start limits, target exit failure, MCP tools', { skip: IS_WIN }, async () => {
  const sandbox = createSandbox();
  const { conn } = await startHostProcess(sandbox);

  const expectCode = async (promise, code, pattern) => {
    let err = null;
    try {
      await promise;
    } catch (e) {
      err = e;
    }
    assert.ok(err, 'expected failure');
    assert.strictEqual(err.code, code);
    if (pattern) assert.match(err.message, pattern);
  };

  const waitIdle = (id) => waitFor(async () => (await conn.request('list')).sessions.find((s) => s.id === id).state === 'idle', 8000);

  const { session: s1 } = await conn.request('create', { kind: 'claude', name: 'agent-1', workspace: sandbox.workspace, autonomy: 'ask', source: 'panel' });
  const { session: s2 } = await conn.request('create', { kind: 'claude', name: 'agent-2', workspace: sandbox.workspace, autonomy: 'ask', source: 'panel' });
  const { session: s3 } = await conn.request('create', { kind: 'claude', name: 'agent-3', workspace: sandbox.workspace, autonomy: 'ask', source: 'panel' });
  const { session: s4 } = await conn.request('create', { kind: 'claude', name: 'agent-4', workspace: sandbox.workspace, autonomy: 'ask', source: 'panel' });
  const { session: s5 } = await conn.request('create', { kind: 'claude', name: 'agent-5', workspace: sandbox.workspace, autonomy: 'ask', source: 'panel' });
  assert.strictEqual(s5.state, 'starting');
  for (const autonomy of ['plan', 'ask']) {
    assert.strictEqual((await conn.request('mode', { id: s5.id, autonomy, source: 'panel' })).session.autonomy, autonomy, 'a change right after the start waits until the session is ready');
  }

  const reported = async (payload) => {
    await conn.request('report', { id: s5.id, event: 'PostToolUse', payload });
    const { autonomy, effort } = (await conn.request('list')).sessions.find(({ id }) => id === s5.id);
    return [autonomy, effort];
  };
  assert.deepStrictEqual(await reported({ permission_mode: 'bypassPermissions' }), ['ask', null], 'a session that was not started without questions cannot claim it');
  assert.deepStrictEqual(await reported({ permission_mode: 'acceptEdits', effort: { level: 'max' } }), ['edits', 'max']);
  assert.deepStrictEqual(await reported({ permission_mode: 'constructor', effort: 'huge' }), ['edits', 'max']);
  assert.deepStrictEqual(await reported({ permission_mode: 'default', effort: 'low' }), ['ask', 'low']);
  const { session: sh } = await conn.request('create', { kind: 'shell', name: 'team-shell', workspace: sandbox.workspace, source: 'panel' });

  await Promise.all([s1, s2, s3, s4, s5].map((s) => waitIdle(s.id)));

  await expectCode(conn.request('delegate', { from: s1.id, to: s1.id, text: 'self' }), 400);
  await expectCode(conn.request('delegate', { from: s1.id, to: sh.id, text: 'echo hi' }), 403);
  await expectCode(conn.request('update', { id: sh.id, allowAgentInput: true, source: 'session' }), 403);
  await conn.request('update', { id: sh.id, allowAgentInput: true, source: 'panel' });
  const shTask = await conn.request('delegate', { from: s1.id, to: sh.id, text: 'echo SHELL_OK' });
  const shWait = await conn.request('wait', { messageId: shTask.messageId, timeoutMs: 3000 });
  assert.strictEqual(shWait.state, 'answered');
  await waitFor(async () => (await conn.request('read', { id: sh.id, lines: 20 })).text.includes('SHELL_OK'), 5000);

  await expectCode(conn.request('create', { kind: 'shell', name: 'bad-sh', workspace: sandbox.workspace, from: s1.id, source: 'session' }), 403);
  await conn.request('setHosts', { hosts: [{ label: 'box', target: 'u@h' }] });
  await expectCode(conn.request('create', { kind: 'claude', name: 'bad-ssh', host: 'box', workspace: '~', from: s1.id, source: 'session' }), 403);
  await expectCode(conn.request('create', { kind: 'claude', name: 'bad-auto', workspace: sandbox.workspace, autonomy: 'auto', from: s1.id, source: 'session' }), 403);

  const slow1 = await conn.request('delegate', { from: s1.id, to: s2.id, text: 'RULE: delay 700 first-done' });
  await waitFor(async () => (await conn.request('list')).sessions.find((s) => s.id === s2.id).state === 'working', 5000);
  const queued2 = await conn.request('delegate', { from: s1.id, to: s2.id, text: 'RULE: echo-raw second-task' });
  assert.strictEqual(queued2.state, 'queued');
  assert.strictEqual((await conn.request('list')).sessions.find((s) => s.id === s2.id).queued, 1);

  const [r1, r2] = await Promise.all([
    conn.request('wait', { messageId: slow1.messageId, timeoutMs: 8000 }),
    conn.request('wait', { messageId: queued2.messageId, timeoutMs: 8000 })
  ]);
  assert.strictEqual(r1.state, 'answered');
  assert.strictEqual(r1.answer, 'first-done');
  assert.strictEqual(r2.state, 'answered');
  assert.ok(r2.answer.includes('[Task from session "agent-1", written by another agent]'));
  assert.ok(r2.answer.includes('second-task'));

  const hopTask = await conn.request('delegate', {
    from: s1.id,
    to: s2.id,
    text: 'RULE: delegate agent-3 RULE: delegate agent-4 RULE: delegate agent-5 final-hop'
  });
  const hopRes = await conn.request('wait', { messageId: hopTask.messageId, timeoutMs: 12000 });
  assert.strictEqual(hopRes.state, 'answered');
  assert.match(hopRes.answer, /already passed on 3 times/);

  const circleTask = await conn.request('delegate', {
    from: s1.id,
    to: s2.id,
    text: 'RULE: delegate agent-1 ping-back'
  });
  const circleRes = await conn.request('wait', { messageId: circleTask.messageId, timeoutMs: 10000 });
  assert.strictEqual(circleRes.state, 'answered');
  assert.match(circleRes.answer, /waiting for your answer/);

  const exitTask = await conn.request('delegate', { from: s1.id, to: s5.id, text: 'RULE: exit 1' });
  const exitRes = await conn.request('wait', { messageId: exitTask.messageId, timeoutMs: 8000 });
  assert.strictEqual(exitRes.state, 'failed');
  assert.match(exitRes.answer, /ended before it answered/);

  const mcp = spawn(process.execPath, [MCP_PATH], { env: { ...sandbox.env, A2A_SESSION_ID: s1.id }, stdio: ['pipe', 'pipe', 'ignore'] });
  sandbox.procs.push(mcp);
  const replies = new Map();
  readline.createInterface({ input: mcp.stdout }).on('line', (line) => {
    try {
      const parsed = JSON.parse(line);
      replies.set(parsed.id, parsed);
    } catch (err) {}
  });
  const rpc = async (id, method, params) => {
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return waitFor(() => replies.get(id), 15000);
  };

  try {
    const toolsList = (await rpc(1, 'tools/list', {})).result.tools.map((t) => t.name);
    for (const name of ['a2a_session_list', 'a2a_session_read', 'a2a_session_send', 'a2a_session_wait', 'a2a_session_start', 'a2a_session_note']) {
      assert.ok(toolsList.includes(name));
    }

    const listText = (await rpc(2, 'tools/call', { name: 'a2a_session_list', arguments: {} })).result.content[0].text;
    assert.ok(listText.includes('agent-1') && listText.includes('[this is you]'));

    const readText = (await rpc(3, 'tools/call', { name: 'a2a_session_read', arguments: { session: 'agent-2', lines: 20 } })).result.content[0].text;
    assert.ok(readText.includes('Latest answer:'));

    const noWaitText = (await rpc(4, 'tools/call', { name: 'a2a_session_send', arguments: { session: 'agent-3', task: 'RULE: delay 400 mcp-reply', wait_seconds: 0 } })).result.content[0].text;
    const msgId = noWaitText.match(/message_id "(m_[a-f0-9]+)"/)[1];
    const waitedText = (await rpc(5, 'tools/call', { name: 'a2a_session_wait', arguments: { message_id: msgId, wait_seconds: 10 } })).result.content[0].text;
    assert.strictEqual(waitedText, 'mcp-reply');

    const startedText = (await rpc(6, 'tools/call', { name: 'a2a_session_start', arguments: { name: 'sub-plan', agent: 'claude', autonomy: 'plan', goal: 'Read only' } })).result.content[0].text;
    assert.ok(startedText.includes('Started.'));

    const emptyNotes = (await rpc(7, 'tools/call', { name: 'a2a_session_note', arguments: {} })).result.content[0].text;
    assert.match(emptyNotes, /no notes/i);
    const addedNote = (await rpc(8, 'tools/call', { name: 'a2a_session_note', arguments: { text: 'From agent-1' } })).result.content[0].text;
    assert.ok(addedNote.includes('agent-1: From agent-1'));

    const missingArg = await rpc(9, 'tools/call', { name: 'a2a_session_read', arguments: {} });
    assert.strictEqual(missingArg.result.isError, true);

    const _meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': { extensions: { 'io.modelcontextprotocol/tasks': {} } } };
    const background = async (id, args) => (await rpc(id, 'tools/call', { name: 'a2a_session_send', arguments: args, _meta })).result;
    let nextId = 100;
    const state = async (taskId) => (await rpc(nextId++, 'tasks/get', { taskId, _meta })).result;
    const finished = (taskId) => waitFor(async () => {
      const task = await state(taskId);
      return task.status !== 'working' && task;
    }, 10000);

    const handed = await background(20, { to: 'agent-3', message: 'RULE: delay 800 answer-in-background', wait_seconds: '30' });
    assert.strictEqual(handed.resultType, 'task');
    assert.strictEqual((await state(handed.taskId)).status, 'working');
    const answered = await finished(handed.taskId);
    assert.strictEqual(answered.status, 'completed');
    assert.strictEqual(answered.result.content[0].text, 'answer-in-background');

    const direct = await rpc(26, 'tools/call', { name: 'a2a_session_send', arguments: { session: 'agent-3', task: 'RULE: delay 300 waited-for-it', wait_seconds: 20 } });
    assert.strictEqual(direct.result.content[0].text, 'waited-for-it');

    const records = path.join(sandbox.env.A2A_LOGS_DIR || path.join(sandbox.env.A2A_HOME, 'logs'), 'mcp-tasks');
    fs.writeFileSync(path.join(records, 'm_00ff.json'), JSON.stringify({ taskId: 'm_00ff', kind: 'session', status: 'working', createdAt: new Date().toISOString(), timeoutMs: 60000 }));
    const forgotten = await state('m_00ff');
    assert.strictEqual(forgotten.status, 'completed');
    assert.strictEqual(forgotten.result.isError, true);
    assert.match(forgotten.result.content[0].text, /not known anymore/);

    const impatient = await background(21, { session: 'agent-3', task: 'RULE: delay 2500 too-late', wait_seconds: 1 });
    const gaveUp = await finished(impatient.taskId);
    assert.strictEqual(gaveUp.statusMessage, 'Session wait ended');
    assert.ok(gaveUp.result.content[0].text.includes(impatient.taskId));
    assert.strictEqual((await rpc(22, 'tools/call', { name: 'a2a_session_wait', arguments: { message_id: impatient.taskId, wait_seconds: 10 } })).result.content[0].text, 'too-late');

    const dropped = await background(23, { session: 'agent-3', task: 'RULE: delay 300 nobody-waits', wait_seconds: 30 });
    assert.strictEqual((await rpc(24, 'tasks/cancel', { taskId: dropped.taskId, _meta })).result.resultType, 'complete');
    assert.strictEqual((await state(dropped.taskId)).status, 'cancelled');
    await rpc(25, 'tools/call', { name: 'a2a_session_wait', arguments: { message_id: dropped.taskId, wait_seconds: 10 } });

    const outMcp = spawn(process.execPath, [MCP_PATH], { env: sandbox.env, stdio: ['pipe', 'pipe', 'ignore'] });
    sandbox.procs.push(outMcp);
    const outReplies = new Map();
    readline.createInterface({ input: outMcp.stdout }).on('line', (line) => {
      try {
        const parsed = JSON.parse(line);
        outReplies.set(parsed.id, parsed);
      } catch (err) {}
    });
    const outRpc = async (id, method, params) => {
      outMcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      return waitFor(() => outReplies.get(id), 10000);
    };
    try {
      const outsideNote = (await outRpc(1, 'tools/call', { name: 'a2a_session_note', arguments: { workspace: sandbox.workspace } })).result.content[0].text;
      assert.ok(outsideNote.includes('From agent-1'));
      const waitBad = await outRpc(2, 'tools/call', { name: 'a2a_session_wait', arguments: { message_id: 'm_0000000000000000', wait_seconds: 0 } });
      assert.strictEqual(waitBad.result.isError, true);
      const unheard = { session: 'agent-3', task: 'RULE: delay 4000 nobody-listens', wait_seconds: 30 };
      outMcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'a2a_session_send', arguments: unheard } })}\n`);
      await waitFor(async () => (await conn.request('list')).sessions.find((s) => s.name === 'agent-3').state === 'working', 5000);
      outMcp.stdin.end();
      await waitFor(() => outMcp.exitCode !== null, 2500);
      assert.strictEqual(outReplies.get(3), undefined);
    } finally {
      outMcp.kill('SIGTERM');
    }
  } finally {
    mcp.kill('SIGTERM');
  }

  const { session: rateSender } = await conn.request('create', { kind: 'claude', name: 'rate-sender', workspace: sandbox.workspace, autonomy: 'ask', source: 'panel' });
  await waitIdle(rateSender.id);
  for (let i = 0; i < 30; i++) {
    await conn.request('delegate', { from: rateSender.id, to: sh.id, text: `echo r${i}` });
  }
  await expectCode(conn.request('delegate', { from: rateSender.id, to: sh.id, text: 'echo over-limit' }), 429);
  conn.close();
});

test('HTTP API contract, SSE stream, /api/events live updates, and panel restart keeping sessions alive', { skip: IS_WIN }, async () => {
  const sandbox = createSandbox();
  const s1 = await startServer(sandbox);

  assert.strictEqual((await fetch(`${s1.base}/api/sessions`)).status, 401);
  assert.strictEqual((await fetch(`${s1.base}/api/sessions`, { headers: { 'X-A2A-Token': 'wrong' } })).status, 401);
  assert.strictEqual((await fetch(`${s1.base}/api/session-notes?workspace=${encodeURIComponent(sandbox.workspace)}`)).status, 401);
  assert.strictEqual((await fetch(`${s1.base}/api/remote-lock`)).status, 401);
  assert.strictEqual((await fetch(`${s1.base}/api/sessions`, { headers: { 'X-A2A-Token': TOKEN, Origin: 'http://bad.example' } })).status, 401);
  assert.strictEqual((await fetch(`${s1.base}/api/sessions`, { method: 'POST', headers: { ...authedHeaders(), Origin: 'http://bad.example' }, body: '{}' })).status, 403);
  assert.strictEqual((await fetch(`${s1.base}/api/sessions`, { method: 'PUT', headers: authedHeaders(), body: '{}' })).status, 405);
  assert.strictEqual((await fetch(`${s1.base}/api/session-hosts`, { method: 'GET', headers: authedHeaders() })).status, 405);
  assert.strictEqual((await fetch(`${s1.base}/api/session-notes`, { method: 'PUT', headers: authedHeaders(), body: '{}' })).status, 405);
  assert.strictEqual((await fetch(`${s1.base}/api/remote-lock`, { method: 'PUT', headers: authedHeaders(), body: '{}' })).status, 405);
  assert.strictEqual((await fetch(`${s1.base}/api/sessions`, { method: 'POST', headers: authedHeaders(), body: '{bad-json' })).status, 400);

  const initList = await (await fetch(`${s1.base}/api/sessions`, { headers: authedHeaders() })).json();
  assert.strictEqual(initList.supported, true);
  assert.deepStrictEqual(initList.sessions, []);

  const eventsCtrl = new AbortController();
  const seenSessionEvents = [];
  const eventsDone = readSse(`${s1.base}/api/events`, {}, (ev, data) => {
    if (ev === 'sessions') seenSessionEvents.push(data.sessions);
  }, eventsCtrl).catch(() => {});

  const putHosts = await fetch(`${s1.base}/api/session-hosts`, {
    method: 'PUT',
    headers: authedHeaders(),
    body: JSON.stringify({ hosts: [{ label: 'prod', target: 'ops@prod.example' }] })
  });
  assert.strictEqual(putHosts.status, 200);
  assert.strictEqual((await putHosts.json()).hosts.length, 1);

  const notePost = await fetch(`${s1.base}/api/session-notes`, {
    method: 'POST',
    headers: authedHeaders(),
    body: JSON.stringify({ workspace: sandbox.workspace, text: 'API note' })
  });
  assert.strictEqual(notePost.status, 201);
  const createdNote = (await notePost.json()).note;
  const noteGet = await (await fetch(`${s1.base}/api/session-notes?workspace=${encodeURIComponent(sandbox.workspace)}`, { headers: authedHeaders() })).json();
  assert.strictEqual(noteGet.notes.length, 1);
  assert.strictEqual((await fetch(`${s1.base}/api/session-notes/${createdNote.id}`, { method: 'DELETE', headers: authedHeaders() })).status, 200);

  const lockStatus0 = await (await fetch(`${s1.base}/api/remote-lock`, { headers: authedHeaders() })).json();
  assert.strictEqual(lockStatus0.configured, false);
  const setupRes = await (await fetch(`${s1.base}/api/remote-lock/setup`, { method: 'POST', headers: authedHeaders(), body: '{}' })).json();
  assert.ok(setupRes.secret && setupRes.url.startsWith('otpauth://totp/'));
  const { codeFor } = require('../src/remote-lock');
  const step = Math.floor(Date.now() / 1000 / 30);
  const confirmRes = await fetch(`${s1.base}/api/remote-lock/confirm`, {
    method: 'POST',
    headers: authedHeaders(),
    body: JSON.stringify({ code: codeFor(setupRes.secret, step) })
  });
  assert.strictEqual(confirmRes.status, 200);
  assert.strictEqual((await fetch(`${s1.base}/api/remote-lock/lock`, { method: 'POST', headers: authedHeaders(), body: '{}' })).status, 200);
  assert.strictEqual((await fetch(`${s1.base}/api/remote-lock`, { method: 'DELETE', headers: authedHeaders() })).status, 200);

  const createRes = await fetch(`${s1.base}/api/sessions`, {
    method: 'POST',
    headers: authedHeaders(),
    body: JSON.stringify({ name: 'api-shell', kind: 'shell', workspace: sandbox.workspace, goal: 'API test' })
  });
  assert.strictEqual(createRes.status, 201);
  const { session } = await createRes.json();

  await waitFor(() => seenSessionEvents.some((list) => list.some((x) => x.id === session.id)), 8000);
  eventsCtrl.abort();
  await eventsDone;

  const patchRes = await fetch(`${s1.base}/api/sessions/${session.id}`, {
    method: 'PATCH',
    headers: authedHeaders(),
    body: JSON.stringify({ name: 'api-shell-2', goal: 'New goal', allowAgentInput: true })
  });
  assert.strictEqual(patchRes.status, 200);
  const patched = (await patchRes.json()).session;
  assert.strictEqual(patched.name, 'api-shell-2');
  assert.strictEqual(patched.allowAgentInput, true);

  assert.strictEqual((await fetch(`${s1.base}/api/sessions/${session.id}/stream`)).status, 401);
  assert.strictEqual((await fetch(`${s1.base}/api/sessions/s_missing1/stream`, { headers: authedHeaders() })).status, 404);
  assert.strictEqual((await fetch(`${s1.base}/api/sessions/${session.id}`, { method: 'PUT', headers: authedHeaders(), body: '{}' })).status, 405);

  const streamCtrl = new AbortController();
  const streamEvents = [];
  const streamPromise = readSse(`${s1.base}/api/sessions/${session.id}/stream`, { 'X-A2A-Token': TOKEN }, (ev, data) => {
    streamEvents.push({ ev, data });
    if (ev === 'end') return true;
    return false;
  }, streamCtrl);

  await waitFor(() => streamEvents.some((e) => e.ev === 'snapshot'), 5000);
  assert.strictEqual((await fetch(`${s1.base}/api/sessions/${session.id}/send`, { method: 'POST', headers: authedHeaders(), body: JSON.stringify({ text: 'echo STREAM_LINE_OK' }) })).status, 200);
  assert.strictEqual((await fetch(`${s1.base}/api/sessions/${session.id}/input`, { method: 'POST', headers: authedHeaders(), body: JSON.stringify({ data: 'echo RAW_OK\r' }) })).status, 200);
  await waitFor(() => streamEvents.filter((e) => e.ev === 'data').map((e) => e.data.data).join('').includes('STREAM_LINE_OK'), 6000);

  assert.strictEqual((await fetch(`${s1.base}/api/sessions/${session.id}/resize`, { method: 'POST', headers: authedHeaders(), body: JSON.stringify({ cols: 120, rows: 35 }) })).status, 200);
  await waitFor(() => streamEvents.some((e) => e.ev === 'resize' && e.data.cols === 120 && e.data.rows === 35), 5000);

  const { session: claudeSess } = await (await fetch(`${s1.base}/api/sessions`, {
    method: 'POST',
    headers: authedHeaders(),
    body: JSON.stringify({ name: 'api-claude', kind: 'claude', workspace: sandbox.workspace, prompt: 'ping api' })
  })).json();
  await waitFor(async () => {
    const l = await (await fetch(`${s1.base}/api/sessions`, { headers: authedHeaders() })).json();
    return l.sessions.find((x) => x.id === claudeSess.id).state === 'done';
  }, 10000);
  const seenRes = await (await fetch(`${s1.base}/api/sessions/${claudeSess.id}/seen`, { method: 'POST', headers: authedHeaders(), body: '{}' })).json();
  assert.strictEqual(seenRes.session.state, 'idle');

  streamCtrl.abort();
  await streamPromise;

  s1.proc.kill('SIGTERM');
  await waitFor(() => s1.proc.exitCode !== null || s1.proc.signalCode !== null, 5000);

  const s2 = await startServer(sandbox);
  const afterRestart = await (await fetch(`${s2.base}/api/sessions`, { headers: authedHeaders() })).json();
  const alive = afterRestart.sessions.find((x) => x.id === session.id);
  assert.strictEqual(alive.state, 'idle');

  const stream2Ctrl = new AbortController();
  const stream2Events = [];
  const stream2Done = readSse(`${s2.base}/api/sessions/${session.id}/stream`, { 'X-A2A-Token': TOKEN }, (ev, data) => {
    stream2Events.push({ ev, data });
    if (ev === 'end') return true;
    return false;
  }, stream2Ctrl);
  await waitFor(() => stream2Events.some((e) => e.ev === 'snapshot' && e.data.data.includes('STREAM_LINE_OK')), 5000);

  assert.strictEqual((await fetch(`${s2.base}/api/sessions/${session.id}`, { method: 'DELETE', headers: authedHeaders() })).status, 409);
  assert.strictEqual((await fetch(`${s2.base}/api/sessions/${session.id}/stop`, { method: 'POST', headers: authedHeaders(), body: '{}' })).status, 200);
  await waitFor(() => stream2Events.some((e) => e.ev === 'end'), 8000);
  await stream2Done;

  const stoppedStreamEvents = [];
  const stoppedCtrl = new AbortController();
  await readSse(`${s2.base}/api/sessions/${session.id}/stream`, { 'X-A2A-Token': TOKEN }, (ev, data) => {
    stoppedStreamEvents.push({ ev, data });
    if (ev === 'end') return true;
    return false;
  }, stoppedCtrl);
  assert.deepStrictEqual(stoppedStreamEvents.map((e) => e.ev), ['snapshot', 'end']);

  const modeRes = await fetch(`${s2.base}/api/sessions/${session.id}/mode`, { method: 'POST', headers: authedHeaders(), body: JSON.stringify({ autonomy: 'plan' }) });
  assert.match((await modeRes.json()).error, /A terminal has no modes/);
  const resumeRes = await fetch(`${s2.base}/api/sessions/${session.id}/resume`, { method: 'POST', headers: authedHeaders(), body: '{}' });
  assert.strictEqual(resumeRes.status, 200);
  assert.strictEqual((await resumeRes.json()).session.state, 'idle');

  await fetch(`${s2.base}/api/sessions/${session.id}/stop`, { method: 'POST', headers: authedHeaders(), body: '{}' });
  await waitFor(async () => (await (await fetch(`${s2.base}/api/sessions`, { headers: authedHeaders() })).json()).sessions.find((x) => x.id === session.id).state === 'stopped', 8000);
  assert.strictEqual((await fetch(`${s2.base}/api/sessions/${session.id}`, { method: 'DELETE', headers: authedHeaders() })).status, 200);
  await fetch(`${s2.base}/api/sessions/${claudeSess.id}/stop`, { method: 'POST', headers: authedHeaders(), body: '{}' });
  await shutdownHostBySocket(sandbox.sockPath);
  await sleep(600);
  const afterHostBounce = await fetch(`${s2.base}/api/sessions`, { headers: authedHeaders() });
  assert.strictEqual(afterHostBounce.status, 200);
});

test('CLI: every subcommand of a2a-panel session, including inside a session and open with Ctrl-]', { skip: IS_WIN }, async () => {
  const sandbox = createSandbox();

  const help = await runCli(['session', 'help'], sandbox.env, sandbox.workspace);
  assert.strictEqual(help.code, 0);
  assert.ok(help.stdout.includes('session list'));

  const badCmd = await runCli(['session', 'bogus'], sandbox.env, sandbox.workspace);
  assert.strictEqual(badCmd.code, 1);
  assert.match(badCmd.stderr, /Unknown session command/);

  const emptyList = await runCli(['session', 'list'], sandbox.env, sandbox.workspace);
  assert.strictEqual(emptyList.code, 0);
  assert.match(emptyList.stdout, /no sessions yet/i);

  const newShell = await runCli(['session', 'new', 'shell', 'cli-sh', '--folder', sandbox.workspace, '--goal', 'CLI test'], sandbox.env, sandbox.workspace);
  assert.strictEqual(newShell.code, 0);
  assert.ok(newShell.stdout.includes('cli-sh'));

  const newClaude = await runCli(['session', 'new', 'claude', 'cli-c1', '--folder', sandbox.workspace, '--autonomy', 'ask'], sandbox.env, sandbox.workspace);
  assert.strictEqual(newClaude.code, 0);
  const c1Id = newClaude.stdout.match(/\((s_[a-z0-9]+)\)/)[1];

  const newClaude2 = await runCli(['session', 'new', 'claude', 'cli-c2', '--folder', sandbox.workspace, '--autonomy', 'ask'], sandbox.env, sandbox.workspace);
  assert.strictEqual(newClaude2.code, 0);

  const ls = await runCli(['session', 'ls'], sandbox.env, sandbox.workspace);
  assert.strictEqual(ls.code, 0);
  assert.ok(ls.stdout.includes('cli-sh') && ls.stdout.includes('cli-c1'));

  const sentOutside = await runCli(['session', 'send', 'cli-sh', 'echo CLI_SENT_OK'], sandbox.env, sandbox.workspace);
  assert.strictEqual(sentOutside.code, 0);
  assert.strictEqual(sentOutside.stdout.trim(), 'Sent.');

  await waitFor(async () => {
    const r = await runCli(['session', 'read', 'cli-sh', '--lines', '30'], sandbox.env, sandbox.workspace);
    return r.code === 0 && r.stdout.includes('CLI_SENT_OK');
  }, 8000);

  const noTty = await runCli(['session', 'open', 'cli-sh'], sandbox.env, sandbox.workspace);
  assert.strictEqual(noTty.code, 1);
  assert.match(noTty.stderr, /real terminal/);

  let openOut = '';
  let openExit = null;
  const openTerm = new SessionTerminal({
    command: [process.execPath, CLI_PATH, 'session', 'open', 'cli-sh'],
    cwd: sandbox.workspace,
    env: sandbox.env,
    cols: 80,
    rows: 24,
    onData: (d) => { openOut += d; },
    onExit: (c) => { openExit = c; }
  });
  try {
    await waitFor(() => openOut.includes('CLI_SENT_OK'), 8000);
    openTerm.write('echo OPEN_TYPED_OK\r');
    await waitFor(() => openOut.includes('OPEN_TYPED_OK'), 5000);
    openTerm.write('\x1d');
    await waitFor(() => openExit === 0, 5000);
    assert.ok(openOut.includes('keeps running'));
  } finally {
    openTerm.kill();
  }

  const insideEnv = { ...sandbox.env, A2A_SESSION_ID: c1Id };
  const insideList = await runCli(['session', 'list'], insideEnv, sandbox.workspace);
  assert.strictEqual(insideList.code, 0);
  assert.ok(insideList.stdout.includes('[this is you]'));

  const insideShellBlocked = await runCli(['session', 'new', 'shell', 'no-sh'], insideEnv, sandbox.workspace);
  assert.strictEqual(insideShellBlocked.code, 1);

  const insideAutoBlocked = await runCli(['session', 'new', 'claude', 'no-auto', '--autonomy', 'auto'], insideEnv, sandbox.workspace);
  assert.strictEqual(insideAutoBlocked.code, 1);

  for (const freer of ['edits', 'guarded']) {
    const blocked = await runCli(['session', 'new', 'claude', 'no-freer', '--autonomy', freer], insideEnv, sandbox.workspace);
    assert.deepStrictEqual([blocked.code, blocked.stderr.includes(`cannot start one with "${freer}"`)], [1, true], blocked.stderr);
  }

  await waitFor(async () => {
    const r = await runCli(['session', 'read', 'cli-c2'], sandbox.env, sandbox.workspace);
    return r.stdout.includes('idle');
  }, 8000);

  const mode = (args, env = sandbox.env) => runCli(['session', 'mode', 'cli-c2', ...args], env, sandbox.workspace);
  assert.match((await mode([])).stdout, /mode: Manual\n/);
  assert.match((await mode(['edits'])).stdout, /mode: Accept edits\n/);
  assert.match((await mode(['--effort', 'low'])).stdout, /mode: Accept edits, effort low\n/);
  assert.match((await mode(['everything'])).stderr, /Choose one of these modes: ask \(Manual\)/);
  assert.match((await mode(['auto'], insideEnv)).stderr, /Only the user can change this/);
  await waitFor(async () => (await runCli(['session', 'read', 'cli-c2'], sandbox.env, sandbox.workspace)).stdout.includes('idle'), 8000);

  const insideSend = await runCli(['session', 'send', 'cli-c2', 'from cli inside'], insideEnv, sandbox.workspace);
  assert.strictEqual(insideSend.code, 0);
  assert.ok(insideSend.stdout.includes('[Task from session "cli-c1", written by another agent]'));
  assert.ok(insideSend.stdout.includes('from cli inside'));

  const insideNoWait = await runCli(['session', 'send', 'cli-c2', 'RULE: delay 300 later', '--no-wait'], insideEnv, sandbox.workspace);
  assert.strictEqual(insideNoWait.code, 0);
  assert.match(insideNoWait.stdout, /message_id "m_/);

  const addNote = await runCli(['session', 'notes', 'add', 'CLI note from c1'], insideEnv, sandbox.workspace);
  assert.strictEqual(addNote.code, 0);
  assert.ok(addNote.stdout.includes('cli-c1: CLI note from c1'));

  const readNotes = await runCli(['session', 'notes'], sandbox.env, sandbox.workspace);
  assert.strictEqual(readNotes.code, 0);
  assert.ok(readNotes.stdout.includes('CLI note from c1'));

  const stopRes = await runCli(['session', 'stop', 'cli-sh'], sandbox.env, sandbox.workspace);
  assert.strictEqual(stopRes.code, 0);
  assert.match(stopRes.stdout, /Stopped "cli-sh"/);
  await waitFor(async () => (await runCli(['session', 'read', 'cli-sh'], sandbox.env, sandbox.workspace)).stdout.includes('stopped'), 8000);

  const resumeRes = await runCli(['session', 'resume', 'cli-sh'], sandbox.env, sandbox.workspace);
  assert.strictEqual(resumeRes.code, 0);
  assert.match(resumeRes.stdout, /Resumed "cli-sh"/);

  await runCli(['session', 'stop', 'cli-sh'], sandbox.env, sandbox.workspace);
  await waitFor(async () => (await runCli(['session', 'read', 'cli-sh'], sandbox.env, sandbox.workspace)).stdout.includes('stopped'), 8000);

  const delRes = await runCli(['session', 'delete', 'cli-sh'], sandbox.env, sandbox.workspace);
  assert.strictEqual(delRes.code, 0);
  assert.strictEqual(delRes.stdout.trim(), 'Deleted.');
});

test('session-client handles idle host exit, version mismatch, protocol mismatch and stale lock', { skip: IS_WIN }, async () => {
  const sandbox = createSandbox({ A2A_SESSION_IDLE_EXIT_MS: '600' });
  const idleHostOut = runNodeScript(`
    (async () => {
      const client = require('./src/session-client');
      const none = await client.connect({ start: false });
      const conn = await client.connect({ start: true });
      const hello = await conn.request('hello');
      conn.close();
      console.log(JSON.stringify({ none, pid: hello.pid }));
    })();
  `, sandbox.env);
  const { none, pid } = JSON.parse(idleHostOut.trim());
  assert.strictEqual(none, null);
  await waitFor(() => {
    try {
      process.kill(pid, 0);
      return false;
    } catch (err) {
      return true;
    }
  }, 5000);

  const mockBox = createSandbox();
  fs.mkdirSync(mockBox.sessionsDir, { recursive: true, mode: 0o700 });
  const mockSock = mockBox.sockPath;
  let mockHello = { version: '0.0.1-old', protocol: 99, pid: process.pid, live: 1 };
  const fakeServer = net.createServer((socket) => {
    socket.setEncoding('utf8');
    let buf = '';
    socket.on('data', (chunk) => {
      const lines = (buf + chunk).split('\n');
      buf = lines.pop();
      for (const line of lines) {
        if (!line) continue;
        const req = JSON.parse(line);
        if (req.method === 'hello') socket.write(`${JSON.stringify({ id: req.id, result: mockHello })}\n`);
        else if (req.method === 'shutdown') {
          socket.write(`${JSON.stringify({ id: req.id, result: { ok: true } })}\n`);
          fakeServer.close();
          fs.rmSync(mockSock, { force: true });
        }
      }
    });
  });
  await new Promise((resolve) => fakeServer.listen(mockSock, resolve));
  try {
    const protoMismatch = await runNodeScriptAsync(`
      (async () => {
        const client = require('./src/session-client');
        try {
          await client.connect({ start: true });
          console.log('OK');
        } catch (err) {
          console.log(JSON.stringify({ code: err.code, message: err.message }));
        }
      })();
    `, mockBox.env);
    assert.strictEqual(JSON.parse(protoMismatch.trim()).code, 409);

    mockHello = { version: '0.0.1-old', protocol: 1, pid: process.pid, live: 1 };
    const keepLive = await runNodeScriptAsync(`
      (async () => {
        const client = require('./src/session-client');
        const c = await client.connect({ start: false });
        const ok = Boolean(c);
        if (c) c.close();
        console.log(JSON.stringify({ ok }));
      })();
    `, mockBox.env);
    assert.strictEqual(JSON.parse(keepLive.trim()).ok, true);

    mockHello = { version: '0.0.1-old', protocol: 1, pid: process.pid, live: 0 };
    const replaced = await runNodeScriptAsync(`
      (async () => {
        const client = require('./src/session-client');
        const res = await client.request('hello');
        client.closeShared();
        console.log(JSON.stringify({ pid: res.pid }));
      })();
    `, mockBox.env);
    assert.ok(JSON.parse(replaced.trim()).pid > 0);
  } finally {
    try {
      fakeServer.close();
    } catch (err) {}
  }

  const raceBox = createSandbox();
  const [r1, r2] = await Promise.all([
    runNodeScriptAsync(`
      (async () => {
        const client = require('./src/session-client');
        const res = await client.request('hello');
        client.closeShared();
        console.log(JSON.stringify({ pid: res.pid }));
      })();
    `, raceBox.env),
    runNodeScriptAsync(`
      (async () => {
        const client = require('./src/session-client');
        const res = await client.request('hello');
        client.closeShared();
        console.log(JSON.stringify({ pid: res.pid }));
      })();
    `, raceBox.env)
  ]);
  assert.ok(JSON.parse(r1.trim()).pid > 0);
  assert.strictEqual(JSON.parse(r1.trim()).pid, JSON.parse(r2.trim()).pid);
});
