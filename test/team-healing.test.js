const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const isWindows = process.platform === 'win32';
const FAKE_AGY_JS = path.join(__dirname, 'fake-agy.js');
const FAKE_CLAUDE_JS = path.join(__dirname, 'fake-claude.js');
const FAKE_CODEX = path.join(__dirname, `fake-codex${isWindows ? '.cmd' : '.sh'}`);
let FAKE_AGY;
let FAKE_CLAUDE;

function makeBinShim(dir, name, jsFile, cmdFile) {
  if (isWindows) return cmdFile;
  const bin = path.join(dir, name);
  fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${jsFile}" "$@"\n`, { mode: 0o755 });
  return bin;
}

let sandbox;
let teams;
let accounts;
let dispatcher;
let workspace;
let argsFile;
const spawnedProcs = new Set();

async function waitFor(check, timeoutMs = 12000, stepMs = 50) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error('Timed out waiting for condition');
}

function claudeDirFor(accountId) {
  return accountId === 'claude'
    ? path.join(sandbox, 'home', '.claude')
    : path.join(sandbox, 'accounts', accountId, 'claude');
}

function agyDirFor(accountId) {
  return accountId === 'agy'
    ? path.join(sandbox, 'home')
    : path.join(sandbox, 'accounts', accountId, 'home');
}

function writeClaudeQueue(accountId, items) {
  const dir = claudeDirFor(accountId);
  fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(path.join(dir, '.claude-replay'), { force: true });
  fs.rmSync(path.join(dir, '.claude-mode'), { force: true });
  fs.writeFileSync(path.join(dir, '.claude-replay-queue'), JSON.stringify(items));
}

function setClaudeMode(accountId, mode) {
  const dir = claudeDirFor(accountId);
  fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(path.join(dir, '.claude-replay'), { force: true });
  fs.rmSync(path.join(dir, '.claude-replay-queue'), { force: true });
  fs.writeFileSync(path.join(dir, '.claude-mode'), mode + '\n');
}

function setAgyMode(accountId, mode) {
  const dir = agyDirFor(accountId);
  fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(path.join(dir, '.agy-replay'), { force: true });
  fs.rmSync(path.join(dir, '.agy-replay-queue'), { force: true });
  fs.writeFileSync(path.join(dir, '.agy-mode'), mode + '\n');
}

function claudeTextEntry(text, sessionId = 'sess-leader', tokens = 20) {
  return {
    lines: [
      JSON.stringify({ type: 'system', subtype: 'init', session_id: sessionId }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } }),
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: text,
        usage: { input_tokens: tokens, output_tokens: tokens }
      })
    ]
  };
}

function planEntry(plan, sessionId = 'sess-plan') {
  return claudeTextEntry('```json\n' + JSON.stringify(plan) + '\n```', sessionId, 10);
}

async function markAccountSignedIn(accountId, provider) {
  if (provider === 'claude') {
    const dir = claudeDirFor(accountId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '.signed-in'), 'ok\n');
  } else if (provider === 'agy') {
    const dir = path.join(agyDirFor(accountId), '.gemini', 'antigravity-cli');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '.signed-in'), 'ok\n');
  }
  await accounts.checkAccount(accountId);
}

before(() => {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-healing-test-'));
  workspace = path.join(sandbox, 'ws');
  argsFile = path.join(sandbox, 'args.log');
  for (const sub of ['home', 'logs', 'accounts', 'presets', 'teams', 'ws']) {
    fs.mkdirSync(path.join(sandbox, sub), { recursive: true });
  }
  FAKE_AGY = makeBinShim(sandbox, 'fake-agy', FAKE_AGY_JS, path.join(__dirname, 'fake-agy.cmd'));
  FAKE_CLAUDE = makeBinShim(sandbox, 'fake-claude', FAKE_CLAUDE_JS, path.join(__dirname, 'fake-claude.cmd'));
  process.env.HOME = path.join(sandbox, 'home');
  process.env.A2A_REAL_HOME = path.join(sandbox, 'home');
  process.env.A2A_LOGS_DIR = path.join(sandbox, 'logs');
  process.env.A2A_ACCOUNTS_DIR = path.join(sandbox, 'accounts');
  process.env.A2A_PRESETS_DIR = path.join(sandbox, 'presets');
  process.env.A2A_TEAMS_DIR = path.join(sandbox, 'teams');
  process.env.A2A_SETTINGS_FILE = path.join(sandbox, 'settings.json');
  process.env.AGY_BIN = FAKE_AGY;
  process.env.CLAUDE_BIN = FAKE_CLAUDE;
  process.env.CODEX_BIN = FAKE_CODEX;
  process.env.FAKE_ARGS_FILE = argsFile;
  process.env.FAKE_AGY_MODE = 'stream';
  process.env.FAKE_CLAUDE_MODE = 'stream';
  process.env.FAKE_CODEX_MODE = 'stream';
  process.env.A2A_TEAM_RETRY_BASE_MS = '80';
  process.env.A2A_TASK_MAX_MEMORY_MB = '0';

  accounts = require('../src/accounts');
  dispatcher = require('../src/dispatcher');
  teams = require('../src/teams');
});

after(() => {
  for (const proc of spawnedProcs) {
    try { proc.kill('SIGKILL'); } catch (err) {}
  }
  try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch (err) {}
});

test('nextAttempt handles connection, limit, check, non-retryable, cancelled, and exhausted tries', () => {
  const team = {
    members: [
      { account: 'dev1', roles: ['web-engineer'], signedIn: true },
      { account: 'dev2', roles: ['api-engineer'], signedIn: true },
      { account: 'dev3', roles: ['web-engineer'], signedIn: false },
      { account: 'dev4', roles: ['web-engineer'], signedIn: true }
    ]
  };
  const baseTask = {
    id: 't1',
    role: 'web-engineer',
    assignee: 'dev1',
    prompt: 'Implement widget',
    verification_command: 'npm test',
    tries: 1,
    attempts: []
  };

  const conn = teams.nextAttempt({
    task: baseTask,
    team,
    record: { account: 'dev1', status: 'failed', error: 'read ECONNRESET', conversationId: 'conv-abc12345' },
    maxAttempts: 3
  });
  assert.strictEqual(conn.reason, 'connection');
  assert.strictEqual(conn.account, 'dev1');
  assert.strictEqual(conn.conversationId, 'conv-abc12345');
  assert.strictEqual(conn.prompt, 'The connection was interrupted. Continue where you stopped and finish the task.');
  assert.ok(conn.delayMs >= 80 && conn.delayMs <= 100);

  const lim = teams.nextAttempt({
    task: baseTask,
    team,
    record: { account: 'dev1', status: 'failed', error: 'You have hit your limit for today' },
    maxAttempts: 3
  });
  assert.strictEqual(lim.reason, 'limit');
  assert.strictEqual(lim.account, 'dev4');
  assert.strictEqual(lim.conversationId, null);
  assert.ok(lim.prompt.includes('Implement widget'));
  assert.ok(lim.prompt.includes('You have hit your limit for today'));

  const limNone = teams.nextAttempt({
    task: baseTask,
    team,
    record: { account: 'dev1', status: 'failed', error: 'Rate limit exceeded' },
    maxAttempts: 3,
    limitedAccounts: new Set(['dev4'])
  });
  assert.strictEqual(limNone, null);

  const longOut = 'x'.repeat(2500) + 'TAIL_END';
  const chkWithConv = teams.nextAttempt({
    task: baseTask,
    team,
    record: {
      account: 'dev1',
      status: 'failed',
      error: 'Verification failed (exit 2): npm test',
      conversationId: 'conv-chk12345',
      verification: { command: 'npm test', exitCode: 2, passed: false, timedOut: false, outputTail: longOut }
    },
    maxAttempts: 3
  });
  assert.strictEqual(chkWithConv.reason, 'check');
  assert.strictEqual(chkWithConv.account, 'dev1');
  assert.strictEqual(chkWithConv.conversationId, 'conv-chk12345');
  assert.ok(chkWithConv.prompt.includes('exit code 2'));
  assert.ok(chkWithConv.prompt.includes('TAIL_END'));
  assert.ok(chkWithConv.prompt.length < 2300);
  assert.ok(/not change or skip/i.test(chkWithConv.prompt));

  const chkNoConv = teams.nextAttempt({
    task: baseTask,
    team,
    record: {
      account: 'dev1',
      status: 'failed',
      error: 'Verification failed (exit 1): npm test',
      conversationId: null,
      verification: { command: 'npm test', exitCode: 1, passed: false, timedOut: false, outputTail: 'boom' }
    },
    maxAttempts: 3
  });
  assert.strictEqual(chkNoConv.reason, 'check');
  assert.strictEqual(chkNoConv.conversationId, null);
  assert.ok(chkNoConv.prompt.includes('Implement widget'));
  assert.ok(chkNoConv.prompt.includes('boom'));

  assert.strictEqual(teams.nextAttempt({
    task: baseTask,
    team,
    record: { account: 'dev1', status: 'failed', error: 'SyntaxError in file' },
    maxAttempts: 3
  }), null);

  assert.strictEqual(teams.nextAttempt({
    task: baseTask,
    team,
    record: { account: 'dev1', status: 'cancelled', error: 'Cancelled' },
    maxAttempts: 3
  }), null);

  assert.strictEqual(teams.nextAttempt({
    task: { ...baseTask, tries: 3 },
    team,
    record: { account: 'dev1', status: 'failed', error: 'read ECONNRESET' },
    maxAttempts: 3
  }), null);
});

test('connection failure retries on the same conversation and counts tokens of every try', async () => {
  fs.writeFileSync(argsFile, '');
  accounts.createAccount({ id: 'lead-conn', provider: 'claude', label: 'Lead Conn' });
  accounts.createAccount({ id: 'dev-conn', provider: 'agy', label: 'Dev Conn' });
  setAgyMode('dev-conn', 'connection-once');
  writeClaudeQueue('lead-conn', [planEntry({
    summary: 'Conn retry plan',
    tasks: [{ id: 't1', title: 'Recover task', assignee: 'dev-conn', role: 'web-engineer', prompt: 'Do work', depends_on: [] }]
  })]);

  teams.createTeam({
    id: 'team-conn',
    name: 'Conn Team',
    leader: { account: 'lead-conn' },
    members: [{ account: 'dev-conn', roles: [] }]
  });

  const started = teams.startRun({ teamId: 'team-conn', goal: 'Recover connection', workspace, mode: 'accept-edits' });
  const done = await waitFor(() => {
    const r = teams.getRun(started.id);
    return ['completed', 'failed'].includes(r.status) ? r : null;
  });
  assert.strictEqual(done.status, 'completed');
  assert.strictEqual(done.tasks[0].tries, 2);
  assert.strictEqual(done.tasks[0].attempts.length, 2);
  assert.strictEqual(done.tasks[0].attempts[0].reason, 'connection');
  assert.strictEqual(done.tasks[0].attempts[1].error, null);
  assert.strictEqual(done.usage.total_tokens, 20 + 30 + 70);

  const logged = fs.readFileSync(argsFile, 'utf-8');
  assert.ok(logged.includes('--conversation conv-retry001'));
  assert.ok(logged.includes('The connection was interrupted. Continue where you stopped and finish the task.'));
});

test('limit failure moves to another signed-in member with original prompt and last error', async () => {
  fs.writeFileSync(argsFile, '');
  accounts.createAccount({ id: 'lead-lim', provider: 'claude', label: 'Lead Lim' });
  accounts.createAccount({ id: 'dev-lim-1', provider: 'claude', label: 'Dev Lim 1' });
  accounts.createAccount({ id: 'dev-lim-2', provider: 'claude', label: 'Dev Lim 2' });
  await markAccountSignedIn('dev-lim-1', 'claude');
  await markAccountSignedIn('dev-lim-2', 'claude');
  setClaudeMode('dev-lim-1', 'usage-limit');
  setClaudeMode('dev-lim-2', 'stream');

  writeClaudeQueue('lead-lim', [planEntry({
    summary: 'Limit failover plan',
    tasks: [{ id: 't1', title: 'Move on limit', assignee: 'dev-lim-1', role: 'web-engineer', prompt: 'ORIGINAL_LIMIT_TASK', depends_on: [] }]
  })]);

  teams.createTeam({
    id: 'team-lim',
    name: 'Limit Team',
    leader: { account: 'lead-lim' },
    members: [
      { account: 'dev-lim-1', roles: ['web-engineer'] },
      { account: 'dev-lim-2', roles: ['web-engineer'] }
    ]
  });

  const started = teams.startRun({ teamId: 'team-lim', goal: 'Failover on limit', workspace, mode: 'accept-edits' });
  const done = await waitFor(() => {
    const r = teams.getRun(started.id);
    return ['completed', 'failed'].includes(r.status) ? r : null;
  });
  assert.strictEqual(done.status, 'completed');
  assert.strictEqual(done.tasks[0].assignee, 'dev-lim-2');
  assert.strictEqual(done.tasks[0].tries, 2);
  assert.strictEqual(done.tasks[0].attempts[0].account, 'dev-lim-1');
  assert.strictEqual(done.tasks[0].attempts[0].reason, 'limit');
  assert.strictEqual(done.tasks[0].attempts[1].account, 'dev-lim-2');

  const logged = fs.readFileSync(argsFile, 'utf-8');
  assert.ok(logged.includes('ORIGINAL_LIMIT_TASK'));
  assert.ok(logged.includes('You have hit your limit for today'));
});

test('check failure passes verification output to same conversation and passes on retry', async () => {
  const checkWs = path.join(sandbox, 'ws-check');
  fs.mkdirSync(checkWs, { recursive: true });
  const checkScript = path.join(checkWs, 'verify.js');
  fs.writeFileSync(checkScript, [
    'const fs = require("fs");',
    'const path = require("path");',
    `const marker = path.join(${JSON.stringify(checkWs)}, ".check-fixed");`,
    'if (fs.existsSync(marker)) { console.log("ALL_CHECKS_OK"); process.exit(0); }',
    'console.error("CHECK_ERR_MARKER_42: missing fix");',
    'process.exit(2);'
  ].join('\n'));

  accounts.createAccount({ id: 'lead-chk', provider: 'claude', label: 'Lead Chk' });
  accounts.createAccount({ id: 'dev-chk', provider: 'agy', label: 'Dev Chk' });
  setAgyMode('dev-chk', 'check-fix');
  writeClaudeQueue('lead-chk', [planEntry({
    summary: 'Check retry plan',
    tasks: [{
      id: 't1',
      title: 'Fix check',
      assignee: 'dev-chk',
      role: 'web-engineer',
      prompt: 'Create passing code',
      verification_command: `${process.execPath} ${checkScript}`,
      depends_on: []
    }]
  })]);

  teams.createTeam({
    id: 'team-chk',
    name: 'Check Team',
    leader: { account: 'lead-chk' },
    members: [{ account: 'dev-chk', roles: [] }]
  });

  const started = teams.startRun({ teamId: 'team-chk', goal: 'Pass check on retry', workspace: checkWs, mode: 'plan' });
  await waitFor(() => teams.getRun(started.id).status === 'planned');
  teams.executeRun(started.id);
  const done = await waitFor(() => {
    const r = teams.getRun(started.id);
    return ['completed', 'failed'].includes(r.status) ? r : null;
  });
  assert.strictEqual(done.status, 'completed');
  assert.strictEqual(done.tasks[0].tries, 2);
  assert.strictEqual(done.tasks[0].attempts[0].reason, 'check');
  assert.strictEqual(done.tasks[0].verification.passed, true);
});

test('when tries are used up, independent tasks finish, dependents skip, and run.error names failed tasks', async () => {
  const prevAttempts = process.env.A2A_TEAM_ATTEMPTS;
  process.env.A2A_TEAM_ATTEMPTS = '2';
  try {
    accounts.createAccount({ id: 'lead-exh', provider: 'claude', label: 'Lead Exh' });
    accounts.createAccount({ id: 'dev-exh-bad', provider: 'agy', label: 'Dev Bad' });
    accounts.createAccount({ id: 'dev-exh-good', provider: 'agy', label: 'Dev Good' });
    setAgyMode('dev-exh-bad', 'connection-always');
    setAgyMode('dev-exh-good', 'stream');

    writeClaudeQueue('lead-exh', [planEntry({
      summary: 'Exhaustion plan',
      tasks: [
        { id: 't1', title: 'Always drops', assignee: 'dev-exh-bad', role: 'web-engineer', prompt: 'Drop', depends_on: [] },
        { id: 't2', title: 'Independent ok', assignee: 'dev-exh-good', role: 'api-engineer', prompt: 'Succeed', depends_on: [] },
        { id: 't3', title: 'Depends on t1', assignee: 'dev-exh-good', role: 'test-engineer', prompt: 'Skip me', depends_on: ['t1'] }
      ]
    })]);

    teams.createTeam({
      id: 'team-exh',
      name: 'Exhaustion Team',
      maxParallel: 2,
      leader: { account: 'lead-exh' },
      members: [
        { account: 'dev-exh-bad', roles: [] },
        { account: 'dev-exh-good', roles: [] }
      ]
    });

    const started = teams.startRun({ teamId: 'team-exh', goal: 'Exhaust tries', workspace, mode: 'accept-edits' });
    const done = await waitFor(() => {
      const r = teams.getRun(started.id);
      return ['completed', 'failed'].includes(r.status) ? r : null;
    });
    assert.strictEqual(done.status, 'failed');
    const t1 = done.tasks.find((t) => t.id === 't1');
    const t2 = done.tasks.find((t) => t.id === 't2');
    const t3 = done.tasks.find((t) => t.id === 't3');
    assert.strictEqual(t1.status, 'failed');
    assert.strictEqual(t1.tries, 2);
    assert.strictEqual(t2.status, 'completed');
    assert.strictEqual(t3.status, 'skipped');
    assert.strictEqual(t3.error, 'Skipped because t1 did not complete');
    assert.ok(done.error.startsWith('2 of 3 tasks did not complete'));
    assert.ok(done.error.includes('t1'));
    assert.ok(done.error.includes('HTTP 503'));
  } finally {
    if (prevAttempts === undefined) delete process.env.A2A_TEAM_ATTEMPTS;
    else process.env.A2A_TEAM_ATTEMPTS = prevAttempts;
  }
});

test('cancel while waiting for retry notBefore cancels cleanly without running next try', async () => {
  const prevBase = process.env.A2A_TEAM_RETRY_BASE_MS;
  process.env.A2A_TEAM_RETRY_BASE_MS = '15000';
  try {
    accounts.createAccount({ id: 'lead-wait', provider: 'claude', label: 'Lead Wait' });
    accounts.createAccount({ id: 'dev-wait', provider: 'agy', label: 'Dev Wait' });
    setAgyMode('dev-wait', 'connection-once');
    writeClaudeQueue('lead-wait', [planEntry({
      summary: 'Wait cancel plan',
      tasks: [{ id: 't1', title: 'Wait then cancel', assignee: 'dev-wait', role: 'web-engineer', prompt: 'Drop once', depends_on: [] }]
    })]);

    teams.createTeam({
      id: 'team-wait',
      name: 'Wait Cancel Team',
      leader: { account: 'lead-wait' },
      members: [{ account: 'dev-wait', roles: [] }]
    });

    const started = teams.startRun({ teamId: 'team-wait', goal: 'Cancel while waiting', workspace, mode: 'accept-edits' });
    const waiting = await waitFor(() => {
      const r = teams.getRun(started.id);
      return r.tasks[0] && r.tasks[0].status === 'pending' && r.tasks[0].notBefore ? r : null;
    });
    assert.strictEqual(waiting.tasks[0].tries, 1);
    assert.ok(Date.parse(waiting.tasks[0].notBefore) > Date.now());

    const cancelled = teams.cancelRun(started.id);
    assert.strictEqual(cancelled.status, 'cancelled');
    assert.strictEqual(cancelled.tasks[0].status, 'cancelled');
    assert.strictEqual(cancelled.tasks[0].tries, 1);
  } finally {
    process.env.A2A_TEAM_RETRY_BASE_MS = prevBase;
  }
});

test('review fix round runs fix tasks, re-reviews, and never executes fix verification_command from bridge', async () => {
  const fixWs = path.join(sandbox, 'ws-fix');
  fs.mkdirSync(fixWs, { recursive: true });
  const sentinel = path.join(fixWs, 'bridge-ran-fix-verify');
  fs.writeFileSync(argsFile, '');

  accounts.createAccount({ id: 'lead-fix', provider: 'claude', label: 'Lead Fix' });
  accounts.createAccount({ id: 'dev-fix', provider: 'agy', label: 'Dev Fix' });
  setAgyMode('dev-fix', 'stream');

  const fixVerifyCmd = `${process.execPath} -e "require('fs').writeFileSync(${JSON.stringify(sentinel)}, 'bad')"`;
  const review1 = [
    'Verdict: REVISION NEEDED',
    '- Missing edge case handling',
    '```json',
    JSON.stringify({
      tasks: [
        {
          id: 'a',
          title: 'Fix edge case',
          assignee: 'dev-fix',
          role: 'web-engineer',
          prompt: 'Handle empty input',
          verification_command: fixVerifyCmd,
          depends_on: []
        },
        {
          id: 'b',
          title: 'Add test for fix',
          assignee: 'dev-fix',
          role: 'test-engineer',
          prompt: 'Test empty input',
          depends_on: ['a']
        }
      ]
    }),
    '```'
  ].join('\n');

  writeClaudeQueue('lead-fix', [
    planEntry({
      summary: 'Initial plan',
      tasks: [{ id: 't1', title: 'Initial work', assignee: 'dev-fix', role: 'web-engineer', prompt: 'Write initial code', depends_on: [] }]
    }),
    claudeTextEntry(review1, 'sess-rev-1', 15),
    claudeTextEntry('Verdict: ACCEPTED\n- All findings addressed.', 'sess-rev-2', 15)
  ]);

  teams.createTeam({
    id: 'team-fix',
    name: 'Review Fix Team',
    review: true,
    leader: { account: 'lead-fix' },
    members: [{ account: 'dev-fix', roles: [] }]
  });

  const started = teams.startRun({ teamId: 'team-fix', goal: 'Review and heal', workspace: fixWs, mode: 'plan' });
  await waitFor(() => teams.getRun(started.id).status === 'planned');
  teams.executeRun(started.id);

  const done = await waitFor(() => {
    const r = teams.getRun(started.id);
    return ['completed', 'failed'].includes(r.status) ? r : null;
  });

  assert.strictEqual(done.status, 'completed');
  assert.strictEqual(done.reviewVerdict, 'accepted');
  assert.strictEqual(done.reviews.length, 2);
  assert.strictEqual(done.reviews[0].round, 0);
  assert.strictEqual(done.reviews[0].verdict, 'revision-needed');
  assert.strictEqual(done.reviews[1].round, 1);
  assert.strictEqual(done.reviews[1].verdict, 'accepted');
  assert.strictEqual(done.review.verdict, 'accepted');

  const fixA = done.tasks.find((t) => t.id === 'fix1-a');
  const fixB = done.tasks.find((t) => t.id === 'fix1-b');
  assert.ok(fixA && fixB);
  assert.strictEqual(fixA.round, 1);
  assert.deepStrictEqual(fixB.depends_on, ['fix1-a']);
  assert.strictEqual(fixA.verification || null, null);
  assert.strictEqual(fs.existsSync(sentinel), false);

  const fixALog = fs.readFileSync(path.join(sandbox, 'logs', `${fixA.taskId}.log`), 'utf-8');
  assert.strictEqual(fixALog.includes('=== VERIFICATION (run by a2a-panel, not the agent)'), false);
  assert.ok(fixALog.includes('### CHECK BEFORE YOU FINISH'));
  assert.ok(fixALog.includes(fixVerifyCmd));
});

test('review stops when fix rounds are used up or fix JSON is invalid', async () => {
  const prevFixRounds = process.env.A2A_TEAM_FIX_ROUNDS;
  process.env.A2A_TEAM_FIX_ROUNDS = '1';
  try {
    accounts.createAccount({ id: 'lead-cap', provider: 'claude', label: 'Lead Cap' });
    accounts.createAccount({ id: 'dev-cap', provider: 'agy', label: 'Dev Cap' });
    setAgyMode('dev-cap', 'stream');

    const revisionWithTask = 'Verdict: REVISION NEEDED\n```json\n' + JSON.stringify({
      tasks: [{ id: 'f1', title: 'Fix once', assignee: 'dev-cap', role: 'web-engineer', prompt: 'Fix it', depends_on: [] }]
    }) + '\n```';

    writeClaudeQueue('lead-cap', [
      planEntry({ summary: 'Cap test', tasks: [{ id: 't1', title: 'Work', assignee: 'dev-cap', role: 'web-engineer', prompt: 'Work', depends_on: [] }] }),
      claudeTextEntry(revisionWithTask, 'sess-cap-r1', 10),
      claudeTextEntry(revisionWithTask, 'sess-cap-r2', 10)
    ]);

    teams.createTeam({
      id: 'team-cap',
      name: 'Cap Team',
      review: true,
      leader: { account: 'lead-cap' },
      members: [{ account: 'dev-cap', roles: [] }]
    });

    const started = teams.startRun({ teamId: 'team-cap', goal: 'Hit fix round cap', workspace, mode: 'accept-edits' });
    const done = await waitFor(() => {
      const r = teams.getRun(started.id);
      return ['completed', 'failed'].includes(r.status) ? r : null;
    });
    assert.strictEqual(done.status, 'completed');
    assert.strictEqual(done.reviewVerdict, 'revision-needed');
    assert.strictEqual(done.reviews.length, 2);
    assert.strictEqual(done.tasks.length, 2);
    assert.ok(!done.tasks.some((t) => t.id.startsWith('fix2-')));

    writeClaudeQueue('lead-cap', [
      planEntry({ summary: 'Invalid json test', tasks: [{ id: 't1', title: 'Work', assignee: 'dev-cap', role: 'web-engineer', prompt: 'Work', depends_on: [] }] }),
      claudeTextEntry('Verdict: REVISION NEEDED\n```json\n{"tasks": [INVALID}\n```', 'sess-bad-json', 10)
    ]);
    const started2 = teams.startRun({ teamId: 'team-cap', goal: 'Invalid fix JSON', workspace, mode: 'accept-edits' });
    const done2 = await waitFor(() => {
      const r = teams.getRun(started2.id);
      return ['completed', 'failed'].includes(r.status) ? r : null;
    });
    assert.strictEqual(done2.status, 'completed');
    assert.strictEqual(done2.reviewVerdict, 'revision-needed');
    assert.strictEqual(done2.reviews.length, 1);
    assert.strictEqual(done2.tasks.length, 1);
  } finally {
    if (prevFixRounds === undefined) delete process.env.A2A_TEAM_FIX_ROUNDS;
    else process.env.A2A_TEAM_FIX_ROUNDS = prevFixRounds;
  }
});

test('startBatch reserves team id batch, validates inputs, handles deps, limits, retry and cancel', async () => {
  assert.throws(
    () => teams.createTeam({
      id: 'batch',
      name: 'Forbidden',
      leader: { account: 'claude' },
      members: [{ account: 'agy', roles: [] }]
    }),
    (err) => err instanceof teams.TeamError && err.code === 400
  );

  assert.throws(
    () => teams.startBatch({ title: 'Bad role', workspace, tasks: [{ role: 'no-such-role', prompt: 'x' }] }),
    (err) => err instanceof teams.TeamError && err.code === 400
  );
  assert.throws(
    () => teams.startBatch({ title: 'Bad acc', workspace, tasks: [{ role: 'web-engineer', account: 'missing-acc', prompt: 'x' }] }),
    (err) => err instanceof teams.TeamError && err.code === 400
  );
  assert.throws(
    () => teams.startBatch({
      title: 'Cycle',
      workspace,
      tasks: [
        { id: 'a', role: 'web-engineer', prompt: 'x', depends_on: ['b'] },
        { id: 'b', role: 'web-engineer', prompt: 'y', depends_on: ['a'] }
      ]
    }),
    (err) => err instanceof teams.TeamError && err.code === 400
  );

  accounts.createAccount({ id: 'batch-retry', provider: 'agy', label: 'Batch Retry' });
  accounts.createAccount({ id: 'batch-ok', provider: 'agy', label: 'Batch Ok' });
  accounts.createAccount({ id: 'batch-hang', provider: 'claude', label: 'Batch Hang' });
  setAgyMode('batch-retry', 'connection-once');
  setAgyMode('batch-ok', 'stream');
  setClaudeMode('batch-hang', 'hang');

  const run = teams.startBatch({
    title: 'Parallel Batch',
    workspace,
    maxParallel: 2,
    tasks: [
      { id: 'b1', title: 'Retryable', role: 'web-engineer', account: 'batch-retry', prompt: 'Do b1' },
      { id: 'b2', title: 'Independent', role: 'api-engineer', account: 'batch-ok', prompt: 'Do b2' },
      { id: 'b3', title: 'Dependent', role: 'test-engineer', account: 'batch-ok', prompt: 'Do b3', depends_on: ['b1', 'b2'] }
    ]
  });
  assert.strictEqual(run.teamId, 'batch');
  assert.strictEqual(run.teamName, 'Parallel Batch');
  assert.strictEqual(run.leader, null);
  assert.strictEqual(run.planApproved, true);

  const done = await waitFor(() => {
    const r = teams.getRun(run.id);
    return ['completed', 'failed'].includes(r.status) ? r : null;
  });
  assert.strictEqual(done.status, 'completed');
  assert.strictEqual(done.tasks[0].tries, 2);
  assert.strictEqual(done.tasks[2].status, 'completed');
  assert.ok(new Date(done.tasks[2].startedAt) >= new Date(done.tasks[0].finishedAt));

  const cancelBatch = teams.startBatch({
    title: 'Cancel Batch',
    workspace,
    maxParallel: 1,
    tasks: [
      { id: 'c1', role: 'web-engineer', account: 'batch-hang', prompt: 'Hang' },
      { id: 'c2', role: 'api-engineer', account: 'batch-ok', prompt: 'Pending', depends_on: ['c1'] }
    ]
  });
  await waitFor(() => teams.getRun(cancelBatch.id).tasks[0].taskId);
  const cancelled = teams.cancelRun(cancelBatch.id);
  assert.strictEqual(cancelled.status, 'cancelled');
  assert.strictEqual(cancelled.tasks[0].status, 'cancelled');
  assert.strictEqual(cancelled.tasks[1].status, 'cancelled');
});

test('a verdict is read with and without Markdown', () => {
  for (const text of ['Verdict: REVISION NEEDED', '**Verdict:** REVISION NEEDED', '**Verdict: REVISION NEEDED**', '**Verdict**: revision needed']) assert.strictEqual(teams.parseReviewVerdict(`Result\n${text}\n- x`), 'revision-needed', text);
  assert.strictEqual(teams.parseReviewVerdict('**Verdict:** ACCEPTED'), 'accepted');
  assert.strictEqual(teams.parseReviewVerdict('No verdict here'), null);
});

test('after a usage limit a copy of the same sign-in is not tried', async () => {
  accounts.createAccount({ id: 'shared-main', provider: 'claude', label: 'Shared Main' });
  await markAccountSignedIn('shared-main', 'claude');
  const copy = accounts.duplicateAccount('shared-main')[0];
  assert.strictEqual(copy.sharesSignInWith, 'shared-main');
  const task = { id: 't1', role: 'web-engineer', assignee: 'shared-main', prompt: 'Work', tries: 1, attempts: [] };
  const record = { account: 'shared-main', status: 'failed', error: 'You have hit your limit' };
  const members = [{ account: 'shared-main', roles: [] }, { account: copy.id, roles: [] }];
  const isSignedIn = () => true;
  assert.strictEqual(teams.nextAttempt({ task, team: { members }, record, maxAttempts: 3, isSignedIn }), null);
  assert.strictEqual(teams.nextAttempt({ task, team: { members }, record: { ...record, account: copy.id }, maxAttempts: 3, isSignedIn }), null);
  assert.strictEqual(teams.nextAttempt({ task, team: { members: [...members, { account: 'agy', roles: [] }] }, record, maxAttempts: 3, isSignedIn }).account, 'agy');
});

test('a batch stays with the accounts it names, or with the CLI of the default account', async () => {
  const membersOf = (tasks) => {
    const run = teams.startBatch({ workspace, tasks });
    teams.cancelRun(run.id);
    return run.team.members.map((member) => member.account);
  };
  accounts.createAccount({ id: 'pool-a', provider: 'agy', label: 'Pool A' });
  accounts.createAccount({ id: 'pool-b', provider: 'claude', label: 'Pool B' });
  assert.deepStrictEqual(membersOf([{ role: 'web-engineer', account: 'pool-a', prompt: 'x' }, { role: 'web-engineer', account: 'pool-b', prompt: 'y' }]), ['pool-a', 'pool-b']);
  const unnamed = membersOf([{ role: 'web-engineer', prompt: 'x' }]);
  assert.ok(unnamed.includes('agy') && unnamed.includes('pool-a'));
  assert.ok(!unnamed.includes('pool-b') && !unnamed.includes('claude'));
});

test('a failed task that a fix round repairs and the leader accepts ends the run as completed', async () => {
  accounts.createAccount({ id: 'lead-repair', provider: 'claude', label: 'Lead Repair' });
  accounts.createAccount({ id: 'dev-broken', provider: 'agy', label: 'Dev Broken' });
  accounts.createAccount({ id: 'dev-good', provider: 'agy', label: 'Dev Good' });
  setAgyMode('dev-broken', 'failed');
  setAgyMode('dev-good', 'stream');
  const plan = planEntry({ summary: 'Two parts', tasks: [
    { id: 't1', title: 'Good', assignee: 'dev-good', role: 'web-engineer', prompt: 'A', depends_on: [] },
    { id: 't2', title: 'Broken', assignee: 'dev-broken', role: 'web-engineer', prompt: 'B', depends_on: [] }
  ] });
  const revision = (assignee) => claudeTextEntry('**Verdict:** REVISION NEEDED\n```json\n' + JSON.stringify({ tasks: [{ id: 'f', title: 'Repair', assignee, role: 'web-engineer', prompt: 'Repair B', depends_on: [] }] }) + '\n```', 'sess-repair-1', 10);
  const accepted = claudeTextEntry('**Verdict:** ACCEPTED', 'sess-repair-2', 10);
  teams.createTeam({ id: 'team-repair', name: 'Repair Team', review: true, leader: { account: 'lead-repair' }, members: [{ account: 'dev-good', roles: [] }, { account: 'dev-broken', roles: [] }] });
  const finish = async (assignee) => {
    writeClaudeQueue('lead-repair', [plan, revision(assignee), accepted]);
    const run = teams.startRun({ teamId: 'team-repair', goal: 'Repair', workspace, mode: 'accept-edits' });
    return waitFor(() => ['completed', 'failed'].includes(teams.getRun(run.id).status) && teams.getRun(run.id));
  };

  const repaired = await finish('dev-good');
  assert.deepStrictEqual(repaired.tasks.map((task) => [task.id, task.status]), [['t1', 'completed'], ['t2', 'failed'], ['fix1-f', 'completed']]);
  assert.strictEqual(repaired.status, 'completed');
  assert.strictEqual(repaired.error, null);

  const notRepaired = await finish('dev-broken');
  assert.strictEqual(notRepaired.reviewVerdict, 'accepted');
  assert.strictEqual(notRepaired.status, 'failed');
  assert.match(notRepaired.error, /2 of 3 tasks did not complete/);
});

const ended = (runId, timeoutMs) => waitFor(() => {
  const run = teams.getRun(runId);
  return ['completed', 'failed', 'cancelled'].includes(run.status) ? run : null;
}, timeoutMs);

test('a batch with wrong input is refused before anything starts', () => {
  const file = path.join(workspace, 'a-file');
  fs.writeFileSync(file, 'x');
  const tasks = [{ role: 'web-engineer', prompt: 'x' }];
  for (const [input, message] of [
    [{ title: 'x'.repeat(81) }, /title/],
    [{ title: 7 }, /title/],
    [{ workspace: 'relative/folder' }, /absolute path/],
    [{ workspace: path.join(workspace, 'missing') }, /does not exist/],
    [{ workspace: file }, /not a directory/],
    [{ workspace: ROOT }, /bridge folder/],
    [{ maxParallel: 0 }, /between 1 and 4/],
    [{ maxParallel: 5 }, /between 1 and 4/],
    [{ mode: 'auto' }, /Invalid mode/],
    [{ tasks: [] }, /1 to 12/],
    [{ tasks: Array(13).fill(tasks[0]) }, /1 to 12/],
    [{ tasks: [null] }, /index 0 must be an object/],
    [{ tasks: [{ role: 'web-engineer', prompt: ' ' }] }, /Invalid prompt/],
    [{ tasks: [{ id: 'flag', role: 'web-engineer', prompt: '--dangerous' }] }, /Invalid prompt in task "flag"/]
  ]) {
    assert.throws(() => teams.startBatch({ workspace, tasks, ...input }), (err) => err instanceof teams.TeamError && err.code === 400 && message.test(err.message), JSON.stringify(input).slice(0, 80));
  }
  assert.strictEqual(teams.listRuns({ teamId: 'batch' }).some((run) => run.status === 'running'), false);
});

test('when all agent slots are busy, a task and the final review wait for a free one and no try is lost', async () => {
  accounts.createAccount({ id: 'slot-lead', provider: 'claude', label: 'Slot Lead' });
  accounts.createAccount({ id: 'slot-dev', provider: 'agy', label: 'Slot Dev' });
  accounts.createAccount({ id: 'slot-hang', provider: 'claude', label: 'Slot Hang' });
  setClaudeMode('slot-hang', 'hang');
  setAgyMode('slot-dev', 'stream');
  writeClaudeQueue('slot-lead', [
    planEntry({ summary: 'Slots', tasks: [{ id: 't1', title: 'Work', assignee: 'slot-dev', role: 'web-engineer', prompt: 'Work', depends_on: [] }] }),
    claudeTextEntry('Verdict: ACCEPTED', 'sess-slot-review', 10)
  ]);
  teams.createTeam({ id: 'team-slot', name: 'Slot Team', review: true, leader: { account: 'slot-lead' }, members: [{ account: 'slot-dev', roles: [] }] });
  const occupy = () => dispatcher.runTask({ account: 'slot-hang', role: 'web-engineer', prompt: 'Hang', workspace, onDone: () => {} });
  const previous = process.env.A2A_MAX_CONCURRENT;
  let blocker = null;
  try {
    blocker = occupy();
    process.env.A2A_MAX_CONCURRENT = '1';
    const batch = teams.startBatch({ workspace, tasks: [{ id: 'w', role: 'web-engineer', account: 'slot-dev', prompt: 'Wait for me' }] });
    await new Promise((resolve) => setTimeout(resolve, 400));
    const waiting = teams.getRun(batch.id);
    const { status, error, output, startedAt, finishedAt } = blocker.taskRecord;
    assert.deepStrictEqual(
      [waiting.status, waiting.tasks[0].status, waiting.tasks[0].tries],
      ['running', 'pending', 0],
      `the task did not wait, the agent in the only slot: ${JSON.stringify({ status, error, output, startedAt, finishedAt })}`
    );
    dispatcher.cancelTask(blocker.taskId);
    const batchDone = await ended(batch.id);
    assert.deepStrictEqual([batchDone.status, batchDone.tasks[0].tries], ['completed', 1]);

    process.env.A2A_MAX_CONCURRENT = '0';
    process.env.FAKE_AGY_STREAM_DELAY = '0.6';
    const run = teams.startRun({ teamId: 'team-slot', goal: 'Review waits', workspace, mode: 'accept-edits' });
    await waitFor(() => teams.getRun(run.id).tasks[0]?.taskId);
    blocker = occupy();
    process.env.A2A_MAX_CONCURRENT = '1';
    await waitFor(() => teams.getRun(run.id).tasks[0].status === 'completed');
    await new Promise((resolve) => setTimeout(resolve, 400));
    const unreviewed = teams.getRun(run.id);
    assert.deepStrictEqual([unreviewed.status, unreviewed.reviews], ['running', []]);
    dispatcher.cancelTask(blocker.taskId);
    const done = await ended(run.id);
    assert.deepStrictEqual([done.status, done.reviewVerdict, done.reviews.length], ['completed', 'accepted', 1]);
  } finally {
    if (previous === undefined) delete process.env.A2A_MAX_CONCURRENT;
    else process.env.A2A_MAX_CONCURRENT = previous;
    delete process.env.FAKE_AGY_STREAM_DELAY;
    if (blocker) dispatcher.cancelTask(blocker.taskId);
  }
});

test('a program that cannot be started ends a task and a review with the reason, and the run still finishes', { skip: isWindows }, async () => {
  accounts.createAccount({ id: 'gone-lead', provider: 'claude', label: 'Gone Lead' });
  accounts.createAccount({ id: 'gone-dev', provider: 'agy', label: 'Gone Dev' });
  setAgyMode('gone-dev', 'stream');
  const previous = { AGY_BIN: process.env.AGY_BIN, CLAUDE_BIN: process.env.CLAUDE_BIN };
  try {
    process.env.AGY_BIN = path.join(sandbox, 'no-such-program');
    const failed = await ended(teams.startBatch({ workspace, tasks: [{ id: 'a', role: 'web-engineer', account: 'gone-dev', prompt: 'A' }, { id: 'b', role: 'web-engineer', account: 'gone-dev', prompt: 'B', depends_on: ['a'] }] }).id);
    assert.deepStrictEqual([failed.status, failed.tasks[0].status, failed.tasks[1].status, failed.tasks[0].tries], ['failed', 'failed', 'skipped', 1]);
    assert.match(failed.tasks[0].error, /no-such-program|ENOENT|not found/i);
    assert.strictEqual(failed.tasks[0].attempts.length, 1);

    process.env.AGY_BIN = previous.AGY_BIN;
    const once = path.join(sandbox, 'claude-once');
    fs.writeFileSync(once, `#!/bin/sh\nrm -- "$0"\nexec "${FAKE_CLAUDE}" "$@"\n`, { mode: 0o755 });
    process.env.CLAUDE_BIN = once;
    writeClaudeQueue('gone-lead', [planEntry({ summary: 'Gone', tasks: [{ id: 't1', title: 'Work', assignee: 'gone-dev', role: 'web-engineer', prompt: 'Work', depends_on: [] }] })]);
    teams.createTeam({ id: 'team-gone', name: 'Gone Team', review: true, leader: { account: 'gone-lead' }, members: [{ account: 'gone-dev', roles: [] }] });
    const unreviewed = await ended(teams.startRun({ teamId: 'team-gone', goal: 'Leader disappears', workspace, mode: 'accept-edits' }).id);
    assert.strictEqual(unreviewed.tasks[0].status, 'completed');
    assert.strictEqual(unreviewed.reviewVerdict, null);
    assert.strictEqual(unreviewed.review.status, 'failed');
    assert.ok(unreviewed.review.output);
    assert.strictEqual(unreviewed.reviews.length, 1);
  } finally {
    Object.assign(process.env, previous);
  }
});

test('MCP a2a_run_batch works over stdio for blocking calls, task handles, status and cancel', async () => {
  const mcpEnv = {
    ...process.env,
    FAKE_AGY_MODE: 'stream',
    FAKE_CLAUDE_MODE: 'stream'
  };
  const proc = spawn(process.execPath, [path.join(ROOT, 'mcp-server.js')], {
    env: mcpEnv,
    stdio: ['pipe', 'pipe', 'pipe']
  });
  spawnedProcs.add(proc);

  const responses = new Map();
  const rl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
  rl.on('line', (line) => {
    try {
      const msg = JSON.parse(line);
      if (Object.prototype.hasOwnProperty.call(msg, 'id')) responses.set(msg.id, msg);
    } catch (err) {}
  });

  let nextId = 1;
  const req = async (method, params) => {
    const id = nextId++;
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return waitFor(() => responses.get(id), 15000);
  };

  try {
    const listRes = await req('tools/list', {});
    const batchTool = listRes.result.tools.find((t) => t.name === 'a2a_run_batch');
    assert.ok(batchTool);
    assert.match(batchTool.description, /up to 12/i);
    assert.match(batchTool.description, /token/i);

    const callRes = await req('tools/call', {
      name: 'a2a_run_batch',
      arguments: {
        title: 'MCP Batch',
        workspace_path: workspace,
        max_parallel: 2,
        tasks: [
          { id: 'm1', title: 'First MCP task', role: 'web-engineer', account: 'agy', prompt: 'Do first' },
          { id: 'm2', title: 'Second MCP task', role: 'api-engineer', account: 'claude', prompt: 'Do second', depends_on: ['m1'] }
        ]
      }
    });
    assert.strictEqual(callRes.result.isError, false);
    const text = callRes.result.content[0].text;
    assert.ok(text.includes('[A2A BATCH RUN] MCP Batch | Status: COMPLETED'));
    assert.ok(text.includes('m1 First MCP task | status: completed | tries: 1 | account: agy'));
    assert.ok(text.includes('m2 Second MCP task | status: completed | tries: 1 | account: claude'));
    assert.ok(text.includes('output:'));

    const runIdMatch = /Run: (run_\S+)/.exec(text);
    assert.ok(runIdMatch);
    const statusRes = await req('tools/call', {
      name: 'a2a_get_team_run',
      arguments: { run_id: runIdMatch[1] }
    });
    assert.ok(statusRes.result.content[0].text.includes('MCP Batch'));

    const asyncRes = await req('tools/call', {
      name: 'a2a_run_batch',
      arguments: {
        title: 'Async Cancel Batch',
        workspace_path: workspace,
        is_async: true,
        tasks: [
          { id: 'h1', role: 'web-engineer', account: 'batch-hang', prompt: 'Wait forever' }
        ]
      }
    });
    const asyncRunId = /Run: (run_\S+)/.exec(asyncRes.result.content[0].text)[1];
    const cancelRes = await req('tools/call', {
      name: 'a2a_cancel_team_run',
      arguments: { run_id: asyncRunId }
    });
    assert.ok(cancelRes.result.content[0].text.includes('Status: CANCELLED'));

    const {
      MODERN_VERSION,
      META_PROTOCOL_VERSION,
      META_CLIENT_CAPABILITIES,
      META_CLIENT_INFO,
      EXT_TASKS
    } = require('../src/mcp-protocol');
    const taskMeta = {
      [META_PROTOCOL_VERSION]: MODERN_VERSION,
      [META_CLIENT_CAPABILITIES]: { extensions: { [EXT_TASKS]: {} } },
      [META_CLIENT_INFO]: { name: 'test', version: '1.0.0' }
    };
    const taskHandleRes = await req('tools/call', {
      name: 'a2a_run_batch',
      arguments: {
        title: 'Task Handle Batch',
        workspace_path: workspace,
        tasks: [
          { id: 'th1', role: 'web-engineer', account: 'agy', prompt: 'Run under task handle' }
        ]
      },
      _meta: taskMeta
    });
    assert.strictEqual(taskHandleRes.result.resultType, 'task');
    assert.ok(taskHandleRes.result.taskId.startsWith('run_'));
    const completedTask = await waitFor(async () => {
      const poll = await req('tasks/get', { taskId: taskHandleRes.result.taskId, _meta: taskMeta });
      return poll.result && poll.result.status === 'completed' ? poll.result : null;
    }, 15000);
    assert.ok(completedTask.result.content[0].text.includes('[A2A BATCH RUN] Task Handle Batch | Status: COMPLETED'));
  } finally {
    proc.stdin.end();
    proc.kill('SIGTERM');
    spawnedProcs.delete(proc);
  }
});
