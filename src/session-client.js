const { EventEmitter } = require('events');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { PACKAGE_ROOT } = require('./config');
const { resolveExecutable } = require('./platform');
const { support } = require('./session-terminal');
const { SESSIONS_DIR, PROTOCOL, socketPath } = require('./session-paths');

const CLI_PATH = path.join(PACKAGE_ROOT, 'cli.js');
const VERSION = require(path.join(PACKAGE_ROOT, 'package.json')).version;
const START_TIMEOUT_MS = 8000;
const LOCK_STALE_MS = 15000;

class SessionError extends Error {
  constructor(message, code = 500) {
    super(message);
    this.code = code;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Connection extends EventEmitter {
  constructor(socket) {
    super();
    this.setMaxListeners(0);
    this.socket = socket;
    this.closed = false;
    this.nextId = 1;
    this.requests = new Map();
    let pending = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      for (const line of lines) if (line) this.receive(JSON.parse(line));
    });
    const leave = () => {
      if (this.closed) return;
      this.closed = true;
      for (const { reject } of this.requests.values()) reject(new SessionError('The session host stopped', 503));
      this.requests.clear();
      this.emit('close');
    };
    socket.on('error', leave);
    socket.on('close', leave);
  }

  receive(message) {
    if (message.event) {
      this.emit(message.event, message);
      return;
    }
    const request = this.requests.get(message.id);
    if (!request) return;
    this.requests.delete(message.id);
    if (message.error !== undefined) request.reject(new SessionError(message.error, message.code));
    else request.resolve(message.result);
  }

  request(method, params = {}) {
    if (this.closed) return Promise.reject(new SessionError('The session host stopped', 503));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.requests.set(id, { resolve, reject });
      this.socket.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  close() {
    this.socket.destroy();
  }
}

function open() {
  return new Promise((resolve) => {
    let file;
    try {
      file = socketPath();
    } catch (err) {
      resolve(null);
      return;
    }
    const socket = net.connect(file);
    socket.once('connect', () => resolve(new Connection(socket)));
    socket.once('error', () => resolve(null));
  });
}

function takeLock(file) {
  try {
    if (Date.now() - fs.statSync(file).mtimeMs > LOCK_STALE_MS) fs.rmSync(file, { force: true });
  } catch (err) {}
  try {
    fs.writeFileSync(file, String(process.pid), { flag: 'wx', mode: 0o600 });
    return true;
  } catch (err) {
    return false;
  }
}

function hostCommand() {
  const command = [process.execPath, CLI_PATH, 'session', 'host'];
  if (process.platform === 'linux' && process.env.INVOCATION_ID) {
    const systemdRun = resolveExecutable('systemd-run', ['/usr/bin', '/bin']);
    if (systemdRun !== 'systemd-run') return [systemdRun, '--user', '--scope', '--collect', '--quiet', '--', ...command];
  }
  return command;
}

function startHost() {
  const log = fs.openSync(path.join(SESSIONS_DIR, 'host.log'), 'a', 0o600);
  try {
    const [bin, ...args] = hostCommand();
    const env = require('./accounts').withoutAccount(process.env);
    for (const name of ['A2A_SESSION_ID', 'A2A_SESSION_NAME']) delete env[name];
    const child = spawn(bin, args, { cwd: SESSIONS_DIR, detached: true, stdio: ['ignore', log, log], env });
    child.on('error', () => {});
    child.unref();
  } finally {
    fs.closeSync(log);
  }
}

async function connect({ start = false } = {}) {
  let connection = await open();
  if (connection) {
    const hello = await connection.request('hello');
    if (hello.version === VERSION && hello.protocol === PROTOCOL) return connection;
    if (hello.live > 0 && hello.protocol === PROTOCOL) return connection;
    if (hello.live > 0) {
      connection.close();
      throw new SessionError('Your open sessions belong to another version of a2a-panel. Stop them, then try again.', 409);
    }
    await connection.request('shutdown').catch(() => {});
    connection.close();
    connection = null;
    await sleep(400);
  }
  if (!start) return null;
  const available = support();
  if (!available.supported) throw new SessionError(available.reason, 501);
  fs.mkdirSync(SESSIONS_DIR, { recursive: true, mode: 0o700 });
  const lock = path.join(SESSIONS_DIR, 'host.lock');
  const mine = takeLock(lock);
  try {
    if (mine) startHost();
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < deadline) {
      connection = await open();
      if (connection) return connection;
      await sleep(80);
    }
  } finally {
    if (mine) fs.rmSync(lock, { force: true });
  }
  throw new SessionError(`The session host did not start. See ${path.join(SESSIONS_DIR, 'host.log')}`, 503);
}

let shared = null;
let opening = null;

async function sharedConnection(options) {
  if (shared && !shared.closed) return shared;
  if (!opening) {
    opening = connect(options).finally(() => {
      opening = null;
    });
  }
  shared = await opening;
  return shared;
}

async function request(method, params, { start = true } = {}) {
  const connection = await sharedConnection({ start });
  if (!connection) throw new SessionError('No session is open', 404);
  return connection.request(method, params);
}

function closeShared() {
  if (shared) shared.close();
  shared = null;
}

module.exports = { SessionError, connect, request, sharedConnection, closeShared, SESSIONS_DIR };
