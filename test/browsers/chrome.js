const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startBrowser } = require('./connection');
const { TELEGRAM_SCRIPT, addHelpers, removeFolder } = require('./shared');

const CANDIDATES = {
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
  linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
  win32: ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA'].flatMap((name) => (process.env[name] ? [path.join(process.env[name], 'Google/Chrome/Application/chrome.exe'), path.join(process.env[name], 'Microsoft/Edge/Application/msedge.exe')] : []))
};

const find = (wanted) => [wanted, ...(CANDIDATES[process.platform] || [])].find((file) => file && fs.existsSync(file)) || null;

async function open(file, { args = [] } = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-browser-'));
  const pages = new Map();
  const { call, end } = await startBrowser({
    file,
    args: [
      '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
      '--disable-extensions', '--disable-background-networking', '--use-mock-keychain', ...(process.env.CI ? ['--no-sandbox'] : []), ...args, 'about:blank'
    ],
    addressIn: /(ws:\/\/\S+)/,
    onEvent: (message) => pages.get(message.sessionId)?.(message)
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
    page.close = () => call('Target.closeTarget', { targetId });
    addHelpers(page);
    await send('Page.navigate', { url });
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

module.exports = { find, open, missing: 'no Chrome, Chromium or Edge on this computer', cannot: {} };
