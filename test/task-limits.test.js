const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const resourceGuard = require('../src/resource-guard');

const ROOT = path.join(__dirname, '..');
const FAKE_AGY_JS = path.join(__dirname, 'fake-agy.js');
const FAKE_AGY_CMD = path.join(__dirname, 'fake-agy.cmd');
const isWindows = process.platform === 'win32';
const cleanupDirs = [];
const cleanupChildren = [];

function fakeAgyBin(dir) {
  if (isWindows) return FAKE_AGY_CMD;
  const bin = path.join(dir, 'fake-agy');
  fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGY_JS}" "$@"\n`, { mode: 0o755 });
  return bin;
}

after(() => {
  for (const child of cleanupChildren) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    try { process.kill(-child.pid, 'SIGCONT'); } catch (err) {}
    try { process.kill(-child.pid, 'SIGKILL'); } catch (err) {}
    child.kill('SIGKILL');
  }
  for (const dir of cleanupDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (err) {}
  }
});

function makeSandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-limits-test-'));
  cleanupDirs.push(dir);
  const home = path.join(dir, 'home');
  const logs = path.join(dir, 'logs');
  const ws = path.join(dir, 'ws');
  const accounts = path.join(dir, 'accounts');
  const presets = path.join(dir, 'presets');
  for (const d of [home, logs, ws, accounts, presets]) fs.mkdirSync(d, { recursive: true });
  const agyBin = fakeAgyBin(dir);
  return { dir, home, logs, ws, accounts, presets, settings: path.join(dir, 'settings.json'), agyBin };
}

function runSubprocess(script, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['-e', script], {
      env: { ...process.env, ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf-8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf-8'); });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('resource-guard pure parsers and arithmetic handle all ps time formats and tree sums', () => {
  assert.strictEqual(resourceGuard.parseCpuTimeMs('0:00.00'), 0);
  assert.strictEqual(resourceGuard.parseCpuTimeMs('0:01.25'), 1250);
  assert.strictEqual(resourceGuard.parseCpuTimeMs('12:34.56'), 754560);
  assert.strictEqual(resourceGuard.parseCpuTimeMs('328:11.15'), 19691150);
  assert.strictEqual(resourceGuard.parseCpuTimeMs('00:01:23'), 83000);
  assert.strictEqual(resourceGuard.parseCpuTimeMs('01:02:03'), 3723000);
  assert.strictEqual(resourceGuard.parseCpuTimeMs('2-01:02:03'), 176523000);
  assert.strictEqual(resourceGuard.parseCpuTimeMs('invalid'), 0);
  assert.strictEqual(resourceGuard.parseCpuTimeMs(''), 0);

  const psText = [
    '  100     1   100   10240   0:01.00',
    '  200   100   200   20480   0:02.50',
    '  201   200   200   30720   0:03.50',
    '  202   201   300   40960   00:00:04',
    '  203     1   200   10240   0:01.00',
    '  999     1   999   99999   1-00:00:00'
  ].join('\n');
  const rows = resourceGuard.parsePsOutput(psText);
  assert.strictEqual(rows.size, 6);
  const summary = resourceGuard.summarizeTree(200, rows, 100);
  assert.deepStrictEqual(summary.pids.sort((a, b) => a - b), [200, 201, 202, 203]);
  assert.strictEqual(summary.memoryMb, 100);
  assert.strictEqual(summary.cpuMs, 11000);

  const winJson = JSON.stringify([
    { ProcessId: 50, ParentProcessId: 1, WorkingSetSize: 10 * 1024 * 1024 },
    { ProcessId: 51, ParentProcessId: 50, WorkingSetSize: 25 * 1024 * 1024 },
    { ProcessId: 60, ParentProcessId: 1, WorkingSetSize: 50 * 1024 * 1024 }
  ]);
  const winRows = resourceGuard.parseWindowsOutput(winJson);
  const winSummary = resourceGuard.summarizeTree(50, winRows, 1);
  assert.deepStrictEqual(winSummary.pids.sort((a, b) => a - b), [50, 51]);
  assert.strictEqual(winSummary.memoryMb, 35);

  assert.strictEqual(resourceGuard.computeCpuPercent(1000, 2500, 3000), 50);
  assert.strictEqual(resourceGuard.computeCpuPercent(2500, 1000, 3000), 0);
  assert.strictEqual(resourceGuard.computeCpuPercent(1000, 2000, 0), 0);

  const slice1 = resourceGuard.computeThrottleSlice(100, 25, 0, 1000);
  assert.strictEqual(slice1.pauseMs, 750);
  assert.strictEqual(slice1.runMs, 250);
  assert.ok(slice1.pauseMs <= 1000);

  const slice2 = resourceGuard.computeThrottleSlice(25, 25, 0.75, 1000);
  assert.strictEqual(slice2.pauseMs, 750);

  const sliceIdle = resourceGuard.computeThrottleSlice(20, 50, 0, 1000);
  assert.strictEqual(sliceIdle.pauseMs, 0);
});

test('shared sampler runs only while at least one task is watched and stops after release', () => {
  assert.strictEqual(resourceGuard.isSamplerRunning(), false);
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { stdio: 'ignore' });
  cleanupChildren.push(child);
  try {
    const r1 = resourceGuard.watch({ pid: child.pid, maxMemoryMb: 4096 });
    assert.strictEqual(resourceGuard.isSamplerRunning(), true);
    const r2 = resourceGuard.watch({ pid: child.pid, maxMemoryMb: 4096 });
    r1();
    assert.strictEqual(resourceGuard.isSamplerRunning(), true);
    r2();
    assert.strictEqual(resourceGuard.isSamplerRunning(), false);
  } finally {
    child.kill('SIGKILL');
  }
});

test('a priority that gets lost while the program is still starting is set again, and never after the task ended', async () => {
  const real = { get: os.getPriority, set: os.setPriority };
  let current = 0;
  let tries = 0;
  os.getPriority = () => current;
  os.setPriority = (pid, priority) => {
    assert.strictEqual(pid, 424242);
    if (++tries > 1) current = priority;
  };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    resourceGuard.watch({ pid: 424242, lowPriority: true })();
    await wait(400);
    assert.deepStrictEqual([tries, current], [1, 0]);
    tries = 0;
    const release = resourceGuard.watch({ pid: 424242, lowPriority: true });
    assert.deepStrictEqual([tries, current], [1, 0]);
    for (let i = 0; i < 100 && !current; i++) await wait(50);
    assert.strictEqual(current, isWindows ? os.constants.priority.PRIORITY_BELOW_NORMAL : 10);
    await wait(400);
    assert.strictEqual(tries, 2);
    release();
  } finally {
    os.getPriority = real.get;
    os.setPriority = real.set;
  }
});

test('the lower priority arrives at another program', () => {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'ignore' });
  cleanupChildren.push(child);
  try {
    if (isWindows) {
      os.setPriority(child.pid, os.constants.priority.PRIORITY_NORMAL);
      assert.strictEqual(os.getPriority(child.pid), os.constants.priority.PRIORITY_NORMAL);
    }
    resourceGuard.watch({ pid: child.pid, lowPriority: true })();
    assert.ok(os.getPriority(child.pid) >= (isWindows ? os.constants.priority.PRIORITY_BELOW_NORMAL : 10));
  } finally {
    child.kill('SIGKILL');
  }
});

test('lowPriority lowers the priority of spawned agent tasks', async () => {
  const sb = makeSandbox();
  const res = await runSubprocess(`
    const { runAgyTask } = require(${JSON.stringify(path.join(ROOT, 'src', 'dispatcher.js'))});
    runAgyTask({
      role: 'web-engineer',
      prompt: 'report priority',
      workspace: ${JSON.stringify(sb.ws)},
      onDone: (rec) => {
        console.log(JSON.stringify({ status: rec.status, output: rec.output, error: rec.error }));
        process.exit(0);
      }
    });
  `, {
    HOME: sb.home,
    A2A_REAL_HOME: sb.home,
    A2A_LOGS_DIR: sb.logs,
    A2A_ACCOUNTS_DIR: sb.accounts,
    A2A_PRESETS_DIR: sb.presets,
    A2A_SETTINGS_FILE: sb.settings,
    AGY_BIN: sb.agyBin,
    FAKE_AGY_MODE: 'report-priority',
    A2A_TASK_LOW_PRIORITY: 'true',
    A2A_TASK_MAX_MEMORY_MB: '0',
    A2A_TASK_MAX_CPU_PERCENT: '0'
  });
  assert.strictEqual(res.code, 0, res.stderr);
  const data = JSON.parse(res.stdout.trim());
  assert.strictEqual(data.status, 'completed');
  const match = /PRIORITY=(-?\d+)/.exec(data.output);
  assert.ok(match, data.output);
  const prio = Number(match[1]);
  if (isWindows) {
    assert.strictEqual(prio, os.constants.priority.PRIORITY_BELOW_NORMAL);
  } else {
    assert.ok(prio >= 10, `expected priority >= 10, got ${prio}`);
  }
});

test('memory limit stops a child-of-a-child process tree and marks task failed', { skip: isWindows }, async () => {
  const sb = makeSandbox();
  const res = await runSubprocess(`
    const { runAgyTask } = require(${JSON.stringify(path.join(ROOT, 'src', 'dispatcher.js'))});
    runAgyTask({
      role: 'web-engineer',
      prompt: 'allocate memory in grandchild',
      workspace: ${JSON.stringify(sb.ws)},
      onDone: (rec) => {
        console.log(JSON.stringify({ status: rec.status, error: rec.error }));
        process.exit(0);
      }
    });
  `, {
    HOME: sb.home,
    A2A_REAL_HOME: sb.home,
    A2A_LOGS_DIR: sb.logs,
    A2A_ACCOUNTS_DIR: sb.accounts,
    A2A_PRESETS_DIR: sb.presets,
    A2A_SETTINGS_FILE: sb.settings,
    AGY_BIN: sb.agyBin,
    FAKE_AGY_MODE: 'mem-hog',
    FAKE_MEM_MB: '110',
    A2A_TASK_MAX_MEMORY_MB: '40',
    A2A_TASK_MAX_CPU_PERCENT: '0',
    A2A_RESOURCE_SAMPLE_MS: '400',
    A2A_KILL_ESCALATION_MS: '500'
  });
  assert.strictEqual(res.code, 0, res.stderr);
  const data = JSON.parse(res.stdout.trim());
  assert.strictEqual(data.status, 'failed');
  assert.strictEqual(data.error, 'Used more memory than the limit of 40 MB (A2A_TASK_MAX_MEMORY_MB)');
});

test('verification command exceeding memory limit fails with memory limit error', { skip: isWindows }, async () => {
  const sb = makeSandbox();
  const hogScript = path.join(sb.ws, 'hog.js');
  fs.writeFileSync(hogScript, [
    'const bufs = [];',
    'for (let i = 0; i < 110; i++) { const b = Buffer.allocUnsafe(1024 * 1024); b.fill(i & 255); bufs.push(b); }',
    'setInterval(() => { bufs[0][0] = (bufs[0][0] + 1) & 255; }, 500);'
  ].join('\n'));

  const res = await runSubprocess(`
    const { runAgyTask } = require(${JSON.stringify(path.join(ROOT, 'src', 'dispatcher.js'))});
    runAgyTask({
      role: 'web-engineer',
      prompt: 'verify hog',
      workspace: ${JSON.stringify(sb.ws)},
      verification_command: ${JSON.stringify(`${process.execPath} ${hogScript}`)},
      onDone: (rec) => {
        console.log(JSON.stringify({ status: rec.status, error: rec.error, verification: rec.verification }));
        process.exit(0);
      }
    });
  `, {
    HOME: sb.home,
    A2A_REAL_HOME: sb.home,
    A2A_LOGS_DIR: sb.logs,
    A2A_ACCOUNTS_DIR: sb.accounts,
    A2A_PRESETS_DIR: sb.presets,
    A2A_SETTINGS_FILE: sb.settings,
    AGY_BIN: sb.agyBin,
    FAKE_AGY_MODE: 'stream',
    A2A_TASK_MAX_MEMORY_MB: '40',
    A2A_TASK_MAX_CPU_PERCENT: '0',
    A2A_RESOURCE_SAMPLE_MS: '400',
    A2A_KILL_ESCALATION_MS: '500'
  });
  assert.strictEqual(res.code, 0, res.stderr);
  const data = JSON.parse(res.stdout.trim());
  assert.strictEqual(data.status, 'failed');
  assert.strictEqual(data.error, 'Used more memory than the limit of 40 MB (A2A_TASK_MAX_MEMORY_MB)');
  assert.strictEqual(data.verification.passed, false);
});

test('processor time on Linux is read to a hundredth of a second, also for programs with odd names', () => {
  const proc = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-proc-'));
  const line = (name, user, system) => `41 (${name}) R 1 41 41 0 -1 4194304 100 0 0 0 ${user} ${system} 0 0 20 0 7 0 5000 0 0\n`;
  fs.mkdirSync(path.join(proc, '41'));
  fs.writeFileSync(path.join(proc, '41', 'stat'), line('my (odd) tool', 123, 4));
  assert.strictEqual(resourceGuard.parseProcStatCpuMs(line('node', 7, 2)), 90);
  assert.strictEqual(resourceGuard.parseProcStatCpuMs('nothing useful'), null);
  const rows = new Map([[41, { cpuMs: 1000 }], [42, { cpuMs: 2000 }]]);
  assert.strictEqual(resourceGuard.exactCpuMs([41, 42], rows, proc), 1270 + 2000);
  fs.rmSync(proc, { recursive: true, force: true });
});

test('processor limit lowers CPU usage of a busy loop and leaves nothing paused after release', { skip: isWindows }, async () => {
  const prevSample = process.env.A2A_RESOURCE_SAMPLE_MS;
  process.env.A2A_RESOURCE_SAMPLE_MS = '300';
  const busyCode = 'let x = 0; setInterval(() => { const end = Date.now() + 90; while (Date.now() < end) x = (x + 1) % 997; }, 10);';
  const child = spawn(process.execPath, ['-e', busyCode], { detached: true, stdio: 'ignore' });
  cleanupChildren.push(child);

  const readStateAndCpu = (pid) => {
    const out = execFileSync('ps', ['-p', String(pid), '-o', 'stat=,time='], { encoding: 'utf-8', env: { ...process.env, LC_ALL: 'C' } }).trim();
    const parts = out.split(/\s+/);
    const rows = new Map([[pid, { cpuMs: resourceGuard.parseCpuTimeMs(parts[1] || '0:00.00') }]]);
    return { stat: parts[0] || '', cpuMs: resourceGuard.exactCpuMs([pid], rows) };
  };

  try {
    const release = resourceGuard.watch({ pid: child.pid, maxCpuPercent: 25, maxMemoryMb: 0 });
    await new Promise((r) => setTimeout(r, 900));
    const before = readStateAndCpu(child.pid);
    const t0 = Date.now();
    await new Promise((r) => setTimeout(r, 2200));
    const afterSample = readStateAndCpu(child.pid);
    const elapsed = Date.now() - t0;
    const avgCpu = resourceGuard.computeCpuPercent(before.cpuMs, afterSample.cpuMs, elapsed);
    assert.ok(avgCpu < 65, `expected throttled CPU below 65%, got ${avgCpu.toFixed(1)}%`);

    release();
    assert.strictEqual(resourceGuard.isSamplerRunning(), false);
    await new Promise((r) => setTimeout(r, 100));
    const postRelease = readStateAndCpu(child.pid);
    assert.ok(!postRelease.stat.startsWith('T'), `process should not remain stopped (stat=${postRelease.stat})`);
  } finally {
    if (prevSample === undefined) delete process.env.A2A_RESOURCE_SAMPLE_MS;
    else process.env.A2A_RESOURCE_SAMPLE_MS = prevSample;
    try { process.kill(-child.pid, 'SIGCONT'); } catch (err) {}
    try { process.kill(-child.pid, 'SIGKILL'); } catch (err) {}
  }
});

test('a process that is told to stop resumes the agent it holds back, and still stops', { skip: isWindows }, async () => {
  const busy = spawn(process.execPath, ['-e', 'const end = Date.now() + 15000; while (Date.now() < end);'], { detached: true, stdio: 'ignore' });
  cleanupChildren.push(busy);
  const stat = () => execFileSync('ps', ['-p', String(busy.pid), '-o', 'stat='], { encoding: 'utf-8' }).trim();
  const holder = spawn(process.execPath, ['-e', `
    require(${JSON.stringify(path.join(ROOT, 'src', 'resource-guard.js'))}).watch({ pid: ${busy.pid}, maxCpuPercent: 5 });
    setInterval(() => {}, 1000);
  `], { env: { ...process.env, A2A_RESOURCE_SAMPLE_MS: '1000' }, stdio: 'ignore' });
  cleanupChildren.push(holder);
  const deadline = Date.now() + 10000;
  let held = false;
  while (!held && Date.now() < deadline) {
    held = stat().startsWith('T');
    if (!held) await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(held, 'the busy process is held back');
  const ended = new Promise((resolve) => holder.on('exit', (code, signal) => resolve(signal)));
  holder.kill('SIGTERM');
  assert.strictEqual(await ended, 'SIGTERM');
  assert.ok(!stat().startsWith('T'), `the busy process runs again (${stat()})`);
});

test('resumeLeftovers and dispatcher startup resume paused live task processes', { skip: isWindows }, async () => {
  const sb = makeSandbox();
  const child = spawn(sb.agyBin, ['-p', 'stay alive'], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, HOME: sb.home, FAKE_AGY_MODE: 'hang' }
  });
  cleanupChildren.push(child);
  const readStat = (pid) => execFileSync('ps', ['-p', String(pid), '-o', 'stat='], { encoding: 'utf-8', env: { ...process.env, LC_ALL: 'C' } }).trim();

  try {
    await new Promise((r) => setTimeout(r, 200));
    const start = execFileSync('ps', ['-p', String(child.pid), '-o', 'lstart='], { encoding: 'utf-8', env: { ...process.env, LC_ALL: 'C' } }).trim();
    fs.writeFileSync(path.join(sb.logs, 'a2a_leftover_1.pid'), String(child.pid));
    fs.writeFileSync(path.join(sb.logs, 'a2a_leftover_1.start'), start);

    process.kill(-child.pid, 'SIGSTOP');
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(readStat(child.pid).startsWith('T'), `expected stopped state, got ${readStat(child.pid)}`);

    const res = await runSubprocess(`
      require(${JSON.stringify(path.join(ROOT, 'src', 'dispatcher.js'))});
      process.exit(0);
    `, {
      HOME: sb.home,
      A2A_REAL_HOME: sb.home,
      A2A_LOGS_DIR: sb.logs,
      A2A_ACCOUNTS_DIR: sb.accounts,
      A2A_PRESETS_DIR: sb.presets,
      A2A_SETTINGS_FILE: sb.settings,
      AGY_BIN: sb.agyBin
    });
    assert.strictEqual(res.code, 0, res.stderr);
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(!readStat(child.pid).startsWith('T'), `expected resumed state, got ${readStat(child.pid)}`);
  } finally {
    try { process.kill(-child.pid, 'SIGCONT'); } catch (err) {}
    try { process.kill(-child.pid, 'SIGKILL'); } catch (err) {}
  }
});
