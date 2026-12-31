const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { cannot, missing, openOffices, task } = require('./office-page');

let office;

before(async () => {
  if (missing) return;
  office = await openOffices();
});

after(async () => {
  if (office) await office.close();
});

const KEYS = {
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 },
  Enter: { key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 },
  ' ': { key: ' ', code: 'Space', text: ' ', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37, nativeVirtualKeyCode: 37 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38, nativeVirtualKeyCode: 38 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40, nativeVirtualKeyCode: 40 },
  '+': { key: '+', code: 'Equal', text: '+', windowsVirtualKeyCode: 187, nativeVirtualKeyCode: 187 },
  '=': { key: '=', code: 'Equal', text: '=', windowsVirtualKeyCode: 187, nativeVirtualKeyCode: 187 },
  '-': { key: '-', code: 'Minus', text: '-', windowsVirtualKeyCode: 189, nativeVirtualKeyCode: 189 },
  '0': { key: '0', code: 'Digit0', text: '0', windowsVirtualKeyCode: 48, nativeVirtualKeyCode: 48 },
  a: { key: 'a', code: 'KeyA', text: 'a', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65 },
  Delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46, nativeVirtualKeyCode: 46 }
};

const MODIFIERS = { Ctrl: 2, Cmd: 4, Alt: 1 };

async function withPage(options, run) {
  const page = await office.open(options);
  try {
    await run(page);
    assert.deepStrictEqual(page.errors, []);
  } finally {
    await page.close();
  }
}

async function sendKey(page, name, extra = {}) {
  const spec = { ...KEYS[name], ...extra };
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...spec });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...spec });
}

async function holdKey(page, name, times) {
  const spec = KEYS[name];
  for (let i = 0; i < times; i++) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', autoRepeat: i > 0, ...spec });
  }
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...spec });
}

const focusStage = (page) => page.run('stage.focus()');

const viewOf = (page) => page.run(`({ camX: cam.x, camY: cam.y, scale, free: cam.free })`);

const finiteOffice = (page) => page.run(`(() => {
  const camOk = [cam.x, cam.y, cam.toX, cam.toY, scale].every(Number.isFinite);
  const bad = [...people.values()].filter((person) => ![person.x, person.y, person.floor].every(Number.isFinite)).map((person) => person.key);
  return { camOk, bad, scale };
})()`);

const panels = (page) => page.run(`({
  card: document.getElementById('card').hidden,
  list: document.getElementById('list').hidden,
  empty: document.getElementById('empty').hidden,
  expanded: document.getElementById('people').getAttribute('aria-expanded'),
  selected: selected ? selected.key : null
})`);

const focusPlace = (page) => page.run(`(() => {
  const el = document.activeElement;
  if (!el || !el.isConnected) return { ok: false, why: 'detached', tag: el ? el.tagName : '' };
  let node = el;
  while (node && node !== document.documentElement) {
    if (node.hidden || node.getAttribute('aria-hidden') === 'true') return { ok: false, why: 'hidden', id: el.id, tag: el.tagName };
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return { ok: false, why: 'not visible', id: el.id, tag: el.tagName };
    node = node.parentElement;
  }
  return {
    ok: true,
    id: el.id || '',
    tag: el.tagName,
    inCard: Boolean(el.closest && el.closest('#card')),
    inList: Boolean(el.closest && el.closest('#list'))
  };
})()`);

const buttonNames = (page) => page.run(`[...document.querySelectorAll('button')].map((el) => {
  const label = el.getAttribute('aria-label');
  const text = (el.textContent || '').replace(/\\s+/g, ' ').trim();
  return { id: el.id, name: (label || text).replace(/\\s+/g, ' ').trim() };
})`);

async function cameraLimits(page) {
  return page.run(`(() => {
    const area = bounds();
    return { minX: area.x - area.w / 2 - 40, maxX: area.x + area.w / 2 + 40, minY: area.y - area.h / 2 - 40, maxY: area.y + area.h / 2 };
  })()`);
}

function clamped(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

async function expectStep(page, name, dx, dy) {
  const limits = await cameraLimits(page);
  const before = await viewOf(page);
  await sendKey(page, name);
  const after = await viewOf(page);
  const x = clamped(before.camX + dx, limits.minX, limits.maxX);
  const y = clamped(before.camY + dy, limits.minY, limits.maxY);
  assert.ok(Math.abs(after.camX - x) < 0.01, `${name} camX ${before.camX} -> ${after.camX}, expected ${x}`);
  assert.ok(Math.abs(after.camY - y) < 0.01, `${name} camY ${before.camY} -> ${after.camY}, expected ${y}`);
  assert.strictEqual(after.free, true, `${name} did not take the camera`);
  const finite = await finiteOffice(page);
  assert.strictEqual(finite.camOk, true);
  assert.deepStrictEqual(finite.bad, []);
}

async function expectZoom(page, name, direction) {
  const before = await viewOf(page);
  await sendKey(page, name);
  const after = await viewOf(page);
  if (direction > 0) assert.ok(after.scale > before.scale, `${name} did not zoom in (${before.scale} -> ${after.scale})`);
  if (direction < 0) assert.ok(after.scale < before.scale, `${name} did not zoom out (${before.scale} -> ${after.scale})`);
  assert.ok(Number.isFinite(after.camX) && Number.isFinite(after.camY) && Number.isFinite(after.scale));
}

const cameraRests = (page) => page.until('a resting camera', '!cam.free && cam.x === cam.toX && cam.y === cam.toY');

async function fitView(page) {
  await focusStage(page);
  await sendKey(page, '0');
  await cameraRests(page);
}

async function useShortcuts(page) {
  await fitView(page);
  const fitted = await viewOf(page);
  await expectStep(page, 'ArrowLeft', -16, 0);
  await expectStep(page, 'ArrowRight', 16, 0);
  await expectStep(page, 'ArrowUp', 0, -16);
  await expectStep(page, 'ArrowDown', 0, 16);
  await expectZoom(page, '+', 1);
  await expectZoom(page, '=', 1);
  await expectZoom(page, '-', -1);
  await fitView(page);
  const restored = await viewOf(page);
  assert.strictEqual(restored.scale, fitted.scale);
  assert.ok(Math.abs(restored.camX - fitted.camX) < 1 && Math.abs(restored.camY - fitted.camY) < 1);
  const unusedBefore = await viewOf(page);
  await sendKey(page, 'a');
  await sendKey(page, 'Delete');
  const unusedAfter = await viewOf(page);
  assert.strictEqual(unusedAfter.camX, unusedBefore.camX);
  assert.strictEqual(unusedAfter.camY, unusedBefore.camY);
  assert.strictEqual(unusedAfter.scale, unusedBefore.scale);
}

async function tabStops(page, shift = false) {
  const expected = await page.run(`(() => {
    const shown = (el) => {
      let node = el;
      while (node && node !== document.documentElement) {
        if (node.hidden) return false;
        node = node.parentElement;
      }
      const style = getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden';
    };
    return [...document.querySelectorAll('button')].map((el, index) => ({
      index,
      shown: shown(el),
      name: (el.getAttribute('aria-label') || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 60)
    })).filter((item) => item.shown);
  })()`);
  await page.run('if (document.activeElement) document.activeElement.blur()');
  const spec = shift ? { ...KEYS.Tab, modifiers: 8 } : KEYS.Tab;
  const seen = [];
  const hidden = [];
  for (let i = 0; i < expected.length + 6; i++) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...spec });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...spec });
    const place = await focusPlace(page);
    const index = await page.run('document.activeElement ? [...document.querySelectorAll("button")].indexOf(document.activeElement) : -1');
    if (!place.ok) hidden.push(place);
    seen.push(index);
  }
  const missed = expected.filter((item) => !seen.includes(item.index));
  return { missed, hidden, expected };
}

const twoPeople = () => ({
  tasks: [
    task({ id: 't1', role: 'web-engineer', project: 'shop', title: 'Fix the login form' }),
    task({ id: 't2', role: 'api-engineer', project: 'billing', title: 'Add invoices' })
  ],
  sessions: [],
  approvals: []
});

test('arrow keys, plus, minus, and zero move the office, even when nobody is there', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state(twoPeople());
    await page.run('if (document.activeElement) document.activeElement.blur()');
    for (let i = 0; i < 6 && await page.run('document.activeElement !== stage'); i++) await sendKey(page, 'Tab');
    assert.strictEqual(await page.run('document.activeElement === stage'), true);
    await page.run('openCard(people.get("task:t1"))');
    await useShortcuts(page);
    assert.strictEqual((await panels(page)).card, false, 'panning closed the card');

    await page.run(`document.getElementById('fit').focus()`);
    const parked = await viewOf(page);
    await sendKey(page, 'ArrowRight');
    const stayed = await viewOf(page);
    assert.strictEqual(stayed.camX, parked.camX, 'an arrow on a toolbar button panned the office');
    assert.strictEqual(stayed.scale, parked.scale);

    await page.state({ tasks: [], sessions: [], approvals: [] }, { reducedMotion: true });
    await page.pass(0.2);
    await page.until('an empty office', 'people.size === 0 && document.getElementById("empty").hidden === false');
    await useShortcuts(page);
    await sendKey(page, 'Escape');
    const empty = await panels(page);
    assert.strictEqual(empty.card, true);
    assert.strictEqual(empty.list, true);
    assert.strictEqual(empty.empty, false);
  });
});

test('shortcuts with Ctrl, Cmd, or Alt are left for the browser', { skip: missing || cannot('leave Cmd and the arrows to the page'), timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state(twoPeople());
    await page.run(`togglePeople(true); openCard(people.get('task:t1'));`);
    await page.run(`window.__key = null; addEventListener('keydown', (event) => { window.__key = { key: event.key, prevented: event.defaultPrevented, ctrl: event.ctrlKey, meta: event.metaKey, alt: event.altKey }; });`);
    const swallowed = [];
    for (const [name, bit] of Object.entries(MODIFIERS)) {
      for (const keyName of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '+', '=', '-', '0', 'Escape']) {
        if (keyName === 'Escape') await page.run(`openCard(people.get('task:t1')); togglePeople(true);`);
        await focusStage(page);
        const before = await viewOf(page);
        const open = await panels(page);
        await sendKey(page, keyName, { modifiers: bit });
        const after = await viewOf(page);
        const still = await panels(page);
        const seen = await page.run('window.__key');
        const acted = after.camX !== before.camX || after.camY !== before.camY || after.scale !== before.scale || still.card !== open.card || still.list !== open.list;
        const blocked = Boolean(seen && seen.prevented);
        if (acted || blocked) swallowed.push(`${name}+${keyName}`);
      }
    }
    assert.deepStrictEqual(page.errors, []);
    assert.deepStrictEqual(swallowed, []);
  });
});

test('holding a key down keeps the camera and zoom finite', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state(twoPeople());
    await focusStage(page);
    await holdKey(page, 'ArrowRight', 200);
    await holdKey(page, '+', 200);
    let finite = await finiteOffice(page);
    assert.strictEqual(finite.camOk, true);
    assert.deepStrictEqual(finite.bad, []);
    const limits = await page.run('({ min: Math.max(1, Math.round(dpr)), max: Math.round(9 * dpr) })');
    assert.ok(finite.scale >= limits.min && finite.scale <= limits.max);

    await page.state({ tasks: [], sessions: [], approvals: [] }, { reducedMotion: true });
    await page.pass(0.2);
    await page.until('an empty office', 'people.size === 0');
    await focusStage(page);
    await holdKey(page, 'ArrowLeft', 200);
    await holdKey(page, '-', 200);
    finite = await finiteOffice(page);
    assert.strictEqual(finite.camOk, true);
    assert.ok(finite.scale >= limits.min && finite.scale <= limits.max);
  });
});

test('Escape closes the card, then the list, and does nothing when nothing is open', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state(twoPeople());
    await page.run(`document.getElementById('people').focus()`);
    await sendKey(page, 'Enter');
    assert.strictEqual((await panels(page)).list, false);
    assert.strictEqual((await panels(page)).expanded, 'true');
    await page.run(`document.querySelector('#listItems button').focus()`);
    await sendKey(page, 'Enter');
    assert.strictEqual((await panels(page)).card, false);
    assert.strictEqual((await panels(page)).selected, 'task:t1');
    assert.strictEqual((await panels(page)).list, false);

    await cameraRests(page);
    const parked = await viewOf(page);
    await sendKey(page, 'Escape');
    let now = await panels(page);
    assert.strictEqual(now.card, true, 'Escape closed more than the card');
    assert.strictEqual(now.list, false, 'Escape closed the list while the card was open');
    assert.strictEqual(now.selected, null);

    await sendKey(page, 'Escape');
    now = await panels(page);
    assert.strictEqual(now.list, true);
    assert.strictEqual(now.expanded, 'false');
    assert.strictEqual(now.card, true);

    await sendKey(page, 'Escape');
    now = await panels(page);
    assert.strictEqual(now.list, true);
    assert.strictEqual(now.card, true);
    const after = await viewOf(page);
    assert.strictEqual(after.camX, parked.camX);
    assert.strictEqual(after.camY, parked.camY);
    assert.strictEqual(after.scale, parked.scale);

    await page.run('openCard(people.get("task:t2"))');
    assert.strictEqual((await panels(page)).list, true);
    await sendKey(page, 'Escape');
    now = await panels(page);
    assert.strictEqual(now.card, true);
    assert.strictEqual(now.list, true, 'Escape opened the list');
  });
});

test('Tab and Shift+Tab reach every button and skip hidden ones', { skip: missing || cannot('reach buttons with Tab'), timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state(twoPeople());
    let cycle = await tabStops(page);
    assert.deepStrictEqual(cycle.hidden, [], `Tab landed in a hidden control: ${JSON.stringify(cycle.hidden)}`);
    assert.deepStrictEqual(cycle.missed, [], `Tab missed ${JSON.stringify(cycle.missed)}`);
    assert.ok(cycle.expected.some((item) => item.name === 'People'));
    assert.ok(!cycle.expected.some((item) => item.name === 'Close' || item.name === 'Show a demo day'));

    const back = await tabStops(page, true);
    assert.deepStrictEqual(back.hidden, []);
    assert.deepStrictEqual(back.missed, []);

    await page.run('togglePeople(true); togglePeople(false);');
    assert.ok(await page.run('document.querySelectorAll("#listItems button").length > 0'));
    cycle = await tabStops(page);
    assert.deepStrictEqual(cycle.hidden, []);
    assert.deepStrictEqual(cycle.missed, []);
    assert.ok(!cycle.expected.some((item) => item.name.includes('Web engineer')));

    await page.run('togglePeople(true); openCard(people.get("task:t1"));');
    cycle = await tabStops(page);
    assert.deepStrictEqual(cycle.hidden, []);
    assert.deepStrictEqual(cycle.missed, []);
    assert.ok(cycle.expected.some((item) => item.name === 'Close'));
    assert.ok(cycle.expected.some((item) => item.name === 'Open in panel'));
    assert.ok(cycle.expected.some((item) => item.name === 'Say hi'));
    assert.ok(cycle.expected.some((item) => item.name.includes('API engineer')));

    await page.run(`document.getElementById('demo').click(); clearTimeout(demoTimer); demoTimer = 0;`);
    await page.until('demo people', 'demoData && people.size > 0');
    await page.run('openCard([...people.values()][0])');
    assert.strictEqual(await page.run(`document.getElementById('cardOpen').hidden`), true);
    cycle = await tabStops(page);
    assert.deepStrictEqual(cycle.hidden, []);
    assert.deepStrictEqual(cycle.missed, []);
    assert.ok(cycle.expected.some((item) => item.name === 'Close'));
    assert.ok(!cycle.expected.some((item) => item.name === 'Open in panel'));
    await page.run(`document.getElementById('demo').click()`);

    await page.state({ tasks: [], sessions: [], approvals: [] }, { reducedMotion: true });
    await page.pass(0.2);
    await page.until('the empty office', 'people.size === 0 && document.getElementById("empty").hidden === false');
    cycle = await tabStops(page);
    assert.deepStrictEqual(cycle.hidden, []);
    assert.deepStrictEqual(cycle.missed, []);
    assert.ok(cycle.expected.some((item) => item.name === 'Show a demo day'));
    assert.ok(!cycle.expected.some((item) => item.name === 'Close'));
  });
});

test('opening a card from the keyboard moves focus into it and closing puts focus back', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state(twoPeople());
    await page.run(`document.getElementById('people').focus()`);
    await sendKey(page, 'Enter');
    await page.run(`document.querySelector('#listItems button').focus()`);
    const row = await page.run(`document.querySelector('#listItems button').textContent`);
    await sendKey(page, 'Enter');
    assert.strictEqual((await panels(page)).card, false);
    assert.strictEqual(await page.run(`document.getElementById('cardName').textContent`), 'Web engineer');
    const opened = await focusPlace(page);
    assert.strictEqual(opened.ok && opened.inCard, true, `focus stayed at ${opened.tag}#${opened.id}`);
    await sendKey(page, 'Escape');
    assert.strictEqual((await panels(page)).card, true);
    assert.strictEqual((await panels(page)).list, false);
    const closed = await focusPlace(page);
    assert.strictEqual(closed.ok && closed.inList, true, `focus did not return to the list (${closed.tag}#${closed.id})`);
    assert.strictEqual(await page.run('document.activeElement.textContent'), row);
    assert.deepStrictEqual(page.errors, []);
  });
});

test('focus stays on a visible control when the focused person leaves', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    async function leaveRow(next, label) {
      await page.run('togglePeople(true)');
      await page.run(`document.querySelector('#listItems button').focus()`);
      await page.state(next, { reducedMotion: true });
      await page.pass(0.2);
      const place = await focusPlace(page);
      assert.strictEqual(place.ok, true, `${label}: ${place.why}`);
      assert.strictEqual(place.inList, true, `${label}: the focus went to ${place.tag}`);
    }

    await page.state(twoPeople(), { reducedMotion: true });
    await leaveRow({
      tasks: [task({ id: 't1', role: 'web-engineer', project: 'shop', title: 'Fix the login form', status: 'cancelled' }), task({ id: 't2', role: 'api-engineer', project: 'billing', title: 'Add invoices' })],
      sessions: [],
      approvals: []
    }, 'cancelled row');
    await page.until('the cancelled person has left', '!people.has("task:t1")');

    await page.state(twoPeople(), { reducedMotion: true });
    await leaveRow({
      tasks: [task({ id: 't1', role: 'web-engineer', project: 'shop', title: 'Fix the login form', status: 'failed' }), task({ id: 't2', role: 'api-engineer', project: 'billing', title: 'Add invoices' })],
      sessions: [],
      approvals: []
    }, 'failed row');

    await page.state(twoPeople(), { reducedMotion: true });
    await leaveRow({
      tasks: [task({ id: 't2', role: 'api-engineer', project: 'billing', title: 'Add invoices' })],
      sessions: [],
      approvals: []
    }, 'removed row');

    await page.state(twoPeople(), { reducedMotion: true });
    await page.run('openCard(people.get("task:t1")); document.getElementById("cardClose").focus()');
    await page.state({ tasks: [], sessions: [], approvals: [] }, { reducedMotion: true });
    await page.pass(0.2);
    await page.until('the card person has left', '!people.has("task:t1") && document.getElementById("card").hidden');
    assert.strictEqual((await focusPlace(page)).id, 'stage');

    await page.state({
      tasks: [task({ id: 't3', role: 'test-engineer', project: 'shop', title: 'Walk out' })],
      sessions: [],
      approvals: []
    });
    await page.run('openCard(people.get("task:t3")); document.getElementById("cardWave").focus()');
    await page.state({ tasks: [], sessions: [], approvals: [] });
    for (let step = 0; step < 40 && await page.run('people.has("task:t3")'); step++) await page.pass(1);
    assert.strictEqual(await page.run('people.has("task:t3")'), false);
    assert.strictEqual(await page.run(`document.getElementById('card').hidden`), true);
    assert.strictEqual((await focusPlace(page)).id, 'stage');
  });
});

test('the focus goes to the People button when the list closes or gets empty, and to the Demo button when the empty note goes', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const nobody = { tasks: [], sessions: [], approvals: [] };
    await page.state(twoPeople(), { reducedMotion: true });
    await page.run(`togglePeople(true); document.querySelector('#listItems button').focus()`);
    await sendKey(page, 'Escape');
    assert.strictEqual((await focusPlace(page)).id, 'people');

    await page.run(`togglePeople(true); document.querySelectorAll('#listItems button')[1].focus()`);
    await page.state(nobody, { reducedMotion: true });
    await page.until('an empty office', 'people.size === 0');
    assert.strictEqual((await focusPlace(page)).id, 'people');

    await page.run(`document.getElementById('emptyDemo').focus()`);
    await sendKey(page, 'Enter');
    await page.until('the demo', 'Boolean(demoData)');
    assert.strictEqual((await focusPlace(page)).id, 'demo');
  });
});

test('the office never takes the focus while the user types somewhere else in the panel', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state(twoPeople(), { reducedMotion: true });
    await page.run(`togglePeople(true); document.querySelector('#listItems button').focus()`);
    await page.run(`(() => {
      window.taken = [];
      document.hasFocus = () => false;
      const focus = HTMLElement.prototype.focus;
      HTMLElement.prototype.focus = function (...args) { window.taken.push(this.id || this.tagName); focus.apply(this, args); };
    })()`);
    await page.state({ tasks: [task({ id: 't9', project: 'aaa' }), ...twoPeople().tasks.slice(1)], sessions: [], approvals: [] }, { reducedMotion: true });
    await page.run(`openCard([...people.values()][0]); closeCard(); togglePeople(false)`);
    await page.state({ tasks: [], sessions: [], approvals: [] }, { reducedMotion: true });
    await page.until('an empty office', 'people.size === 0');
    assert.deepStrictEqual(await page.run('window.taken'), []);
  });
});

test('Enter and Space do not open a card if the person left between down and up', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    async function gap(keyName, which) {
      await page.state(twoPeople(), { reducedMotion: true });
      await page.run('togglePeople(true)');
      await page.run(`document.querySelectorAll('#listItems button')[${which}].focus()`);
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...KEYS[keyName] });
      await page.state({ tasks: [], sessions: [], approvals: [] }, { reducedMotion: true });
      await page.pass(0.2);
      await page.until('the people have left', 'people.size === 0');
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...KEYS[keyName] });
      const now = await panels(page);
      assert.strictEqual(now.card, true, `${keyName} opened a card after the person left`);
      assert.strictEqual(now.selected, null);
      assert.strictEqual((await focusPlace(page)).ok, true, `${keyName} left focus in a hidden control`);
    }

    await gap(' ', 0);
    await gap('Enter', 1);
  });
});

test('keys during a drag do not stick the person or break the camera', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state(twoPeople());
    const point = await page.pointOf('task:t1');
    await page.mouse('mousePressed', point.x, point.y, { buttons: 1 });
    await page.mouse('mouseMoved', point.x + 30, point.y - 36, { buttons: 1 });
    assert.strictEqual(await page.run(`grabbed && grabbed.key === 'task:t1' && people.get('task:t1').held`), true);
    await focusStage(page);
    for (const name of ['ArrowLeft', 'ArrowUp', '+', '-', '0', 'Escape']) await sendKey(page, name);
    await sendKey(page, 'Tab');
    const during = await page.run(`({
      grabbed: grabbed && grabbed.key,
      held: people.get('task:t1').held,
      finite: [people.get('task:t1').x, people.get('task:t1').y, cam.x, cam.y, scale].every(Number.isFinite)
    })`);
    assert.strictEqual(during.grabbed, 'task:t1');
    assert.strictEqual(during.held, true);
    assert.strictEqual(during.finite, true);
    await page.mouse('mouseReleased', point.x + 48, point.y - 12, { buttons: 0 });
    assert.strictEqual(await page.run('grabbed === null && people.get("task:t1").held === false'), true);
    await page.pass(1);
    const finite = await finiteOffice(page);
    assert.strictEqual(finite.camOk, true);
    assert.deepStrictEqual(finite.bad, []);
  });
});

test('keys during demo and as demo ends keep the office usable', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state({
      tasks: [task({ id: 'real-1', role: 'web-engineer', project: 'shop', title: 'Real work' })],
      sessions: [],
      approvals: []
    });
    await focusStage(page);
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...KEYS.ArrowRight });
    await page.run(`document.getElementById('demo').click()`);
    await page.until('demo is on', 'Boolean(demoData) && [...people.keys()].some((key) => key.includes("demo-"))');
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...KEYS.ArrowRight });
    await page.run('clearTimeout(demoTimer); demoTimer = 0;');
    assert.strictEqual(await page.run(`document.getElementById('demo').getAttribute('aria-pressed')`), 'true');
    assert.strictEqual(await page.run(`document.getElementById('demo').textContent`), 'Stop demo');
    assert.strictEqual(await page.run('people.has("task:real-1")'), false);
    await useShortcuts(page);

    await page.run('togglePeople(true)');
    await page.run(`document.querySelector('#listItems button').focus()`);
    await sendKey(page, 'Enter');
    assert.strictEqual((await panels(page)).card, false);
    assert.strictEqual(await page.run(`document.getElementById('cardOpen').hidden`), true);
    await sendKey(page, 'Escape');
    assert.strictEqual((await panels(page)).card, true);

    await focusStage(page);
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...KEYS['0'] });
    await page.run(`document.getElementById('demo').click()`);
    await page.until('demo has ended', 'demoData === null && people.has("task:real-1")');
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...KEYS['0'] });
    await sendKey(page, 'ArrowLeft');
    await sendKey(page, '+');
    await sendKey(page, 'Escape');
    const finite = await finiteOffice(page);
    assert.strictEqual(finite.camOk, true);
    assert.deepStrictEqual(finite.bad, []);
    assert.strictEqual(await page.run(`[...people.keys()].some((key) => key.includes('demo-'))`), false);
    assert.strictEqual(await page.run(`document.getElementById('demo').textContent`), 'Demo');
    assert.strictEqual(await page.run(`document.getElementById('demo').getAttribute('aria-pressed')`), 'false');
  });
});

test('keys still work when the office data is damaged', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const payloads = [
      null,
      { tasks: null, sessions: null, approvals: null },
      { tasks: 'nope', sessions: 4, approvals: { id: 1 } },
      {
        tasks: [null, 1, 'x', { id: null }, { id: '', role: {} }, { id: 0, status: 3, role: false, title: null, project: 9, startedAt: 'nope' }, { id: 'ok', role: 'web-engineer', status: 'running', title: null }],
        sessions: [null, { id: 2, state: 'nope' }, { kind: 'claude' }, { id: 's1', kind: 'claude', state: 'working', title: 4, project: false }],
        approvals: [null, 'bad', 4, { id: 'a1' }]
      }
    ];
    for (const data of payloads) {
      await page.state(data);
      await focusStage(page);
      for (const name of ['ArrowLeft', 'ArrowUp', '+', '=', '-', '0', 'Escape', 'a']) await sendKey(page, name);
      const finite = await finiteOffice(page);
      assert.strictEqual(finite.camOk, true, `camera broke for ${JSON.stringify(data)}`);
      assert.deepStrictEqual(finite.bad, []);
    }
    await page.state(twoPeople());
    await page.until('the repaired office', 'people.has("task:t1") && people.has("task:t2")');
    await fitView(page);
    await expectStep(page, 'ArrowRight', 16, 0);
  });
});

test('every button has a readable name', { skip: missing || cannot('read the page like a screen reader'), timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state(twoPeople());
    await page.run('togglePeople(true); openCard(people.get("task:t1"));');
    const names = await buttonNames(page);
    assert.ok(names.length >= 8);
    for (const button of names) {
      assert.match(button.name, /[A-Za-z]/, `${button.id || 'list row'} has no readable name (${button.name})`);
    }
    const tree = await page.send('Accessibility.getFullAXTree');
    const axButtons = tree.nodes.filter((node) => node.role && node.role.value === 'button' && !node.ignored);
    for (const node of axButtons) {
      const name = node.name && node.name.value;
      assert.match(String(name || ''), /[A-Za-z]/, `a visible button has no accessible name`);
    }
    const visible = names.filter((button) => button.name !== 'Show a demo day');
    for (const button of visible) {
      assert.ok(axButtons.some((node) => String(node.name.value).replace(/\s+/g, ' ').includes(button.name.slice(0, 12))), `screen reader missed ${button.name}`);
    }

    await page.run(`document.getElementById('demo').click(); clearTimeout(demoTimer); demoTimer = 0;`);
    assert.strictEqual(await page.run(`document.getElementById('demo').textContent`), 'Stop demo');
    await page.run(`document.getElementById('demo').click()`);
    assert.strictEqual(await page.run(`document.getElementById('demo').textContent`), 'Demo');
  });
});

test('the hud and feed can be read by a screen reader', { skip: missing || cannot('read the page like a screen reader'), timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state({
      tasks: [task({ id: 't1', role: 'web-engineer', project: 'shop', title: 'Fix the login form' })],
      sessions: [],
      approvals: []
    });
    const regions = await page.run(`({
      hudHidden: document.getElementById('hud').getAttribute('aria-hidden'),
      hudText: document.getElementById('hud').textContent,
      feedLive: document.getElementById('feed').getAttribute('aria-live'),
      feedHidden: document.getElementById('feed').getAttribute('aria-hidden'),
      canvas: document.getElementById('stage').getAttribute('aria-label'),
      dialog: document.getElementById('card').getAttribute('role'),
      labelled: document.getElementById('card').getAttribute('aria-labelledby')
    })`);
    assert.notStrictEqual(regions.hudHidden, 'true');
    assert.match(regions.hudText, /working/);
    assert.strictEqual(regions.feedLive, 'polite');
    assert.notStrictEqual(regions.feedHidden, 'true');
    assert.match(regions.canvas, /office/i);
    assert.strictEqual(regions.dialog, 'dialog');
    assert.strictEqual(regions.labelled, 'cardName');

    const tree = await page.send('Accessibility.getFullAXTree');
    const texts = tree.nodes.filter((node) => node.name && node.name.value).map((node) => String(node.name.value));
    assert.ok(texts.some((name) => /working/.test(name)), 'the hud counts are not in the accessibility tree');
    const feed = tree.nodes.find((node) => (node.properties || []).some((prop) => prop.name === 'live'));
    assert.ok(feed, 'the feed is not a live region');
    const live = feed.properties.find((prop) => prop.name === 'live');
    assert.strictEqual(live.value.value, 'polite');

    await page.state({
      tasks: [
        task({ id: 't1', role: 'web-engineer', project: 'shop', title: 'Fix the login form' }),
        task({ id: 't2', role: 'api-engineer', project: 'billing', title: 'Add invoices' })
      ],
      sessions: [],
      approvals: []
    });
    await page.until('a feed message', 'document.querySelectorAll("#feed li").length >= 1');
    assert.match(await page.run(`document.querySelector('#feed li').textContent`), /API engineer/);
  });
});

test('fifty task changes do not flood the screen reader', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state({
      tasks: [task({ id: 'seed', role: 'web-engineer', project: 'shop', title: 'Already here' })],
      sessions: [],
      approvals: []
    });
    await page.run(`window.__feedAdds = 0; new MutationObserver((records) => { for (const record of records) window.__feedAdds += record.addedNodes.length; }).observe(document.getElementById('feed'), { childList: true });`);
    const many = Array.from({ length: 50 }, (_, i) => task({ id: `bulk-${i}`, role: 'web-engineer', project: `desk-${i % 7}`, title: `Job ${i}` }));
    await page.state({ tasks: many, sessions: [], approvals: [] });
    const adds = await page.run('window.__feedAdds');
    assert.ok(adds <= 4, `the feed added ${adds} live messages for 50 tasks`);

    await page.state({ tasks: many.map((item, i) => ({ ...item, status: i === 40 ? 'failed' : 'cancelled' })), sessions: [], approvals: [] });
    const rows = await page.run(`[...document.querySelectorAll('#feed li')].map((item) => item.textContent)`);
    assert.strictEqual(rows.length, 4);
    assert.strictEqual(rows[0], 'Web engineer failed in desk-5');
    assert.strictEqual(rows[3], 'And 47 more changes');
  });
});

test('reduced motion still lets the keyboard control the office', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await page.state({
      tasks: [task({ id: 't1', role: 'web-engineer', project: 'shop', title: 'Settle at once' })],
      sessions: [],
      approvals: []
    }, { reducedMotion: true });
    await page.state({
      tasks: [
        task({ id: 't1', role: 'web-engineer', project: 'shop', title: 'Settle at once' }),
        task({ id: 't2', role: 'api-engineer', project: 'billing', title: 'Arrive settled' })
      ],
      sessions: [],
      approvals: []
    }, { reducedMotion: true });
    const motion = await page.run(`({
      card: getComputedStyle(document.getElementById('card')).animationName,
      button: getComputedStyle(document.getElementById('demo')).transitionDuration,
      reduced,
      settled: [...people.values()].every((person) => person.settled && !person.walking)
    })`);
    assert.strictEqual(motion.card, 'none');
    assert.strictEqual(motion.button, '0s');
    assert.strictEqual(motion.reduced, true);
    assert.strictEqual(motion.settled, true);
    await fitView(page);
    await expectStep(page, 'ArrowRight', 16, 0);
    await expectZoom(page, '+', 1);
    await page.run(`document.getElementById('people').focus()`);
    await sendKey(page, 'Enter');
    assert.strictEqual((await panels(page)).list, false);
    await sendKey(page, 'Escape');
    assert.strictEqual((await panels(page)).list, true);
    const finite = await finiteOffice(page);
    assert.strictEqual(finite.camOk, true);
    assert.deepStrictEqual(finite.bad, []);
  });
});
