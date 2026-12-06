#!/usr/bin/env node
/**
 * Updates version and SHA256 hashes in packaging/homebrew/a2a-panel.rb.
 * Usage:
 *   node scripts/update-homebrew-cask.js --version 0.5.2 --arm64 <sha256> --x64 <sha256>
 */
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const readFlag = (flag) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1].trim() : '';
};

const version = readFlag('--version') || require('../package.json').version;
const arm64 = readFlag('--arm64');
const x64 = readFlag('--x64');
const caskPath = readFlag('--out') || path.join(__dirname, '..', 'packaging', 'homebrew', 'a2a-panel.rb');

if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) {
  console.error(`Invalid semver version: ${version}`);
  process.exit(1);
}
if (arm64 && !/^[a-f0-9]{64}$/i.test(arm64)) {
  console.error(`Invalid arm64 SHA256: ${arm64}`);
  process.exit(1);
}
if (x64 && !/^[a-f0-9]{64}$/i.test(x64)) {
  console.error(`Invalid x64 SHA256: ${x64}`);
  process.exit(1);
}

let content = fs.readFileSync(caskPath, 'utf-8');
content = content.replace(/version "[^"]+"/, `version "${version}"`);
if (arm64 || x64) {
  content = content.replace(
    /(sha256\s+arm:\s*)"([^"]+)"(,\s*\n\s*intel:\s*)"([^"]+)"/,
    (_, armPrefix, prevArm, intelPrefix, prevIntel) => {
      const nextArm = arm64 ? arm64.toLowerCase() : prevArm;
      const nextIntel = x64 ? x64.toLowerCase() : prevIntel;
      return `${armPrefix}"${nextArm}"${intelPrefix}"${nextIntel}"`;
    }
  );
}

fs.writeFileSync(caskPath, content, 'utf-8');
console.log(`Updated ${caskPath} to v${version}`);
