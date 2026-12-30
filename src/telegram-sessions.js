const fs = require('fs');
const os = require('os');
const path = require('path');
const { DATA_DIR } = require('./config');
const { replaceFile } = require('./platform');
const lock = require('./remote-lock');
const client = require('./session-client');
const { hideSecrets } = require('./secret-filter');
const { AUTONOMY } = require('./session-modes');

const STATE_FILE = process.env.A2A_TELEGRAM_SESSIONS_FILE || path.join(DATA_DIR, 'telegram-sessions.json');
const KINDS = ['shell', 'claude', 'codex', 'agy'];
const STATES = {
  starting: ['🟡', 'starting'], working: ['⏳', 'working'], blocked: ['🙋', 'waiting for you'], idle: ['💤', 'idle'],
  done: ['✅', 'finished'], error: ['❌', 'failed'], stopped: ['⏹', 'stopped']
};
const KEYS = {
  enter: '\r', esc: '\x1b', tab: '\t', up: '\x1b[A', down: '\x1b[B', left: '\x1b[D', right: '\x1b[C', ctrlc: '\x03', y: 'y', n: 'n', 1: '1', 2: '2', 3: '3'
};
const COMMANDS = [
  ['sessions', 'Your terminal sessions'],
  ['new', '<shell|claude|codex|agy> <name> [folder] [@computer]'],
  ['use', '<name> write to this session; /use off stops'],
  ['screen', 'Live screen with keys'],
  ['get', '<file> copy a file from the session folder'],
  ['end', 'Stop the session'],
  ['resume', '<name> continue a stopped session'],
  ['unlock', '<code> open terminal control'],
  ['lock', 'Close terminal control']
];
const CONFIRMING_KEYS = new Set(['enter', 'y', 'n', '1', '2', '3']);
const MAX_CLOSED_TOPICS = 200;
const NAMES = new Set(COMMANDS.map(([name]) => name));
const SCREEN_LINES = 32;
const SCREEN_CHARS = 3300;
const ANSWER_CHARS = 7000;
const LIVE_MS = 2 * 60 * 1000;
const EDIT_MS = Number(process.env.A2A_TELEGRAM_EDIT_MS) || 2500;
const TOPIC_RETRY_MS = 10 * 60 * 1000;
const LATE_SECONDS = 120;
const MAX_SEND_BYTES = 50 * 1024 * 1024;
const MAX_RECEIVE_BYTES = 20 * 1024 * 1024;

function create({ call, upload, download, send, sendPlain, escapeHtml, oneLine, config, ErrorType }) {
  let state = readState();
  let topicsOffUntil = 0;
  let known = new Map();
  let primed = false;
  const live = new Map();
  const creating = new Map();

  function readState() {
    try {
      const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8'));
      return { topics: saved.topics || {}, active: saved.active || {}, closed: Array.isArray(saved.closed) ? saved.closed : [] };
    } catch (err) {
      return { topics: {}, active: {}, closed: [] };
    }
  }

  function saveState() {
    try {
      const temp = `${STATE_FILE}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(state), { mode: 0o600 });
      replaceFile(temp, STATE_FILE);
    } catch (err) {}
  }

  const isOn = (cfg = config()) => Boolean(cfg.terminals && lock.configured());
  const request = (method, params = {}) => client.request(method, { ...params, source: 'telegram' });
  const listAll = async () => (await request('list')).sessions;
  const topicOf = (id) => state.topics[id];
  const threadOf = (message) => (message.is_topic_message ? message.message_thread_id : undefined);
  const label = (session) => `${STATES[session.state][0]} <b>${escapeHtml(session.name)}</b>`;

  function line(session) {
    const where = session.host ? ` on ${escapeHtml(session.host)}` : '';
    return `${label(session)} · ${escapeHtml(session.kind)}${where} · ${STATES[session.state][1]}`;
  }

  async function prepare(cfg, bot, signal) {
    if (!isOn(cfg)) return;
    topicsOffUntil = 0;
    if (Number(cfg.chatId) > 0 && !bot.has_topics_enabled) {
      await call('setMySettings', { has_topics_enabled: true }, { signal }).catch(() => {});
    }
  }

  function ensureTopic(session) {
    if (topicOf(session.id)) return Promise.resolve(topicOf(session.id));
    if (Date.now() < topicsOffUntil) return Promise.resolve(undefined);
    if (!creating.has(session.id)) {
      creating.set(session.id, call('createForumTopic', { chat_id: config().chatId, name: `${session.name} · ${session.kind}`.slice(0, 128) }).then((topic) => {
        state.topics[session.id] = topic.message_thread_id;
        saveState();
        return topic.message_thread_id;
      }, () => {
        topicsOffUntil = Date.now() + TOPIC_RETRY_MS;
        return undefined;
      }).finally(() => creating.delete(session.id)));
    }
    return creating.get(session.id);
  }

  function forgetTopic(id) {
    state.closed = [...state.closed, state.topics[id]].slice(-MAX_CLOSED_TOPICS);
    delete state.topics[id];
    saveState();
  }

  async function sendTo(session, html, options = {}) {
    const threadId = topicOf(session.id);
    try {
      return await send(html, { ...options, threadId });
    } catch (err) {
      if (!threadId || !/thread not found|TOPIC_(DELETED|CLOSED|ID_INVALID)/i.test(err.message)) throw err;
      forgetTopic(session.id);
      return send(`${label(session)}\n${html}`, options);
    }
  }

  async function chosen(message, name) {
    const sessions = await listAll();
    const thread = threadOf(message);
    if (name) {
      const wanted = name.toLowerCase();
      const matches = sessions.filter((s) => s.id === wanted || s.name.toLowerCase() === wanted);
      const open = matches.filter((s) => s.state !== 'stopped');
      if (open.length > 1) throw new ErrorType(`More than one open session is called "${oneLine(name, 60)}". Use an id instead: ${open.map((s) => s.id).join(', ')}`, 409);
      const found = open[0] || matches[0];
      if (!found) throw new ErrorType(`There is no session "${oneLine(name, 60)}". /sessions lists them.`, 404);
      return found;
    }
    const id = thread ? Object.keys(state.topics).find((key) => state.topics[key] === thread) : state.active[message.from.id];
    return sessions.find((s) => s.id === id) || null;
  }

  async function needSession(message, name) {
    const session = await chosen(message, name);
    if (!session) throw new ErrorType('Choose a session first: open its topic, or send /use and its name.', 400);
    return session;
  }

  function requireUnlocked(user) {
    if (!lock.isUnlocked(user, { touch: true })) throw new ErrorType('🔒 Terminal control is locked. Send /unlock and the 6-digit code from your authenticator app.', 403);
  }

  function keyboard(session) {
    const key = (text, name) => ({ text, callback_data: `sk:${session.id}:${name}` });
    return [
      [key('⏎ Enter', 'enter'), key('Esc', 'esc'), key('⌃C', 'ctrlc')],
      [key('↑', 'up'), key('↓', 'down'), key('Tab', 'tab')],
      [key('1', '1'), key('2', '2'), key('3', '3'), key('y', 'y'), key('n', 'n')],
      [{ text: '🔄 Refresh', callback_data: `ss:${session.id}` }, { text: '⏹ Stop', callback_data: `sx:${session.id}` }]
    ];
  }

  async function screenHtml(id) {
    const { session, text, question } = await request('read', { id, lines: SCREEN_LINES });
    const clean = hideSecrets(text).slice(-SCREEN_CHARS);
    let body = escapeHtml(clean);
    while (body.length > 3900) body = escapeHtml(clean.slice(clean.length - Math.floor((clean.length * 3800) / body.length)));
    return { session, html: `${line(session)}${session.message && session.state === 'blocked' ? `\n${escapeHtml(hideSecrets(session.message))}` : ''}\n<pre>${body || '(empty screen)'}</pre>`, question, end: text.split('\n').filter((row) => row.trim()).slice(-2).join('\n') };
  }

  async function edit(entry) {
    const { session, html, end } = await screenHtml(entry.id);
    entry.end = end;
    if (html === entry.html) return;
    entry.html = html;
    await call('editMessageText', {
      chat_id: config().chatId, message_id: entry.messageId, text: html, parse_mode: 'HTML', reply_markup: { inline_keyboard: session.state === 'stopped' ? [] : keyboard(session) }
    }).catch((err) => {
      if (!/not modified/i.test(err.message)) throw err;
    });
  }

  function endLive(id) {
    const entry = live.get(id);
    if (!entry) return;
    live.delete(id);
    clearTimeout(entry.timer);
    clearTimeout(entry.stopTimer);
    entry.connection.close();
  }

  function schedule(entry, delay) {
    if (entry.timer || live.get(entry.id) !== entry) return;
    entry.timer = setTimeout(async () => {
      entry.timer = null;
      if (!lock.isUnlocked(entry.user)) {
        endLive(entry.id);
        return;
      }
      await edit(entry).catch(() => endLive(entry.id));
    }, delay);
  }

  async function showScreen(session, user) {
    const { html, end } = await screenHtml(session.id);
    const sent = await sendTo(session, html, { buttons: session.state === 'stopped' ? undefined : keyboard(session) });
    if (session.state === 'stopped') return;
    await follow({ id: session.id, messageId: sent.message_id, html, end, user });
  }

  function keepLive(entry) {
    clearTimeout(entry.stopTimer);
    entry.stopTimer = setTimeout(() => endLive(entry.id), LIVE_MS);
  }

  async function follow(shown) {
    const { id } = shown;
    endLive(id);
    const connection = await client.connect({ start: false });
    if (!connection) return;
    const entry = { ...shown, connection, timer: null };
    live.set(id, entry);
    keepLive(entry);
    connection.on('data', () => schedule(entry, EDIT_MS));
    connection.on('end', () => schedule(entry, 0));
    connection.on('close', () => endLive(id));
    await connection.request('attach', { id });
  }

  function parseNew(args) {
    const [kind, name, ...rest] = args.split(/\s+/).filter(Boolean);
    if (!KINDS.includes(kind) || !name) throw new ErrorType('Send /new, a type and a name, for example <code>/new claude api ~/code/api</code>. Types: shell, claude, codex, agy.', 400);
    const input = { kind, name };
    const folder = [];
    for (const word of rest) {
      if (word.startsWith('@')) input.host = word.slice(1);
      else if (word.startsWith('account=')) input.account = word.slice(8);
      else if (AUTONOMY.includes(word)) input.autonomy = word;
      else folder.push(word);
    }
    input.workspace = folder.join(' ') || (input.host ? '~' : config().workspace || os.homedir());
    return input;
  }

  function insideFolder(session, wanted) {
    if (session.host) throw new ErrorType('Files can only be copied from and to sessions on this computer.', 400);
    const root = fs.realpathSync(session.workspace);
    let file;
    try {
      file = fs.realpathSync(path.resolve(root, wanted));
    } catch (err) {
      throw new ErrorType('This file does not exist in the session folder.', 404);
    }
    if (!file.startsWith(root + path.sep)) throw new ErrorType('This file is outside the session folder.', 403);
    return file;
  }

  async function sendFile(session, wanted) {
    const file = insideFolder(session, wanted);
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw new ErrorType('This is a folder, not a file.', 400);
    if (stat.size > MAX_SEND_BYTES) throw new ErrorType('This file is larger than 50 MB, which Telegram does not accept from a bot.', 413);
    await upload('sendDocument', { chat_id: config().chatId, message_thread_id: topicOf(session.id) }, { field: 'document', name: path.basename(file), data: fs.readFileSync(file) });
  }

  function freeName(folder, name) {
    const clean = path.basename(String(name || 'file')).replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_').replace(/^\.+/, '').slice(-120) || 'file';
    const ext = path.extname(clean);
    const stem = clean.slice(0, clean.length - ext.length);
    for (let i = 0; i < 1000; i++) {
      const candidate = path.join(folder, i ? `${stem}-${i}${ext}` : clean);
      if (!fs.existsSync(candidate)) return candidate;
    }
    throw new ErrorType('Too many files with this name.', 409);
  }

  async function receiveFile(session, message) {
    if (session.host) throw new ErrorType('Files can only be copied from and to sessions on this computer.', 400);
    const photo = message.photo && message.photo[message.photo.length - 1];
    const source = message.document || photo;
    if (source.file_size > MAX_RECEIVE_BYTES) throw new ErrorType('This file is larger than 20 MB, which bots cannot download.', 413);
    const info = await call('getFile', { file_id: source.file_id });
    const data = await download(info.file_path, MAX_RECEIVE_BYTES);
    const file = freeName(session.workspace, message.document ? message.document.file_name : `photo-${message.message_id}.jpg`);
    fs.writeFileSync(file, data, { flag: 'wx', mode: 0o600 });
    if (message.caption && session.state !== 'stopped') {
      await request('send', { id: session.id, text: session.kind === 'shell' ? message.caption : `${message.caption}\n\nFile: ${file}` });
      return sendTo(session, `📎 Saved as <code>${escapeHtml(path.basename(file))}</code> and sent your text.`);
    }
    return sendTo(session, `📎 Saved as <code>${escapeHtml(path.basename(file))}</code> in the session folder.`);
  }

  async function runCommand(command, args, message) {
    const user = message.from.id;
    if (command === 'unlock') {
      call('deleteMessage', { chat_id: message.chat.id, message_id: message.message_id }).catch(() => {});
      const { minutes } = lock.unlock(user, args);
      return send(`🔓 Terminal control is open. It locks again after ${minutes} minutes without use, or with /lock.`);
    }
    if (command === 'lock') {
      lock.lock(user);
      for (const id of [...live.keys()]) if (live.get(id).user === user) endLive(id);
      return send('🔒 Terminal control is locked.');
    }
    if (command === 'sessions') {
      const sessions = (await listAll()).filter((s) => s.state !== 'stopped' || Date.now() - Date.parse(s.stoppedAt) < 24 * 60 * 60 * 1000).slice(0, 30);
      if (!sessions.length) return send('No sessions yet. Start one with <code>/new claude api ~/code/api</code>.');
      return send(['<b>Sessions</b>', ...sessions.map(line)].join('\n'));
    }
    requireUnlocked(user);
    if (command === 'new') {
      const { session } = await request('create', parseNew(args));
      const threadId = await ensureTopic(session);
      if (!threadId) state.active[user] = session.id;
      saveState();
      const how = threadId ? 'Write here to talk to it.' : 'Your messages now go to it. /use off stops that.';
      return sendTo(session, `🟢 <b>${escapeHtml(session.name)}</b> started in <code>${escapeHtml(session.workspace)}</code>${session.host ? ` on ${escapeHtml(session.host)}` : ''}.\n${how} /screen shows its terminal.`);
    }
    if (command === 'use') {
      if (!args || args.toLowerCase() === 'off') {
        delete state.active[user];
        saveState();
        return send('Your messages go to your team leader again.');
      }
      const session = await needSession(message, args);
      state.active[user] = session.id;
      saveState();
      return send(`Your messages now go to <b>${escapeHtml(session.name)}</b>. /use off stops that.`);
    }
    const session = await needSession(message, command === 'get' ? '' : args);
    if (command === 'screen') return showScreen(session, user);
    if (command === 'get') {
      if (!args) throw new ErrorType('Send /get and a file name, for example <code>/get report.pdf</code>.', 400);
      return sendFile(session, args);
    }
    if (command === 'end') {
      await request('stop', { id: session.id });
      return sendTo(session, `⏹ Stopped <b>${escapeHtml(session.name)}</b>.`);
    }
    await request('resume', { id: session.id });
    await ensureTopic(session);
    return sendTo(session, `🟢 <b>${escapeHtml(session.name)}</b> continues.`);
  }

  async function handleMessage(message, cfg) {
    if (!isOn(cfg)) return false;
    const text = String(message.text || '').trim();
    const command = text.match(/^\/([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i);
    if (command && !NAMES.has(command[1].toLowerCase())) return false;
    if (command) {
      await runCommand(command[1].toLowerCase(), (command[2] || '').trim(), message);
      return true;
    }
    const thread = threadOf(message);
    if (thread && state.closed.includes(thread)) throw new ErrorType('The session of this topic does not exist anymore, so your message was not sent. /sessions lists the others.', 404);
    if (thread ? !Object.values(state.topics).includes(thread) : !state.active[message.from.id]) return false;
    const isFile = Boolean(message.document || (message.photo && message.photo.length));
    if (!text && !isFile) return false;
    requireUnlocked(message.from.id);
    if (Date.now() / 1000 - message.date > LATE_SECONDS) throw new ErrorType('This message arrived late, so it was not sent to the session. Send it again if you still want it.', 409);
    const session = await chosen(message);
    if (!session) {
      if (!thread) delete state.active[message.from.id];
      saveState();
      throw new ErrorType('This session does not exist anymore. /sessions lists the others.', 404);
    }
    if (isFile) {
      await receiveFile(session, message);
      return true;
    }
    if (session.state === 'stopped') throw new ErrorType(`${session.name} is stopped. /resume continues it.`, 409);
    try {
      await request('send', { id: session.id, text });
    } catch (err) {
      if (err.code === 409) await showScreen(session, message.from.id);
      throw err;
    }
    if (session.kind === 'shell') await showScreenSoon(session, message.from.id);
    return true;
  }

  async function showScreenSoon(session, user) {
    if (live.has(session.id)) return;
    await new Promise((resolve) => setTimeout(resolve, 700));
    await showScreen(session, user);
  }

  const handlesButton = (action) => ['sk', 'ss', 'sx', 'sz'].includes(action);

  async function hasNewQuestion(entry) {
    const { session, html, end, question } = await screenHtml(entry.id);
    return session.kind === 'shell' ? end !== entry.end : question && html !== entry.html;
  }

  async function refresh(id, query) {
    const entry = { id, messageId: query.message.message_id, html: '', user: query.from.id };
    await edit(entry);
    return follow(entry);
  }

  async function handleButton(action, value, query, answer) {
    if (!isOn()) return answer('Terminal control is off');
    if (!lock.isUnlocked(query.from.id, { touch: true })) return answer('Locked. Send /unlock and your code.');
    const [id, key] = value.split(':');
    if (action === 'sk') {
      if (!KEYS[key]) return answer('Unknown key');
      const entry = live.get(id);
      if (!entry || entry.messageId !== query.message.message_id) {
        await answer('This screen was old, so no key was pressed. Look at it again, then press.');
        return refresh(id, query);
      }
      if (CONFIRMING_KEYS.has(key) && await hasNewQuestion(entry)) {
        await answer('The screen has changed, so no key was pressed. Look at it again, then press.');
        keepLive(entry);
        return edit(entry);
      }
      await request('input', { id, data: KEYS[key] });
      await answer();
      keepLive(entry);
      return schedule(entry, 500);
    }
    if (action === 'ss') {
      await answer();
      return refresh(id, query);
    }
    if (action === 'sx') {
      await answer();
      const { session } = await request('read', { id, lines: 1 });
      return sendTo(session, `Stop <b>${escapeHtml(session.name)}</b>?`, { buttons: [[{ text: '⏹ Yes, stop it', callback_data: `sz:${id}` }]] });
    }
    await answer('Stopping');
    return request('stop', { id });
  }

  async function announce(session) {
    await ensureTopic(session);
    const open = lock.anyUnlocked();
    const head = session.message && session.state === 'blocked' && open ? `${line(session)}\n${escapeHtml(hideSecrets(session.message))}` : line(session);
    const buttons = session.state === 'stopped' ? undefined : [[{ text: '📺 Screen', callback_data: `ss:${session.id}` }]];
    if (session.state !== 'done' || !open || session.estimated) {
      await sendTo(session, `${head}${open ? '' : '\n/unlock shows more.'}`, { buttons });
      return;
    }
    const { answer } = await request('read', { id: session.id, lines: 1 });
    await sendTo(session, head, answer ? {} : { buttons });
    if (answer && lock.anyUnlocked()) await sendPlain(hideSecrets(answer).slice(0, ANSWER_CHARS), { buttons, threadId: topicOf(session.id) });
  }

  function changed(sessions) {
    const before = known;
    known = new Map(sessions.map((s) => [s.id, s.state]));
    if (!primed) {
      primed = true;
      return;
    }
    const cfg = config();
    if (!isOn(cfg) || !cfg.notifySessions) return;
    for (const session of sessions) {
      const previous = before.get(session.id);
      if (previous === session.state || !previous) continue;
      const finished = ['done', 'error'].includes(session.state);
      const ended = session.state === 'stopped' && session.message !== 'Stopped by you';
      if (finished || ended || session.state === 'blocked') announce(session).catch(() => {});
    }
    const ids = new Set(sessions.map((s) => s.id));
    const gone = Object.keys(state.topics).filter((id) => !ids.has(id));
    if (sessions.length) for (const id of gone) forgetTopic(id);
  }

  function stopAll() {
    for (const id of [...live.keys()]) endLive(id);
  }

  return { COMMANDS, isOn, prepare, handleMessage, handlesButton, handleButton, changed, stopAll };
}

module.exports = { create, COMMANDS };
