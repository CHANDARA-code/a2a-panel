const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startBrowser } = require('./connection');
const { CONTROL, TELEGRAM_SCRIPT, addHelpers, heldKeys, keyOf, mouseSteps, removeFolder, translate, wheelStep } = require('./shared');

const CANDIDATES = {
  darwin: ['/Applications/Firefox.app/Contents/MacOS/firefox'],
  linux: ['/usr/bin/firefox', '/usr/local/bin/firefox', '/snap/bin/firefox'],
  win32: ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA'].flatMap((name) => (process.env[name] ? [path.join(process.env[name], 'Mozilla Firefox/firefox.exe')] : []))
};
const SETTINGS = {
  'app.update.auto': false,
  'app.update.enabled': false,
  'browser.aboutwelcome.enabled': false,
  'browser.shell.checkDefaultBrowser': false,
  'datareporting.policy.dataSubmissionEnabled': false,
  'dom.disable_open_during_load': true,
  'media.peerconnection.ice.loopback': true,
  'toolkit.telemetry.enabled': false
};

const find = (wanted) => [wanted, ...(CANDIDATES[process.platform] || [])].find((file) => file && fs.existsSync(file)) || null;

function valueOf(remote) {
  if (remote.type === 'null') return null;
  if (remote.type === 'number') return Number(remote.value);
  if (remote.type === 'array') return remote.value.map(valueOf);
  if (remote.type === 'object') return Object.fromEntries(remote.value.map(([key, value]) => [key, valueOf(value)]));
  return ['string', 'boolean'].includes(remote.type) ? remote.value : undefined;
}

async function open(file) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-browser-'));
  fs.writeFileSync(path.join(profile, 'user.js'), Object.entries(SETTINGS).map(([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});\n`).join(''));
  const pages = new Set();
  const { call, end } = await startBrowser({
    file,
    args: ['--headless', '--no-remote', '--remote-debugging-port=0', '--remote-allow-system-access', '--profile', profile, 'about:blank'],
    env: { MOZ_CRASHREPORTER_DISABLE: '1', MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
    addressIn: /WebDriver BiDi listening on (ws:\/\/\S+)/,
    path: '/session',
    onEvent: ({ method, params }) => {
      if (method === 'network.beforeRequestSent' && params.isBlocked) answerForTelegram(params.request.request);
      for (const heard of pages) heard(method, params);
    }
  });
  const answerForTelegram = (request) => call('network.provideResponse', {
    request,
    statusCode: 200,
    reasonPhrase: 'OK',
    headers: [{ name: 'Content-Type', value: { type: 'string', value: 'text/javascript' } }],
    body: { type: 'string', value: TELEGRAM_SCRIPT }
  }).catch(() => {});
  const evaluate = async (context, expression) => {
    const { type, result, exceptionDetails } = await call('script.evaluate', { expression, target: { context }, awaitPromise: true, resultOwnership: 'none' });
    if (type === 'exception') throw new Error(exceptionDetails.text);
    return valueOf(result);
  };

  await call('session.new', { capabilities: {} });
  await call('session.subscribe', { events: ['log.entryAdded', 'network.beforeRequestSent', 'browsingContext.contextCreated'] });
  await call('network.addIntercept', { phases: ['beforeRequestSent'], urlPatterns: [{ type: 'pattern', protocol: 'https', hostname: 'telegram.org' }] });

  async function openPage(url, { width = 390, height = 844, phone = true, privateWindow = true } = {}) {
    const { userContext } = privateWindow ? await call('browser.createUserContext') : { userContext: 'default' };
    const { context } = await call('browsingContext.create', { type: 'window', userContext });
    const errors = [];
    const family = new Set([context]);
    const heard = (method, params) => {
      if (method === 'browsingContext.contextCreated' && family.has(params.parent)) family.add(params.context);
      if (method === 'log.entryAdded' && params.type === 'javascript' && params.level === 'error' && family.has(params.source.context)) errors.push(params.text);
    };
    pages.add(heard);
    const resize = (size, devicePixelRatio) => call('browsingContext.setViewport', { context, viewport: size, devicePixelRatio });
    const act = (...actions) => call('input.performActions', { context, actions });
    const press = (keys) => act({ type: 'key', id: 'keys', actions: keys });

    const send = translate('Firefox', {
      'Input.dispatchMouseEvent': (event) => {
        if (event.type !== 'mouseWheel') return act({ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: mouseSteps(event) });
        const [control] = heldKeys((event.modifiers || 0) & CONTROL);
        if (!control) return act({ type: 'wheel', id: 'wheel', actions: [wheelStep(event)] });
        return act(
          { type: 'key', id: 'keys', actions: [{ type: 'keyDown', value: control }, { type: 'pause' }, { type: 'keyUp', value: control }] },
          { type: 'wheel', id: 'wheel', actions: [{ type: 'pause' }, wheelStep(event)] }
        );
      },
      'Input.dispatchKeyEvent': ({ type, key, modifiers }) => {
        if (type === 'char') return undefined;
        const held = heldKeys(modifiers);
        if (type === 'keyUp') return press([{ type: 'keyUp', value: keyOf(key) }, ...held.map((value) => ({ type: 'keyUp', value }))]);
        return press([...held.map((value) => ({ type: 'keyDown', value })), { type: 'keyDown', value: keyOf(key) }]);
      },
      'Input.insertText': ({ text }) => press([...text].map((letter) => (letter === '\n' ? keyOf('Enter') : letter)).flatMap((value) => [{ type: 'keyDown', value }, { type: 'keyUp', value }])),
      'Emulation.setDeviceMetricsOverride': (size) => resize({ width: size.width, height: size.height }, size.deviceScaleFactor),
      'Emulation.setTimezoneOverride': ({ timezoneId }) => call('emulation.setTimezoneOverride', { contexts: [context], timezone: timezoneId || null }),
      'Emulation.setEmulatedMedia': async ({ features: [{ value }] }) => {
        const { contexts: [window] } = await call('browsingContext.getTree', { 'moz:scope': 'chrome' });
        await evaluate(window.context, `Services.prefs.setIntPref('ui.prefersReducedMotion', ${value === 'reduce' ? 1 : 0})`);
      },
      'Emulation.setTouchEmulationEnabled': () => {},
      'Emulation.setCPUThrottlingRate': () => {},
      'Network.emulateNetworkConditions': ({ offline }) => call('emulation.setNetworkConditions', { contexts: [context], networkConditions: offline ? { type: 'offline' } : null }),
      'Page.bringToFront': () => call('browsingContext.activate', { context }),
      'Page.captureScreenshot': () => call('browsingContext.captureScreenshot', { context })
    });

    const page = addHelpers({
      errors,
      send,
      run: (expression) => evaluate(context, expression),
      inFrame: async (expression) => {
        const { contexts: [tree] } = await call('browsingContext.getTree', { root: context });
        const frame = tree.children.at(-1);
        return frame ? evaluate(frame.context, expression) : null;
      },
      close: async () => {
        await call('browsingContext.close', { context });
        pages.delete(heard);
      }
    });
    await resize({ width, height }, phone ? 2 : 1);
    await call('browsingContext.navigate', { context, url, wait: 'interactive' });
    return page;
  }

  return {
    openPage,
    close: async () => {
      await end();
      await removeFolder(profile);
    }
  };
}

module.exports = {
  find,
  open,
  missing: 'no Firefox on this computer',
  cannot: {
    'move the mouse outside the window': 'Firefox does not let a test move the mouse outside the window',
    'read the page like a screen reader': 'Firefox does not show a test what a screen reader gets',
    'write a network log': 'only Chrome writes a network log',
    'be started by a script': 'made for Chrome',
    'report a repeated error once': 'Agent Office still reports the same error several times in Firefox'
  }
};
