#!/usr/bin/env node
/**
 * Stages the runtime Node backend and built panel assets into
 * desktop/resources/backend/ so Tauri bundles (.dmg, .deb, .AppImage)
 * ship a complete self-contained a2a-panel backend.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const TARGET = path.join(ROOT, 'desktop', 'resources', 'backend');

const COPY_ITEMS = [
  'cli.js',
  'server.js',
  'mcp-server.js',
  'package.json',
  'agent-card.json',
  'agent.json',
  'LICENSE',
  'src',
  'personas',
  'preset-templates',
  'team-templates',
  path.join('panel', 'dist')
];

function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
    return;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

const panelIndex = path.join(ROOT, 'panel', 'dist', 'index.html');
if (!fs.existsSync(panelIndex)) {
  console.error('panel/dist is missing. Run "npm run build:panel" first.');
  process.exit(1);
}

fs.mkdirSync(TARGET, { recursive: true });
for (const entry of fs.readdirSync(TARGET)) {
  if (entry === '.gitkeep') continue;
  fs.rmSync(path.join(TARGET, entry), { recursive: true, force: true });
}

for (const item of COPY_ITEMS) {
  const src = path.join(ROOT, item);
  if (!fs.existsSync(src)) {
    console.error(`Missing required backend item: ${item}`);
    process.exit(1);
  }
  copyRecursive(src, path.join(TARGET, item));
}

fs.writeFileSync(path.join(TARGET, '.desktop-bundle'), 'desktop-bundle\n', 'utf-8');

// Build a deterministic SHA-256 integrity manifest of every staged backend file.
// The desktop Rust binary embeds this manifest's SHA-256 at compile time and
// verifies every file before executing Node.js, blocking post-install tampering.
const manifestFiles = {};
function hashDir(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      hashDir(full);
    } else if (entry.isFile()) {
      const rel = path.relative(TARGET, full).split(path.sep).join('/');
      if (rel === '.gitkeep' || rel === 'integrity.sha256.json') continue;
      const digest = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
      manifestFiles[rel] = digest;
    }
  }
}
hashDir(TARGET);

const manifest = {
  algorithm: 'sha256',
  files: manifestFiles
};
fs.writeFileSync(
  path.join(TARGET, 'integrity.sha256.json'),
  JSON.stringify(manifest, null, 2) + '\n',
  'utf-8'
);

console.log(`Staged desktop backend resources in ${path.relative(ROOT, TARGET)} (${Object.keys(manifestFiles).length} files hashed)`);
