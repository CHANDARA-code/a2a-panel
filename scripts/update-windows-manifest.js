#!/usr/bin/env node
/**
 * Updates version, download URL, and SHA256 hash in packaging/windows/a2a-panel.json.
 * Usage:
 *   node scripts/update-windows-manifest.js --version 0.5.2 --sha256 <sha256> [--installer <filename>] [--out <path>]
 */
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const readFlag = (flag) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1].trim() : '';
};

const version = readFlag('--version') || require('../package.json').version;
const sha256 = readFlag('--sha256');
const installer = readFlag('--installer') || `A2A.Panel_${version}_x64-setup.exe`;
const manifestPath = readFlag('--out') || path.join(__dirname, '..', 'packaging', 'windows', 'a2a-panel.json');

if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) {
  console.error(`Invalid semver version: ${version}`);
  process.exit(1);
}
if (sha256 && !/^[a-f0-9]{64}$/i.test(sha256)) {
  console.error(`Invalid SHA256: ${sha256}`);
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
manifest.version = version;
manifest.architecture['64bit'].url = `https://github.com/CHANDARA-code/a2a-panel/releases/download/v${version}/${installer}`;
if (sha256) manifest.architecture['64bit'].hash = sha256.toLowerCase();

fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf-8');
console.log(`Updated ${manifestPath} to v${version}`);
