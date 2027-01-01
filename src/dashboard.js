const fs = require('fs');
const path = require('path');
const { execFileCommand, isWindows } = require('./platform');
const { getAgentCard, buildTaskPrompt, runAgyTask, cancelTask, isTaskProcessLive, activeTasks, readUsageTotals, LOGS_DIR, TASK_ID_PATTERN } = require('./dispatcher');
const presets = require('./presets');
const accounts = require('./accounts');
const providers = require('./providers');
const accountLogin = require('./account-login');
const teams = require('./teams');
const { findProviderIcon } = require('./provider-icons');
const { PACKAGE_ROOT } = require('./config');
const updates = require('./updates');
const settings = require('./settings');
const telegram = require('./telegram');
const apiServices = require('./api-services');
const sessionApi = require('./session-api');
const approvals = require('./approvals');
const actions = require('./remote-actions');
const miniapp = require('./miniapp');
const security = require('./security');
const configChanges = require('./config-changes');
const setupGuide = require('./setup-guide');
const plugins = require('./plugins');
const { usageStamp } = require('./usage');

const BASE_PATH = '/dashboard';
const DIST_DIR = path.join(PACKAGE_ROOT, 'panel', 'dist');
const TOKEN_PLACEHOLDER = '__A2A_TOKEN__';
const LEGACY_STALE_MS = 12 * 60 * 60 * 1000;
const FINISH_GRACE_MS = 10000;
const HEAD_BYTES = 16000;
const DETAIL_HEAD_BYTES = 80000;
const TAIL_BYTES = 6000;
const MAX_TASKS = 200;
const MAX_REMOVED_TASKS = 1000;
const TASK_FILE_TYPES = ['log', 'cancelled', 'pid', 'start', 'verify'];
const MAX_PROMPT_LENGTH = 20000;
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_WAIT_SECONDS = 3600;
const APP_LOG_BYTES = 12000;
const LOG_SEPARATOR = '--------------------------------------------------';
const MODES = ['accept-edits', 'plan'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const START_TIME = Date.now();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json'
};

const PAGE_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin'
};

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(payload);
}

function sendText(res, status, text) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function readHead(full, bytes) {
  const fd = fs.openSync(full, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.toString('utf-8', 0, n);
  } finally {
    fs.closeSync(fd);
  }
}

function readTail(full, bytes) {
  const stat = fs.statSync(full);
  const fd = fs.openSync(full, 'r');
  try {
    const len = Math.min(bytes, stat.size);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, stat.size - len);
    return buf.toString('utf-8');
  } finally {
    fs.closeSync(fd);
  }
}

function pidFile(id) {
  return path.join(LOGS_DIR, `${id}.pid`);
}

function cancelMarker(id) {
  return path.join(LOGS_DIR, `${id}.cancelled`);
}

function isAlive(id) {
  if (!fs.existsSync(pidFile(id))) return true;
  const pid = parseInt(fs.readFileSync(pidFile(id), 'utf-8'), 10);
  if (!pid) return false;
  return isTaskProcessLive(id, pid);
}

function extractPrompt(head) {
  const start = head.indexOf('Prompt:\n');
  if (start === -1) return '';
  const rest = head.slice(start + 'Prompt:\n'.length);
  const end = rest.indexOf(`\n${LOG_SEPARATOR}\n`);
  const body = end === -1 ? rest : rest.slice(0, end);
  const marker = body.indexOf('### TASK\n');
  return marker === -1 ? body : body.slice(marker + '### TASK\n'.length);
}

function parseLog(id, headBytes = HEAD_BYTES) {
  const full = path.join(LOGS_DIR, `${id}.log`);
  const stat = fs.statSync(full);
  const head = readHead(full, headBytes);
  const grab = (re) => (head.match(re) || [])[1] || '';
  const tail = readTail(full, 1500);
  const finished = tail.match(/=== TASK FINISHED: Exit code (\S+) \((\w+)\) ===/);
  const hasPid = fs.existsSync(pidFile(id));
  const cancelRequested = fs.existsSync(cancelMarker(id));

  let status = 'running';
  if (finished) status = finished[2];
  else if (!isAlive(id)) status = Date.now() - stat.mtimeMs < FINISH_GRACE_MS ? 'running' : 'stale';
  else if (!hasPid && Date.now() - stat.mtimeMs > LEGACY_STALE_MS) status = 'stale';
  if (cancelRequested && (status === 'failed' || status === 'stale')) status = 'cancelled';

  const startedAt = grab(/^Started: (.*)$/m);
  const finishedAt = status === 'running' ? null : new Date(stat.mtimeMs).toISOString();
  const endMs = finishedAt ? Date.parse(finishedAt) : Date.now();
  const startMs = Date.parse(startedAt);
  const errorMatch = tail.match(/\[A2A\] Marked failed: (.*)/) || tail.match(/\[TASK ERROR\]: (.*)/);

  return {
    id,
    role: grab(/^Role: (.*)$/m),
    account: grab(/^Account: (.*)$/m) || null,
    provider: grab(/^Provider: (.*)$/m) || null,
    workspace: grab(/^Workspace: (.*)$/m),
    preset: ['', 'none'].includes(grab(/^Preset: (.*)$/m)) ? null : grab(/^Preset: (.*)$/m),
    preferences: ['', 'none'].includes(grab(/^Preferences: (.*)$/m)) ? [] : grab(/^Preferences: (.*)$/m).split(', '),
    startedAt,
    finishedAt,
    updatedAt: new Date(stat.mtimeMs).toISOString(),
    durationMs: Number.isNaN(startMs) ? null : Math.max(0, endMs - startMs),
    status,
    exitCode: finished ? finished[1] : null,
    sizeBytes: stat.size,
    cancellable: status === 'running' && hasPid,
    cancelRequested,
    error: errorMatch ? errorMatch[1].trim() : null,
    prompt: extractPrompt(head)
  };
}

function toSummary(task) {
  const { prompt, ...rest } = task;
  return { ...rest, promptPreview: prompt.replace(/\s+/g, ' ').slice(0, 160) };
}

const summaryCache = new Map();
const RUNNING_SUMMARY_TTL_MS = 1000;
const MAX_SUMMARY_CACHE = MAX_TASKS * 2;

function cachedSummary(id, names) {
  const stat = fs.statSync(path.join(LOGS_DIR, `${id}.log`));
  const key = `${stat.mtimeMs}:${stat.size}:${names.has(`${id}.pid`) ? 1 : 0}:${names.has(`${id}.cancelled`) ? 1 : 0}`;
  const hit = summaryCache.get(id);
  if (hit && hit.key === key && (hit.summary.status !== 'running' || Date.now() - hit.at < RUNNING_SUMMARY_TTL_MS)) return hit.summary;
  const summary = toSummary(parseLog(id));
  if (summaryCache.size >= MAX_SUMMARY_CACHE) {
    const oldest = summaryCache.keys().next().value;
    if (oldest !== undefined) summaryCache.delete(oldest);
  }
  summaryCache.set(id, { key, summary, at: Date.now() });
  return summary;
}

function listTasks() {
  if (!fs.existsSync(LOGS_DIR)) return [];
  const names = new Set(fs.readdirSync(LOGS_DIR));
  const ids = [...names].filter((f) => /^a2a_[\w-]+\.log$/.test(f)).map((f) => f.replace(/\.log$/, ''));
  for (const id of summaryCache.keys()) if (!names.has(`${id}.log`)) summaryCache.delete(id);
  return ids
    .map((id) => {
      try {
        return cachedSummary(id, names);
      } catch (err) {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, MAX_TASKS);
}

function removeTasks(ids) {
  const result = { removed: [], running: [], missing: [] };
  for (const id of new Set(ids)) {
    if (!fs.existsSync(path.join(LOGS_DIR, `${id}.log`))) {
      result.missing.push(id);
    } else if (parseLog(id).status === 'running') {
      result.running.push(id);
    } else {
      for (const type of TASK_FILE_TYPES) fs.rmSync(path.join(LOGS_DIR, `${id}.${type}`), { force: true });
      fs.rmSync(path.join(LOGS_DIR, 'mcp-tasks', `${id}.json`), { force: true });
      activeTasks.delete(id);
      result.removed.push(id);
    }
  }
  return result;
}

async function clearTasks(req, res) {
  let ids;
  try {
    ({ ids } = await readJson(req));
  } catch (err) {
    return sendJson(res, 400, { error: err.message });
  }
  const valid = Array.isArray(ids) && ids.length > 0 && ids.length <= MAX_REMOVED_TASKS
    && ids.every((id) => typeof id === 'string' && TASK_ID_PATTERN.test(id));
  if (!valid) return sendJson(res, 400, { error: `ids must list 1 to ${MAX_REMOVED_TASKS} task ids` });
  try {
    return sendJson(res, 200, removeTasks(ids));
  } catch (err) {
    return sendJson(res, 500, { error: `Could not remove every task: ${err.message}` });
  }
}

function recentWorkspaces(tasks) {
  const seen = new Set();
  for (const task of tasks) {
    if (task.workspace && !seen.has(task.workspace) && fs.existsSync(task.workspace)) seen.add(task.workspace);
    if (seen.size >= 10) break;
  }
  return Array.from(seen);
}

function listRoles() {
  return (getAgentCard().skills || []).map((s) => ({
    id: s.id,
    name: s.name,
    description: s.description,
    tags: s.tags || []
  }));
}

function validateDispatch(body) {
  const roles = listRoles().map((r) => r.id);
  if (typeof body.role !== 'string' || !roles.includes(body.role)) return 'Unknown role';
  if (typeof body.prompt !== 'string' || !body.prompt.trim()) return 'Prompt is required';
  if (body.prompt.trim().startsWith('--')) return 'Prompt must not start with "--"';
  if (body.prompt.length > MAX_PROMPT_LENGTH) return `Prompt is longer than ${MAX_PROMPT_LENGTH} characters`;
  if (typeof body.workspace !== 'string' || !path.isAbsolute(body.workspace)) return 'Workspace must be an absolute path';
  let stat;
  try {
    stat = fs.statSync(body.workspace);
  } catch (err) {
    return 'Workspace does not exist';
  }
  if (!stat.isDirectory()) return 'Workspace is not a directory';
  if (body.mode !== undefined && !MODES.includes(body.mode)) return 'Unsupported mode';
  if (body.effort !== undefined && !EFFORTS.includes(body.effort)) return 'Unsupported effort';
  if (body.preset !== undefined && body.preset !== null && typeof body.preset !== 'string') return 'preset must be a preset id, or null for none';
  if (body.account !== undefined && body.account !== null) {
    if (typeof body.account !== 'string' || !accounts.getAccount(body.account)) return 'Unknown account';
  }
  return null;
}

function startTask(body) {
  const problem = validateDispatch(body);
  if (problem) throw new Error(problem);
  return runAgyTask({
    role: body.role,
    prompt: body.prompt,
    workspace: body.workspace,
    mode: body.mode || 'accept-edits',
    effort: body.effort || 'high',
    model: body.model,
    conversation_id: body.conversation_id,
    preset: body.preset,
    account: body.account
  });
}

async function dispatch(req, res) {
  let body;
  try {
    body = await readJson(req);
  } catch (err) {
    return sendJson(res, 400, { error: err.message });
  }
  try {
    const { taskId } = startTask(body);
    return sendJson(res, 202, { taskId, status: 'running' });
  } catch (err) {
    return sendJson(res, 400, { error: err.message });
  }
}

async function previewPrompt(req, res) {
  let body;
  try {
    body = await readJson(req);
  } catch (err) {
    return sendJson(res, 400, { error: err.message });
  }
  if (typeof body.role !== 'string' || !listRoles().some((r) => r.id === body.role)) return sendJson(res, 400, { error: 'Unknown role' });
  const workspace = typeof body.workspace === 'string' && path.isAbsolute(body.workspace) && fs.existsSync(body.workspace) ? body.workspace : null;
  try {
    const { finalPrompt, preferences } = buildTaskPrompt({
      role: body.role,
      prompt: typeof body.prompt === 'string' && body.prompt.trim() ? body.prompt : '(your task)',
      workspace,
      preset: body.preset
    });
    return sendJson(res, 200, {
      prompt: finalPrompt,
      preset: preferences.presetId,
      files: preferences.files.map((file) => ({ name: file.name, source: file.source }))
    });
  } catch (err) {
    return sendJson(res, err.code === 404 ? 404 : 400, { error: err.message });
  }
}

async function handleTelegram(req, res, method, pathname) {
  const fail = (err) => sendJson(res, err instanceof telegram.TelegramError ? err.code : err.message === 'Payload too large' || err.message === 'Invalid JSON' ? 400 : 500, { error: err.message });

  if (method === 'GET' && pathname === '/api/telegram/status') {
    sendJson(res, 200, { status: telegram.getStatus(), commands: telegram.COMMANDS.map(([command, description]) => ({ command, description })) });
    return true;
  }

  if (method === 'POST' && pathname === '/api/telegram/test') {
    try {
      const body = await readJson(req);
      sendJson(res, 200, await telegram.test({ token: body.token || undefined, chatId: body.chatId || undefined }));
    } catch (err) {
      fail(err);
    }
    return true;
  }

  if (method === 'POST' && pathname === '/api/telegram/discover') {
    try {
      const body = await readJson(req);
      sendJson(res, 200, await telegram.discoverChats({ token: body.token || undefined }));
    } catch (err) {
      fail(err);
    }
    return true;
  }

  if (method === 'POST' && pathname === '/api/telegram/send') {
    try {
      const body = await readJson(req);
      sendJson(res, 200, await telegram.notifyUser({ text: body.text, choices: body.choices }));
    } catch (err) {
      fail(err);
    }
    return true;
  }

  if (method === 'POST' && pathname === '/api/telegram/inbox/wait') {
    let body;
    try {
      body = await readJson(req);
    } catch (err) {
      fail(err);
      return true;
    }
    const seconds = Number(body.timeoutSeconds);
    const timeoutMs = Math.min(Number.isFinite(seconds) && seconds >= 0 ? seconds : 300, 3600) * 1000;
    let cancel = null;
    const gone = () => {
      if (cancel) cancel();
    };
    res.on('close', gone);
    const messages = await telegram.waitForUser({ timeoutMs, onRegister: (fn) => { cancel = fn; } });
    if (res.destroyed || res.writableEnded) telegram.requeue(messages);
    else sendJson(res, 200, { messages, status: telegram.getStatus() });
    return true;
  }

  sendJson(res, 404, { error: 'Not found' });
  return true;
}

async function handleApprovals(req, res, method, pathname) {
  const run = async (fn) => {
    try {
      await fn();
    } catch (err) {
      const status = err instanceof approvals.ApprovalError ? err.status : err.message === 'Payload too large' || err.message === 'Invalid JSON' ? 400 : 500;
      sendJson(res, status, { error: err.message, code: err.code, ...(err.approval ? { approval: err.approval } : {}) });
    }
  };
  if (method === 'GET' && pathname === '/api/approvals') {
    await run(async () => {
      await actions.syncPlans();
      sendJson(res, 200, approvals.list({ history: 50 }));
    });
    return true;
  }
  if (method === 'POST' && pathname === '/api/approvals') {
    await run(async () => {
      const { title, details, risk, minutes, from } = await readJson(req);
      if (minutes !== undefined && !(Number.isFinite(minutes) && minutes >= 1 && minutes <= 1440)) throw new approvals.ApprovalError('minutes must be 1 to 1440');
      const { approval } = await approvals.create({ kind: 'agent-question', params: { title, details, risk }, source: 'agent', requestedBy: typeof from === 'string' && from.trim() ? from : 'An agent', minutes });
      sendJson(res, 201, { approval });
    });
    return true;
  }
  const match = pathname.match(/^\/api\/approvals\/(ap_[a-f0-9]{16})\/(decision|wait|withdraw)$/);
  if (method === 'POST' && match && match[2] === 'decision') {
    await run(async () => {
      const { decision, fingerprint } = await readJson(req);
      sendJson(res, 200, { approval: await approvals.decide(match[1], { decision, fingerprint, by: 'You, in the panel', via: 'panel' }) });
    });
    return true;
  }
  if (method === 'POST' && match && match[2] === 'withdraw') {
    await run(async () => {
      approvals.withdraw((record) => record.id === match[1] && (record.kind === 'agent-question' || record.kind === 'config-change'), 'The agent does not wait for this anymore.');
      sendJson(res, 200, { approval: approvals.get(match[1]) });
    });
    return true;
  }
  if (method === 'POST' && match) {
    await run(async () => {
      const seconds = Number((await readJson(req)).timeoutSeconds);
      let cancel = null;
      res.on('close', () => cancel && cancel());
      const approval = await approvals.wait(match[1], Math.min(Number.isFinite(seconds) && seconds >= 0 ? seconds : 300, MAX_WAIT_SECONDS) * 1000, (fn) => { cancel = fn; });
      if (!res.destroyed) sendJson(res, 200, { approval });
    });
    return true;
  }
  sendJson(res, 404, { error: 'Not found' });
  return true;
}

// /api/presets[/:id[/default]]
async function handlePresets(req, res, method, pathname) {
  const match = pathname.match(/^\/api\/presets(?:\/([\w-]+)(?:\/(default))?)?$/);
  if (!match) return false;
  const [, id, action] = match;
  const run = async (fn) => {
    try {
      await fn();
    } catch (err) {
      if (err instanceof presets.PresetError) return sendJson(res, err.code, { error: err.message });
      return sendJson(res, err.message === 'Payload too large' || err.message === 'Invalid JSON' ? 400 : 500, { error: err.message });
    }
  };

  if (!id && method === 'GET') {
    await run(() => sendJson(res, 200, { presets: presets.listPresets(), templates: presets.listTemplates(), defaultPreset: presets.getDefaultPresetId() }));
    return true;
  }
  if (!id && method === 'POST') {
    await run(async () => sendJson(res, 201, { preset: presets.createPreset(await readJson(req)) }));
    return true;
  }
  if (id && action === 'default' && (method === 'POST' || method === 'DELETE')) {
    await run(() => {
      if (method === 'POST') presets.setDefaultPresetId(id);
      else if (presets.getDefaultPresetId() === id) presets.setDefaultPresetId(null);
      sendJson(res, 200, { defaultPreset: presets.getDefaultPresetId() });
    });
    return true;
  }
  if (id && !action && method === 'GET') {
    await run(() => sendJson(res, 200, { preset: presets.getPreset(id) }));
    return true;
  }
  if (id && !action && method === 'PUT') {
    await run(async () => sendJson(res, 200, { preset: presets.updatePreset(id, await readJson(req)) }));
    return true;
  }
  if (id && !action && method === 'DELETE') {
    await run(() => {
      presets.deletePreset(id);
      sendJson(res, 200, { deleted: id });
    });
    return true;
  }
  sendJson(res, 405, { error: 'Method not allowed' });
  return true;
}

function decorateAccount(acc) {
  const { getBudgetUsed, accountUsageTotals, limitsView } = require('./usage');
  const u = accountUsageTotals(acc);
  return {
    ...acc,
    signInGroup: undefined,
    sharesSignInWith: acc.sharesSignInWith || null,
    system: Boolean(acc.system),
    attention: accounts.attentionOf(acc),
    yearToken: acc.yearToken || null,
    usage: { tasks: u.tasks, total_tokens: u.total_tokens },
    budget: acc.budget || null,
    limits: limitsView(acc.limits),
    budgetUsed: acc.budget ? getBudgetUsed(acc) : null,
    avatarUrl: acc.avatarUrl || null,
    apiKey: acc.apiKey ? { ...acc.apiKey, serviceName: (apiServices.getService(acc.apiKey.service) || { name: acc.apiKey.service }).name } : null
  };
}

async function handleAccounts(req, res, method, pathname) {
  if (!pathname.startsWith('/api/accounts')) return false;

  const run = async (fn) => {
    try {
      await fn();
    } catch (err) {
      if (err instanceof accounts.AccountError) return sendJson(res, err.code, { error: err.message });
      return sendJson(res, err.message === 'Payload too large' || err.message === 'Invalid JSON' ? 400 : 500, { error: err.message });
    }
  };

  const loginMatch = pathname.match(/^\/api\/accounts\/logins\/([\w-]+)(?:\/(code|cancel))?$/);
  if (loginMatch) {
    const [, loginId, action] = loginMatch;
    if (method === 'GET' && !action) {
      await run(() => {
        const login = accountLogin.getLogin(loginId);
        if (!login) return sendJson(res, 404, { error: 'Login session not found' });
        sendJson(res, 200, { login });
      });
      return true;
    }
    if (method === 'POST' && action === 'code') {
      await run(async () => {
        const body = await readJson(req);
        const login = accountLogin.submitCode(loginId, body.code);
        sendJson(res, 200, { login });
      });
      return true;
    }
    if (method === 'POST' && action === 'cancel') {
      await run(() => {
        const login = accountLogin.cancelLogin(loginId);
        sendJson(res, 200, { login });
      });
      return true;
    }
    sendJson(res, 405, { error: 'Method not allowed' });
    return true;
  }

  const avatarMatch = pathname.match(/^\/api\/accounts\/([\w-]+)\/avatar$/);
  if (avatarMatch) {
    const [, targetId] = avatarMatch;
    if (method === 'GET') {
      const account = accounts.getAccount(targetId);
      if (!account) return sendJson(res, 404, { error: 'Account not found' });
      const info = accounts.getAvatarFileInfo(targetId, Boolean(account.system));
      if (!info) return sendJson(res, 404, { error: 'No avatar found' });
      try {
        const bytes = fs.readFileSync(info.path);
        res.writeHead(200, {
          'Content-Type': info.contentType,
          'Content-Length': bytes.length,
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'",
          'Cache-Control': 'no-cache'
        });
        res.end(bytes);
      } catch (err) {
        return sendJson(res, 404, { error: 'Could not read avatar' });
      }
      return true;
    }
    if (method === 'PUT') {
      await run(async () => {
        const body = await readJson(req);
        if (!body || typeof body.image !== 'string') {
          return sendJson(res, 400, { error: 'Missing image data URL' });
        }
        const updated = accounts.saveAvatar(targetId, body.image);
        sendJson(res, 200, { account: decorateAccount(updated) });
      });
      return true;
    }
    if (method === 'DELETE') {
      await run(() => {
        const updated = accounts.deleteAvatar(targetId);
        sendJson(res, 200, { account: decorateAccount(updated) });
      });
      return true;
    }
    sendJson(res, 405, { error: 'Method not allowed' });
    return true;
  }

  const budgetMatch = pathname.match(/^\/api\/accounts\/([\w-]+)\/budget$/);
  if (budgetMatch) {
    const [, targetId] = budgetMatch;
    if (method === 'PUT') {
      await run(async () => {
        const body = await readJson(req);
        if (!body || typeof body !== 'object') {
          return sendJson(res, 400, { error: 'Invalid request body' });
        }
        const { period, tokens, stop } = body;
        if (!['day', 'week', 'month'].includes(period)) {
          return sendJson(res, 400, { error: 'Period must be day, week, or month' });
        }
        if (!Number.isInteger(tokens) || tokens < 1000) {
          return sendJson(res, 400, { error: 'Tokens must be an integer >= 1000' });
        }
        if (typeof stop !== 'boolean') {
          return sendJson(res, 400, { error: 'Stop must be a boolean' });
        }
        const updated = accounts.setAccountBudget(targetId, { period, tokens, stop });
        sendJson(res, 200, { account: decorateAccount(updated) });
      });
      return true;
    }
    if (method === 'DELETE') {
      await run(() => {
        const updated = accounts.setAccountBudget(targetId, null);
        sendJson(res, 200, { account: decorateAccount(updated) });
      });
      return true;
    }
    sendJson(res, 405, { error: 'Method not allowed' });
    return true;
  }

  const accountMatch = pathname.match(/^\/api\/accounts(?:\/([\w-]+)(?:\/(check|login|logout|models|api-key|duplicate|token))?)?$/);
  if (!accountMatch) return false;
  const [, id, action] = accountMatch;

  if (!id && method === 'GET') {
    await run(() => {
      const accs = accounts.listAccounts().map(decorateAccount);
      const provs = Object.values(providers.PROVIDERS).map((p) => {
        const bin = providers.resolveBin(p.id);
        let installed = false;
        try {
          const stat = fs.statSync(bin);
          if (stat.isFile()) {
            if (!isWindows) fs.accessSync(bin, fs.constants.X_OK);
            installed = true;
          }
        } catch (err) {}
        const icon = findProviderIcon(p.id);
        return {
          id: p.id,
          name: p.name,
          installed,
          bin,
          loginMethods: p.loginMethods,
          canLogout: p.canLogout,
          iconUrl: icon ? `/api/providers/${p.id}/icon` : null
        };
      });
      sendJson(res, 200, { accounts: accs, providers: provs });
    });
    return true;
  }

  if (!id && method === 'POST') {
    await run(async () => {
      const body = await readJson(req);
      const account = accounts.createAccount(body);
      const checked = account.apiKey ? await accounts.checkAccount(account.id).catch(() => account) : account;
      sendJson(res, 201, { account: decorateAccount(checked) });
    });
    return true;
  }

  if (id && action === 'api-key' && method === 'PUT') {
    await run(async () => {
      const body = await readJson(req);
      const account = accounts.setApiKey(id, body);
      const checked = await accounts.checkAccount(account.id).catch(() => account);
      sendJson(res, 200, { account: decorateAccount(checked) });
    });
    return true;
  }

  if (id && action === 'token' && (method === 'PUT' || method === 'DELETE')) {
    await run(async () => {
      if (method === 'PUT') accounts.setYearToken(id, (await readJson(req)).token);
      else accounts.removeYearToken(id);
      sendJson(res, 200, { account: decorateAccount(await accounts.checkAccount(id)) });
    });
    return true;
  }

  if (id && action === 'duplicate' && method === 'POST') {
    await run(async () => {
      const body = await readJson(req);
      sendJson(res, 201, { accounts: accounts.duplicateAccount(id, body).map(decorateAccount) });
    });
    return true;
  }

  if (id && !action && method === 'PUT') {
    await run(async () => {
      const body = await readJson(req);
      const account = accounts.updateAccount(id, body);
      sendJson(res, 200, { account: decorateAccount(account) });
    });
    return true;
  }

  if (id && !action && method === 'DELETE') {
    await run(() => {
      accounts.deleteAccount(id);
      sendJson(res, 200, { deleted: id });
    });
    return true;
  }

  if (id && action === 'models' && method === 'GET') {
    await run(async () => {
      const url = new URL(req.url, 'http://127.0.0.1');
      sendJson(res, 200, await accounts.listModels(id, { refresh: url.searchParams.get('refresh') === '1' }));
    });
    return true;
  }

  if (id && action === 'check' && method === 'POST') {
    await run(async () => {
      const account = await accounts.checkAccount(id);
      sendJson(res, 200, { account: decorateAccount(account) });
    });
    return true;
  }

  if (id && action === 'login' && method === 'POST') {
    await run(async () => {
      const body = await readJson(req);
      const login = accountLogin.startLogin(id, body.method);
      sendJson(res, 202, { login });
    });
    return true;
  }

  if (id && action === 'logout' && method === 'POST') {
    await run(async () => {
      const account = accounts.getAccount(id);
      if (!account) return sendJson(res, 404, { error: `Account "${id}" not found` });
      if (account.apiKey) return sendJson(res, 400, { error: 'This account uses an API key. Delete the account, or replace the key with Change key.' });
      accounts.requireOwnSignIn(account);
      if (account.provider === 'agy') {
        return sendJson(res, 400, { error: 'Antigravity has no sign-out command; delete the account to remove its sign-in' });
      }
      const args = providers.logoutArgs(account.provider);
      const bin = providers.resolveBin(account.provider);
      const failure = await new Promise((resolve) => {
        execFileCommand(bin, args, { env: accounts.accountEnv(account), timeout: 30000 }, (err, stdout, stderr) => {
          resolve(err ? (String(stderr || '').trim().split('\n').pop() || err.message) : null);
        });
      });
      if (failure) return sendJson(res, 502, { error: `Sign-out failed: ${failure}` });
      accounts.markSignedOut(id, 'Logged out', { onPurpose: true });
      sendJson(res, 200, { account: decorateAccount(accounts.getAccount(id)) });
    });
    return true;
  }

  sendJson(res, 405, { error: 'Method not allowed' });
  return true;
}

async function handleBatches(req, res, method) {
  if (method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
  try {
    const { title, workspace, maxParallel, tasks } = await readJson(req);
    sendJson(res, 202, { run: teams.startBatch({ title, workspace, maxParallel, tasks }) });
  } catch (err) {
    const status = err instanceof teams.TeamError ? err.code : err.message === 'Payload too large' || err.message === 'Invalid JSON' ? 400 : 500;
    sendJson(res, status, { error: err.message });
  }
}

async function handleTeams(req, res, method, pathname) {
  if (!pathname.startsWith('/api/teams')) return false;

  const run = async (fn) => {
    try {
      await fn();
    } catch (err) {
      if (err instanceof teams.TeamError) return sendJson(res, err.code, { error: err.message });
      return sendJson(res, err.message === 'Payload too large' || err.message === 'Invalid JSON' ? 400 : 500, { error: err.message });
    }
  };

  const runsMatch = pathname.match(/^\/api\/teams\/([\w-]+)\/runs$/);
  if (runsMatch) {
    const [, teamId] = runsMatch;
    if (method === 'POST') {
      await run(async () => {
        const body = await readJson(req);
        const teamRun = teams.startRun({ ...body, teamId });
        sendJson(res, 202, { run: teamRun });
      });
      return true;
    }
    sendJson(res, 405, { error: 'Method not allowed' });
    return true;
  }

  const teamMatch = pathname.match(/^\/api\/teams(?:\/([\w-]+))?$/);
  if (!teamMatch) return false;
  const [, id] = teamMatch;

  if (!id && method === 'GET') {
    await run(() => sendJson(res, 200, { teams: teams.listTeams() }));
    return true;
  }

  if (!id && method === 'POST') {
    await run(async () => {
      const body = await readJson(req);
      const team = teams.createTeam(body);
      sendJson(res, 201, { team });
    });
    return true;
  }

  if (id && method === 'GET') {
    await run(() => sendJson(res, 200, { team: teams.getTeam(id) }));
    return true;
  }

  if (id && method === 'PUT') {
    await run(async () => {
      const body = await readJson(req);
      const team = teams.updateTeam(id, body);
      sendJson(res, 200, { team });
    });
    return true;
  }

  if (id && method === 'DELETE') {
    await run(() => {
      teams.deleteTeam(id);
      sendJson(res, 200, { deleted: id });
    });
    return true;
  }

  sendJson(res, 405, { error: 'Method not allowed' });
  return true;
}

async function handleTeamRuns(req, res, method, pathname) {
  if (!pathname.startsWith('/api/team-runs')) return false;

  const run = async (fn) => {
    try {
      await fn();
    } catch (err) {
      if (err instanceof teams.TeamError) return sendJson(res, err.code, { error: err.message });
      return sendJson(res, err.message === 'Payload too large' || err.message === 'Invalid JSON' ? 400 : 500, { error: err.message });
    }
  };

  const runMatch = pathname.match(/^\/api\/team-runs(?:\/([\w-]+)(?:\/(execute|cancel))?)?$/);
  if (!runMatch) return false;
  const [, runId, action] = runMatch;

  if (!runId && method === 'GET') {
    await run(() => {
      let teamId = undefined;
      try {
        const parsed = new URL(req.url, 'http://127.0.0.1');
        teamId = parsed.searchParams.get('team') || undefined;
      } catch (err) {}
      const runs = teams.listRuns({ teamId, limit: 50 });
      sendJson(res, 200, { runs });
    });
    return true;
  }

  if (runId && !action && method === 'GET') {
    await run(() => {
      const teamRun = teams.getRun(runId);
      sendJson(res, 200, { run: teamRun });
    });
    return true;
  }

  if (runId && action === 'execute' && method === 'POST') {
    await run(() => {
      const teamRun = teams.executeRun(runId);
      sendJson(res, 200, { run: teamRun });
    });
    return true;
  }

  if (runId && action === 'cancel' && method === 'POST') {
    await run(() => {
      const teamRun = teams.cancelRun(runId);
      sendJson(res, 200, { run: teamRun });
    });
    return true;
  }

  sendJson(res, 405, { error: 'Method not allowed' });
  return true;
}

const LOG_TRUNCATED = '[... earlier output truncated ...]\n';

function completeUtf8End(buf) {
  for (let back = 1; back <= Math.min(3, buf.length); back++) {
    const byte = buf[buf.length - back];
    if ((byte & 0xc0) === 0x80) continue;
    const need = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
    return need > back ? buf.length - back : buf.length;
  }
  return buf.length;
}

function readLogChunk(full, from) {
  const size = fs.statSync(full).size;
  const limit = TAIL_BYTES * 5;
  const reset = !(Number.isInteger(from) && from >= 0 && from <= size && size - from <= limit);
  if (!reset && from === size) return { reset: false, next: size, text: '' };
  const start = reset ? Math.max(0, size - limit) : from;
  const buf = Buffer.alloc(size - start);
  const fd = fs.openSync(full, 'r');
  try {
    fs.readSync(fd, buf, 0, buf.length, start);
  } finally {
    fs.closeSync(fd);
  }
  let skip = 0;
  if (reset && start > 0) while (skip < buf.length && skip < 3 && (buf[skip] & 0xc0) === 0x80) skip++;
  const end = completeUtf8End(buf);
  const text = buf.subarray(skip, Math.max(skip, end)).toString('utf-8');
  return { reset, next: start + Math.max(skip, end), text: reset && start > 0 ? LOG_TRUNCATED + text : text };
}

function serveTaskLog(res, id, query) {
  const full = path.join(LOGS_DIR, `${id}.log`);
  if (!fs.existsSync(full)) return sendText(res, 404, 'Not found');
  if (query.has('from')) return sendJson(res, 200, readLogChunk(full, Number(query.get('from'))));
  return sendText(res, 200, readLogChunk(full, -1).text);
}

function serveStatic(res, pathname, token) {
  const relative = pathname.slice(BASE_PATH.length).replace(/^\/+/, '');
  const resolved = path.resolve(DIST_DIR, relative || 'index.html');
  if (resolved !== DIST_DIR && !resolved.startsWith(DIST_DIR + path.sep)) return sendText(res, 403, 'Forbidden');

  let target = resolved;
  const exists = fs.existsSync(target) && fs.statSync(target).isFile();
  if (!exists) {
    if (path.extname(relative)) return sendText(res, 404, 'Not found');
    target = path.join(DIST_DIR, 'index.html');
  }
  if (!fs.existsSync(target)) {
    return sendText(res, 503, 'Panel is not built. Run: npm run build:panel');
  }

  const type = MIME_TYPES[path.extname(target)] || 'application/octet-stream';
  if (path.basename(target) === 'index.html') {
    const html = fs.readFileSync(target, 'utf-8').split(TOKEN_PLACEHOLDER).join(token);
    res.writeHead(200, { ...PAGE_HEADERS, 'Content-Type': type, 'Cache-Control': 'no-store' });
    return res.end(html);
  }
  const immutable = relative.startsWith('assets/');
  res.writeHead(200, {
    'Content-Type': type,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache'
  });
  const stream = fs.createReadStream(target);
  stream.on('error', () => res.destroy());
  return stream.pipe(res);
}

const eventClients = new Set();
let watcherTimer = null;
let lastTasksStamp = '';
let lastTaskPrints = new Map();
let lastTasksList = [];
let lastUsageStamp = '';
let lastTeamsStamp = '';
let pingTicks = 0;

function writeClient(res, payload) {
  if (res.writableEnded || res.destroyed) return false;
  try {
    res.write(payload);
    return true;
  } catch (err) {
    return false;
  }
}

function broadcastRaw(payload) {
  let removed = false;
  for (const client of [...eventClients]) {
    if (!writeClient(client.res, payload)) {
      eventClients.delete(client);
      removed = true;
    }
  }
  if (removed) syncWatcher();
}

function broadcastEvent(name, data) {
  broadcastRaw(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
}

function getTasksStamp() {
  if (!fs.existsSync(LOGS_DIR)) return '';
  try {
    const entries = fs.readdirSync(LOGS_DIR)
      .filter((name) => /^a2a_[\w-]+\.(log|pid|cancelled|verify)$/.test(name))
      .sort();
    return entries.map((name) => {
      try {
        const s = fs.statSync(path.join(LOGS_DIR, name));
        return `${name}:${s.mtimeMs}:${s.size}`;
      } catch (err) {
        return '';
      }
    }).join(';');
  } catch (err) {
    return '';
  }
}

const PROGRESS_INTERVAL_MS = 5000;

function taskPrints(tasks) {
  return new Map(tasks.map((t) => [t.id, {
    state: JSON.stringify(t.status === 'running' ? { ...t, durationMs: null, updatedAt: null, sizeBytes: null } : t),
    full: JSON.stringify(t.status === 'running' ? { ...t, durationMs: null } : t),
    sentAt: 0
  }]));
}

const logClients = new Set();

function sendLogChunk(client, always = false) {
  let chunk;
  try {
    chunk = readLogChunk(path.join(LOGS_DIR, `${client.id}.log`), client.next);
  } catch (err) {
    return;
  }
  if (!always && !chunk.reset && !chunk.text) return;
  client.next = chunk.next;
  if (!writeClient(client.res, `id: ${chunk.next}\nevent: log\ndata: ${JSON.stringify(chunk)}\n\n`)) {
    logClients.delete(client);
    syncWatcher();
  }
}

function handleLogStream(req, res, id, query) {
  if (!fs.existsSync(path.join(LOGS_DIR, `${id}.log`))) return sendJson(res, 404, { error: 'Task not found' });
  if (logClients.size >= 16) return sendJson(res, 503, { error: 'Too many log streams' });
  const lastEventId = req.headers['last-event-id'];
  const from = Number(lastEventId !== undefined && lastEventId !== '' ? lastEventId : query.get('from'));
  req.setTimeout(0);
  res.setTimeout(0);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Content-Type-Options': 'nosniff'
  });
  writeClient(res, 'retry: 3000\n\n');
  const client = { id, res, next: from };
  sendLogChunk(client, true);
  if (res.writableEnded || res.destroyed) return;
  logClients.add(client);
  syncWatcher();
  const cleanup = () => {
    if (!logClients.has(client)) return;
    logClients.delete(client);
    syncWatcher();
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
}

function dirJsonStamp(dir) {
  if (!fs.existsSync(dir)) return '';
  try {
    const files = fs.readdirSync(dir)
      .filter((name) => name.endsWith('.json') && !name.includes('.tmp'))
      .sort();
    return files.map((name) => {
      try {
        const s = fs.statSync(path.join(dir, name));
        return `${name}:${s.mtimeMs}:${s.size}`;
      } catch (err) {
        return '';
      }
    }).join(';');
  } catch (err) {
    return '';
  }
}

function getTeamsStamp() {
  return `${dirJsonStamp(teams.getTeamsDir())}|${dirJsonStamp(teams.getRunsDir())}`;
}

function watcherTick() {
  pingTicks++;
  if (pingTicks >= 17) {
    pingTicks = 0;
    broadcastRaw(': ping\n\n');
  }

  const currentTasksStamp = getTasksStamp();
  const hasRunning = lastTasksList.some((t) => t.status === 'running');
  if (currentTasksStamp !== lastTasksStamp || hasRunning) {
    if (currentTasksStamp !== lastTasksStamp) miniapp.changed('task');
    lastTasksStamp = currentTasksStamp;
    const currentTasks = listTasks();
    const prints = taskPrints(currentTasks);
    const now = Date.now();
    const changed = [];
    const nextPrints = new Map();
    for (const task of currentTasks) {
      const before = lastTaskPrints.get(task.id);
      const next = prints.get(task.id);
      const progressDue = before && before.full !== next.full && now - before.sentAt >= PROGRESS_INTERVAL_MS;
      if (!before || before.state !== next.state || progressDue) {
        changed.push(task);
        nextPrints.set(task.id, { ...next, sentAt: now });
      } else {
        nextPrints.set(task.id, before);
      }
    }
    const removed = [...lastTaskPrints.keys()].filter((id) => !prints.has(id));
    lastTaskPrints = nextPrints;
    lastTasksList = currentTasks;
    if (changed.length || removed.length) broadcastEvent('tasks', { tasks: changed, removed, full: false });
    if (changed.length) telegram.tasksChanged(changed);
    if (changed.length || removed.length) miniapp.changed();
  }

  for (const client of [...logClients]) sendLogChunk(client);

  const currentUsageStamp = usageStamp();
  if (currentUsageStamp !== lastUsageStamp) {
    lastUsageStamp = currentUsageStamp;
    broadcastEvent('usage', {});
    miniapp.changed();
  }

  const currentTeamsStamp = getTeamsStamp();
  if (currentTeamsStamp !== lastTeamsStamp) {
    lastTeamsStamp = currentTeamsStamp;
    broadcastEvent('teams', {});
    telegram.runsChanged();
    plansChanged();
    miniapp.changed();
  }
}

function plansChanged() {
  actions.syncPlans().catch((err) => console.warn(`[A2A Approvals] ${err.message}`));
}

function startWatcher() {
  if (watcherTimer) return;
  plansChanged();
  lastTasksStamp = getTasksStamp();
  lastTasksList = listTasks();
  lastTaskPrints = taskPrints(lastTasksList);
  lastUsageStamp = usageStamp();
  lastTeamsStamp = getTeamsStamp();
  pingTicks = 0;
  watcherTimer = setInterval(watcherTick, 1500);
  if (watcherTimer.unref) watcherTimer.unref();
}

function stopWatcher() {
  if (watcherTimer) {
    clearInterval(watcherTimer);
    watcherTimer = null;
  }
}

function syncWatcher() {
  if (eventClients.size > 0 || logClients.size > 0 || telegram.isActive() || miniapp.isListening()) startWatcher();
  else stopWatcher();
}

telegram.connect({
  listTasks,
  startTask,
  cancelTask,
  readLogTail: (id, chars) => {
    const full = path.join(LOGS_DIR, `${id}.log`);
    return fs.existsSync(full) ? readTail(full, chars + 4).replace(/^\uFFFD+/, '') : '';
  }
});

actions.connect({ validateTask: validateDispatch, startTask, cancelTask, listTasks, sessions: sessionApi.latest });

miniapp.connect({
  listTasks,
  listRoles,
  taskDetail: (id) => {
    const full = path.join(LOGS_DIR, `${id}.log`);
    if (!fs.existsSync(full)) return null;
    const { prompt, ...task } = parseLog(id, DETAIL_HEAD_BYTES);
    const text = readTail(full, APP_LOG_BYTES).replace(/^\uFFFD+/, '');
    const start = text.lastIndexOf(`\n${LOG_SEPARATOR}\n`);
    return { ...task, prompt, promptPreview: prompt.replace(/\s+/g, ' ').slice(0, 160), log: start === -1 ? text : text.slice(start + LOG_SEPARATOR.length + 2).trim() };
  },
  sessions: sessionApi.latest,
  sendToLeader: telegram.messageForLeader,
  setButton: telegram.setMiniAppButton,
  onStatus: (status) => {
    syncWatcher();
    broadcastEvent('miniapp', status);
  }
});
telegram.connect({ miniAppUrl: miniapp.publicUrl });
telegram.onReady(miniapp.telegramReady);

approvals.onChange((approval) => {
  broadcastEvent('approvals', { pending: approvals.list({ history: 0 }).pending });
  telegram.approvalChanged(approval);
});

telegram.onStatusChange((status) => {
  syncWatcher();
  broadcastEvent('telegram', status);
});

accountLogin.onLoginChange((evt) => {
  broadcastEvent('login', { id: evt.id, state: evt.state });
});

sessionApi.onChange((sessions) => {
  broadcastEvent('sessions', { sessions });
  telegram.sessionsChanged(sessions);
  miniapp.changed();
});

async function afterSettingsChange() {
  telegram.reconfigure();
  await miniapp.reconfigure();
  broadcastEvent('settings', {});
}

function announceAccounts() {
  broadcastEvent('accounts', {});
  broadcastEvent('usage', {});
  miniapp.changed();
}

const accountsPicture = () => JSON.stringify(accounts.listAccounts().map(({ status, ...account }) => ({ ...account, status: { ...status, checkedAt: undefined } })));

async function handleAccountsAndAnnounce(req, res, method, pathname) {
  const before = method === 'GET' ? null : accountsPicture();
  const handled = await handleAccounts(req, res, method, pathname);
  if (handled && before !== null && accountsPicture() !== before) announceAccounts();
  return handled;
}

configChanges.connect({
  onSettingsChanged: afterSettingsChange,
  onTeamsChanged: () => {
    broadcastEvent('teams', {});
    miniapp.changed();
  },
  onPresetsChanged: () => broadcastEvent('presets', {}),
  onAccountsChanged: announceAccounts
});

async function handleConfig(req, res, method, pathname, token) {
  if (!security.isSameOrigin(req)) {
    sendJson(res, 403, { error: 'Cross-origin requests are not allowed' });
    return true;
  }
  if (!security.isValidToken(req, token)) {
    sendJson(res, 401, { error: `Missing or invalid token. Send it as "Authorization: Bearer <token>" or "X-A2A-Token"; it is stored in ${security.TOKEN_FILE}` });
    return true;
  }
  if (pathname === '/api/config') {
    if (method !== 'GET') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return true;
    }
    sendJson(res, 200, configChanges.readConfig());
    return true;
  }
  if (pathname === '/api/config/changes') {
    if (method !== 'POST') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return true;
    }
    try {
      const body = await readJson(req);
      const result = await configChanges.submitChanges({
        changes: body && body.changes,
        reason: body && body.reason,
        source: 'agent',
        requestedBy: typeof (body && body.from) === 'string' && body.from.trim() ? body.from : 'An agent'
      });
      sendJson(res, result.status === 'pending' ? 202 : 200, result);
    } catch (err) {
      const status = err instanceof configChanges.ConfigChangeError
        ? err.code
        : err instanceof approvals.ApprovalError
          ? err.status
          : err.message === 'Payload too large' || err.message === 'Invalid JSON'
            ? 400
            : 500;
      sendJson(res, status, { error: err.message, ...(err.code && typeof err.code === 'string' ? { code: err.code } : {}) });
    }
    return true;
  }
  return false;
}

updates.onUpdateChange((info) => {
  broadcastEvent('version', info);
});

function handleEvents(req, res) {
  const maxClients = Number(process.env.A2A_MAX_EVENT_CLIENTS) || 32;
  if (eventClients.size >= maxClients) {
    sendJson(res, 503, { error: 'Too many event streams' });
    return;
  }
  req.setTimeout(0);
  res.setTimeout(0);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Content-Type-Options': 'nosniff'
  });
  writeClient(res, 'retry: 3000\n\n');
  const helloData = {
    uptimeSeconds: Math.floor((Date.now() - START_TIME) / 1000),
    pid: process.pid,
    version: updates.versionInfo().current
  };
  writeClient(res, `event: hello\ndata: ${JSON.stringify(helloData)}\n\n`);
  writeClient(res, `event: tasks\ndata: ${JSON.stringify({ tasks: listTasks(), removed: [], full: true })}\n\n`);
  writeClient(res, `event: teams\ndata: {}\n\n`);
  writeClient(res, `event: usage\ndata: {}\n\n`);
  writeClient(res, `event: sessions\ndata: ${JSON.stringify({ sessions: sessionApi.latest() })}\n\n`);
  writeClient(res, `event: approvals\ndata: ${JSON.stringify({ pending: approvals.list({ history: 0 }).pending })}\n\n`);
  updates.checkForUpdate().then((info) => writeClient(res, `event: version\ndata: ${JSON.stringify(info)}\n\n`)).catch(() => {});

  const client = { req, res };
  eventClients.add(client);
  syncWatcher();

  const cleanup = () => {
    if (!eventClients.has(client)) return;
    eventClients.delete(client);
    syncWatcher();
  };

  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
}

function servePluginPage(res, pathname) {
  const prefix = `${BASE_PATH}/plugins/`;
  if (!pathname.startsWith(prefix) || pathname === prefix) return false;
  const rest = pathname.slice(prefix.length);
  const trailing = rest.endsWith('/');
  const id = trailing ? rest.slice(0, -1) : rest;
  if (!plugins.ID_PATTERN.test(id)) {
    sendText(res, 404, 'Not found');
    return true;
  }
  if (!trailing) {
    res.writeHead(308, { Location: `${prefix}${id}/`, 'Cache-Control': 'no-store' });
    res.end();
    return true;
  }
  const page = plugins.page(id);
  if (!page) {
    sendText(res, 404, 'Not found');
    return true;
  }
  res.writeHead(200, { ...page.headers, 'Content-Length': page.html.length });
  res.end(page.html);
  return true;
}

let lateMarkets = false;

function announceLateMarkets() {
  if (lateMarkets) return;
  lateMarkets = true;
  setImmediate(() => {
    lateMarkets = false;
    broadcastEvent('plugins', {});
  });
}

function sendPluginError(res, err) {
  const known = err instanceof plugins.PluginError || err instanceof settings.SettingsError;
  const badId = err instanceof URIError;
  sendJson(res, known ? err.code : badId ? 400 : 500, { error: badId ? 'Invalid plugin id' : err.message });
}

async function handlePluginMarkets(req, res, method) {
  if (method !== 'POST' && method !== 'DELETE') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }
  let address;
  try {
    ({ address } = await readJson(req) || {});
  } catch (err) {
    sendJson(res, 400, { error: err.message });
    return;
  }
  try {
    const result = method === 'POST'
      ? await plugins.addMarket(address, { cancelled: () => res.destroyed })
      : plugins.removeMarket(address);
    broadcastEvent('plugins', {});
    broadcastEvent('settings', {});
    sendJson(res, 200, method === 'POST' ? { url: result.url, label: result.label, offered: result.plugins.length, ignored: result.ignored } : result);
  } catch (err) {
    if (!res.destroyed) sendPluginError(res, err);
  }
}

async function handlePlugins(req, res, method, pathname) {
  if (pathname === '/api/plugins') {
    if (method !== 'GET') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return true;
    }
    const query = new URL(req.url, 'http://127.0.0.1').searchParams;
    const installed = plugins.list().map(plugins.describe);
    if (query.get('installed') === '1') {
      sendJson(res, 200, { installed });
      return true;
    }
    const { main, added } = await plugins.markets({ refresh: query.get('refresh') === '1', waitMs: plugins.ADDED_WAIT_MS, onLate: announceLateMarkets });
    const byId = new Map(installed.map((item) => [item.id, item]));
    const offer = (source, origin) => ({
      ...source,
      plugins: source.plugins.map((item) => {
        const current = byId.get(item.id) || null;
        const sameMarket = current && current.source === 'market' && plugins.originOf(current) === origin;
        return {
          ...item,
          installedVersion: current ? current.version : null,
          updateAvailable: Boolean(sameMarket && updates.compareVersions(item.version, current.version) > 0)
        };
      })
    });
    sendJson(res, 200, {
      installed,
      market: offer(main, null),
      markets: added.map((source) => offer(source, source.url))
    });
    return true;
  }

  if (pathname === '/api/plugins/markets') {
    await handlePluginMarkets(req, res, method);
    return true;
  }

  const installMatch = pathname.match(/^\/api\/plugins\/(.*)\/install$/);
  if (installMatch) {
    if (method !== 'POST') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return true;
    }
    try {
      const id = decodeURIComponent(installMatch[1]);
      const from = new URL(req.url, 'http://127.0.0.1').searchParams.get('market') || undefined;
      const plugin = plugins.describe(await plugins.install(id, { market: from }));
      broadcastEvent('plugins', {});
      sendJson(res, 200, { plugin });
    } catch (err) {
      sendPluginError(res, err);
    }
    return true;
  }

  const itemMatch = pathname.match(/^\/api\/plugins\/(.*)$/);
  if (itemMatch) {
    if (method !== 'DELETE') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return true;
    }
    try {
      const id = decodeURIComponent(itemMatch[1]);
      plugins.remove(id);
      broadcastEvent('plugins', {});
      sendJson(res, 200, { removed: true });
    } catch (err) {
      sendPluginError(res, err);
    }
    return true;
  }

  sendJson(res, 404, { error: 'Not found' });
  return true;
}

async function handle(req, res, pathname, { token }) {
  const method = req.method;

  if (method === 'GET' && (pathname === BASE_PATH || pathname.startsWith(`${BASE_PATH}/`))) {
    if (servePluginPage(res, pathname)) return true;
    serveStatic(res, pathname, token);
    return true;
  }

  if (!pathname.startsWith('/api/')) return false;

  if (pathname === '/api/plugins' || pathname.startsWith('/api/plugins/')) {
    return handlePlugins(req, res, method, pathname);
  }

  if (sessionApi.handles(pathname)) {
    await sessionApi.handle(req, res, pathname, { token, sendJson, readJson });
    return true;
  }

  if (method === 'GET' && pathname === '/api/events') {
    handleEvents(req, res);
    return true;
  }

  if (pathname === '/api/config' || pathname === '/api/config/changes') {
    if (await handleConfig(req, res, method, pathname, token)) return true;
  }

  if (pathname === '/api/setup-guide') {
    if (!security.isSameOrigin(req)) {
      sendJson(res, 403, { error: 'Cross-origin requests are not allowed' });
      return true;
    }
    if (!security.isValidToken(req, token)) {
      sendJson(res, 401, { error: `Missing or invalid token. Send it as "Authorization: Bearer <token>" or "X-A2A-Token"; it is stored in ${security.TOKEN_FILE}` });
      return true;
    }
    if (method !== 'GET') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return true;
    }
    sendJson(res, 200, { text: setupGuide.buildSetupGuide(setupGuide.currentState()) });
    return true;
  }

  if (method === 'GET' && pathname === '/api/settings') {
    sendJson(res, 200, { settings: settings.describe() });
    return true;
  }

  if (method === 'PUT' && pathname === '/api/settings') {
    try {
      const body = await readJson(req);
      const described = settings.update(body && body.values);
      await afterSettingsChange();
      sendJson(res, 200, { settings: described });
    } catch (err) {
      sendJson(res, err instanceof settings.SettingsError ? err.code : 400, { error: err.message });
    }
    return true;
  }

  if (pathname.startsWith('/api/telegram/')) {
    if (await handleTelegram(req, res, method, pathname)) return true;
  }

  if (method === 'GET' && pathname === '/api/miniapp') {
    sendJson(res, 200, miniapp.status());
    return true;
  }

  if (method === 'POST' && pathname === '/api/miniapp/reconnect') {
    sendJson(res, 200, miniapp.reconnect());
    return true;
  }

  if (pathname === '/api/approvals' || pathname.startsWith('/api/approvals/')) {
    if (await handleApprovals(req, res, method, pathname)) return true;
  }

  if (method === 'GET' && pathname === '/api/version') {
    const url = new URL(req.url, 'http://127.0.0.1');
    sendJson(res, 200, await updates.checkForUpdate({ force: url.searchParams.get('refresh') === '1' }));
    return true;
  }

  if (method === 'POST' && pathname === '/api/update') {
    try {
      sendJson(res, 202, await updates.startUpdate());
    } catch (err) {
      sendJson(res, err instanceof updates.UpdateError ? err.code : 500, { error: err.message });
    }
    return true;
  }

  if (method === 'GET' && pathname === '/api/health') {
    const tasks = listTasks();
    sendJson(res, 200, {
      status: 'healthy',
      uptimeSeconds: Math.floor((Date.now() - START_TIME) / 1000),
      running: tasks.filter((t) => t.status === 'running').length,
      pid: process.pid
    });
    return true;
  }

  if (method === 'GET' && pathname === '/api/roles') {
    sendJson(res, 200, { roles: listRoles(), modes: MODES, efforts: EFFORTS });
    return true;
  }

  if (method === 'GET' && pathname === '/api/usage/accounts') {
    const url = new URL(req.url, 'http://' + (req.headers.host || '127.0.0.1'));
    const daysParam = url.searchParams.get('days');
    let days = 30;
    if (daysParam !== null) {
      const parsed = parseInt(daysParam, 10);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 90 || String(parsed) !== daysParam.trim()) {
        sendJson(res, 400, { error: 'Invalid days parameter (must be an integer 1..90)' });
        return true;
      }
      days = parsed;
    }
    const { getAccountsUsageReport } = require('./usage');
    sendJson(res, 200, getAccountsUsageReport(days));
    return true;
  }

  if (method === 'GET' && pathname === '/api/usage') {
    sendJson(res, 200, readUsageTotals());
    return true;
  }

  if (method === 'GET' && pathname === '/api/workspaces') {
    sendJson(res, 200, { workspaces: recentWorkspaces(listTasks()) });
    return true;
  }

  if (method === 'GET' && pathname === '/api/tasks') {
    sendJson(res, 200, { tasks: listTasks() });
    return true;
  }

  if (method === 'POST' && pathname === '/api/tasks') {
    await dispatch(req, res);
    return true;
  }

  if (method === 'DELETE' && pathname === '/api/tasks') {
    await clearTasks(req, res);
    return true;
  }

  if (method === 'POST' && pathname === '/api/prompt-preview') {
    await previewPrompt(req, res);
    return true;
  }

  if (pathname === '/api/presets' || pathname.startsWith('/api/presets/')) {
    if (await handlePresets(req, res, method, pathname)) return true;
  }

  if (pathname === '/api/accounts' || pathname.startsWith('/api/accounts/')) {
    if (await handleAccountsAndAnnounce(req, res, method, pathname)) return true;
  }

  const iconMatch = pathname.match(/^\/api\/providers\/([\w-]+)\/icon$/);
  if (iconMatch) {
    const [, id] = iconMatch;
    if (method !== 'GET' || !['agy', 'claude', 'codex'].includes(id)) {
      sendJson(res, 404, { error: 'Not found' });
      return true;
    }
    const icon = findProviderIcon(id);
    if (!icon) {
      sendJson(res, 404, { error: 'Icon not found' });
      return true;
    }
    res.writeHead(200, {
      'Content-Type': icon.contentType,
      'Content-Length': icon.data.length,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
      'Cache-Control': 'max-age=3600'
    });
    res.end(icon.data);
    return true;
  }

  if (method === 'GET' && pathname === '/api/api-services') {
    sendJson(res, 200, { services: apiServices.listServices() });
    return true;
  }

  if (method === 'POST' && pathname === '/api/api-services/probe') {
    try {
      const body = await readJson(req);
      const service = apiServices.getService(body && body.service);
      if (!service) {
        sendJson(res, 400, { error: `Unknown API service "${body && body.service}"` });
        return true;
      }
      const normalized = accounts.validBaseUrl(body.baseUrl, service);
      const effectiveBase = normalized || service.baseUrl;
      const key = typeof body.key === 'string' ? body.key.trim() : '';
      const result = await apiServices.probeEndpoint({ service, baseUrl: effectiveBase, key });
      const models = result.models.filter((model) => providers.MODEL_PATTERN.test(model.id));
      sendJson(res, 200, {
        reachable: result.reachable,
        state: result.state,
        detail: result.detail,
        url: result.url,
        latencyMs: result.latencyMs ?? null,
        models
      });
    } catch (err) {
      const code = err instanceof accounts.AccountError ? err.code : (err.message === 'Payload too large' || err.message === 'Invalid JSON' ? 400 : 500);
      sendJson(res, code, { error: err.message });
    }
    return true;
  }

  if (method === 'GET' && pathname === '/api/team-templates') {
    sendJson(res, 200, { templates: teams.listTeamTemplates() });
    return true;
  }

  const templateDraft = pathname.match(/^\/api\/team-templates\/([\w-]+)\/draft$/);
  if (method === 'GET' && templateDraft) {
    try {
      sendJson(res, 200, { team: teams.draftFromTemplate(templateDraft[1]) });
    } catch (err) {
      sendJson(res, err instanceof teams.TeamError ? err.code : 500, { error: err.message });
    }
    return true;
  }

  if (pathname === '/api/batches') {
    await handleBatches(req, res, method);
    return true;
  }

  if (pathname === '/api/teams' || pathname.startsWith('/api/teams/')) {
    if (await handleTeams(req, res, method, pathname)) return true;
  }

  if (pathname === '/api/team-runs' || pathname.startsWith('/api/team-runs/')) {
    if (await handleTeamRuns(req, res, method, pathname)) return true;
  }

  const taskMatch = pathname.match(/^\/api\/tasks\/([\w-]+)(?:\/(log\/stream|log|cancel))?$/);
  if (taskMatch && TASK_ID_PATTERN.test(taskMatch[1])) {
    const [, id, action] = taskMatch;
    if (method === 'GET' && action === 'log/stream') {
      handleLogStream(req, res, id, new URL(req.url, 'http://127.0.0.1').searchParams);
      return true;
    }
    if (method === 'GET' && action === 'log') {
      serveTaskLog(res, id, new URL(req.url, 'http://127.0.0.1').searchParams);
      return true;
    }
    if (method === 'GET' && !action) {
      if (!fs.existsSync(path.join(LOGS_DIR, `${id}.log`))) {
        sendJson(res, 404, { error: 'Task not found' });
      } else {
        sendJson(res, 200, { task: parseLog(id, DETAIL_HEAD_BYTES) });
      }
      return true;
    }
    if (method === 'POST' && action === 'cancel') {
      const result = cancelTask(id);
      sendJson(res, result.code, result.ok ? { id, status: result.status } : { error: result.error });
      return true;
    }
  }

  sendJson(res, 404, { error: 'Not found' });
  return true;
}

module.exports = { handle, listTasks };
