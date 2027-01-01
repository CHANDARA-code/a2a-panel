const fs = require('fs');
const path = require('path');
const { ID_PATTERN, MAX_HTML_BYTES, PluginError, checkManifest, checkPage, manifestProblems, sha256Hex } = require('./plugins');
const { MARKET_FILE } = require('./plugin-markets');
const { replaceFile } = require('./platform');
const { containsKey } = require('./secret-filter');
const { compareVersions } = require('./updates');

const SCHEMA_URL = 'https://a2apanel.com/schemas/plugin.json';
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_LINE_CHARS = 1000;
const NO_AUTHOR = 'Your name';
const NO_SUMMARY = 'Says what your agents are doing.';
const CODE_PATTERN = /<(script|style)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi;
const NOT_INSTALLED = /\.(?:js|mjs|css|png|jpe?g|gif|webp|svg|woff2?|json|html?)$/i;

const HABITS = [
  ['script', /\bfetch\s*\(|\bXMLHttpRequest\b|\bnew\s+(?:WebSocket|EventSource|WebTransport)\b|\bsendBeacon\b/, 'The page uses the network. A plugin has no network, everything it shows comes from the panel'],
  ['script', /\b(?:localStorage|sessionStorage|indexedDB)\b|\bdocument\.cookie\b/, 'The page stores data in the browser. A plugin has no storage and no cookies'],
  ['script', /\beval\s*\(|\bnew\s+(?:Function|Worker|SharedWorker|DOMParser)\b|\bdocument\.write/, 'eval, new Function, workers, document.write and DOMParser do not work in a plugin'],
  ['markup', /<[a-z][^<>]*\son[a-z]+\s*=/i, 'Handlers inside HTML, like onclick="…", do not work in a plugin. Use addEventListener'],
  ['markup', /<[a-z][^<>]*\s(?:src|srcset|poster)\s*=\s*["']?\s*(?:https?:)?\/\//i, 'The page loads a file from the internet. Put it inside index.html'],
  ['style', /@import\b|url\(\s*["']?\s*(?:https?:)?\/\//i, 'The page loads a style, font or picture from the internet. Put it inside index.html']
];

const readText = (file) => fs.readFileSync(file, 'utf-8');

function regularFile(file, name, limit) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (err) {
    return `missing ${name}`;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) return `${name} must be a regular file`;
  if (stat.size > limit) return `${name} is larger than ${limit === MAX_HTML_BYTES ? '1 MB' : '64 KB'}`;
  return null;
}

function partsOf(html) {
  const parts = { script: '', style: '', markup: html.replace(CODE_PATTERN, ' ').replace(/<!--[\s\S]*?-->/g, ' ') };
  for (const [, tag, code] of html.matchAll(CODE_PATTERN)) parts[tag.toLowerCase()] += `${code}\n`;
  return parts;
}

function longLine(html) {
  const lines = html.replace(/data:[^"'`)\s]+/g, '').split('\n');
  return lines.findIndex((line) => line.length > MAX_LINE_CHARS) + 1;
}

function pageWarnings(html, manifest) {
  const parts = partsOf(html);
  const warnings = HABITS.filter(([part, pattern]) => pattern.test(parts[part])).map(([, , text]) => text);
  const line = longLine(html);
  if (line) warnings.push(`Line ${line} of index.html is longer than ${MAX_LINE_CHARS} characters. The a2a-panel market takes no minified code, because nobody can review it`);
  if (!manifest || !manifest.reads.length) return warnings;
  if (!/["'`]ready["'`]/.test(parts.script)) warnings.push('The page never sends the ready message, so the panel gives it no data');
  const unused = manifest.reads.filter((read) => !new RegExp(read === 'titles' ? '\\btitles?\\b' : `\\b${read}\\b`).test(parts.script));
  if (unused.length) warnings.push(`reads names ${unused.join(' and ')}, but the page does not use ${unused.length > 1 ? 'them' : 'it'}. Name only what you need`);
  return warnings;
}

function manifestWarnings(manifest) {
  const warnings = [];
  if (manifest.author === NO_AUTHOR) warnings.push('author is still the example. Write your name');
  if (manifest.summary === NO_SUMMARY) warnings.push('summary is still the example. Say what your plugin shows');
  if (!manifest.homepage) warnings.push('No homepage. People want to know where the code is and where to report a problem');
  if (!manifest.art) warnings.push('No art. Without a picture the card shows a plain pattern');
  return warnings;
}

function inspectPlugin(folder) {
  const dir = path.resolve(folder);
  const result = { folder: dir, name: path.basename(dir), manifest: null, bytes: 0, sha256: null, problems: [], warnings: [] };
  let stat;
  try {
    stat = fs.lstatSync(dir);
  } catch (err) {
    throw new PluginError(`Folder not found: ${dir}`, 404);
  }
  if (stat.isSymbolicLink()) throw new PluginError(`${result.name}: symbolic links are not allowed`, 400);
  if (!stat.isDirectory()) throw new PluginError(`Not a folder: ${dir}`, 400);

  const manifestFile = path.join(dir, 'plugin.json');
  const pageFile = path.join(dir, 'index.html');
  const noManifest = regularFile(manifestFile, 'plugin.json', MAX_MANIFEST_BYTES);
  const noPage = regularFile(pageFile, 'index.html', MAX_HTML_BYTES);
  if (noManifest) {
    result.problems.push(noManifest);
  } else {
    try {
      const text = readText(manifestFile);
      const raw = JSON.parse(text);
      result.problems.push(...manifestProblems(raw));
      if (!result.problems.length) result.manifest = checkManifest(raw);
      if (containsKey(text)) result.problems.push('plugin.json contains something that looks like a key or token. Remove it, and create a new one');
    } catch (err) {
      result.problems.push(err instanceof SyntaxError ? 'plugin.json is not valid JSON' : `plugin.json cannot be read: ${err.message}`);
    }
  }
  if (result.manifest) {
    result.warnings.push(...manifestWarnings(result.manifest));
    if (result.manifest.id !== result.name) result.warnings.push(`For a market, the folder name must match manifest id "${result.manifest.id}"`);
  }
  if (noPage) {
    result.problems.push(noPage);
  } else {
    try {
      const buf = fs.readFileSync(pageFile);
      const html = checkPage(buf);
      result.bytes = buf.length;
      result.sha256 = sha256Hex(buf);
      if (containsKey(html)) result.problems.push('index.html contains something that looks like a key or token. Remove it, and create a new one');
      result.warnings.push(...pageWarnings(html, result.manifest));
    } catch (err) {
      result.problems.push(err.message);
    }
  }
  const others = fs.readdirSync(dir).filter((name) => NOT_INSTALLED.test(name) && !['plugin.json', 'index.html'].includes(name));
  if (others.length) result.warnings.push(`Only plugin.json and index.html are installed. Left out: ${others.slice(0, 5).join(', ')}${others.length > 5 ? ' and more' : ''}`);
  return result;
}

function pluginFolders(dir) {
  let names;
  try {
    names = fs.readdirSync(dir).sort((a, b) => (a < b ? -1 : 1));
  } catch (err) {
    throw new PluginError(err.code === 'ENOTDIR' ? `Not a folder: ${dir}` : `Plugins folder not found: ${dir}`, 404);
  }
  return names.filter((name) => !name.startsWith('.') && name !== 'node_modules').map((name) => path.join(dir, name)).filter((full) => {
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) throw new PluginError(`${path.basename(full)}: symbolic links are not allowed`, 400);
    return stat.isDirectory();
  });
}

const holdsPlugin = (dir) => ['plugin.json', 'index.html'].some((name) => fs.existsSync(path.join(dir, name)));

function inspectFolder(folder) {
  const dir = path.resolve(folder);
  if (!fs.existsSync(dir)) throw new PluginError(`Folder not found: ${dir}`, 404);
  const inside = holdsPlugin(dir) ? [] : pluginFolders(dir).filter(holdsPlugin);
  return inside.length ? inside.map(inspectPlugin) : [inspectPlugin(dir)];
}

const foldersWithoutPlugin = (dir) => pluginFolders(dir).filter((folder) => !holdsPlugin(folder)).map((folder) => path.basename(folder));

function buildMarketData(dir) {
  const problems = [];
  const plugins = [];
  for (const folder of pluginFolders(dir).filter(holdsPlugin)) {
    const found = inspectPlugin(folder);
    if (found.manifest && found.manifest.id !== found.name) found.problems.push(`folder name must match manifest id "${found.manifest.id}"`);
    problems.push(...found.problems.map((problem) => `${found.name}: ${problem}`));
    if (!found.problems.length) plugins.push({ ...found.manifest, bytes: found.bytes, sha256: found.sha256 });
  }
  if (problems.length) throw new PluginError(problems.join('\n'), 400);
  plugins.sort((a, b) => (a.id < b.id ? -1 : 1));
  return { schema: 1, plugins };
}

function readMarketFile(file) {
  try {
    const data = JSON.parse(readText(file));
    return Array.isArray(data.plugins) ? data : { schema: 1, plugins: [] };
  } catch (err) {
    return { schema: 1, plugins: [] };
  }
}

function compareMarkets(before, after) {
  const old = new Map(before.plugins.map((item) => [item.id, item]));
  const changes = [];
  for (const plugin of after.plugins) {
    const last = old.get(plugin.id);
    old.delete(plugin.id);
    const change = { id: plugin.id, kind: 'new', from: null, to: plugin.version, bytes: plugin.bytes, problems: [], notes: [] };
    if (last) {
      if (JSON.stringify(last) === JSON.stringify(plugin)) continue;
      change.kind = 'changed';
      change.from = last.version;
      const gains = (field) => (plugin[field] || []).filter((item) => !(last[field] || []).includes(item));
      const content = last.sha256 !== plugin.sha256 || gains('reads').length > 0 || gains('services').length > 0;
      const step = compareVersions(plugin.version, last.version);
      if (step < 0) change.problems.push(`the version went back from ${last.version} to ${plugin.version}`);
      else if (!step && content) change.problems.push(`the plugin changed, but its version is still ${plugin.version}. Raise it, or nobody gets the update`);
      if (gains('reads').length) change.notes.push(`now also reads ${gains('reads').join(', ')}`);
      if (gains('services').length) change.notes.push(`now also names the services ${gains('services').join(', ')}`);
      if (last.author !== plugin.author) change.notes.push(`the author changed from ${last.author} to ${plugin.author}`);
    } else {
      change.notes.push(`reads ${plugin.reads.join(', ') || 'nothing'}`);
    }
    changes.push(change);
  }
  for (const last of old.values()) changes.push({ id: last.id, kind: 'removed', from: last.version, to: null, bytes: 0, problems: [], notes: ['people who have it keep it, but get no more updates'] });
  return changes;
}

const marketText = (data) => `${JSON.stringify(data, null, 2)}\n`;

function marketIsCurrent(dir) {
  const data = buildMarketData(dir);
  const file = path.join(dir, MARKET_FILE);
  return { file, data, current: fs.existsSync(file) && readText(file) === marketText(data) };
}

function writeMarket(dir) {
  const data = buildMarketData(dir);
  const file = path.join(dir, MARKET_FILE);
  const changes = compareMarkets(readMarketFile(file), data);
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, marketText(data), 'utf-8');
  replaceFile(temp, file);
  return { file, data, changes, others: foldersWithoutPlugin(dir) };
}

const titleOf = (id) => id.split('-').filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join(' ');

function starterPage() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Plugin</title>
<style>
  :root { --paper: #faf9f5; --ink: #1f1e1b; --soft: #66635a; --line: #dedbd0; --accent: #b4532f; }
  :root[data-theme="dark"] { --paper: #1b1a18; --ink: #f2f0e8; --soft: #aaa69a; --line: #3a3833; --accent: #e88c68; }
  body { margin: 0; padding: 24px; background: var(--paper); color: var(--ink); font: 16px/1.5 system-ui, sans-serif; }
  h1 { margin: 0 0 16px; font-size: 22px; }
  p { color: var(--soft); }
  ul { margin: 0; padding: 0; list-style: none; }
  li { border-top: 1px solid var(--line); }
  button { width: 100%; padding: 12px 4px; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; transition: color 160ms; }
  button:hover { color: var(--accent); }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  :root[data-still] * { transition: none; }
</style>
</head>
<body>
<main>
  <h1 id="title" aria-live="polite">Waiting for the panel</h1>
  <p id="empty" hidden>Nobody is working right now. Start a task and it shows up here.</p>
  <ul id="list"></ul>
</main>
<script>
  const title = document.getElementById("title");
  const empty = document.getElementById("empty");
  const list = document.getElementById("list");

  function row(task) {
    const item = document.createElement("li");
    const open = document.createElement("button");
    open.type = "button";
    open.textContent = \`\${task.role} in \${task.project || "a project"}\`;
    open.addEventListener("click", () => {
      parent.postMessage({ a2a: 1, type: "open", what: "task", id: task.id }, "*");
    });
    item.append(open);
    return item;
  }

  function show({ theme, reducedMotion, data }) {
    document.documentElement.dataset.theme = theme;
    document.documentElement.toggleAttribute("data-still", reducedMotion);
    const working = (data.tasks || []).filter((task) => task.status === "running");
    title.textContent = working.length === 1 ? "1 agent is working" : \`\${working.length} agents are working\`;
    empty.hidden = working.length > 0;
    list.replaceChildren(...working.map(row));
  }

  addEventListener("message", (event) => {
    if (event.source !== parent || event.data?.a2a !== 1 || event.data.type !== "state") return;
    show(event.data);
  });
  parent.postMessage({ a2a: 1, type: "ready" }, "*");
</script>
</body>
</html>
`;
}

function starterManifest(id, { name, author }) {
  return {
    $schema: SCHEMA_URL,
    id,
    name: name || titleOf(id),
    version: '1.0.0',
    summary: NO_SUMMARY,
    author: author || NO_AUTHOR,
    license: 'MIT',
    reads: ['tasks'],
    accent: '#b4532f',
    art: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="#b4532f"/><circle cx="160" cy="90" r="42" fill="#ffffff" fill-opacity="0.85"/></svg>'
  };
}

function createPlugin(id, { parent = process.cwd(), name, author } = {}) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw new PluginError(manifestProblems({ id })[0], 400);
  const manifest = starterManifest(id, { name, author });
  checkManifest(manifest);
  const folder = path.join(path.resolve(parent), id);
  try {
    fs.mkdirSync(folder);
  } catch (err) {
    if (err.code === 'EEXIST') throw new PluginError(`${folder} exists already. Nothing was changed`, 409);
    if (err.code === 'ENOENT') throw new PluginError(`Folder not found: ${path.dirname(folder)}`, 404);
    throw new PluginError(`Could not create ${folder} (${err.code})`, 400);
  }
  fs.writeFileSync(path.join(folder, 'plugin.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  fs.writeFileSync(path.join(folder, 'index.html'), starterPage());
  return { folder, manifest };
}

module.exports = { SCHEMA_URL, buildMarketData, compareMarkets, createPlugin, inspectFolder, inspectPlugin, marketIsCurrent, readMarketFile, writeMarket };
