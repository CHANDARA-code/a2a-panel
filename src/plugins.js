const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');
const settings = require('./settings');
const { replaceFile, isWindows } = require('./platform');
const { VERSION_PATTERN } = require('./updates');
const { guardPage, pageProblem } = require('./plugin-guard');
const { MAX_MARKETS, marketAddress, marketLabel } = require('./plugin-markets');

const PLUGINS_DIR = process.env.A2A_PLUGINS_DIR || path.join(DATA_DIR, 'installed-plugins');
const ID_PATTERN = /^(?=.*[a-z])[a-z0-9][a-z0-9-]{2,39}$/;
const ACCENT_PATTERN = /^#[0-9a-fA-F]{6}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const CONTROL_PATTERN = /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/;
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
const ADDED_RETRY_MS = 60 * 1000;
const ADDED_WAIT_MS = 1500;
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

function checkId(raw) {
  if (typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id)) {
    throw new PluginError('id must be 3 to 40 lowercase letters, digits or "-", with at least one letter and no "-" at the start', 400);
  }
  return raw.id;
}

function checkVersion(raw) {
  if (typeof raw.version !== 'string' || raw.version.length > 40 || !VERSION_PATTERN.test(raw.version)) {
    throw new PluginError('version must look like 1.2.0', 400);
  }
  return raw.version;
}

function checkHomepage(raw) {
  if (raw.homepage === undefined || raw.homepage === null) return null;
  const refuse = () => new PluginError('homepage must be an https:// address', 400);
  if (typeof raw.homepage !== 'string' || CONTROL_PATTERN.test(raw.homepage)) throw refuse();
  const trimmed = raw.homepage.trim();
  if (!trimmed || trimmed.length > 500) throw refuse();
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (err) {
    throw refuse();
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) throw refuse();
  return trimmed;
}

function checkReads(raw) {
  if (!Array.isArray(raw.reads)) throw new PluginError('reads must be a list', 400);
  if (!raw.reads.every((item) => typeof item === 'string' && KNOWN_READS.has(item))) {
    throw new PluginError('reads may contain only tasks, titles, sessions, approvals or accounts', 400);
  }
  return [...new Set(raw.reads)];
}

function checkServices(raw) {
  const list = raw.services ?? [];
  const valid = Array.isArray(list) && list.length <= MAX_SERVICES && list.every((id) => typeof id === 'string' && SERVICE_PATTERN.test(id));
  if (!valid) throw new PluginError(`services must be a list of up to ${MAX_SERVICES} service ids, like openrouter`, 400);
  if (!list.length && Array.isArray(raw.reads) && raw.reads.includes('accounts')) {
    throw new PluginError('a plugin that reads accounts must name its services', 400);
  }
  return [...new Set(list)];
}

function checkAccent(raw) {
  if (raw.accent === undefined || raw.accent === null) return null;
  if (typeof raw.accent !== 'string' || !ACCENT_PATTERN.test(raw.accent)) {
    throw new PluginError('accent must be a hex colour like #d46f49', 400);
  }
  return raw.accent;
}

function checkArt(raw) {
  if (raw.art === undefined || raw.art === null) return null;
  if (typeof raw.art !== 'string' || ART_CONTROL_PATTERN.test(raw.art)) {
    throw new PluginError('art must be an SVG image', 400);
  }
  const trimmed = raw.art.trim();
  if (!trimmed.startsWith('<svg')) throw new PluginError('art must start with <svg', 400);
  if (Buffer.byteLength(trimmed, 'utf-8') > MAX_ART_BYTES) throw new PluginError('art must be at most 12 KB', 400);
  return trimmed;
}

const MANIFEST_FIELDS = [
  ['id', checkId],
  ['name', (raw) => checkText(raw.name, 'name', 1, 40)],
  ['version', checkVersion],
  ['summary', (raw) => checkText(raw.summary, 'summary', 1, 160)],
  ['author', (raw) => checkText(raw.author, 'author', 1, 60)],
  ['license', (raw) => checkText(raw.license, 'license', 1, 60)],
  ['homepage', checkHomepage],
  ['reads', checkReads],
  ['services', checkServices],
  ['accent', checkAccent],
  ['art', checkArt]
];

function checkObject(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new PluginError('Manifest must be a JSON object', 400);
}

function checkManifest(raw) {
  checkObject(raw);
  return Object.fromEntries(MANIFEST_FIELDS.map(([field, check]) => [field, check(raw)]));
}

function manifestProblems(raw) {
  const problems = [];
  const attempt = (check) => {
    try {
      check(raw);
      return true;
    } catch (err) {
      problems.push(err.message);
      return false;
    }
  };
  if (attempt(checkObject)) for (const [, check] of MANIFEST_FIELDS) attempt(check);
  return problems;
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
  let ignored = 0;
  for (const item of data.plugins) {
    let manifest = null;
    try {
      manifest = checkManifest(item);
    } catch (err) {}
    const sound = manifest && !seen.has(manifest.id) && valid.length < MAX_MARKET_PLUGINS
      && Number.isInteger(item.bytes) && item.bytes >= 0 && item.bytes <= MAX_HTML_BYTES
      && typeof item.sha256 === 'string' && SHA256_PATTERN.test(item.sha256);
    if (!sound) {
      ignored++;
      continue;
    }
    seen.add(manifest.id);
    valid.push({ ...manifest, bytes: item.bytes, sha256: item.sha256 });
  }
  return { plugins: valid, ignored };
}

function marketUrl() {
  return String(settings.get('A2A_PLUGIN_MARKET') || '').trim();
}

function isMainMarket(url) {
  const main = marketUrl();
  if (url === main) return true;
  try {
    return url === marketAddress(main);
  } catch (err) {
    return false;
  }
}

function addedMarkets() {
  return String(settings.get('A2A_PLUGIN_MARKETS') || '').split(',').filter((url) => url && !isMainMarket(url));
}

function originOf(plugin) {
  return plugin.market && !isMainMarket(plugin.market) ? plugin.market : null;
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
      ignored: 0,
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
    state: entry.pending ? 'loading' : entry.state,
    error: entry.pending ? null : entry.error,
    fetchedAt: entry.fetchedAt,
    ignored: entry.ignored,
    plugins: entry.plugins.slice()
  };
}

async function loadMarket(url, refresh, retryMs) {
  const entry = getCacheEntry(url);
  if (entry.pending) return entry.pending;
  const age = entry.checkedAt ? Date.now() - entry.checkedAt : Infinity;
  const minAge = refresh ? REFRESH_MIN_INTERVAL_MS : entry.state === 'error' ? retryMs : MARKET_CACHE_TTL_MS;
  if (age < minAge) return undefined;
  entry.pending = (async () => {
    try {
      const buf = await fetchLimited(url, MAX_MARKET_BYTES, 'application/json');
      Object.assign(entry, parseMarketPayload(buf));
      entry.fetchedAt = new Date().toISOString();
      entry.state = 'ok';
      entry.error = null;
    } catch (err) {
      entry.state = 'error';
      entry.error = shortErrorMessage(err);
    } finally {
      entry.checkedAt = Date.now();
      entry.pending = null;
    }
  })();
  return entry.pending;
}

async function market({ refresh = false } = {}) {
  const url = marketUrl();
  if (!url) {
    return { url: '', state: 'error', error: 'Plugin market address is empty', fetchedAt: null, ignored: 0, plugins: [] };
  }
  await loadMarket(url, refresh, REFRESH_MIN_INTERVAL_MS);
  return marketSnapshot(url, getCacheEntry(url));
}

function withoutTakenIds(main, added) {
  const taken = new Set(main.plugins.map((item) => item.id));
  const origins = new Map(list().filter((item) => item.source === 'market').map((item) => [item.id, originOf(item)]));
  return added.map((snapshot) => {
    const free = (item) => origins.get(item.id) === snapshot.url || !taken.has(item.id);
    const offered = snapshot.plugins.filter(free);
    const skipped = snapshot.plugins.filter((item) => !free(item)).map((item) => item.id);
    for (const item of offered) taken.add(item.id);
    return { ...snapshot, label: marketLabel(snapshot.url), plugins: offered, skipped };
  });
}

async function markets({ refresh = false, waitMs = 0, onLate = null } = {}) {
  const urls = addedMarkets();
  const loading = Promise.all(urls.map((url) => loadMarket(url, refresh, ADDED_RETRY_MS)));
  const main = await market({ refresh });
  let timer = null;
  const inTime = await Promise.race([
    loading.then(() => true),
    ...(waitMs ? [new Promise((resolve) => { timer = setTimeout(resolve, waitMs, false); })] : [])
  ]);
  clearTimeout(timer);
  if (!inTime && onLate) loading.then(onLate);
  return { main, added: withoutTakenIds(main, urls.map((url) => marketSnapshot(url, getCacheEntry(url)))) };
}

function readAddress(raw) {
  try {
    return marketAddress(raw);
  } catch (err) {
    throw new PluginError(err.message, 400);
  }
}

function saveMarkets(urls) {
  settings.update({ A2A_PLUGIN_MARKETS: urls.length ? urls.join(',') : null });
}

async function addMarket(raw, { cancelled = () => false } = {}) {
  const url = readAddress(raw);
  const label = marketLabel(url);
  const refuseKnown = () => {
    if (isMainMarket(url)) throw new PluginError('This is already your main market', 409);
    if (addedMarkets().includes(url)) throw new PluginError(`${label} is already in your list of markets`, 409);
    if (addedMarkets().length >= MAX_MARKETS) throw new PluginError(`You can add up to ${MAX_MARKETS} markets. Remove one first`, 409);
    settings.check({ A2A_PLUGIN_MARKETS: url });
  };
  refuseKnown();
  await loadMarket(url, true, 0);
  const snapshot = marketSnapshot(url, getCacheEntry(url));
  if (snapshot.state === 'error') {
    const hint = snapshot.error === 'Market answered 404' ? '. There must be a public market.json at that address' : '';
    throw new PluginError(`${label} could not be added: ${snapshot.error}${hint}`, 502);
  }
  if (cancelled()) throw new PluginError('Cancelled. Nothing was added', 409);
  refuseKnown();
  saveMarkets([...addedMarkets(), url]);
  const { added } = await markets({ waitMs: ADDED_WAIT_MS });
  return added.find((item) => item.url === url) || { ...snapshot, label, skipped: [] };
}

function removeMarket(raw) {
  const url = readAddress(raw);
  const label = marketLabel(url);
  const current = addedMarkets();
  if (!current.includes(url)) throw new PluginError(`${label} is not in your list of markets`, 404);
  saveMarkets(current.filter((item) => item !== url));
  marketCache.delete(url);
  return { url, label, kept: list().filter((item) => item.source === 'market' && originOf(item) === url).map((item) => item.id) };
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
  if (raw.market !== undefined && raw.market !== null && typeof raw.market !== 'string') return null;

  return {
    ...manifest,
    bytes: raw.bytes,
    sha256: raw.sha256,
    source: raw.source,
    market: raw.market || null,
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

function writePluginAtomic(manifest, htmlBuf, source, market = null) {
  const bytes = htmlBuf.length;
  const sha256 = sha256Hex(htmlBuf);
  const installedAt = new Date().toISOString();
  const record = {
    ...manifest,
    bytes,
    sha256,
    source,
    market,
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

function marketOfInstalled(id) {
  const current = readInstalledEntry(id);
  return current && current.source === 'market' ? originOf(current) : undefined;
}

function describe(plugin) {
  const market = originOf(plugin);
  return { ...plugin, market, marketLabel: market && marketLabel(market) };
}

const nameOfMarket = (url) => (url ? marketLabel(url) : 'the main market');

function offerIn(snapshot, id) {
  const entry = snapshot.plugins.find((item) => item.id === id);
  if (entry) return { entry, url: snapshot.url };
  if (snapshot.state === 'error' && !snapshot.plugins.length) {
    throw new PluginError(snapshot.error || 'Could not load plugin market', 502);
  }
  throw new PluginError(`Plugin "${id}" was not found in the market`, 404);
}

async function offerFrom(id, url) {
  if (!url) return offerIn(await market(), id);
  await loadMarket(url, false, REFRESH_MIN_INTERVAL_MS);
  return offerIn(marketSnapshot(url, getCacheEntry(url)), id);
}

async function findOffer(id, wanted, origin) {
  const added = addedMarkets();
  if (wanted && !added.includes(wanted)) {
    throw new PluginError(`${marketLabel(wanted)} is not in your list of markets. Add it first`, 404);
  }
  if (origin !== undefined) {
    if (wanted !== undefined && wanted !== origin) {
      throw new PluginError(`"${id}" is installed from ${nameOfMarket(origin)}. Remove it first to install the one from ${nameOfMarket(wanted)}`, 409);
    }
    if (origin && !added.includes(origin)) {
      throw new PluginError(`"${id}" came from ${marketLabel(origin)}, which is no longer in your list of markets. Add that market again, or remove the plugin`, 409);
    }
    return offerFrom(id, origin);
  }
  if (wanted === null || !added.length) return offerFrom(id, null);
  const { main, added: others } = await markets();
  if (wanted) {
    const chosen = others.find((item) => item.url === wanted);
    if (chosen.skipped.includes(id)) {
      throw new PluginError(`Another market already has a plugin with the id "${id}", so the one from ${chosen.label} cannot be installed`, 409);
    }
    return offerIn(chosen, id);
  }
  if (main.plugins.some((item) => item.id === id) || (main.state === 'error' && !main.plugins.length)) return offerIn(main, id);
  const from = others.find((item) => item.plugins.some((plugin) => plugin.id === id));
  if (from) return offerIn(from, id);
  const silent = others.filter((item) => item.state === 'error').map((item) => item.label);
  throw new PluginError(`Plugin "${id}" was not found in your markets${silent.length ? `. No answer from ${silent.join(', ')}` : ''}`, 404);
}

async function runInstall(id, wanted) {
  const folder = path.join(PLUGINS_DIR, id);
  const isUpdate = fs.existsSync(folder);
  const origin = marketOfInstalled(id);
  const { entry, url } = await findOffer(id, wanted, origin);
  const pageUrl = new URL(`${id}/index.html`, url).toString();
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
  const from = originOf({ market: url });
  const now = marketOfInstalled(id);
  if (now !== undefined && now !== from) {
    throw new PluginError(`"${id}" was installed from ${nameOfMarket(now)} in the meantime`, 409);
  }
  return writePluginAtomic(manifest, buf, 'market', from);
}

function install(id, { market: wanted } = {}) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    return Promise.reject(new PluginError('Invalid plugin id', 400));
  }
  let from = wanted;
  if (wanted) {
    try {
      from = originOf({ market: readAddress(wanted) });
    } catch (err) {
      return Promise.reject(err);
    }
  }
  const existing = pendingInstalls.get(id);
  if (existing && existing.from === from) return existing.task;
  if (existing) return Promise.reject(new PluginError(`"${id}" is being installed already. Wait a moment`, 409));
  const task = runInstall(id, from).finally(() => {
    if (pendingInstalls.get(id)?.task === task) pendingInstalls.delete(id);
  });
  pendingInstalls.set(id, { task, from });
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
  ADDED_WAIT_MS,
  PluginError,
  checkManifest,
  manifestProblems,
  list,
  market,
  markets,
  addMarket,
  removeMarket,
  originOf,
  describe,
  install,
  addFolder,
  remove,
  page,
  sha256Hex,
  checkPage
};
