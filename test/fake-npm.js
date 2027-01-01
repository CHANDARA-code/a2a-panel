const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
if (args[0] === 'root' && args[1] === '-g') {
  console.log(process.env.FAKE_NPM_ROOT || '');
  process.exit(0);
}
if (process.env.FAKE_NPM_LOG) {
  fs.appendFileSync(process.env.FAKE_NPM_LOG, `ARGV: ${args.join(' ')}\n`);
}

function install() {
  const manifest = path.join(process.env.FAKE_NPM_ROOT || '', 'a2a-panel', 'package.json');
  if (process.env.FAKE_NPM_BREAKS) fs.rmSync(manifest);
  if (process.env.FAKE_NPM_VERSION) {
    fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, 'utf-8')), version: process.env.FAKE_NPM_VERSION }));
  }
  console.log('added 1 package in 1s');
  process.exit(Number(process.env.FAKE_NPM_EXIT || 0));
}

function download() {
  process.exit(Number(process.env.FAKE_NPM_DOWNLOAD_EXIT || 0));
}

const steps = { cache: download, install };
if (steps[args[0]]) setTimeout(steps[args[0]], process.env.FAKE_NPM_STUCK === args[0] ? 60000 : 0);
