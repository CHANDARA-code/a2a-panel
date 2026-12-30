const { spawn, execFile } = require('child_process');
const { StringDecoder } = require('string_decoder');
const { Terminal } = require('./vendor/xterm/xterm-headless');
const { SerializeAddon } = require('./vendor/xterm/addon-serialize');
const { isWindows, resolveExecutable, killProcessTree } = require('./platform');

const SCROLLBACK_LINES = 5000;
const SNAPSHOT_LINES = 2000;
const STOP_GRACE_MS = 3000;
const STATUS_STATES = new Set(['idle', 'working', 'done', 'blocked', 'error', 'clear']);
const STATUS_KINDS = new Set(['permission', 'question', 'auth']);
const STATUS_MAX_LENGTH = 4096;
const STATUS_MAX_MESSAGE = 2732;
const MAX_WAITING_OUTPUT = 4 * 1024 * 1024;
const CHOICE_LINES = 24;
const CURSOR_LINE = /^[\s│|]*[❯›▸>](?:\s|$)/;
const CHOICE_START = /^[\s│|]*[❯›▸>]\s*\d+[.)]\s/;
const CHOICE_HINT = /\benter (?:to )?(?:confirm|select|continue|submit)\b/i;
const YES_NO = /[[(]y(?:es)?\/no?[\])][\s:?]*$/i;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;
const INVISIBLE_FORMATTING = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

const INNER = 'stty cols "$1" rows "$2" 2>/dev/null; printf "tty %s\\npid %s\\n" "$(tty)" "$$" >&3; shift 2; exec "$@" 3>&-';
const SCRIPT_BSD = 'inner=$1; shift; cat 3>&- | { script -q /dev/null /bin/sh -c "$inner" sh "$@"; echo "exit $?" >&3; }';
const SCRIPT_LINUX = 'cat 3>&- | { SHELL=/bin/sh script -qfec "$1" /dev/null; echo "exit $?" >&3; }';
const PYTHON = [
  'import os, pty, sys',
  'status = pty.spawn(sys.argv[1:])',
  'code = os.WEXITSTATUS(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status)',
  'os.write(3, ("exit %d\\n" % code).encode())'
].join('\n');

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function findTool(name) {
  const found = resolveExecutable(name, ['/usr/bin', '/bin', '/usr/local/bin']);
  return found && found !== name ? found : null;
}

function terminalTool() {
  if (isWindows) return null;
  const wanted = process.env.A2A_SESSION_PTY;
  const order = wanted ? [wanted] : process.platform === 'darwin' ? ['script'] : ['python3', 'script'];
  return order.find((name) => ['python3', 'script'].includes(name) && findTool(name)) || null;
}

function support() {
  if (isWindows) return { supported: false, reason: 'Sessions cannot run on Windows yet. Run a2a-panel on a Mac or Linux computer and connect to this one over SSH.' };
  if (!terminalTool()) return { supported: false, reason: 'Sessions need Python 3 or the "script" command (package util-linux) on this computer.' };
  return { supported: true, reason: null };
}

function wrap(command, cols, rows) {
  const tool = terminalTool();
  const inner = [String(cols), String(rows), ...command];
  if (tool === 'python3') return { bin: findTool('python3'), args: ['-I', '-c', PYTHON, '/bin/sh', '-c', INNER, 'sh', ...inner] };
  if (tool === 'script' && process.platform === 'darwin') return { bin: '/bin/sh', args: ['-c', SCRIPT_BSD, 'sh', INNER, ...inner] };
  if (tool === 'script') {
    const shell = process.env.SHELL || '/bin/sh';
    const line = ['env', `SHELL=${shell}`, '/bin/sh', '-c', INNER, 'sh', ...inner].map(shellQuote).join(' ');
    return { bin: '/bin/sh', args: ['-c', SCRIPT_LINUX, 'sh', line] };
  }
  throw new Error(support().reason);
}

function decodeText(value, maxEncoded) {
  if (value === undefined) return '';
  if (value.length > maxEncoded || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
  const text = Buffer.from(value, 'base64').toString('utf-8');
  if (CONTROL_CHARACTERS.test(text)) return null;
  return text.replace(INVISIBLE_FORMATTING, '');
}

function parseProgramStatus(body) {
  if (typeof body !== 'string' || body.length > STATUS_MAX_LENGTH || body.trim() === '?') return null;
  const values = {};
  for (const pair of body.split(':')) {
    const match = pair.trim().match(/^([a-z]{1,16})\s*=\s*([A-Za-z0-9_.,+/=-]*)$/);
    if (match) values[match[1]] = match[2];
  }
  if (!STATUS_STATES.has(values.state)) return null;
  if (values.id !== undefined && !/^[A-Za-z0-9_.+-]{1,32}(\/[A-Za-z0-9_.+-]{1,32}){0,7}$/.test(values.id)) return null;
  const message = decodeText(values.msg, STATUS_MAX_MESSAGE);
  if (message === null) return null;
  return {
    state: values.state,
    id: values.id || '',
    kind: values.state === 'blocked' && STATUS_KINDS.has(values.kind) ? values.kind : null,
    message
  };
}

function cleanTyped(text) {
  return String(text)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
}

class SessionTerminal {
  constructor({ command, cwd, env, cols = 100, rows = 32, restore = '', onData, onExit, onStatus, onPid }) {
    this.cols = cols;
    this.rows = rows;
    this.tty = null;
    this.pid = null;
    this.exited = false;
    this.exitCode = null;
    this.onData = onData || (() => {});
    this.onExit = onExit || (() => {});
    this.onPid = onPid || (() => {});
    this.waitingOutput = 0;
    this.screen = new Terminal({ cols, rows, scrollback: SCROLLBACK_LINES, allowProposedApi: true });
    this.serializer = new SerializeAddon();
    this.screen.loadAddon(this.serializer);
    if (restore) {
      this.screen.write(restore, () => {
        this.ownStart = this.screen.registerMarker(0);
      });
    }
    if (!command) return;
    this.screen.parser.registerOscHandler(7501, (body) => {
      const status = parseProgramStatus(body);
      if (status && onStatus) onStatus(status);
      else if (body.trim() === '?') this.write('\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\');
      return true;
    });
    const { bin, args } = wrap(command, cols, rows);
    this.child = spawn(bin, args, { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
    this.screen.onData((data) => this.write(data));
    const decoder = new StringDecoder('utf8');
    const receive = (text) => {
      if (!text) return;
      this.waitingOutput += text.length;
      if (this.waitingOutput > MAX_WAITING_OUTPUT) this.child.stdout.pause();
      this.screen.write(text, () => {
        this.waitingOutput -= text.length;
        if (this.waitingOutput < MAX_WAITING_OUTPUT / 2 && this.child.stdout.isPaused()) this.child.stdout.resume();
        this.onData(text);
      });
    };
    this.child.stdout.on('data', (chunk) => receive(decoder.write(chunk)));
    this.child.stderr.on('data', (chunk) => receive(chunk.toString('utf-8').replace(/\r?\n/g, '\r\n')));
    this.child.stdin.on('error', () => {});
    let pending = '';
    this.child.stdio[3].on('error', () => {});
    this.child.stdio[3].on('data', (chunk) => {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      for (const line of lines) this.readControl(line);
    });
    this.child.on('error', (err) => {
      receive(`\r\n${err.message}\r\n`);
      this.finish(127);
    });
    this.child.on('close', (code) => {
      receive(decoder.end());
      this.finish(this.exitCode === null ? code : this.exitCode);
    });
  }

  readControl(line) {
    const [name, value] = line.split(' ');
    if (name === 'tty' && /^\/dev\/[\w/]+$/.test(value || '')) this.tty = value;
    if (name === 'pid' && /^\d+$/.test(value || '')) {
      this.pid = Number(value);
      this.onPid(this.pid);
    }
    if (name === 'exit') {
      this.exitCode = Number(value);
      this.child.stdin.end();
    }
    if (name === 'pid' && this.wantedSize) this.applySize();
  }

  finish(code) {
    if (this.exited) return;
    this.exited = true;
    this.exitCode = Number.isInteger(code) ? code : null;
    clearTimeout(this.stopTimer);
    this.flush().then(() => this.onExit(this.exitCode));
  }

  write(data) {
    if (this.exited || !this.child || !this.child.stdin.writable) return false;
    this.child.stdin.write(data);
    return true;
  }

  type(text, { submit = true, paste = false, mayPressEnter = async () => true } = {}) {
    const clean = cleanTyped(text);
    const wrapped = paste || this.screen.modes.bracketedPasteMode;
    if (!this.write(wrapped ? `\x1b[200~${clean}\x1b[201~` : clean.replace(/\n/g, '\r'))) return Promise.resolve(false);
    if (!submit) return Promise.resolve(true);
    return new Promise((resolve) => setTimeout(async () => resolve((await mayPressEnter()) && this.write('\r')), wrapped ? 150 : 0));
  }

  resize(cols, rows) {
    if (cols === this.cols && rows === this.rows) return false;
    this.cols = cols;
    this.rows = rows;
    this.screen.resize(cols, rows);
    this.wantedSize = true;
    this.applySize();
    return true;
  }

  applySize() {
    if (!this.tty || this.exited) return;
    this.wantedSize = false;
    const flag = process.platform === 'darwin' ? '-f' : '-F';
    execFile('stty', [flag, this.tty, 'cols', String(this.cols), 'rows', String(this.rows)], () => {});
  }

  flush() {
    return new Promise((resolve) => this.screen.write('', resolve));
  }

  serialize() {
    return this.serializer.serialize({ scrollback: SNAPSHOT_LINES });
  }

  snapshot(attach) {
    return new Promise((resolve) => {
      this.screen.write('', () => {
        const result = { data: this.serialize(), cols: this.cols, rows: this.rows };
        if (attach) attach();
        resolve(result);
      });
    });
  }

  async text(maxLines = 200, { own = false } = {}) {
    await this.flush();
    const buffer = this.screen.buffer.active;
    const lines = [];
    for (let i = own && this.ownStart ? Math.max(this.ownStart.line, 0) : 0; i < buffer.length; i++) {
      const line = buffer.getLine(i);
      if (!line) continue;
      const value = line.translateToString(true);
      if (line.isWrapped && lines.length) lines[lines.length - 1] += value;
      else lines.push(value);
    }
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return lines.slice(-maxLines).join('\n');
  }

  async showsChoice({ typed = '' } = {}) {
    const flat = (text) => text.replace(/[\s│|]+/g, ' ').trim();
    const own = flat(cleanTyped(typed));
    const isOwn = (line) => own && own.includes(flat(line.replace(CURSOR_LINE, '')));
    const lines = (await this.text(this.rows, { own: true })).split('\n').filter((line) => line.trim()).slice(-CHOICE_LINES);
    if (!lines.length) return false;
    const cursor = lines.findLastIndex((line) => CURSOR_LINE.test(line));
    const below = lines.slice(Math.max(cursor, 0)).filter((line) => !isOwn(line));
    return (cursor >= 0 && CHOICE_START.test(below[0] || '')) || below.some((line) => CHOICE_HINT.test(line)) || YES_NO.test(lines.at(-1));
  }

  signal(name) {
    if (!this.pid) return;
    for (const target of [-this.pid, this.pid]) {
      try {
        process.kill(target, name);
      } catch (err) {}
    }
  }

  stop() {
    if (this.exited || !this.child) return;
    this.signal('SIGHUP');
    this.signal('SIGTERM');
    this.stopTimer = setTimeout(() => this.kill(), STOP_GRACE_MS);
  }

  kill() {
    if (this.exited || !this.child) return;
    this.signal('SIGKILL');
    try {
      killProcessTree(this.child.pid, 'SIGKILL');
    } catch (err) {}
  }
}

module.exports = { SessionTerminal, STOP_GRACE_MS, support, terminalTool, parseProgramStatus, cleanTyped, shellQuote };
