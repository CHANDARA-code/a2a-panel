const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');
const { replaceFile } = require('./platform');
const { marketAddresses } = require('./plugin-markets');

const SETTINGS_FILE = process.env.A2A_SETTINGS_FILE || path.join(DATA_DIR, 'settings.json');

const DEFINITIONS = [
  { key: 'A2A_TASK_TIMEOUT_MS', group: 'limits', type: 'int', default: 3600000, min: 0, unit: 'ms', label: 'Task time limit', help: 'Stops a task that runs longer than this and marks it failed. Set it above your longest task (a 4-hour task needs more than 240 min). 0 turns it off.' },
  { key: 'A2A_IDLE_TIMEOUT_MS', group: 'limits', type: 'int', default: 0, min: 0, unit: 'ms', label: 'Silence limit', help: 'Stops a task that prints nothing for this long. 0 (off) is safest, because agy can stay quiet while it works.' },
  { key: 'A2A_MAX_CONCURRENT', group: 'limits', type: 'int', default: 6, min: 0, max: 200, label: 'Agents at the same time', help: 'Refuses a new task while this many agents are running, across the server, MCP server and CLI. 0 turns it off.' },
  { key: 'A2A_MAX_OUTPUT_CHARS', group: 'limits', type: 'int', default: 200000, min: 1000, max: 5000000, label: 'Output kept in memory per task', help: 'Characters of output kept in memory per task. The log file keeps everything.' },
  { key: 'A2A_KILL_ESCALATION_MS', group: 'limits', type: 'int', default: 5000, min: 100, max: 60000, unit: 'ms', label: 'Grace period when stopping', help: 'Time between asking a task to stop and forcing it.' },
  { key: 'A2A_VERIFY_TIMEOUT_MS', group: 'limits', type: 'int', default: 600000, min: 0, unit: 'ms', label: 'Check command time limit', help: "Limit for the bridge's own run of a task's verification command. 0 turns it off." },
  { key: 'A2A_LOG_RETENTION_DAYS', group: 'limits', type: 'int', default: 14, min: 0, max: 3650, label: 'Keep task logs (days)', help: 'Task logs older than this are deleted when a new task starts. 0 keeps them forever.' },
  { key: 'A2A_MAX_SESSIONS', group: 'limits', type: 'int', default: 20, min: 1, max: 100, label: 'Open sessions', help: 'Refuses a new terminal session while this many are open.' },
  { key: 'A2A_KEEP_SIGN_INS', group: 'limits', type: 'bool', default: true, label: 'Keep sign-ins alive', help: 'Checks every sign-in once a day while the panel runs. That renews Codex and Antigravity before they get too old, and finds sign-ins that ended.' },
  { key: 'A2A_TASK_MAX_MEMORY_MB', group: 'limits', type: 'int', default: 8192, min: 0, max: 1048576, unit: 'MB', label: 'Memory limit per task', help: 'Stops a task when it and everything it started use more memory than this. 0 turns it off.' },
  { key: 'A2A_TASK_MAX_CPU_PERCENT', group: 'limits', type: 'int', default: 0, min: 0, max: 6400, unit: '%', label: 'Processor limit per task', help: 'Slows a task down when it and everything it started use more than this. 100 is one processor core. 0 turns it off. Not available on Windows.' },
  { key: 'A2A_TASK_LOW_PRIORITY', group: 'limits', type: 'bool', default: true, label: 'Let other programs go first', help: 'Runs agents with a lower processor priority, so your computer stays responsive while they work.' },
  { key: 'A2A_TEAM_ATTEMPTS', group: 'limits', type: 'int', default: 3, min: 1, max: 5, label: 'Tries per team task', help: 'How often a team tries a task that failed: again after a connection problem, on another member after a limit, and with the output of the failed check. 1 never tries again.' },
  { key: 'A2A_TEAM_FIX_ROUNDS', group: 'limits', type: 'int', default: 2, min: 0, max: 3, label: 'Fix rounds after a review', help: 'How often a team fixes what its leader found in the review and is reviewed again. 0 only reports the findings.' },
  { key: 'A2A_UPDATE_CHECK', group: 'updates', type: 'bool', default: true, label: 'Check for updates', help: 'Asks npm or GitHub for a newer version at most every 6 hours and shows the Update button.' },
  { key: 'A2A_NPM_REGISTRY', group: 'updates', type: 'url', default: 'https://registry.npmjs.org', label: 'npm registry', help: 'Registry the update check asks when a2a-panel was installed with npm.' },
  { key: 'A2A_NPM_BIN', group: 'updates', type: 'path', default: '', label: 'npm command', help: 'npm used to install an update. Empty uses the npm next to Node.js.' },
  { key: 'A2A_PLUGIN_MARKET', group: 'updates', type: 'url', default: 'https://raw.githubusercontent.com/CHANDARA-code/a2a-panel/main/plugins/market.json', label: 'Plugin market', help: 'Address of the market.json list that offers plugins.' },
  { key: 'A2A_PLUGIN_MARKETS', group: 'updates', type: 'markets', default: '', label: 'More plugin markets', help: 'Lists of other developers, up to 10, separated by commas. Write owner/repo for a GitHub repository, or the https address of a market.json. a2a-panel does not check their plugins.' },
  { key: 'A2A_TELEGRAM_ENABLED', group: 'telegram', type: 'bool', default: false, label: 'Telegram remote control', help: 'Listen for commands from your Telegram chat and send notifications there.' },
  { key: 'A2A_TELEGRAM_BOT_TOKEN', group: 'telegram', type: 'secret', default: '', pattern: /^\d{5,16}:[\w-]{30,64}$/, hint: 'a Telegram bot token (digits, a colon, then letters)', label: 'Bot token', help: 'From @BotFather. Stored only in settings.json in your data folder, readable only by you.' },
  { key: 'A2A_TELEGRAM_CHAT_ID', group: 'telegram', type: 'chat', default: '', label: 'Chat id', help: 'The only chat the bot listens to and writes to.' },
  { key: 'A2A_TELEGRAM_ALLOWED_USER_IDS', group: 'telegram', type: 'idlist', default: '', label: 'Allowed user ids', help: 'Comma-separated Telegram user ids allowed to send commands and messages. Empty works only for a private chat with the bot; a group chat needs the ids.' },
  { key: 'A2A_TELEGRAM_ALLOW_RUN', group: 'telegram', type: 'bool', default: false, label: 'Allow starting work from Telegram', help: 'Lets /run, /team and the Build button start agents. Messages for your team leader are delivered either way, and the leader decides what to do with them.' },
  { key: 'A2A_TELEGRAM_WORKSPACE', group: 'telegram', type: 'path', default: '', label: 'Workspace for /run', help: 'Absolute path of the project that /run and /team work in, unless a team has its own workspace.' },
  { key: 'A2A_TELEGRAM_NOTIFY_TASKS', group: 'telegram', type: 'bool', default: true, label: 'Tell me when tasks finish', help: 'A message when a task completes, fails or is cancelled.' },
  { key: 'A2A_TELEGRAM_NOTIFY_RUNS', group: 'telegram', type: 'bool', default: true, label: 'Tell me about team runs', help: 'A message with Build and Cancel buttons when a plan is ready, and one when a run ends.' },
  { key: 'A2A_TELEGRAM_TERMINALS', group: 'telegram', type: 'bool', default: false, label: 'Control terminals from Telegram', help: 'Lets you open, read and type into sessions from Telegram, and see and continue your own Claude Code, Codex and Antigravity conversations in the mini app. Needs an unlock code from an authenticator app. Whoever has your Telegram account and that code can run any command on your computers.' },
  { key: 'A2A_TELEGRAM_UNLOCK_MINUTES', group: 'telegram', type: 'int', default: 30, min: 1, max: 480, label: 'Lock terminals again after (minutes)', help: 'Terminal control locks when it was not used for this long.' },
  { key: 'A2A_TELEGRAM_NOTIFY_SESSIONS', group: 'telegram', type: 'bool', default: true, label: 'Tell me about sessions', help: 'A message when a session finishes, fails or waits for you.' },
  { key: 'A2A_TELEGRAM_NOTIFY_ACCOUNTS', group: 'telegram', type: 'bool', default: true, label: 'Tell me about sign-ins', help: 'A message when a sign-in ends within 10 days or stopped working.' },
  { key: 'A2A_MINIAPP_ENABLED', group: 'miniapp', type: 'bool', default: false, label: 'Telegram mini app', help: 'Opens a small control page inside Telegram, through a Cloudflare tunnel or your own server. Only the people allowed to use your bot can open it, and it cannot reach the rest of the panel.' },
  { key: 'A2A_TUNNEL_HOSTNAME', group: 'miniapp', type: 'host', default: '', label: 'Your own address', help: 'Hostname of your Cloudflare tunnel, for example panel.example.com. Empty uses a free temporary address that changes at every start.' },
  { key: 'A2A_TUNNEL_TOKEN', group: 'miniapp', type: 'secret', default: '', pattern: /^[A-Za-z0-9+/_=-]{40,2000}$/, hint: 'a Cloudflare tunnel token', label: 'Tunnel token', help: 'Token of your Cloudflare tunnel. Only needed with your own address. Stored only in settings.json in your data folder, readable only by you.' },
  { key: 'A2A_RELAY_HOST', group: 'miniapp', type: 'host', default: '', label: 'Address of your server', help: 'Hostname of your own server that runs the relay, for example panel.example.com. With it, the mini app does not use Cloudflare.' },
  { key: 'A2A_RELAY_KEY', group: 'miniapp', type: 'secret', default: '', pattern: /^[A-Za-z0-9_-]{32,200}$/, hint: 'a server key (32 to 200 letters, digits, "-" or "_")', label: 'Server key', help: 'The same key as A2A_RELAY_KEY on your server. Stored only in settings.json in your data folder, readable only by you.' },
  { key: 'A2A_MINIAPP_PORT', group: 'miniapp', type: 'int', default: 5189, min: 1024, max: 65535, label: 'Local port of the mini app', help: 'Your own Cloudflare tunnel has to send its traffic to http://localhost and this port. Nothing else on your network can reach it.' },
  { key: 'A2A_APPROVAL_MINUTES', group: 'miniapp', type: 'int', default: 10, min: 1, max: 1440, label: 'Approvals expire after (minutes)', help: 'A request nobody approved in this time is closed and nothing is done.' },
  { key: 'A2A_CLOUDFLARED_BIN', group: 'miniapp', type: 'path', default: '', label: 'cloudflared command', help: 'Program that opens the tunnel. Empty looks for cloudflared on this computer.' },
  { key: 'A2A_TELEGRAM_API', group: 'hidden', type: 'url', default: 'https://api.telegram.org', label: 'Telegram API', help: 'Telegram Bot API base URL.' }
];

const HOST_PATTERN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const BY_KEY = new Map(DEFINITIONS.map((definition) => [definition.key, definition]));

class SettingsError extends Error {
  constructor(message, code = 400) {
    super(message);
    this.code = code;
  }
}

let cache = { mtimeMs: -1, size: -1, values: {} };
let lastStatAt = 0;

function readFile() {
  if (Date.now() - lastStatAt < 1000) return cache.values;
  lastStatAt = Date.now();
  let stat;
  try {
    stat = fs.statSync(SETTINGS_FILE);
  } catch (err) {
    cache = { mtimeMs: -1, size: -1, values: {} };
    return cache.values;
  }
  if (stat.mtimeMs === cache.mtimeMs && stat.size === cache.size) return cache.values;
  let values = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) values = parsed;
  } catch (err) {}
  cache = { mtimeMs: stat.mtimeMs, size: stat.size, values };
  return values;
}

function parseValue(definition, raw) {
  if (definition.type === 'int') {
    const value = typeof raw === 'number' ? raw : parseInt(String(raw).trim(), 10);
    if (!Number.isInteger(value)) throw new SettingsError(`${definition.label} must be a whole number`);
    if (definition.min !== undefined && value < definition.min) throw new SettingsError(`${definition.label} must be at least ${definition.min}`);
    if (definition.max !== undefined && value > definition.max) throw new SettingsError(`${definition.label} must be at most ${definition.max}`);
    return value;
  }
  if (definition.type === 'bool') {
    if (typeof raw === 'boolean') return raw;
    const text = String(raw).trim().toLowerCase();
    if (['1', 'true', 'on', 'yes'].includes(text)) return true;
    if (['0', 'false', 'off', 'no', ''].includes(text)) return false;
    throw new SettingsError(`${definition.label} must be on or off`);
  }
  const text = String(raw === null || raw === undefined ? '' : raw).trim();
  if (definition.type === 'url' && text && !/^https?:\/\/[^\s]+$/.test(text)) throw new SettingsError(`${definition.label} must be an http(s) URL`);
  if (definition.type === 'path' && text && !path.isAbsolute(text)) throw new SettingsError(`${definition.label} must be an absolute path`);
  if (definition.type === 'secret' && text && !definition.pattern.test(text)) throw new SettingsError(`${definition.label} does not look like ${definition.hint}`);
  if (definition.type === 'host' && text && !HOST_PATTERN.test(text)) throw new SettingsError(`${definition.label} must be a hostname like panel.example.com, without https://`);
  if (definition.type === 'chat' && text && !/^-?\d{1,20}$/.test(text)) throw new SettingsError(`${definition.label} must be a number (group chat ids start with -)`);
  if (definition.type === 'idlist' && text && !/^\d{1,20}(\s*,\s*\d{1,20})*$/.test(text)) throw new SettingsError(`${definition.label} must be numbers separated by commas`);
  if (definition.type === 'markets') {
    try {
      return marketAddresses(text).join(',');
    } catch (err) {
      throw new SettingsError(`${definition.label}: ${err.message}`);
    }
  }
  if (text.length > (definition.type === 'secret' ? 2000 : 1000)) throw new SettingsError(`${definition.label} is too long`);
  if (definition.type === 'host') return text.toLowerCase();
  return definition.type === 'idlist' ? text.split(',').map((id) => id.trim()).join(',') : text;
}

function source(key) {
  const env = process.env[key];
  if (env !== undefined && env !== '') return 'env';
  return Object.prototype.hasOwnProperty.call(readFile(), key) ? 'file' : 'default';
}

function get(key) {
  const definition = BY_KEY.get(key);
  if (!definition) throw new Error(`Unknown setting ${key}`);
  const from = source(key);
  try {
    if (from === 'env') return parseEnv(definition, process.env[key]);
    if (from === 'file') return parseValue(definition, readFile()[key]);
  } catch (err) {}
  return definition.default;
}

function parseEnv(definition, raw) {
  try {
    return parseValue(definition, raw);
  } catch (err) {
    const text = String(raw).trim();
    if (definition.type === 'int' && /^-?\d+$/.test(text)) {
      const value = parseInt(text, 10);
      return Math.min(definition.max ?? value, Math.max(definition.min ?? value, value));
    }
    if (definition.type === 'path' && text && text.length <= 1000) return text;
    throw err;
  }
}

function describe() {
  return DEFINITIONS.filter((definition) => definition.group !== 'hidden').map((definition) => {
    const from = source(definition.key);
    const value = get(definition.key);
    const secret = definition.type === 'secret';
    return {
      key: definition.key,
      group: definition.group,
      type: definition.type,
      label: definition.label,
      help: definition.help,
      unit: definition.unit || null,
      min: definition.min,
      max: definition.max,
      default: secret ? '' : definition.default,
      value: secret ? '' : value,
      isSet: secret ? Boolean(value) : undefined,
      source: from
    };
  });
}

function check(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new SettingsError('Send an object of settings to change');
  const parsed = {};
  for (const [key, raw] of Object.entries(patch)) {
    const definition = BY_KEY.get(key);
    if (!definition || definition.group === 'hidden') throw new SettingsError(`Unknown setting ${key}`);
    if (source(key) === 'env') throw new SettingsError(`${definition.label} is set by the environment variable ${key}; change it there`, 409);
    if (raw === null) {
      parsed[key] = null;
      continue;
    }
    parsed[key] = parseValue(definition, raw);
  }
  return parsed;
}

function update(patch) {
  const checked = check(patch);
  const next = { ...readFile() };
  for (const [key, value] of Object.entries(checked)) {
    if (value === null) delete next[key];
    else next[key] = value;
  }
  fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true, mode: 0o700 });
  const temp = `${SETTINGS_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  replaceFile(temp, SETTINGS_FILE);
  fs.chmodSync(SETTINGS_FILE, 0o600);
  lastStatAt = 0;
  return describe();
}

module.exports = { DEFINITIONS, SettingsError, get, describe, check, update, SETTINGS_FILE };
