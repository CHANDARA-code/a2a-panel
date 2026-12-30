const fs = require('fs');
const path = require('path');
const security = require('./security');
const client = require('./session-client');
const remoteLock = require('./remote-lock');
const { support } = require('./session-terminal');

const ROUTE = /^\/api\/sessions(?:\/(s_[a-z0-9]{6,24})(?:\/(send|input|resize|seen|stop|resume|mode|stream))?)?$/;
const NOTES = /^\/api\/session-notes(?:\/(n_[a-f0-9]{16}))?$/;
const HOSTS = '/api/session-hosts';
const LOCK = /^\/api\/remote-lock(?:\/(setup|confirm|lock))?$/;
const MAX_BACKLOG = 8 * 1024 * 1024;
const PING_MS = 25000;
const RETRY_MS = [500, 1000, 2000, 5000];

const listeners = new Set();
let current = [];
let watching = null;
let retries = 0;
let folderWatcher = null;

const handles = (pathname) => pathname === HOSTS || LOCK.test(pathname) || ROUTE.test(pathname) || NOTES.test(pathname);
const latest = () => current;

function onChange(listener) {
  listeners.add(listener);
}

function publish(sessions) {
  current = sessions;
  for (const listener of listeners) listener(sessions);
}

function hasSaved() {
  try {
    return JSON.parse(fs.readFileSync(path.join(client.SESSIONS_DIR, 'sessions.json'), 'utf-8')).length > 0;
  } catch (err) {
    return false;
  }
}

async function follow() {
  const connection = await client.connect({ start: support().supported && hasSaved() });
  if (!connection) return null;
  connection.on('sessions', (event) => publish(event.sessions));
  connection.on('close', () => {
    watching = null;
    const delay = RETRY_MS[Math.min(retries++, RETRY_MS.length - 1)];
    setTimeout(watch, delay).unref();
  });
  publish((await connection.request('subscribe')).sessions);
  retries = 0;
  return connection;
}

function waitForHost() {
  if (folderWatcher || !support().supported) return;
  try {
    fs.mkdirSync(client.SESSIONS_DIR, { recursive: true, mode: 0o700 });
    const check = () => {
      if (!folderWatcher || !hasSaved()) return;
      folderWatcher.close();
      folderWatcher = null;
      watch();
    };
    folderWatcher = fs.watch(client.SESSIONS_DIR, { persistent: false }, check);
    folderWatcher.on('error', () => {
      folderWatcher = null;
    });
    check();
  } catch (err) {
    folderWatcher = null;
  }
}

function watch() {
  if (!watching) {
    watching = follow().then((connection) => {
      if (!connection) {
        watching = null;
        waitForHost();
      }
      return connection;
    }, (err) => {
      watching = null;
      console.warn(`[A2A Sessions] ${err.message}`);
      return null;
    });
  }
  return watching;
}

async function ask(method, params) {
  const result = await client.request(method, params);
  await watch();
  return result;
}

async function stream(req, res, id) {
  const connection = await client.connect({ start: true });
  let ping = null;
  const close = () => {
    clearInterval(ping);
    connection.close();
    if (!res.writableEnded) res.end();
  };
  const write = (event, data) => {
    if (res.destroyed || res.writableEnded) return;
    if (res.writableLength > MAX_BACKLOG) {
      res.destroy();
      return;
    }
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  let snapshot = null;
  const early = [];
  connection.on('data', (event) => (snapshot ? write('data', { data: event.data }) : early.push(event.data)));
  connection.on('resize', (event) => write('resize', { cols: event.cols, rows: event.rows }));
  connection.on('end', () => {
    write('end', {});
    close();
  });
  connection.on('close', close);
  res.on('close', close);
  let attached;
  try {
    attached = await connection.request('attach', { id });
  } catch (err) {
    connection.close();
    throw err;
  }
  req.setTimeout(0);
  res.setTimeout(0);
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', Connection: 'keep-alive', 'X-Content-Type-Options': 'nosniff' });
  snapshot = attached;
  write('snapshot', { data: attached.data, cols: attached.cols, rows: attached.rows });
  for (const data of early) write('data', { data });
  if (!attached.live) {
    write('end', {});
    close();
    return;
  }
  ping = setInterval(() => res.write(': ping\n\n'), PING_MS);
}

async function lockRoute(req, res, action, { sendJson, readJson }) {
  const reconfigure = () => require('./telegram').reconfigure();
  if (req.method === 'GET' && !action) return sendJson(res, 200, remoteLock.status());
  if (req.method === 'POST' && action === 'setup') return sendJson(res, 200, remoteLock.setup());
  if (req.method === 'POST' && action === 'confirm') {
    const result = remoteLock.confirm((await readJson(req)).code);
    reconfigure();
    return sendJson(res, 200, result);
  }
  if (req.method === 'POST' && action === 'lock') {
    remoteLock.lock();
    return sendJson(res, 200, remoteLock.status());
  }
  if (req.method === 'DELETE' && !action) {
    const result = remoteLock.remove();
    reconfigure();
    return sendJson(res, 200, result);
  }
  return sendJson(res, 405, { error: 'Method not allowed' });
}

async function route(req, res, pathname, { sendJson, readJson }) {
  const { method } = req;
  const lock = pathname.match(LOCK);
  if (lock) return lockRoute(req, res, lock[1], { sendJson, readJson });
  const notes = pathname.match(NOTES);
  if (notes) {
    if (method === 'GET' && !notes[1]) return sendJson(res, 200, await client.request('notes', { workspace: new URL(req.url, 'http://localhost').searchParams.get('workspace') }));
    if (method === 'POST' && !notes[1]) {
      const { workspace, text } = await readJson(req);
      return sendJson(res, 201, await client.request('addNote', { workspace, text }));
    }
    if (method === 'DELETE' && notes[1]) return sendJson(res, 200, await client.request('removeNote', { id: notes[1] }));
    return sendJson(res, 405, { error: 'Method not allowed' });
  }
  if (pathname === HOSTS) {
    if (method === 'PUT') return sendJson(res, 200, await ask('setHosts', { hosts: (await readJson(req)).hosts }));
    return sendJson(res, 405, { error: 'Method not allowed' });
  }
  const [, id, action] = pathname.match(ROUTE);
  if (!id) {
    if (method === 'GET') {
      const available = support();
      if (!available.supported) return sendJson(res, 200, { ...available, sessions: [], hosts: [] });
      return sendJson(res, 200, await ask('list'));
    }
    if (method === 'POST') {
      const { name, kind, account, workspace, host, goal, autonomy, effort, model, prompt } = await readJson(req);
      return sendJson(res, 201, await ask('create', { name, kind, account, workspace, host, goal, autonomy, effort, model, prompt, source: 'panel' }));
    }
    return sendJson(res, 405, { error: 'Method not allowed' });
  }
  if (method === 'GET' && action === 'stream') return stream(req, res, id);
  if (method === 'PATCH' && !action) {
    const { name, goal, allowAgentInput } = await readJson(req);
    return sendJson(res, 200, await ask('update', { id, name, goal, allowAgentInput, source: 'panel' }));
  }
  if (method === 'DELETE' && !action) return sendJson(res, 200, await ask('remove', { id }));
  if (method === 'POST' && action && action !== 'stream') {
    const { text, data, cols, rows, autonomy, effort } = await readJson(req);
    return sendJson(res, 200, await ask(action, { id, text, data, cols, rows, autonomy, effort, source: 'panel' }));
  }
  return sendJson(res, 405, { error: 'Method not allowed' });
}

async function handle(req, res, pathname, { token, sendJson, readJson }) {
  if (!security.isSameOrigin(req) || !security.isValidToken(req, token)) {
    sendJson(res, 401, { error: 'Sessions need the panel token for every request' });
    return;
  }
  try {
    await route(req, res, pathname, { sendJson, readJson });
  } catch (err) {
    if (res.headersSent) {
      res.end();
      return;
    }
    const badBody = err.message === 'Payload too large' || err.message === 'Invalid JSON';
    sendJson(res, badBody ? 400 : Number.isInteger(err.code) ? err.code : 500, { error: err.message });
  }
}

module.exports = { handles, handle, watch, latest, onChange };
