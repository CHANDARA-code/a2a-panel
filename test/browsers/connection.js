const { spawn } = require('node:child_process');
const { endProgram } = require('./shared');
const { connect } = require('./socket');

const STARTS_WITHIN_MS = 30000;

async function startBrowser({ file, args, env, addressIn, path = '', onEvent }) {
  const proc = spawn(file, args, { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, ...env } });
  proc.stderr.unref();
  let output = '';
  const lastOutput = () => output.slice(-1500);
  const address = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(new Error(`the browser did not start: ${output.slice(0, 400)}`));
    }, STARTS_WITHIN_MS);
    proc.stderr.on('data', (chunk) => {
      output = (output + chunk).slice(-4000);
      const found = output.match(addressIn);
      if (!found) return;
      clearTimeout(timer);
      resolve(found[1]);
    });
  });

  const answers = new Map();
  let next = 0;
  let lost = null;
  let closing = false;
  const giveUp = (reason) => {
    lost ||= new Error(`${reason}. Its last output:\n${lastOutput()}`);
    for (const { reject } of answers.values()) reject(lost);
    answers.clear();
  };
  proc.once('exit', (code, signal) => {
    giveUp(`the browser ended (${signal || code})`);
    if (!closing) console.error(lost.message);
  });
  const socket = await connect(address + path, {
    onClose: (reason) => setTimeout(giveUp, 1000, `the connection to the browser was lost (${reason})`).unref(),
    onText: (text) => {
      const message = JSON.parse(text);
      if (!message.id) return void onEvent(message);
      const { resolve, reject } = answers.get(message.id);
      answers.delete(message.id);
      if (message.error) reject(new Error(message.error.message || `${message.error}: ${message.message}`));
      else resolve(message.result);
    }
  }).catch((err) => {
    proc.kill('SIGKILL');
    throw new Error(`no connection to the browser (${err.message}): ${output.slice(-400)}`);
  });

  return {
    call: (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      if (lost) return void reject(lost);
      answers.set(++next, { resolve, reject });
      socket.send(JSON.stringify({ id: next, method, params, sessionId }));
    }),
    end: () => {
      closing = true;
      return endProgram(proc, lastOutput);
    }
  };
}

module.exports = { startBrowser };
