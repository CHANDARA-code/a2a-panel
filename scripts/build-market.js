#!/usr/bin/env node
const path = require('path');
const { buildMarketData, marketIsCurrent, writeMarket } = require('../src/plugin-kit');

function main(argv = process.argv.slice(2)) {
  const checkOnly = argv.includes('--check');
  const positional = argv.filter((arg) => arg !== '--check');
  if (positional.length > 1) {
    console.error('Usage: node scripts/build-market.js [plugins-dir] [--check]');
    process.exit(1);
  }
  const dir = path.resolve(positional[0] || path.join(__dirname, '..', 'plugins'));
  try {
    if (checkOnly) {
      const { file, data, current } = marketIsCurrent(dir);
      if (!current) throw new Error(`market.json is out of date: ${file}`);
      console.log(`market.json is up to date (${data.plugins.length} plugin(s)).`);
      return;
    }
    const { file, data, changes } = writeMarket(dir);
    for (const change of changes) for (const problem of change.problems) console.error(`Warning: ${change.id}: ${problem}`);
    console.log(`Wrote ${file} (${data.plugins.length} plugin(s)).`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = { buildMarketData, main };
