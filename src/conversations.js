const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');
const { processExists, processRow } = require('./platform');
const { hideSecrets } = require('./secret-filter');
const modes = require('./session-modes');

const TOOL_NAMES = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity' };
const CONVERSATION_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/;
const ROLLOUT_FILE = /^rollout-.*-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/;
const HIDDEN_TAGS = /<(system-reminder|task-notification|ide_\w+|command-[\w-]+|local-command-[\w-]+|user-prompt-submit-hook)\b[^>]*>[\s\S]*?<\/\1>/g;
const APPS = { 'claude-vscode': 'VS Code', cli: 'a terminal', 'claude-desktop': 'the Claude app' };
const MOVABLE = new Set(['claude-vscode', 'cli']);
const START_TOLERANCE_MS = 5000;
const END_WINDOW_MS = 8000;
const LISTED_PER_FOLDER = 40;
const LISTED = 40;
const SMALL_PART = 64 * 1024;
const LARGE_PART = 2 * 1024 * 1024;
const MAX_TITLE = 120;
const MAX_MESSAGES = 60;
const MAX_CHARS = 20000;
const MINUTE_MS = 60000;
const TASK_PROMPT = /^### (YOUR ROLE|TASK)\b/;
const ANSWERS_UNREADABLE = 'These are your messages. Antigravity keeps its answers in a form that only Antigravity can read. Continue the conversation to see them.';

const DELETED_FOLDER = path.join(DATA_DIR, 'deleted-conversations');
const ARCHIVE_TIMEOUT_MS = 30000;

const known = new Map();

const oneLine = (text) => hideSecrets(String(text || '').replace(HIDDEN_TAGS, ' ').replace(/\s+/g, ' ').trim()).slice(0, MAX_TITLE);
const minute = (ms) => new Date(Math.floor(ms / MINUTE_MS) * MINUTE_MS).toISOString();
const claudeFolderName = (folder) => folder.replace(/[^A-Za-z0-9]/g, '-');

function entries(folder) {
  try {
    return fs.readdirSync(folder, { withFileTypes: true });
  } catch (err) {
    return [];
  }
}

function stat(file) {
  try {
    return fs.statSync(file);
  } catch (err) {
    return null;
  }
}

const isFolder = (folder) => Boolean(folder && path.isAbsolute(folder) && stat(folder)?.isDirectory());

function readPart(file, start, length) {
  const handle = fs.openSync(file, 'r');
  try {
    const part = Buffer.alloc(length);
    return part.subarray(0, fs.readSync(handle, part, 0, length, start)).toString('utf-8');
  } finally {
    fs.closeSync(handle);
  }
}

function rowsOf(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    try {
      if (line) rows.push(JSON.parse(line));
    } catch (err) {}
  }
  return rows;
}

const firstRows = (file, size, length) => rowsOf(readPart(file, 0, Math.min(size, length)));
const lastRows = (file, size, length) => rowsOf(readPart(file, Math.max(0, size - length), Math.min(size, length)));

function remember(file, { mtimeMs, size }, describe) {
  const stamp = `${mtimeMs}:${size}`;
  const before = known.get(file);
  if (before && before.stamp === stamp) return before.value;
  let value = null;
  try {
    value = describe(file, size);
  } catch (err) {}
  known.set(file, { stamp, value });
  return value;
}

function newest(files) {
  return files.map((file) => ({ file, info: stat(file) })).filter(({ info }) => info && info.size).sort((a, b) => b.info.mtimeMs - a.info.mtimeMs).slice(0, LISTED_PER_FOLDER);
}

function places() {
  const accounts = require('./accounts');
  const home = accounts.getRealHome();
  const seen = new Set();
  const found = [];
  for (const listed of accounts.listAccounts()) {
    if (!TOOL_NAMES[listed.provider]) continue;
    const account = accounts.signInAccount(listed);
    const own = account.system ? null : accounts.accountFolder(account);
    const folder = {
      claude: () => own || process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'),
      codex: () => own || process.env.CODEX_HOME || path.join(home, '.codex'),
      agy: () => path.join(own || home, '.gemini', 'antigravity-cli')
    }[listed.provider]();
    if (seen.has(folder)) continue;
    seen.add(folder);
    found.push({ tool: listed.provider, account: account.id, folder });
  }
  return found;
}

function windowRows(folder) {
  const rows = [];
  for (const { name } of entries(path.join(folder, 'sessions'))) {
    if (!/^\d+\.json$/.test(name)) continue;
    try {
      const row = JSON.parse(fs.readFileSync(path.join(folder, 'sessions', name), 'utf-8'));
      if (Number.isInteger(row.pid) && row.pid > 1 && processExists(row.pid)) rows.push(row);
    } catch (err) {}
  }
  return rows;
}

function describeClaude(file, size) {
  const folderName = path.basename(path.dirname(file));
  const found = {};
  for (const read of [() => lastRows(file, size, SMALL_PART), () => lastRows(file, size, LARGE_PART), () => firstRows(file, size, LARGE_PART)]) {
    for (const row of read().reverse()) {
      if (row.type === 'custom-title') found.named ||= row.customTitle;
      if (row.type === 'ai-title') found.title ||= row.aiTitle;
      if (row.type === 'last-prompt') found.prompt ||= oneLine(row.lastPrompt);
      if (row.entrypoint) found.entrypoint ||= row.entrypoint;
      if (row.permissionMode) found.autonomy ||= modes.fromClaude(row.permissionMode);
      if (row.effort) found.effort ||= modes.effortFrom(row.effort);
      if (row.cwd && claudeFolderName(row.cwd) === folderName) found.folder ||= row.cwd;
    }
    if (found.folder && found.entrypoint && (found.named || found.title || found.prompt)) break;
  }
  return found;
}

function listClaude({ account, folder }) {
  const open = new Map(windowRows(folder).map((row) => [row.sessionId, row]));
  const projects = path.join(folder, 'projects');
  const files = entries(projects).filter((entry) => entry.isDirectory()).flatMap(({ name }) => entries(path.join(projects, name)).filter((entry) => CONVERSATION_FILE.test(entry.name)).map((entry) => path.join(projects, name, entry.name)));
  return newest(files).map(({ file, info }) => {
    const id = path.basename(file, '.jsonl');
    const about = remember(file, info, describeClaude);
    const running = open.get(id);
    if (!about || /^sdk/.test(about.entrypoint || '')) return null;
    return {
      tool: 'claude', id, account, file,
      title: oneLine(about.named || (running && running.name) || about.title || about.prompt),
      folder: about.folder,
      updatedAt: minute((running && running.statusUpdatedAt) || info.mtimeMs),
      openIn: running ? APPS[running.entrypoint] || 'another window' : null,
      working: Boolean(running && running.status === 'busy'),
      movable: Boolean(running && MOVABLE.has(running.entrypoint)),
      autonomy: about.autonomy || null,
      effort: about.effort || null
    };
  });
}

function describeCodex(file, size) {
  const rows = firstRows(file, size, LARGE_PART);
  const meta = rows.find((row) => row.type === 'session_meta')?.payload || {};
  const first = rows.find((row) => row.type === 'event_msg' && row.payload?.type === 'user_message');
  return { folder: meta.cwd, source: meta.source, prompt: oneLine(first?.payload.message) };
}

function listCodex({ account, folder }) {
  const names = new Map();
  try {
    for (const row of rowsOf(fs.readFileSync(path.join(folder, 'session_index.jsonl'), 'utf-8'))) names.set(row.id, row.thread_name);
  } catch (err) {}
  const walk = (at, depth) => entries(at).flatMap((entry) => {
    if (entry.isDirectory()) return depth ? walk(path.join(at, entry.name), depth - 1) : [];
    return ROLLOUT_FILE.test(entry.name) ? [path.join(at, entry.name)] : [];
  });
  return newest(walk(path.join(folder, 'sessions'), 3)).map(({ file, info }) => {
    const [, id] = path.basename(file).match(ROLLOUT_FILE);
    const about = remember(file, info, describeCodex);
    if (!about || (about.source !== 'cli' && about.source !== 'vscode')) return null;
    return { tool: 'codex', id, account, file, title: oneLine(names.get(id) || about.prompt), folder: about.folder, updatedAt: minute(info.mtimeMs), openIn: null, working: false, movable: false };
  });
}

function listAntigravity({ account, folder }) {
  const file = path.join(folder, 'history.jsonl');
  const info = stat(file);
  if (!info) return [];
  const talks = new Map();
  for (const { conversationId, display, timestamp, workspace } of remember(file, info, () => rowsOf(fs.readFileSync(file, 'utf-8'))) || []) {
    if (!conversationId || !/^[\w-]{8,64}$/.test(conversationId) || !workspace) continue;
    const talk = talks.get(conversationId) || { tool: 'agy', id: conversationId, account, file, title: oneLine(display), folder: workspace, openIn: null, working: false, movable: false };
    talks.set(conversationId, { ...talk, updatedAt: minute(timestamp) });
  }
  return [...talks.values()].slice(-LISTED_PER_FOLDER);
}

const LISTS = { claude: listClaude, codex: listCodex, agy: listAntigravity };

function startedByTasks() {
  const { USAGE_LOG } = require('./dispatcher');
  const info = stat(USAGE_LOG);
  return (info && remember(USAGE_LOG, info, () => new Set(rowsOf(fs.readFileSync(USAGE_LOG, 'utf-8')).map((row) => row.conversationId).filter(Boolean)))) || new Set();
}

function all() {
  const tasks = startedByTasks();
  return places().flatMap((place) => LISTS[place.tool](place)).filter((talk) => talk && talk.title && !TASK_PROMPT.test(talk.title) && !tasks.has(talk.id) && isFolder(talk.folder));
}

function view({ file, ...talk }) {
  return { ...talk, toolName: TOOL_NAMES[talk.tool], folderName: path.basename(talk.folder) || talk.folder };
}

function list({ hidden = new Set() } = {}) {
  return all().filter(({ id }) => !hidden.has(id)).sort((a, b) => Number(Boolean(b.openIn)) - Number(Boolean(a.openIn)) || b.updatedAt.localeCompare(a.updatedAt)).slice(0, LISTED).map(view);
}

const locate = (tool, id) => all().find((talk) => talk.tool === tool && talk.id === id) || null;

function find(tool, id) {
  const talk = locate(tool, id);
  return talk && view(talk);
}

function claudeMessages(rows) {
  const messages = [];
  for (const { type, message, isSidechain, isMeta } of rows) {
    if ((type !== 'user' && type !== 'assistant') || isSidechain || isMeta || !message) continue;
    const parts = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content || [];
    const text = parts.filter((part) => part.type === 'text').map((part) => part.text).join('\n').replace(HIDDEN_TAGS, '').trim();
    if (text) messages.push({ from: type === 'user' ? 'You' : TOOL_NAMES.claude, text });
    const steps = parts.filter((part) => part.type === 'tool_use').length;
    const last = messages.at(-1);
    if (steps && last && last.steps) last.steps += steps;
    else if (steps) messages.push({ steps });
  }
  return messages;
}

function codexMessages(rows) {
  return rows.filter((row) => row.type === 'event_msg' && ['user_message', 'agent_message'].includes(row.payload?.type) && row.payload.message)
    .map(({ payload }) => ({ from: payload.type === 'user_message' ? 'You' : TOOL_NAMES.codex, text: payload.message.replace(HIDDEN_TAGS, '').trim() }));
}

function read(tool, id) {
  const talk = locate(tool, id);
  if (!talk) return null;
  const size = stat(talk.file)?.size || 0;
  const messages = tool === 'agy'
    ? rowsOf(fs.readFileSync(talk.file, 'utf-8')).filter((row) => row.conversationId === id).map((row) => ({ from: 'You', text: String(row.display || '') }))
    : (tool === 'claude' ? claudeMessages : codexMessages)(lastRows(talk.file, size, LARGE_PART));
  const text = messages.slice(-MAX_MESSAGES).map(({ from, text: said, steps }) => (steps ? `(${steps} ${steps === 1 ? 'step' : 'steps'} with tools)` : `${from}:\n${said}`)).join('\n\n');
  return { conversation: view(talk), note: tool === 'agy' ? ANSWERS_UNREADABLE : null, text: hideSecrets(text).slice(-MAX_CHARS) };
}

function watchAll(targets, onChange) {
  const watchers = [];
  for (const target of targets) {
    try {
      const watcher = fs.watch(target, { persistent: false }, () => onChange());
      watcher.on('error', () => watcher.close());
      watchers.push(watcher);
    } catch (err) {}
  }
  return () => watchers.forEach((watcher) => watcher.close());
}

const windowsOf = (id) => places().filter(({ tool }) => tool === 'claude').flatMap(({ folder }) => windowRows(folder)).filter((row) => row.sessionId === id);

const CLAUDE_CODE = /(^|[\\/\s"])claude(\.exe|\.cmd)?(?=[\s"]|$)|[\\/](@anthropic-ai[\\/]claude-code|claude[\\/]versions)[\\/]/i;
const isClaudeCode = (command) => CLAUDE_CODE.test(command);

function isItsProgram({ pid, startedAt }) {
  const row = processRow(pid);
  const started = Date.parse(row?.start);
  return Boolean(row && isClaudeCode(row.command) && !(started > startedAt + START_TOLERANCE_MS));
}

async function endWindows(id) {
  const rows = windowsOf(id);
  const unsure = rows.find((row) => !MOVABLE.has(row.entrypoint) || !isItsProgram(row));
  if (unsure) throw new Error('The program that has this conversation open is not known, so it was left alone.');
  for (const { pid } of rows) process.kill(pid, 'SIGTERM');
  for (const end = Date.now() + END_WINDOW_MS; rows.some(({ pid }) => processExists(pid));) {
    if (Date.now() > end) throw new Error('Claude Code did not end in the other window, so the conversation was not moved.');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function openTwice(id) {
  const rows = windowsOf(id);
  if (rows.length < 2) return null;
  return APPS[(rows.find((row) => row.entrypoint !== 'cli') || rows[0]).entrypoint] || 'another window';
}

function changeable(tool, id) {
  const talk = locate(tool, id);
  if (!talk) throw new Error('This conversation does not exist anymore.');
  if (tool === 'agy') throw new Error('Antigravity keeps its conversations in a form that only Antigravity can change.');
  return talk;
}

function rename(tool, id, name) {
  const { file } = changeable(tool, id);
  if (tool === 'claude') fs.appendFileSync(file, `${JSON.stringify({ type: 'custom-title', customTitle: name, sessionId: id })}\n`);
  else fs.appendFileSync(path.join(folderAbove(file, 'sessions'), 'session_index.jsonl'), `${JSON.stringify({ id, thread_name: name, updated_at: new Date().toISOString() })}\n`);
  return view(locate(tool, id));
}

function folderAbove(file, name) {
  let at = path.dirname(file);
  while (path.basename(at) !== name) at = path.dirname(at);
  return path.dirname(at);
}

function move(from, to) {
  if (!fs.existsSync(from)) return;
  fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
  try {
    fs.renameSync(from, to);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    fs.cpSync(from, to, { recursive: true });
    fs.rmSync(from, { recursive: true, force: true });
  }
}

async function remove(tool, id) {
  const talk = changeable(tool, id);
  if (talk.openIn) throw new Error(`This conversation is open in ${talk.openIn}. Close it there first.`);
  if (tool === 'claude') {
    const kept = path.join(DELETED_FOLDER, tool, path.basename(path.dirname(talk.file)));
    move(talk.file, path.join(kept, `${id}.jsonl`));
    move(talk.file.slice(0, -'.jsonl'.length), path.join(kept, id));
    return;
  }
  const { accountEnv, getAccount } = require('./accounts');
  const { resolveBin } = require('./providers');
  const { execFileCommand } = require('./platform');
  await new Promise((resolve, reject) => {
    execFileCommand(resolveBin(tool), ['archive', id], { env: accountEnv(getAccount(talk.account)), timeout: ARCHIVE_TIMEOUT_MS }, (err, stdout, stderr) => {
      if (err) reject(new Error(`Codex could not archive this conversation: ${oneLine(stderr || err.message)}`));
      else resolve();
    });
  });
}

const LIST_CHANGES = { claude: 'sessions', codex: 'session_index.jsonl', agy: 'history.jsonl' };

const followList = async (onChange) => watchAll(places().map(({ tool, folder }) => path.join(folder, LIST_CHANGES[tool])), onChange);

async function follow(tool, id, onChange) {
  const talk = locate(tool, id);
  return watchAll(talk ? [talk.file, ...(tool === 'claude' ? [path.join(folderAbove(talk.file, 'projects'), 'sessions')] : [])] : [], onChange);
}

module.exports = { TOOL_NAMES, DELETED_FOLDER, list, find, read, rename, remove, endWindows, openTwice, follow, followList };
