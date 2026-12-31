const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const vm = require('node:vm');
const { spawn } = require('node:child_process');
const { iphoneCommands } = require('./iphone');
const { CONTROL, addHelpers, endProgram, heldKeys, keyOf, mouseSteps, sleep, translate, wheelStep } = require('./shared');

const DRIVER = '/usr/bin/safaridriver';
const IPHONE = process.env.A2A_TEST_IPHONE;
const CAPABILITIES = { browserName: 'Safari', ...(IPHONE && { platformName: 'iOS', 'safari:useSimulator': true, 'safari:deviceUDID': IPHONE }) };
const SESSION_ATTEMPTS = 20;
const FOCUS_ATTEMPTS = 20;
const SETTLES_MS = 90;
const TITLE_BAR = 52;
const PREPARE = `
  if (!window.errorsForTest) {
    window.errorsForTest = [];
    addEventListener('error', ({ message, error }) => { if (message) errorsForTest.push(error?.stack ? message + ' ' + error.stack : message); });
    addEventListener('unhandledrejection', ({ reason }) => errorsForTest.push('unhandled ' + (reason?.message || reason)));
    if (navigator.clipboard) navigator.clipboard.writeText = async () => {};
  }`;

const find = () => (process.platform === 'darwin' && fs.existsSync(DRIVER) ? DRIVER : null);

const freePort = () => new Promise((resolve) => {
  const server = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

function isExpression(text) {
  try {
    return Boolean(new vm.Script(`(async () => (${text}\n))`));
  } catch (err) {
    return false;
  }
}

const wrapped = (text) => `
  const done = arguments[arguments.length - 1];
  ${PREPARE}
  const finish = (answer) => done({ ...answer, errors: errorsForTest.splice(0) });
  (async () => ${isExpression(text) ? `(${text}\n)` : `{ ${text}\n }`})().then(
    (value) => finish(value === undefined ? { nothing: true } : { value }),
    (error) => finish({ failure: error + ' ' + (error?.stack || '') })
  );`;

const ask = (port, method, url, body) => new Promise((resolve, reject) => {
  const request = http.request({ host: '127.0.0.1', port, method, path: url, agent: false, headers: { 'Content-Type': 'application/json' } }, async (response) => {
    let text = '';
    try {
      for await (const part of response.setEncoding('utf-8')) text += part;
      const { value } = JSON.parse(text);
      if (value?.error) reject(new Error(`${value.error}: ${value.message}`));
      else resolve(value);
    } catch (err) {
      reject(new Error(`safaridriver answered: ${text.slice(0, 200)}`));
    }
  });
  request.on('error', reject);
  request.end(body && JSON.stringify(body));
});

async function repeat(attempts, pauseMs, work) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (err) {
      if (attempt === attempts) throw err;
      await sleep(pauseMs);
    }
  }
}

async function open(file) {
  const port = await freePort();
  const driver = spawn(file, ['-p', String(port)], { stdio: 'ignore' });
  let session;
  try {
    await repeat(100, 50, () => ask(port, 'GET', '/status'));
    const { sessionId } = await repeat(SESSION_ATTEMPTS, 1000, () => ask(port, 'POST', '/session', { capabilities: { alwaysMatch: CAPABILITIES } }));
    session = `/session/${sessionId}`;
  } catch (err) {
    await endProgram(driver);
    throw err;
  }
  const call = (method, where, body) => ask(port, method, session + where, body);
  await call('POST', '/timeouts', { script: 60000, pageLoad: 30000 });

  let unused = await call('GET', '/window');
  let current = null;
  let queue = Promise.resolve();
  const inTurn = (work) => {
    const mine = queue.then(work);
    queue = mine.catch(() => {});
    return mine;
  };
  const inWindow = (handle, work) => inTurn(async () => {
    if (current !== handle) await call('POST', '/window', { handle });
    current = handle;
    return work();
  });
  const newWindow = async () => (await inTurn(() => call('POST', '/window/new', { type: IPHONE ? 'tab' : 'window' }))).handle;

  async function openPage(url, { width = 390, height = 844 } = {}) {
    const handle = unused || await newWindow();
    unused = null;
    const errors = [];
    const evaluate = async (expression, frame) => {
      const answer = await inWindow(handle, async () => {
        if (frame !== undefined) await call('POST', '/frame', { id: frame });
        try {
          return await call('POST', '/execute/async', { script: wrapped(expression), args: [] });
        } finally {
          if (frame !== undefined) await call('POST', '/frame', { id: null });
        }
      });
      errors.push(...answer.errors);
      if (answer.failure !== undefined) throw new Error(answer.failure);
      return answer.nothing ? undefined : answer.value;
    };
    const waitForFocus = () => repeat(FOCUS_ATTEMPTS, 100, async () => {
      if (!await call('POST', '/execute/sync', { script: 'if (!document.hasFocus()) window.focus(); return document.hasFocus()', args: [] })) throw new Error('another program took the focus from Safari: leave the Mac alone while the tests run');
    });
    const actAtOnce = (...actions) => inWindow(handle, async () => {
      if (!IPHONE) await waitForFocus();
      return call('POST', '/actions', { actions });
    });
    const act = async (...actions) => {
      await actAtOnce(...actions);
      await sleep(SETTLES_MS);
    };
    const resize = ({ width: wide, height: high }) => inWindow(handle, async () => {
      await call('POST', '/window/rect', { x: 0, y: 0, width: wide, height: high + TITLE_BAR });
      await sleep(SETTLES_MS);
      const [innerWide, innerHigh, outerWide, outerHigh] = await call('POST', '/execute/sync', { script: 'return [innerWidth, innerHeight, outerWidth, outerHeight]', args: [] });
      if (innerWide === wide && innerHigh === high) return;
      await call('POST', '/window/rect', { x: 0, y: 0, width: wide + outerWide - innerWide, height: high + outerHigh - innerHigh });
      await sleep(SETTLES_MS);
    });

    const send = translate('Safari', {
      'Input.dispatchMouseEvent': (event) => {
        if (event.type !== 'mouseWheel') return act({ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: mouseSteps(event) });
        if (!((event.modifiers || 0) & CONTROL)) return act({ type: 'wheel', id: 'wheel', actions: [wheelStep(event)] });
        const { x: clientX, y: clientY, deltaX, deltaY } = event;
        return evaluate(`document.elementFromPoint(${clientX}, ${clientY}).dispatchEvent(new WheelEvent('wheel', ${JSON.stringify({ bubbles: true, cancelable: true, ctrlKey: true, clientX, clientY, deltaX, deltaY })}))`);
      },
      'Input.dispatchKeyEvent': ({ type, key, modifiers, autoRepeat }) => {
        if (type !== 'keyDown') return undefined;
        const held = heldKeys(modifiers);
        return (autoRepeat ? actAtOnce : act)({
          type: 'key',
          id: 'keys',
          actions: [
            ...held.map((value) => ({ type: 'keyDown', value })),
            { type: 'keyDown', value: keyOf(key) },
            ...(autoRepeat ? [] : [{ type: 'pause', duration: 10 }]),
            { type: 'keyUp', value: keyOf(key) },
            ...held.map((value) => ({ type: 'keyUp', value }))
          ]
        });
      },
      'Input.insertText': ({ text }) => inWindow(handle, async () => {
        const [field] = Object.values(await call('GET', '/element/active'));
        await call('POST', `/element/${field}/value`, { text });
      }),
      'Emulation.setDeviceMetricsOverride': resize,
      'Emulation.setEmulatedMedia': () => evaluate(`(async () => {
        const real = matchMedia.bind(window);
        window.matchMedia = (query) => (query.includes('reduced-motion') ? { matches: true, media: query, addEventListener() {}, removeEventListener() {} } : real(query));
        const view = location.hash;
        location.hash = '#tasks';
        await new Promise((resolve) => setTimeout(resolve, 500));
        location.hash = view;
        await new Promise((resolve) => setTimeout(resolve, 300));
      })()`),
      'Emulation.setTouchEmulationEnabled': () => {},
      'Emulation.setCPUThrottlingRate': () => {},
      'Page.bringToFront': () => inWindow(handle, () => call('GET', '/title')),
      ...(IPHONE && iphoneCommands({ act, evaluate, letGo: () => inWindow(handle, () => call('DELETE', '/actions')) }))
    });

    const page = addHelpers({
      errors,
      send,
      run: (expression) => evaluate(expression),
      inFrame: async (expression) => {
        const frames = await evaluate(`document.querySelectorAll('iframe').length`);
        return frames ? evaluate(expression, frames - 1) : null;
      },
      close: () => inWindow(handle, async () => {
        const others = (await call('GET', '/window/handles')).filter((one) => one !== handle);
        if (!others.length) {
          unused = handle;
          return void await call('POST', '/url', { url: 'about:blank' });
        }
        await call('DELETE', '/window');
        [current] = others;
        await call('POST', '/window', { handle: current });
      })
    });
    if (!IPHONE) await resize({ width, height });
    await inWindow(handle, () => call('POST', '/url', { url }));
    return page;
  }

  return {
    openPage,
    close: async () => {
      await call('DELETE', '').catch(() => {});
      await endProgram(driver);
    }
  };
}

module.exports = {
  find,
  open,
  missing: 'no Safari on this computer',
  answersForTelegram: true,
  cannot: {
    'move the mouse outside the window': 'Safari does not let a test move the mouse outside the window',
    'read the page like a screen reader': 'Safari does not show a test what a screen reader gets',
    'write a network log': 'only Chrome writes a network log',
    'be started by a script': 'made for Chrome',
    'be offline': 'Safari has no offline mode for tests',
    'change the time zone': 'Safari always uses the time zone of the Mac',
    'change the pixel ratio': 'Safari always uses the pixel ratio of the display',
    'change the motion setting': 'Safari always uses the motion setting of the Mac',
    'reach buttons with Tab': 'the Tab key skips buttons in Safari, unless its settings say otherwise',
    'leave Cmd and the arrows to the page': 'Cmd with an arrow key opens the page before in Safari'
  }
};
