const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');
const { isWindows } = require('./platform');

const PS_ENV = { ...process.env, LC_ALL: 'C' };
const MAX_PAUSE_MS = 1000;
const LINUX_TICK_MS = 10;
const LOW_PRIORITY = isWindows ? os.constants.priority.PRIORITY_BELOW_NORMAL : 10;
const PRIORITY_CHECKS_MS = [50, 250, 1000];

function sampleIntervalMs() {
  const override = process.env.A2A_RESOURCE_SAMPLE_MS;
  if (override !== undefined && override !== '') {
    const parsed = Number(override);
    if (Number.isFinite(parsed) && parsed >= 50) return parsed;
  }
  return isWindows ? 15000 : 3000;
}

function parseCpuTimeMs(text) {
  if (typeof text !== 'string') return 0;
  const trimmed = text.trim();
  if (!trimmed) return 0;
  let days = 0;
  let rest = trimmed;
  const dashIdx = trimmed.indexOf('-');
  if (dashIdx !== -1) {
    days = Number(trimmed.slice(0, dashIdx));
    rest = trimmed.slice(dashIdx + 1);
    if (!Number.isFinite(days) || days < 0) return 0;
  }
  const parts = rest.split(':');
  let totalSeconds = 0;
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const s = Number(parts[2]);
    if (!Number.isFinite(h) || !Number.isFinite(m) || !Number.isFinite(s) || h < 0 || m < 0 || s < 0) return 0;
    totalSeconds = (days * 24 + h) * 3600 + m * 60 + s;
  } else if (parts.length === 2) {
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    if (!Number.isFinite(m) || !Number.isFinite(s) || m < 0 || s < 0) return 0;
    totalSeconds = (days * 24 * 60 + m) * 60 + s;
  } else {
    return 0;
  }
  return Math.round(totalSeconds * 1000);
}

function parseProcStatCpuMs(text) {
  const fields = String(text).slice(String(text).lastIndexOf(')') + 2).split(' ');
  const ticks = Number(fields[11]) + Number(fields[12]);
  return Number.isFinite(ticks) ? ticks * LINUX_TICK_MS : null;
}

function exactCpuMs(pids, rows, procDir = '/proc') {
  let total = 0;
  for (const pid of pids) {
    let exact = null;
    try {
      exact = parseProcStatCpuMs(fs.readFileSync(`${procDir}/${pid}/stat`, 'utf-8'));
    } catch (err) {}
    total += exact === null ? rows.get(pid).cpuMs : exact;
  }
  return total;
}

function parsePsOutput(text) {
  const rows = new Map();
  if (typeof text !== 'string') return rows;
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s*$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    rows.set(pid, {
      pid,
      ppid: Number(match[2]),
      pgid: Number(match[3]),
      memoryMb: Number(match[4]) / 1024,
      cpuMs: parseCpuTimeMs(match[5])
    });
  }
  return rows;
}

function parseWindowsOutput(text) {
  const rows = new Map();
  if (typeof text !== 'string' || !text.trim()) return rows;
  let parsed;
  try {
    parsed = JSON.parse(text.trim());
  } catch (err) {
    return rows;
  }
  const items = Array.isArray(parsed) ? parsed : [parsed];
  for (const item of items) {
    if (!item || !item.ProcessId) continue;
    const pid = Number(item.ProcessId);
    rows.set(pid, {
      pid,
      ppid: Number(item.ParentProcessId) || 0,
      pgid: 0,
      memoryMb: (Number(item.WorkingSetSize) || 0) / (1024 * 1024),
      cpuMs: 0
    });
  }
  return rows;
}

function collectTreePids(rootPid, rows, selfPid = process.pid) {
  const root = Number(rootPid);
  if (!Number.isInteger(root) || root <= 1 || root === selfPid) return [];
  const selfRow = rows.get(selfPid);
  const selfPgid = selfRow ? selfRow.pgid : null;
  const rootRow = rows.get(root);
  const targetPgids = new Set();
  if (root !== selfPgid) targetPgids.add(root);
  if (rootRow && rootRow.pgid > 1 && rootRow.pgid !== selfPgid) targetPgids.add(rootRow.pgid);

  const children = new Map();
  for (const row of rows.values()) {
    if (row.pid <= 1 || row.pid === selfPid) continue;
    if (!children.has(row.ppid)) children.set(row.ppid, []);
    children.get(row.ppid).push(row.pid);
  }

  const found = new Set();
  const visited = new Set();
  const queue = [];

  const enqueue = (pid) => {
    if (pid <= 1 || pid === selfPid || visited.has(pid)) return;
    visited.add(pid);
    if (rows.has(pid)) found.add(pid);
    queue.push(pid);
  };

  enqueue(root);
  for (const row of rows.values()) {
    if (row.pgid > 1 && targetPgids.has(row.pgid)) {
      enqueue(row.pid);
    }
  }
  while (queue.length) {
    const cur = queue.shift();
    for (const child of children.get(cur) || []) {
      enqueue(child);
    }
  }
  return [...found];
}

function summarizeTree(rootPid, rows, selfPid = process.pid) {
  const pids = collectTreePids(rootPid, rows, selfPid);
  let memoryMb = 0;
  let cpuMs = 0;
  for (const pid of pids) {
    const row = rows.get(pid);
    if (!row) continue;
    memoryMb += row.memoryMb;
    cpuMs += row.cpuMs;
  }
  return { pids, memoryMb, cpuMs };
}

function computeCpuPercent(prevCpuMs, currCpuMs, elapsedMs) {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0;
  if (!Number.isFinite(prevCpuMs) || !Number.isFinite(currCpuMs) || currCpuMs < prevCpuMs) return 0;
  return ((currCpuMs - prevCpuMs) / elapsedMs) * 100;
}

function computeThrottleSlice(cpuPercent, maxCpuPercent, prevPauseRatio = 0, sliceMs = MAX_PAUSE_MS) {
  const limit = Number(maxCpuPercent) || 0;
  const clampedPrev = Math.min(0.95, Math.max(0, Number(prevPauseRatio) || 0));
  const cap = Math.min(MAX_PAUSE_MS, Math.max(50, Number(sliceMs) || MAX_PAUSE_MS));
  if (limit <= 0 || !Number.isFinite(cpuPercent) || cpuPercent <= 0) {
    return { pauseRatio: 0, pauseMs: 0, runMs: cap };
  }
  const effectiveRate = cpuPercent / Math.max(0.05, 1 - clampedPrev);
  if (effectiveRate <= limit) {
    return { pauseRatio: 0, pauseMs: 0, runMs: cap };
  }
  const pauseRatio = Math.min(0.95, Math.max(0, 1 - limit / effectiveRate));
  const pauseMs = Math.min(MAX_PAUSE_MS, Math.round(cap * pauseRatio));
  const runMs = Math.max(20, cap - pauseMs);
  return { pauseRatio, pauseMs, runMs };
}

const watched = new Map();
let nextWatchId = 1;
let samplerTimer = null;
let sampling = false;

function sendSignalSafe(pid, signal) {
  try {
    process.kill(pid, signal);
    return true;
  } catch (err) {
    return false;
  }
}

function resumeEntry(entry) {
  if (!entry) return;
  if (entry.sliceTimer) {
    clearTimeout(entry.sliceTimer);
    entry.sliceTimer = null;
  }
  entry.pauseRatio = 0;
  if (isWindows) return;
  for (const pid of entry.pausedPids) {
    sendSignalSafe(pid, 'SIGCONT');
  }
  entry.pausedPids.clear();
  if (entry.hadPaused) {
    sendSignalSafe(-entry.pid, 'SIGCONT');
    sendSignalSafe(entry.pid, 'SIGCONT');
    entry.hadPaused = false;
  }
}

function scheduleSlice(entry, pauseMs, runMs) {
  if (entry.released || isWindows || pauseMs <= 0) {
    resumeEntry(entry);
    return;
  }
  if (entry.sliceTimer) {
    clearTimeout(entry.sliceTimer);
    entry.sliceTimer = null;
  }
  const cappedPause = Math.min(MAX_PAUSE_MS, Math.max(1, pauseMs));
  const targets = entry.treePids.filter((pid) => pid > 1 && pid !== process.pid);
  if (!targets.length) return;
  for (const pid of targets) {
    if (sendSignalSafe(pid, 'SIGSTOP')) {
      entry.pausedPids.add(pid);
      entry.hadPaused = true;
    }
  }
  entry.sliceTimer = setTimeout(() => {
    entry.sliceTimer = null;
    for (const pid of entry.pausedPids) {
      sendSignalSafe(pid, 'SIGCONT');
    }
    entry.pausedPids.clear();
    if (entry.released || entry.pauseRatio <= 0 || entry.memoryTriggered) return;
    entry.sliceTimer = setTimeout(() => {
      entry.sliceTimer = null;
      if (entry.released || entry.pauseRatio <= 0 || entry.memoryTriggered) return;
      scheduleSlice(entry, cappedPause, runMs);
    }, Math.max(20, runMs));
    entry.sliceTimer.unref();
  }, cappedPause);
  entry.sliceTimer.unref();
}

function sampleProcesses(cb) {
  if (isWindows) {
    const script = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize | ConvertTo-Json -Compress';
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf-8', maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        if (err) return cb(err, null);
        cb(null, parseWindowsOutput(stdout));
      }
    );
    return;
  }
  execFile(
    'ps',
    ['-A', '-o', 'pid=,ppid=,pgid=,rss=,time='],
    { encoding: 'utf-8', maxBuffer: 16 * 1024 * 1024, env: PS_ENV },
    (err, stdout) => {
      if (err) return cb(err, null);
      cb(null, parsePsOutput(stdout));
    }
  );
}

function stopSamplerIfIdle() {
  if (watched.size === 0 && samplerTimer) {
    clearInterval(samplerTimer);
    samplerTimer = null;
  }
}

function runTick() {
  if (sampling || watched.size === 0) return;
  sampling = true;
  sampleProcesses((err, rows) => {
    sampling = false;
    if (err || !rows || watched.size === 0) return;
    const now = Date.now();
    const interval = sampleIntervalMs();
    for (const entry of [...watched.values()]) {
      if (entry.released) continue;
      const summary = summarizeTree(entry.pid, rows);
      entry.treePids = summary.pids;
      if (summary.pids.length === 0) continue;

      if (entry.maxMemoryMb > 0) {
        if (summary.memoryMb > entry.maxMemoryMb) {
          entry.overMemoryStreak += 1;
          if (entry.overMemoryStreak >= 2 && !entry.memoryTriggered) {
            entry.memoryTriggered = true;
            resumeEntry(entry);
            if (typeof entry.onMemory === 'function') {
              try {
                entry.onMemory(Math.round(summary.memoryMb));
              } catch (callbackErr) {}
            }
          }
        } else {
          entry.overMemoryStreak = 0;
        }
      }

      if (!isWindows && entry.maxCpuPercent > 0 && !entry.memoryTriggered) {
        const cpuMs = process.platform === 'linux' ? exactCpuMs(summary.pids, rows) : summary.cpuMs;
        if (entry.prevSampleAt !== null) {
          const elapsedMs = now - entry.prevSampleAt;
          const cpuPercent = computeCpuPercent(entry.prevCpuMs, cpuMs, elapsedMs);
          const slice = computeThrottleSlice(cpuPercent, entry.maxCpuPercent, entry.pauseRatio, Math.min(MAX_PAUSE_MS, interval));
          entry.pauseRatio = slice.pauseRatio;
          if (slice.pauseMs > 0) {
            scheduleSlice(entry, slice.pauseMs, slice.runMs);
          } else {
            resumeEntry(entry);
          }
        }
        entry.prevSampleAt = now;
        entry.prevCpuMs = cpuMs;
      }
    }
  });
}

function ensureSampler() {
  if (samplerTimer || watched.size === 0) return;
  samplerTimer = setInterval(runTick, sampleIntervalMs());
  samplerTimer.unref();
}

function keepLowPriority(pid) {
  const lower = () => {
    try {
      if (os.getPriority(pid) < LOW_PRIORITY) os.setPriority(pid, LOW_PRIORITY);
    } catch (err) {}
  };
  lower();
  const timers = PRIORITY_CHECKS_MS.map((wait) => setTimeout(lower, wait).unref());
  return () => timers.forEach(clearTimeout);
}

function watch({ pid, maxMemoryMb = 0, maxCpuPercent = 0, lowPriority = false, onMemory } = {}) {
  const id = Number(pid);
  if (!Number.isInteger(id) || id <= 1 || id === process.pid) {
    return () => {};
  }
  const stopLowering = lowPriority ? keepLowPriority(id) : () => {};
  const memLimit = Number(maxMemoryMb) > 0 ? Number(maxMemoryMb) : 0;
  const cpuLimit = !isWindows && Number(maxCpuPercent) > 0 ? Number(maxCpuPercent) : 0;
  if (memLimit === 0 && cpuLimit === 0) {
    return stopLowering;
  }

  const watchId = nextWatchId++;
  const entry = {
    watchId,
    pid: id,
    maxMemoryMb: memLimit,
    maxCpuPercent: cpuLimit,
    onMemory,
    treePids: [id],
    pausedPids: new Set(),
    hadPaused: false,
    sliceTimer: null,
    pauseRatio: 0,
    prevSampleAt: null,
    prevCpuMs: 0,
    overMemoryStreak: 0,
    memoryTriggered: false,
    released: false
  };
  watched.set(watchId, entry);
  guardStopSignals();
  ensureSampler();

  return function release() {
    if (entry.released) return;
    entry.released = true;
    stopLowering();
    resumeEntry(entry);
    watched.delete(watchId);
    guardStopSignals();
    stopSamplerIfIdle();
  };
}

function resumeTask(pid) {
  const id = Number(pid);
  if (!Number.isInteger(id) || id <= 1 || id === process.pid) return;
  for (const entry of watched.values()) {
    if (entry.pid === id) {
      resumeEntry(entry);
    }
  }
  if (!isWindows) {
    if (!sendSignalSafe(-id, 'SIGCONT')) {
      sendSignalSafe(id, 'SIGCONT');
    }
  }
}

function resumeLeftovers(pids) {
  if (isWindows || !Array.isArray(pids)) return 0;
  let count = 0;
  for (const pid of pids) {
    const id = Number(pid);
    if (!Number.isInteger(id) || id <= 1 || id === process.pid) continue;
    if (sendSignalSafe(-id, 'SIGCONT') || sendSignalSafe(id, 'SIGCONT')) {
      count += 1;
    }
  }
  return count;
}

function isSamplerRunning() {
  return samplerTimer !== null;
}

function resumeAllPaused() {
  for (const entry of watched.values()) {
    resumeEntry(entry);
  }
}

process.on('exit', resumeAllPaused);

const STOP_SIGNALS = isWindows ? [] : ['SIGTERM', 'SIGINT', 'SIGHUP'];

function onStopSignal(signal) {
  resumeAllPaused();
  process.removeListener(signal, onStopSignal);
  if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
}

function guardStopSignals() {
  const needed = [...watched.values()].some((entry) => entry.maxCpuPercent > 0);
  for (const signal of STOP_SIGNALS) {
    process.removeListener(signal, onStopSignal);
    if (needed) process.prependListener(signal, onStopSignal);
  }
}

module.exports = {
  watch,
  resumeTask,
  resumeLeftovers,
  isSamplerRunning,
  parseCpuTimeMs,
  parseProcStatCpuMs,
  exactCpuMs,
  parsePsOutput,
  parseWindowsOutput,
  collectTreePids,
  summarizeTree,
  computeCpuPercent,
  computeThrottleSlice
};
