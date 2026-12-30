const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { PACKAGE_ROOT } = require('./config');
const auth = require('./miniapp-auth');
const approvals = require('./approvals');

const DIST_DIR = process.env.A2A_MINIAPP_DIST || path.join(PACKAGE_ROOT, 'panel', 'dist', 'miniapp');
const HOST = '127.0.0.1';
const HOLD_MS = Number(process.env.A2A_MINIAPP_HOLD_MS) || 25000;
const SETTLE_MS = 150;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_IN_FLIGHT = 64;
const MAX_WAITING = 32;
const MAX_PER_SESSION = 6;
const MINUTE_MS = 60000;
const REQUESTS_PER_MINUTE = 120;
const UPDATES_PER_MINUTE = 240;
const SIGN_INS_PER_MINUTE = 10;
const MAX_COUNTERS = 5000;
const MAX_SENT_MESSAGES = 500;
const CLIENT_ID_PATTERN = /^[\w-]{8,64}$/;
const UPDATE_PATHS = /^\/api\/(?:state|tasks\/[\w-]+|sessions\/\w+\/screen|conversations(?:\/\w+\/[\w-]+)?)$/;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2'
};

const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Robots-Tag': 'noindex, nofollow'
};

const PAGE_HEADERS = {
  ...BASE_HEADERS,
  'Content-Security-Policy': "default-src 'none'; script-src 'self' https://telegram.org; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors https://web.telegram.org; base-uri 'none'; form-action 'none'",
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cache-Control': 'no-store'
};

class GatewayError extends Error {
  constructor(message, status, code, headers = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

const notFound = () => new GatewayError('Not found.', 404, 'unknown');
const busy = () => new GatewayError('Too many requests at the same time. Try again in a moment.', 503, 'busy', { 'Retry-After': '2' });

function createCounter(limit) {
  const counts = new Map();
  return (key) => {
    const now = Date.now();
    if (counts.size > MAX_COUNTERS) for (const [name, entry] of counts) if (now - entry.since > MINUTE_MS) counts.delete(name);
    let entry = counts.get(key);
    if (!entry || now - entry.since > MINUTE_MS) {
      entry = { since: now, count: 0 };
      counts.set(key, entry);
    }
    entry.count++;
    if (entry.count > limit) {
      const seconds = Math.max(1, Math.ceil((entry.since + MINUTE_MS - now) / 1000));
      throw new GatewayError(`Too many requests. Try again in ${seconds} seconds.`, 429, 'too-many', { 'Retry-After': String(seconds) });
    }
  };
}

function create({ source, instance, publicHost }) {
  const countRequest = createCounter(REQUESTS_PER_MINUTE);
  const countUpdate = createCounter(UPDATES_PER_MINUTE);
  const countSignIn = createCounter(SIGN_INS_PER_MINUTE);
  const perSession = new Map();
  const waiting = new Map();
  const due = new Set();
  const sentMessages = new Map();
  let inFlight = 0;
  let settleTimer = null;
  let server = null;
  let port = 0;

  function send(res, status, body, headers = {}) {
    if (res.headersSent || res.destroyed) return;
    const payload = body === null ? '' : JSON.stringify(body);
    res.writeHead(status, {
      ...BASE_HEADERS,
      'Cache-Control': 'no-store',
      ...(body === null ? {} : { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(payload) }),
      ...headers
    });
    res.end(payload);
  }

  function readJson(req) {
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) throw new GatewayError('Send JSON.', 415, 'invalid');
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          reject(new GatewayError('This is too long.', 413, 'invalid', { Connection: 'close' }));
          req.pause();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}');
          if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
          resolve(body);
        } catch (err) {
          reject(new GatewayError('This is not valid JSON.', 400, 'invalid'));
        }
      });
      req.on('error', reject);
    });
  }

  function readAddress(req) {
    try {
      return new URL(req.url, 'http://gateway');
    } catch (err) {
      throw notFound();
    }
  }

  function checkOrigin(req) {
    const host = String(req.headers.host || '').toLowerCase();
    const local = host === `127.0.0.1:${port}` || host === `localhost:${port}`;
    if (!local && host !== publicHost()) throw new GatewayError('Forbidden host.', 403, 'not-allowed');
    const { origin } = req.headers;
    if (origin && origin.toLowerCase() !== `${local ? 'http' : 'https'}://${host}`) throw new GatewayError('Requests from other pages are not allowed.', 403, 'not-allowed');
  }

  function serveFile(req, res, pathname) {
    const name = pathname === '/' ? 'index.html' : pathname.slice(1);
    if (name !== 'index.html' && !/^assets\/[\w.-]+$/.test(name)) throw notFound();
    const type = MIME_TYPES[path.extname(name)];
    const file = path.join(DIST_DIR, name);
    if (!type || name.includes('..') || !fs.existsSync(file)) {
      if (name === 'index.html') throw new GatewayError('The mini app is not built. Run: npm run build:panel', 503, 'busy');
      throw notFound();
    }
    const data = fs.readFileSync(file);
    const headers = name === 'index.html' ? PAGE_HEADERS : { ...BASE_HEADERS, 'Cache-Control': 'public, max-age=31536000, immutable' };
    res.writeHead(200, { ...headers, 'Content-Type': type, 'Content-Length': data.length });
    res.end(req.method === 'HEAD' ? undefined : data);
  }

  function withRevision(body) {
    const revision = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 24);
    return { revision, ...body };
  }

  async function check(waiter) {
    if (waiter.over) return;
    if (waiter.checking) {
      waiter.again = true;
      return;
    }
    waiter.checking = true;
    try {
      do {
        waiter.again = false;
        const body = withRevision(await waiter.read());
        if (body.revision !== waiter.after) waiter.end(200, body);
      } while (waiter.again && !waiter.over);
    } catch (err) {
      waiter.fail(err);
    }
    waiter.checking = false;
  }

  function answerWaiting() {
    settleTimer = null;
    const topics = new Set(due);
    due.clear();
    for (const waiter of [...waiting.values()]) if (topics.has('all') || topics.has(waiter.topic)) check(waiter);
  }

  function changed(topic = 'all') {
    if (!waiting.size) return;
    due.add(topic);
    if (!settleTimer) settleTimer = setTimeout(answerWaiting, SETTLE_MS);
  }

  async function answerWhenNew(res, session, after, { topic, read, follow }) {
    const current = withRevision(await read());
    if (after !== current.revision) return send(res, 200, current);
    if (res.destroyed) return undefined;
    const key = `${session.key}:${topic}`;
    if (waiting.has(key)) waiting.get(key).end(204, null);
    if (waiting.size >= MAX_WAITING) throw busy();
    return new Promise((resolve, reject) => {
      const waiter = { topic, after, read, over: false, stop: () => {} };
      const leave = (settle) => {
        if (waiter.over) return;
        waiter.over = true;
        clearTimeout(waiter.timer);
        if (waiting.get(key) === waiter) waiting.delete(key);
        waiter.stop();
        settle();
      };
      waiter.end = (status, body) => leave(() => {
        send(res, status, body);
        resolve();
      });
      waiter.fail = (err) => leave(() => reject(err));
      waiter.timer = setTimeout(() => waiter.end(204, null), HOLD_MS);
      res.on('close', () => waiter.end(204, null));
      waiting.set(key, waiter);
      if (!follow) return;
      follow(() => {
        clearTimeout(waiter.outputTimer);
        waiter.outputTimer = setTimeout(() => check(waiter), SETTLE_MS);
      }).then((stop) => {
        if (waiter.over) return void stop();
        waiter.stop = stop;
        check(waiter);
      }, waiter.fail);
    });
  }

  function sendMessage({ text, clientId }, user) {
    if (clientId !== undefined && (typeof clientId !== 'string' || !CLIENT_ID_PATTERN.test(clientId))) throw new GatewayError('clientId must be 8 to 64 letters, digits, "-" or "_".', 400, 'invalid');
    const key = `${user.id}:${clientId}`;
    if (clientId && sentMessages.has(key)) return sentMessages.get(key);
    const answer = source.message(text, user);
    if (clientId) sentMessages.set(key, answer);
    if (sentMessages.size > MAX_SENT_MESSAGES) sentMessages.delete(sentMessages.keys().next().value);
    return answer;
  }

  async function handleApi(req, res, url, session) {
    const { method } = req;
    const { pathname } = url;
    const { user } = session;
    const context = { via: 'mini-app', userId: user.id };
    const after = url.searchParams.get('after');

    if (method === 'GET' && pathname === '/api/state') return answerWhenNew(res, session, after, { topic: 'state', read: () => source.state(user) });
    if (method === 'GET' && pathname === '/api/options') return send(res, 200, source.options());
    if (method === 'GET' && pathname === '/api/usage') return send(res, 200, source.usage());
    if (method === 'DELETE' && pathname === '/api/session') {
      auth.signOut(session.key);
      return send(res, 204, null);
    }

    const task = method === 'GET' && pathname.match(/^\/api\/tasks\/(a2a_[\w-]{1,64})$/);
    if (task) return answerWhenNew(res, session, after, { topic: 'task', read: () => ({ task: source.task(task[1]) }) });
    const screen = method === 'GET' && pathname.match(/^\/api\/sessions\/(s_[a-z0-9]{6,24})\/screen$/);
    if (screen) return answerWhenNew(res, session, after, { topic: 'screen', read: () => source.screen(screen[1], context, { touch: after === null }), follow: (onOutput) => source.followScreen(screen[1], onOutput) });

    const renamed = method === 'PATCH' && pathname.match(/^\/api\/sessions\/(s_[a-z0-9]{6,24})$/);
    if (renamed) return send(res, 200, await source.renameSession(renamed[1], (await readJson(req)).name, context));
    if (method === 'GET' && pathname === '/api/conversations') return answerWhenNew(res, session, after, { topic: 'conversations', read: () => source.conversations(context, { touch: after === null }), follow: source.followConversations });
    const talk = method === 'GET' && pathname.match(/^\/api\/conversations\/(claude|codex|agy)\/([\w-]{8,64})$/);
    if (talk) return answerWhenNew(res, session, after, { topic: 'conversation', read: () => source.conversation(talk[1], talk[2], context, { touch: after === null }), follow: (onChange) => source.followConversation(talk[1], talk[2], onChange) });

    const named = method === 'PATCH' && pathname.match(/^\/api\/conversations\/(claude|codex|agy)\/([\w-]{8,64})$/);
    if (named) return send(res, 200, source.renameConversation(named[1], named[2], (await readJson(req)).name, context));

    if (method === 'POST' && pathname === '/api/requests') {
      const { kind, params, clientId } = await readJson(req);
      if (!source.requestKinds.includes(kind)) throw new GatewayError('Unknown kind of request.', 400, 'invalid');
      if (typeof clientId !== 'string') throw new GatewayError('clientId is missing.', 400, 'invalid');
      const { approval, created } = await approvals.create({ kind, params, clientId, source: 'mini-app', requestedBy: user.name, requesterId: user.id }, context);
      return send(res, created ? 201 : 200, { approval });
    }
    const decision = method === 'POST' && pathname.match(/^\/api\/approvals\/(ap_[a-f0-9]{16})\/decision$/);
    if (decision) {
      const body = await readJson(req);
      return send(res, 200, { approval: await approvals.decide(decision[1], { decision: body.decision, fingerprint: body.fingerprint, by: user.name, byId: user.id, via: 'mini-app' }) });
    }
    if (method === 'POST' && pathname === '/api/messages') return send(res, 202, sendMessage(await readJson(req), user));
    if (method === 'POST' && pathname === '/api/unlock') return send(res, 200, source.unlock((await readJson(req)).code, user));
    if (method === 'POST' && pathname === '/api/lock') {
      source.lock(user);
      return send(res, 204, null);
    }
    throw notFound();
  }

  async function handle(req, res) {
    checkOrigin(req);
    const url = readAddress(req);
    const { pathname } = url;
    const reading = req.method === 'GET' || req.method === 'HEAD';
    if (reading && pathname === '/healthz') return send(res, 200, { ok: true, instance });
    if (reading && !pathname.startsWith('/api/')) return serveFile(req, res, pathname);
    if (!pathname.startsWith('/api/')) throw notFound();

    const address = String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '');
    if (req.method === 'POST' && pathname === '/api/session') {
      countSignIn(address);
      return send(res, 201, auth.signIn((await readJson(req)).initData));
    }
    const token = (String(req.headers.authorization || '').match(/^Bearer ([\w-]{20,100})$/) || [])[1];
    let session;
    try {
      session = auth.sessionFor(token);
    } catch (err) {
      countSignIn(`failed:${address}`);
      throw err;
    }
    if (req.method === 'GET' && UPDATE_PATHS.test(pathname)) countUpdate(session.key);
    else countRequest(session.key);
    const open = perSession.get(session.key) || 0;
    if (open >= MAX_PER_SESSION) throw busy();
    perSession.set(session.key, open + 1);
    try {
      return await handleApi(req, res, url, session);
    } finally {
      const left = perSession.get(session.key) - 1;
      if (left) perSession.set(session.key, left);
      else perSession.delete(session.key);
    }
  }

  function fail(res, err) {
    if (res.destroyed) return undefined;
    if (Number.isInteger(err.status)) return send(res, err.status, { error: err.message, code: err.code, ...(err.approval ? { approval: err.approval } : {}) }, err.headers || {});
    console.error('[A2A Mini App]', err.message);
    return send(res, 500, { error: 'Something went wrong on your computer. Look at the panel there.', code: 'failed' });
  }

  function listen(wantedPort) {
    server = http.createServer(async (req, res) => {
      res.on('error', () => {});
      if (inFlight >= MAX_IN_FLIGHT) {
        fail(res, busy());
        return;
      }
      inFlight++;
      try {
        await handle(req, res);
      } catch (err) {
        fail(res, err);
      } finally {
        inFlight--;
      }
    });
    server.headersTimeout = 10000;
    server.requestTimeout = 30000;
    server.keepAliveTimeout = 65000;
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(wantedPort, HOST, () => {
        port = server.address().port;
        server.removeListener('error', reject);
        server.on('error', (err) => console.error('[A2A Mini App]', err.message));
        resolve(port);
      });
    });
  }

  function close() {
    clearTimeout(settleTimer);
    settleTimer = null;
    for (const waiter of [...waiting.values()]) waiter.end(204, null);
    if (!server) return;
    server.close();
    server.closeAllConnections?.();
    server = null;
  }

  return { listen, close, changed, isActive: () => waiting.size > 0 };
}

module.exports = { create, GatewayError };
