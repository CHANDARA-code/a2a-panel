const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');
const { replaceFile } = require('./platform');
const settings = require('./settings');
const { audit } = require('./session-audit');

const LOCK_FILE = process.env.A2A_REMOTE_LOCK_FILE || path.join(DATA_DIR, 'remote-lock.json');
const STEP_SECONDS = 30;
const MAX_FAILURES = 5;
const BLOCK_MINUTES = [15, 60, 240, 1440];
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

const unlocked = new Map();

class LockError extends Error {
  constructor(message, code = 400) {
    super(message);
    this.code = code;
  }
}

function read() {
  try {
    const saved = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf-8'));
    return saved && typeof saved === 'object' ? saved : {};
  } catch (err) {
    return {};
  }
}

function write(state) {
  fs.mkdirSync(path.dirname(LOCK_FILE), { recursive: true, mode: 0o700 });
  const temp = `${LOCK_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(state), { mode: 0o600 });
  replaceFile(temp, LOCK_FILE);
}

function toBase32(bytes) {
  let bits = '';
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0');
  return (bits.match(/.{1,5}/g) || []).map((chunk) => ALPHABET[parseInt(chunk.padEnd(5, '0'), 2)]).join('');
}

function fromBase32(text) {
  const bits = [...text].map((char) => ALPHABET.indexOf(char).toString(2).padStart(5, '0')).join('');
  return Buffer.from((bits.match(/.{8}/g) || []).map((byte) => parseInt(byte, 2)));
}

function codeFor(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = crypto.createHmac('sha1', fromBase32(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}

function matchingStep(secret, code, after = 0) {
  const digits = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(digits)) return 0;
  const present = Math.floor(Date.now() / 1000 / STEP_SECONDS);
  let found = 0;
  for (const step of [present - 1, present, present + 1]) {
    if (step > after && crypto.timingSafeEqual(Buffer.from(codeFor(secret, step)), Buffer.from(digits))) found = step;
  }
  return found;
}

const configured = () => Boolean(read().secret);

function setup() {
  const pending = toBase32(crypto.randomBytes(20));
  write({ ...read(), pending });
  return { secret: pending, url: `otpauth://totp/a2a-panel?secret=${pending}&issuer=a2a-panel` };
}

function confirm(code) {
  const state = read();
  if (!state.pending) throw new LockError('Create a new key first', 409);
  const step = matchingStep(state.pending, code);
  if (!step) throw new LockError('This code is not right. Check that the clock on your phone is set automatically, and try the newest code.');
  write({ secret: state.pending, lastStep: step, failures: 0, blocks: 0, blockedUntil: 0 });
  unlocked.clear();
  audit('unlock-code-set', {});
  return { configured: true };
}

function remove() {
  unlocked.clear();
  fs.rmSync(LOCK_FILE, { force: true });
  audit('unlock-code-removed', {});
  return { configured: false };
}

function unlock(user, code) {
  const state = read();
  if (!state.secret) throw new LockError('Set up the unlock code in the panel first', 409);
  if (state.blockedUntil > Date.now()) {
    throw new LockError(`Too many wrong codes. Try again in ${Math.ceil((state.blockedUntil - Date.now()) / 60000)} min.`, 429);
  }
  const step = matchingStep(state.secret, code, state.lastStep || 0);
  if (!step) {
    const failures = (state.failures || 0) + 1;
    if (failures >= MAX_FAILURES) {
      const blocks = (state.blocks || 0) + 1;
      const blockMinutes = BLOCK_MINUTES[Math.min(blocks, BLOCK_MINUTES.length) - 1];
      write({ ...state, failures: 0, blocks, blockedUntil: Date.now() + blockMinutes * 60000 });
      unlocked.clear();
      audit('unlock-blocked', { user: String(user), minutes: blockMinutes });
      throw new LockError(`${MAX_FAILURES} wrong codes. Unlocking is blocked for ${blockMinutes < 60 ? `${blockMinutes} minutes` : `${blockMinutes / 60} ${blockMinutes === 60 ? 'hour' : 'hours'}`}. If this was not you, end your other Telegram sessions now.`, 429);
    }
    write({ ...state, failures, blockedUntil: 0 });
    audit('unlock-refused', { user: String(user) });
    throw new LockError(`This code is wrong or was already used. ${MAX_FAILURES - failures} ${MAX_FAILURES - failures === 1 ? 'try' : 'tries'} left.`, 403);
  }
  write({ ...state, lastStep: step, failures: 0, blocks: 0, blockedUntil: 0 });
  unlocked.set(String(user), Date.now());
  audit('unlock', { user: String(user) });
  return { minutes: minutes() };
}

const minutes = () => settings.get('A2A_TELEGRAM_UNLOCK_MINUTES');

function isUnlocked(user, { touch = false } = {}) {
  const last = unlocked.get(String(user));
  if (!last) return false;
  if (Date.now() - last > minutes() * 60000) {
    unlocked.delete(String(user));
    return false;
  }
  if (touch) unlocked.set(String(user), Date.now());
  return true;
}

const anyUnlocked = () => [...unlocked.keys()].some((user) => isUnlocked(user));

function lock(user) {
  if (user === undefined) unlocked.clear();
  else unlocked.delete(String(user));
  audit('lock', { user: user === undefined ? 'all' : String(user) });
}

function status() {
  const state = read();
  return { configured: Boolean(state.secret), unlocked: anyUnlocked(), blockedUntil: state.blockedUntil > Date.now() ? new Date(state.blockedUntil).toISOString() : null };
}

module.exports = { LockError, configured, setup, confirm, remove, unlock, isUnlocked, anyUnlocked, lock, status, codeFor };
