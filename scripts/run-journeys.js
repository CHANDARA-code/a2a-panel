#!/usr/bin/env node
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const ALL = fs.readdirSync(path.join(ROOT, 'test')).filter((name) => /^office-.*\.test\.js$|-journey\.test\.js$/.test(name)).map((name) => path.join('test', name));
const MINI_APP = [path.join('test', 'miniapp-journey.test.js')];
const chosenFirefox = [process.env.A2A_TEST_BROWSER].find((file) => /^firefox/i.test(path.basename(file || ''))) || 'firefox';
const BROWSERS = {
  chrome: { files: ALL, atOnce: 3, env: {} },
  firefox: { files: ALL, atOnce: 1, env: { A2A_TEST_BROWSER: chosenFirefox, A2A_REQUIRE_BROWSER: '1' } },
  safari: { files: ALL, atOnce: 1, env: { A2A_TEST_BROWSER: 'safari', A2A_REQUIRE_BROWSER: '1' } },
  iphone: { files: MINI_APP, atOnce: 1, env: { A2A_TEST_BROWSER: 'safari', A2A_REQUIRE_BROWSER: '1' }, onNewIphone: true }
};
const CALM_LOAD = os.cpus().length;
const CALM_WITHIN_MS = 20 * 60000;
let tests = null;
let stopped = false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const simctl = (...args) => execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf-8' }).trim();

function newestIphone() {
  const { runtimes } = JSON.parse(simctl('list', 'runtimes', '--json'));
  const byVersion = (a, b) => a.version.localeCompare(b.version, undefined, { numeric: true });
  const newest = runtimes.filter(({ platform, isAvailable }) => platform === 'iOS' && isAvailable).sort(byVersion).at(-1);
  const model = newest?.supportedDeviceTypes.find(({ productFamily }) => productFamily === 'iPhone');
  if (!model) throw new Error('Xcode has no iPhone simulator on this computer');
  return [model.identifier, newest.identifier];
}

async function waitUntilCalm() {
  console.log('A new iPhone keeps the Mac busy for a few minutes. The tests start when it is calm again.');
  for (const end = Date.now() + CALM_WITHIN_MS; os.loadavg()[0] > CALM_LOAD; await sleep(5000)) {
    if (stopped) throw new Error('stopped');
    if (Date.now() > end) throw new Error(`the Mac is still too busy for reliable tests (load ${os.loadavg()[0].toFixed(0)})`);
  }
}

const run = ({ files, atOnce, env }, extra) => new Promise((resolve) => {
  tests = spawn(process.execPath, ['--test', `--test-concurrency=${atOnce}`, ...extra, ...files], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ...env } });
  tests.once('exit', (code) => resolve(code ?? 1));
});

async function runOnNewIphone(browser, extra) {
  const iphone = simctl('create', 'a2a-panel-tests', ...newestIphone());
  try {
    simctl('bootstatus', iphone, '-b');
    simctl('spawn', iphone, 'defaults', 'write', '-g', 'com.apple.TipKit.HideAllTips', '-bool', 'YES');
    await waitUntilCalm();
    return await run({ ...browser, env: { ...browser.env, A2A_TEST_IPHONE: iphone } }, extra);
  } finally {
    try {
      simctl('shutdown', iphone);
    } finally {
      simctl('delete', iphone);
    }
  }
}

async function main([name = 'chrome', ...extra]) {
  const browser = BROWSERS[name];
  if (!browser) throw new Error(`Choose one of: ${Object.keys(BROWSERS).join(', ')}`);
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      stopped = true;
      tests?.kill(signal);
    });
  }
  process.exitCode = await (browser.onNewIphone ? runOnNewIphone : run)(browser, extra);
}

main(process.argv.slice(2)).catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
