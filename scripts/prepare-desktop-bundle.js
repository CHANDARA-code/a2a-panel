#!/usr/bin/env node
/**
 * Stages the runtime Node backend and built panel assets into
 * desktop/resources/backend/ so Tauri bundles (.dmg, .deb, .AppImage)
 * ship a complete self-contained a2a-panel backend.
 */
const fs = require('fs');
const path = require('path');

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
console.log(`Staged desktop backend resources in ${path.relative(ROOT, TARGET)}`);
