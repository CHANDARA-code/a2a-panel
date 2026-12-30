const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-approvals-test-'));
const workspace = path.join(sandbox, 'project');
fs.mkdirSync(workspace);
process.env.A2A_HOME = sandbox;
process.env.A2A_LOGS_DIR = path.join(sandbox, 'logs');
process.env.A2A_TEAMS_DIR = path.join(sandbox, 'teams');
process.env.A2A_ACCOUNTS_DIR = path.join(sandbox, 'accounts');
for (const name of Object.keys(process.env)) if (/^A2A_(TELEGRAM|MINIAPP|TUNNEL|APPROVAL)/.test(name)) delete process.env[name];

const BOT_TOKEN = '123456789:AAH' + 'b'.repeat(32);
const settings = require('../src/settings');
const auth = require('../src/miniapp-auth');
const approvals = require('../src/approvals');
const actions = require('../src/remote-actions');
const teams = require('../src/teams');

const APPROVALS_FILE = path.join(sandbox, 'approvals.json');
const AUDIT_FILE = path.join(sandbox, 'session-audit.jsonl');
const started = [];
let running = [];

const seconds = () => Math.floor(Date.now() / 1000);

function launchData(user = { id: 7770001, first_name: 'Tester' }, { token = BOT_TOKEN, signedAt = seconds(), extra = {}, change } = {}) {
  const fields = { auth_date: String(signedAt), query_id: 'AAE1', signature: 'c2lnbmF0dXJl', ...extra, ...(user === null ? {} : { user: JSON.stringify(user) }) };
  const text = Object.keys(fields).sort().map((name) => `${name}=${fields[name]}`).join('\n');
  const key = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  const hash = crypto.createHmac('sha256', key).update(text).digest('hex');
  return new URLSearchParams({ ...fields, ...change, hash }).toString();
}

const refusedWith = (code, status) => (err) => {
  assert.strictEqual(err.code, code, err.message);
  if (status) assert.strictEqual(err.status, status);
  return true;
};
const auditSteps = (id) => fs.readFileSync(AUDIT_FILE, 'utf-8').trim().split('\n').map((line) => JSON.parse(line)).filter((entry) => entry.approval === id);
const saved = () => JSON.parse(fs.readFileSync(APPROVALS_FILE, 'utf-8'));
const remote = { via: 'mini-app', userId: '7770001' };
const taskParams = (more = {}) => ({ role: 'web-engineer', prompt: 'Fix the login form', workspace, ...more });
const ask = (kind, params, more = {}) => approvals.create({ kind, params, source: 'mini-app', requestedBy: 'Tester', requesterId: '7770001', ...more }, remote);
const decide = (approval, decision, more = {}) => approvals.decide(approval.id, { decision, fingerprint: approval.fingerprint, by: 'Tester', byId: '7770001', via: 'mini-app', ...more });

before(() => {
  settings.update({ A2A_TELEGRAM_BOT_TOKEN: BOT_TOKEN, A2A_TELEGRAM_CHAT_ID: '7770001', A2A_TELEGRAM_ALLOW_RUN: true, A2A_TELEGRAM_WORKSPACE: workspace });
  actions.connect({
    validateTask: ({ prompt }) => (prompt ? null : 'Prompt is required'),
    startTask: (params) => {
      if (params.prompt === 'explode') throw new Error('The agent could not start');
      started.push(params);
      return { taskId: `a2a_test_${started.length}` };
    },
    cancelTask: (id) => {
      running = running.filter((task) => task.id !== id);
      return { ok: true };
    },
    listTasks: () => running
  });
});

beforeEach(() => {
  started.length = 0;
  running = [];
});

after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

test('launch data: only data signed by Telegram for this bot, fresh, complete and unchanged is accepted', () => {
  assert.deepStrictEqual(auth.readLaunch(launchData({ id: 7770001, first_name: 'Ada', last_name: 'L' }), BOT_TOKEN), { id: '7770001', name: 'Ada L' });

  const refused = {
    'another bot': launchData(undefined, { token: '987654321:AAH' + 'z'.repeat(32) }),
    'changed user': launchData(undefined, { change: { user: JSON.stringify({ id: 1, first_name: 'Eve' }) } }),
    'added field': `${launchData()}&start_param=x`,
    'second user field': `${launchData()}&user=${encodeURIComponent('{"id":1}')}`,
    'no hash': 'auth_date=1&user=%7B%22id%22%3A7770001%7D',
    'short hash': launchData().replace(/hash=[a-f0-9]+/, 'hash=abcd'),
    'no user': launchData(null),
    'a bot': launchData({ id: 7770001, is_bot: true }),
    'id as text': launchData({ id: '7770001' }),
    'negative id': launchData({ id: -7770001 }),
    'too long': launchData(undefined, { extra: { x: 'y'.repeat(9000) } }),
    empty: '',
    'not text': { hash: 'x' }
  };
  for (const [what, raw] of Object.entries(refused)) assert.throws(() => auth.readLaunch(raw, BOT_TOKEN), refusedWith('session-expired', 401), what);
  assert.throws(() => auth.readLaunch(launchData(), ''), refusedWith('session-expired', 401));

  assert.throws(() => auth.readLaunch(launchData(undefined, { signedAt: seconds() - auth.LAUNCH_MAX_AGE_SECONDS - 5 }), BOT_TOKEN), /open for too long/);
  assert.throws(() => auth.readLaunch(launchData(undefined, { signedAt: seconds() + 300 }), BOT_TOKEN), /open for too long/);
  assert.throws(() => auth.readLaunch(launchData(undefined, { signedAt: 'soon' }), BOT_TOKEN), /open for too long/);
  assert.ok(auth.readLaunch(launchData(undefined, { signedAt: seconds() - auth.LAUNCH_MAX_AGE_SECONDS + 30 }), BOT_TOKEN));
});

test('launch data: a field that appears twice is refused, even when it is signed', () => {
  const fields = [['auth_date', String(seconds())], ['user', JSON.stringify({ id: 7770001, first_name: 'Ada' })], ['user', JSON.stringify({ id: 5, first_name: 'Eve' })]];
  const text = fields.map(([name, value]) => `${name}=${value}`).sort().join('\n');
  const key = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const signed = (list) => new URLSearchParams([...list, ['hash', crypto.createHmac('sha256', key).update(text).digest('hex')]]).toString();
  assert.throws(() => auth.readLaunch(signed(fields), BOT_TOKEN), refusedWith('session-expired', 401));
});

test('sessions: random, bound to an allowed person, ended by sign-out, removal from the list and time', (t) => {
  const first = auth.signIn(launchData());
  const second = auth.signIn(launchData());
  assert.notStrictEqual(first.token, second.token);
  assert.ok(first.token.length >= 43);
  assert.strictEqual(auth.sessionFor(first.token).user.id, '7770001');
  assert.throws(() => auth.sessionFor(''), refusedWith('session-expired', 401));
  assert.throws(() => auth.sessionFor(`${first.token}x`), refusedWith('session-expired', 401));
  assert.throws(() => auth.signIn(launchData({ id: 5 })), refusedWith('not-allowed', 403));

  auth.signOut(auth.sessionFor(first.token).key);
  assert.throws(() => auth.sessionFor(first.token), refusedWith('session-expired'));
  assert.ok(auth.sessionFor(second.token));

  settings.update({ A2A_TELEGRAM_ALLOWED_USER_IDS: '42' });
  assert.throws(() => auth.sessionFor(second.token), refusedWith('not-allowed', 403));
  settings.update({ A2A_TELEGRAM_ALLOWED_USER_IDS: null });
  assert.throws(() => auth.sessionFor(second.token), refusedWith('session-expired'));

  const many = Array.from({ length: 7 }, () => auth.signIn(launchData()).token);
  assert.strictEqual(many.filter((token) => { try { return auth.sessionFor(token); } catch (err) { return false; } }).length, 5);

  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const idle = auth.signIn(launchData()).token;
  t.mock.timers.tick(auth.IDLE_MS - 1000);
  assert.ok(auth.sessionFor(idle));
  t.mock.timers.tick(auth.IDLE_MS + 1000);
  assert.throws(() => auth.sessionFor(idle), refusedWith('session-expired'));
  const busy = auth.signIn(launchData()).token;
  for (let used = 0; used + auth.IDLE_MS / 2 < auth.MAX_LIFETIME_MS; used += auth.IDLE_MS / 2) {
    assert.ok(auth.sessionFor(busy));
    t.mock.timers.tick(auth.IDLE_MS / 2);
  }
  t.mock.timers.tick(auth.IDLE_MS / 2 + 1000);
  assert.throws(() => auth.sessionFor(busy), refusedWith('session-expired'));
});

test('who may open the page: the allowed ids, else only the owner of the private chat, never a whole group', () => {
  assert.deepStrictEqual(auth.access().ids, ['7770001']);
  settings.update({ A2A_TELEGRAM_CHAT_ID: '-100123' });
  assert.strictEqual(auth.access().who, 'nobody');
  assert.match(auth.access().reason, /group/);
  assert.throws(() => auth.signIn(launchData()), refusedWith('not-allowed', 403));
  settings.update({ A2A_TELEGRAM_ALLOWED_USER_IDS: '7770001, 8' });
  assert.deepStrictEqual(auth.access(), { who: 'allowed-users', ids: ['7770001', '8'], reason: null });
  assert.strictEqual(auth.mayOpen(-100123), false);
  settings.update({ A2A_TELEGRAM_CHAT_ID: '7770001', A2A_TELEGRAM_ALLOWED_USER_IDS: null });
});

test('nothing starts before Approve, and Approve runs exactly what the card showed, once', async () => {
  const { approval, created } = await ask('start-task', taskParams({ mode: 'plan' }), { clientId: 'client-0001' });
  assert.strictEqual(created, true);
  assert.strictEqual(started.length, 0);
  assert.strictEqual(approval.state, 'pending');
  assert.strictEqual(approval.details, 'Fix the login form');
  assert.deepStrictEqual(approval.facts.find((fact) => fact.label === 'Folder'), { label: 'Folder', value: workspace });
  assert.ok(!('params' in approval) && !('requesterId' in approval) && !('clientId' in approval));

  const again = await ask('start-task', taskParams({ prompt: 'Something else' }), { clientId: 'client-0001' });
  assert.strictEqual(again.created, false);
  assert.strictEqual(again.approval.id, approval.id);

  await assert.rejects(decide(approval, 'approve', { fingerprint: '0'.repeat(32) }), refusedWith('changed', 409));
  await assert.rejects(decide(approval, 'approve', { fingerprint: undefined }), refusedWith('changed', 409));
  await assert.rejects(decide(approval, 'maybe'), refusedWith('invalid', 400));
  assert.strictEqual(started.length, 0);

  const results = await Promise.allSettled([decide(approval, 'approve'), decide(approval, 'approve')]);
  assert.deepStrictEqual(results.map((result) => result.status).sort(), ['fulfilled', 'rejected']);
  const { value } = results.find((result) => result.status === 'fulfilled');
  assert.strictEqual(value.state, 'done');
  assert.deepStrictEqual(value.result, { taskId: 'a2a_test_1' });
  assert.deepStrictEqual(started, [{ role: 'web-engineer', prompt: 'Fix the login form', workspace, mode: 'plan', effort: 'high' }]);
  const refusal = results.find((result) => result.status === 'rejected').reason;
  assert.strictEqual(refusal.code, 'already-decided');
  assert.strictEqual(refusal.approval.id, approval.id);

  const steps = auditSteps(approval.id);
  assert.deepStrictEqual(steps.map((entry) => entry.action), ['approval-requested', 'approval-approved', 'approval-done']);
  assert.strictEqual(steps[1].by, '7770001');
  assert.strictEqual(steps[1].via, 'mini-app');
  assert.ok(!fs.readFileSync(AUDIT_FILE, 'utf-8').includes('Fix the login form'));
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(APPROVALS_FILE).mode & 0o777, 0o600);
});

test('reject, failure, unknown ids and requests that are not allowed', async () => {
  const { approval } = await ask('start-task', taskParams());
  const rejected = await decide(approval, 'reject');
  assert.strictEqual(rejected.state, 'rejected');
  assert.strictEqual(rejected.decidedBy, 'Tester');
  await assert.rejects(decide(approval, 'approve'), refusedWith('already-decided', 409));
  assert.strictEqual(started.length, 0);
  assert.deepStrictEqual(auditSteps(approval.id).map((entry) => entry.action), ['approval-requested', 'approval-rejected']);

  const failing = (await ask('start-task', taskParams({ prompt: 'explode' }))).approval;
  const failed = await decide(failing, 'approve');
  assert.strictEqual(failed.state, 'failed');
  assert.strictEqual(failed.error, 'The agent could not start');

  await assert.rejects(approvals.decide('ap_0000000000000000', { decision: 'approve' }), refusedWith('unknown', 404));
  await assert.rejects(approvals.decide('../../etc/passwd', { decision: 'approve' }), refusedWith('unknown', 404));
  await assert.rejects(ask('format-disk', {}), refusedWith('invalid', 400));
  await assert.rejects(ask('start-task', taskParams(), { clientId: 'a b' }), refusedWith('invalid', 400));
  await assert.rejects(ask('start-task', taskParams(), { clientId: 12345678 }), refusedWith('invalid', 400));
  await assert.rejects(ask('start-task', taskParams({ prompt: '' })), refusedWith('invalid', 400));
  await assert.rejects(ask('start-task', taskParams({ workspace: os.homedir() })), refusedWith('not-allowed', 403));
  await assert.rejects(ask('start-task', taskParams({ workspace: path.join(workspace, '..') })), refusedWith('not-allowed', 403));
  await assert.rejects(ask('cancel-task', { taskId: 'a2a_gone' }), refusedWith('invalid', 400));
  await assert.rejects(ask('session-send', { sessionId: 's_abcdef', text: 'ls' }), refusedWith('not-allowed', 403));
});

test('the permission to start work is checked again when Approve is pressed', async () => {
  const { approval } = await ask('start-task', taskParams());
  settings.update({ A2A_TELEGRAM_ALLOW_RUN: false });
  await assert.rejects(decide(approval, 'approve'), refusedWith('not-allowed', 403));
  assert.strictEqual(approvals.get(approval.id).state, 'pending');
  await assert.rejects(ask('start-task', taskParams()), refusedWith('not-allowed', 403));
  const fromPanel = await approvals.decide(approval.id, { decision: 'approve', fingerprint: approval.fingerprint, by: 'You', via: 'panel' });
  assert.strictEqual(fromPanel.state, 'done');
  settings.update({ A2A_TELEGRAM_ALLOW_RUN: true });
});

test('stopping a task asks first', async () => {
  running = [{ id: 'a2a_live', role: 'api-engineer', account: 'agy', workspace, promptPreview: 'Uses password=hunter2secret', cancellable: true }];
  const { approval } = await ask('cancel-task', { taskId: 'a2a_live' });
  assert.ok(!approval.details.includes('hunter2secret'));
  assert.strictEqual(running.length, 1);
  assert.strictEqual((await decide(approval, 'approve')).state, 'done');
  assert.strictEqual(running.length, 0);
});

test('requests expire by themselves, and a request that waits wakes up when it is decided', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const seen = [];
  const stop = approvals.onChange((approval) => seen.push([approval.id, approval.state]));
  const { approval } = await approvals.create({ kind: 'agent-question', params: { title: 'Deploy now?', details: 'token=abcdefghijkl', risk: 'high' }, source: 'agent', requestedBy: 'Claude Code', minutes: 5 });
  assert.strictEqual(approval.risk, 'high');
  assert.ok(!approval.details.includes('abcdefghijkl'));
  const answer = approvals.wait(approval.id, 60 * 60 * 1000);
  t.mock.timers.tick(4 * 60 * 1000);
  assert.strictEqual(approvals.get(approval.id).state, 'pending');
  t.mock.timers.tick(61 * 1000);
  assert.strictEqual((await answer).state, 'expired');
  assert.deepStrictEqual(seen, [[approval.id, 'pending'], [approval.id, 'expired']]);
  await assert.rejects(approvals.decide(approval.id, { decision: 'approve', fingerprint: approval.fingerprint, by: 'x' }), refusedWith('already-decided', 409));

  const next = (await approvals.create({ kind: 'agent-question', params: { title: 'Go on?' }, source: 'agent', requestedBy: 'Claude Code' })).approval;
  const early = approvals.wait(next.id, 1000);
  t.mock.timers.tick(1000);
  assert.strictEqual((await early).state, 'pending');
  const approved = approvals.wait(next.id, 1000);
  await approvals.decide(next.id, { decision: 'approve', fingerprint: next.fingerprint, by: 'Tester', via: 'telegram' });
  assert.strictEqual((await approved).state, 'done');
  assert.strictEqual((await approvals.wait(next.id, 1000)).state, 'done');
  stop();

  for (const params of [{}, { title: ' ' }, { title: 'x'.repeat(201) }, { title: 'x', details: 5 }, { title: 'x', risk: 'huge' }]) {
    await assert.rejects(approvals.create({ kind: 'agent-question', params, source: 'agent', requestedBy: 'x' }), refusedWith('invalid', 400));
  }
});

function savePlan(id, tasks) {
  const run = {
    id, teamId: 'web', teamName: 'Web team', team: { maxParallel: 1, members: [], leader: { account: 'claude' } }, goal: 'Dark mode', workspace, mode: 'plan', status: 'planned',
    startedAt: new Date().toISOString(), finishedAt: null, error: null, leader: { account: 'claude', taskId: null }, summary: 'Two steps', review: null, planApproved: false, usage: {}, pid: process.pid,
    tasks: tasks.map((task) => ({ title: task.id, assignee: 'agy', role: 'web-engineer', prompt: 'Do it', acceptance_criteria: [], verification_command: null, depends_on: [], status: 'pending', ...task }))
  };
  fs.writeFileSync(teams.runFile(id), JSON.stringify(run));
  return run;
}

test('a plan that waits for Build gets one card, which shows its commands and is void when the plan changes', async () => {
  savePlan('run_100_abc', [{ id: 't1' }, { id: 't2', verification_command: 'npm test && ./deploy.sh' }]);
  await Promise.all([actions.syncPlans(), actions.syncPlans()]);
  await actions.syncPlans();
  const cards = approvals.list().pending.filter((approval) => approval.kind === 'build-plan');
  assert.strictEqual(cards.length, 1);
  assert.strictEqual(cards[0].risk, 'high');
  assert.match(cards[0].details, /Command that runs on your computer: npm test && \.\/deploy\.sh/);
  assert.ok(Date.parse(cards[0].expiresAt) - Date.now() > 23 * 60 * 60 * 1000);

  savePlan('run_100_abc', [{ id: 't1', prompt: 'Something nobody saw' }]);
  const result = await decide(cards[0], 'approve');
  assert.strictEqual(result.state, 'failed');
  assert.match(result.error, /plan changed/);
  assert.strictEqual(teams.getRun('run_100_abc').status, 'planned');

  savePlan('run_200_abc', [{ id: 't1' }]);
  await actions.syncPlans();
  const second = approvals.list().pending.find((approval) => approval.kind === 'build-plan');
  assert.strictEqual(second.risk, 'normal');
  await decide(second, 'reject');
  assert.strictEqual(teams.getRun('run_200_abc').status, 'cancelled');

  savePlan('run_300_abc', [{ id: 't1' }]);
  await actions.syncPlans();
  const third = approvals.list().pending.find((approval) => approval.kind === 'build-plan');
  teams.cancelRun('run_300_abc');
  await actions.syncPlans();
  assert.strictEqual(approvals.get(third.id).state, 'withdrawn');
});

test('at most 50 requests wait, and the history stays bounded', async () => {
  const waiting = approvals.list().pending.length;
  for (let i = waiting; i < 50; i++) await approvals.create({ kind: 'agent-question', params: { title: `Question ${i}` }, source: 'agent', requestedBy: 'x' });
  await assert.rejects(approvals.create({ kind: 'agent-question', params: { title: 'One more' }, source: 'agent', requestedBy: 'x' }), refusedWith('too-many', 429));
  approvals.withdraw(() => true, 'test over');
  assert.strictEqual(approvals.list().pending.length, 0);
  const { approval: patient } = await approvals.create({ kind: 'agent-question', params: { title: 'Waits the longest' }, source: 'agent', requestedBy: 'x' });
  for (let round = 0; round < 5; round++) {
    for (let i = 0; i < 45; i++) await approvals.create({ kind: 'agent-question', params: { title: `Old ${round} ${i}` }, source: 'agent', requestedBy: 'x' });
    approvals.withdraw(({ id }) => id !== patient.id, 'test over');
  }
  assert.strictEqual(saved().length, 201);
  await new Promise((resolve) => setTimeout(resolve, 5));
  await decide(patient, 'approve');
  assert.strictEqual(saved().length, 200);
  const titles = approvals.list().history.map(({ title }) => title);
  assert.ok(titles.includes('Waits the longest'));
  assert.ok(titles.indexOf('Waits the longest') < titles.findIndex((title) => title.startsWith('Old')), 'the newest decision comes first');
});

test('after a restart nothing runs twice: interrupted work is marked, waiting requests stay', () => {
  const home = path.join(sandbox, 'restart');
  fs.mkdirSync(home);
  const base = { kind: 'agent-question', risk: 'normal', title: 'x', facts: [], details: null, source: 'agent', requestedBy: 'x', createdAt: new Date().toISOString(), decidedBy: null, decidedAt: null, result: null, error: null, fingerprint: 'f'.repeat(32), params: {}, clientId: null, requesterId: null };
  const later = new Date(Date.now() + 600000).toISOString();
  fs.writeFileSync(path.join(home, 'approvals.json'), JSON.stringify([
    { ...base, id: 'ap_1111111111111111', state: 'executing', expiresAt: later },
    { ...base, id: 'ap_2222222222222222', state: 'pending', expiresAt: later },
    { ...base, id: 'ap_3333333333333333', state: 'pending', expiresAt: new Date(Date.now() - 1000).toISOString() },
    { id: '../evil', state: 'pending' }
  ]));
  const script = "const { pending, history } = require(process.argv[1]).list(); console.log(JSON.stringify([pending, history].map((all) => all.map((a) => [a.id, a.state, a.error]))))";
  const out = spawnSync(process.execPath, ['-e', script, path.join(__dirname, '..', 'src', 'approvals.js')], { env: { ...process.env, A2A_HOME: home }, encoding: 'utf-8' });
  const [pending, history] = JSON.parse(out.stdout);
  assert.deepStrictEqual(pending.map((entry) => entry.slice(0, 2)), [['ap_2222222222222222', 'pending']]);
  assert.deepStrictEqual(history.map((entry) => entry.slice(0, 2)).sort(), [['ap_1111111111111111', 'failed'], ['ap_3333333333333333', 'expired']]);
  assert.match(history.find((entry) => entry[0] === 'ap_1111111111111111')[2], /Check the task list/);
});
