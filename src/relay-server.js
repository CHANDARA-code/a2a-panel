const crypto = require('crypto');
const http = require('http');
const http2 = require('http2');
const { LINK_LIMITS, CONNECT_PATH, HEALTH_PATH, PROTOCOL, KEY_PATTERN, REPLACED, PASSED_ON, acceptOf, keepAlive } = require('./relay-link');

const VERSION = require('../package.json').version;
const DEFAULT_PORT = 8080;
const MAX_IN_FLIGHT = Number(process.env.A2A_RELAY_MAX_REQUESTS) || 64;
const ANSWER_TIMEOUT_MS = Number(process.env.A2A_RELAY_ANSWER_MS) || 60000;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_IGNORED_BYTES = 8 * 1024 * 1024;
const GREETING_TIMEOUT_MS = 10000;
const MINUTE_MS = 60000;
const WRONG_KEYS_PER_MINUTE = 10;
const MAX_ADDRESSES = 5000;
const { NGHTTP2_CANCEL, NGHTTP2_ENHANCE_YOUR_CALM, NGHTTP2_NO_ERROR, NGHTTP2_REFUSED_STREAM } = http2.constants;
const REFUSED = [NGHTTP2_ENHANCE_YOUR_CALM, NGHTTP2_REFUSED_STREAM];

const PAGE_STYLE = 'body{margin:0;min-height:90vh;display:grid;place-content:center;gap:12px;padding:24px;text-align:center;font:16px/1.5 system-ui,sans-serif}h1{margin:0;font-size:22px}p{margin:0;max-width:34ch;opacity:.75}';
const SAFE_HEADERS = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': `default-src 'none'; style-src 'sha256-${crypto.createHash('sha256').update(PAGE_STYLE).digest('base64')}'; frame-ancestors https://web.telegram.org; base-uri 'none'; form-action 'none'`,
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow'
};
const OFFLINE = 'Your computer is not connected. Check that it is on and that a2a-panel runs there, then open this page again from the bot.';
const OFFLINE_PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>Not connected</title><style>${PAGE_STYLE}</style><h1>Your computer is not connected</h1><p>Check that it is on and that a2a-panel runs there. Then close this page and open it again from the bot.</p></html>`;

const digest = (text) => crypto.createHash('sha256').update(String(text)).digest();
const log = (text) => console.log(`[A2A Relay] ${text}`);

function addressOf(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
  return forwarded || req.socket.remoteAddress || '';
}

function giveUp(stream) {
  if (!stream.closed) stream.close(NGHTTP2_CANCEL);
  stream.destroy();
}

function untilTheRestArrived(req) {
  if (req.complete) return {};
  return { Connection: Number(req.headers['content-length'] || 0) > MAX_IGNORED_BYTES ? 'close' : 'keep-alive' };
}

function create({ key, greetingMs = GREETING_TIMEOUT_MS }) {
  const wantedKey = digest(key);
  const wrongKeys = new Map();
  const sockets = new Set();
  let link = null;
  let inFlight = 0;

  function answer(res, status, text, code, headers = {}) {
    if (res.headersSent || res.destroyed) return;
    const body = JSON.stringify({ error: text, code });
    res.writeHead(status, { ...SAFE_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), ...untilTheRestArrived(res.req), ...headers });
    res.end(res.req.method === 'HEAD' ? undefined : body);
  }

  function answerOffline(req, res) {
    if (req.method !== 'GET' || req.url.startsWith('/api/') || req.url.startsWith('/healthz')) return answer(res, 503, OFFLINE, 'offline', { 'Retry-After': '5' });
    if (res.headersSent || res.destroyed) return undefined;
    res.writeHead(503, { ...SAFE_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(OFFLINE_PAGE) });
    return res.end(OFFLINE_PAGE);
  }

  function forward(req, res) {
    if (!link) return answerOffline(req, res);
    if (inFlight >= MAX_IN_FLIGHT) return answer(res, 503, 'Too many requests at the same time. Try again in a moment.', 'busy', { 'Retry-After': '2' });
    const reading = req.method === 'GET' || req.method === 'HEAD';
    if (!reading && req.headers['transfer-encoding']) return answer(res, 411, 'Send the length of the content.', 'invalid');
    const length = reading ? 0 : Number(req.headers['content-length'] || 0);
    if (length > MAX_BODY_BYTES) return answer(res, 413, 'This is too long.', 'invalid');
    const hasBody = length > 0;
    const headers = { ':method': req.method, ':path': req.url, ':authority': req.headers.host || '', 'x-a2a-client': addressOf(req) };
    for (const name of PASSED_ON) {
      if (req.headers[name] === undefined || (!hasBody && name.startsWith('content-'))) continue;
      headers[name] = req.headers[name];
    }
    const line = link;
    let stream;
    try {
      stream = line.request(headers, { endStream: !hasBody });
    } catch (err) {
      return answerOffline(req, res);
    }
    inFlight++;
    let late = false;
    stream.setTimeout(ANSWER_TIMEOUT_MS, () => {
      late = true;
      giveUp(stream);
    });
    stream.on('response', ({ ':status': status, ...rest }) => {
      if (res.destroyed) return;
      res.writeHead(status, rest);
      stream.pipe(res);
    });
    stream.on('error', () => {});
    stream.on('close', () => {
      inFlight--;
      if (REFUSED.includes(stream.rstCode)) line.destroy();
      if (late) answer(res, 504, 'Your computer did not answer in time.', 'offline');
      else if (!res.headersSent) answerOffline(req, res);
      else if (!res.writableEnded) res.destroy();
    });
    req.on('error', () => {});
    res.on('error', () => {});
    res.on('close', () => giveUp(stream));
    if (hasBody) req.pipe(stream);
    else req.resume();
    return undefined;
  }

  function tooManyWrongKeys(address) {
    const entry = wrongKeys.get(address);
    return Boolean(entry) && Date.now() - entry.since < MINUTE_MS && entry.count >= WRONG_KEYS_PER_MINUTE;
  }

  function countWrongKey(address) {
    const now = Date.now();
    if (wrongKeys.size > MAX_ADDRESSES) for (const [name, entry] of wrongKeys) if (now - entry.since >= MINUTE_MS) wrongKeys.delete(name);
    if (wrongKeys.size > MAX_ADDRESSES) wrongKeys.clear();
    const entry = wrongKeys.get(address);
    if (entry && now - entry.since < MINUTE_MS) entry.count++;
    else wrongKeys.set(address, { since: now, count: 1 });
  }

  function attach(socket) {
    const session = http2.connect('http://computer', { ...LINK_LIMITS, createConnection: () => socket, settings: { enablePush: false } });
    const old = link;
    link = session;
    const greeting = setTimeout(() => session.destroy(), greetingMs);
    session.once('remoteSettings', () => clearTimeout(greeting));
    session.on('error', () => {});
    session.on('close', () => {
      clearTimeout(greeting);
      socket.destroy();
      if (link !== session) return;
      link = null;
      log('The computer is not connected anymore.');
    });
    keepAlive(session, socket);
    log(old ? 'Another computer connected with the same key. The first one was disconnected.' : 'The computer is connected.');
    if (old) sendAway(old, REPLACED);
  }

  function sendAway(session, why) {
    if (session.destroyed) return;
    try {
      session.goaway(NGHTTP2_NO_ERROR, 0, Buffer.from(why));
    } catch (err) {}
    setTimeout(() => session.destroy(), 200).unref();
  }

  function onUpgrade(req, socket, head) {
    socket.on('error', () => {});
    const refuse = (status, text) => socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
    if (req.url !== CONNECT_PATH) return refuse(404, 'Not found.');
    const address = addressOf(req);
    if (tooManyWrongKeys(address)) return refuse(429, 'Too many wrong keys. Try again in a minute.');
    const given = (String(req.headers.authorization || '').match(/^Bearer (\S{1,200})$/) || [])[1] || '';
    if (!crypto.timingSafeEqual(digest(given), wantedKey)) {
      countWrongKey(address);
      if (tooManyWrongKeys(address)) log(`Too many wrong keys from ${address}. This address has to wait for a minute.`);
      return refuse(401, 'Wrong key.');
    }
    if (String(req.headers.upgrade).toLowerCase() !== 'websocket' || req.headers['sec-websocket-protocol'] !== PROTOCOL) return refuse(426, `This server speaks ${PROTOCOL}.`);
    socket.setTimeout(0);
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 30000);
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ${acceptOf(req.headers['sec-websocket-key'])}\r\nSec-WebSocket-Protocol: ${PROTOCOL}\r\nX-A2A-Relay: ${VERSION}\r\n\r\n`);
    if (head.length) socket.unshift(head);
    return attach(socket);
  }

  const server = http.createServer((req, res) => {
    if (req.url === HEALTH_PATH) return answer(res, 200, null, 'ok');
    if (req.url === CONNECT_PATH) return answer(res, 404, 'Not found.', 'unknown');
    return forward(req, res);
  });
  server.headersTimeout = 10000;
  server.requestTimeout = 30000;
  server.keepAliveTimeout = 65000;
  server.on('upgrade', onUpgrade);
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });

  return {
    server,
    isConnected: () => Boolean(link),
    inFlight: () => inFlight,
    listen: (port, host) => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.removeListener('error', reject);
        resolve(server.address().port);
      });
    }),
    close: () => {
      if (link) link.destroy();
      server.close();
      for (const socket of sockets) socket.destroy();
    }
  };
}

function checkHealth(port) {
  const request = http.get({ host: '127.0.0.1', port, path: HEALTH_PATH, timeout: 3000 }, (res) => process.exit(res.statusCode === 200 ? 0 : 1));
  request.on('timeout', () => request.destroy(new Error('too slow')));
  request.on('error', () => process.exit(1));
}

async function main() {
  const port = Number(process.env.A2A_RELAY_PORT || DEFAULT_PORT);
  if (process.argv.includes('--check')) return checkHealth(port);
  const key = String(process.env.A2A_RELAY_KEY || '').trim();
  if (!KEY_PATTERN.test(key)) {
    console.error(`[A2A Relay] ${key ? 'A2A_RELAY_KEY is not usable' : 'A2A_RELAY_KEY is missing'}. It needs 32 to 200 letters, digits, "-" or "_". Create one with: openssl rand -hex 32`);
    process.exit(1);
  }
  const relay = create({ key });
  try {
    const used = await relay.listen(port, process.env.A2A_RELAY_BIND || '127.0.0.1');
    log(`Version ${VERSION} waits on port ${used} for your computer.`);
  } catch (err) {
    console.error(`[A2A Relay] ${err.code === 'EADDRINUSE' ? `Port ${port} is used by another program.` : err.message}`);
    process.exit(1);
  }
  const stop = () => {
    relay.close();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  return undefined;
}

if (require.main === module) main();

module.exports = { create };
