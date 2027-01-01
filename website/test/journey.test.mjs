import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';

const require = createRequire(import.meta.url);
const { findBrowser, noBrowser, openBrowser, sleep } = require('../../test/browser-driver.js');
const site = path.resolve(import.meta.dirname, '..');
const axe = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const file = findBrowser();
const skip = file ? false : noBrowser;
let server;
let browser;
let origin;

const freePort = () => new Promise((done) => {
  const probe = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => done(port));
  });
});

before(async () => {
  if (skip) return;
  if (process.env.A2A_SITE) {
    origin = new URL(process.env.A2A_SITE).origin;
    browser = await openBrowser(file);
    return;
  }
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [path.join(site, 'node_modules/wrangler/bin/wrangler.js'), 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port)], { cwd: site, stdio: 'ignore', env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' } });
  for (let i = 0; ; i += 1) {
    if (await fetch(origin).then((answer) => answer.ok, () => false)) break;
    if (i > 150) throw new Error('the local Cloudflare server did not start');
    await sleep(200);
  }
  browser = await openBrowser(file);
});

after(async () => {
  await browser?.close();
  if (!server) return;
  const gone = new Promise((done) => server.once('exit', done));
  server.kill('SIGTERM');
  await gone;
});

const WATCH = `window.__blocked = []; document.addEventListener('securitypolicyviolation', (event) => window.__blocked.push(event.violatedDirective + ' ' + event.blockedURI));`;

async function open(address, { scheme = 'light', still = false, ...size } = {}) {
  const page = await browser.openPage('about:blank', { width: 1280, height: 860, phone: false, ...size });
  await page.send('Page.enable');
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: WATCH });
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: still ? 'reduce' : 'no-preference' }] });
  await page.send('Page.navigate', { url: origin + address });
  await page.until('the page', `document.readyState === 'complete' && !!document.querySelector('main') && location.pathname !== 'blank'`);
  await page.until('React', `Object.keys(document.querySelector('main')).some((key) => key.startsWith('__react'))`);
  page.key = async (key, code = key) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: { Enter: 13, Tab: 9, ArrowRight: 39, ArrowLeft: 37, End: 35, Home: 36, Escape: 27 }[key], text: key === 'Enter' ? '\r' : undefined });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code });
  };
  return page;
}

async function clean(page) {
  assert.deepEqual(await page.run('window.__blocked'), []);
  assert.equal(await page.run('document.cookie'), '');
  assert.deepEqual(page.errors, []);
  await page.close();
}

test('the start page shows the live office without blocked content', { skip }, async () => {
  const page = await open('/');
  await page.until('the live office', `document.querySelector('iframe')?.className.includes('live')`);
  assert.equal(await page.run(`document.querySelector('iframe').inert`), true);
  assert.equal(await page.inFrame('people.size > 5'), true);
  assert.equal(await page.inFrame('self.origin'), 'null');
  await clean(page);
});

test('phones and people who want less motion get a still picture', { skip }, async () => {
  await Promise.all([{ still: true }, { width: 390, height: 844, phone: true }].map(async (options) => {
    const page = await open('/', options);
    await sleep(3000);
    assert.equal(await page.run(`document.querySelectorAll('iframe').length`), 0);
    assert.equal(await page.run(`(() => { const picture = document.querySelector('picture img'); return picture.complete && picture.naturalWidth > 0; })()`), true);
    await clean(page);
  }));
});

const SWITCH = `[...document.querySelectorAll('.navbar button')].find((button) => button.offsetWidth && button.title.startsWith('Switch to'))`;
const COLORS = `JSON.stringify({
  theme: document.documentElement.dataset.theme,
  offers: ${SWITCH}.getAttribute('aria-label'),
  page: getComputedStyle(document.documentElement).backgroundColor,
  top: getComputedStyle(document.querySelector('main section') ?? document.querySelector('.navbar')).backgroundImage,
  bar: getComputedStyle(document.querySelector('.navbar')).backgroundColor
})`;
const CHOICE = `localStorage.getItem(Object.keys(localStorage).find((key) => key.startsWith('theme')))`;
const other = (mode) => (mode === 'dark' ? 'light' : 'dark');
const computer = (page, mode) => page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: mode }] });

test('every click on the switch changes the colors, on every kind of page', { skip }, async () => {
  await Promise.all(['light', 'dark'].flatMap((scheme) => ['/', '/docs/introduction'].map(async (address) => {
    const page = await open(address, { scheme });
    let before = JSON.parse(await page.run(COLORS));
    assert.equal(before.theme, scheme);
    for (let click = 1; click <= 3; click += 1) {
      await page.run(`${SWITCH}.click()`);
      await page.until('the other mode', `document.documentElement.dataset.theme === '${other(before.theme)}' && ${SWITCH}.title === 'Switch to ${before.theme} mode'`);
      await sleep(350);
      const now = JSON.parse(await page.run(COLORS));
      assert.notEqual(now.page, before.page, `${address} click ${click}: the page`);
      assert.notEqual(now.bar, before.bar, `${address} click ${click}: the bar`);
      if (address === '/') assert.notEqual(now.top, before.top, `${address} click ${click}: the sky`);
      before = now;
    }
    await clean(page);
  })));
});

test('the page follows the computer until someone chooses, and remembers the choice', { skip }, async () => {
  const page = await open('/docs/introduction', { scheme: 'light' });
  const shows = (mode) => page.until(`${mode} colors`, `document.documentElement.dataset.theme === '${mode}'`);
  await computer(page, 'dark');
  await shows('dark');
  await page.run(`${SWITCH}.click()`);
  await shows('light');
  assert.equal(await page.run(CHOICE), 'light');
  await page.send('Page.reload');
  await sleep(300);
  await page.until('the page again', `document.readyState === 'complete' && !!${SWITCH} && !${SWITCH}.disabled`);
  await shows('light');
  await page.run(`${SWITCH}.click()`);
  await shows('dark');
  assert.equal(await page.run(CHOICE), null);
  await computer(page, 'light');
  await shows('light');
  await clean(page);
});

test('the live office changes between morning and evening without starting again', { skip }, async () => {
  const page = await open('/', { scheme: 'dark' });
  await page.until('the live office', `document.querySelector('iframe')?.className.includes('live')`);
  assert.equal(await page.inFrame('hourNow()'), 19.5);
  await page.inFrame('window.stillHere = true');
  await page.run(`${SWITCH}.click()`);
  await sleep(600);
  assert.equal(await page.inFrame('hourNow()'), 10.5);
  await page.run(`${SWITCH}.click()`);
  await sleep(600);
  assert.equal(await page.inFrame('hourNow()'), 19.5);
  assert.equal(await page.inFrame('stillHere'), true);
  await clean(page);
});

test('the pictures are bright in light mode and dark in dark mode', { skip }, async () => {
  const brightness = `(async () => {
    const shown = [...document.querySelectorAll('main img')].filter((item) => item.offsetWidth && /\\/(office|panel)-/.test(item.src));
    const result = [];
    for (const { src } of shown) {
      const picture = new Image();
      picture.src = src;
      await picture.decode();
      const paper = new OffscreenCanvas(40, 40).getContext('2d');
      paper.drawImage(picture, 0, 0, 40, 40);
      const { data } = paper.getImageData(0, 0, 40, src.includes('office') ? 10 : 40);
      let sum = 0;
      for (let at = 0; at < data.length; at += 4) sum += (data[at] + data[at + 1] + data[at + 2]) / 3;
      result.push({ name: src.split('/').pop(), value: Math.round(sum / (data.length / 4)) });
    }
    return result;
  })()`;
  const look = async (scheme) => {
    const page = await open('/', { scheme, still: true });
    const found = await page.run(brightness);
    await clean(page);
    return found;
  };
  const [light, dark] = await Promise.all(['light', 'dark'].map(look));
  assert.deepEqual(light.map(({ name }) => name), ['office-morning.webp', 'panel-light.webp']);
  assert.deepEqual(dark.map(({ name }) => name), ['office-evening.webp', 'panel-dark.webp']);
  for (const { name, value } of light) assert.ok(value > 140, `${name} has a brightness of ${value}`);
  for (const { name, value } of dark) assert.ok(value < 110, `${name} has a brightness of ${value}`);
});

test('the right pictures show before the scripts have loaded', { skip }, async () => {
  for (const [scheme, pictures] of [['light', ['office-morning.webp', 'panel-light.webp']], ['dark', ['office-evening.webp', 'panel-dark.webp']]]) {
    const page = await browser.openPage('about:blank', { width: 1280, height: 860, phone: false });
    await computer(page, scheme);
    await page.send('Network.enable');
    await page.send('Network.setBlockedURLs', { urls: ['*/assets/js/*'] });
    await page.send('Page.navigate', { url: `${origin}/` });
    await page.until('the page', `document.readyState === 'complete' && !!document.querySelector('main')`);
    assert.equal(await page.run(`document.documentElement.dataset.hasHydrated`), 'false');
    assert.deepEqual(await page.run(`[...document.querySelectorAll('main img')].filter((item) => item.offsetWidth && /\\/(office|panel)-/.test(item.src)).map((item) => item.src.split('/').pop())`), pictures);
    await page.close();
  }
});

test('the ways to install work with the keyboard', { skip }, async () => {
  const page = await open('/');
  const command = `document.querySelector('[role=tabpanel] code').textContent`;
  await page.run(`document.querySelector('[role=tab]').focus()`);
  await page.key('ArrowRight');
  assert.match(await page.run(command), /^brew install/);
  await page.key('End');
  assert.match(await page.run(command), /docker compose up -d$/);
  await page.key('ArrowRight');
  assert.equal(await page.run(command), 'npm install -g a2a-panel');
  assert.equal(await page.run(`document.activeElement.textContent`), 'npm');
  assert.equal(await page.run(`document.querySelectorAll('[role=tab][tabindex="0"]').length`), 1);
  await clean(page);
});

test('copying says what happened, also when the browser refuses', { skip }, async () => {
  const page = await open('/');
  await page.run(`navigator.clipboard.writeText = async (text) => { window.__copied = text; }`);
  await page.tap('Copy');
  await page.shows('Copied');
  assert.equal(await page.run('window.__copied'), 'npm install -g a2a-panel');
  await page.run(`navigator.clipboard.writeText = async () => { throw new Error('no'); }`);
  await page.run(`document.querySelectorAll('[role=tab]')[1].click()`);
  await page.tap('Copy');
  await page.shows('did not allow copying');
  assert.match(await page.run('getSelection().toString()'), /^brew install --cask/);
  await clean(page);
});

test('search finds a page, and says so when there is nothing', { skip }, async () => {
  const page = await open('/docs/introduction');
  await page.type('.navbar input[type=search], .navbar__search-input', 'approvals');
  await page.until('results', `document.querySelectorAll('[class*=suggestion]').length > 0`);
  await page.run(`(() => { const field = document.querySelector('.navbar__search-input'); field.select(); })()`);
  await page.send('Input.insertText', { text: 'qqxxzz' });
  await page.shows('No results');
  await clean(page);
});

test('the market can be searched and recovers from no result', { skip }, async () => {
  const page = await open('/plugins');
  const count = `document.querySelectorAll('main article').length`;
  const everything = await page.run(count);
  await page.type('main input', 'office  PEOPLE');
  await page.until('one plugin', `${count} === 1`);
  await page.run(`document.querySelector('main input').select()`);
  await page.send('Input.insertText', { text: '<b>nothing</b>' });
  await page.shows('No plugin matches “<b>nothing</b>”');
  await page.tap('Show all');
  await page.until('all plugins', `${count} === ${everything}`);
  await clean(page);
});

test('every preview starts, gets data and stays closed', { skip }, async () => {
  const ids = JSON.parse(fs.readFileSync(path.join(site, '../plugins/market.json'), 'utf8')).plugins.map((plugin) => plugin.id);
  await Promise.all(ids.map(async (id) => {
    const page = await open(`/plugins/${id}`);
    assert.equal(await page.run(`document.querySelectorAll('iframe').length`), 0);
    await page.tap('Try it here');
    await page.until('the frame', `!!document.querySelector('iframe')`);
    await sleep(1800);
    assert.equal(await page.run(`document.querySelector('iframe').getAttribute('sandbox')`), 'allow-scripts');
    assert.equal(await page.inFrame('self.origin'), 'null', id);
    assert.equal(await page.inFrame(`fetch('/').then(() => 'open', () => 'closed')`), 'closed', id);
    assert.equal(await page.inFrame(`(() => { try { localStorage.length; return 'open'; } catch { return 'closed'; } })()`), 'closed', id);
    assert.equal(await page.inFrame('document.documentElement.dataset.theme'), 'light', id);
    await page.inFrame(`parent.postMessage({ a2a: 1, type: 'open', what: 'approvals' }, '*')`);
    await page.shows('In your panel, this opens the approvals');
    await page.inFrame(`parent.postMessage({ a2a: 1, type: 'open', what: '__proto__' }, '*')`);
    await page.inFrame(`parent.postMessage('nonsense', '*')`);
    await sleep(100);
    assert.match(await page.run(`document.querySelector('main p[role=status]').innerText`), /the approvals that wait for you/, id);
    await clean(page);
  }));
});

test('people can go to the unreleased version of the same page and back', { skip }, async () => {
  const page = await open('/docs/plugins');
  await page.run(`[...document.querySelectorAll('.navbar .dropdown__link')].find((link) => link.textContent === 'Next').click()`);
  await page.until('the next version', `location.pathname === '/docs/next/plugins'`);
  await page.shows('unreleased');
  await page.run(`document.querySelector('.theme-doc-version-banner a').click()`);
  await page.until('the released version', `location.pathname === '/docs/plugins'`);
  await clean(page);
});

test('the news channel has a code to scan on a computer and a button on a phone', { skip }, async () => {
  const seen = `(() => {
    const link = [...document.querySelectorAll('main a')].find((item) => item.textContent === 'Open the channel');
    const code = document.querySelector('img[src$="telegram-channel.svg"]');
    link.scrollIntoView();
    return { href: link.href, tab: link.target, rel: link.rel, height: link.offsetHeight, code: code.offsetWidth, blank: code.getAttribute('alt') === '' };
  })()`;
  const wide = await open('/');
  const computer = await wide.run(seen);
  assert.equal(computer.href, 'https://t.me/a2apanel');
  assert.equal(computer.tab, '_blank');
  assert.match(computer.rel, /noopener/);
  assert.ok(computer.code >= 160, `the code is only ${computer.code} pixels wide`);
  assert.equal(computer.blank, false);
  await wide.until('the picture of the code', `document.querySelector('img[src$="telegram-channel.svg"]').naturalWidth > 0`);
  await clean(wide);
  const small = await open('/', { width: 390, height: 844, phone: true });
  const phone = await small.run(seen);
  assert.equal(phone.code, 0);
  assert.ok(phone.height >= 44, `the button is only ${phone.height} pixels high`);
  await clean(small);
});

test('no page is wider than a small phone', { skip }, async () => {
  const wide = [];
  for (const address of ['/', '/plugins', '/plugins/agent-office', '/docs/introduction', '/docs/install', '/docs/own-server', '/docs/plugin-reference', '/docs/prompts', '/changelog', '/nothing-here']) {
    const page = await open(address, { width: 320, height: 640, phone: true });
    const width = await page.run('document.documentElement.scrollWidth');
    if (width > 320) wide.push(`${address} ${width}`);
    await clean(page);
  }
  assert.deepEqual(wide, []);
});

test('automatic accessibility checks find nothing', { skip }, async () => {
  const views = ['/', '/plugins', '/plugins/agent-office', '/docs/introduction', '/docs/plugin-reference', '/docs/next/share-a-plugin', '/changelog', '/nothing-here'].flatMap((address) => [[address, 'light'], [address, 'dark']]);
  const problems = [];
  for (let at = 0; at < views.length; at += 4) {
    await Promise.all(views.slice(at, at + 4).map(async ([address, scheme]) => {
      const page = await open(address, { scheme, still: true });
      await page.run(axe);
      const found = await page.run(`axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }).then(({ violations }) => violations.map(({ id, nodes }) => id + ': ' + nodes.slice(0, 3).map((node) => node.target.join(' ') + ' ' + (node.any[0]?.message || '')).join(' | ')))`);
      problems.push(...found.map((problem) => `${address} ${scheme} ${problem}`));
      await page.close();
    }));
  }
  assert.deepEqual(problems, []);
});

test('addresses, old links and missing pages answer correctly', { skip }, async () => {
  const ask = (address) => fetch(origin + address, { redirect: 'manual' });
  const places = { '/docs': '/docs/introduction', '/docs/next': '/docs/next/introduction', '/install': '/docs/install', '/github': 'https://github.com/CHANDARA-code/a2a-panel', '/npm': 'https://www.npmjs.com/package/a2a-panel', '/docs/install.html': '/docs/install', '/docs/install/': '/docs/install' };
  for (const [from, to] of Object.entries(places)) {
    const answer = await ask(from);
    assert.ok([301, 302, 307, 308].includes(answer.status), `${from} answered ${answer.status}`);
    assert.equal(new URL(answer.headers.get('location'), origin).href, new URL(to, origin).href);
  }
  const missing = await ask('/docs/no-such-page');
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /Nobody works in this room/);
  for (const address of ['/_headers', '/_redirects', '/.env', '/package.json']) assert.equal((await ask(address)).status, 404, address);
  const start = await ask('/');
  assert.equal(start.headers.get('x-frame-options'), 'DENY');
  assert.match(start.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const frame = await ask('/plugin-frames/agent-office');
  assert.equal(frame.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.match(frame.headers.get('content-security-policy'), /^sandbox allow-scripts;/);
});
