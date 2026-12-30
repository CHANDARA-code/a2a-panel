const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const FAKE_EXT = process.platform === 'win32' ? '.cmd' : '.sh';
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-sign-ins-'));
const accountsDir = path.join(sandbox, 'accounts');
const argsFile = path.join(sandbox, 'args.log');
for (const name of ['CLAUDE_CODE_OAUTH_TOKEN', 'CODEX_HOME']) delete process.env[name];
Object.assign(process.env, {
  A2A_ACCOUNTS_DIR: accountsDir,
  A2A_REAL_HOME: path.join(sandbox, 'home'),
  A2A_LOGS_DIR: path.join(sandbox, 'logs'),
  A2A_TEAMS_DIR: path.join(sandbox, 'teams'),
  A2A_SETTINGS_FILE: path.join(sandbox, 'settings.json'),
  A2A_TOKEN_FILE: path.join(sandbox, 'token'),
  AGY_BIN: path.join(__dirname, `fake-agy${FAKE_EXT}`),
  CLAUDE_BIN: path.join(__dirname, `fake-claude${FAKE_EXT}`),
  CODEX_BIN: path.join(__dirname, `fake-codex${FAKE_EXT}`),
  FAKE_ARGS_FILE: argsFile,
  FAKE_CLAUDE_MODE: 'stream'
});
fs.mkdirSync(path.join(sandbox, 'home'));

const accounts = require('../src/accounts');
const settings = require('../src/settings');
const telegram = require('../src/telegram');
const { careRound } = require('../src/sign-in-care');
const { runAgyTask } = require('../src/dispatcher');

const HOUR = 3600000;
const DAY = 24 * HOUR;
const TOKEN = `sk-ant-oat01-${'Ab3_-'.repeat(12)}wXyZ`;
const at = (ms) => new Date(Date.now() + ms).toISOString();
const runs = (text) => fs.readFileSync(argsFile, 'utf-8').split('\n').filter((line) => line === text).length;

beforeEach(() => {
  fs.rmSync(accountsDir, { recursive: true, force: true });
  fs.writeFileSync(argsFile, '');
});
after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

function signedIn(id, provider, files = {}) {
  accounts.createAccount({ id, provider, label: `Label ${id}` });
  const folder = accounts.accountFolder(accounts.getAccount(id));
  fs.mkdirSync(folder, { recursive: true });
  for (const [name, content] of Object.entries({ '.signed-in': 'ok', ...files })) fs.writeFileSync(path.join(folder, name), content);
  return folder;
}

const codexAuth = (age) => JSON.stringify({ tokens: { refresh_token: 'r' }, last_refresh: at(-age) });
const age = (id, ms) => accounts.saveStatus(id, { ...accounts.getAccount(id).status, checkedAt: at(-ms) });
const stateOf = (id) => accounts.getAccount(id).status.state;

test('a Claude account shows when its sign-in ends, warns ten days before, and counts as ended afterwards', async () => {
  const dir = signedIn('c-end', 'claude', { '.ends-at': at(30 * DAY) });
  const far = await accounts.checkAccount('c-end');
  assert.deepStrictEqual([far.status.state, accounts.attentionOf(far)], ['signed-in', null]);
  assert.ok(Math.abs(Date.parse(far.status.endsAt) - Date.now() - 30 * DAY) < 60000);

  fs.writeFileSync(path.join(dir, '.ends-at'), at(9 * DAY));
  const soon = await accounts.checkAccount('c-end');
  assert.deepStrictEqual([soon.status.state, accounts.attentionOf(soon)], ['signed-in', 'ending']);

  fs.writeFileSync(path.join(dir, '.ends-at'), at(-DAY));
  const ended = await accounts.checkAccount('c-end');
  assert.deepStrictEqual([ended.status.state, accounts.attentionOf(ended)], ['signed-out', 'ended']);
  assert.match(ended.status.detail, /reached its end date/);
  const { lostAt } = ended.status;
  assert.strictEqual((await accounts.checkAccount('c-end')).status.lostAt, lostAt);

  fs.writeFileSync(path.join(dir, '.ends-at'), at(30 * DAY));
  assert.strictEqual(accounts.attentionOf(await accounts.checkAccount('c-end')), null);
});

test('an account that was never signed in, or that you signed out yourself, asks for nothing', async () => {
  accounts.createAccount({ id: 'c-new', provider: 'claude' });
  assert.strictEqual(accounts.attentionOf(await accounts.checkAccount('c-new')), null);
  signedIn('c-out', 'claude');
  await accounts.checkAccount('c-out');
  accounts.markSignedOut('c-out', 'Logged out', { onPurpose: true });
  assert.deepStrictEqual([stateOf('c-out'), accounts.attentionOf(accounts.getAccount('c-out'))], ['signed-out', null]);
});

const runTask = (account) => new Promise((resolve, reject) => {
  const workspace = path.join(sandbox, 'ws');
  fs.mkdirSync(workspace, { recursive: true });
  runAgyTask({ role: 'web-engineer', prompt: 'work', workspace, mode: 'plan', account, onDone: resolve, onError: reject });
});

test('a task that fails because the sign-in reached its time limit marks the account and says what to do', async () => {
  const dir = signedIn('c-limit', 'claude', { '.ends-at': at(30 * DAY), '.claude-mode': 'login-ended' });
  await accounts.checkAccount('c-limit');
  const task = await runTask('c-limit');
  assert.strictEqual(task.status, 'failed');
  assert.match(task.error, /Account c-limit is not signed in .*accounts login c-limit/);
  assert.strictEqual(accounts.attentionOf(accounts.getAccount('c-limit')), 'ended');
  fs.rmSync(path.join(dir, '.claude-mode'));
});

test('a Codex sign-in older than five days is renewed, a fresh one is left alone', async () => {
  const old = signedIn('x-old', 'codex', { 'auth.json': codexAuth(6 * DAY) });
  const fresh = signedIn('x-fresh', 'codex', { 'auth.json': codexAuth(4 * DAY) });
  const before = fs.readFileSync(path.join(fresh, 'auth.json'), 'utf-8');
  const [renewed] = await Promise.all([accounts.checkAccount('x-old'), accounts.checkAccount('x-fresh')]);
  assert.strictEqual(renewed.status.state, 'signed-in');
  const auth = JSON.parse(fs.readFileSync(path.join(old, 'auth.json'), 'utf-8'));
  assert.ok(Date.now() - Date.parse(auth.last_refresh) < 60000);
  assert.strictEqual(auth.tokens.refresh_token, 'r');
  assert.strictEqual(fs.readFileSync(path.join(fresh, 'auth.json'), 'utf-8'), before);
  assert.deepStrictEqual(fs.readdirSync(accountsDir).filter((name) => name.startsWith('.renew-')), []);
});

test('a Codex sign-in that OpenAI refuses is shown as ended, a missing connection changes nothing', async () => {
  const dir = signedIn('x-bad', 'codex', { 'auth.json': codexAuth(200 * DAY), '.renew-answer': 'offline' });
  assert.strictEqual((await accounts.checkAccount('x-bad')).status.state, 'signed-in');
  fs.writeFileSync(path.join(dir, '.renew-answer'), 'rejected');
  const refused = await accounts.checkAccount('x-bad');
  assert.deepStrictEqual([refused.status.state, accounts.attentionOf(refused)], ['signed-out', 'ended']);
  assert.match(refused.status.detail, /OpenAI does not accept/);
  fs.writeFileSync(path.join(dir, 'auth.json'), codexAuth(0));
  assert.deepStrictEqual([(await accounts.checkAccount('x-bad')).status.state, accounts.attentionOf(accounts.getAccount('x-bad'))], ['signed-in', null]);
});

test('two programs never renew the same Codex sign-in at once, and an old lock does not block forever', async () => {
  const dir = signedIn('x-lock', 'codex', { 'auth.json': codexAuth(6 * DAY) });
  const lock = path.join(accountsDir, '.renew-x-lock');
  const renewedAt = () => Date.parse(JSON.parse(fs.readFileSync(path.join(dir, 'auth.json'), 'utf-8')).last_refresh);
  fs.writeFileSync(lock, '');
  await accounts.checkAccount('x-lock');
  assert.ok(Date.now() - renewedAt() > 5 * DAY);
  fs.utimesSync(lock, new Date(Date.now() - 120000), new Date(Date.now() - 120000));
  await accounts.checkAccount('x-lock');
  assert.ok(Date.now() - renewedAt() < 60000);
});

test('the daily round checks only sign-ins that are a day old, and copies through their original', async () => {
  signedIn('c-day', 'claude');
  signedIn('c-hour', 'claude');
  accounts.createAccount({ id: 'c-never', provider: 'claude' });
  await accounts.checkAccount('c-day');
  await accounts.checkAccount('c-hour');
  accounts.duplicateAccount('c-day', { count: 2 });
  age('c-day', 25 * HOUR);
  age('c-hour', 23 * HOUR);
  fs.writeFileSync(argsFile, '');
  await careRound();
  assert.strictEqual(runs('ARGV: auth status --json'), 1);
  assert.ok(Date.now() - Date.parse(accounts.getAccount('c-day').status.checkedAt) < 60000);
  await careRound();
  assert.strictEqual(runs('ARGV: auth status --json'), 1);

  settings.update({ A2A_KEEP_SIGN_INS: false });
  age('c-day', 25 * HOUR);
  await careRound();
  settings.update({ A2A_KEEP_SIGN_INS: null });
  assert.strictEqual(runs('ARGV: auth status --json'), 1);
});

test('the daily round leaves signed-out Antigravity accounts and refused API keys alone', async () => {
  signedIn('g-out', 'agy');
  accounts.createAccount({ id: 'k-out', apiKey: { service: 'anthropic', key: 'sk-ant-api03-abcdefgh' } });
  signedIn('c-back', 'claude');
  for (const id of ['g-out', 'k-out', 'c-back']) {
    accounts.markSignedOut(id, 'refused');
    age(id, 25 * HOUR);
  }
  await careRound();
  assert.deepStrictEqual(['g-out', 'k-out', 'c-back'].map(stateOf), ['signed-out', 'signed-out', 'signed-in']);
  assert.strictEqual(runs('ARGV: models'), 0);
});

test('the daily round keeps the last good status when the check itself fails', async () => {
  signedIn('c-offline', 'claude');
  await accounts.checkAccount('c-offline');
  age('c-offline', 25 * HOUR);
  const bin = process.env.CLAUDE_BIN;
  process.env.CLAUDE_BIN = path.join(sandbox, 'missing');
  try {
    await careRound();
    assert.strictEqual(stateOf('c-offline'), 'signed-in');
    assert.ok(Date.now() - Date.parse(accounts.getAccount('c-offline').status.checkedAt) > DAY);
    assert.strictEqual((await accounts.checkAccount('c-offline')).status.state, 'error');
  } finally {
    process.env.CLAUDE_BIN = bin;
  }
});

test('the owner hears once about each sign-in that ends soon or ended, and again after the next sign-in', async (t) => {
  const told = [];
  let active = false;
  t.mock.method(telegram, 'isActive', () => active);
  t.mock.method(telegram, 'accountNeedsSignIn', ({ id }, attention) => told.push(`${id} ${attention}`));
  const dir = signedIn('c-tell', 'claude', { '.ends-at': at(5 * DAY) });
  signedIn('c-fine', 'claude', { '.ends-at': at(50 * DAY) });
  await accounts.checkAccount('c-tell');
  await accounts.checkAccount('c-fine');
  accounts.duplicateAccount('c-tell');
  await careRound();
  assert.deepStrictEqual(told, []);
  active = true;
  settings.update({ A2A_TELEGRAM_NOTIFY_ACCOUNTS: false });
  await careRound();
  assert.deepStrictEqual(told, []);
  settings.update({ A2A_TELEGRAM_NOTIFY_ACCOUNTS: null });
  await careRound();
  age('c-tell', 25 * HOUR);
  await careRound();
  assert.deepStrictEqual(told, ['c-tell ending']);

  fs.writeFileSync(path.join(dir, '.ends-at'), at(-HOUR));
  age('c-tell', 25 * HOUR);
  await careRound();
  await careRound();
  assert.deepStrictEqual(told, ['c-tell ending', 'c-tell ended']);

  fs.writeFileSync(path.join(dir, '.ends-at'), at(6 * DAY));
  await accounts.checkAccount('c-tell');
  await careRound();
  assert.deepStrictEqual(told, ['c-tell ending', 'c-tell ended', 'c-tell ending']);
});

test('a one-year token is saved privately, used by tasks and copies, and never shown', async () => {
  signedIn('c-year', 'claude');
  const wrapped = `  ${TOKEN.slice(0, 30)}\n${TOKEN.slice(30)}\n`;
  const saved = accounts.setYearToken('c-year', wrapped);
  assert.strictEqual(saved.yearToken.last4, 'wXyZ');
  const file = path.join(accountsDir, 'c-year', 'year-token');
  assert.strictEqual(fs.readFileSync(file, 'utf-8'), `${TOKEN}\n`);
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  const checked = await accounts.checkAccount('c-year');
  assert.strictEqual(checked.status.state, 'signed-in');
  assert.ok(Math.abs(Date.parse(checked.status.endsAt) - Date.now() - 365 * DAY) < 60000);

  accounts.duplicateAccount('c-year');
  assert.strictEqual(accounts.getAccount('c-year-copy-1').yearToken.last4, 'wXyZ');
  fs.writeFileSync(argsFile, '');
  for (const id of ['c-year', 'c-year-copy-1']) assert.strictEqual((await runTask(id)).status, 'completed');
  assert.strictEqual(runs(`CLAUDE_CODE_OAUTH_TOKEN: ${TOKEN}`), 2);
  assert.ok(!fs.readFileSync(path.join(accountsDir, 'accounts.json'), 'utf-8').includes(TOKEN));
  assert.ok(!JSON.stringify(accounts.listAccounts()).includes(TOKEN));
  assert.strictEqual(accounts.withoutAccount(accounts.accountEnv(accounts.getAccount('c-year'))).CLAUDE_CODE_OAUTH_TOKEN, undefined);

  assert.throws(() => accounts.requireOwnSignIn(accounts.getAccount('c-year')), /uses a one-year token/);
  accounts.removeYearToken('c-year');
  assert.ok(!fs.existsSync(file));
  assert.deepStrictEqual([accounts.getAccount('c-year').yearToken, (await accounts.checkAccount('c-year')).status.detail], [undefined, 'Signed in as user@example.com']);
});

test('a one-year token that Claude refuses or that reached its end stays marked until a new one is saved', async () => {
  const dir = signedIn('c-dead', 'claude', { '.claude-mode': 'login-ended' });
  accounts.setYearToken('c-dead', TOKEN);
  await accounts.checkAccount('c-dead');
  const task = await runTask('c-dead');
  assert.match(task.error, /Save a new one-year token .*accounts token c-dead/);
  const refused = await accounts.checkAccount('c-dead');
  assert.deepStrictEqual([refused.status.state, accounts.attentionOf(refused)], ['signed-out', 'ended']);
  assert.match(refused.status.detail, /Claude rejected the one-year token/);

  await new Promise((resolve) => setTimeout(resolve, 20));
  fs.rmSync(path.join(dir, '.claude-mode'));
  accounts.setYearToken('c-dead', TOKEN);
  assert.strictEqual((await accounts.checkAccount('c-dead')).status.state, 'signed-in');

  const account = accounts.getAccount('c-dead');
  accounts.saveAccount({ ...account, yearToken: { ...account.yearToken, endsAt: at(-HOUR) } });
  const over = await accounts.checkAccount('c-dead');
  assert.deepStrictEqual([over.status.state, accounts.attentionOf(over)], ['signed-out', 'ended']);
  assert.match(over.status.detail, /one-year token reached its end date/);

  fs.rmSync(path.join(accountsDir, 'c-dead', 'year-token'));
  await assert.rejects(accounts.checkAccount('c-dead'), /one-year token of account "c-dead" is missing/);
});

test('one-year tokens are refused where they cannot work', () => {
  signedIn('c-ok', 'claude');
  signedIn('x-no', 'codex');
  accounts.createAccount({ id: 'k-no', apiKey: { service: 'anthropic', key: 'sk-ant-api03-abcdefgh' } });
  accounts.duplicateAccount('c-ok');
  const refused = [
    ['c-ok', 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz', /not a one-year Claude token/],
    ['c-ok', undefined, /not a one-year Claude token/],
    ['claude', TOKEN, /Add a Claude account/],
    ['x-no', TOKEN, /Only Claude accounts/],
    ['k-no', TOKEN, /Only Claude accounts/],
    ['c-ok-copy-1', TOKEN, /uses the sign-in of "c-ok"/],
    ['nobody', TOKEN, /not found/]
  ];
  for (const [id, token, message] of refused) assert.throws(() => accounts.setYearToken(id, token), message);
});

test('the command line saves and removes the token without printing it, and shows end dates', () => {
  const cli = (args, input = '') => spawnSync(process.execPath, [path.join(ROOT, 'cli.js'), 'accounts', ...args], { input, encoding: 'utf-8', timeout: 30000, env: process.env });
  signedIn('c-cli', 'claude', { '.ends-at': at(5 * DAY) });
  const check = cli(['check', 'c-cli']);
  assert.match(check.stdout, new RegExp(`signed-in - Signed in as user@example.com \\(ends by ${at(5 * DAY).slice(0, 10)}\\)`));
  assert.match(check.stdout, /accounts login c-cli/);
  assert.match(cli(['list']).stdout, /c-cli .*ends by/);
  const saved = cli(['token', 'c-cli'], `${TOKEN}\n`);
  assert.strictEqual(saved.status, 0, saved.stderr);
  assert.match(saved.stdout, /Saved the one-year token of "c-cli"/);
  assert.ok(!(saved.stdout + saved.stderr).includes(TOKEN));
  assert.match(cli(['login', 'c-cli']).stderr, /uses a one-year token/);
  assert.match(cli(['token', 'c-cli', '--remove']).stdout, /Removed the one-year token of "c-cli": Signed in as/);
  assert.match(cli(['token', 'c-cli'], 'nonsense').stderr, /not a one-year Claude token/);
  assert.match(cli(['token']).stderr, /Usage/);
});

test('programs that change accounts at the same moment do not lose each other\'s changes', async () => {
  const dir = path.join(fs.mkdtempSync(path.join(sandbox, 'busy-')), 'accounts');
  const code = `const accounts = require(${JSON.stringify(path.join(ROOT, 'src', 'accounts.js'))});
    const [name, at] = process.argv.slice(1);
    while (Date.now() < Number(at));
    for (let i = 0; i < 5; i++) {
      accounts.createAccount({ id: name + i, provider: 'claude' });
      accounts.saveStatus(name + i, { state: 'signed-in', detail: name });
    }`;
  const names = ['a', 'b', 'c', 'd', 'e', 'f'];
  const at = String(Date.now() + 1500);
  const codes = await Promise.all(names.map((name) => new Promise((resolve) => {
    spawn(process.execPath, ['-e', code, name, at], { env: { ...process.env, A2A_ACCOUNTS_DIR: dir }, stdio: 'ignore' }).on('close', resolve);
  })));
  assert.deepStrictEqual(codes, names.map(() => 0));
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'accounts.json'), 'utf-8')).accounts;
  assert.strictEqual(saved.length, names.length * 5);
  assert.ok(saved.every((account) => account.status.state === 'signed-in'));
  assert.ok(!fs.existsSync(path.join(dir, 'accounts.json.lock')));
});

test('a lock that a killed program left behind does not block account changes', () => {
  const file = path.join(accounts.getAccountsDir(), 'accounts.json.lock');
  fs.writeFileSync(file, '');
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(file, old, old);
  const start = Date.now();
  accounts.createAccount({ id: 'after-lock', provider: 'claude' });
  assert.ok(Date.now() - start < 1500);
  assert.ok(accounts.getAccount('after-lock'));
  assert.ok(!fs.existsSync(file));
  accounts.deleteAccount('after-lock');
});

test('the command line waits for a token or key that arrives late', async () => {
  signedIn('c-late', 'claude');
  const late = (args, input) => new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'cli.js'), 'accounts', ...args], { env: process.env });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { output += data; });
    child.on('close', () => resolve(output));
    setTimeout(() => child.stdin.end(input), 700);
  });
  const [token, key] = await Promise.all([
    late(['token', 'c-late'], `${TOKEN}\n`),
    late(['add', 'k-late', '--service', 'custom-anthropic', '--base-url', 'http://127.0.0.1:9', '--model', 'm'], 'late-key-1234\n')
  ]);
  assert.match(token, /Saved the one-year token of "c-late"/);
  assert.match(key, /Created API key account "k-late"/);
});

test('signing in again in a terminal is finished only when the end date has moved', { skip: process.platform === 'win32' }, async (t) => {
  const login = require('../src/account-login');
  const first = at(3 * DAY);
  const dir = signedIn('c-again', 'claude', { '.ends-at': first });
  await accounts.checkAccount('c-again');
  t.mock.timers.enable({ apis: ['setInterval'] });
  const searchPath = process.env.PATH;
  process.env.PATH = path.join(sandbox, 'empty');
  const session = login.startLogin('c-again', 'terminal');
  process.env.PATH = searchPath;
  const poll = async () => {
    const { checkedAt } = accounts.getAccount('c-again').status;
    await new Promise((resolve) => setTimeout(resolve, 5));
    t.mock.timers.tick(10000);
    for (let i = 0; accounts.getAccount('c-again').status.checkedAt === checkedAt && i < 200; i++) await new Promise((resolve) => setTimeout(resolve, 25));
    await new Promise((resolve) => setTimeout(resolve, 50));
    return login.getLogin(session.id).state;
  };
  try {
    assert.strictEqual(await poll(), 'waiting');
    fs.writeFileSync(path.join(dir, '.ends-at'), at(30 * DAY));
    assert.strictEqual(await poll(), 'succeeded');
  } finally {
    login.stopAllLogins();
  }
});

test('the MCP account list names only sign-ins that end soon', async () => {
  signedIn('c-soon', 'claude', { '.ends-at': at(4 * DAY) });
  signedIn('c-later', 'claude', { '.ends-at': at(40 * DAY) });
  await accounts.checkAccount('c-soon');
  await accounts.checkAccount('c-later');
  const messages = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'a2a_list_accounts', arguments: {} } }
  ];
  const { stdout } = spawnSync(process.execPath, [path.join(ROOT, 'mcp-server.js')], { input: messages.map((m) => `${JSON.stringify(m)}\n`).join(''), encoding: 'utf-8', timeout: 30000, env: process.env });
  const answer = stdout.trim().split('\n').map((line) => JSON.parse(line)).find((m) => m.id === 2).result.content[0].text;
  assert.match(answer, new RegExp(`- c-soon .*; sign-in ends by ${at(4 * DAY).slice(0, 10)}`));
  assert.doesNotMatch(answer, /- c-later .*ends by/);
});

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

test('the Telegram message names the account, says what happened and what to do', async () => {
  const texts = [];
  const bot = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk)).on('end', () => {
      texts.push(JSON.parse(raw).text);
      res.end(JSON.stringify({ ok: true, result: { message_id: 1 } }));
    });
  });
  const port = await listen(bot);
  Object.assign(process.env, { A2A_TELEGRAM_API: `http://127.0.0.1:${port}`, A2A_TELEGRAM_BOT_TOKEN: `123456789:${'A'.repeat(35)}`, A2A_TELEGRAM_CHAT_ID: '42' });
  try {
    const status = { endsAt: '2027-01-23T12:00:00.000Z' };
    telegram.accountNeedsSignIn({ id: 'claude-2', label: 'Work <1>', status }, 'ending');
    telegram.accountNeedsSignIn({ id: 'claude-3', label: 'Year', yearToken: {}, status }, 'ending');
    telegram.accountNeedsSignIn({ id: 'codex', label: 'Codex', status: {} }, 'ended');
    telegram.accountNeedsSignIn({ id: 'key-1', label: 'Key', apiKey: {}, status: {} }, 'ended');
    for (let i = 0; texts.length < 4 && i < 200; i++) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.deepStrictEqual(texts.sort(), [
      '⏳ <b>Work &lt;1&gt;</b> (claude-2): the sign-in ends by 23 January 2027. Sign in again before that, in the panel under Accounts.',
      '⏳ <b>Year</b> (claude-3): the one-year token ends by 23 January 2027. Save a new token before that, in the panel under Accounts.',
      '🔑 <b>Codex</b> (codex): the sign-in does not work anymore. Sign in again in the panel under Accounts.',
      '🔑 <b>Key</b> (key-1): the API key does not work anymore. Replace the key in the panel under Accounts.'
    ].sort());
  } finally {
    for (const name of ['A2A_TELEGRAM_API', 'A2A_TELEGRAM_BOT_TOKEN', 'A2A_TELEGRAM_CHAT_ID']) delete process.env[name];
    bot.close();
  }
});

test('the running server checks old sign-ins by itself and offers the token over its API', async () => {
  signedIn('c-web', 'claude', { '.ends-at': at(3 * DAY) });
  await accounts.checkAccount('c-web');
  age('c-web', 25 * HOUR);
  const probe = http.createServer();
  const port = await listen(probe);
  await new Promise((resolve) => probe.close(resolve));
  const secret = 'c'.repeat(64);
  fs.writeFileSync(process.env.A2A_TOKEN_FILE, `${secret}\n`);
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, A2A_PORT: String(port), A2A_SIGN_IN_CARE_DELAY_MS: '50' }, stdio: 'ignore' });
  const api = async (method, url, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/accounts${url}`, { method, headers: { 'X-A2A-Token': secret, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: res.status, ...(await res.json()) };
  };
  const listed = async () => (await api('GET', '')).accounts.find((a) => a.id === 'c-web');
  try {
    let account;
    for (let i = 0; i < 200; i++) {
      account = await listed().catch(() => null);
      if (account && Date.now() - Date.parse(account.status.checkedAt) < HOUR) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(Date.now() - Date.parse(account.status.checkedAt) < HOUR, 'the server did not check the old sign-in');
    assert.deepStrictEqual([account.attention, account.yearToken], ['ending', null]);

    const bad = await api('PUT', '/c-web/token', { token: 'sk-ant-api03-nope' });
    assert.deepStrictEqual([bad.status, /not a one-year Claude token/.test(bad.error)], [400, true]);
    const saved = await api('PUT', '/c-web/token', { token: TOKEN });
    assert.deepStrictEqual([saved.status, saved.account.yearToken.last4, saved.account.attention, saved.account.status.state], [200, 'wXyZ', null, 'signed-in']);
    assert.ok(!JSON.stringify([saved, await listed()]).includes(TOKEN));
    for (const action of ['login', 'logout']) assert.strictEqual((await api('POST', `/c-web/${action}`, { method: 'browser' })).status, 409);
    const removed = await api('DELETE', '/c-web/token');
    assert.deepStrictEqual([removed.status, removed.account.yearToken, removed.account.attention], [200, null, 'ending']);
    assert.strictEqual((await api('POST', '/c-web/logout')).account.attention, null);
    assert.strictEqual((await api('POST', '/c-web/token')).status, 405);
  } finally {
    server.kill();
  }
});
