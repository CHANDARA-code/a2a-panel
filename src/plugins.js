const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');
const settings = require('./settings');
const { replaceFile, isWindows } = require('./platform');
const { VERSION_PATTERN } = require('./updates');
const { guardPage, pageProblem } = require('./plugin-guard');

const PLUGINS_DIR = process.env.A2A_PLUGINS_DIR || path.join(DATA_DIR, 'installed-plugins');
const ID_PATTERN = /^(?=.*[a-z])[a-z0-9][a-z0-9-]{2,39}$/;
const ACCENT_PATTERN = /^#[0-9a-fA-F]{6}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const CONTROL_PATTERN = /[\x00-\x1f\x7f]/;
const ART_CONTROL_PATTERN = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const KNOWN_READS = new Set(['tasks', 'titles', 'sessions', 'approvals', 'accounts']);
const SERVICE_PATTERN = /^[a-z0-9][a-z0-9-]{1,39}$/;
const MAX_SERVICES = 10;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_HTML_BYTES = 1024 * 1024;
const MAX_MARKET_BYTES = 1024 * 1024;
const MAX_ART_BYTES = 12 * 1024;
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_MARKET_PLUGINS = 500;
const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = 10000;
const MARKET_CACHE_TTL_MS = 10 * 60 * 1000;
const REFRESH_MIN_INTERVAL_MS = 5000;
const MAX_CACHE_URLS = 20;
const SOURCES = new Set(['market', 'local']);
const LEFTOVER_PATTERN = /^\.([a-z0-9][a-z0-9-]{2,39})\.(tmp|old|gone)-(\d{13})-/;
const LEFTOVER_MS = 60 * 1000;

class PluginError extends Error {
  constructor(message, code = 400) {
    super(message);
    this.code = code;
  }
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
const marketCache = new Map();
const pendingInstalls = new Map();

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function checkPage(buf, code = 400) {
  let html;
  try {
    html = utf8Decoder.decode(buf);
  } catch (err) {
    throw new PluginError('index.html must be valid UTF-8 text', code);
  }
  const problem = pageProblem(html);
  if (problem) throw new PluginError(problem, code);
  return html;
}

function checkText(value, field, min, max) {
  if (typeof value !== 'string') throw new PluginError(`${field} must be text`, 400);
  if (CONTROL_PATTERN.test(value)) throw new PluginError(`${field} cannot contain control characters`, 400);
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw new PluginError(`${field} must be ${min} to ${max} characters`, 400);
  }
  return trimmed;
}

function checkServices(raw) {
  if (raw === undefined || raw === null) return [];
  const valid = Array.isArray(raw) && raw.length <= MAX_SERVICES && raw.every((id) => typeof id === 'string' && SERVICE_PATTERN.test(id));
  if (!valid) throw new PluginError(`services must be a list of up to ${MAX_SERVICES} service ids, like openrouter`, 400);
  return [...new Set(raw)];
}

function checkManifest(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PluginError('Manifest must be a JSON object', 400);
  }
  if (typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id)) {
    throw new PluginError('id must be 3 to 40 lowercase letters, digits or "-", with at least one letter and no "-" at the start', 400);
  }
  const name = checkText(raw.name, 'name', 1, 40);
  if (typeof raw.version !== 'string' || raw.version.length > 40 || !VERSION_PATTERN.test(raw.version)) {
    throw new PluginError('version must look like 1.2.0', 400);
  }
  const summary = checkText(raw.summary, 'summary', 1, 160);
  const author = checkText(raw.author, 'author', 1, 60);
  const license = checkText(raw.license, 'license', 1, 60);

  let homepage = null;
  if (raw.homepage !== undefined && raw.homepage !== null) {
    if (typeof raw.homepage !== 'string' || CONTROL_PATTERN.test(raw.homepage)) {
      throw new PluginError('homepage must be an https:// address', 400);
    }
    const trimmed = raw.homepage.trim();
    if (!trimmed || trimmed.length > 500) {
      throw new PluginError('homepage must be an https:// address', 400);
    }
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch (err) {
      throw new PluginError('homepage must be an https:// address', 400);
    }
    if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) {
      throw new PluginError('homepage must be an https:// address', 400);
    }
    homepage = trimmed;
  }

  if (!Array.isArray(raw.reads)) {
    throw new PluginError('reads must be a list', 400);
  }
  const reads = [];
  const seenReads = new Set();
  for (const item of raw.reads) {
    if (typeof item !== 'string' || !KNOWN_READS.has(item)) {
      throw new PluginError('reads may contain only tasks, titles, sessions, approvals or accounts', 400);
    }
    if (!seenReads.has(item)) {
      seenReads.add(item);
      reads.push(item);
    }
  }

  const services = checkServices(raw.services);
  if (seenReads.has('accounts') && !services.length) {
    throw new PluginError('a plugin that reads accounts must name its services', 400);
  }

  let accent = null;
  if (raw.accent !== undefined && raw.accent !== null) {
    if (typeof raw.accent !== 'string' || !ACCENT_PATTERN.test(raw.accent)) {
      throw new PluginError('accent must be a hex colour like #d46f49', 400);
    }
    accent = raw.accent;
  }

  let art = null;
  if (raw.art !== undefined && raw.art !== null) {
    if (typeof raw.art !== 'string' || ART_CONTROL_PATTERN.test(raw.art)) {
      throw new PluginError('art must be an SVG image', 400);
    }
    const trimmed = raw.art.trim();
    if (!trimmed.startsWith('<svg')) {
      throw new PluginError('art must start with <svg', 400);
    }
    if (Buffer.byteLength(trimmed, 'utf-8') > MAX_ART_BYTES) {
      throw new PluginError('art must be at most 12 KB', 400);
    }
    art = trimmed;
  }

  return {
    id: raw.id,
    name,
    version: raw.version,
    summary,
    author,
    license,
    homepage,
    reads,
    services,
    accent,
    art
  };
}

function parseAllowedUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (err) {
    throw new PluginError('Invalid market address', 502);
  }
  if (parsed.username || parsed.password) {
    throw new PluginError('Market address must not include credentials', 502);
  }
  if (parsed.protocol === 'https:') return parsed;
  if (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) return parsed;
  throw new PluginError('Only https addresses are allowed (http is allowed only for localhost)', 502);
}

function shortErrorMessage(err) {
  if (!err) return 'Could not reach market';
  if (err instanceof PluginError) return err.message;
  if (err.name === 'AbortError') return 'Request timed out';
  const cause = err.cause && (err.cause.code || err.cause.message);
  if (cause) return `Could not reach market (${String(cause).slice(0, 80)})`;
  return String(err.message || 'Could not reach market').split('\n')[0].slice(0, 120);
}

async function fetchLimited(rawUrl, limitBytes, accept) {
  let current = parseAllowedUrl(rawUrl).toString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const res = await fetch(current, {
        headers: accept ? { accept } : undefined,
        redirect: 'manual',
        signal: controller.signal
      });
      if (REDIRECT_STATUSES.has(res.status)) {
        if (res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => {});
        const location = res.headers.get('location');
        if (!location) throw new PluginError('Redirect response had no location', 502);
        if (hop === MAX_REDIRECTS) throw new PluginError('Too many redirects', 502);
        let nextUrl;
        try {
          nextUrl = new URL(location, current).toString();
        } catch (err) {
          throw new PluginError('Invalid redirect address', 502);
        }
        current = parseAllowedUrl(nextUrl).toString();
        continue;
      }
      if (res.url) parseAllowedUrl(res.url);
      if (!res.ok) {
        if (res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => {});
        throw new PluginError(`Market answered ${res.status}`, 502);
      }
      if (!res.body) return Buffer.alloc(0);
      const chunks = [];
      let total = 0;
      for await (const chunk of res.body) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > limitBytes) {
          controller.abort();
          throw new PluginError(`Response is larger than ${limitBytes} bytes`, 502);
        }
        chunks.push(buf);
      }
      return Buffer.concat(chunks, total);
    }
    throw new PluginError('Too many redirects', 502);
  } catch (err) {
    if (err instanceof PluginError) throw err;
    throw new PluginError(shortErrorMessage(err), 502);
  } finally {
    clearTimeout(timer);
  }
}

function parseMarketPayload(buf) {
  let data;
  try {
    data = JSON.parse(buf.toString('utf-8'));
  } catch (err) {
    throw new PluginError('Market list is not valid JSON', 502);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.schema !== 1 || !Array.isArray(data.plugins)) {
    throw new PluginError('Market list has an unsupported format', 502);
  }
  const seen = new Set();
  const valid = [];
  for (const item of data.plugins) {
    if (valid.length >= MAX_MARKET_PLUGINS) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    let manifest;
    try {
      manifest = checkManifest(item);
    } catch (err) {
      continue;
    }
    if (seen.has(manifest.id)) continue;
    if (!Number.isInteger(item.bytes) || item.bytes < 0 || item.bytes > MAX_HTML_BYTES) continue;
    if (typeof item.sha256 !== 'string' || !SHA256_PATTERN.test(item.sha256)) continue;
    seen.add(manifest.id);
    valid.push({
      ...manifest,
      bytes: item.bytes,
      sha256: item.sha256
    });
  }
  return valid;
}

function marketUrl() {
  return String(settings.get('A2A_PLUGIN_MARKET') || '').trim();
}

function getCacheEntry(url) {
  let entry = marketCache.get(url);
  if (!entry) {
    if (marketCache.size >= MAX_CACHE_URLS) {
      const oldest = marketCache.keys().next().value;
      if (oldest !== undefined) marketCache.delete(oldest);
    }
    entry = {
      plugins: [],
      fetchedAt: null,
      checkedAt: 0,
      state: 'ok',
      error: null,
      pending: null
    };
    marketCache.set(url, entry);
  }
  return entry;
}

function marketSnapshot(url, entry) {
  return {
    url,
    state: entry.state,
    error: entry.error,
    fetchedAt: entry.fetchedAt,
    plugins: entry.plugins.slice()
  };
}

async function market({ refresh = false } = {}) {
  const url = marketUrl();
  if (!url) {
    return { url: '', state: 'error', error: 'Plugin market address is empty', fetchedAt: null, plugins: [] };
  }
  const entry = getCacheEntry(url);
  if (entry.pending) {
    await entry.pending;
    return marketSnapshot(url, entry);
  }
  const age = entry.checkedAt ? Date.now() - entry.checkedAt : Infinity;
  const minAge = refresh || entry.state === 'error' ? REFRESH_MIN_INTERVAL_MS : MARKET_CACHE_TTL_MS;
  if (age < minAge) {
    return marketSnapshot(url, entry);
  }
  entry.pending = (async () => {
    try {
      const buf = await fetchLimited(url, MAX_MARKET_BYTES, 'application/json');
      const plugins = parseMarketPayload(buf);
      entry.plugins = plugins;
      entry.fetchedAt = new Date().toISOString();
      entry.checkedAt = Date.now();
      entry.state = 'ok';
      entry.error = null;
    } catch (err) {
      entry.checkedAt = Date.now();
      entry.state = 'error';
      entry.error = shortErrorMessage(err);
    } finally {
      entry.pending = null;
    }
  })();
  await entry.pending;
  return marketSnapshot(url, entry);
}

function readInstalledEntry(id) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) return null;
  const dir = path.join(PLUGINS_DIR, id);
  let dirStat;
  try {
    dirStat = fs.lstatSync(dir);
  } catch (err) {
    return null;
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;

  const manifestPath = path.join(dir, 'plugin.json');
  const htmlPath = path.join(dir, 'index.html');
  let manifestStat;
  let htmlStat;
  try {
    manifestStat = fs.lstatSync(manifestPath);
    htmlStat = fs.lstatSync(htmlPath);
  } catch (err) {
    return null;
  }
  if (manifestStat.isSymbolicLink() || !manifestStat.isFile() || manifestStat.size > MAX_MANIFEST_BYTES) return null;
  if (htmlStat.isSymbolicLink() || !htmlStat.isFile() || htmlStat.size > MAX_HTML_BYTES) return null;

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  } catch (err) {
    return null;
  }
  let manifest;
  try {
    manifest = checkManifest(raw);
  } catch (err) {
    return null;
  }
  if (manifest.id !== id) return null;
  if (!Number.isInteger(raw.bytes) || raw.bytes < 0 || raw.bytes > MAX_HTML_BYTES) return null;
  if (typeof raw.sha256 !== 'string' || !SHA256_PATTERN.test(raw.sha256)) return null;
  if (typeof raw.source !== 'string' || !SOURCES.has(raw.source)) return null;
  if (typeof raw.installedAt !== 'string' || !raw.installedAt) return null;

  return {
    ...manifest,
    bytes: raw.bytes,
    sha256: raw.sha256,
    source: raw.source,
    installedAt: raw.installedAt
  };
}

const hiddenFolder = (id, kind) => path.join(PLUGINS_DIR, `.${id}.${kind}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);

function repairLeftovers(entries) {
  let restored = false;
  for (const name of entries) {
    const [, id, kind, at] = name.match(LEFTOVER_PATTERN) || [];
    if (!id || Date.now() - Number(at) < LEFTOVER_MS) continue;
    const folder = path.join(PLUGINS_DIR, name);
    try {
      if (kind === 'old' && !fs.existsSync(path.join(PLUGINS_DIR, id))) {
        replaceFile(folder, path.join(PLUGINS_DIR, id));
        restored = true;
      } else {
        fs.rmSync(folder, { recursive: true, force: true });
      }
    } catch (err) {}
  }
  return restored;
}

function list() {
  let entries;
  try {
    entries = fs.readdirSync(PLUGINS_DIR);
    if (repairLeftovers(entries)) entries = fs.readdirSync(PLUGINS_DIR);
  } catch (err) {
    return [];
  }
  const items = [];
  for (const name of entries) {
    if (!ID_PATTERN.test(name)) continue;
    const item = readInstalledEntry(name);
    if (item) items.push(item);
  }
  items.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return items;
}

function safeChmod(target, mode) {
  if (isWindows) return;
  try {
    fs.chmodSync(target, mode);
  } catch (err) {}
}

function writePluginAtomic(manifest, htmlBuf, source) {
  const bytes = htmlBuf.length;
  const sha256 = sha256Hex(htmlBuf);
  const installedAt = new Date().toISOString();
  const record = {
    ...manifest,
    bytes,
    sha256,
    source,
    installedAt
  };

  fs.mkdirSync(PLUGINS_DIR, { recursive: true, mode: 0o700 });
  safeChmod(PLUGINS_DIR, 0o700);

  const targetDir = path.join(PLUGINS_DIR, manifest.id);
  let targetStat = null;
  try {
    targetStat = fs.lstatSync(targetDir);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (targetStat && targetStat.isSymbolicLink()) {
    throw new PluginError('Plugin folder cannot be a symbolic link', 400);
  }

  const stageDir = hiddenFolder(manifest.id, 'tmp');
  const backupDir = hiddenFolder(manifest.id, 'old');
  let movedOld = false;

  try {
    fs.mkdirSync(stageDir, { mode: 0o700 });
    safeChmod(stageDir, 0o700);
    const stageManifest = path.join(stageDir, 'plugin.json');
    const stageHtml = path.join(stageDir, 'index.html');
    fs.writeFileSync(stageManifest, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
    safeChmod(stageManifest, 0o600);
    fs.writeFileSync(stageHtml, htmlBuf, { mode: 0o600 });
    safeChmod(stageHtml, 0o600);

    if (targetStat) {
      replaceFile(targetDir, backupDir);
      movedOld = true;
    }
    replaceFile(stageDir, targetDir);
    if (movedOld) {
      fs.rmSync(backupDir, { recursive: true, force: true });
    }
    return record;
  } catch (err) {
    if (movedOld && !fs.existsSync(targetDir) && fs.existsSync(backupDir)) {
      try {
        replaceFile(backupDir, targetDir);
      } catch (restoreErr) {}
    }
    try {
      fs.rmSync(stageDir, { recursive: true, force: true });
    } catch (cleanErr) {}
    throw err;
  }
}

async function runInstall(id) {
  const folder = path.join(PLUGINS_DIR, id);
  const isUpdate = fs.existsSync(folder);
  const catalog = await market();
  const entry = catalog.plugins.find((item) => item.id === id);
  if (!entry) {
    if (catalog.state === 'error' && !catalog.plugins.length) {
      throw new PluginError(catalog.error || 'Could not load plugin market', 502);
    }
    throw new PluginError(`Plugin "${id}" was not found in the market`, 404);
  }
  const pageUrl = new URL(`${id}/index.html`, catalog.url).toString();
  const buf = await fetchLimited(pageUrl, MAX_HTML_BYTES, 'text/html');
  if (buf.length !== entry.bytes) {
    throw new PluginError('Downloaded file size does not match the market list', 502);
  }
  if (sha256Hex(buf) !== entry.sha256) {
    throw new PluginError('Downloaded file checksum does not match the market list', 502);
  }
  checkPage(buf, 502);
  const manifest = checkManifest(entry);
  if (isUpdate && !fs.existsSync(folder)) {
    throw new PluginError(`Plugin "${id}" was removed while its update was loading`, 409);
  }
  return writePluginAtomic(manifest, buf, 'market');
}

function install(id) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    return Promise.reject(new PluginError('Invalid plugin id', 400));
  }
  const existing = pendingInstalls.get(id);
  if (existing) return existing;
  const task = runInstall(id).finally(() => {
    if (pendingInstalls.get(id) === task) pendingInstalls.delete(id);
  });
  pendingInstalls.set(id, task);
  return task;
}

function addFolder(folder) {
  if (typeof folder !== 'string' || !folder.trim()) {
    throw new PluginError('Folder path is required', 400);
  }
  const resolved = path.resolve(folder);
  let folderStat;
  try {
    folderStat = fs.lstatSync(resolved);
  } catch (err) {
    if (err.code === 'ENOENT') throw new PluginError('Folder not found', 404);
    throw new PluginError('Could not read folder', 400);
  }
  if (folderStat.isSymbolicLink()) {
    throw new PluginError('Plugin folder cannot be a symbolic link', 400);
  }
  if (!folderStat.isDirectory()) {
    throw new PluginError('Path is not a folder', 400);
  }

  const manifestPath = path.join(resolved, 'plugin.json');
  const htmlPath = path.join(resolved, 'index.html');

  let manifestStat;
  try {
    manifestStat = fs.lstatSync(manifestPath);
  } catch (err) {
    if (err.code !== 'ENOENT') throw new PluginError('Could not read folder. Check its access rights.', 400);
    throw new PluginError('plugin.json not found in folder', 400);
  }
  if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
    throw new PluginError('plugin.json must be a regular file', 400);
  }
  if (manifestStat.size > MAX_MANIFEST_BYTES) {
    throw new PluginError('plugin.json is too large', 400);
  }

  let htmlStat;
  try {
    htmlStat = fs.lstatSync(htmlPath);
  } catch (err) {
    throw new PluginError('index.html not found in folder', 400);
  }
  if (htmlStat.isSymbolicLink() || !htmlStat.isFile()) {
    throw new PluginError('index.html must be a regular file', 400);
  }
  if (htmlStat.size > MAX_HTML_BYTES) {
    throw new PluginError('index.html is larger than 1 MB', 400);
  }

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  } catch (err) {
    throw new PluginError('plugin.json is not valid JSON', 400);
  }
  const manifest = checkManifest(raw);
  const buf = fs.readFileSync(htmlPath);
  if (buf.length > MAX_HTML_BYTES) {
    throw new PluginError('index.html is larger than 1 MB', 400);
  }
  checkPage(buf, 400);

  return writePluginAtomic(manifest, buf, 'local');
}

function remove(id) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    throw new PluginError('Invalid plugin id', 400);
  }
  const root = path.resolve(PLUGINS_DIR);
  const target = path.resolve(root, id);
  if (path.dirname(target) !== root) {
    throw new PluginError('Invalid plugin id', 400);
  }
  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch (err) {
    if (err.code === 'ENOENT') throw new PluginError(`Plugin "${id}" is not installed`, 404);
    throw err;
  }
  if (stat.isSymbolicLink()) {
    throw new PluginError('Refusing to remove a symbolic link', 400);
  }
  if (!stat.isDirectory()) {
    throw new PluginError(`Plugin "${id}" is not installed`, 404);
  }
  for (const name of fs.readdirSync(root)) {
    const [, owner, kind] = name.match(LEFTOVER_PATTERN) || [];
    if (owner === id && kind === 'old') fs.rmSync(path.join(root, name), { recursive: true, force: true });
  }
  const removedDir = hiddenFolder(id, 'gone');
  replaceFile(target, removedDir);
  try {
    fs.rmSync(removedDir, { recursive: true, force: true });
  } catch (err) {}
  pendingInstalls.delete(id);
  return { removed: true };
}

function page(id) {
  const entry = readInstalledEntry(id);
  if (!entry) return null;
  const htmlPath = path.join(PLUGINS_DIR, id, 'index.html');
  let stat;
  try {
    stat = fs.lstatSync(htmlPath);
  } catch (err) {
    return null;
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_HTML_BYTES) return null;
  let buf;
  try {
    buf = fs.readFileSync(htmlPath);
  } catch (err) {
    return null;
  }
  if (buf.length !== entry.bytes) return null;
  if (sha256Hex(buf) !== entry.sha256) return null;
  try {
    return guardPage(checkPage(buf));
  } catch (err) {
    return null;
  }
}

module.exports = {
  PLUGINS_DIR,
  ID_PATTERN,
  MAX_HTML_BYTES,
  PluginError,
  checkManifest,
  list,
  market,
  install,
  addFolder,
  remove,
  page,
  sha256Hex,
  checkPage
};
