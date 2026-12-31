const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const STANDS_STILL_MS = 80;
const REMOVE_ATTEMPTS = 50;

async function removeFolder(folder) {
  for (let attempt = 1; ; attempt++) {
    try {
      return fs.rmSync(folder, { recursive: true, force: true });
    } catch (err) {
      if (attempt === REMOVE_ATTEMPTS) throw err;
      await sleep(200);
    }
  }
}

const CANDIDATES = {
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
  linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
  win32: ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA'].flatMap((name) => (process.env[name] ? [path.join(process.env[name], 'Google/Chrome/Application/chrome.exe'), path.join(process.env[name], 'Microsoft/Edge/Application/msedge.exe')] : []))
};

const findBrowser = () => [process.env.A2A_TEST_BROWSER, ...(CANDIDATES[process.platform] || [])].find((file) => file && fs.existsSync(file)) || null;

const TELEGRAM_SCRIPT = `
  const launch = new URLSearchParams(location.hash.slice(1));
  const listeners = {};
  window.__telegram = { back: new Set(), backVisible: false, haptics: [], questions: [], answer: true, closingQuestion: false };
  const own = window.__telegram;
  const version = launch.get('tgWebAppVersion') || '8.0';
  window.Telegram = { WebApp: {
    initData: launch.get('tgWebAppData') || '', version, colorScheme: 'light', themeParams: {},
    isVersionAtLeast: (wanted) => Number(version) >= Number(wanted),
    ready() {}, expand() {}, setHeaderColor() {}, setBackgroundColor() {},
    enableClosingConfirmation() { own.closingQuestion = true; }, disableClosingConfirmation() { own.closingQuestion = false; },
    showConfirm(text, done) { own.questions.push(text); setTimeout(() => done(own.answer), 30); },
    onEvent(name, run) { (listeners[name] ||= new Set()).add(run); }, offEvent(name, run) { listeners[name]?.delete(run); },
    HapticFeedback: { impactOccurred() {}, selectionChanged() {}, notificationOccurred: (kind) => own.haptics.push(kind) },
    BackButton: { show() { own.backVisible = true; }, hide() { own.backVisible = false; }, onClick: (run) => own.back.add(run), offClick: (run) => own.back.delete(run) }
  } };`;

async function openBrowser({ args = [] } = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-browser-'));
  const proc = spawn(findBrowser(), [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--use-mock-keychain', ...(process.env.CI ? ['--no-sandbox'] : []), ...args, 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  proc.stderr.unref();
  let output = '';
  const address = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(new Error(`the browser did not start: ${output.slice(0, 400)}`));
    }, 30000);
    proc.stderr.on('data', (chunk) => {
      output = (output + chunk).slice(-4000);
      const found = output.match(/ws:\/\/\S+/);
      if (!found) return;
      clearTimeout(timer);
      resolve(found[0]);
    });
  });
  const socket = new WebSocket(address);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => {
      proc.kill('SIGKILL');
      reject(new Error(`no connection to the browser: ${output.slice(-400)}`));
    };
  });
  const answers = new Map();
  const pages = new Map();
  let next = 0;
  let lost = null;
  let closing = false;
  const giveUp = (reason) => {
    lost ||= new Error(`${reason}. Its last output:\n${output.slice(-1500)}`);
    for (const { reject } of answers.values()) reject(lost);
    answers.clear();
  };
  proc.once('exit', (code, signal) => {
    giveUp(`the browser ended (${signal || code})`);
    if (!closing) console.error(lost.message);
  });
  socket.onclose = () => setTimeout(giveUp, 1000, 'the connection to the browser was lost').unref();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
      const { resolve, reject } = answers.get(message.id);
      answers.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
      return;
    }
    pages.get(message.sessionId)?.(message);
  };
  const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (lost) return void reject(lost);
    answers.set(++next, { resolve, reject });
    socket.send(JSON.stringify({ id: next, method, params, sessionId }));
  });

  async function openPage(url, { width = 390, height = 844, phone = true, privateWindow = true } = {}) {
    const { browserContextId } = privateWindow ? await call('Target.createBrowserContext') : {};
    const { targetId } = await call('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
    const send = (method, params) => call(method, params, sessionId);
    const errors = [];
    const frames = new Map();
    const inside = new Map();
    pages.set(sessionId, ({ method, params }) => {
      if (method === 'Target.attachedToTarget' && params.targetInfo.type === 'iframe') {
        frames.set(params.sessionId, params.targetInfo.url);
        pages.set(params.sessionId, (message) => {
          if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
        });
        call('Runtime.enable', {}, params.sessionId).catch(() => {});
      }
      if (method === 'Target.detachedFromTarget') {
        frames.delete(params.sessionId);
        pages.delete(params.sessionId);
      }
      if (method === 'Runtime.executionContextCreated' && params.context.auxData?.isDefault) inside.set(params.context.id, params.context.auxData.frameId);
      if (method === 'Runtime.executionContextDestroyed') inside.delete(params.executionContextId);
      if (method === 'Runtime.executionContextsCleared') inside.clear();
      if (method === 'Fetch.requestPaused') {
        send('Fetch.fulfillRequest', { requestId: params.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/javascript' }], body: Buffer.from(TELEGRAM_SCRIPT).toString('base64') }).catch(() => {});
      }
      if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.exception?.description || params.exceptionDetails.text);
    });
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    await send('Fetch.enable', { patterns: [{ urlPattern: 'https://telegram.org/*' }] });
    await send('Runtime.enable');
    await send('Network.enable');
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: phone ? 2 : 1, mobile: phone });

    const page = { errors, send };
    page.run = async (expression) => {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
      return result.value;
    };
    page.inFrame = async (expression) => {
      const own = [...frames.keys()].at(-1);
      const context = [...inside].filter(([, frameId]) => frameId !== targetId).at(-1);
      if (!own && !context) return null;
      const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, ...(own ? {} : { contextId: context[0] }) }, own || sessionId);
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
      return result.value;
    };
    page.text = () => page.run('document.body.innerText');
    page.until = async (what, expression, timeoutMs = 10000) => {
      const startedAt = Date.now();
      while (Date.now() - startedAt < timeoutMs) {
        const value = await page.run(expression);
        if (value) return value;
        await sleep(20);
      }
      throw new Error(`waited ${timeoutMs} ms for ${what}. The page shows:\n${(await page.text()).slice(0, 700)}`);
    };
    page.shows = (text, timeoutMs) => page.until(`"${text}"`, `document.body.innerText.toLowerCase().includes(${JSON.stringify(text.toLowerCase())})`, timeoutMs);
    page.timed = async (step) => {
      const startedAt = Date.now();
      await step();
      return Date.now() - startedAt;
    };
    page.place = (text, inside = 'body') => page.until(`the button "${text}"`, `(() => {
      const button = [...document.querySelectorAll(${JSON.stringify(`${inside} button, ${inside} .mode-option`)})].find((item) => item.textContent.trim().startsWith(${JSON.stringify(text)}) && !item.disabled);
      if (!button) return null;
      const box = () => button.getBoundingClientRect();
      const bar = document.querySelector('.tab-bar');
      const bottom = bar && !bar.contains(button) ? bar.getBoundingClientRect().top : innerHeight;
      if (box().top < 0 || box().bottom > bottom) button.scrollIntoView({ block: 'center' });
      const { left, top, width, height } = box();
      return { x: left + width / 2, y: top + height / 2, width, height };
    })()`);
    page.tapAt = async ({ x, y }) => {
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    };
    page.tap = async (text, inside) => {
      let place = await page.place(text, inside);
      for (let before = null; !before || before.x !== place.x || before.y !== place.y;) {
        before = place;
        await sleep(STANDS_STILL_MS);
        place = await page.place(text, inside);
      }
      await page.tapAt(place);
      return place;
    };
    page.pick = async (selector, value) => {
      await page.until(selector, `!!document.querySelector(${JSON.stringify(selector)})`);
      await page.run(`(() => { const field = document.querySelector(${JSON.stringify(selector)}); field.value = ${JSON.stringify(value)}; field.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    };
    page.type = async (selector, text) => {
      await page.until(selector, `!!document.querySelector(${JSON.stringify(selector)})`);
      await page.run(`document.querySelector(${JSON.stringify(selector)}).focus()`);
      await send('Input.insertText', { text });
    };
    page.network = ({ offline = false, latency = 0 } = {}) => send('Network.emulateNetworkConditions', { offline, latency, downloadThroughput: -1, uploadThroughput: -1 });
    page.close = () => call('Target.closeTarget', { targetId });
    await send('Page.navigate', { url });
    return page;
  }

  return {
    openPage,
    close: async () => {
      closing = true;
      if (proc.exitCode === null && proc.signalCode === null) {
        const gone = new Promise((resolve) => proc.once('exit', resolve));
        const force = setTimeout(() => {
          console.error(`the browser did not end within 10 seconds and was killed. Its last output:\n${output.slice(-1500)}`);
          proc.kill('SIGKILL');
        }, 10000);
        proc.kill();
        await gone;
        clearTimeout(force);
      }
      await removeFolder(profile);
    }
  };
}

let lines = 0;

function openLine(targetPort) {
  const address = `10.9.0.${++lines}`;
  const requests = [];
  const losing = [];
  let broken = false;
  const server = http.createServer((req, res) => {
    if (broken) return void req.socket.destroy();
    const request = { method: req.method, url: req.url, at: Date.now(), status: 0 };
    requests.push(request);
    const headers = { ...req.headers, host: `127.0.0.1:${targetPort}`, 'cf-connecting-ip': address };
    if (headers.origin) headers.origin = `http://127.0.0.1:${targetPort}`;
    const upstream = http.request({ host: '127.0.0.1', port: targetPort, method: req.method, path: req.url, headers }, (answer) => {
      const lost = losing.findIndex((rule) => rule.method === req.method && req.url.includes(rule.url));
      if (lost !== -1) {
        losing.splice(lost, 1);
        answer.resume();
        answer.on('end', () => req.socket.destroy());
        return;
      }
      request.status = answer.statusCode;
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    upstream.on('error', () => req.socket.destroy());
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    port: server.address().port,
    requests,
    loseAnswer: (method, url) => losing.push({ method, url }),
    cut: () => {
      broken = true;
      server.closeAllConnections();
    },
    repair: () => {
      broken = false;
    },
    close: () => {
      server.closeAllConnections();
      server.close();
    }
  })));
}

module.exports = { findBrowser, openBrowser, openLine, removeFolder, sleep };
