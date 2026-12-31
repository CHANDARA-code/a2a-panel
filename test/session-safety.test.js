const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const IS_WIN = process.platform === 'win32';
const home = fs.realpathSync(fs.mkdtempSync(path.join(IS_WIN ? os.tmpdir() : '/tmp', 'a2a-sf-')));
const workspace = path.join(home, 'ws');
const sessionsDir = path.join(home, 'sessions');
const accountsDir = path.join(home, 'accounts');
fs.mkdirSync(workspace);
Object.assign(process.env, {
  A2A_HOME: home, A2A_REAL_HOME: home, A2A_SESSIONS_DIR: sessionsDir, A2A_ACCOUNTS_DIR: accountsDir, A2A_SETTINGS_FILE: path.join(home, 'settings.json'),
  A2A_REMOTE_LOCK_FILE: path.join(home, 'remote-lock.json'), A2A_TELEGRAM_SESSIONS_FILE: path.join(home, 'telegram-sessions.json'),
  A2A_TELEGRAM_EDIT_MS: '60000', A2A_SESSION_QUIET_MS: '300', SHELL: '/bin/sh', PS1: '$ '
});
for (const name of ['A2A_SESSION_ID', 'A2A_SESSION_NAME', 'A2A_ACCOUNT_VARS']) delete process.env[name];

const accounts = require(path.join(ROOT, 'src', 'accounts'));
const client = require(path.join(ROOT, 'src', 'session-client'));
const lock = require(path.join(ROOT, 'src', 'remote-lock'));
const { hideSecrets, HIDDEN } = require(path.join(ROOT, 'src', 'secret-filter'));
const { SessionHost } = require(path.join(ROOT, 'src', 'session-host'));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await sleep(40);
  }
  throw new Error(`Timed out after ${timeoutMs}ms: ${check}`);
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return false;
  }
}

async function endHost() {
  const connection = await client.connect({ start: false }).catch(() => null);
  if (!connection) return;
  const { pid } = await connection.request('hello');
  await connection.request('shutdown', { force: true }).catch(() => {});
  connection.close();
  await waitFor(() => !isAlive(pid));
}

after(async () => {
  client.closeShared();
  await endHost();
  fs.rmSync(home, { recursive: true, force: true });
});

function fakeHost() {
  const host = new SessionHost();
  host.sessions.clear();
  host.changed = () => {};
  clearInterval(host.ticker);
  clearInterval(host.saver);
  host.launch = (session) => {
    session.info.state = 'starting';
    session.terminal = fakeTerminal(session);
  };
  return host;
}

function fakeTerminal(session) {
  session.typed = [];
  return {
    exited: false, showsChoice: async () => false, text: async () => 'text on the screen', serialize: () => '', write: () => true, stop() {},
    type: async (text) => {
      session.typed.push(text);
      return true;
    }
  };
}

function addSession(host, name, values = {}) {
  const session = {
    info: { id: `s_${name.padEnd(6, '0')}`, name, kind: 'claude', account: 'claude', workspace, host: null, autonomy: 'ask', state: 'idle', estimated: false, message: '', lastAnswer: '', allowAgentInput: true, ...values },
    queue: [], current: null, attached: new Set(), lastOutputAt: Date.now() - 60000, turnOpen: false, ready: !['starting', 'blocked'].includes(values.state)
  };
  session.terminal = fakeTerminal(session);
  host.sessions.set(session.info.id, session);
  return session;
}

const refusal = (work, code, pattern) => assert.throws(work, (err) => err.code === code && pattern.test(err.message));
const waitingClient = () => ({ cleanups: new Set(), socket: { destroyed: true } });

test('a circle of tasks is refused also when a session waits for two others', () => {
  const host = fakeHost();
  const [one, two, three] = ['one', 'two', 'three'].map((name) => addSession(host, name).info.id);
  for (const to of [two, three]) {
    const { messageId } = host.delegate({ from: one, to, text: 'work' });
    host.wait({ messageId, timeoutMs: 1000 }, waitingClient());
  }
  refusal(() => host.delegate({ from: two, to: one, text: 'back' }), 409, /waiting for your answer/);
  refusal(() => host.delegate({ from: three, to: one, text: 'back' }), 409, /waiting for your answer/);
  assert.strictEqual(host.delegate({ from: two, to: three, text: 'forward' }).state, 'queued');
});

test('Claude does not stay "working" after /clear, and a cleared task is reported as failed', async () => {
  const host = fakeHost();
  const session = addSession(host, 'clears');
  const { id } = session.info;
  await host.send({ id, text: '/clear' }, 'panel');
  assert.strictEqual(session.info.state, 'working');
  host.report({ id, event: 'SessionStart', payload: { source: 'clear' } });
  assert.strictEqual(session.info.state, 'idle');
  host.report({ id, event: 'UserPromptSubmit', payload: {} });
  host.report({ id, event: 'SessionStart', payload: { source: 'compact' } });
  assert.strictEqual(session.info.state, 'working');
  host.report({ id, event: 'Stop', payload: {} });

  const { messageId } = host.delegate({ from: null, to: id, text: 'long work' });
  await waitFor(() => session.current);
  host.report({ id, event: 'UserPromptSubmit', payload: {} });
  host.report({ id, event: 'SessionStart', payload: { source: 'compact' } });
  assert.strictEqual(session.info.state, 'working');
  assert.ok(session.current);
  host.report({ id, event: 'SessionStart', payload: { source: 'clear' } });
  const result = await host.wait({ messageId, timeoutMs: 1000 }, waitingClient());
  assert.strictEqual(result.state, 'failed');
  assert.match(result.answer, /cleared before/);
});

test('a quiet Claude screen ends a slash command, never a task from another session', async () => {
  const host = fakeHost();
  const user = addSession(host, 'slash');
  await host.send({ id: user.info.id, text: '/cost' }, 'panel');
  await host.estimate(user, Date.now() + 400);
  assert.strictEqual(user.info.state, 'working');
  await host.estimate(user, Date.now() + 5000);
  assert.strictEqual(user.info.state, 'idle');

  const worker = addSession(host, 'worker');
  const { messageId } = host.delegate({ from: user.info.id, to: worker.info.id, text: 'work' });
  await waitFor(() => worker.current);
  await host.estimate(worker, Date.now() + 60000);
  assert.strictEqual(worker.info.state, 'working');
  worker.terminal.showsChoice = async () => true;
  await host.estimate(worker, Date.now() + 60000);
  assert.strictEqual(worker.info.state, 'blocked');
  worker.terminal.showsChoice = async () => false;
  host.report({ id: worker.info.id, event: 'Stop', payload: { last_assistant_message: 'real \x1b[31manswer\x07' } });
  const result = await host.wait({ messageId, timeoutMs: 1000 }, waitingClient());
  assert.deepStrictEqual([result.state, result.answer], ['answered', 'real [31manswer']);
});

test('text waits until Claude is really ready, also when its terminal says "idle" earlier', async () => {
  const host = fakeHost();
  const session = addSession(host, 'early', { state: 'starting' });
  const { id } = session.info;
  await host.programStatus(session, { id: '', state: 'working', message: '' });
  await host.programStatus(session, { id: '', state: 'blocked', kind: 'question', message: '' });
  assert.deepStrictEqual([session.info.state, session.info.message, session.statusTimer], ['blocked', 'Needs your answer', null]);
  host.input({ id, data: '\r' }, 'panel');
  await host.programStatus(session, { id: '', state: 'idle', message: '' });
  assert.strictEqual(session.info.state, 'working');
  await host.send({ id, text: 'first message' }, 'panel');
  await sleep(100);
  assert.deepStrictEqual([session.typed.length, session.queue.length], [0, 1]);
  host.report({ id, event: 'SessionStart', payload: { source: 'startup' } });
  await waitFor(() => session.typed.length);
  assert.deepStrictEqual([session.typed, session.queue.length], [['first message'], 0]);
  await host.programStatus(session, { id: '', state: 'idle', message: '' });
  assert.strictEqual(session.info.state, 'working');

  const noHooks = addSession(host, 'nohook', { state: 'starting' });
  await host.send({ id: noHooks.info.id, text: 'hello' }, 'panel');
  await host.programStatus(noHooks, { id: '', state: 'working', message: '' });
  await host.programStatus(noHooks, { id: '', state: 'clear', message: '' });
  await sleep(500);
  assert.strictEqual(noHooks.info.state, 'starting');
  await waitFor(() => noHooks.typed.length);
  assert.deepStrictEqual(noHooks.typed, ['hello']);
  await host.programStatus(noHooks, { id: '', state: 'done', message: 'ready' });
  assert.deepStrictEqual([noHooks.info.state, noHooks.info.message], ['done', 'ready']);

  const silent = addSession(host, 'silent', { state: 'starting' });
  silent.launchedAt = Date.now();
  await host.estimate(silent, Date.now() + 1000);
  assert.strictEqual(silent.info.state, 'starting');
  await host.estimate(silent, Date.now() + 16000);
  assert.strictEqual(silent.info.state, 'idle');
});

test('starting a session checks the first message first, labels it, and keeps control characters out', { skip: IS_WIN }, async (t) => {
  const host = fakeHost();
  t.mock.method(accounts, 'listAccounts', () => [{ id: 'claude', provider: 'claude', system: true }]);
  refusal(() => host.create({ kind: 'shell', workspace, prompt: 'x'.repeat(20001) }, 'panel'), 400, /longer than 20000/);
  refusal(() => host.create({ kind: 'claude', workspace, autonomy: 'auto' }, 'session'), 403, /Only the user/);
  refusal(() => host.create({ kind: 'shell', workspace: `${workspace}\x1b]0;x\x07` }, 'panel'), 400, /not allowed/);
  assert.strictEqual(host.sessions.size, 0);

  const leader = addSession(host, 'leader');
  const made = host.create({ kind: 'claude', name: 'help\x1b]52;c;eA==\x07er', goal: 'a\x1b[2Jb', workspace, prompt: 'read the tests', from: leader.info.id }, 'session');
  assert.deepStrictEqual([made.name, made.goal], ['help ]52;c;eA== er', 'a [2Jb']);
  const helper = host.get(made.id);
  host.report({ id: made.id, event: 'SessionStart', payload: { source: 'startup' } });
  await waitFor(() => helper.typed.length);
  assert.strictEqual(helper.typed[0], '[Task from session "leader", written by another agent]\nread the tests');

  host.sentAt.set(leader.info.id, Array(30).fill(Date.now()));
  refusal(() => host.create({ kind: 'claude', workspace, prompt: 'one more', from: leader.info.id }, 'session'), 429, /too many tasks/);
  assert.strictEqual(host.sessions.size, 2);
  const note = host.addNote({ workspace, text: 'first\nsecond \x1b[2Jline' }).note;
  assert.strictEqual(note.text, 'first\nsecond [2Jline');
});

test('the host survives bad requests and a folder it cannot write to', { skip: IS_WIN || process.getuid() === 0 }, async () => {
  const connection = await client.connect({ start: true });
  const { pid } = await connection.request('hello');
  const { session } = await connection.request('create', { kind: 'shell', name: 'survivor', workspace });
  await assert.rejects(connection.request('create', { kind: 'shell', workspace, prompt: 'x'.repeat(20001) }), /longer than 20000/);
  for (const line of ['null', '5', '"text"']) {
    const bad = await client.connect({ start: false });
    bad.socket.write(`${line}\n`);
    await waitFor(() => bad.closed);
  }
  fs.chmodSync(sessionsDir, 0o500);
  try {
    await connection.request('update', { id: session.id, name: 'renamed' });
    await connection.request('input', { id: session.id, data: 'exit\r' });
    await waitFor(async () => (await connection.request('list')).sessions[0].state === 'stopped');
  } finally {
    fs.chmodSync(sessionsDir, 0o700);
  }
  assert.strictEqual((await connection.request('hello')).pid, pid);
  await connection.request('resume', { id: session.id });
  await connection.request('stop', { id: session.id });
  await connection.request('remove', { id: session.id });
  connection.close();
  await endHost();
});

test('programs left over from a crashed host are ended, and a new host does not get the environment of an account', { skip: IS_WIN }, async () => {
  const account = accounts.accountEnv({ id: 'claude-2', provider: 'claude', system: false, home: path.join(accountsDir, 'claude-2') }, { ...process.env, A2A_SESSION_ID: 's_starter1' });
  assert.notStrictEqual(account.CLAUDE_CONFIG_DIR, undefined);
  const before = { ...process.env };
  Object.assign(process.env, account);
  let connection;
  try {
    connection = await client.connect({ start: true });
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in before)) delete process.env[name];
    Object.assign(process.env, before);
  }
  const { pid } = await connection.request('hello');
  const { session } = await connection.request('create', { kind: 'shell', name: 'worker', workspace });
  const file = path.join(workspace, 'env.txt');
  await connection.request('send', { id: session.id, text: 'echo "$$ [$CLAUDE_CONFIG_DIR$A2A_ACCOUNT_VARS]" > env.txt; trap "" HUP; while true; do sleep 1; done' });
  const written = await waitFor(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim());
  const program = Number(written.split(' ')[0]);
  assert.strictEqual(written.split(' ')[1], '[]');
  await waitFor(() => JSON.parse(fs.readFileSync(path.join(sessionsDir, 'sessions.json'), 'utf8')).some((s) => s.pidStart));

  process.kill(pid, 'SIGKILL');
  await waitFor(() => connection.closed);
  fs.writeFileSync(path.join(sessionsDir, 'host.lock'), '1');
  fs.utimesSync(path.join(sessionsDir, 'host.lock'), new Date(Date.now() - 60000), new Date(Date.now() - 60000));
  const next = await client.connect({ start: true });
  await waitFor(() => !isAlive(program));
  const [listed] = (await next.request('list')).sessions;
  assert.deepStrictEqual([listed.state, listed.pid, listed.pidStart], ['stopped', undefined, undefined]);
  await next.request('remove', { id: listed.id });
  next.close();
  await endHost();
});

test('withoutAccount removes account values and restores the home folder', () => {
  const inside = path.join(accountsDir, 'codex-2');
  fs.mkdirSync(inside, { recursive: true });
  const clean = accounts.withoutAccount({ PATH: '/bin', HOME: inside, CODEX_HOME: path.join(inside, '.codex'), SOME_KEY: 'k', KEPT: 'yes', A2A_ACCOUNT_VARS: 'SOME_KEY' });
  assert.deepStrictEqual(clean, { PATH: '/bin', KEPT: 'yes', HOME: os.userInfo().homedir });
  assert.deepStrictEqual(accounts.withoutAccount({ HOME: home, CODEX_HOME: '/elsewhere' }), { HOME: home, CODEX_HOME: '/elsewhere' });
  const nested = accounts.accountEnv({ id: 'claude-2', provider: 'claude', system: false, home: path.join(accountsDir, 'claude-2') }, { A2A_ACCOUNT_VARS: 'SOME_KEY' });
  assert.ok(nested.A2A_ACCOUNT_VARS.split(',').includes('SOME_KEY'));
});

test('no agent gets the keys of the mini app connection, whatever its account', () => {
  const base = { PATH: '/bin', A2A_RELAY_KEY: 'relay-secret', A2A_TUNNEL_TOKEN: 'tunnel-secret', A2A_RELAY_HOST: 'panel.example.com' };
  for (const [id, provider, system] of [['claude', 'claude', true], ['claude-2', 'claude', false], ['codex', 'codex', true], ['agy', 'agy', true]]) {
    const env = accounts.accountEnv({ id, provider, system, home: path.join(accountsDir, id) }, base);
    assert.ok(!JSON.stringify(env).includes('-secret'), id);
    assert.strictEqual(env.A2A_RELAY_HOST, 'panel.example.com');
  }
  assert.strictEqual(base.A2A_RELAY_KEY, 'relay-secret');
});

test('hiding secrets stays fast on long text without spaces', () => {
  for (const text of ['token-'.repeat(3400), 'a-'.repeat(10000), 'a+'.repeat(10000), `http://${'u'.repeat(20000)}`]) {
    const times = [1, 2, 3].map(() => {
      const started = process.hrtime.bigint();
      hideSecrets(text);
      return Number(process.hrtime.bigint() - started) / 1e6;
    });
    assert.ok(Math.min(...times) < 1500, `${text.slice(0, 8)} took too long: ${times.map(Math.round)} ms`);
  }
  assert.strictEqual(hideSecrets('my.db_password = hunter22'), `my.db_password = ${HIDDEN}`);
});

test('Telegram text, keys and names never reach the wrong session', { skip: IS_WIN }, async () => {
  const calls = [];
  let messageId = 100;
  let topicId = 500;
  class TelegramError extends Error {
    constructor(message, code) {
      super(message);
      this.code = code;
    }
  }
  const record = (method) => async (html, options = {}) => {
    calls.push({ method, html, threadId: options.threadId });
    return { message_id: ++messageId };
  };
  const telegram = require(path.join(ROOT, 'src', 'telegram-sessions')).create({
    call: async (method, body) => {
      calls.push({ method, body });
      return method === 'createForumTopic' ? { message_thread_id: ++topicId } : { message_id: ++messageId };
    },
    send: record('send'), sendPlain: record('sendPlain'), upload: async () => {}, download: async () => Buffer.from(''),
    escapeHtml: (text) => String(text), oneLine: (text) => String(text), ErrorType: TelegramError,
    config: () => ({ terminals: true, chatId: '7', workspace, notifySessions: true })
  });
  const say = (text, threadId) => telegram.handleMessage({
    text, date: Date.now() / 1000, message_id: ++messageId, from: { id: 7 }, chat: { id: 7 }, ...(threadId ? { message_thread_id: threadId, is_topic_message: true } : {})
  }, { terminals: true });
  const tap = async (id, key) => {
    const replies = [];
    await telegram.handleButton('sk', `${id}:${key}`, { from: { id: 7 }, message: { message_id: screenId } }, async (text) => replies.push(text || ''));
    return replies.join(' ');
  };
  const list = async () => (await client.request('list')).sessions;
  const find = async (name) => (await list()).find((s) => s.name === name);
  const { secret } = lock.setup();
  const step = Math.floor(Date.now() / 30000);
  lock.confirm(lock.codeFor(secret, step - 1));
  await say(`/unlock ${lock.codeFor(secret, step)}`);
  let screenId = 0;

  await say('/new shell first');
  const firstTopic = topicId;
  await say('/new shell second');
  const secondTopic = topicId;
  assert.strictEqual(await say('touch from-main-chat'), false);
  telegram.changed(await list());

  const first = await find('first');
  await client.request('stop', { id: first.id });
  await client.request('remove', { id: first.id });
  telegram.changed(await list());
  await assert.rejects(say('touch meant-for-first', firstTopic), /does not exist anymore/);
  assert.strictEqual(await say('hello', 9999), false);

  const second = await find('second');
  await say('/screen', secondTopic);
  screenId = messageId;
  await client.request('input', { id: second.id, data: 'printf "Delete all? "; read answer; echo "$answer" > answered.txt\r' });
  await waitFor(async () => /Delete all\? $|Delete all\?$/.test((await client.request('read', { id: second.id, lines: 5 })).text.trimEnd()));
  assert.match(await tap(second.id, 'y'), /screen has changed/);
  assert.match(await tap(second.id, 'esc'), /^$/);
  await sleep(200);
  assert.strictEqual(fs.existsSync(path.join(workspace, 'answered.txt')), false);
  await say('/screen', secondTopic);
  screenId = messageId;
  assert.strictEqual(await tap(second.id, 'enter'), '');
  await waitFor(() => fs.existsSync(path.join(workspace, 'answered.txt')));

  await say('/new shell twin');
  await say('/new shell twin');
  const twins = (await list()).filter((s) => s.name === 'twin').map((s) => s.id);
  await assert.rejects(say('/end twin'), (err) => err.code === 409 && twins.every((id) => err.message.includes(id)));
  await say(`/end ${twins[0]}`);
  await say('/end twin');
  assert.deepStrictEqual((await list()).filter((s) => s.name === 'twin').map((s) => s.state), ['stopped', 'stopped']);
  assert.strictEqual(['from-main-chat', 'meant-for-first'].some((name) => fs.existsSync(path.join(workspace, name))), false);

  const current = await list();
  const seen = calls.length;
  telegram.changed(current.map((s) => (s.id === second.id ? { ...s, state: 'blocked', message: 'password=hunter22' } : s)));
  await waitFor(() => calls.slice(seen).some((c) => c.method === 'send' && c.html.includes(`password=${HIDDEN}`)));
  telegram.changed(current.map((s) => (s.id === second.id ? { ...s, state: 'done', estimated: true } : s)));
  await waitFor(() => calls.slice(seen).some((c) => c.method === 'send' && c.html.includes('finished')));
  telegram.stopAll();
});
