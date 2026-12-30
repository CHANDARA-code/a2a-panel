const fs = require('fs');
const path = require('path');
const { spawnCommand } = require('./platform');
const { resolveBin, authFailurePattern } = require('./providers');

const DAY_MS = 24 * 60 * 60 * 1000;
const RENEW_AFTER_MS = 5 * DAY_MS;
const ANSWER_TIMEOUT_MS = 20000;
const LOCK_MS = 60000;

function lastRenewal(codexHome) {
  try {
    const auth = JSON.parse(fs.readFileSync(path.join(codexHome, 'auth.json'), 'utf-8'));
    return auth.tokens && auth.tokens.refresh_token ? Date.parse(auth.last_refresh) || 0 : null;
  } catch (err) {
    return null;
  }
}

function askForRenewal(env) {
  return new Promise((resolve) => {
    let answer = '';
    let errors = '';
    const child = spawnCommand(resolveBin('codex'), ['app-server'], { env: { ...env, RUST_LOG: 'error' }, stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => child.kill(), ANSWER_TIMEOUT_MS);
    const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
    const finish = () => {
      clearTimeout(timer);
      resolve(errors);
    };
    child.on('error', finish);
    child.on('close', finish);
    child.stdin.on('error', () => {});
    child.stderr.on('data', (data) => { errors = (errors + data).slice(-8000); });
    child.stdout.on('data', (data) => {
      const lines = (answer + data).split('\n');
      answer = lines.pop();
      for (const line of lines) {
        if (/"id":\s*1\b/.test(line)) {
          send({ method: 'initialized' });
          send({ id: 2, method: 'account/read', params: { refreshToken: true } });
        } else if (/"id":\s*2\b/.test(line)) {
          child.stdin.end();
        }
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'a2a-panel', title: 'a2a-panel', version: require('../package.json').version } } });
  });
}

function takeLock(file) {
  try {
    if (Date.now() - fs.statSync(file).mtimeMs > LOCK_MS) fs.rmSync(file, { force: true });
  } catch (err) {}
  try {
    fs.closeSync(fs.openSync(file, 'wx', 0o600));
    return true;
  } catch (err) {
    return false;
  }
}

async function renewCodexSignIn({ codexHome, env, lockFile }) {
  const before = lastRenewal(codexHome);
  if (before === null || Date.now() - before < RENEW_AFTER_MS || !takeLock(lockFile)) return 'not-due';
  try {
    const errors = await askForRenewal(env);
    if (lastRenewal(codexHome) !== before) return 'renewed';
    return authFailurePattern('codex').test(errors) ? 'rejected' : 'unknown';
  } finally {
    fs.rmSync(lockFile, { force: true });
  }
}

module.exports = { renewCodexSignIn, lastRenewal, RENEW_AFTER_MS };
