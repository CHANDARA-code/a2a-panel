const fs = require('node:fs');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const STANDS_STILL_MS = 80;
const REMOVE_ATTEMPTS = 50;
const ENDS_WITHIN_MS = 10000;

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

async function endProgram(proc, lastOutput = () => '') {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  const gone = new Promise((resolve) => proc.once('exit', resolve));
  const force = setTimeout(() => {
    console.error(`the browser did not end within ${ENDS_WITHIN_MS / 1000} seconds and was killed. Its last output:\n${lastOutput()}`);
    proc.kill('SIGKILL');
  }, ENDS_WITHIN_MS);
  proc.kill();
  await gone;
  clearTimeout(force);
}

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

const MOUSE_BUTTONS = { left: 0, middle: 1, right: 2 };
const KEYS = {
  Shift: '\uE008', Enter: '\uE007', Tab: '\uE004', Escape: '\uE00C', Backspace: '\uE003', Delete: '\uE017',
  ArrowLeft: '\uE012', ArrowUp: '\uE013', ArrowRight: '\uE014', ArrowDown: '\uE015',
  Home: '\uE011', End: '\uE010', PageUp: '\uE00E', PageDown: '\uE00F'
};
const CONTROL = 2;
const MODIFIER_KEYS = [[1, '\uE00A'], [CONTROL, '\uE009'], [4, '\uE03D'], [8, '\uE008']];

const keyOf = (name) => KEYS[name] || name;
const heldKeys = (modifiers = 0) => MODIFIER_KEYS.filter(([bit]) => modifiers & bit).map(([, key]) => key);
const mouseSteps = ({ type, x, y, button }) => [
  { type: 'pointerMove', origin: 'viewport', x: Math.round(x), y: Math.round(y), duration: 0 },
  ...(type === 'mousePressed' ? [{ type: 'pointerDown', button: MOUSE_BUTTONS[button] ?? 0 }] : []),
  ...(type === 'mouseReleased' ? [{ type: 'pointerUp', button: MOUSE_BUTTONS[button] ?? 0 }] : [])
];
const wheelStep = ({ x, y, deltaX = 0, deltaY = 0 }) => (
  { type: 'scroll', origin: 'viewport', x: Math.round(x), y: Math.round(y), deltaX: Math.round(deltaX), deltaY: Math.round(deltaY), duration: 0 }
);

const translate = (browser, commands) => async (method, params = {}) => {
  if (!commands[method]) throw new Error(`the ${browser} driver cannot do ${method}`);
  return commands[method](params);
};

function addHelpers(page) {
  const { send } = page;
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
    const x = left + width / 2;
    return x > 0 && x < innerWidth ? { x, y: top + height / 2, width, height } : null;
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
  page.network = ({ offline = false } = {}) => send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  return page;
}

module.exports = { CONTROL, TELEGRAM_SCRIPT, addHelpers, endProgram, heldKeys, keyOf, mouseSteps, removeFolder, sleep, translate, wheelStep };
