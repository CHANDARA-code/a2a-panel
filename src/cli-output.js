const os = require('os');
const path = require('path');

const ANSI_RE = /\x1b\[[0-9;]*m/g;

function useColor(stream = process.stdout, env = process.env) {
  if (env && env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false;
  if (env && env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '') return env.FORCE_COLOR !== '0';
  if (env && String(env.TERM || '').toLowerCase() === 'dumb') return false;
  return Boolean(stream && stream.isTTY);
}

function useUnicode(env = process.env, platform = process.platform) {
  if (platform !== 'win32') return true;
  return Boolean(env && (env.WT_SESSION || env.TERM_PROGRAM));
}

function getMarks(env = process.env, platform = process.platform) {
  if (useUnicode(env, platform)) {
    return { ok: '✓', warn: '!', fail: '✗', dot: '●' };
  }
  return { ok: 'OK', warn: '!', fail: 'x', dot: '*' };
}

function stripAnsi(text) {
  return String(text === null || text === undefined ? '' : text).replace(ANSI_RE, '');
}

function visibleLength(text) {
  return stripAnsi(text).length;
}

function padEnd(text, width) {
  const str = String(text === null || text === undefined ? '' : text);
  const pad = width - visibleLength(str);
  return pad > 0 ? str + ' '.repeat(pad) : str;
}

function truncate(text, maxWidth, unicode = true) {
  const str = stripAnsi(text);
  if (!maxWidth || maxWidth <= 0) return '';
  if (str.length <= maxWidth) return str;
  const suffix = unicode ? '…' : '...';
  if (maxWidth <= suffix.length) return str.slice(0, maxWidth);
  return str.slice(0, maxWidth - suffix.length) + suffix;
}

function wrapText(text, maxWidth, indent = '') {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  const limit = Math.max(20, maxWidth - indent.length);
  const lines = [];
  let line = '';
  for (const word of words) {
    if (!line) {
      line = word;
    } else if (line.length + 1 + word.length <= limit) {
      line += ' ' + word;
    } else {
      lines.push(indent + line);
      line = word;
    }
  }
  if (line) lines.push(indent + line);
  return lines.join('\n');
}

function homePath(filePath, homeDir = os.homedir()) {
  if (!filePath) return '';
  const target = String(filePath);
  if (!homeDir) return target;
  const trimmedHome = homeDir.length > 1 ? homeDir.replace(/[\\/]+$/, '') : homeDir;
  if (target === trimmedHome) return '~';
  const nextChar = target[trimmedHome.length];
  if (target.startsWith(trimmedHome) && (nextChar === path.sep || nextChar === '/' || nextChar === '\\')) {
    return '~' + target.slice(trimmedHome.length);
  }
  return target;
}

function duration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0 s';
  const total = Math.floor(seconds);
  if (total < 60) return `${total} s`;
  if (total < 3600) return `${Math.floor(total / 60)} min`;
  if (total < 86400) {
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    return m > 0 ? `${h} h ${m} min` : `${h} h`;
  }
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  return h > 0 ? `${d} d ${h} h` : `${d} d`;
}

function relativeTime(value, now = Date.now()) {
  if (!value) return '-';
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
  if (Number.isNaN(ms)) return '-';
  const secs = Math.max(0, Math.floor((now - ms) / 1000));
  if (secs < 5) return 'just now';
  return `${duration(secs)} ago`;
}

function terminalWidth(stream = process.stdout, fallback = 100) {
  const cols = stream && Number(stream.columns);
  return Number.isInteger(cols) && cols > 0 ? cols : fallback;
}

function createOutput({ stream = process.stdout, env = process.env, platform = process.platform } = {}) {
  const color = useColor(stream, env);
  const unicode = useUnicode(env, platform);
  const marks = getMarks(env, platform);
  const sep = unicode ? ' · ' : ' | ';
  const wrap = (code) => (text) => (color ? `\x1b[${code}m${text}\x1b[0m` : String(text));

  const bold = wrap(1);
  const dim = wrap(2);
  const red = wrap(31);
  const green = wrap(32);
  const yellow = wrap(33);
  const cyan = wrap(36);

  const ok = (text) => `${green(marks.ok)} ${text}`;
  const warn = (text) => `${yellow(marks.warn)} ${text}`;
  const fail = (text) => `${red(marks.fail)} ${text}`;
  const dot = (text) => `${dim(marks.dot)} ${text}`;
  const heading = (text) => bold(text);

  const fields = (rows, { indent = '  ', gap = 2, minWidth = 9 } = {}) => {
    const valid = (rows || []).filter((row) => row && row[1] !== null && row[1] !== undefined && row[1] !== '');
    if (!valid.length) return '';
    const width = Math.max(minWidth, ...valid.map(([label]) => visibleLength(label)));
    return valid
      .map(([label, value]) => `${indent}${padEnd(dim(label), width)}${' '.repeat(gap)}${value}`)
      .join('\n');
  };

  const commands = (rows, { indent = '    ', gap = 3, minWidth = 0 } = {}) => {
    const valid = (rows || []).filter((row) => row && row[0]);
    if (!valid.length) return '';
    const width = Math.max(minWidth, ...valid.map(([cmd]) => visibleLength(cmd)));
    return valid
      .map(([cmd, desc]) => (desc ? `${indent}${padEnd(cyan(cmd), width)}${' '.repeat(gap)}${desc}` : `${indent}${cyan(cmd)}`))
      .join('\n');
  };

  return {
    color,
    unicode,
    marks,
    sep,
    bold,
    dim,
    red,
    green,
    yellow,
    cyan,
    ok,
    warn,
    fail,
    dot,
    heading,
    fields,
    commands,
    stripAnsi,
    visibleLength,
    padEnd,
    truncate: (text, maxWidth) => truncate(text, maxWidth, unicode),
    wrapText,
    homePath,
    duration,
    relativeTime,
    terminalWidth: (fallback = 100) => terminalWidth(stream, fallback)
  };
}

module.exports = {
  useColor,
  useUnicode,
  getMarks,
  stripAnsi,
  visibleLength,
  padEnd,
  truncate,
  wrapText,
  homePath,
  duration,
  relativeTime,
  terminalWidth,
  createOutput,
  forStream: (stream, env = process.env, platform = process.platform) => createOutput({ stream, env, platform }),
  bold: (text) => createOutput().bold(text),
  dim: (text) => createOutput().dim(text),
  red: (text) => createOutput().red(text),
  green: (text) => createOutput().green(text),
  yellow: (text) => createOutput().yellow(text),
  cyan: (text) => createOutput().cyan(text),
  ok: (text) => createOutput().ok(text),
  warn: (text) => createOutput().warn(text),
  fail: (text) => createOutput().fail(text),
  dot: (text) => createOutput().dot(text),
  heading: (text) => createOutput().heading(text),
  fields: (rows, opts) => createOutput().fields(rows, opts),
  commands: (rows, opts) => createOutput().commands(rows, opts)
};
