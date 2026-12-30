#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { checkManifest, MAX_HTML_BYTES, sha256Hex, checkPage } = require('../src/plugins');
const { replaceFile } = require('../src/platform');

function buildMarketData(dir) {
  let rootStat;
  try {
    rootStat = fs.statSync(dir);
  } catch (err) {
    throw new Error(`Plugins folder not found: ${dir}`);
  }
  if (!rootStat.isDirectory()) {
    throw new Error(`Not a folder: ${dir}`);
  }

  const names = fs.readdirSync(dir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const plugins = [];

  for (const name of names) {
    if (name.startsWith('.')) continue;
    const full = path.join(dir, name);
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) {
      throw new Error(`${name}: symbolic links are not allowed`);
    }
    if (!stat.isDirectory()) continue;

    const manifestPath = path.join(full, 'plugin.json');
    const htmlPath = path.join(full, 'index.html');

    let manifestStat;
    try {
      manifestStat = fs.lstatSync(manifestPath);
    } catch (err) {
      throw new Error(`${name}: missing plugin.json`);
    }
    if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
      throw new Error(`${name}: plugin.json must be a regular file`);
    }

    let htmlStat;
    try {
      htmlStat = fs.lstatSync(htmlPath);
    } catch (err) {
      throw new Error(`${name}: missing index.html`);
    }
    if (htmlStat.isSymbolicLink() || !htmlStat.isFile()) {
      throw new Error(`${name}: index.html must be a regular file`);
    }
    if (htmlStat.size > MAX_HTML_BYTES) {
      throw new Error(`${name}: index.html is larger than 1 MB`);
    }

    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    } catch (err) {
      throw new Error(`${name}: plugin.json is not valid JSON`);
    }
    let manifest;
    try {
      manifest = checkManifest(raw);
    } catch (err) {
      throw new Error(`${name}: ${err.message}`);
    }
    if (manifest.id !== name) {
      throw new Error(`${name}: folder name must match manifest id "${manifest.id}"`);
    }

    const buf = fs.readFileSync(htmlPath);
    if (buf.length > MAX_HTML_BYTES) {
      throw new Error(`${name}: index.html is larger than 1 MB`);
    }
    try {
      checkPage(buf);
    } catch (err) {
      throw new Error(`${name}: ${err.message}`);
    }

    plugins.push({
      ...manifest,
      bytes: buf.length,
      sha256: sha256Hex(buf)
    });
  }

  plugins.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { schema: 1, plugins };
}

function main(argv = process.argv.slice(2)) {
  const checkOnly = argv.includes('--check');
  const positional = argv.filter((arg) => arg !== '--check');
  if (positional.length > 1) {
    console.error('Usage: node scripts/build-market.js [plugins-dir] [--check]');
    process.exit(1);
  }
  const dir = path.resolve(positional[0] || path.join(__dirname, '..', 'plugins'));
  const marketFile = path.join(dir, 'market.json');

  try {
    const data = buildMarketData(dir);
    const output = JSON.stringify(data, null, 2) + '\n';
    if (checkOnly) {
      let existing = null;
      try {
        existing = fs.readFileSync(marketFile, 'utf-8');
      } catch (err) {}
      if (existing !== output) {
        console.error(`market.json is out of date: ${marketFile}`);
        process.exit(1);
      }
      console.log(`market.json is up to date (${data.plugins.length} plugin(s)).`);
      return;
    }
    const temp = `${marketFile}.${process.pid}.tmp`;
    fs.writeFileSync(temp, output, 'utf-8');
    replaceFile(temp, marketFile);
    console.log(`Wrote ${marketFile} (${data.plugins.length} plugin(s)).`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = { buildMarketData, main };
