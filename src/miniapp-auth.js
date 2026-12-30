const crypto = require('crypto');
const settings = require('./settings');

const LAUNCH_MAX_AGE_SECONDS = 15 * 60;
const CLOCK_SKEW_SECONDS = 60;
const MAX_LAUNCH_LENGTH = 8192;
const IDLE_MS = 2 * 60 * 60 * 1000;
const MAX_LIFETIME_MS = 12 * 60 * 60 * 1000;
const SESSIONS_PER_USER = 5;

const sessions = new Map();

class AuthError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const expired = () => new AuthError('This page was open for too long. Close it and open it again from the bot.', 401, 'session-expired');
const invalid = () => new AuthError('Telegram did not confirm this page. Close it and open it again from the bot.', 401, 'session-expired');
const hmac = (key, text) => crypto.createHmac('sha256', key).update(text).digest();
const digest = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

function access() {
  const chatId = settings.get('A2A_TELEGRAM_CHAT_ID');
  const allowed = settings.get('A2A_TELEGRAM_ALLOWED_USER_IDS').split(',').filter(Boolean);
  if (!settings.get('A2A_TELEGRAM_BOT_TOKEN') || !chatId) return { who: 'nobody', ids: [], reason: 'Connect your Telegram bot first.' };
  if (allowed.length) return { who: 'allowed-users', ids: allowed, reason: null };
  if (!chatId.startsWith('-')) return { who: 'private-chat', ids: [chatId], reason: null };
  return { who: 'nobody', ids: [], reason: 'Your bot is connected to a group. Add the Telegram user ids of the people who may control it under Allowed user ids.' };
}

const mayOpen = (userId) => access().ids.includes(String(userId));

function readLaunch(raw, botToken, { now = Date.now() } = {}) {
  if (typeof raw !== 'string' || !raw || raw.length > MAX_LAUNCH_LENGTH || !botToken) throw invalid();
  const fields = [...new URLSearchParams(raw).entries()];
  const values = new Map(fields);
  const hash = values.get('hash') || '';
  if (values.size !== fields.length || !/^[a-f0-9]{64}$/.test(hash)) throw invalid();
  const signed = fields.filter(([name]) => name !== 'hash').map(([name, value]) => `${name}=${value}`).sort().join('\n');
  if (!crypto.timingSafeEqual(hmac(hmac('WebAppData', botToken), signed), Buffer.from(hash, 'hex'))) throw invalid();

  const signedAt = Number(values.get('auth_date'));
  const age = Math.floor(now / 1000) - signedAt;
  if (!Number.isInteger(signedAt) || age > LAUNCH_MAX_AGE_SECONDS || age < -CLOCK_SKEW_SECONDS) throw expired();

  let user = null;
  try {
    user = JSON.parse(values.get('user') || 'null');
  } catch (err) {}
  if (!user || !Number.isSafeInteger(user.id) || user.id <= 0 || user.is_bot) throw invalid();
  const name = [user.first_name, user.last_name].filter((part) => typeof part === 'string' && part).join(' ').slice(0, 80);
  return { id: String(user.id), name: name || String(user.id) };
}

function dropExpired(now = Date.now()) {
  for (const [key, session] of sessions) {
    if (now - session.usedAt > IDLE_MS || now - session.createdAt > MAX_LIFETIME_MS) sessions.delete(key);
  }
}

function signIn(raw) {
  const user = readLaunch(raw, settings.get('A2A_TELEGRAM_BOT_TOKEN'));
  if (!mayOpen(user.id)) throw new AuthError(`Your Telegram account (${user.id}) is not allowed to open this panel.`, 403, 'not-allowed');
  dropExpired();
  const own = [...sessions].filter(([, session]) => session.user.id === user.id);
  for (const [key] of own.slice(0, Math.max(0, own.length - SESSIONS_PER_USER + 1))) sessions.delete(key);
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  sessions.set(digest(token), { user, createdAt: now, usedAt: now });
  return { token, expiresAt: new Date(now + MAX_LIFETIME_MS).toISOString(), user };
}

function sessionFor(token) {
  dropExpired();
  const key = digest(token || '');
  const session = sessions.get(key);
  if (!session) throw expired();
  if (!mayOpen(session.user.id)) {
    sessions.delete(key);
    throw new AuthError('Your Telegram account is not allowed to open this panel anymore.', 403, 'not-allowed');
  }
  session.usedAt = Date.now();
  return { key, user: session.user };
}

const signOut = (key) => sessions.delete(key);
const signOutAll = () => sessions.clear();

module.exports = { AuthError, access, mayOpen, readLaunch, signIn, sessionFor, signOut, signOutAll, LAUNCH_MAX_AGE_SECONDS, IDLE_MS, MAX_LIFETIME_MS };
