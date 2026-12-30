const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const SERVER_PATH = path.join(ROOT, 'server.js');
const FAKE_AGENT = path.join(__dirname, 'fake-session-agent.js');
const IS_WIN = process.platform === 'win32';
const TOKEN = 'r'.repeat(64);
const BOT_TOKEN = '234567890:AAH' + 'c'.repeat(32);
const CHAT = 6660001;
const USER1 = 8880001;
const USER2 = 8880002;
const STRANGER = 8889999;

const { hideSecrets, HIDDEN } = require('../src/secret-filter');
const { codeFor } = require('../src/remote-lock');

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
  fs.writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" "$@"\n`, { mode: 0o755 });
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
      socket.on('data', (chunk) => {
        const lines = (pending + chunk).split('\n');
        pending = lines.pop();
        for (const line of lines) {
          if (!line) continue;
          const msg = JSON.parse(line);
          if (msg.event) continue;
          const req = inflight.get(msg.id);
          if (!req) continue;
          inflight.delete(msg.id);
          if (msg.error !== undefined) req.reject(new Error(msg.error));
          else req.resolve(msg.result);
        }
      });
      socket.on('error', () => {});
      resolve({
        request(method, params = {}) {
          const id = nextId++;
          return new Promise((res, rej) => {
            inflight.set(id, { resolve: res, reject: rej });
            socket.write(`${JSON.stringify({ id, method, params })}\n`);
          });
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

function parseMultipart(buffer, contentType) {
  const match = String(contentType || '').match(/boundary=([^\s;]+)/i);
  if (!match) return { fields: {}, file: null };
  const boundary = Buffer.from(`--${match[1].replace(/^"|"$/g, '')}`);
  const sep = Buffer.from('\r\n\r\n');
  const fields = {};
  let file = null;
  let pos = buffer.indexOf(boundary);
  while (pos !== -1) {
    const start = pos + boundary.length;
    if (buffer.subarray(start, start + 2).toString('utf8') === '--') break;
    const next = buffer.indexOf(boundary, start);
    if (next === -1) break;
    const part = buffer.subarray(start + 2, next - 2);
    const headerEnd = part.indexOf(sep);
    if (headerEnd !== -1) {
      const headers = part.subarray(0, headerEnd).toString('utf8');
      const body = part.subarray(headerEnd + 4);
      const nameMatch = headers.match(/name="([^"]+)"/);
      const fileMatch = headers.match(/filename="([^"]+)"/);
      if (fileMatch && nameMatch) {
        file = { field: nameMatch[1], filename: fileMatch[1], data: Buffer.from(body) };
      } else if (nameMatch) {
        fields[nameMatch[1]] = body.toString('utf8');
      }
    }
    pos = next;
  }
  return { fields, file };
}

function startFakeTelegram() {
  const state = {
    updates: [],
    sent: [],
    calls: [],
    answers: [],
    edits: [],
    editedTexts: [],
    deleted: [],
    topics: [],
    documents: [],
    files: new Map(),
    filesByPath: new Map(),
    deletedThreads: new Set(),
    failTopics: false,
    nextUpdate: 1,
    nextMessage: 100,
    nextTopic: 500,
    pollers: []
  };
  const reply = (res, result) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result }));
  };
  const fail = (res, code, description) => {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error_code: code, description }));
  };
  const pending = (offset) => state.updates.filter((u) => u.update_id >= offset);

  const server = http.createServer((req, res) => {
    const fileMatch = req.url.match(/^\/file\/bot([^/]+)\/(.+)$/);
    if (req.method === 'GET' && fileMatch) {
      if (fileMatch[1] !== BOT_TOKEN) return fail(res, 401, 'Unauthorized');
      const data = state.filesByPath.get(fileMatch[2]);
      if (!data) return fail(res, 404, 'Not Found');
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': data.length });
      res.end(data);
      return null;
    }
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const rawBuf = Buffer.concat(chunks);
      const match = req.url.match(/^\/bot([^/]+)\/(\w+)$/);
      if (!match || match[1] !== BOT_TOKEN) return fail(res, 401, 'Unauthorized');
      const method = match[2];
      if (method === 'sendDocument') {
        const parsed = parseMultipart(rawBuf, req.headers['content-type']);
        state.documents.push(parsed);
        state.calls.push({ method, body: parsed.fields });
        return reply(res, { message_id: state.nextMessage++ });
      }
      const raw = rawBuf.toString('utf8');
      const body = raw ? JSON.parse(raw) : {};
      state.calls.push({ method, body });
      if (method === 'getMe') return reply(res, { id: 4242, is_bot: true, username: 'a2a_sess_bot', has_topics_enabled: false });
      if (method === 'getWebhookInfo') return reply(res, { url: '' });
      if (method === 'setMyCommands' || method === 'setMySettings') return reply(res, true);
      if (method === 'createForumTopic') {
        if (state.failTopics) return fail(res, 400, 'Bad Request: not enough rights to manage topics');
        const topic = { message_thread_id: state.nextTopic++, name: body.name, chat_id: body.chat_id };
        state.topics.push(topic);
        return reply(res, topic);
      }
      if (method === 'sendMessage') {
        if (body.message_thread_id && state.deletedThreads.has(body.message_thread_id)) {
          return fail(res, 400, 'Bad Request: message thread not found');
        }
        const msgId = state.nextMessage++;
        state.sent.push({ ...body, message_id: msgId });
        return reply(res, { message_id: msgId, chat: { id: body.chat_id }, text: body.text, message_thread_id: body.message_thread_id });
      }
      if (method === 'editMessageText') {
        state.editedTexts.push(body);
        return reply(res, { message_id: body.message_id, chat: { id: body.chat_id }, text: body.text });
      }
      if (method === 'editMessageReplyMarkup') {
        state.edits.push(body);
        return reply(res, true);
      }
      if (method === 'deleteMessage') {
        state.deleted.push(body);
        return reply(res, true);
      }
      if (method === 'answerCallbackQuery') {
        state.answers.push(body);
        return reply(res, true);
      }
      if (method === 'getFile') {
        const entry = state.files.get(body.file_id);
        if (!entry) return fail(res, 400, 'Bad Request: invalid file_id');
        return reply(res, { file_id: body.file_id, file_path: entry.path, file_size: entry.data.length });
      }
      if (method === 'getUpdates') {
        if (body.offset !== undefined) state.updates = pending(body.offset);
        const offset = body.offset || 0;
        if (pending(offset).length || !body.timeout) return reply(res, pending(offset));
        const poller = {
          done: () => {
            clearTimeout(poller.timer);
            state.pollers = state.pollers.filter((p) => p !== poller);
            reply(res, pending(offset));
          }
        };
        poller.timer = setTimeout(poller.done, body.timeout * 1000);
        state.pollers.push(poller);
        return null;
      }
      return reply(res, true);
    });
    return null;
  });

  const push = (update) => {
    state.updates.push({ update_id: state.nextUpdate++, ...update });
    for (const poller of [...state.pollers]) poller.done();
  };
  const message = (text, { chat = CHAT, user = USER1, ageSeconds = 0, threadId, document, photo, caption, type = 'private' } = {}) => {
    const msgId = state.nextMessage++;
    const msg = {
      message_id: msgId,
      date: Math.floor(Date.now() / 1000) - ageSeconds,
      chat: { id: chat, type, first_name: 'Tester' },
      from: { id: user, is_bot: false, first_name: `User${user}` }
    };
    if (text !== undefined) msg.text = text;
    if (threadId !== undefined) {
      msg.message_thread_id = threadId;
      msg.is_topic_message = true;
    }
    if (document) msg.document = document;
    if (photo) msg.photo = photo;
    if (caption !== undefined) msg.caption = caption;
    push({ message: msg });
    return msgId;
  };
  const tap = (data, { user = USER1, messageId = 1, chat = CHAT } = {}) => push({
    callback_query: {
      id: `cq${state.nextUpdate}`,
      from: { id: user, is_bot: false, first_name: `User${user}` },
      message: { message_id: messageId, chat: { id: chat, type: 'private' } },
      data
    }
  });
  const registerFile = (fileId, filePath, content) => {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    state.files.set(fileId, { path: filePath, data });
    state.filesByPath.set(filePath, data);
    return data.length;
  };

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const api = {
        state,
        push,
        message,
        tap,
        registerFile,
        base: `http://127.0.0.1:${server.address().port}`,
        close: () => {
          for (const poller of [...state.pollers]) clearTimeout(poller.timer);
          server.close();
          if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        }
      };
      cleanups.push(() => api.close());
      resolve(api);
    });
  });
}

function runRemoteLockScript(env, script) {
  return JSON.parse(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8', cwd: ROOT, env }).trim());
}

test('remote-lock: RFC 6238 vectors, single-use codes, prev/next window, 5 failures block across restart, inactivity lock, per-user unlock', () => {
  const rfcSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.strictEqual(codeFor(rfcSecret, 1), '287082');
  assert.strictEqual(codeFor(rfcSecret, 37037036), '081804');
  assert.strictEqual(codeFor(rfcSecret, 37037037), '050471');
  assert.strictEqual(codeFor(rfcSecret, 41152263), '005924');
  assert.strictEqual(codeFor(rfcSecret, 66666666), '279037');
  assert.strictEqual(codeFor(rfcSecret, 666666666), '353130');

  const sandbox = makeTempDir('a2a-lock-');
  cleanups.push(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  const lockFile = path.join(sandbox, 'remote-lock.json');
  const settingsFile = path.join(sandbox, 'settings.json');
  const env = {
    ...process.env,
    A2A_HOME: sandbox,
    A2A_REMOTE_LOCK_FILE: lockFile,
    A2A_SETTINGS_FILE: settingsFile,
    A2A_TELEGRAM_UNLOCK_MINUTES: '1'
  };

  const part1 = runRemoteLockScript(env, `
    const lock = require('./src/remote-lock');
    const out = {};
    out.initial = lock.status();
    try { lock.confirm('123456'); } catch (e) { out.confirmBeforeSetup = e.code; }
    try { lock.unlock('u1', '123456'); } catch (e) { out.unlockBeforeSetup = e.code; }

    let fakeNow = 1700000100000;
    Date.now = () => fakeNow;
    const step = () => Math.floor(fakeNow / 1000 / 30);

    const { secret, url } = lock.setup();
    out.urlValid = url.startsWith('otpauth://totp/a2a-panel?secret=' + secret);
    try { lock.confirm('000000'); } catch (e) { out.badConfirm = e.code; }
    try { lock.confirm('abc'); } catch (e) { out.nonDigitConfirm = e.code; }

    out.confirmed = lock.confirm(lock.codeFor(secret, step() - 1));
    out.reuseConfirm = null;
    try { lock.unlock('u1', lock.codeFor(secret, step() - 1)); } catch (e) { out.reuseConfirm = e.code; }

    out.unlockCurrent = lock.unlock('u1', lock.codeFor(secret, step()));
    try { lock.unlock('u1', lock.codeFor(secret, step())); } catch (e) { out.reuseCurrent = e.code; }

    out.u1Unlocked = lock.isUnlocked('u1');
    out.u2Unlocked = lock.isUnlocked('u2');
    out.anyUnlocked = lock.anyUnlocked();

    out.unlockNext = lock.unlock('u2', lock.codeFor(secret, step() + 1));
    out.u2AfterUnlock = lock.isUnlocked('u2');

    fakeNow += 40000;
    out.u1Touched = lock.isUnlocked('u1', { touch: true });
    fakeNow += 40000;
    out.u1StillAfterTouch = lock.isUnlocked('u1');
    out.u2Expired = lock.isUnlocked('u2');
    fakeNow += 70000;
    out.u1Expired = lock.isUnlocked('u1');

    fakeNow += 120000;
    lock.unlock('u1', lock.codeFor(secret, step() - 1));
    lock.unlock('u2', lock.codeFor(secret, step()));
    lock.lock('u1');
    out.afterLockU1 = [lock.isUnlocked('u1'), lock.isUnlocked('u2')];
    lock.lock();
    out.afterLockAll = [lock.isUnlocked('u1'), lock.isUnlocked('u2')];

    fakeNow += 120000;
    try { lock.unlock('u1', lock.codeFor(secret, step() - 2)); } catch (e) { out.tooOldWindow = e.code; }
    try { lock.unlock('u1', lock.codeFor(secret, step() + 2)); } catch (e) { out.tooNewWindow = e.code; }

    out.secret = secret;
    console.log(JSON.stringify(out));
  `);

  assert.deepStrictEqual(part1.initial, { configured: false, unlocked: false, blockedUntil: null });
  assert.strictEqual(part1.confirmBeforeSetup, 409);
  assert.strictEqual(part1.unlockBeforeSetup, 409);
  assert.strictEqual(part1.urlValid, true);
  assert.strictEqual(part1.badConfirm, 400);
  assert.strictEqual(part1.nonDigitConfirm, 400);
  assert.deepStrictEqual(part1.confirmed, { configured: true });
  assert.strictEqual(part1.reuseConfirm, 403);
  assert.deepStrictEqual(part1.unlockCurrent, { minutes: 1 });
  assert.strictEqual(part1.reuseCurrent, 403);
  assert.strictEqual(part1.u1Unlocked, true);
  assert.strictEqual(part1.u2Unlocked, false);
  assert.strictEqual(part1.anyUnlocked, true);
  assert.strictEqual(part1.u2AfterUnlock, true);
  assert.strictEqual(part1.u1Touched, true);
  assert.strictEqual(part1.u1StillAfterTouch, true);
  assert.strictEqual(part1.u2Expired, false);
  assert.strictEqual(part1.u1Expired, false);
  assert.deepStrictEqual(part1.afterLockU1, [false, true]);
  assert.deepStrictEqual(part1.afterLockAll, [false, false]);
  assert.strictEqual(part1.tooOldWindow, 403);
  assert.strictEqual(part1.tooNewWindow, 403);
  if (!IS_WIN) assert.strictEqual(fs.statSync(lockFile).mode & 0o777, 0o600);

  const part2 = runRemoteLockScript(env, `
    const lock = require('./src/remote-lock');
    const fs = require('fs');
    const saved = JSON.parse(fs.readFileSync(process.env.A2A_REMOTE_LOCK_FILE, 'utf8'));
    saved.failures = 0;
    saved.blockedUntil = 0;
    fs.writeFileSync(process.env.A2A_REMOTE_LOCK_FILE, JSON.stringify(saved));
    const codes = [];
    for (let i = 0; i < 5; i++) {
      try {
        lock.unlock('u1', '999999');
      } catch (e) {
        codes.push({ code: e.code, msg: e.message });
      }
    }
    console.log(JSON.stringify({ codes, status: lock.status() }));
  `);
  assert.deepStrictEqual(part2.codes.map((c) => c.code), [403, 403, 403, 403, 429]);
  assert.match(part2.codes[4].msg, /15 minutes/);
  assert.ok(part2.status.blockedUntil);
  const blockedMs = Date.parse(part2.status.blockedUntil) - Date.now();
  assert.ok(blockedMs > 14 * 60 * 1000 && blockedMs <= 15 * 60 * 1000 + 2000);

  const part3 = runRemoteLockScript(env, `
    const lock = require('./src/remote-lock');
    const fs = require('fs');
    const step = Math.floor(Date.now() / 1000 / 30);
    let err = null;
    try {
      lock.unlock('u1', lock.codeFor(${JSON.stringify(part1.secret)}, step));
    } catch (e) {
      err = { code: e.code, msg: e.message };
    }
    const saved = JSON.parse(fs.readFileSync(process.env.A2A_REMOTE_LOCK_FILE, 'utf8'));
    saved.blockedUntil = 0;
    fs.writeFileSync(process.env.A2A_REMOTE_LOCK_FILE, JSON.stringify(saved));
    let secondBlock = null;
    for (let i = 0; i < 5; i++) {
      try { lock.unlock('u1', '888888'); } catch (e) { secondBlock = { code: e.code, msg: e.message }; }
    }
    const removed = lock.remove();
    console.log(JSON.stringify({ err, secondBlock, removed, afterRemove: lock.status() }));
  `);
  assert.strictEqual(part3.err.code, 429);
  assert.match(part3.err.msg, /Too many wrong codes/);
  assert.strictEqual(part3.secondBlock.code, 429);
  assert.match(part3.secondBlock.msg, /1 hour/);
  assert.deepStrictEqual(part3.removed, { configured: false });
  assert.strictEqual(part3.afterRemove.configured, false);
});

test('secret-filter hides private keys, API tokens, JWTs, bot tokens, URL logins and named secrets while keeping normal text', () => {
  const samples = [
    '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
    'sk-1234567890abcdef1234567890',
    'ghp_1234567890abcdefghij123456',
    'gho_1234567890abcdefghij123456',
    'github_pat_1234567890abcdefghij123456',
    'glpat-1234567890abcdef1234',
    'npm_1234567890abcdefghij123456',
    'xoxb-1234567890-abcdef',
    'AKIAIOSFODNN7EXAMPLE',
    'ASIAIOSFODNN7EXAMPLE',
    'AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGewQe',
    'ya29.a0AfH6SMBx1234567890abcdef',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    '123456789:AAHbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  ];
  for (const sample of samples) {
    const out = hideSecrets(`prefix ${sample} suffix`);
    assert.strictEqual(out, `prefix ${HIDDEN} suffix`);
  }
  assert.strictEqual(hideSecrets('prefix -----BEGIN OPENSSH PRIVATE KEY-----\ntruncated-without-end'), `prefix ${HIDDEN}`);

  assert.strictEqual(hideSecrets('https://alice:topsecret@example.com/repo.git'), `https://alice:${HIDDEN}@example.com/repo.git`);
  assert.strictEqual(hideSecrets('password=mysecret123'), `password=${HIDDEN}`);
  assert.strictEqual(hideSecrets('api_key: "abcdef123456"'), `api_key: "${HIDDEN}"`);
  assert.strictEqual(hideSecrets('private-key=xyz987654'), `private-key=${HIDDEN}`);
  assert.strictEqual(hideSecrets(`token=${HIDDEN}`), `token=${HIDDEN}`);
  assert.strictEqual(hideSecrets('Normal text in /tmp/project with 42 lines'), 'Normal text in /tmp/project with 42 lines');
  assert.strictEqual(hideSecrets(null), '');
});

test('Telegram terminal control: off/unconfigured refusal, lock/unlock, topics, fallback, screen, buttons, stranger, late messages, files, secrets, locked announcements', { skip: IS_WIN }, async () => {
  const fake = await startFakeTelegram();
  const root = makeTempDir('a2a-tgs-');
  const workspace = path.join(root, 'ws');
  const outsideDir = path.join(root, 'outside');
  const home = path.join(root, 'home');
  const binDir = path.join(root, 'bin');
  const sessionsDir = path.join(root, 'sessions');
  const tokenFile = path.join(root, 'token');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(workspace, 'report.txt'), 'REPORT_CONTENT_123');
  fs.mkdirSync(path.join(workspace, 'subdir'));
  fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'OUTSIDE_SECRET');
  fs.symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(workspace, 'escape-link.txt'));

  const port = await freePort();
  const env = {
    ...process.env,
    HOME: home,
    A2A_PORT: String(port),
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
    A2A_TELEGRAM_STATE_FILE: path.join(root, 'telegram-state.json'),
    A2A_TELEGRAM_INBOX_FILE: path.join(root, 'telegram-inbox.json'),
    A2A_TELEGRAM_SESSIONS_FILE: path.join(root, 'telegram-sessions.json'),
    A2A_UPDATE_CHECK: '0',
    A2A_TELEGRAM_API: fake.base,
    A2A_TELEGRAM_POLL_SECONDS: '1',
    A2A_TELEGRAM_EDIT_MS: '150',
    A2A_SESSION_QUIET_MS: '400',
    A2A_SESSION_START_MS: '1200',
    A2A_SESSION_IDLE_EXIT_MS: '30000',
    SHELL: '/bin/sh',
    CLAUDE_BIN: makeWrapper(binDir, 'claude'),
    CODEX_BIN: makeWrapper(binDir, 'codex'),
    AGY_BIN: makeWrapper(binDir, 'agy')
  };

  const proc = spawn(process.execPath, [SERVER_PATH], { env, stdio: 'ignore' });
  cleanups.push(async () => {
    await shutdownHostBySocket(path.join(sessionsDir, 'host.sock'));
    if (proc.exitCode === null && proc.signalCode === null) {
      try {
        proc.kill('SIGTERM');
      } catch (err) {}
      const deadline = Date.now() + 1500;
      while (Date.now() < deadline && proc.exitCode === null && proc.signalCode === null) await sleep(30);
      if (proc.exitCode === null && proc.signalCode === null) {
        try {
          proc.kill('SIGKILL');
        } catch (err) {}
      }
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => {
    try {
      return (await fetch(`${base}/health`)).ok;
    } catch (err) {
      return false;
    }
  }, 10000);

  const authed = () => ({ 'X-A2A-Token': TOKEN, 'Content-Type': 'application/json' });
  const putSettings = (values) => fetch(`${base}/api/settings`, { method: 'PUT', headers: authed(), body: JSON.stringify({ values }) });
  const tgStatus = async () => (await (await fetch(`${base}/api/telegram/status`)).json()).status;
  const sentAfter = (count, pattern, timeout = 12000) => waitFor(() => fake.state.sent.slice(count).find((m) => pattern.test(m.text)), timeout);
  const answerAfter = (count, pattern, timeout = 8000) => waitFor(() => fake.state.answers.slice(count).find((a) => pattern.test(a.text || '')), timeout);

  await putSettings({
    A2A_TELEGRAM_ENABLED: true,
    A2A_TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    A2A_TELEGRAM_CHAT_ID: String(CHAT),
    A2A_TELEGRAM_ALLOWED_USER_IDS: `${USER1},${USER2}`,
    A2A_TELEGRAM_TERMINALS: false,
    A2A_TELEGRAM_NOTIFY_SESSIONS: true,
    A2A_TELEGRAM_WORKSPACE: workspace
  });
  await waitFor(async () => (await tgStatus()).state === 'listening', 8000);

  let before = fake.state.sent.length;
  fake.message('/sessions');
  await sentAfter(before, /don't know \/sessions/);
  let ansBefore = fake.state.answers.length;
  fake.tap('sk:s_123456:enter');
  await answerAfter(ansBefore, /Terminal control is off/);

  await putSettings({ A2A_TELEGRAM_TERMINALS: true });
  await sleep(200);
  before = fake.state.sent.length;
  fake.message('/new shell sh1');
  await sentAfter(before, /don't know \/new/);

  const setup = await (await fetch(`${base}/api/remote-lock/setup`, { method: 'POST', headers: authed(), body: '{}' })).json();
  const baseStep = Math.floor(Date.now() / 1000 / 30);
  const confirmed = await fetch(`${base}/api/remote-lock/confirm`, {
    method: 'POST',
    headers: authed(),
    body: JSON.stringify({ code: codeFor(setup.secret, baseStep - 1) })
  });
  assert.strictEqual(confirmed.status, 200);

  await waitFor(() => fake.state.calls.some((c) => c.method === 'setMySettings' && c.body.has_topics_enabled === true), 8000);
  await waitFor(() => fake.state.calls.some((c) => c.method === 'setMyCommands' && c.body.commands.some((cmd) => cmd.command === 'sessions')), 8000);

  before = fake.state.sent.length;
  fake.message('/sessions');
  await sentAfter(before, /No sessions yet/);

  before = fake.state.sent.length;
  fake.message(`/new claude api ${workspace}`);
  await sentAfter(before, /Terminal control is locked/);

  ansBefore = fake.state.answers.length;
  fake.tap('sk:s_123456:enter');
  await answerAfter(ansBefore, /Locked/);

  const delBefore = fake.state.deleted.length;
  before = fake.state.sent.length;
  const badUnlockMsg = fake.message('/unlock 000000');
  await sentAfter(before, /wrong or was already used/);
  await waitFor(() => fake.state.deleted.slice(delBefore).some((d) => d.message_id === badUnlockMsg), 5000);

  before = fake.state.sent.length;
  const goodUnlockMsg = fake.message(`/unlock ${codeFor(setup.secret, baseStep)}`);
  await sentAfter(before, /Terminal control is open/);
  await waitFor(() => fake.state.deleted.some((d) => d.message_id === goodUnlockMsg), 5000);

  const ignoredBefore = (await tgStatus()).ignored;
  fake.message('/sessions', { user: STRANGER });
  fake.tap('ss:s_123456', { user: STRANGER });
  await waitFor(async () => (await tgStatus()).ignored >= ignoredBefore + 2, 5000);

  before = fake.state.sent.length;
  fake.message(`/new claude api ${workspace}`, { user: USER2 });
  await sentAfter(before, /Terminal control is locked/);

  before = fake.state.sent.length;
  fake.message(`/new claude api ${workspace}`);
  const startedMsg = await sentAfter(before, /<b>api<\/b> started/);
  assert.ok(startedMsg.message_thread_id);
  const topicId = startedMsg.message_thread_id;
  assert.ok(fake.state.topics.some((t) => t.message_thread_id === topicId));

  await sleep(1000);
  before = fake.state.sent.length;
  fake.message('RULE: secret', { threadId: topicId });
  const doneHead = await sentAfter(before, /✅ <b>api<\/b>/);
  assert.strictEqual(doneHead.message_thread_id, topicId);
  const doneAns = await sentAfter(before, new RegExp(HIDDEN));
  assert.strictEqual(doneAns.message_thread_id, topicId);
  assert.ok(!doneAns.text.includes('sk-1234567890abcdef'));
  const sessList = await (await fetch(`${base}/api/sessions`, { headers: authed() })).json();
  const apiSess = sessList.sessions.find((s) => s.name === 'api');
  assert.ok(apiSess);

  before = fake.state.sent.length;
  fake.message('/screen', { threadId: topicId });
  const screenMsg = await sentAfter(before, /<pre>/);
  assert.strictEqual(screenMsg.message_thread_id, topicId);
  assert.ok(screenMsg.text.includes(HIDDEN));
  assert.ok(!screenMsg.text.includes('sk-1234567890abcdef'));
  assert.ok(screenMsg.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === `sk:${apiSess.id}:enter`));

  const editsBefore = fake.state.editedTexts.length;
  fake.message('RULE: permission Bash', { threadId: topicId });
  await sentAfter(before, /🙋 <b>api<\/b>[\s\S]*Bash/);
  await waitFor(() => fake.state.editedTexts.slice(editsBefore).some((e) => e.message_id === screenMsg.message_id && e.text.includes('Allow Bash?')), 8000);

  before = fake.state.sent.length;
  fake.message('free text during choice', { threadId: topicId });
  await sentAfter(before, /choice|question|waiting/i);

  ansBefore = fake.state.answers.length;
  fake.tap(`sk:${apiSess.id}:bogus`, { messageId: screenMsg.message_id });
  await answerAfter(ansBefore, /Unknown key/);

  ansBefore = fake.state.answers.length;
  fake.tap(`sk:${apiSess.id}:y`, { messageId: 999999 });
  await answerAfter(ansBefore, /screen was old/);

  ansBefore = fake.state.answers.length;
  fake.tap(`ss:${apiSess.id}`, { messageId: screenMsg.message_id });
  await waitFor(() => fake.state.answers.length > ansBefore, 5000);

  before = fake.state.sent.length;
  fake.tap(`sk:${apiSess.id}:y`, { messageId: screenMsg.message_id });
  await sentAfter(before, /Approved Bash/);

  before = fake.state.sent.length;
  fake.message('/sessions');
  await sentAfter(before, /<b>Sessions<\/b>[\s\S]*<b>api<\/b>/);

  before = fake.state.sent.length;
  fake.message('late message text', { threadId: topicId, ageSeconds: 180 });
  await sentAfter(before, /arrived late/);

  const docsBefore = fake.state.documents.length;
  fake.message('/get report.txt', { threadId: topicId });
  await waitFor(() => fake.state.documents.length > docsBefore, 8000);
  const uploaded = fake.state.documents[docsBefore];
  assert.strictEqual(uploaded.file.filename, 'report.txt');
  assert.strictEqual(uploaded.file.data.toString('utf8'), 'REPORT_CONTENT_123');
  assert.strictEqual(Number(uploaded.fields.message_thread_id), topicId);

  before = fake.state.sent.length;
  fake.message('/get ../outside/secret.txt', { threadId: topicId });
  await sentAfter(before, /outside the session folder/);

  before = fake.state.sent.length;
  fake.message('/get escape-link.txt', { threadId: topicId });
  await sentAfter(before, /outside the session folder/);

  before = fake.state.sent.length;
  fake.message('/get missing.txt', { threadId: topicId });
  await sentAfter(before, /does not exist/);

  before = fake.state.sent.length;
  fake.message('/get subdir', { threadId: topicId });
  await sentAfter(before, /folder, not a file/);

  before = fake.state.sent.length;
  fake.message('/get', { threadId: topicId });
  await sentAfter(before, /Send \/get and a file name/);

  const sz1 = fake.registerFile('f1', 'docs/f1.txt', 'FIRST_CONTENT');
  before = fake.state.sent.length;
  fake.message(undefined, { threadId: topicId, document: { file_id: 'f1', file_name: 'notes.txt', file_size: sz1 } });
  await sentAfter(before, /Saved as <code>notes\.txt<\/code>/);
  assert.strictEqual(fs.readFileSync(path.join(workspace, 'notes.txt'), 'utf8'), 'FIRST_CONTENT');
  assert.strictEqual(fs.statSync(path.join(workspace, 'notes.txt')).mode & 0o777, 0o600);

  const sz2 = fake.registerFile('f2', 'docs/f2.txt', 'SECOND_CONTENT');
  before = fake.state.sent.length;
  fake.message(undefined, { threadId: topicId, document: { file_id: 'f2', file_name: 'notes.txt', file_size: sz2 } });
  await sentAfter(before, /Saved as <code>notes-1\.txt<\/code>/);
  assert.strictEqual(fs.readFileSync(path.join(workspace, 'notes.txt'), 'utf8'), 'FIRST_CONTENT');
  assert.strictEqual(fs.readFileSync(path.join(workspace, 'notes-1.txt'), 'utf8'), 'SECOND_CONTENT');

  const sz3 = fake.registerFile('f3', 'docs/f3.txt', 'PATH_STRIP_CONTENT');
  before = fake.state.sent.length;
  fake.message(undefined, { threadId: topicId, document: { file_id: 'f3', file_name: '../../evil/dir/payload.txt', file_size: sz3 }, caption: 'inspect this' });
  await sentAfter(before, /Saved as <code>payload\.txt<\/code> and sent your text/);
  assert.strictEqual(fs.readFileSync(path.join(workspace, 'payload.txt'), 'utf8'), 'PATH_STRIP_CONTENT');
  assert.strictEqual(fs.existsSync(path.join(root, 'evil')), false);

  const szPhoto = fake.registerFile('p1', 'photos/p1.jpg', Buffer.from([0xff, 0xd8, 0xff]));
  before = fake.state.sent.length;
  const photoMsgId = fake.message(undefined, { threadId: topicId, photo: [{ file_id: 'p1', file_size: szPhoto }] });
  await sentAfter(before, new RegExp(`photo-${photoMsgId}\\.jpg`));

  before = fake.state.sent.length;
  fake.message(undefined, { threadId: topicId, document: { file_id: 'big', file_name: 'big.bin', file_size: 25 * 1024 * 1024 } });
  await sentAfter(before, /larger than 20 MB/);

  before = fake.state.sent.length;
  fake.message('/end@some_other_bot api');
  fake.message('/screen', { threadId: topicId });
  await sentAfter(before, /<pre>/);
  assert.ok(!fake.state.sent.slice(before).some((m) => /Stopped/.test(m.text)));

  before = fake.state.sent.length;
  fake.message('/lock');
  await sentAfter(before, /Terminal control is locked/);

  before = fake.state.sent.length;
  await fetch(`${base}/api/sessions/${apiSess.id}/send`, { method: 'POST', headers: authed(), body: JSON.stringify({ text: 'LOCKED_SECRET_ANSWER_XYZ' }) });
  const lockedAnnounce = await sentAfter(before, /✅ <b>api<\/b>[\s\S]*\/unlock shows more/);
  assert.ok(!lockedAnnounce.text.includes('LOCKED_SECRET_ANSWER_XYZ'));
  await sleep(250);
  assert.ok(!fake.state.sent.slice(before).some((m) => m.text.includes('LOCKED_SECRET_ANSWER_XYZ')));

  before = fake.state.sent.length;
  fake.message(`/unlock ${codeFor(setup.secret, baseStep + 1)}`);
  await sentAfter(before, /Terminal control is open/);

  before = fake.state.sent.length;
  fake.tap(`sx:${apiSess.id}`, { messageId: screenMsg.message_id });
  const confirmStop = await sentAfter(before, /Stop <b>api<\/b>\?/);
  assert.strictEqual(confirmStop.reply_markup.inline_keyboard[0][0].callback_data, `sz:${apiSess.id}`);
  ansBefore = fake.state.answers.length;
  fake.tap(`sz:${apiSess.id}`, { messageId: confirmStop.message_id });
  await answerAfter(ansBefore, /Stopping/);
  await waitFor(async () => {
    const l = await (await fetch(`${base}/api/sessions`, { headers: authed() })).json();
    return l.sessions.find((s) => s.id === apiSess.id).state === 'stopped';
  }, 8000);

  before = fake.state.sent.length;
  fake.message('/resume api');
  await sentAfter(before, /<b>api<\/b> continues/);
  await waitFor(async () => {
    const l = await (await fetch(`${base}/api/sessions`, { headers: authed() })).json();
    return l.sessions.find((s) => s.id === apiSess.id).state === 'idle';
  }, 8000);

  fake.state.deletedThreads.add(topicId);
  before = fake.state.sent.length;
  fake.message('/end api');
  const fallbackEnd = await sentAfter(before, /Stopped <b>api<\/b>/);
  assert.strictEqual(fallbackEnd.message_thread_id, undefined);

  before = fake.state.sent.length;
  fake.message('/use api');
  await sentAfter(before, /Your messages now go to <b>api<\/b>/);
  before = fake.state.sent.length;
  fake.message('typing into stopped');
  await sentAfter(before, /is stopped/);

  before = fake.state.sent.length;
  fake.message('/use nonexistent-sess');
  await sentAfter(before, /no session/);

  await fetch(`${base}/api/sessions/${apiSess.id}`, { method: 'DELETE', headers: authed() });
  before = fake.state.sent.length;
  fake.message('deleted session text');
  await sentAfter(before, /does not exist anymore/);

  fake.state.failTopics = true;
  before = fake.state.sent.length;
  fake.message(`/new shell notopic ${workspace}`);
  const noTopicStarted = await sentAfter(before, /Your messages now go to it/);
  assert.strictEqual(noTopicStarted.message_thread_id, undefined);

  before = fake.state.sent.length;
  fake.message('echo NOTOPIC_LINE');
  await sentAfter(before, /NOTOPIC_LINE/);

  before = fake.state.sent.length;
  fake.message('/use notopic');
  await sentAfter(before, /Your messages now go to <b>notopic<\/b>/);

  before = fake.state.sent.length;
  fake.message('/use off');
  await sentAfter(before, /team leader again/);

  before = fake.state.sent.length;
  fake.message('hello team leader');
  await sentAfter(before, /Saved for your team leader/);
});
