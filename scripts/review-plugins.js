#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { buildMarketData, compareMarkets, inspectFolder } = require('../src/plugin-kit');

const cell = (text) => String(text).replace(/[\\|`<>\[\]@*_]/g, (sign) => `\\${sign}`).replace(/\s+/g, ' ');

function review(beforeFile, dir) {
  const before = JSON.parse(fs.readFileSync(beforeFile, 'utf-8'));
  if (!Array.isArray(before.plugins)) throw new Error(`${beforeFile} is not a market list`);
  const changes = compareMarkets(before, buildMarketData(dir));
  const warnings = new Map(inspectFolder(dir).filter((item) => item.manifest).map((item) => [item.manifest.id, item.warnings]));
  const rows = changes.map((change) => {
    const version = change.from && change.to ? `${change.from} → ${change.to}` : change.to || change.from;
    const remarks = [...change.problems.map((text) => `❌ ${cell(text)}`), ...(warnings.get(change.id) || []).map((text) => `⚠️ ${cell(text)}`), ...change.notes.map(cell)];
    return `| ${change.id} | ${change.kind} | ${cell(version)} | ${(change.bytes / 1024).toFixed(1)} KB | ${remarks.join('<br>') || 'Nothing to report'} |`;
  });
  const text = rows.length
    ? ['### Plugins in this change', '', '| Plugin | | Version | Size | What to look at |', '| --- | --- | --- | --- | --- |', ...rows].join('\n')
    : 'No plugin changed.';
  return { text, failed: changes.some((change) => change.problems.length > 0) };
}

function main([beforeFile, dir = path.join(__dirname, '..', 'plugins')] = process.argv.slice(2)) {
  if (!beforeFile) {
    console.error('Usage: node scripts/review-plugins.js <old market.json> [plugins-dir]');
    process.exit(1);
  }
  try {
    const { text, failed } = review(beforeFile, path.resolve(dir));
    console.log(text);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
    if (failed) process.exitCode = 1;
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = { review };
