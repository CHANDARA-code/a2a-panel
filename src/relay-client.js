const crypto = require('crypto');
const http = require('http');
const http2 = require('http2');
const https = require('https');
const { LINK_LIMITS, CONNECT_PATH, PROTOCOL, REPLACED, PASSED_ON, keepAlive } = require('./relay-link');

const VERSION = require('../package.json').version;
const BASE_DELAY_MS = Number(process.env.A2A_RELAY_RETRY_MS) || 1000;
const MAX_DELAY_MS = 60 * 1000;
const REPLACED_DELAY_MS = 5 * 60 * 1000;
const STABLE_MS = 5 * 60 * 1000;
const CONNECT_TIMEOUT_MS = Number(process.env.A2A_RELAY_CONNECT_MS) || 20 * 1000;
const NOT_PASSED_BACK = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade']);
const LOST = 'The connection to your server was lost.';
const REPLACED_TEXT = 'Another computer connected to your server with the same key, so this one was disconnected. One server works for one computer. Press Reconnect to use it here.';

const listeners = new Set();
let wanted = null;
let current = null;
let status = initial();
let timers = {};
let failures = 0;
let generation = 0;
let version = null;

function initial() {
  return { state: 'off', mode: 'relay', url: null, since: null, restarts: 0, lastError: null, nextTryAt: null };
}

const getStatus = () => ({ ...status, version });
const tell = () => listeners.forEach((listener) => {
  try {
    listener(getStatus());
  } catch (err) {}
});

function onChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setStatus(patch) {
  const next = { ...status, ...patch };
  if (JSON.stringify(next) === JSON.stringify(status)) return;
  status = next;
  tell();
}

function clearTimers() {
  Object.values(timers).forEach(clearTimeout);
  timers = {};
}

function later(name, ms, fn) {
  clearTimeout(timers[name]);
  timers[name] = setTimeout(fn, ms);
  timers[name].unref();
}

function explainError(err, hostname, address = err.address) {
  const pointsTo = address ? ` The name points to ${address}. If that is not your server, correct its DNS record.` : '';
  const code = String(err.code || '');
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `${hostname} was not found. Add a DNS record of type A for it that points to your server, and check the internet connection of this computer.`;
  if (['ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code)) return `${hostname} does not answer. Check that the relay runs on your server (docker compose ps) and that its firewall lets ports 80 and 443 in.${pointsTo}`;
  if (/CERT|SELF_SIGNED|ISSUER|LEAF_SIGNATURE|EPROTO|ERR_SSL|ERR_TLS/.test(code)) return `${hostname} has no valid certificate yet. It usually comes within a minute after the first start. The DNS record has to point to your server, and ports 80 and 443 have to be open.${pointsTo}`;
  if (code === 'ECONNRESET' || code === 'EPIPE') return `${hostname} ended the connection. Look at the log on your server: docker compose logs`;
  return `${hostname}: ${String(err.message).slice(0, 200)}`;
}

function explainAnswer(statusCode, hostname, headers = {}) {
  if (statusCode === 401) return 'Your server does not accept the key. The key in Settings and A2A_RELAY_KEY in the .env file on your server have to be the same.';
  if (statusCode === 429) return 'Your server refuses this computer for a minute, because the key was wrong too often.';
  if (statusCode === 426) return 'The relay on your server has another version. Update it there: docker compose pull && docker compose up -d';
  if (statusCode === 502 || statusCode === 503 || statusCode === 504) return `${hostname} answers, but the relay behind it does not run. Look at the log on your server: docker compose logs`;
  if (headers['cf-ray']) {
    if (statusCode >= 500) return `Cloudflare does not reach your server for ${hostname} (error ${statusCode}). Check that the relay and, if you use one, the tunnel run on your server.`;
    if (statusCode >= 300 && statusCode < 400) return `Cloudflare sends ${hostname} in a circle. Set SSL/TLS there to "Full (strict)", or the DNS record to "DNS only" (grey cloud).`;
    if (statusCode !== 404) return `Cloudflare does not let the connection to ${hostname} through (error ${statusCode}). Switch WebSockets on there (Network), or set the DNS record to "DNS only" (grey cloud).`;
  }
  return `${hostname} answers, but it is not an a2a-panel relay.`;
}

function endLink() {
  const old = current;
  current = null;
  generation++;
  if (old) old.end();
}

function restart(reason, { definite = false, delay } = {}) {
  if (!wanted) return;
  endLink();
  clearTimers();
  if (status.since && Date.now() - Date.parse(status.since) > STABLE_MS) failures = 0;
  failures++;
  const wait = delay || Math.round(Math.min(BASE_DELAY_MS * 2 ** Math.min(failures - 1, 20), MAX_DELAY_MS) * (1 + Math.random() * 0.25));
  setStatus({ state: definite || failures >= 5 ? 'error' : 'reconnecting', url: null, since: null, restarts: status.restarts + 1, lastError: reason, nextTryAt: new Date(Date.now() + wait).toISOString() });
  later('retry', wait, open);
}

function forward(stream, headers, agent, port) {
  const passed = { host: headers[':authority'], 'cf-connecting-ip': String(headers['x-a2a-client'] || '') };
  for (const name of PASSED_ON) if (headers[name] !== undefined) passed[name] = headers[name];
  stream.on('error', () => {});
  const cutOff = () => stream.destroy(new Error('The answer was cut off.'));
  const fail = () => {
    if (stream.destroyed) return;
    if (stream.headersSent) return void cutOff();
    stream.respond({ ':status': 502, 'content-type': 'application/json; charset=utf-8' });
    stream.end(JSON.stringify({ error: 'The mini app on your computer did not answer. Look at the panel there.', code: 'failed' }));
  };
  let request;
  try {
    request = http.request({ host: '127.0.0.1', port, method: headers[':method'], path: headers[':path'], headers: passed, agent });
  } catch (err) {
    fail();
    return;
  }
  request.on('error', fail);
  request.on('close', () => stream.resume());
  request.on('response', (res) => {
    if (stream.destroyed) return void res.destroy();
    const back = { ':status': res.statusCode };
    for (const [name, value] of Object.entries(res.headers)) if (!NOT_PASSED_BACK.has(name)) back[name] = value;
    res.on('error', cutOff);
    stream.respond(back);
    if (stream.writableEnded) res.resume();
    else res.pipe(stream);
  });
  stream.on('close', () => request.destroy());
  stream.pipe(request);
}

function serve(socket, mine) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 100 });
  const server = http2.createServer({ ...LINK_LIMITS, settings: { maxConcurrentStreams: 100 } });
  const { port } = wanted;
  let replaced = false;
  socket.alpnProtocol = 'h2';
  socket.setNoDelay(true);
  socket.setKeepAlive(true, 30000);
  server.on('sessionError', () => {});
  server.on('stream', (stream, headers) => forward(stream, headers, agent, port));
  server.on('session', (session) => {
    current = {
      end: () => {
        session.destroy();
        agent.destroy();
      }
    };
    keepAlive(session, socket);
    session.on('goaway', (code, lastStream, data) => {
      replaced = data ? Buffer.from(data).toString() === REPLACED : false;
    });
    session.on('close', () => {
      agent.destroy();
      if (mine !== generation) return;
      if (replaced) restart(REPLACED_TEXT, { definite: true, delay: REPLACED_DELAY_MS });
      else restart(LOST);
    });
  });
  server.emit('connection', socket);
}

const baseAddress = () => process.env.A2A_RELAY_BASE || `https://${wanted.hostname}`;
const clientFor = (url) => (url.protocol === 'http:' ? http : https);

function checkFromOutside(mine) {
  const { hostname, instance } = wanted;
  const url = new URL('/healthz', baseAddress());
  const wrong = (reason) => mine === generation && restart(reason);
  const request = clientFor(url).get(url, { headers: { Host: hostname }, agent: false }, (res) => {
    let body = '';
    res.setEncoding('utf-8');
    res.on('data', (chunk) => {
      body = (body + chunk).slice(0, 2000);
    });
    res.on('error', () => wrong(LOST));
    res.on('end', () => {
      if (mine !== generation) return;
      let answer = {};
      try {
        answer = JSON.parse(body);
      } catch (err) {}
      if (!answer || answer.instance !== instance) return void wrong(`${hostname} does not lead back to this computer.`);
      clearTimeout(timers.connect);
      setStatus({ state: 'online', url: `https://${hostname}`, since: new Date().toISOString(), lastError: null, nextTryAt: null });
      later('stable', STABLE_MS, () => {
        failures = 0;
      });
    });
  });
  request.on('error', (err) => wrong(explainError(err, hostname)));
  return request;
}

function open() {
  if (!wanted) return;
  const mine = ++generation;
  const { hostname, key } = wanted;
  const url = new URL(CONNECT_PATH, baseAddress());
  setStatus({ state: status.restarts ? 'reconnecting' : 'starting', nextTryAt: null });
  const request = clientFor(url).request(url, {
    agent: false,
    headers: {
      Host: hostname,
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'),
      'Sec-WebSocket-Protocol': PROTOCOL,
      Authorization: `Bearer ${key}`,
      'User-Agent': `a2a-panel/${VERSION}`
    }
  });
  let check = null;
  current = {
    end: () => {
      request.destroy();
      if (check) check.destroy();
    }
  };
  let address;
  request.on('socket', (socket) => socket.once('lookup', (err, found) => {
    address = found;
  }));
  later('connect', CONNECT_TIMEOUT_MS, () => mine === generation && restart(explainError({ code: 'ETIMEDOUT' }, hostname, address)));
  request.on('error', (err) => mine === generation && restart(explainError(err, hostname, address), { definite: ['ENOTFOUND'].includes(err.code) }));
  request.on('response', (res) => {
    res.resume();
    if (mine === generation) restart(explainAnswer(res.statusCode, hostname, res.headers), { definite: true });
  });
  request.on('upgrade', (res, socket, head) => {
    socket.on('error', () => {});
    if (mine !== generation) return void socket.destroy();
    if (res.headers['sec-websocket-protocol'] !== PROTOCOL) {
      socket.destroy();
      restart(explainAnswer(0, hostname), { definite: true });
      return;
    }
    version = String(res.headers['x-a2a-relay'] || '').slice(0, 40) || null;
    if (head.length) socket.unshift(head);
    serve(socket, mine);
    if (mine === generation) check = checkFromOutside(mine);
  });
  request.end();
}

const keyOf = (options) => options && JSON.stringify([options.port, options.instance, options.hostname, options.key]);

function configure(options) {
  if (keyOf(options) === keyOf(wanted)) return;
  clearTimers();
  endLink();
  failures = 0;
  version = null;
  wanted = options;
  status = { ...initial(), ...(options ? { state: 'starting' } : {}) };
  if (options) open();
  tell();
}

function reconnect() {
  const options = wanted;
  if (!options) return;
  configure(null);
  configure(options);
}

function stopNow() {
  wanted = null;
  clearTimers();
  endLink();
}

module.exports = { configure, reconnect, stopNow, getStatus, onChange, explainError, explainAnswer };
