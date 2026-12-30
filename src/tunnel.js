const crypto = require('crypto');
const dns = require('dns');
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const { DATA_DIR } = require('./config');
const { isWindows, resolveExecutable, spawnCommand, execFileCommand, processRow, processStart, killProcessTree } = require('./platform');
const settings = require('./settings');

const PID_FILE = path.join(DATA_DIR, 'tunnel.pid');
const EMPTY_CONFIG = path.join(DATA_DIR, 'tunnel-config.yml');
const SEARCH_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'];
const CLOUDFLARED_INSTALL = {
  darwin: { label: 'macOS', command: 'brew install cloudflared' },
  win32: { label: 'Windows', command: 'winget install Cloudflare.cloudflared' },
  linux: { label: 'Linux', link: 'https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/' }
};
const BASE_DELAY_MS = Number(process.env.A2A_TUNNEL_RETRY_MS) || 1000;
const MAX_DELAY_MS = 5 * 60 * 1000;
const STABLE_MS = 5 * 60 * 1000;
const CONNECT_TIMEOUT_MS = Number(process.env.A2A_TUNNEL_CONNECT_MS) || 60 * 1000;
const LOST_TIMEOUT_MS = Number(process.env.A2A_TUNNEL_LOST_MS) || 90 * 1000;
const PROBE_DELAYS = (process.env.A2A_TUNNEL_PROBE_DELAYS || '5000,5000,10000,20000,25000,25000').split(',').map(Number);
const PROBE_TIMEOUT_MS = 10000;
const STOP_GRACE_MS = 3000;
const DNS_SERVERS = (process.env.A2A_TUNNEL_DNS || '1.1.1.1,1.0.0.1').split(',');
const NO_SUCH_NAME = new Set(['ENOTFOUND', 'ENODATA']);
const NOT_PUBLISHED = 'Cloudflare opened the tunnel but did not publish its temporary address. Another one is tried. Your own address is more reliable.';
const NOT_REACHABLE = 'The temporary address did not lead back to this computer. Another one is tried.';
const OWN_PROBLEMS = [
  [/provided tunnel token is not valid|invalid tunnel (?:secret|token)|unauthorized/i, 'Cloudflare does not accept the tunnel token. Copy it again from the Cloudflare dashboard.'],
  [/too many requests|status(?: code)?:? 429|error code: 1015/i, 'Cloudflare refuses more temporary addresses for a while. It is tried again later, or use your own address.'],
  [/no such host|network is unreachable|no route to host|dial tcp/i, 'Cloudflare cannot be reached. Check the internet connection of this computer.']
];

const listeners = new Set();
let wanted = null;
let child = null;
let status = initial();
let timers = {};
let failures = 0;
let generation = 0;
let version = null;

function initial() {
  return { state: 'off', mode: 'temporary', url: null, since: null, restarts: 0, lastError: null, nextTryAt: null };
}

const getStatus = () => ({ ...status, version });

function onChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setStatus(patch) {
  const next = { ...status, ...patch };
  if (JSON.stringify(next) === JSON.stringify(status)) return;
  status = next;
  for (const listener of listeners) {
    try {
      listener(getStatus());
    } catch (err) {}
  }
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

function findBinary() {
  const chosen = settings.get('A2A_CLOUDFLARED_BIN');
  const found = resolveExecutable(chosen || 'cloudflared', isWindows ? ['C:\\Program Files (x86)\\cloudflared', 'C:\\Program Files\\cloudflared'] : SEARCH_DIRS);
  return path.isAbsolute(found) && fs.existsSync(found) ? found : null;
}

function readVersion(bin) {
  execFileCommand(bin, ['--version'], { timeout: 10000 }, (err, stdout) => {
    const match = String(stdout || '').match(/version (\d[\w.]*)/);
    if (!match || match[1] === version) return;
    version = match[1];
    listeners.forEach((listener) => listener(getStatus()));
  });
}

function childEnv(token) {
  const keep = ['PATH', 'HOME', 'USER', 'LANG', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'SYSTEMROOT', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ComSpec', 'PATHEXT', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR'];
  const env = {};
  for (const name of keep) if (process.env[name] !== undefined) env[name] = process.env[name];
  for (const [name, value] of Object.entries(process.env)) if (name.startsWith('FAKE_CLOUDFLARED_')) env[name] = value;
  if (token) env.TUNNEL_TOKEN = token;
  return env;
}

function stopLeftover() {
  let saved;
  try {
    saved = JSON.parse(fs.readFileSync(PID_FILE, 'utf-8'));
  } catch (err) {
    return;
  }
  fs.rmSync(PID_FILE, { force: true });
  const row = Number.isInteger(saved.pid) && saved.start ? processRow(saved.pid) : null;
  if (row && /cloudflared/i.test(row.command) && processStart(saved.pid) === saved.start) killProcessTree(saved.pid, 'SIGTERM');
}

function backoff() {
  const delay = Math.min(BASE_DELAY_MS * 2 ** Math.min(failures - 1, 20), MAX_DELAY_MS);
  return Math.round(delay * (1 + Math.random() * 0.25));
}

function explain(text) {
  const known = OWN_PROBLEMS.find(([pattern]) => pattern.test(text));
  if (known) return known[1];
  const line = text.split('\n').filter((entry) => / (?:ERR|FTL) /.test(entry)).pop() || text.trim().split('\n').pop() || '';
  return line.replace(/^\S+ (?:ERR|FTL) /, '').slice(0, 300) || 'cloudflared stopped.';
}

function restart(reason) {
  if (!wanted) return;
  endChild();
  clearTimers();
  if (status.since && Date.now() - Date.parse(status.since) > STABLE_MS) failures = 0;
  failures++;
  const delay = backoff();
  setStatus({ state: failures >= 5 ? 'error' : 'reconnecting', url: null, since: null, restarts: status.restarts + 1, lastError: reason, nextTryAt: new Date(Date.now() + delay).toISOString() });
  later('retry', delay, launch);
}

function endChild() {
  const old = child;
  child = null;
  generation++;
  if (!old) return;
  fs.rmSync(PID_FILE, { force: true });
  if (old.exitCode !== null || old.signalCode !== null) return;
  try {
    old.kill('SIGTERM');
  } catch (err) {}
  const force = setTimeout(() => {
    if (old.exitCode === null && old.signalCode === null) old.kill('SIGKILL');
  }, STOP_GRACE_MS);
  force.unref();
  old.once('exit', () => clearTimeout(force));
}

function launch() {
  if (!wanted) return;
  const bin = findBinary();
  if (!bin) {
    version = null;
    setStatus({ state: 'missing', url: null, since: null, nextTryAt: null, lastError: settings.get('A2A_CLOUDFLARED_BIN') ? 'The cloudflared command from Settings does not exist.' : 'cloudflared is not installed on this computer.' });
    return;
  }
  readVersion(bin);
  fs.writeFileSync(EMPTY_CONFIG, 'no-autoupdate: true\n', { mode: 0o600 });
  const own = Boolean(wanted.token);
  const common = ['tunnel', '--no-autoupdate', '--grace-period', '2s', '--config', EMPTY_CONFIG, '--metrics', '127.0.0.1:0'];
  const args = own ? [...common, 'run'] : [...common, '--url', `http://127.0.0.1:${wanted.port}`];
  const mine = ++generation;
  let recent = '';
  let pending = '';
  let url = own ? `https://${wanted.hostname}` : null;
  const connections = new Set();
  setStatus({ state: status.restarts ? 'reconnecting' : 'starting', mode: own ? 'own' : 'temporary', nextTryAt: null });

  let proc;
  try {
    proc = spawnCommand(bin, args, { env: childEnv(wanted.token), stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (err) {
    restart(err.message);
    return;
  }
  child = proc;
  if (proc.pid) {
    try {
      fs.writeFileSync(PID_FILE, JSON.stringify({ pid: proc.pid, start: processStart(proc.pid) }), { mode: 0o600 });
    } catch (err) {}
  }
  const current = () => mine === generation;
  later('connect', CONNECT_TIMEOUT_MS, () => current() && restart(recent ? explain(recent) : 'Cloudflare did not answer in time.'));

  const onLine = (line) => {
    const address = !own && !url && line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (address) url = address[0];
    const index = (line.match(/connIndex=(\d+)/) || [])[1];
    if (/Registered tunnel connection/.test(line)) {
      connections.add(index);
      clearTimeout(timers.lost);
      if (url && status.state !== 'online') {
        clearTimeout(timers.connect);
        probe(mine, url, 0);
      }
    } else if (/Connection terminated|Unregistered tunnel connection|Lost connection|Serve tunnel error|Retrying connection/i.test(line)) {
      connections.delete(index);
      if (!connections.size) {
        setStatus({ state: 'reconnecting', lastError: 'The connection to Cloudflare was lost.' });
        clearTimeout(timers.probe);
        later('lost', LOST_TIMEOUT_MS, () => current() && restart('The connection to Cloudflare was lost.'));
      }
    }
  };
  proc.stderr.setEncoding('utf-8');
  proc.stderr.on('data', (data) => {
    if (!current()) return;
    recent = (recent + data).slice(-4000);
    const lines = (pending + data).split('\n');
    pending = lines.pop().slice(-4000);
    lines.forEach(onLine);
  });
  proc.on('error', (err) => current() && restart(err.message));
  proc.on('exit', () => current() && restart(explain(recent)));
}

function lookup(hostname, options, callback) {
  const resolver = new dns.Resolver({ timeout: 3000, tries: 1 });
  resolver.setServers(DNS_SERVERS);
  resolver.resolve4(hostname, (err, addresses) => {
    if (err && NO_SUCH_NAME.has(err.code)) callback(err);
    else if (err || !addresses.length) dns.lookup(hostname, options, callback);
    else if (options.all) callback(null, addresses.map((address) => ({ address, family: 4 })));
    else callback(null, addresses[0], 4);
  });
}

const notReached = ({ unknown }) => (unknown ? NOT_PUBLISHED : NOT_REACHABLE);

function reach(url) {
  const base = process.env.A2A_TUNNEL_PROBE_BASE;
  const target = new URL('/healthz', base || url);
  return new Promise((resolve) => {
    let request = null;
    const deadline = setTimeout(() => request.destroy(new Error('too slow')), PROBE_TIMEOUT_MS);
    const done = (answer) => {
      clearTimeout(deadline);
      resolve(answer);
    };
    request = (target.protocol === 'http:' ? http : https).get(target, base ? {} : { lookup }, (res) => {
      let body = '';
      res.setEncoding('utf-8');
      res.on('data', (chunk) => {
        body = (body + chunk).slice(0, 2000);
      });
      res.on('end', () => {
        let answer = {};
        try {
          answer = JSON.parse(body);
        } catch (err) {}
        done(answer.instance === wanted?.instance ? { ok: true } : { ok: false, wrong: res.statusCode < 500, status: res.statusCode });
      });
      res.on('error', () => done({ ok: false }));
    });
    request.on('error', (err) => done({ ok: false, unknown: NO_SUCH_NAME.has(err.code) }));
  });
}

function probe(mine, url, attempt) {
  later('probe', PROBE_DELAYS[attempt], async () => {
    const answer = await reach(url);
    if (mine !== generation || !wanted) return;
    if (answer.ok) {
      setStatus({ state: 'online', url, since: new Date().toISOString(), lastError: null, nextTryAt: null });
      later('stable', STABLE_MS, () => {
        failures = 0;
      });
      return;
    }
    if (attempt + 1 < PROBE_DELAYS.length) {
      probe(mine, url, attempt + 1);
      return;
    }
    if (wanted.token) {
      const why = answer.wrong || answer.status ? `${wanted.hostname} does not lead to the mini app. In the Cloudflare dashboard, set the service of this public hostname to http://localhost:${wanted.port}.` : `${wanted.hostname} cannot be reached. Add it as a public hostname of this tunnel in the Cloudflare dashboard.`;
      setStatus({ state: 'error', url: null, lastError: why, nextTryAt: new Date(Date.now() + MAX_DELAY_MS).toISOString() });
      later('probe', MAX_DELAY_MS - PROBE_DELAYS[PROBE_DELAYS.length - 1], () => probe(mine, url, PROBE_DELAYS.length - 1));
      return;
    }
    restart(notReached(answer));
  });
}

const keyOf = (options) => options && JSON.stringify([options.port, options.hostname, options.token, options.bin]);

function configure(options) {
  if (keyOf(options) === keyOf(wanted) && status.state !== 'missing') return;
  clearTimers();
  endChild();
  failures = 0;
  wanted = options;
  status = { ...initial(), ...(options ? { state: 'starting', mode: options.token ? 'own' : 'temporary' } : {}) };
  if (options) {
    stopLeftover();
    launch();
  }
  listeners.forEach((listener) => listener(getStatus()));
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
  endChild();
}

const newInstance = () => crypto.randomBytes(12).toString('hex');

module.exports = { configure, reconnect, stopNow, getStatus, onChange, newInstance, explain, notReached, findBinary, CLOUDFLARED_INSTALL };
