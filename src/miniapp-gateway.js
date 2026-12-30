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
const SIGN_INS_PER_MINUTE = 10;
const MAX_COUNTERS = 5000;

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
  const countSignIn = createCounter(SIGN_INS_PER_MINUTE);
  const perSession = new Map();
  const waiting = new Map();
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

  function stateFor(user) {
    const state = source.state(user);
    const revision = crypto.createHash('sha256').update(JSON.stringify(state)).digest('hex').slice(0, 24);
    return { revision, ...state };
  }

  function answerWaiting() {
    settleTimer = null;
    for (const waiter of [...waiting.values()]) {
      let state;
      try {
        state = stateFor(waiter.user);
      } catch (err) {
        waiter.end(204, null);
        continue;
      }
      if (state.revision !== waiter.after) waiter.end(200, state);
    }
  }

  function changed() {
    if (!settleTimer && waiting.size) settleTimer = setTimeout(answerWaiting, SETTLE_MS);
  }

  function holdState(res, session, after) {
    const state = stateFor(session.user);
    if (after === null || after !== state.revision) {
      send(res, 200, state);
      return null;
    }
    if (waiting.has(session.key)) waiting.get(session.key).end(204, null);
    if (waiting.size >= MAX_WAITING) throw busy();
    return new Promise((resolve) => {
      const waiter = {
        user: session.user,
        after,
        end: (status, body) => {
          clearTimeout(waiter.timer);
          if (waiting.get(session.key) === waiter) waiting.delete(session.key);
          send(res, status, body);
          resolve();
        }
      };
      waiter.timer = setTimeout(() => waiter.end(204, null), HOLD_MS);
      res.on('close', () => waiter.end(204, null));
      waiting.set(session.key, waiter);
    });
  }

  async function handleApi(req, res, url, session) {
    const { method } = req;
    const { pathname } = url;
    const { user } = session;
    const context = { via: 'mini-app', userId: user.id };

    if (method === 'GET' && pathname === '/api/state') return holdState(res, session, url.searchParams.get('after'));
    if (method === 'GET' && pathname === '/api/options') return send(res, 200, source.options());
    if (method === 'GET' && pathname === '/api/usage') return send(res, 200, source.usage());
    if (method === 'DELETE' && pathname === '/api/session') {
      auth.signOut(session.key);
      return send(res, 204, null);
    }

    const task = method === 'GET' && pathname.match(/^\/api\/tasks\/(a2a_[\w-]{1,64})$/);
    if (task) return send(res, 200, { task: source.task(task[1]) });
    const screen = method === 'GET' && pathname.match(/^\/api\/sessions\/(s_[a-z0-9]{6,24})\/screen$/);
    if (screen) return send(res, 200, await source.screen(screen[1], context));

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
    if (method === 'POST' && pathname === '/api/messages') return send(res, 202, source.message((await readJson(req)).text, user));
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
    countRequest(session.key);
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
