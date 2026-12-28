const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');

function realFolder(folder) {
  try {
    return fs.realpathSync(folder);
  } catch (err) {
    const parent = path.dirname(folder);
    return parent === folder ? folder : path.join(realFolder(parent), path.basename(folder));
  }
}

const SESSIONS_DIR = realFolder(path.resolve(process.env.A2A_SESSIONS_DIR || path.join(DATA_DIR, 'sessions')));
const PROTOCOL = 1;
const MAX_SOCKET_PATH = 100;

function socketPath() {
  const direct = path.join(SESSIONS_DIR, 'host.sock');
  if (Buffer.byteLength(direct) <= MAX_SOCKET_PATH) return direct;
  const user = process.getuid ? process.getuid() : 0;
  const folder = path.join('/tmp', `a2a-panel-${user}`);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(folder);
  if (!stat.isDirectory() || stat.uid !== user || (stat.mode & 0o077) !== 0) {
    throw new Error(`${folder} is not private to you, so sessions cannot use it. Set A2A_SESSIONS_DIR to a shorter path.`);
  }
  return path.join(folder, `${crypto.createHash('sha256').update(SESSIONS_DIR).digest('hex').slice(0, 24)}.sock`);
}

module.exports = { SESSIONS_DIR, PROTOCOL, socketPath };
