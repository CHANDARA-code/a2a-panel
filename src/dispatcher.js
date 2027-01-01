const path = require('path');
const fs = require('fs');
const os = require('os');
const { resolvePreferences } = require('./presets');
const { MODEL_PATTERN, PROVIDERS, resolveBin, buildCommand, createParser, authFailurePattern, signInPromptPattern } = require('./providers');
const { resolveAccount, accountEnv, withoutConnectionKeys, markSignedOut, signInAdvice } = require('./accounts');
const { claudeTools, hideKeyArgs, knowsPrices } = require('./api-services');
const { snapshotWorkspace, describeChanges } = require('./workspace-changes');
const {
  isWindows,
  spawnCommand,
  verificationShellCommand,
  processRow,
  processStart,
  localeProcessStart,
  isGroupAlive,
  killProcessTree,
  replaceFile
} = require('./platform');
const resourceGuard = require('./resource-guard');

const { DATA_DIR, PACKAGE_ROOT } = require('./config');

const AGY_BIN = resolveBin('agy');
const AGENT_CARD_PATH = fs.existsSync(path.join(PACKAGE_ROOT, 'agent-card.json'))
  ? path.join(PACKAGE_ROOT, 'agent-card.json')
  : path.join(PACKAGE_ROOT, 'agent.json');

const LOGS_DIR = process.env.A2A_LOGS_DIR || path.join(DATA_DIR, 'logs');
if (!fs.existsSync(LOGS_DIR)) {
  fs.mkdirSync(LOGS_DIR, { recursive: true });
}

function getAgentCard() {
  try {
    return JSON.parse(fs.readFileSync(AGENT_CARD_PATH, 'utf-8'));
  } catch (err) {
    return { error: 'Failed to read agent card', details: err.message };
  }
}

const activeTasks = new Map();
const MAX_RETAINED_FINISHED_TASKS = 100;
const FULL_OUTPUT_RETAINED_TASKS = 25;
const COMPACT_OUTPUT_CHARS = 32000;

function pruneCompletedTasks() {
  const finishedIds = [];
  for (const [id, rec] of activeTasks) {
    if (rec && rec.status !== 'running') finishedIds.push(id);
  }
  const excess = finishedIds.length - MAX_RETAINED_FINISHED_TASKS;
  for (let i = 0; i < excess; i++) {
    activeTasks.delete(finishedIds[i]);
  }
  const remainingFinished = excess > 0 ? finishedIds.slice(excess) : finishedIds;
  const compactCount = remainingFinished.length - FULL_OUTPUT_RETAINED_TASKS;
  for (let i = 0; i < compactCount; i++) {
    const rec = activeTasks.get(remainingFinished[i]);
    if (rec && typeof rec.output === 'string' && rec.output.length > COMPACT_OUTPUT_CHARS) {
      rec.output = rec.output.slice(-COMPACT_OUTPUT_CHARS);
      rec.outputTruncated = true;
    }
  }
}

const TASK_ID_PATTERN = /^a2a_[\w-]+$/;
const settings = require('./settings');
const killEscalationMs = () => settings.get('A2A_KILL_ESCALATION_MS');

const limits = () => ({
  wallMs: settings.get('A2A_TASK_TIMEOUT_MS'),
  idleMs: settings.get('A2A_IDLE_TIMEOUT_MS'),
  maxConcurrent: settings.get('A2A_MAX_CONCURRENT'),
  maxOutputChars: settings.get('A2A_MAX_OUTPUT_CHARS'),
  maxMemoryMb: settings.get('A2A_TASK_MAX_MEMORY_MB'),
  maxCpuPercent: settings.get('A2A_TASK_MAX_CPU_PERCENT'),
  lowPriority: settings.get('A2A_TASK_LOW_PRIORITY')
});

function cancelMarkerPath(taskId) {
  return path.join(LOGS_DIR, `${taskId}.cancelled`);
}

function readTaskPid(taskId) {
  try {
    const pid = parseInt(fs.readFileSync(path.join(LOGS_DIR, `${taskId}.pid`), 'utf-8'), 10);
    return pid > 1 ? pid : null;
  } catch (err) {
    return null;
  }
}

function startMarkerPath(taskId) {
  return path.join(LOGS_DIR, `${taskId}.start`);
}

const sameStart = (a, b) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

function processCommand(pid) {
  const row = processRow(pid);
  return row ? row.command : '';
}

function startMatches(pid, recordedStart) {
  const row = processRow(pid);
  if (!row) return true;
  return sameStart(row.start, recordedStart) || sameStart(localeProcessStart(pid), recordedStart);
}

function readTaskStart(taskId) {
  try {
    return fs.readFileSync(startMarkerPath(taskId), 'utf-8').trim();
  } catch (err) {
    return '';
  }
}

function stripExeExt(name) {
  return isWindows ? name.replace(/\.(exe|cmd|bat|com)$/i, '').toLowerCase() : name;
}

function commandRunsAgent(command) {
  const bins = ['agy', 'claude', 'codex'];
  if (process.env.AGY_BIN) bins.push(process.env.AGY_BIN);
  if (process.env.CLAUDE_BIN) bins.push(process.env.CLAUDE_BIN);
  if (process.env.CODEX_BIN) bins.push(process.env.CODEX_BIN);
  const basenames = new Set(bins.map((b) => stripExeExt(path.basename(b))));
  const tokens = (command.match(/"[^"]*"|'[^']*'|\S+/g) || []).map((t) => t.replace(/["']/g, ''));
  const limit = isWindows ? 8 : 3;
  return tokens.slice(0, limit).some((token) => basenames.has(stripExeExt(path.basename(token).replace(/\.js$/i, ''))));
}

function verifyMarkerPath(taskId) {
  return path.join(LOGS_DIR, `${taskId}.verify`);
}

function isTaskProcessLive(taskId, pid, recordedStart = readTaskStart(taskId)) {
  if (recordedStart && !startMatches(pid, recordedStart)) return false;
  if (fs.existsSync(verifyMarkerPath(taskId))) return isGroupAlive(pid, recordedStart);
  const command = processCommand(pid);
  if (!command) return isGroupAlive(pid, recordedStart);
  return Boolean(recordedStart) || commandRunsAgent(command);
}

function signalTaskTree(pid, signal, start) {
  if (signal !== 'SIGCONT') {
    resourceGuard.resumeTask(pid);
  }
  killProcessTree(pid, signal, start);
}

function resumeLiveTasksAtLoad() {
  let files = [];
  try {
    files = fs.readdirSync(LOGS_DIR);
  } catch (err) {
    return;
  }
  const pids = [];
  for (const file of files) {
    if (!file.endsWith('.pid')) continue;
    const taskId = file.slice(0, -4);
    const pid = readTaskPid(taskId);
    if (pid && isTaskProcessLive(taskId, pid)) pids.push(pid);
  }
  if (pids.length) resourceGuard.resumeLeftovers(pids);
}

resumeLiveTasksAtLoad();

function cancelTask(taskId) {
  if (!TASK_ID_PATTERN.test(taskId)) return { ok: false, code: 400, error: 'Invalid task id' };
  const pid = readTaskPid(taskId);
  const recordedStart = readTaskStart(taskId);
  if (!pid || !isTaskProcessLive(taskId, pid, recordedStart)) {
    return { ok: false, code: 409, error: 'Task process is not running' };
  }
  try {
    fs.writeFileSync(cancelMarkerPath(taskId), new Date().toISOString());
  } catch (err) {}
  try {
    signalTaskTree(pid, 'SIGTERM', recordedStart);
  } catch (err) {
    try {
      fs.unlinkSync(cancelMarkerPath(taskId));
    } catch (unlinkErr) {}
    return { ok: false, code: 500, error: `Could not signal the task: ${err.message}` };
  }
  const record = activeTasks.get(taskId);
  if (record) {
    record.status = 'cancelled';
    record.finishedAt = new Date().toISOString();
  }
  setTimeout(() => {
    if (isTaskProcessLive(taskId, pid, recordedStart)) {
      try {
        signalTaskTree(pid, 'SIGKILL', recordedStart);
      } catch (err) {}
    }
  }, killEscalationMs()).unref();
  return { ok: true, code: 200, id: taskId, status: 'cancelled' };
}

const RETENTION_FILE_PATTERN = /^(a2a_[\w-]+)\.(log|cancelled)$/;

const PRUNE_INTERVAL_MS = 10 * 60 * 1000;
let lastPruneAt = 0;

function pruneOldLogs() {
  const days = settings.get('A2A_LOG_RETENTION_DAYS');
  if (days <= 0 || Date.now() - lastPruneAt < PRUNE_INTERVAL_MS) return;
  lastPruneAt = Date.now();
  const cutoff = Date.now() - days * 86400000;
  let files = [];
  try {
    files = fs.readdirSync(LOGS_DIR);
  } catch (err) {
    return;
  }
  for (const file of files) {
    const match = RETENTION_FILE_PATTERN.exec(file);
    if (!match) continue;
    try {
      const full = path.join(LOGS_DIR, file);
      if (fs.statSync(full).mtimeMs >= cutoff) continue;
      const pid = readTaskPid(match[1]);
      if (pid && isTaskProcessLive(match[1], pid)) continue;
      fs.unlinkSync(full);
    } catch (err) {}
  }
}

function countRunningTasks() {
  let running = 0;
  let files = [];
  try {
    files = fs.readdirSync(LOGS_DIR);
  } catch (err) {
    return 0;
  }
  for (const file of files) {
    if (!file.endsWith('.pid')) continue;
    const taskId = file.slice(0, -4);
    const pid = readTaskPid(taskId);
    if (pid && isTaskProcessLive(taskId, pid)) running++;
  }
  return running;
}

const NO_WORK_SIGNALS = /no output produced|do not have access to (?:command|file|direct)|does not provide direct file|no file[- ]write or terminal|not provisioned/i;

const PLUGINS_DIR = process.env.A2A_PLUGINS_DIR || path.join(process.env.HOME || os.homedir(), '.gemini', 'config', 'plugins');
const PERSONAS_DIR = path.join(PACKAGE_ROOT, 'personas');
const PERSONA_LIMIT = 6000;

function readPersona(file) {
  try {
    if (!fs.existsSync(file)) return null;
    return fs.readFileSync(file, 'utf-8').replace(/^---[\s\S]*?---\s*/, '').trim().slice(0, PERSONA_LIMIT);
  } catch (err) {
    return null;
  }
}

function loadRolePersona(role) {
  if (!role || !/^[\w-]+$/.test(role)) return null;
  try {
    for (const plugin of fs.readdirSync(PLUGINS_DIR)) {
      const persona = readPersona(path.join(PLUGINS_DIR, plugin, 'agents', `${role}.md`));
      if (persona) return persona;
    }
  } catch (err) {}
  return readPersona(path.join(PERSONAS_DIR, `${role}.md`));
}

const USAGE_LOG = path.join(LOGS_DIR, 'usage.jsonl');
const CONVERSATION_ID_PATTERN = /^[A-Za-z0-9][\w-]{7,63}$/;
const TASK_MODES = ['accept-edits', 'plan', 'auto'];
const TASK_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const ERROR_LIMIT = 600;
const CLAUDE_NOTICE = /^\[claude-code:[\w-]+\] \{.*\}\r?\n?/gm;
const VERIFY_OUTPUT_LIMIT = 4000;

function runVerification(command, cwd, logStream, taskId) {
  const timeoutMs = settings.get('A2A_VERIFY_TIMEOUT_MS');
  const maxMemoryMb = settings.get('A2A_TASK_MAX_MEMORY_MB');
  const maxCpuPercent = settings.get('A2A_TASK_MAX_CPU_PERCENT');
  const lowPriority = settings.get('A2A_TASK_LOW_PRIORITY');
  const startedAt = Date.now();
  logStream.write(`\n=== VERIFICATION (run by a2a-panel, not the agent): ${command} ===\n`);
  return new Promise((resolve) => {
    let tail = '';
    let timedOut = false;
    let memoryReason = null;
    let settled = false;
    const vCmd = verificationShellCommand(command);
    const child = spawnCommand(vCmd.bin, vCmd.args, { cwd, env: withoutConnectionKeys(), stdio: ['ignore', 'pipe', 'pipe'], detached: !isWindows, ...vCmd.options });
    const trackFiles = taskId && child.pid ? [`${taskId}.pid`, `${taskId}.start`, `${taskId}.verify`].map((file) => path.join(LOGS_DIR, file)) : [];
    if (trackFiles.length) {
      try {
        fs.writeFileSync(trackFiles[2], command);
        fs.writeFileSync(trackFiles[1], processStart(child.pid));
        fs.writeFileSync(trackFiles[0], String(child.pid));
      } catch (err) {}
    }
    const onData = (data) => {
      const text = data.toString('utf-8');
      logStream.write(text);
      tail = (tail + text).slice(-VERIFY_OUTPUT_LIMIT);
    };
    const killTimers = [];
    const releaseGuard = child.pid ? resourceGuard.watch({
      pid: child.pid,
      maxMemoryMb,
      maxCpuPercent,
      lowPriority,
      onMemory: () => {
        if (settled || memoryReason) return;
        memoryReason = `Used more memory than the limit of ${maxMemoryMb} MB (A2A_TASK_MAX_MEMORY_MB)`;
        try {
          signalTaskTree(child.pid, 'SIGTERM');
        } catch (err) {}
        killTimers.push(setTimeout(() => {
          try {
            signalTaskTree(child.pid, 'SIGKILL');
          } catch (err) {}
        }, killEscalationMs()));
      }
    }) : () => {};
    const settle = (exitCode, extra = '') => {
      if (settled) return;
      settled = true;
      releaseGuard();
      killTimers.forEach(clearTimeout);
      for (const file of trackFiles) fs.rmSync(file, { force: true });
      if (extra) tail = (tail + extra).slice(-VERIFY_OUTPUT_LIMIT);
      const passed = exitCode === 0 && !timedOut && !memoryReason;
      const reasonSuffix = timedOut ? ', timed out' : memoryReason ? ', memory limit exceeded' : '';
      logStream.write(`\n=== VERIFICATION ${passed ? 'PASSED' : 'FAILED'} (exit ${exitCode}${reasonSuffix}) ===\n`);
      resolve({ command, exitCode, passed, timedOut, memoryExceeded: Boolean(memoryReason), memoryReason, durationMs: Date.now() - startedAt, outputTail: tail });
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (err) => settle(-1, `\n${err.message}`));
    child.on('close', (code) => settle(code === null ? -1 : code));
    if (timeoutMs > 0) {
      killTimers.push(setTimeout(() => {
        timedOut = true;
        try {
          signalTaskTree(child.pid, 'SIGTERM');
        } catch (err) {}
        killTimers.push(setTimeout(() => {
          try {
            signalTaskTree(child.pid, 'SIGKILL');
          } catch (err) {}
        }, killEscalationMs()));
      }, timeoutMs));
    }
  });
}

function failureReason({ agentError, agentStatus, provider }, code, stderrTail) {
  const lastStderrLine = stderrTail.trim().split('\n').pop().trim();
  const exit = code === null ? 'was stopped by a signal' : `exited with code ${code}`;
  const reason = agentError
    || (code === 0 ? `Agent finished with status ${agentStatus}` : lastStderrLine || `${PROVIDERS[provider].name} ${exit}`);
  const flat = String(reason).replace(/\s+/g, ' ').trim();
  return flat.length > ERROR_LIMIT ? `${flat.slice(0, ERROR_LIMIT - 1)}…` : flat;
}

function recordUsage(taskRecord) {
  if (!taskRecord.usage) return;
  const models = taskRecord.models || {
    [taskRecord.model || 'default']: {
      total_tokens: Number(taskRecord.usage.total_tokens) || 0
    }
  };
  const entry = {
    at: new Date().toISOString(),
    taskId: taskRecord.id,
    role: taskRecord.role,
    status: taskRecord.status,
    model: taskRecord.model || null,
    conversationId: taskRecord.conversationId || null,
    durationSeconds: taskRecord.durationSeconds || null,
    account: taskRecord.account || 'agy',
    provider: taskRecord.provider || 'agy',
    usage: taskRecord.usage,
    models
  };
  try {
    fs.appendFileSync(USAGE_LOG, JSON.stringify(entry) + '\n');
    rotateUsageLogIfNeeded();
  } catch (err) {}
}

const DEFAULT_USAGE_LOG_MAX_BYTES = 25 * 1024 * 1024;
const USAGE_RETENTION_DAYS = 90;

function rotateUsageLogIfNeeded() {
  const maxBytes = Math.max(1024, Number(process.env.A2A_USAGE_LOG_MAX_BYTES) || DEFAULT_USAGE_LOG_MAX_BYTES);
  let stat;
  try {
    stat = fs.statSync(USAGE_LOG);
  } catch (err) {
    return false;
  }
  if (stat.size <= maxBytes) return false;

  try {
    const raw = fs.readFileSync(USAGE_LOG, 'utf-8');
    const lines = raw.split('\n').filter((l) => l.trim());
    const cutoffMs = Date.now() - USAGE_RETENTION_DAYS * 86400000;
    const recent = [];
    const archived = [];
    for (const line of lines) {
      let atMs = NaN;
      try {
        const parsed = JSON.parse(line);
        atMs = Date.parse(parsed.at || '');
      } catch (err) {
        continue;
      }
      if (!Number.isNaN(atMs) && atMs < cutoffMs) {
        archived.push(line);
      } else {
        recent.push(line);
      }
    }
    // If all records are recent and still huge, archive the oldest half so file size stays bounded 24/7.
    if (archived.length === 0 && recent.length > 2) {
      const split = Math.floor(recent.length / 2);
      archived.push(...recent.splice(0, split));
    }
    if (archived.length > 0) {
      const stamp = new Date().toISOString().slice(0, 7);
      const archivePath = path.join(path.dirname(USAGE_LOG), `usage.archive.${stamp}.jsonl`);
      fs.appendFileSync(archivePath, archived.join('\n') + '\n');
    }
    const tmp = `${USAGE_LOG}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, recent.length ? recent.join('\n') + '\n' : '');
    replaceFile(tmp, USAGE_LOG);
    usageTotalsCache = { key: null, totals: null };
    return true;
  } catch (err) {
    return false;
  }
}

let usageTotalsCache = { key: null, totals: null };

function readUsageTotals() {
  const empty = () => ({
    tasks: 0,
    input_tokens: 0,
    output_tokens: 0,
    thinking_tokens: 0,
    cache_read_tokens: 0,
    total_tokens: 0,
    byRole: {},
    byAccount: {}
  });
  let stat;
  try {
    stat = fs.statSync(USAGE_LOG);
  } catch (err) {
    usageTotalsCache = { key: null, totals: null };
    return empty();
  }
  const cacheKey = `${stat.mtimeMs}:${stat.size}`;
  if (usageTotalsCache.key === cacheKey && usageTotalsCache.totals) {
    return usageTotalsCache.totals;
  }
  const totals = empty();
  let lines = [];
  try {
    lines = fs.readFileSync(USAGE_LOG, 'utf-8').split('\n');
  } catch (err) {
    return totals;
  }
  for (const line of lines) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch (err) {
      continue;
    }
    const usage = entry.usage || {};
    totals.tasks++;
    for (const key of ['input_tokens', 'output_tokens', 'thinking_tokens', 'cache_read_tokens', 'total_tokens']) {
      totals[key] += Number(usage[key]) || 0;
    }
    const role = entry.role || 'unknown';
    const perRole = totals.byRole[role] || (totals.byRole[role] = { tasks: 0, total_tokens: 0 });
    perRole.tasks++;
    perRole.total_tokens += Number(usage.total_tokens) || 0;
    const accountId = entry.account || 'agy';
    const provider = entry.provider || 'agy';
    const perAccount = totals.byAccount[accountId] || (totals.byAccount[accountId] = { provider, tasks: 0, total_tokens: 0 });
    perAccount.tasks++;
    perAccount.total_tokens += Number(usage.total_tokens) || 0;
  }
  usageTotalsCache = { key: cacheKey, totals };
  return totals;
}

// The full prompt an agent receives: role persona, user preferences, task, criteria, verification step.
function buildTaskPrompt({ role, prompt, workspace, preset, acceptance_criteria, verification_command, persona = true }) {
  const card = getAgentCard();
  const list = card.skills || card.roles || [];
  const skillConfig = list.find(r => r.id === role);
  const agyAgentName = skillConfig && skillConfig.agy_agent ? skillConfig.agy_agent : (role && role !== 'lead-software-engineer' ? role : null);
  const preferences = resolvePreferences({ preset, role: role || 'lead-software-engineer', workspace });

  const sections = [];
  if (persona !== false) {
    const rolePersona = loadRolePersona(agyAgentName);
    if (rolePersona) sections.push(`### YOUR ROLE (${agyAgentName})\n${rolePersona}`);
    if (preferences.text) sections.push(preferences.text);
  }
  let finalPrompt = sections.length ? `${sections.join('\n\n')}\n\n### TASK\n${prompt}` : prompt;
  if (acceptance_criteria) {
    const formattedCriteria = Array.isArray(acceptance_criteria)
      ? acceptance_criteria.map((c, i) => `${i + 1}. ${c}`).join('\n')
      : acceptance_criteria;
    finalPrompt += `\n\n### MANDATORY ACCEPTANCE CRITERIA:\n${formattedCriteria}`;
  }
  if (verification_command) {
    finalPrompt += `\n\n### VERIFICATION & VALIDATION STEP:\nBefore declaring completion, execute the following command in the workspace and verify it passes:\n\`${verification_command}\`\nReport the command exit status and test summary in your final output.`;
  }
  return { finalPrompt, preferences };
}

function preferenceFileList(preferences) {
  return preferences.files.map((file) => (file.source === 'workspace' ? `${file.name} (workspace)` : file.name)).join(', ');
}

function runAgyTask({ role, prompt, workspace, mode = 'accept-edits', effort = 'high', model, conversation_id, preset, acceptance_criteria, verification_command, account, persona = true, onChunk, onActivity, onDone, onError }) {
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.trim().startsWith('--')) {
    throw new Error('Invalid task prompt: ' + JSON.stringify(prompt) + ' (empty or looks like a CLI flag)');
  }
  if (conversation_id && !CONVERSATION_ID_PATTERN.test(conversation_id)) {
    throw new Error('Invalid conversation_id');
  }
  if (model && !MODEL_PATTERN.test(model)) {
    throw new Error('Invalid model name');
  }
  if (!TASK_MODES.includes(mode)) {
    throw new Error(`Unsupported mode ${JSON.stringify(mode)}. Use "plan" (read-only), "accept-edits" or "auto".`);
  }
  if (!TASK_EFFORTS.includes(effort)) {
    throw new Error(`Unsupported effort ${JSON.stringify(effort)}. Use ${TASK_EFFORTS.join(', ')}.`);
  }
  const { wallMs, idleMs, maxConcurrent, maxOutputChars, maxMemoryMb, maxCpuPercent, lowPriority } = limits();
  pruneOldLogs();
  if (maxConcurrent > 0) {
    const running = countRunningTasks();
    if (running >= maxConcurrent) {
      throw new Error(`Concurrency limit reached: ${running} of ${maxConcurrent} agent tasks are running. Wait for one to finish or cancel one (change it under Settings, or with A2A_MAX_CONCURRENT).`);
    }
  }
  const taskId = 'a2a_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7);
  if (workspace && !fs.existsSync(workspace)) {
    throw new Error('Workspace does not exist: ' + workspace);
  }
  const targetCwd = workspace || process.cwd();
  if (path.resolve(targetCwd) === PACKAGE_ROOT) {
    throw new Error('A workspace path is required (refusing to run agents inside the bridge directory)');
  }

  const resolvedAcc = resolveAccount(account);
  if (resolvedAcc.budget && resolvedAcc.budget.stop) {
    const { getBudgetUsed } = require('./usage');
    const bUsed = getBudgetUsed(resolvedAcc);
    if (bUsed && bUsed.tokens >= resolvedAcc.budget.tokens) {
      throw new Error(`Account ${resolvedAcc.id} reached its ${resolvedAcc.budget.period} budget of ${resolvedAcc.budget.tokens} tokens (used ${bUsed.tokens}). Raise the budget or pick another account.`);
    }
  }
  const provider = resolvedAcc.provider;
  const effectiveModel = model || resolvedAcc.model || null;
  if (effectiveModel && !MODEL_PATTERN.test(effectiveModel)) {
    throw new Error(`Invalid model name on account ${resolvedAcc.id}`);
  }

  const { finalPrompt, preferences } = buildTaskPrompt({ role, prompt, workspace: targetCwd, preset, acceptance_criteria, verification_command, persona });

  const cmd = buildCommand(provider, {
    prompt: finalPrompt,
    mode,
    effort,
    model: effectiveModel,
    conversationId: conversation_id,
    workspace: targetCwd,
    tools: claudeTools(resolvedAcc),
    hideKeyArgs: hideKeyArgs(resolvedAcc)
  });
  const env = accountEnv(resolvedAcc, process.env);
  const workspaceBefore = snapshotWorkspace(targetCwd);

  const logFilePath = path.join(LOGS_DIR, `${taskId}.log`);
  fs.writeFileSync(logFilePath, [
    `=== TASK STARTED: ${taskId} ===`,
    `Role: ${role || 'lead-software-engineer'}`,
    `Account: ${resolvedAcc.id}`,
    `Provider: ${provider}`,
    `Workspace: ${targetCwd}`,
    `Preset: ${preferences.presetId || 'none'}`,
    `Preferences: ${preferenceFileList(preferences) || 'none'}`,
    `Started: ${new Date().toISOString()}`,
    `Prompt:\n${finalPrompt}`,
    `--------------------------------------------------\n\n`
  ].join('\n'));
  const logStream = fs.createWriteStream(logFilePath, { flags: 'a' });

  const taskRecord = {
    id: taskId,
    role: role || 'lead-software-engineer',
    account: resolvedAcc.id,
    provider,
    prompt,
    workspace: targetCwd,
    status: 'running',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    logFile: logFilePath,
    output: '',
    model: effectiveModel,
    preset: preferences.presetId,
    preferenceFiles: preferences.files.map((file) => ({ name: file.name, source: file.source })),
    conversationId: conversation_id || null,
    usage: null,
    verification: null,
    changes: '',
    error: null,
    lastActivity: null,
    lastOutputAt: Date.now(),
    process: null
  };

  activeTasks.set(taskId, taskRecord);

  const proc = spawnCommand(cmd.bin, cmd.args, {
    cwd: targetCwd,
    env,
    stdio: cmd.stdin !== null ? ['pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe'],
    detached: !isWindows
  });

  if (cmd.stdin !== null && proc.stdin) {
    proc.stdin.on('error', () => {});
    proc.stdin.write(cmd.stdin);
    proc.stdin.end();
  }

  taskRecord.process = proc;
  logStream.on('error', () => {});
  if (proc.pid) {
    try {
      fs.writeFileSync(path.join(LOGS_DIR, `${taskId}.pid`), String(proc.pid));
      fs.writeFileSync(startMarkerPath(taskId), processStart(proc.pid));
    } catch (err) {}
  }

  const removeProcessFiles = () => {
    for (const file of [`${taskId}.pid`, `${taskId}.start`]) {
      try {
        fs.unlinkSync(path.join(LOGS_DIR, file));
      } catch (err) {}
    }
  };
  let spawnFailed = false;
  let finished = false;
  taskRecord.outputChars = 0;
  taskRecord.outputTruncated = false;
  const timers = [];
  let releaseGuard = () => {};

  const stopTimers = () => {
    finished = true;
    releaseGuard();
    for (const timer of timers) {
      clearTimeout(timer);
      clearInterval(timer);
    }
  };

  const expire = (reason) => {
    if (finished || taskRecord.timeoutReason) return;
    taskRecord.timeoutReason = reason;
    try {
      signalTaskTree(proc.pid, 'SIGTERM');
    } catch (err) {}
    const escalation = setTimeout(() => {
      if (finished) return;
      try {
        signalTaskTree(proc.pid, 'SIGKILL');
      } catch (err) {}
    }, killEscalationMs());
    escalation.unref();
    timers.push(escalation);
  };

  if (proc.pid) {
    releaseGuard = resourceGuard.watch({
      pid: proc.pid,
      maxMemoryMb,
      maxCpuPercent,
      lowPriority,
      onMemory: () => {
        expire(`Used more memory than the limit of ${maxMemoryMb} MB (A2A_TASK_MAX_MEMORY_MB)`);
      }
    });
  }

  if (wallMs > 0) {
    const wallTimer = setTimeout(() => expire(`Timed out after ${Math.round(wallMs / 1000)}s of wall-clock time (A2A_TASK_TIMEOUT_MS)`), wallMs);
    wallTimer.unref();
    timers.push(wallTimer);
  }
  if (idleMs > 0) {
    const idleTimer = setInterval(() => {
      if (Date.now() - taskRecord.lastOutputAt > idleMs) {
        expire(`No output for ${Math.round(idleMs / 1000)}s (A2A_IDLE_TIMEOUT_MS)`);
      }
    }, Math.min(1000, idleMs));
    idleTimer.unref();
    timers.push(idleTimer);
  }

  const appendOutput = (text) => {
    taskRecord.outputChars += text.length;
    taskRecord.output += text;
    if (maxOutputChars > 0 && taskRecord.output.length > maxOutputChars) {
      taskRecord.output = taskRecord.output.slice(-maxOutputChars);
      taskRecord.outputTruncated = true;
    }
    logStream.write(text);
    if (onChunk) onChunk(text);
  };

  const parser = createParser(provider, {
    onText: appendOutput,
    onLog: (text) => {
      taskRecord.lastActivity = text.trim();
      logStream.write(text);
      if (onActivity) onActivity(taskRecord.lastActivity);
    },
    onInit: (conversationId) => {
      if (conversationId) taskRecord.conversationId = conversationId;
    },
    onRateLimit: (info) => {
      if (provider === 'claude') taskRecord.rateLimitInfo = info;
      if (provider === 'codex') taskRecord.rateLimits = info;
    },
    onResult: (result) => {
      taskRecord.agentStatus = result.status || null;
      if (result.status !== 'SUCCESS' && result.error) {
        taskRecord.agentError = result.error;
      }
      taskRecord.usage = result.usage || null;
      if (result.models) taskRecord.models = result.models;
      if (!knowsPrices(resolvedAcc)) {
        for (const counted of [taskRecord.usage, ...Object.values(taskRecord.models || {})]) if (counted) delete counted.cost_usd;
      }
      if (result.rateLimitInfo) taskRecord.rateLimitInfo = result.rateLimitInfo;
      if (result.rateLimits) taskRecord.rateLimits = result.rateLimits;
      taskRecord.durationSeconds = result.duration_seconds || null;
      if (result.conversation_id) taskRecord.conversationId = result.conversation_id;
      if (!taskRecord.output && typeof result.response === 'string') appendOutput(result.response);
    }
  });

  const signInPrompt = signInPromptPattern(provider);
  let signInDetected = false;
  let stdoutTail = '';
  proc.stdout.on('data', (data) => {
    taskRecord.lastOutputAt = Date.now();
    const text = data.toString('utf-8');
    parser.push(text);
    stdoutTail = (stdoutTail + text).slice(-4000);
    if (signInPrompt && signInPrompt.test(stdoutTail)) {
      signInDetected = true;
      expire(`Account ${resolvedAcc.id} asked for a sign-in instead of running the task`);
    }
  });

  let stderrTail = '';
  proc.stderr.on('data', (data) => {
    taskRecord.lastOutputAt = Date.now();
    let text = data.toString('utf-8');
    if (provider === 'claude') {
      text = text.replace(CLAUDE_NOTICE, (notice) => {
        logStream.write(notice);
        return '';
      });
    }
    if (!text) return;
    stderrTail = (stderrTail + text).slice(-4000);
    appendOutput(text);
    if (signInPrompt && signInPrompt.test(stderrTail)) {
      signInDetected = true;
      expire(`Account ${resolvedAcc.id} asked for a sign-in instead of running the task`);
    }
  });

  proc.on('error', (err) => {
    spawnFailed = true;
    stopTimers();
    taskRecord.status = 'failed';
    taskRecord.finishedAt = new Date().toISOString();
    taskRecord.error = err.message;
    taskRecord.exitCode = -1;
    taskRecord.process = null;
    removeProcessFiles();
    logStream.write(`\n\n[TASK ERROR]: ${err.message}\n`);
    logStream.write(`\n=== TASK FINISHED: Exit code -1 (failed) ===\n`);
    logStream.end();
    pruneCompletedTasks();
    if (onError) onError(err);
  });

  proc.on('close', (code) => {
    if (spawnFailed) return;
    stopTimers();
    parser.end();
    if (fs.existsSync(cancelMarkerPath(taskId))) taskRecord.status = 'cancelled';
    if (taskRecord.status !== 'cancelled') {
      taskRecord.status = code === 0 ? 'completed' : 'failed';
      if (taskRecord.timeoutReason) {
        taskRecord.status = 'failed';
        taskRecord.error = taskRecord.timeoutReason;
      } else if (code !== 0 || (taskRecord.agentStatus && taskRecord.agentStatus !== 'SUCCESS')) {
        taskRecord.status = 'failed';
        taskRecord.error = failureReason(taskRecord, code, stderrTail);
      } else if (NO_WORK_SIGNALS.test(taskRecord.output)) {
        taskRecord.status = 'failed';
        taskRecord.error = 'Agent reported it could not edit files or run commands; no work was done';
      }
    }
    if (taskRecord.status === 'failed') {
      const authPattern = authFailurePattern(provider);
      const failureText = `${taskRecord.agentError || ''}\n${stderrTail}`;
      if (signInDetected || authPattern.test(failureText)) {
        const match = failureText.match(authPattern);
        const detail = match ? match[0] : 'sign-in required';
        if (resolvedAcc.apiKey) {
          markSignedOut(resolvedAcc.id, 'The provider rejected the API key during a task. Replace it with Change key.');
          taskRecord.error = `The API key of account ${resolvedAcc.id} was rejected (${detail}). Replace it in the panel (Accounts, Change key) or with "a2a-panel accounts key ${resolvedAcc.id}".`;
        } else {
          markSignedOut(resolvedAcc.id, 'Authentication failed during task');
          taskRecord.error = `Account ${resolvedAcc.id} is not signed in (${detail}). ${signInAdvice(resolvedAcc)}`;
        }
      }
      logStream.write(`\n[A2A] Marked failed: ${taskRecord.error}\n`);
    }
    const finalize = () => {
      taskRecord.finishedAt = new Date().toISOString();
      taskRecord.exitCode = code;
      taskRecord.process = null;
      taskRecord.changes = describeChanges(targetCwd, workspaceBefore);
      recordUsage(taskRecord);
      try {
        const { parseClaudeQuota, parseCodexQuota, findCodexRolloutRateLimits, checkAgyQuotaExhaustion, limitsAfterSuccess } = require('./usage');
        const { updateAccountLimits, getAccount } = require('./accounts');
        let newLimits = null;
        if (provider === 'claude') {
          newLimits = parseClaudeQuota(taskRecord.rateLimitInfo, taskRecord);
        } else if (provider === 'codex') {
          let rl = taskRecord.rateLimits;
          if (!rl) {
            rl = findCodexRolloutRateLimits(resolvedAcc, taskRecord.conversationId);
          }
          if (rl) {
            newLimits = parseCodexQuota(rl);
          }
        } else if (provider === 'agy') {
          newLimits = checkAgyQuotaExhaustion(taskRecord, stderrTail);
        }
        newLimits = newLimits || limitsAfterSuccess((getAccount(resolvedAcc.id) || {}).limits, taskRecord);
        if (newLimits) {
          updateAccountLimits(resolvedAcc.id, newLimits);
        }
      } catch (err) {}
      removeProcessFiles();
      logStream.write(`\n\n=== TASK FINISHED: Exit code ${code} (${taskRecord.status}) ===\n`);
      logStream.end();
      pruneCompletedTasks();
      if (onDone) onDone(taskRecord);
    };

    if (!verification_command || taskRecord.status !== 'completed') {
      finalize();
      return;
    }
    removeProcessFiles();
    taskRecord.status = 'running';
    runVerification(verification_command, targetCwd, logStream, taskId).then((verification) => {
      taskRecord.verification = verification;
      taskRecord.status = 'completed';
      if (fs.existsSync(cancelMarkerPath(taskId))) {
        taskRecord.status = 'cancelled';
        taskRecord.error = 'Cancelled while the verification command was running';
        logStream.write(`\n[A2A] ${taskRecord.error}\n`);
      } else if (!verification.passed) {
        taskRecord.status = 'failed';
        taskRecord.error = verification.memoryReason
          ? verification.memoryReason
          : verification.timedOut
            ? `Verification timed out: ${verification_command}`
            : `Verification failed (exit ${verification.exitCode}): ${verification_command}`;
        logStream.write(`\n[A2A] Marked failed: ${taskRecord.error}\n`);
      }
      finalize();
    });
  });

  return {
    taskId,
    taskRecord,
    cancel: () => {
      releaseGuard();
      if (proc && !proc.killed) {
        if (proc.pid) resourceGuard.resumeTask(proc.pid);
        proc.kill('SIGTERM');
        taskRecord.status = 'cancelled';
        taskRecord.finishedAt = new Date().toISOString();
      }
    }
  };
}

const runTask = runAgyTask;

module.exports = {
  AGY_BIN,
  getAgentCard,
  buildTaskPrompt,
  runTask,
  runAgyTask,
  cancelTask,
  cancelMarkerPath,
  isTaskProcessLive,
  readUsageTotals,
  countRunningTasks,
  USAGE_LOG,
  activeTasks,
  pruneCompletedTasks,
  rotateUsageLogIfNeeded,
  LOGS_DIR,
  TASK_ID_PATTERN
};

