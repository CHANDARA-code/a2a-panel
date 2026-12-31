const { test, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const TOKEN = 's'.repeat(64);
const cleanups = [];

after(() => {
  for (const fn of cleanups.reverse()) {
    try {
      fn();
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

test('1,000 accounts + 5,000 usage records respond fast in O(N) without CPU freeze or OOM', async () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-scale-1000-'));
  cleanups.push(() => fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const accountsDir = path.join(sandbox, 'accounts');
  const logsDir = path.join(sandbox, 'logs');
  fs.mkdirSync(accountsDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  fs.writeFileSync(path.join(sandbox, 'token'), TOKEN + '\n', { mode: 0o600 });

  // Seed 1,000 accounts across claude/codex/agy
  const accountsList = [];
  const providers = ['claude', 'codex', 'agy'];
  const nowIso = new Date().toISOString();
  for (let i = 0; i < 1000; i++) {
    accountsList.push({
      id: `acc-${i}`,
      provider: providers[i % 3],
      label: `Scale Account ${i}`,
      model: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      signedInHere: true,
      status: { state: 'signed-in', detail: 'OK', email: null, plan: null, checkedAt: nowIso, warning: null },
      limits: null,
      budget: i % 5 === 0 ? { period: 'month', tokens: 1000000, stop: false } : null
    });
  }
  fs.writeFileSync(
    path.join(accountsDir, 'accounts.json'),
    JSON.stringify({ accounts: accountsList, systemStatus: {}, systemLimits: {}, systemBudgets: {}, systemIdentities: {} })
  );

  // Seed 5,000 usage records spread across the 1,000 accounts over recent days
  const lines = [];
  const baseMs = Date.now();
  for (let i = 0; i < 5000; i++) {
    const at = new Date(baseMs - (i % 14) * 86400000).toISOString();
    lines.push(
      JSON.stringify({
        taskId: `a2a_scale_${i}`,
        role: 'web-engineer',
        account: `acc-${i % 1000}`,
        provider: providers[i % 3],
        model: 'claude-sonnet',
        at,
        usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150, cost_usd: 0.001 }
      })
    );
  }
  fs.writeFileSync(path.join(logsDir, 'usage.jsonl'), lines.join('\n') + '\n');

  const port = await freePort();
  const proc = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: {
      ...process.env,
      A2A_PORT: String(port),
      A2A_HOME: sandbox,
      A2A_ACCOUNTS_DIR: accountsDir,
      A2A_LOGS_DIR: logsDir,
      A2A_TOKEN_FILE: path.join(sandbox, 'token'),
      A2A_UPDATE_CHECK: '0'
    },
    stdio: 'ignore'
  });
  cleanups.push(() => {
    try {
      proc.kill('SIGKILL');
    } catch (err) {}
  });

  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/health`)).ok) break;
    } catch (err) {}
    await new Promise((r) => setTimeout(r, 100));
  }

  // Warm + timed GET /api/accounts with 1,003 accounts
  const t1 = Date.now();
  const accRes = await fetch(`${base}/api/accounts`);
  assert.strictEqual(accRes.status, 200);
  const accBody = await accRes.json();
  const accMs = Date.now() - t1;
  assert.strictEqual(accBody.accounts.length, 1003);
  assert.ok(accMs < 2000, `GET /api/accounts for 1,000 accounts took too long: ${accMs}ms`);

  // Second warm call should be super fast (cached avatars + indexed usage)
  const t2 = Date.now();
  const accRes2 = await fetch(`${base}/api/accounts`);
  assert.strictEqual(accRes2.status, 200);
  const accMs2 = Date.now() - t2;
  assert.ok(accMs2 < 1000, `Warm GET /api/accounts took too long: ${accMs2}ms`);

  // Timed GET /api/usage/accounts across 1,003 accounts x 5,000 records
  const t3 = Date.now();
  const usageRes = await fetch(`${base}/api/usage/accounts?days=30`);
  assert.strictEqual(usageRes.status, 200);
  const usageBody = await usageRes.json();
  const usageMs = Date.now() - t3;
  assert.strictEqual(usageBody.accounts.length, 1003);
  assert.strictEqual(usageBody.totals.tasks, 5000);
  assert.ok(usageMs < 2000, `GET /api/usage/accounts for 1,000 accounts x 5,000 records took too long: ${usageMs}ms`);
});

test('long-running 8-hour simulation: pruneCompletedTasks bounds activeTasks memory and preserves running tasks', () => {
  const { activeTasks, pruneCompletedTasks } = require('../src/dispatcher');
  activeTasks.clear();

  // Simulate 1 running task + 500 finished tasks (each 100 KB output = 50 MB raw)
  activeTasks.set('a2a_live_running', { id: 'a2a_live_running', status: 'running', output: 'live' });
  const bigOutput = 'x'.repeat(100000);
  for (let i = 0; i < 500; i++) {
    activeTasks.set(`a2a_done_${i}`, { id: `a2a_done_${i}`, status: 'completed', output: bigOutput });
  }

  pruneCompletedTasks();

  // Running task MUST survive; finished tasks capped at 100
  assert.ok(activeTasks.has('a2a_live_running'), 'running task must never be evicted');
  assert.strictEqual(activeTasks.size, 101);
  // Oldest retained finished task has output compacted to <= 32 KB
  const older = activeTasks.get('a2a_done_400');
  assert.ok(older && older.output.length <= 32000);
  // Most recent finished task retains full output
  const newest = activeTasks.get('a2a_done_499');
  assert.strictEqual(newest.output.length, 100000);

  activeTasks.clear();
});

test('checkAccount enforces concurrency cap (<= 6) and deduplicates simultaneous checks', async () => {
  let current = 0;
  let maxSeen = 0;
  let totalRequests = 0;
  let openGateway;
  const allRequestsArrived = new Promise((resolve) => { openGateway = resolve; });
  const gateway = http.createServer((req, res) => {
    current++;
    totalRequests++;
    if (current > maxSeen) maxSeen = current;
    if (current === 6) setTimeout(openGateway, 500);
    allRequestsArrived.then(() => setTimeout(() => {
      current--;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'model-1' }] }));
    }, 40));
  });
  await new Promise((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => gateway.close());

  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-check-cap-'));
  cleanups.push(() => fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const port = await freePort();
  const accountsDir = path.join(sandbox, 'accounts');
  fs.mkdirSync(accountsDir, { recursive: true });
  fs.writeFileSync(path.join(sandbox, 'token'), TOKEN + '\n', { mode: 0o600 });

  const gwUrl = `http://127.0.0.1:${gateway.address().port}`;
  const list = [];
  for (let i = 0; i < 16; i++) {
    const id = `gw-${i}`;
    fs.mkdirSync(path.join(accountsDir, id), { recursive: true });
    fs.writeFileSync(path.join(accountsDir, id, 'api-key'), 'freecc\n', { mode: 0o600 });
    list.push({
      id,
      provider: 'claude',
      label: id,
      model: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      signedInHere: true,
      status: { state: 'unknown', detail: 'Not checked yet', email: null, plan: null, checkedAt: null, warning: null },
      limits: null,
      budget: null,
      apiKey: { service: 'free-claude-code', baseUrl: gwUrl, fastModel: null, last4: 'eecc' }
    });
  }
  fs.writeFileSync(
    path.join(accountsDir, 'accounts.json'),
    JSON.stringify({ accounts: list, systemStatus: {}, systemLimits: {}, systemBudgets: {}, systemIdentities: {} })
  );

  const proc = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: {
      ...process.env,
      A2A_PORT: String(port),
      A2A_HOME: sandbox,
      A2A_ACCOUNTS_DIR: accountsDir,
      A2A_LOGS_DIR: path.join(sandbox, 'logs'),
      A2A_TOKEN_FILE: path.join(sandbox, 'token'),
      A2A_UPDATE_CHECK: '0'
    },
    stdio: 'ignore'
  });
  cleanups.push(() => {
    try {
      proc.kill('SIGKILL');
    } catch (err) {}
  });

  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/health`)).ok) break;
    } catch (err) {}
    await new Promise((r) => setTimeout(r, 100));
  }

  // Fire 16 distinct + 4 duplicate checks simultaneously (20 requests)
  const ids = [...Array.from({ length: 16 }, (_, i) => `gw-${i}`), 'gw-0', 'gw-0', 'gw-1', 'gw-1'];
  const responses = await Promise.all(
    ids.map((id) =>
      fetch(`${base}/api/accounts/${id}/check`, {
        method: 'POST',
        headers: { 'X-A2A-Token': TOKEN }
      })
    )
  );
  for (const res of responses) assert.strictEqual(res.status, 200);
  assert.ok(maxSeen <= 6, `expected <= 6 concurrent checks, observed ${maxSeen}`);
  assert.strictEqual(totalRequests, 16, `expected duplicate in-flight checks to deduplicate (saw ${totalRequests})`);
});

test('24/7 usage.jsonl auto-rotation archives old records and bounds live file size', () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-usage-rotate-'));
  cleanups.push(() => fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const logsDir = path.join(sandbox, 'logs');
  fs.mkdirSync(logsDir, { recursive: true });

  const oldIso = new Date(Date.now() - 120 * 86400000).toISOString();
  const recentIso = new Date(Date.now() - 2 * 86400000).toISOString();
  const lines = [];
  for (let i = 0; i < 40; i++) {
    lines.push(JSON.stringify({ taskId: `old_${i}`, account: 'acc-1', provider: 'claude', at: oldIso, usage: { total_tokens: 100 } }));
  }
  for (let i = 0; i < 10; i++) {
    lines.push(JSON.stringify({ taskId: `new_${i}`, account: 'acc-1', provider: 'claude', at: recentIso, usage: { total_tokens: 200 } }));
  }
  const usageFile = path.join(logsDir, 'usage.jsonl');
  fs.writeFileSync(usageFile, lines.join('\n') + '\n');

  const prevLogs = process.env.A2A_LOGS_DIR;
  const prevMax = process.env.A2A_USAGE_LOG_MAX_BYTES;
  process.env.A2A_LOGS_DIR = logsDir;
  process.env.A2A_USAGE_LOG_MAX_BYTES = '2048';
  delete require.cache[require.resolve('../src/dispatcher')];
  try {
    const { rotateUsageLogIfNeeded, readUsageTotals } = require('../src/dispatcher');
    const rotated = rotateUsageLogIfNeeded();
    assert.strictEqual(rotated, true, 'expected usage.jsonl above threshold to rotate');

    const remaining = fs.readFileSync(usageFile, 'utf-8').trim().split('\n').filter(Boolean);
    assert.strictEqual(remaining.length, 10, 'expected all 10 recent records kept in live usage.jsonl');

    const archives = fs.readdirSync(logsDir).filter((f) => f.startsWith('usage.archive.') && f.endsWith('.jsonl'));
    assert.strictEqual(archives.length, 1, 'expected archived file for >90-day records');
    const archivedLines = fs.readFileSync(path.join(logsDir, archives[0]), 'utf-8').trim().split('\n').filter(Boolean);
    assert.strictEqual(archivedLines.length, 40, 'expected all 40 old records archived without data loss');

    const totals = readUsageTotals();
    assert.strictEqual(totals.tasks, 10);
    assert.strictEqual(totals.total_tokens, 2000);
  } finally {
    if (prevLogs === undefined) delete process.env.A2A_LOGS_DIR;
    else process.env.A2A_LOGS_DIR = prevLogs;
    if (prevMax === undefined) delete process.env.A2A_USAGE_LOG_MAX_BYTES;
    else process.env.A2A_USAGE_LOG_MAX_BYTES = prevMax;
    delete require.cache[require.resolve('../src/dispatcher')];
  }
});

test('24/7 SSE churn: 40 connect/disconnect cycles never leak into 503', async () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-sse-churn-'));
  cleanups.push(() => fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  fs.mkdirSync(path.join(sandbox, 'accounts'), { recursive: true });
  fs.mkdirSync(path.join(sandbox, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(sandbox, 'token'), TOKEN + '\n', { mode: 0o600 });

  const port = await freePort();
  const proc = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: {
      ...process.env,
      A2A_PORT: String(port),
      A2A_HOME: sandbox,
      A2A_ACCOUNTS_DIR: path.join(sandbox, 'accounts'),
      A2A_LOGS_DIR: path.join(sandbox, 'logs'),
      A2A_TOKEN_FILE: path.join(sandbox, 'token'),
      A2A_MAX_EVENT_CLIENTS: '8',
      A2A_UPDATE_CHECK: '0'
    },
    stdio: 'ignore'
  });
  cleanups.push(() => {
    try {
      proc.kill('SIGKILL');
    } catch (err) {}
  });

  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/health`)).ok) break;
    } catch (err) {}
    await new Promise((r) => setTimeout(r, 100));
  }

  // Open and abruptly abort 40 SSE streams (> 5x the max client limit of 8)
  for (let i = 0; i < 40; i++) {
    const controller = new AbortController();
    const res = await fetch(`${base}/api/events`, { signal: controller.signal });
    assert.strictEqual(res.status, 200, `SSE stream #${i + 1} returned ${res.status} instead of 200`);
    const reader = res.body.getReader();
    await reader.read();
    controller.abort();
    await reader.cancel().catch(() => {});
  }
});

test('usage rotation handles missing file, malformed lines, recent-only half-split, cache hits, and unreadable paths', () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-usage-edges-'));
  cleanups.push(() => fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const logsDir = path.join(sandbox, 'logs');
  const accountsDir = path.join(sandbox, 'accounts');
  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(accountsDir, { recursive: true });

  const prevLogs = process.env.A2A_LOGS_DIR;
  const prevMax = process.env.A2A_USAGE_LOG_MAX_BYTES;
  const prevAccounts = process.env.A2A_ACCOUNTS_DIR;
  const prevToken = process.env.A2A_TOKEN_FILE;
  process.env.A2A_LOGS_DIR = logsDir;
  process.env.A2A_USAGE_LOG_MAX_BYTES = '1024';
  process.env.A2A_ACCOUNTS_DIR = accountsDir;
  process.env.A2A_TOKEN_FILE = path.join(sandbox, 'fresh-token');

  const dispPath = require.resolve('../src/dispatcher');
  const usagePath = require.resolve('../src/usage');
  const secPath = require.resolve('../src/security');
  delete require.cache[dispPath];
  delete require.cache[usagePath];
  delete require.cache[secPath];

  try {
    const security = require('../src/security');
    const createdToken = security.loadOrCreateToken();
    assert.strictEqual(createdToken.length, 64);
    assert.strictEqual(fs.readFileSync(process.env.A2A_TOKEN_FILE, 'utf-8').trim(), createdToken);

    const dispatcher = require('../src/dispatcher');
    assert.strictEqual(dispatcher.rotateUsageLogIfNeeded(), false);
    const emptyTotals = dispatcher.readUsageTotals();
    assert.strictEqual(emptyTotals.tasks, 0);
    assert.strictEqual(emptyTotals.total_tokens, 0);

    const recentIso = new Date().toISOString();
    const usageFile = path.join(logsDir, 'usage.jsonl');
    const lines = ['{malformed-json-line'];
    for (let i = 0; i < 30; i++) {
      lines.push(JSON.stringify({ taskId: `rec_${i}`, account: 'agy', provider: 'agy', at: recentIso, usage: { total_tokens: 100 } }));
    }
    fs.writeFileSync(usageFile, lines.join('\n') + '\n');

    assert.strictEqual(dispatcher.rotateUsageLogIfNeeded(), true);
    const kept = fs.readFileSync(usageFile, 'utf-8').trim().split('\n').filter(Boolean);
    assert.strictEqual(kept.length, 15);
    const stamp = new Date().toISOString().slice(0, 7);
    const archiveFile = path.join(logsDir, `usage.archive.${stamp}.jsonl`);
    const archived = fs.readFileSync(archiveFile, 'utf-8').trim().split('\n').filter(Boolean);
    assert.strictEqual(archived.length, 15);

    const firstTotals = dispatcher.readUsageTotals();
    const secondTotals = dispatcher.readUsageTotals();
    assert.strictEqual(firstTotals, secondTotals);
    assert.strictEqual(secondTotals.tasks, 15);
    assert.strictEqual(secondTotals.total_tokens, 1500);

    fs.rmSync(archiveFile, { force: true });
    fs.mkdirSync(archiveFile);
    fs.writeFileSync(usageFile, lines.join('\n') + '\n');
    assert.strictEqual(dispatcher.rotateUsageLogIfNeeded(), false);

    fs.rmSync(usageFile, { force: true });
    fs.mkdirSync(usageFile);
    const usage = require('../src/usage');
    const report = usage.getAccountsUsageReport({ days: 7 });
    assert.strictEqual(report.totals.tasks, 0);
    assert.strictEqual(report.totals.total_tokens, 0);
  } finally {
    if (prevLogs === undefined) delete process.env.A2A_LOGS_DIR;
    else process.env.A2A_LOGS_DIR = prevLogs;
    if (prevMax === undefined) delete process.env.A2A_USAGE_LOG_MAX_BYTES;
    else process.env.A2A_USAGE_LOG_MAX_BYTES = prevMax;
    if (prevAccounts === undefined) delete process.env.A2A_ACCOUNTS_DIR;
    else process.env.A2A_ACCOUNTS_DIR = prevAccounts;
    if (prevToken === undefined) delete process.env.A2A_TOKEN_FILE;
    else process.env.A2A_TOKEN_FILE = prevToken;
    delete require.cache[dispPath];
    delete require.cache[usagePath];
    delete require.cache[secPath];
  }
});

test('dashboard summaryCache and teams runFileCache evict oldest entries cleanly past their caps', () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-cache-caps-'));
  cleanups.push(() => fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const logsDir = path.join(sandbox, 'logs');
  const runsDir = path.join(logsDir, 'team-runs');
  const teamsDir = path.join(sandbox, 'teams');
  fs.mkdirSync(runsDir, { recursive: true });
  fs.mkdirSync(teamsDir, { recursive: true });

  const baseMs = Date.parse('2026-06-01T00:00:00.000Z');
  for (let i = 0; i < 405; i++) {
    const id = `a2a_cap_${String(i).padStart(4, '0')}`;
    const started = new Date(baseMs + i * 1000).toISOString();
    const content = [
      `=== A2A TASK ${id} ===`,
      `Role: web-engineer`,
      `Workspace: ${sandbox}`,
      `Mode: plan | Effort: medium`,
      `Account: agy | Provider: agy`,
      `Started: ${started}`,
      `--- PROMPT ---`,
      `Task ${i}`,
      `--- OUTPUT ---`,
      `Done`,
      `=== FINISHED (exit 0) at ${started} ===`
    ].join('\n') + '\n';
    fs.writeFileSync(path.join(logsDir, `${id}.log`), content);
  }

  for (let i = 0; i < 205; i++) {
    const id = `run_1700000${String(i).padStart(3, '0')}_abc${String(i).padStart(3, '0')}`;
    const startedAt = new Date(baseMs + i * 1000).toISOString();
    fs.writeFileSync(
      path.join(runsDir, `${id}.json`),
      JSON.stringify({ id, teamId: 'dev-team', teamName: 'Dev', goal: `Goal ${i}`, status: 'completed', startedAt, tasks: [] })
    );
  }

  const prevLogs = process.env.A2A_LOGS_DIR;
  const prevTeams = process.env.A2A_TEAMS_DIR;
  process.env.A2A_LOGS_DIR = logsDir;
  process.env.A2A_TEAMS_DIR = teamsDir;
  const dispPath = require.resolve('../src/dispatcher');
  const dashPath = require.resolve('../src/dashboard');
  const teamsPath = require.resolve('../src/teams');
  delete require.cache[dispPath];
  delete require.cache[dashPath];
  delete require.cache[teamsPath];

  try {
    const dashboard = require('../src/dashboard');
    const tasks = dashboard.listTasks();
    assert.strictEqual(tasks.length, 200);
    assert.strictEqual(tasks[0].id, 'a2a_cap_0404');

    const teams = require('../src/teams');
    const runs = teams.listRuns({ limit: 50 });
    assert.strictEqual(runs.length, 50);
    assert.strictEqual(runs[0].id, 'run_1700000204_abc204');
  } finally {
    if (prevLogs === undefined) delete process.env.A2A_LOGS_DIR;
    else process.env.A2A_LOGS_DIR = prevLogs;
    if (prevTeams === undefined) delete process.env.A2A_TEAMS_DIR;
    else process.env.A2A_TEAMS_DIR = prevTeams;
    delete require.cache[dispPath];
    delete require.cache[dashPath];
    delete require.cache[teamsPath];
  }
});
