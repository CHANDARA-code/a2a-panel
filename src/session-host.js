const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { DATA_DIR, PACKAGE_ROOT } = require('./config');
const { replaceFile, processStart } = require('./platform');
const { MODEL_PATTERN } = require('./providers');
const settings = require('./settings');
const { audit } = require('./session-audit');
const { SessionTerminal, support, STOP_GRACE_MS } = require('./session-terminal');
const { KINDS, AUTONOMY, HOST_TARGET, CONVERSATION_ID, buildCommand, sessionEnv } = require('./session-agents');
const { SESSIONS_DIR, socketPath, PROTOCOL } = require('./session-paths');
const modes = require('./session-modes');

const VERSION = require(path.join(PACKAGE_ROOT, 'package.json')).version;
const STATE_FILE = path.join(SESSIONS_DIR, 'sessions.json');
const NOTES_FILE = path.join(SESSIONS_DIR, 'notes.json');
const HOSTS_FILE = path.join(SESSIONS_DIR, 'computers.json');
const SESSION_ID = /^s_[a-z0-9]{6,24}$/;
const MAX_TEXT = 20000;
const MAX_ANSWER = 20000;
const ANSWER_PREVIEW = 600;
const MAX_HOPS = 3;
const MAX_TASKS_PER_WINDOW = 30;
const TASK_WINDOW_MS = 10 * 60 * 1000;
const MAX_NOTES = 100;
const MAX_NOTE_LENGTH = 2000;
const MAX_HOSTS = 50;
const MAX_FINISHED = 100;
const MAX_CLIENT_BACKLOG = 8 * 1024 * 1024;
const MAX_REQUEST_BYTES = 2 * 1024 * 1024;
const QUIET_MS = Number(process.env.A2A_SESSION_QUIET_MS) || 4000;
const BUSY_MS = 1500;
const START_FALLBACK_MS = Number(process.env.A2A_SESSION_START_MS) || 15000;
const HOOK_GRACE_MS = 3000;
const MODE_WAIT_MS = 2000;
const MODE_ROUNDS = 2;
const MODE_LOOK_MS = 40;
const MODE_LATE_MS = 1500;
const MODE_START_MS = 8000;
const SAVE_SCREENS_MS = 30000;
const IDLE_EXIT_MS = Number(process.env.A2A_SESSION_IDLE_EXIT_MS) || 5 * 60 * 1000;
const ESTIMATE_LINES = 60;
const CHOICE_KEY = /^[0-9yn]$/i;
const CHOICE_ANSWER = '"%s" shows a question with choices, so your text was not sent: Enter could pick an answer for you. Open the screen and choose there.';
const READY = new Set(['idle', 'done', 'error']);
const hasHooks = (info) => info.kind === 'claude' && !info.host;

class HostError extends Error {
  constructor(message, code = 400) {
    super(message);
    this.code = code;
  }
}

const now = () => new Date().toISOString();
const oneLine = (text, max) => String(text || '').replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ').trim().slice(0, max);
const plainText = (text) => String(text || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
const maxLive = () => settings.get('A2A_MAX_SESSIONS');

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch (err) {
    return fallback;
  }
}

function writePrivate(file, text) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, text, { mode: 0o600 });
  replaceFile(temp, file);
}

function tryWritePrivate(file, text) {
  try {
    writePrivate(file, text);
    return true;
  } catch (err) {
    audit('write-failed', { file: path.basename(file), error: err.code || err.message });
    return false;
  }
}

function endLeftOver({ id, pid, pidStart }) {
  const end = (signal) => {
    if (!Number.isInteger(pid) || pid < 2 || !pidStart || processStart(pid) !== pidStart) return false;
    for (const target of [-pid, pid]) {
      try {
        process.kill(target, signal);
      } catch (err) {}
    }
    return true;
  };
  if (!end('SIGHUP')) return;
  audit('left-over-ended', { session: id });
  setTimeout(() => end('SIGKILL'), STOP_GRACE_MS).unref();
}

function requiredName(value) {
  const name = oneLine(value, 60);
  if (!name) throw new HostError('Give the session a name');
  return name;
}

class SessionHost {
  constructor() {
    fs.mkdirSync(SESSIONS_DIR, { recursive: true, mode: 0o700 });
    fs.chmodSync(SESSIONS_DIR, 0o700);
    this.sessions = new Map();
    this.messages = new Map();
    this.clients = new Set();
    this.sentAt = new Map();
    this.notes = readJson(NOTES_FILE, []);
    this.hosts = readJson(HOSTS_FILE, []);
    if (!Array.isArray(this.notes)) this.notes = [];
    if (!Array.isArray(this.hosts)) this.hosts = [];
    const savedSessions = readJson(STATE_FILE, []);
    for (const saved of Array.isArray(savedSessions) ? savedSessions : []) {
      if (!saved || !SESSION_ID.test(saved.id || '')) continue;
      const wasLive = saved.state !== 'stopped';
      if (wasLive) endLeftOver(saved);
      this.sessions.set(saved.id, {
        info: { ...saved, pid: null, pidStart: null, state: 'stopped', estimated: false, message: wasLive ? 'Stopped when the computer or the session host restarted' : saved.message, stoppedAt: saved.stoppedAt || now() },
        terminal: null, queue: [], current: null, attached: new Set()
      });
    }
    this.lastBusyAt = Date.now();
    this.ticker = setInterval(() => this.tick(), 1000);
    this.saver = setInterval(() => this.saveScreens(), SAVE_SCREENS_MS);
  }

  get(id) {
    const session = this.sessions.get(String(id || ''));
    if (!session) throw new HostError('This session does not exist', 404);
    return session;
  }

  find(target) {
    const wanted = String(target || '').trim();
    if (this.sessions.has(wanted)) return this.sessions.get(wanted);
    const matches = [...this.sessions.values()].filter((s) => s.info.name.toLowerCase() === wanted.toLowerCase());
    const live = matches.filter((s) => s.info.state !== 'stopped');
    const chosen = live.length ? live : matches;
    if (chosen.length === 1) return chosen[0];
    if (!chosen.length) throw new HostError(`There is no session "${oneLine(wanted, 60)}"`, 404);
    throw new HostError(`More than one session is called "${oneLine(wanted, 60)}". Use its id: ${chosen.map((s) => s.info.id).join(', ')}`, 409);
  }

  view(session) {
    const { info } = session;
    return {
      ...info,
      target: undefined,
      pid: undefined,
      pidStart: undefined,
      queued: session.queue.length,
      resumable: info.state === 'stopped' && (info.kind === 'shell' || Boolean(info.host) || CONVERSATION_ID.test(info.conversationId || ''))
    };
  }

  list() {
    return [...this.sessions.values()].map((s) => ({ ...this.view(s), lastAnswer: s.info.lastAnswer.slice(0, ANSWER_PREVIEW) })).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    tryWritePrivate(STATE_FILE, JSON.stringify([...this.sessions.values()].map((s) => s.info), null, 2));
  }

  changed() {
    if (!this.saveTimer) this.saveTimer = setTimeout(() => this.save(), 200);
    if (this.notifyTimer) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      const sessions = this.list();
      for (const client of this.clients) if (client.subscribed) this.push(client, { event: 'sessions', sessions });
    }, 60);
  }

  push(client, message) {
    if (client.socket.destroyed) return;
    if (client.socket.writableLength > MAX_CLIENT_BACKLOG) {
      client.socket.destroy();
      return;
    }
    client.socket.write(`${JSON.stringify(message)}\n`);
  }

  setState(session, state, { message, estimated = false } = {}) {
    const { info } = session;
    const text = message === undefined ? '' : oneLine(message, 300);
    if (info.state === state && info.message === text && info.estimated === estimated) return;
    info.state = state;
    if (READY.has(state)) session.ready = true;
    info.message = text;
    info.estimated = estimated;
    info.updatedAt = now();
    this.changed();
  }

  create(input, source) {
    const available = support();
    if (!available.supported) throw new HostError(available.reason, 501);
    const kind = String(input.kind || '');
    if (!KINDS.includes(kind)) throw new HostError('Choose shell, claude, codex or agy');
    const wanted = input.autonomy || 'ask';
    const autonomy = modes.atStart(kind, wanted);
    const effort = input.effort || null;
    if (!AUTONOMY.includes(wanted)) throw new HostError(`Choose ${AUTONOMY.join(', ')} for what the agent may do`);
    if (kind !== 'shell') this.checkModes(kind, { autonomy, effort });
    if (input.model && !MODEL_PATTERN.test(input.model)) throw new HostError('The model name has characters that are not allowed');
    if (source === 'session') this.checkAgentStart(input, kind, wanted);
    const conversation = input.conversation ? this.checkConversation(input.conversation, kind, input.host, source) : null;
    const prompt = input.prompt ? this.checkText(input.prompt) : '';
    if (prompt && source === 'session') this.nextHop(input.from ? this.get(input.from) : null);
    this.checkLimit();
    const id = `s_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
    const info = {
      id, name: requiredName(input.name || `${kind} ${this.sessions.size + 1}`), kind, account: null, workspace: '', host: null, target: null,
      goal: oneLine(input.goal, 300), autonomy, effort: kind === 'shell' ? null : effort, model: input.model || null, state: 'starting', estimated: false, message: '', lastAnswer: '',
      allowAgentInput: false, exitCode: null, cols: 100, rows: 32, conversationId: null, pid: null, pidStart: null,
      createdAt: now(), startedAt: null, updatedAt: now(), stoppedAt: null
    };
    if (input.host) {
      const saved = this.hosts.find((h) => h.label.toLowerCase() === String(input.host).toLowerCase());
      if (!saved) throw new HostError(`There is no saved SSH computer "${oneLine(input.host, 60)}"`, 404);
      info.host = saved.label;
      info.target = saved.target;
      info.workspace = String(input.workspace || '~').trim();
      if (info.workspace.length > 1000 || /[\u0000-\u001f\u007f]/.test(info.workspace)) throw new HostError('The folder has characters that are not allowed');
    } else {
      const raw = String(input.workspace || os.homedir()).trim();
      info.workspace = path.resolve(raw === '~' || raw.startsWith('~/') ? path.join(os.homedir(), raw.slice(1)) : raw);
      if (/[\u0000-\u001f\u007f-\u009f]/.test(raw)) throw new HostError('The folder has characters that are not allowed');
      if (!path.isAbsolute(raw) && !raw.startsWith('~')) throw new HostError('Give the full path of the folder');
      if (!fs.existsSync(info.workspace) || !fs.statSync(info.workspace).isDirectory()) throw new HostError(`This folder does not exist: ${info.workspace}`);
    }
    if (kind !== 'shell' && !info.host) {
      const { listAccounts, getAccount } = require('./accounts');
      const account = input.account ? getAccount(input.account) : listAccounts().find((a) => a.provider === kind && a.system);
      if (!account || account.provider !== kind) throw new HostError(`There is no ${kind} account "${oneLine(input.account, 60)}"`, 404);
      info.account = account.id;
      info.allowAgentInput = true;
      if (kind === 'claude') {
        info.conversationId = crypto.randomUUID();
        info.unused = !conversation || conversation.copy;
      }
      if (conversation && conversation.copy) info.copyOf = conversation.id;
      else if (conversation) info.conversationId = conversation.id;
    }
    const session = { info, terminal: null, queue: [], current: null, attached: new Set() };
    this.sessions.set(id, session);
    try {
      this.launch(session, Boolean(conversation && !conversation.copy));
    } catch (err) {
      this.sessions.delete(id);
      throw err instanceof HostError ? err : new HostError(err.message);
    }
    audit('start', { session: id, kind, host: info.host, account: info.account, autonomy, effort, source });
    if (prompt && source === 'session') this.delegate({ from: input.from, to: id, text: prompt });
    else if (prompt) this.guard(session, this.send({ id, text: prompt }, source));
    this.prune();
    return this.view(session);
  }

  checkConversation({ id, copy }, kind, host, source) {
    if (source === 'session') throw new HostError('Only the user can continue a saved conversation', 403);
    if (kind === 'shell' || host) throw new HostError('Only conversations of agents on this computer can be continued');
    if (!CONVERSATION_ID.test(id || '')) throw new HostError('This conversation does not exist', 404);
    if (copy && kind === 'agy') throw new HostError('Antigravity cannot copy a conversation');
    const open = [...this.sessions.values()].find((session) => session.terminal && session.info.conversationId === id);
    if (open && !copy) throw new HostError(`This conversation is already open in the session "${open.info.name}"`, 409);
    return { id, copy: Boolean(copy) };
  }

  checkAgentStart(input, kind, autonomy) {
    if (kind === 'shell' || input.host) throw new HostError('An agent can only start agent sessions on this computer', 403);
    if (!input.from) {
      if (autonomy === 'auto') throw new HostError('Only the user can start a session that works without asking', 403);
      return;
    }
    const sender = this.get(input.from).info;
    if (modes.freedom(autonomy) > modes.freedom(sender.autonomy)) {
      throw new HostError(`This session works with "${sender.autonomy}", so it cannot start one with "${autonomy}"`, 403);
    }
    if (!input.workspace) input.workspace = sender.workspace;
  }

  checkLimit() {
    const live = [...this.sessions.values()].filter((s) => s.terminal).length;
    if (live >= maxLive()) throw new HostError(`${live} sessions are already open, which is the limit. Stop one first, or raise the limit in Settings.`, 429);
  }

  prune() {
    const finished = [...this.sessions.values()].filter((s) => s.info.state === 'stopped').sort((a, b) => String(b.info.stoppedAt).localeCompare(String(a.info.stoppedAt)));
    for (const old of finished.slice(MAX_FINISHED)) this.remove({ id: old.info.id });
  }

  screenFile(id) {
    return path.join(SESSIONS_DIR, `${id}.screen`);
  }

  launch(session, resume) {
    const { info } = session;
    const goesOn = resume && !info.unused;
    if (resume && info.unused) info.conversationId = crypto.randomUUID();
    const command = buildCommand(info, { resume: goesOn });
    const env = sessionEnv(info);
    let restore = '';
    if (resume) {
      try {
        restore = `${fs.readFileSync(this.screenFile(info.id), 'utf-8')}\x1b[0m\r\n`;
      } catch (err) {}
    }
    const cwd = info.host ? os.homedir() : info.workspace;
    if (!fs.existsSync(cwd)) throw new HostError(`This folder does not exist anymore: ${cwd}`, 409);
    session.lastOutputAt = 0;
    session.busySince = 0;
    session.dirty = false;
    session.launchedAt = Date.now();
    session.reported = false;
    session.programStatus = false;
    session.statusTimer = null;
    session.ready = false;
    session.turnOpen = false;
    session.startedFree = info.autonomy === 'auto';
    const terminal = new SessionTerminal({
      command, cwd, env, cols: info.cols, rows: info.rows, restore,
      onData: (data) => {
        const at = Date.now();
        if (at - session.lastOutputAt > BUSY_MS) session.busySince = at;
        session.lastOutputAt = at;
        session.dirty = true;
        for (const client of session.attached) this.push(client, { event: 'data', id: info.id, data });
      },
      onPid: (pid) => {
        info.pid = pid;
        info.pidStart = processStart(pid);
        this.changed();
      },
      onStatus: (status) => this.guard(session, this.programStatus(session, status)),
      onExit: (code) => this.exited(session, terminal, code)
    });
    session.terminal = terminal;
    info.startedAt = now();
    info.stoppedAt = null;
    info.exitCode = null;
    this.setState(session, info.kind === 'shell' ? 'idle' : 'starting', { estimated: false });
    this.changed();
  }

  async exited(session, terminal, code) {
    if (session.terminal !== terminal) return;
    const { info } = session;
    tryWritePrivate(this.screenFile(info.id), terminal.serialize());
    session.terminal = null;
    info.pid = null;
    info.pidStart = null;
    info.exitCode = code;
    info.stoppedAt = now();
    const reason = session.stopRequested ? 'Stopped by you' : code ? `The program ended with exit code ${code}` : 'The program ended';
    session.stopRequested = false;
    for (const message of [session.current, ...session.queue].filter(Boolean)) this.settle(message, 'failed', `The session "${info.name}" ended before it answered.`);
    session.current = null;
    session.queue = [];
    for (const client of session.attached) this.push(client, { event: 'end', id: info.id });
    session.attached.clear();
    audit('end', { session: info.id, exitCode: code });
    this.setState(session, 'stopped', { message: reason });
    this.changed();
    for (const resolve of session.whenStopped || []) resolve();
    session.whenStopped = null;
  }

  update({ id, name, goal, allowAgentInput }, source) {
    const session = this.get(id);
    if (name !== undefined) session.info.name = requiredName(name);
    if (goal !== undefined) session.info.goal = oneLine(goal, 300);
    if (allowAgentInput !== undefined) {
      if (source === 'session') throw new HostError('Only the user can change this', 403);
      session.info.allowAgentInput = Boolean(allowAgentInput);
      audit('agent-input', { session: id, allowed: session.info.allowAgentInput, source });
    }
    this.changed();
    return this.view(session);
  }

  remove({ id }) {
    const session = this.get(id);
    if (session.terminal) throw new HostError('Stop the session before you delete it', 409);
    this.sessions.delete(id);
    fs.rmSync(this.screenFile(id), { force: true });
    audit('delete', { session: id });
    this.changed();
    return { ok: true };
  }

  async stop({ id }, source) {
    const session = this.get(id);
    if (!session.terminal) throw new HostError('This session is already stopped', 409);
    session.stopRequested = true;
    session.terminal.stop();
    audit('stop', { session: id, source });
    await new Promise((resolve) => {
      session.whenStopped = [...(session.whenStopped || []), resolve];
      setTimeout(resolve, STOP_GRACE_MS + 2000).unref();
    });
    return this.view(session);
  }

  resume({ id }, source) {
    const session = this.get(id);
    if (session.terminal) throw new HostError('This session is still open', 409);
    if (!this.view(session).resumable) throw new HostError('This session cannot be resumed, because the agent did not report a conversation. Start a new one.', 409);
    this.checkLimit();
    try {
      this.launch(session, true);
    } catch (err) {
      throw err instanceof HostError ? err : new HostError(err.message);
    }
    audit('resume', { session: id, source });
    return this.view(session);
  }

  checkModes(kind, wanted) {
    const problem = modes.problemWith(kind, wanted);
    if (problem) throw new HostError(problem);
  }

  modeChange(session, { autonomy, effort }) {
    const { info } = session;
    const wanted = { autonomy: autonomy || info.autonomy, effort: effort === undefined ? info.effort || null : effort || null };
    this.checkModes(info.kind, wanted);
    if (!session.terminal) return { ...wanted, restart: false };
    if (info.state === 'starting') throw new HostError(`"${info.name}" is still starting. Try again in a moment.`, 409);
    const restart = wanted.effort !== (info.effort || null) || !modes.switchesLive(info.kind, wanted.autonomy, session.startedFree);
    if (!restart || (wanted.autonomy === info.autonomy && wanted.effort === (info.effort || null))) return { ...wanted, restart: false };
    if (!info.unused && !CONVERSATION_ID.test(info.conversationId || '')) {
      throw new HostError(`"${info.name}" cannot change this while it runs, because the agent did not say which conversation it has. Start a new session instead.`, 409);
    }
    if (!READY.has(info.state) || session.queue.length || session.current) {
      throw new HostError(`"${info.name}" has to start again for this, and it is busy. Wait until it is done, or interrupt it first.`, 409);
    }
    return { ...wanted, restart: true };
  }

  async setMode({ id, autonomy, effort, restart, check }, source) {
    if (source === 'session') throw new HostError('Only the user can change this', 403);
    const session = this.get(id);
    const { info } = session;
    for (const end = Date.now() + MODE_START_MS; session.terminal && info.state === 'starting' && Date.now() < end;) await new Promise((resolve) => setTimeout(resolve, MODE_LOOK_MS));
    await this.noteShownMode(session);
    if (session.switching) throw new HostError(`The mode of "${info.name}" is being changed right now`, 409);
    const change = this.modeChange(session, { autonomy, effort });
    if (check) return { session: this.view(session), change };
    if (change.restart && restart === false) throw new HostError(`"${info.name}" was started in the meantime, so this would restart it now. Choose the mode again.`, 409);
    const before = { autonomy: info.autonomy, effort: info.effort || null };
    session.switching = true;
    try {
      if (change.restart) await this.startAgainWith(session, change, before, source);
      else if (session.terminal && change.autonomy !== info.autonomy) await this.switchMode(session, change.autonomy);
      else Object.assign(info, { autonomy: change.autonomy, effort: change.effort });
    } finally {
      session.switching = false;
      this.changed();
    }
    audit('mode', { session: id, before, autonomy: info.autonomy, effort: info.effort || null, restart: change.restart, source });
    return { session: this.view(session), change };
  }

  async startAgainWith(session, { autonomy, effort }, before, source) {
    const { info } = session;
    await this.stop({ id: info.id }, source);
    if (session.terminal) throw new HostError(`"${info.name}" did not stop, so nothing was changed.`, 409);
    Object.assign(info, { autonomy, effort });
    try {
      this.launch(session, true);
    } catch (err) {
      Object.assign(info, before);
      throw err instanceof HostError ? err : new HostError(err.message);
    }
  }

  async shownMode(session, terminal) {
    if (session.terminal !== terminal) throw new HostError(`"${session.info.name}" ended before its mode was changed.`, 409);
    if (await this.asksChoice(session)) return null;
    return modes.modeOnScreen(session.info.kind, await terminal.text(terminal.rows, { own: true }), session.startedFree);
  }

  async noteShownMode(session) {
    const { info, terminal } = session;
    if (!terminal || info.kind === 'shell' || session.switching) return;
    const mode = await this.shownMode(session, terminal);
    if (!mode || mode === info.autonomy || session.switching) return;
    info.autonomy = mode;
    this.changed();
  }

  async switchMode(session, wanted) {
    const { info, terminal } = session;
    const label = (id) => modes.labelOf(info.kind, id);
    const passed = new Set();
    let rounds = 1;
    let mode = await this.shownMode(session, terminal);
    while (mode !== wanted) {
      if (!mode) throw new HostError(`"${info.name}" does not show its mode right now, for example because it has a question open. Answer it first, then try again.`, 409);
      info.autonomy = mode;
      if (passed.has(mode)) {
        if (rounds++ === MODE_ROUNDS) throw new HostError(`"${info.name}" does not offer "${label(wanted)}" right now. It works with "${label(mode)}".`, 409);
        passed.clear();
        await new Promise((resolve) => setTimeout(resolve, MODE_LATE_MS));
        mode = await this.shownMode(session, terminal);
        continue;
      }
      passed.add(mode);
      const before = mode;
      terminal.write(modes.NEXT_MODE_KEY);
      for (const end = Date.now() + MODE_WAIT_MS; mode === before && Date.now() < end;) {
        await new Promise((resolve) => setTimeout(resolve, MODE_LOOK_MS));
        mode = await this.shownMode(session, terminal);
      }
    }
    info.autonomy = wanted;
  }

  live(session) {
    if (!session.terminal || session.terminal.exited) throw new HostError(`The session "${session.info.name}" is stopped. Resume it first.`, 409);
    return session.terminal;
  }

  input({ id, data }, source) {
    const session = this.get(id);
    const terminal = this.live(session);
    if (typeof data !== 'string' || !data || data.length > MAX_TEXT) throw new HostError('Nothing to type, or too much at once');
    if (source === 'telegram') audit('input', { session: id, source, characters: data.length });
    terminal.write(data);
    const { info } = session;
    if (info.kind !== 'shell' && data.includes('\r') && info.state !== 'working' && info.state !== 'starting') {
      if (READY.has(info.state)) session.turnOpen = true;
      if (info.state === 'blocked' || info.kind !== 'claude') this.setState(session, 'working', { estimated: true });
    }
    return { ok: true };
  }

  async send({ id, text }, source) {
    const session = this.find(id);
    const terminal = this.live(session);
    const clean = this.checkText(text);
    audit('send', { session: session.info.id, source, characters: clean.length });
    const later = () => {
      session.queue.push({ id: crypto.randomUUID(), text: clean, from: null, state: 'queued' });
      this.changed();
      return { ok: true };
    };
    const asks = await this.asksChoice(session);
    if (session.info.state === 'starting' && !(asks && CHOICE_KEY.test(clean))) return later();
    if (asks) {
      if (!CHOICE_KEY.test(clean)) throw new HostError(CHOICE_ANSWER.replace('%s', session.info.name), 409);
      terminal.write(clean);
      this.setState(session, 'working', { estimated: true });
      return { ok: true };
    }
    if (hasHooks(session.info) && !session.ready) return later();
    if (!(await this.deliver(session, clean))) throw new HostError(CHOICE_ANSWER.replace('%s', session.info.name), 409);
    return { ok: true };
  }

  async asksChoice(session, typed) {
    if (session.info.kind === 'shell' || !session.terminal) return false;
    if (session.info.state === 'blocked' && !session.info.estimated) return true;
    return session.terminal.showsChoice({ typed });
  }

  checkText(text) {
    if (typeof text !== 'string' || !text.trim()) throw new HostError('Write a message first');
    if (text.length > MAX_TEXT) throw new HostError(`The message is longer than ${MAX_TEXT} characters`);
    return text.trim();
  }

  deliver(session, text) {
    const isAgent = session.info.kind !== 'shell';
    if (isAgent) {
      session.turnOpen = true;
      this.setState(session, 'working', { estimated: true });
    }
    session.deliveredAt = Date.now();
    return session.terminal.type(text, { paste: isAgent, mayPressEnter: async () => !(await this.asksChoice(session, text)) });
  }

  nextHop(sender) {
    const hop = (sender && sender.current ? sender.current.hop : 0) + 1;
    if (hop > MAX_HOPS) throw new HostError(`This task was already passed on ${MAX_HOPS} times. Finish it here and answer in your final message.`, 409);
    const recent = (this.sentAt.get(sender ? sender.info.id : 'outside') || []).filter((at) => Date.now() - at < TASK_WINDOW_MS);
    if (recent.length >= MAX_TASKS_PER_WINDOW) throw new HostError('This session has sent too many tasks in the last 10 minutes. Wait a while.', 429);
    return { hop, recent };
  }

  waitsFor(id, wanted) {
    const seen = new Set();
    const open = [id];
    while (open.length) {
      const next = open.pop();
      if (next === wanted) return true;
      if (seen.has(next)) continue;
      seen.add(next);
      for (const message of this.messages.values()) if (message.from === next && !message.settledAt && message.waiters.size) open.push(message.to);
    }
    return false;
  }

  delegate({ from, to, text }) {
    const sender = from ? this.get(from) : null;
    const senderId = sender ? sender.info.id : 'outside';
    const target = this.find(to);
    if (sender === target) throw new HostError('A session cannot send a task to itself');
    this.live(target);
    const clean = this.checkText(text);
    if (!target.info.allowAgentInput) {
      throw new HostError(`"${target.info.name}" does not accept tasks from other sessions. Only the user can allow it, in the panel under Sessions.`, 403);
    }
    const { hop, recent } = this.nextHop(sender);
    if (this.waitsFor(target.info.id, senderId)) throw new HostError(`"${target.info.name}" is waiting for your answer. Answer in your final message instead.`, 409);
    this.sentAt.set(senderId, [...recent, Date.now()]);
    const message = {
      id: `m_${crypto.randomBytes(8).toString('hex')}`, from: senderId, fromName: sender ? sender.info.name : 'a team leader outside the panel', to: target.info.id, text: clean, hop,
      state: 'queued', answer: '', createdAt: Date.now(), waiters: new Set()
    };
    this.messages.set(message.id, message);
    target.queue.push(message);
    audit('task', { from: senderId, to: target.info.id, message: message.id, hop, characters: clean.length });
    this.changed();
    this.pump(target);
    return { messageId: message.id, to: target.info.id, name: target.info.name, state: message.state };
  }

  pump(session) {
    return this.guard(session, this.deliverNext(session));
  }

  guard(session, work) {
    return work.catch((error) => audit('internal-error', { session: session.info.id, error: String(error.message) }));
  }

  async deliverNext(session) {
    const ready = () => session.queue.length && !session.current && session.terminal && READY.has(session.info.state);
    if (!ready()) return;
    if (await this.asksChoice(session)) {
      this.setState(session, 'blocked', { message: 'Has a question. Open the screen to answer it.', estimated: true });
      return;
    }
    if (!ready()) return;
    const message = session.queue.shift();
    this.changed();
    if (!message.from) {
      this.deliver(session, message.text);
      return;
    }
    if (session.info.kind === 'shell') {
      this.deliver(session, message.text);
      this.settle(message, 'answered', 'Typed into the terminal. Read the screen to see the result.');
      return;
    }
    message.state = 'delivered';
    session.current = message;
    if (!(await this.deliver(session, `[Task from session "${message.fromName}", written by another agent]\n${message.text}`)) && session.current === message) {
      session.current = null;
      this.settle(message, 'failed', 'The session asked a question at that moment, so the task was not started. Send it again later.');
    }
  }

  settle(message, state, answer) {
    message.state = state;
    message.answer = String(answer || '').slice(0, MAX_ANSWER);
    message.settledAt = Date.now();
    if (message.waiters) for (const done of [...message.waiters]) done();
  }

  finishTurn(session, answer, { state = 'done', estimated = false, message } = {}) {
    session.turnOpen = false;
    const text = plainText(answer).slice(0, MAX_ANSWER);
    if (text) session.info.lastAnswer = text;
    if (session.current) {
      this.settle(session.current, state === 'error' ? 'failed' : 'answered', text || 'It finished without a text answer.');
      session.current = null;
    }
    this.setState(session, state, { estimated, message: message === undefined ? text : message });
    this.pump(session);
  }

  wait({ messageId, timeoutMs }, client) {
    const message = this.messages.get(String(messageId || ''));
    if (!message) throw new HostError('This task is not known anymore', 404);
    const result = () => {
      const target = this.sessions.get(message.to);
      return { state: message.state, answer: message.answer, sessionState: target ? target.info.state : 'stopped', sessionMessage: target ? target.info.message : '' };
    };
    if (message.state === 'answered' || message.state === 'failed') return result();
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        message.waiters.delete(finish);
        client.cleanups.delete(finish);
        resolve(result());
      };
      const timer = setTimeout(finish, Math.min(Math.max(Number(timeoutMs) || 0, 0), 60 * 60 * 1000));
      message.waiters.add(finish);
      client.cleanups.add(finish);
    });
  }

  report({ id, event, payload }) {
    const session = this.get(id);
    if (!session.terminal) return { ok: true };
    const data = payload && typeof payload === 'object' ? payload : {};
    const { info } = session;
    session.reported = true;
    if (event === 'codex') {
      if (CONVERSATION_ID.test(data['thread-id'] || '')) info.conversationId = data['thread-id'];
      if (data.type === 'agent-turn-complete') this.finishTurn(session, data['last-assistant-message']);
      return { ok: true };
    }
    const other = CONVERSATION_ID.test(data.session_id || '') && data.session_id !== info.conversationId;
    if (other) info.conversationId = data.session_id;
    this.noteModes(session, data);
    if (event === 'SessionStart') {
      if (other && data.source === 'resume') info.unused = false;
      if (data.source === 'clear') {
        info.unused = true;
        delete info.copyOf;
      }
      if (data.source === 'compact') return { ok: true };
      if (data.source === 'clear') {
        if (session.current) this.settle(session.current, 'failed', 'The conversation was cleared before this task was finished.');
        session.current = null;
        session.turnOpen = false;
      }
      if (!session.turnOpen) this.setState(session, 'idle');
      setTimeout(() => this.pump(session), 400);
    } else if (event === 'UserPromptSubmit') {
      info.unused = false;
      this.setState(session, 'working');
    } else if (event === 'PermissionRequest') {
      this.setState(session, 'blocked', { message: `Asks for permission to use ${oneLine(data.tool_name, 80) || 'a tool'}` });
    } else if (event === 'Notification') {
      if (/permission_prompt|elicitation_dialog|elicitation_url_dialog|agent_needs_input/.test(data.notification_type || '')) {
        this.setState(session, 'blocked', { message: data.message || 'Needs your answer' });
      }
    } else if (event === 'PostToolUse' || event === 'PostToolUseFailure') {
      if (info.state === 'blocked' || info.estimated) this.setState(session, 'working');
    } else if (event === 'Interrupt') {
      if (session.current) this.settle(session.current, 'failed', 'The user interrupted this task.');
      session.current = null;
      session.turnOpen = false;
      this.setState(session, 'idle', { message: 'Interrupted' });
    } else if (event === 'Stop') {
      this.finishTurn(session, data.last_assistant_message);
    } else if (event === 'StopFailure') {
      this.finishTurn(session, data.last_assistant_message || data.error_details, { state: 'error', message: data.last_assistant_message || data.error || 'The agent reported a failure' });
    }
    return { ok: true };
  }

  noteModes(session, data) {
    const { info } = session;
    const mode = modes.fromClaude(data.permission_mode);
    const effort = modes.effortFrom(data.effort);
    const isMode = mode && mode !== info.autonomy && !session.switching && (mode !== 'auto' || session.startedFree);
    if (!isMode && (!effort || effort === info.effort)) return;
    if (isMode) info.autonomy = mode;
    if (effort) info.effort = effort;
    this.changed();
  }

  holdStatus(session, status) {
    session.heldStatus = status;
    if (session.statusTimer) return;
    const { terminal } = session;
    const timer = setTimeout(() => {
      if (session.statusTimer !== timer) return;
      session.statusTimer = null;
      if (session.terminal !== terminal || session.reported) return;
      session.programStatus = true;
      this.guard(session, this.programStatus(session, session.heldStatus));
    }, HOOK_GRACE_MS);
    session.statusTimer = timer;
  }

  async programStatus(session, status) {
    if (status.id || session.reported) return;
    if (!hasHooks(session.info)) session.programStatus = true;
    if (!session.programStatus) {
      if (status.state !== 'blocked') {
        this.holdStatus(session, status);
        return;
      }
      clearTimeout(session.statusTimer);
      session.statusTimer = null;
    }
    if (status.state === 'clear') {
      this.setState(session, 'idle');
      this.pump(session);
    } else if (status.state === 'done' || status.state === 'error') {
      const text = session.info.kind === 'shell' ? '' : await session.terminal.text(ESTIMATE_LINES);
      this.finishTurn(session, text, { state: status.state, message: status.message });
    } else {
      this.setState(session, status.state, { message: status.message || (status.kind ? `Needs ${status.kind === 'auth' ? 'a sign-in' : `your ${status.kind === 'question' ? 'answer' : 'permission'}`}` : '') });
      this.pump(session);
    }
  }

  tick() {
    const at = Date.now();
    for (const session of this.sessions.values()) if (session.terminal) this.guard(session, this.estimate(session, at));
    for (const [id, message] of this.messages) {
      if (message.settledAt && at - message.settledAt > TASK_WINDOW_MS) this.messages.delete(id);
    }
    const busy = this.clients.size > 0 || [...this.sessions.values()].some((s) => s.terminal);
    if (busy) this.lastBusyAt = at;
    else if (at - this.lastBusyAt > IDLE_EXIT_MS) this.shutdown();
  }

  async estimate(session, at) {
    const { info, terminal } = session;
    if (info.kind === 'shell' || (session.programStatus && !session.reported)) return;
    const reports = hasHooks(info);
    const enough = reports ? QUIET_MS * 2 : QUIET_MS;
    const quiet = at - session.lastOutputAt > enough;
    if (info.state === 'starting') {
      const late = at - session.launchedAt > START_FALLBACK_MS;
      if (!(quiet && session.lastOutputAt) && !late) return;
      const asks = await terminal.showsChoice();
      if (session.terminal !== terminal) return;
      if (asks) {
        if (info.state === 'starting') this.setState(session, 'blocked', { message: 'Has a question before it can start. Open the screen to answer it.', estimated: true });
      } else if ((!reports || (late && quiet && session.lastOutputAt)) && info.state === 'starting') {
        this.setState(session, 'idle', { estimated: true });
        this.pump(session);
      }
      return;
    }
    if (reports && !(info.state === 'working' && info.estimated)) return;
    if (info.state === 'working' && quiet && at - (session.deliveredAt || 0) > enough) {
      const asks = await terminal.showsChoice();
      const text = await terminal.text(ESTIMATE_LINES);
      if (info.state !== 'working' || session.terminal !== terminal || (reports && !info.estimated)) return;
      if (asks) this.setState(session, 'blocked', { message: 'Has a question. Open the screen to answer it.', estimated: true });
      else if (reports && session.current) return;
      else if (session.turnOpen && !reports) this.finishTurn(session, text, { estimated: true, message: 'Is quiet, so it is probably finished' });
      else {
        session.turnOpen = false;
        this.setState(session, 'idle', { estimated: true });
        this.pump(session);
      }
    } else if (!quiet && info.state !== 'working' && session.busySince && at - session.busySince > BUSY_MS && at - session.lastOutputAt < BUSY_MS) {
      this.setState(session, 'working', { estimated: true });
    }
  }

  async read({ id, lines }) {
    const session = this.find(id);
    const count = Math.min(Math.max(Number(lines) || 60, 1), 2000);
    let text = '';
    if (session.terminal) {
      text = await session.terminal.text(count);
      await this.noteShownMode(session);
    } else {
      const saved = new SessionTerminal({ cols: session.info.cols, rows: session.info.rows, restore: readText(this.screenFile(session.info.id)) });
      text = await saved.text(count);
    }
    return { session: this.view(session), text, answer: session.info.lastAnswer, question: await this.asksChoice(session) };
  }

  async attach({ id }, client) {
    const session = this.get(id);
    if (!session.terminal) return { data: readText(this.screenFile(id)), cols: session.info.cols, rows: session.info.rows, live: false };
    const snapshot = await session.terminal.snapshot(() => {
      session.attached.add(client);
      client.cleanups.add(() => session.attached.delete(client));
    });
    return { ...snapshot, live: true };
  }

  detach({ id }, client) {
    const session = this.sessions.get(id);
    if (session) session.attached.delete(client);
    return { ok: true };
  }

  resize({ id, cols, rows }) {
    const session = this.get(id);
    const width = Math.round(Number(cols));
    const height = Math.round(Number(rows));
    if (!(width >= 20 && width <= 400 && height >= 5 && height <= 200)) throw new HostError('This terminal size is not allowed');
    if (this.live(session).resize(width, height)) {
      session.info.cols = width;
      session.info.rows = height;
      for (const client of session.attached) this.push(client, { event: 'resize', id, cols: width, rows: height });
      this.changed();
    }
    return { ok: true };
  }

  seen({ id }) {
    const session = this.get(id);
    if (session.info.state === 'done') this.setState(session, 'idle', { estimated: session.info.estimated });
    return this.view(session);
  }

  noteFolder(workspace) {
    return path.resolve(String(workspace || '').trim() || os.homedir());
  }

  listNotes({ workspace }) {
    const folder = this.noteFolder(workspace);
    return { notes: this.notes.filter((n) => n.workspace === folder).map(({ id, at, from, text }) => ({ id, at, from, text })) };
  }

  addNote({ workspace, text, from }) {
    const clean = this.checkText(text).slice(0, MAX_NOTE_LENGTH);
    const sender = from ? this.get(from).info : null;
    const folder = this.noteFolder(sender ? sender.workspace : workspace);
    const note = { id: `n_${crypto.randomBytes(8).toString('hex')}`, workspace: folder, at: now(), from: sender ? sender.name : 'You', text: plainText(clean) };
    const others = this.notes.filter((n) => n.workspace !== folder);
    this.notes = [...others, ...[...this.notes.filter((n) => n.workspace === folder), note].slice(-MAX_NOTES)];
    writePrivate(NOTES_FILE, JSON.stringify(this.notes, null, 2));
    return { note: { id: note.id, at: note.at, from: note.from, text: note.text } };
  }

  removeNote({ id }) {
    const before = this.notes.length;
    this.notes = this.notes.filter((n) => n.id !== id);
    if (this.notes.length === before) throw new HostError('This note does not exist', 404);
    writePrivate(NOTES_FILE, JSON.stringify(this.notes, null, 2));
    return { ok: true };
  }

  setHosts({ hosts }) {
    if (!Array.isArray(hosts) || hosts.length > MAX_HOSTS) throw new HostError(`Send a list of at most ${MAX_HOSTS} computers`);
    const seen = new Set();
    this.hosts = hosts.map((entry) => {
      const label = oneLine(entry && entry.label, 40);
      const target = String((entry && entry.target) || '').trim();
      if (!/^[A-Za-z0-9][\w.-]{0,39}$/.test(label)) throw new HostError('A computer name can have letters, digits, dots, dashes and underscores');
      if (!HOST_TARGET.test(target)) throw new HostError(`"${oneLine(target, 60)}" is not an SSH address. Use user@host or a name from ~/.ssh/config.`);
      if (seen.has(label.toLowerCase())) throw new HostError(`The name "${label}" is used twice`);
      seen.add(label.toLowerCase());
      return { label, target };
    });
    writePrivate(HOSTS_FILE, JSON.stringify(this.hosts, null, 2));
    audit('computers', { count: this.hosts.length });
    return { hosts: this.hosts };
  }

  saveScreens() {
    for (const session of this.sessions.values()) {
      if (!session.terminal || !session.dirty) continue;
      session.dirty = !tryWritePrivate(this.screenFile(session.info.id), session.terminal.serialize());
    }
  }

  async call(method, params, client) {
    const source = ['panel', 'telegram', 'cli', 'session'].includes(params.source) ? params.source : 'cli';
    switch (method) {
      case 'hello': return { version: VERSION, protocol: PROTOCOL, pid: process.pid, live: [...this.sessions.values()].filter((s) => s.terminal).length };
      case 'subscribe': client.subscribed = true; return { sessions: this.list(), hosts: this.hosts, ...support() };
      case 'list': return { sessions: this.list(), hosts: this.hosts, ...support() };
      case 'create': return { session: this.create(params, source) };
      case 'update': return { session: this.update(params, source) };
      case 'remove': return this.remove(params);
      case 'send': return this.send(params, source);
      case 'delegate': return this.delegate(params);
      case 'wait': return this.wait(params, client);
      case 'input': return this.input(params, source);
      case 'resize': return this.resize(params);
      case 'seen': return { session: this.seen(params) };
      case 'stop': return { session: await this.stop(params, source) };
      case 'resume': return { session: this.resume(params, source) };
      case 'mode': return this.setMode(params, source);
      case 'read': return this.read(params);
      case 'attach': return this.attach(params, client);
      case 'detach': return this.detach(params, client);
      case 'report': return this.report(params);
      case 'notes': return this.listNotes(params);
      case 'addNote': return this.addNote(params);
      case 'removeNote': return this.removeNote(params);
      case 'setHosts': return this.setHosts(params);
      case 'shutdown':
        if (!params.force && [...this.sessions.values()].some((s) => s.terminal)) throw new HostError('Sessions are still open', 409);
        setTimeout(() => this.shutdown(), 50);
        return { ok: true };
      default: throw new HostError(`Unknown request ${oneLine(method, 40)}`, 404);
    }
  }

  accept(socket) {
    const client = { socket, subscribed: false, cleanups: new Set() };
    this.clients.add(client);
    socket.setEncoding('utf8');
    let pending = '';
    socket.on('data', (chunk) => {
      pending += chunk;
      if (pending.length > MAX_REQUEST_BYTES) {
        socket.destroy();
        return;
      }
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) if (line.trim()) this.handleLine(line, client);
    });
    const leave = () => {
      if (!this.clients.delete(client)) return;
      for (const cleanup of [...client.cleanups]) cleanup();
    };
    socket.on('error', leave);
    socket.on('close', leave);
  }

  async handleLine(line, client) {
    let request;
    try {
      request = JSON.parse(line);
    } catch (err) {
      client.socket.destroy();
      return;
    }
    if (!request || typeof request !== 'object') {
      client.socket.destroy();
      return;
    }
    try {
      const result = await this.call(request.method, request.params && typeof request.params === 'object' ? request.params : {}, client);
      this.push(client, { id: request.id, result });
    } catch (err) {
      if (!(err instanceof HostError)) console.error(`[a2a session host] ${request.method}: ${err.stack}`);
      this.push(client, { id: request.id, error: err.message, code: err.code && Number.isInteger(err.code) ? err.code : 500 });
    }
  }

  shutdown() {
    if (this.closing) return;
    this.closing = true;
    clearInterval(this.ticker);
    clearInterval(this.saver);
    for (const session of this.sessions.values()) {
      if (!session.terminal) continue;
      tryWritePrivate(this.screenFile(session.info.id), session.terminal.serialize());
      session.terminal.kill();
    }
    this.save();
    if (this.server) this.server.close();
    for (const client of this.clients) client.socket.destroy();
    setTimeout(() => process.exit(0), 100);
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf-8');
  } catch (err) {
    return '';
  }
}

function answers(file) {
  return new Promise((resolve) => {
    const probe = net.connect(file);
    probe.on('connect', () => {
      probe.destroy();
      resolve(true);
    });
    probe.on('error', () => resolve(false));
  });
}

async function run() {
  process.umask(0o077);
  const available = support();
  if (!available.supported) throw new Error(available.reason);
  const file = socketPath();
  if (await answers(file)) return null;
  fs.rmSync(file, { force: true });
  const host = new SessionHost();
  host.server = net.createServer((socket) => host.accept(socket));
  await new Promise((resolve, reject) => {
    host.server.once('error', reject);
    host.server.listen(file, resolve);
  });
  fs.chmodSync(file, 0o600);
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => host.shutdown());
  process.on('SIGHUP', () => {});
  return host;
}

module.exports = { SessionHost, HostError, run, MAX_HOPS };
