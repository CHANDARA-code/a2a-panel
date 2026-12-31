const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { cannot, missing, openOffices, task, session, approval, ago } = require('./office-page');

let office;

before(async () => {
  if (missing) return;
  office = await openOffices();
});

after(async () => {
  if (office) await office.close();
});

const KEYS = {
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  '+': { key: '+', code: 'Equal', text: '+', windowsVirtualKeyCode: 187 },
  '=': { key: '=', code: 'Equal', text: '=', windowsVirtualKeyCode: 187 },
  '-': { key: '-', code: 'Minus', text: '-', windowsVirtualKeyCode: 189 },
  '0': { key: '0', code: 'Digit0', text: '0', windowsVirtualKeyCode: 48 }
};

async function withPage(options, run) {
  const page = await office.open(options);
  try {
    await run(page);
    assert.deepStrictEqual(page.errors, []);
  } finally {
    await page.close();
  }
}

const screenOf = (page, wx, wy) => page.run(`(() => ({
  x: ((${wx} - Math.round(cam.x - scene.width / 2)) * scale) / dpr,
  y: ((${wy} - Math.round(cam.y - scene.height / 2)) * scale) / dpr
}))()`);

const cardInfo = (page) => page.run(`(() => {
  const card = document.getElementById('card');
  const dts = [...document.querySelectorAll('#cardFacts dt')].map((el) => el.textContent);
  const dds = [...document.querySelectorAll('#cardFacts dd')].map((el) => el.textContent);
  const facts = Object.fromEntries(dts.map((k, i) => [k, dds[i]]));
  return {
    hidden: card.hidden,
    name: document.getElementById('cardName').textContent,
    title: document.getElementById('cardTitle').textContent,
    facts,
    openHidden: document.getElementById('cardOpen').hidden,
    selectedKey: selected ? selected.key : null
  };
})()`);

async function clickAt(page, x, y, extra = {}) {
  const button = extra.button || 'left';
  const buttons = extra.buttons ?? (button === 'right' ? 2 : button === 'middle' ? 4 : 1);
  await page.mouse('mousePressed', x, y, { ...extra, button, buttons });
  await page.mouse('mouseReleased', x, y, { ...extra, button, buttons: 0 });
}

async function sendKey(page, name) {
  const spec = KEYS[name];
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...spec });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...spec });
}

const prepPointers = (page) => page.run('stage.setPointerCapture = () => {};');

const touchPointer = (page, type, pointerId, x, y, extra = {}) => page.run(`stage.dispatchEvent(new PointerEvent(${JSON.stringify(type)}, ${JSON.stringify({
  pointerId,
  pointerType: 'touch',
  clientX: x,
  clientY: y,
  button: 0,
  buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1,
  isPrimary: pointerId === 1,
  bubbles: true,
  cancelable: true,
  ...extra
})}))`);

const renderMany = (page, times = 1) => page.run(`(() => { for (let i = 0; i < ${times}; i++) render(); })()`);

async function waitWheel(page) {
  const started = await page.run('performance.now()');
  await page.until('the wheel cooldown', `performance.now() - ${started} >= 100`);
}

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('clicking a person opens their card, opens them in the panel, and closes in three ways', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state({
      tasks: [task({ id: 't1', role: 'web-engineer', account: 'work', project: 'shop', startedAt: ago(95), title: 'Fix the login form' })],
      sessions: [session({ id: 's1', kind: 'claude', account: 'home', project: 'docs', state: 'working', createdAt: ago(185), title: 'Summer menu' })],
      approvals: []
    });

    const p1 = await page.pointOf('task:t1');
    await clickAt(page, p1.x, p1.y);
    const taskCard = await cardInfo(page);
    assert.strictEqual(taskCard.hidden, false);
    assert.strictEqual(taskCard.name, 'Web engineer');
    assert.strictEqual(taskCard.title, 'Fix the login form');
    assert.strictEqual(taskCard.facts.Project, 'shop');
    assert.strictEqual(taskCard.facts.Account, 'work');
    assert.match(taskCard.facts.Since, /^1:3[4-9]$|^1:4[0-5]$/);

    await page.run(`document.getElementById('cardOpen').click()`);
    await page.until('the task open message', 'asked.length >= 1');
    assert.deepStrictEqual(await page.run('asked'), [{ a2a: 1, type: 'open', what: 'task', id: 't1' }]);

    await page.run(`document.getElementById('cardClose').click()`);
    assert.strictEqual((await cardInfo(page)).hidden, true);
    assert.strictEqual((await cardInfo(page)).selectedKey, null);

    await page.run('asked.length = 0');
    const p2 = await page.pointOf('session:s1');
    await clickAt(page, p2.x, p2.y);
    const sessionCard = await cardInfo(page);
    assert.strictEqual(sessionCard.hidden, false);
    assert.strictEqual(sessionCard.name, 'Claude Code');
    assert.strictEqual(sessionCard.title, 'Summer menu');
    assert.strictEqual(sessionCard.facts.Project, 'docs');
    assert.strictEqual(sessionCard.facts.Account, 'home');
    assert.match(sessionCard.facts.Since, /^3:0[4-9]$|^3:1[0-5]$/);

    await page.run(`document.getElementById('cardOpen').click()`);
    await page.until('the session open message', 'asked.length >= 1');
    assert.deepStrictEqual(await page.run('asked'), [{ a2a: 1, type: 'open', what: 'session', id: 's1' }]);

    await sendKey(page, 'Escape');
    assert.strictEqual((await cardInfo(page)).hidden, true);
    assert.strictEqual((await cardInfo(page)).selectedKey, null);

    await clickAt(page, p1.x, p1.y);
    assert.strictEqual((await cardInfo(page)).hidden, false);
    const floorX = await page.run('cat.x < 45 ? 170 : 25');
    const emptyFloor = await screenOf(page, floorX, -18);
    await clickAt(page, emptyFloor.x, emptyFloor.y);
    assert.strictEqual((await cardInfo(page)).hidden, true);
    assert.strictEqual((await cardInfo(page)).selectedKey, null);
  });
});

test('an open card closes when the person leaves', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state({
      tasks: [task({ id: 't1', role: 'web-engineer', project: 'shop', title: 'First task' })],
      sessions: [],
      approvals: []
    });

    const p1 = await page.pointOf('task:t1');
    await clickAt(page, p1.x, p1.y);
    assert.strictEqual((await cardInfo(page)).hidden, false);

    await page.state({ tasks: [], sessions: [], approvals: [] });
    await page.pass(30);
    assert.strictEqual(await page.run(`people.has('task:t1')`), false);
    assert.strictEqual((await cardInfo(page)).hidden, true);
    assert.strictEqual((await cardInfo(page)).selectedKey, null);

    await page.state({
      tasks: [task({ id: 't2', role: 'api-engineer', project: 'shop', title: 'Reduced motion task' })],
      sessions: [],
      approvals: []
    }, { reducedMotion: true });

    const p2 = await page.pointOf('task:t2');
    await clickAt(page, p2.x, p2.y);
    assert.strictEqual((await cardInfo(page)).hidden, false);

    await page.state({ tasks: [], sessions: [], approvals: [] }, { reducedMotion: true });
    await page.pass(1);
    assert.strictEqual(await page.run(`people.has('task:t2')`), false);
    assert.strictEqual((await cardInfo(page)).hidden, true);
    assert.strictEqual((await cardInfo(page)).selectedKey, null);
  });
});

test('no card opens if the person leaves between press and release', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state({
      tasks: [task({ id: 't1', role: 'api-engineer', project: 'shop', title: 'Leaving mid-click' })],
      sessions: [],
      approvals: []
    });

    const p = await page.pointOf('task:t1');
    await page.mouse('mousePressed', p.x, p.y, { buttons: 1 });
    await page.state({ tasks: [], sessions: [], approvals: [] });
    await page.pass(30);
    assert.strictEqual(await page.run(`people.has('task:t1')`), false);
    await page.mouse('mouseReleased', p.x, p.y, { buttons: 0 });
    assert.strictEqual((await cardInfo(page)).hidden, true);
    assert.strictEqual((await cardInfo(page)).selectedKey, null);
  });
});

test('dropped people return to their place and leave if cancelled while held', { skip: missing || cannot('move the mouse outside the window'), timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state({
      tasks: [
        task({ id: 't1', role: 'web-engineer', project: 'shop', title: 'Build checkout' }),
        task({ id: 't2', role: 'api-engineer', project: 'billing', title: 'Add invoices' }),
        task({ id: 't3', role: 'test-engineer', project: 'search', title: 'Check ranking' })
      ],
      sessions: [],
      approvals: []
    });

    const home = await page.run(`(() => { const p = people.get('task:t1'); return { x: p.x, y: p.y, floor: p.floor }; })()`);
    const boundsInfo = await page.run(`({ right: buildingW(), roofTop: floorY(floorCount() - 1) - 58 })`);
    const drops = [
      { name: 'another floor', wx: 120, wy: -20 },
      { name: 'outside left', wx: -90, wy: -50 },
      { name: 'outside right', wx: boundsInfo.right + 90, wy: -50 },
      { name: 'high above the roof', wx: 120, wy: boundsInfo.roofTop - 90 }
    ];

    for (const target of drops) {
      const start = await page.pointOf('task:t1');
      const end = await screenOf(page, target.wx, target.wy - 30);
      await page.mouse('mousePressed', start.x, start.y, { buttons: 1 });
      await page.mouse('mouseMoved', start.x + 12, start.y - 12, { buttons: 1 });
      await page.mouse('mouseMoved', end.x, end.y, { buttons: 1 });
      assert.strictEqual(await page.run(`grabbed && grabbed.key === 'task:t1' && people.get('task:t1').held === true`), true, `expected grab before dropping ${target.name}`);
      await page.mouse('mouseReleased', end.x, end.y, { buttons: 0 });
      assert.strictEqual(await page.run(`grabbed === null && people.get('task:t1').held === false`), true, `expected drop at ${target.name}`);
      await page.pass(45);
      const afterDrop = await page.run(`(() => { const p = people.get('task:t1'); return p ? { x: p.x, y: p.y, floor: p.floor, settled: p.settled } : null; })()`);
      assert.ok(afterDrop, `person was lost after drop at ${target.name}`);
      assert.strictEqual(afterDrop.settled, true, `person did not settle after drop at ${target.name}`);
      assert.strictEqual(afterDrop.floor, home.floor, `wrong floor after drop at ${target.name}`);
      assert.ok(Math.abs(afterDrop.x - home.x) < 1 && Math.abs(afterDrop.y - home.y) < 1, `wrong position after drop at ${target.name}`);
    }

    const start = await page.pointOf('task:t1');
    const hold = await screenOf(page, 140, -100);
    await page.mouse('mousePressed', start.x, start.y, { buttons: 1 });
    await page.mouse('mouseMoved', start.x + 14, start.y - 14, { buttons: 1 });
    await page.mouse('mouseMoved', hold.x, hold.y, { buttons: 1 });
    assert.strictEqual(await page.run(`grabbed && grabbed.key === 'task:t1' && people.get('task:t1').held === true`), true);

    await page.state({
      tasks: [
        task({ id: 't1', role: 'web-engineer', project: 'shop', title: 'Build checkout', status: 'cancelled' }),
        task({ id: 't2', role: 'api-engineer', project: 'billing', title: 'Add invoices' }),
        task({ id: 't3', role: 'test-engineer', project: 'search', title: 'Check ranking' })
      ],
      sessions: [],
      approvals: []
    });
    assert.strictEqual(await page.run(`people.has('task:t1') && people.get('task:t1').held === true`), true);

    await page.mouse('mouseReleased', hold.x, hold.y, { buttons: 0 });
    assert.strictEqual(await page.run(`grabbed === null && people.get('task:t1').held === false`), true);
    await page.pass(45);
    assert.strictEqual(await page.run(`people.has('task:t1')`), false);
    assert.strictEqual(await page.run(`people.has('task:t2') && people.has('task:t3')`), true);
  });
});

test('pointercancel and a second finger during a drag drop the person cleanly', { skip: missing, timeout: 60000 }, async () => {
  await withPage({ touch: true }, async (page) => {
    await page.state({
      tasks: [task({ id: 't1', role: 'web-engineer', project: 'shop', title: 'Handle touch cancel' })],
      sessions: [],
      approvals: []
    });
    await prepPointers(page);

    async function assertNoStick(label) {
      assert.strictEqual(await page.run(`grabbed === null && people.get('task:t1').held === false`), true, `${label}: person stayed held`);
      assert.strictEqual(await page.run('press === null'), true, `${label}: press was not cleared`);
      const before = await page.view();
      await page.mouse('mouseMoved', 200, 200, { buttons: 0 });
      await page.mouse('mouseMoved', 460, 340, { buttons: 0 });
      const after = await page.view();
      assert.strictEqual(after.camX, before.camX, `${label}: camX moved without a button`);
      assert.strictEqual(after.camY, before.camY, `${label}: camY moved without a button`);
      await page.pass(30);
    }

    let p = await page.pointOf('task:t1');
    await touchPointer(page, 'pointerdown', 1, p.x, p.y);
    await touchPointer(page, 'pointermove', 1, p.x + 25, p.y - 25);
    assert.strictEqual(await page.run(`grabbed?.key === 'task:t1'`), true);
    await touchPointer(page, 'pointercancel', 1, p.x + 25, p.y - 25);
    await assertNoStick('pointercancel');

    p = await page.pointOf('task:t1');
    await touchPointer(page, 'pointerdown', 1, p.x, p.y);
    await touchPointer(page, 'pointermove', 1, p.x + 25, p.y - 25);
    assert.strictEqual(await page.run(`grabbed?.key === 'task:t1'`), true);
    await touchPointer(page, 'pointerdown', 2, p.x + 120, p.y + 40);
    assert.strictEqual(await page.run(`grabbed === null && people.get('task:t1').held === false`), true);
    await touchPointer(page, 'pointerup', 2, p.x + 120, p.y + 40);
    await touchPointer(page, 'pointerup', 1, p.x + 25, p.y - 25);
    await assertNoStick('second finger during drag');
  });
});

test('window blur and releasing the mouse outside the page drop the person and stop panning', { skip: missing || cannot('move the mouse outside the window'), timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state({
      tasks: [task({ id: 't1', role: 'web-engineer', project: 'shop', title: 'Handle blur and outside release' })],
      sessions: [],
      approvals: []
    });

    async function assertNoStick(label) {
      assert.strictEqual(await page.run(`grabbed === null && people.get('task:t1').held === false`), true, `${label}: person stayed held`);
      assert.strictEqual(await page.run('press === null'), true, `${label}: press was not cleared`);
      const before = await page.view();
      await page.mouse('mouseMoved', 200, 200, { buttons: 0 });
      await page.mouse('mouseMoved', 460, 340, { buttons: 0 });
      const after = await page.view();
      assert.strictEqual(after.camX, before.camX, `${label}: camX moved without a button`);
      assert.strictEqual(after.camY, before.camY, `${label}: camY moved without a button`);
      await page.pass(30);
    }

    let p = await page.pointOf('task:t1');
    await page.mouse('mousePressed', p.x, p.y, { buttons: 1 });
    await page.mouse('mouseMoved', p.x + 25, p.y - 25, { buttons: 1 });
    assert.strictEqual(await page.run(`grabbed?.key === 'task:t1'`), true);
    await page.run(`window.dispatchEvent(new Event('blur'))`);
    await assertNoStick('window blur');

    p = await page.pointOf('task:t1');
    await page.mouse('mousePressed', p.x, p.y, { buttons: 1 });
    await page.mouse('mouseMoved', p.x + 25, p.y - 25, { buttons: 1 });
    assert.strictEqual(await page.run(`grabbed?.key === 'task:t1'`), true);
    await page.mouse('mouseMoved', p.x + 90, p.y - 40, { buttons: 0 });
    await assertNoStick('mouse released outside the page');
  });
});

test('right and middle mouse buttons do not open cards, grab people, or stick the view', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state({
      tasks: [task({ id: 't1', role: 'web-engineer', project: 'shop', title: 'Ignore extra buttons' })],
      sessions: [],
      approvals: []
    });

    for (const [button, mask] of [['right', 2], ['middle', 4]]) {
      const p = await page.pointOf('task:t1');
      await clickAt(page, p.x, p.y, { button, buttons: mask });
      assert.strictEqual((await cardInfo(page)).hidden, true, `${button} click opened the card`);
      assert.strictEqual(await page.run('press === null'), true, `${button} click left press set`);

      const beforePersonDrag = await page.view();
      await page.mouse('mousePressed', p.x, p.y, { button, buttons: mask });
      await page.mouse('mouseMoved', p.x + 60, p.y - 40, { button: 'none', buttons: mask });
      assert.strictEqual(await page.run('grabbed === null && !people.get("task:t1").held'), true, `${button} drag grabbed a person`);
      await page.mouse('mouseReleased', p.x + 60, p.y - 40, { button, buttons: 0 });
      const afterPersonDrag = await page.view();
      assert.strictEqual(afterPersonDrag.camX, beforePersonDrag.camX, `${button} drag moved camX`);
      assert.strictEqual(afterPersonDrag.camY, beforePersonDrag.camY, `${button} drag moved camY`);

      const floor = await screenOf(page, 25, -18);
      const beforePan = await page.view();
      await page.mouse('mousePressed', floor.x, floor.y, { button, buttons: mask });
      await page.mouse('mouseMoved', floor.x + 120, floor.y + 80, { button: 'none', buttons: mask });
      if (button === 'right') await page.run(`stage.dispatchEvent(new MouseEvent('contextmenu', { clientX: ${floor.x + 120}, clientY: ${floor.y + 80}, button: 2, bubbles: true, cancelable: true }))`);
      else await page.mouse('mouseReleased', floor.x + 120, floor.y + 80, { button, buttons: 0 });
      await page.mouse('mouseMoved', floor.x + 260, floor.y + 150, { button: 'none', buttons: 0 });
      const afterPan = await page.view();
      assert.strictEqual(await page.run('press === null'), true, `${button} pan left press active`);
      assert.strictEqual(afterPan.camX, beforePan.camX, `${button} pan stuck camX to the mouse`);
      assert.strictEqual(afterPan.camY, beforePan.camY, `${button} pan stuck camY to the mouse`);
      if (button === 'right') await page.mouse('mouseReleased', floor.x + 260, floor.y + 150, { button, buttons: 0 });
    }
  });
});

test('pinch zooming in and out and lifting either finger keeps the camera smooth and finite', { skip: missing, timeout: 60000 }, async () => {
  await withPage({ touch: true }, async (page) => {
    await page.state({
      tasks: [task({ id: 't1', role: 'web-engineer', project: 'shop', title: 'Pinch smoothly' })],
      sessions: [],
      approvals: []
    });
    await prepPointers(page);

    async function assertHealthy(label) {
      await renderMany(page, 1);
      const view = await page.view();
      assert.ok(Number.isFinite(view.camX) && Number.isFinite(view.camY) && Number.isFinite(view.scale), `${label}: non-finite camera ${JSON.stringify(view)}`);
      assert.ok((await page.isPainted()) > 0.4, `${label}: building is not painted`);
      return view;
    }

    const startScale = (await page.view()).scale;
    await touchPointer(page, 'pointerdown', 1, 560, 410);
    await touchPointer(page, 'pointerdown', 2, 680, 410);
    await touchPointer(page, 'pointermove', 1, 500, 410);
    await touchPointer(page, 'pointermove', 2, 740, 410);
    const zoomedIn = await assertHealthy('pinch zoom in');
    assert.ok(zoomedIn.scale > startScale, `expected pinch out to zoom in (${startScale} -> ${zoomedIn.scale})`);

    await touchPointer(page, 'pointermove', 1, 560, 410);
    await touchPointer(page, 'pointermove', 2, 680, 410);
    const zoomedOut = await assertHealthy('pinch zoom out');
    assert.ok(zoomedOut.scale < zoomedIn.scale, `expected pinch in to zoom out (${zoomedIn.scale} -> ${zoomedOut.scale})`);

    await touchPointer(page, 'pointerup', 2, 680, 410);
    const afterLift2 = await page.view();
    for (let step = 1; step <= 4; step++) {
      await touchPointer(page, 'pointermove', 1, 560 + step * 12, 410 + step * 6);
      const now = await assertHealthy(`continue with finger 1 step ${step}`);
      assert.strictEqual(now.scale, afterLift2.scale, 'lifting finger 2 caused unwanted zoom');
      assert.ok(Math.hypot(now.camX - afterLift2.camX, now.camY - afterLift2.camY) < 60, 'lifting finger 2 caused a camera jump');
    }
    await touchPointer(page, 'pointerup', 1, 608, 434);

    await touchPointer(page, 'pointerdown', 1, 560, 410);
    await touchPointer(page, 'pointerdown', 2, 680, 410);
    await touchPointer(page, 'pointermove', 2, 740, 410);
    await touchPointer(page, 'pointerup', 1, 560, 410);
    const afterLift1 = await page.view();
    for (let step = 1; step <= 4; step++) {
      await touchPointer(page, 'pointermove', 2, 740 - step * 12, 410 + step * 6);
      const now = await assertHealthy(`continue with finger 2 step ${step}`);
      assert.strictEqual(now.scale, afterLift1.scale, 'lifting finger 1 caused unwanted zoom');
      assert.ok(Math.hypot(now.camX - afterLift1.camX, now.camY - afterLift1.camY) < 60, 'lifting finger 1 caused a camera jump');
    }
    await touchPointer(page, 'pointerup', 2, 692, 434);
  });
});

test('pinching from zero distance, adding a third finger, or cancelling mid-pinch keeps the camera finite and painted', { skip: missing, timeout: 60000 }, async () => {
  await withPage({ touch: true }, async (page) => {
    await page.state({
      tasks: [task({ id: 't1', role: 'web-engineer', project: 'shop', title: 'Pinch edge cases' })],
      sessions: [],
      approvals: []
    });
    await prepPointers(page);

    async function assertHealthy(label) {
      await renderMany(page, 1);
      const raw = await page.run('({ ok: Number.isFinite(cam.x) && Number.isFinite(cam.y) && Number.isFinite(scale), camX: String(cam.x), camY: String(cam.y), scale: String(scale) })');
      assert.strictEqual(raw.ok, true, `${label}: non-finite camera ${JSON.stringify(raw)}`);
      assert.ok((await page.isPainted()) > 0.4, `${label}: building is not painted`);
      return page.view();
    }

    await touchPointer(page, 'pointerdown', 1, 640, 410);
    await touchPointer(page, 'pointerdown', 2, 640, 410);
    await touchPointer(page, 'pointermove', 1, 620, 410);
    await touchPointer(page, 'pointermove', 2, 680, 410);
    await assertHealthy('zero distance pinch');
    await touchPointer(page, 'pointerup', 1, 620, 410);
    await touchPointer(page, 'pointerup', 2, 680, 410);

    await touchPointer(page, 'pointerdown', 1, 560, 410);
    await touchPointer(page, 'pointerdown', 2, 700, 410);
    await touchPointer(page, 'pointerdown', 3, 630, 320);
    await touchPointer(page, 'pointermove', 3, 660, 300);
    await touchPointer(page, 'pointermove', 1, 520, 410);
    await touchPointer(page, 'pointerup', 3, 660, 300);
    await touchPointer(page, 'pointermove', 2, 740, 410);
    await assertHealthy('third finger during pinch');
    await touchPointer(page, 'pointerup', 1, 520, 410);
    await touchPointer(page, 'pointerup', 2, 740, 410);

    await touchPointer(page, 'pointerdown', 1, 560, 410);
    await touchPointer(page, 'pointerdown', 2, 700, 410);
    await touchPointer(page, 'pointermove', 2, 760, 410);
    await touchPointer(page, 'pointercancel', 1, 560, 410);
    const afterCancel = await page.view();
    await touchPointer(page, 'pointermove', 2, 740, 420);
    const movedAfterCancel = await assertHealthy('move after pinch pointercancel');
    assert.strictEqual(movedAfterCancel.scale, afterCancel.scale);
    await touchPointer(page, 'pointercancel', 2, 740, 420);

    await page.run(`document.getElementById('fit').click()`);
    await page.pass(3);
    await assertHealthy('Fit after pinch');
  });
});

test('zooming past both limits and panning far in all directions never loses the building', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state({
      tasks: [task({ id: 't1', role: 'web-engineer', project: 'shop', title: 'Stay in view' })],
      sessions: [],
      approvals: []
    });

    const limits = await page.run('({ min: Math.max(1, Math.round(dpr)), max: Math.round(9 * dpr) })');
    const fitted = await page.view();

    await waitWheel(page);
    await page.mouse('mouseWheel', 640, 410, { deltaX: 0, deltaY: -120 });
    const afterWheelIn = await page.view();
    assert.ok(afterWheelIn.scale > fitted.scale);

    await waitWheel(page);
    await page.mouse('mouseWheel', 640, 410, { deltaX: 0, deltaY: -15, modifiers: 2 });
    const afterCtrlIn = await page.view();
    assert.ok(afterCtrlIn.scale > afterWheelIn.scale);

    await waitWheel(page);
    await page.mouse('mouseWheel', 640, 410, { deltaX: 0, deltaY: 15, modifiers: 2 });
    const afterCtrlOut = await page.view();
    assert.ok(afterCtrlOut.scale < afterCtrlIn.scale);

    await waitWheel(page);
    await page.mouse('mouseWheel', 640, 410, { deltaX: 0, deltaY: 120 });
    const afterWheelOut = await page.view();
    assert.ok(afterWheelOut.scale < afterCtrlOut.scale);

    await page.run(`(() => { for (let i = 0; i < 60; i++) document.getElementById('in').click(); })()`);
    await page.run('stage.focus()');
    for (let i = 0; i < 30; i++) await sendKey(page, '+');
    for (let i = 0; i < 30; i++) await page.mouse('mouseWheel', 640, 410, { deltaX: 0, deltaY: -120 });
    for (let i = 0; i < 30; i++) await page.mouse('mouseWheel', 640, 410, { deltaX: 0, deltaY: -15, modifiers: 2 });
    await waitWheel(page);
    await page.mouse('mouseWheel', 640, 410, { deltaX: 0, deltaY: -120 });
    assert.strictEqual((await page.view()).scale, limits.max);

    await page.run(`(() => { for (let i = 0; i < 60; i++) document.getElementById('out').click(); })()`);
    for (let i = 0; i < 30; i++) await sendKey(page, '-');
    for (let i = 0; i < 30; i++) await page.mouse('mouseWheel', 640, 410, { deltaX: 0, deltaY: 120 });
    for (let i = 0; i < 30; i++) await page.mouse('mouseWheel', 640, 410, { deltaX: 0, deltaY: 15, modifiers: 2 });
    await waitWheel(page);
    await page.mouse('mouseWheel', 640, 410, { deltaX: 0, deltaY: 120 });
    assert.strictEqual((await page.view()).scale, limits.min);

    await sendKey(page, '0');
    await page.pass(3);
    await renderMany(page, 1);
    assert.strictEqual((await page.view()).scale, fitted.scale);
    assert.ok((await page.isPainted()) > 0.5);

    const clampBox = await page.run('(() => { const a = bounds(); return { minX: a.x - a.w / 2 - 40, maxX: a.x + a.w / 2 + 40, minY: a.y - a.h / 2 - 40, maxY: a.y + a.h / 2 }; })()');
    const dirs = [
      ['ArrowLeft', 500, 0, -40, 0],
      ['ArrowRight', -500, 0, 40, 0],
      ['ArrowUp', 0, 400, 0, -40],
      ['ArrowDown', 0, -400, 0, 40]
    ];
    for (const [key, dragDx, dragDy, wheelX, wheelY] of dirs) {
      for (let i = 0; i < 4; i++) {
        await page.mouse('mousePressed', 640, 410, { buttons: 1 });
        await page.mouse('mouseMoved', 640 + dragDx, 410 + dragDy, { buttons: 1 });
        await page.mouse('mouseReleased', 640 + dragDx, 410 + dragDy, { buttons: 0 });
      }
      for (let i = 0; i < 20; i++) await page.mouse('mouseWheel', 640, 410, { deltaX: wheelX, deltaY: wheelY });
      await page.run('stage.focus()');
      for (let i = 0; i < 25; i++) await sendKey(page, key);
      const now = await page.view();
      assert.ok(now.camX >= clampBox.minX - 0.01 && now.camX <= clampBox.maxX + 0.01, `camX out of bounds after panning ${key}: ${now.camX}`);
      assert.ok(now.camY >= clampBox.minY - 0.01 && now.camY <= clampBox.maxY + 0.01, `camY out of bounds after panning ${key}: ${now.camY}`);
      await page.run(`document.getElementById('fit').click()`);
      await page.pass(3);
      await renderMany(page, 1);
      const restored = await page.view();
      assert.ok(Math.abs(restored.camX - fitted.camX) < 1 && Math.abs(restored.camY - fitted.camY) < 1);
      assert.ok((await page.isPainted()) > 0.5);
    }
  });
});

test('the people list opens cards, follows data changes and order, and closes after the card on Escape', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state({
      tasks: [
        task({ id: 't1', role: 'web-engineer', project: 'alpha', title: 'Build header' }),
        task({ id: 't2', role: 'api-engineer', project: 'beta', title: 'Fix auth' })
      ],
      sessions: [
        session({ id: 's1', kind: 'claude', project: 'gamma', state: 'working', title: 'Write docs' })
      ],
      approvals: []
    });

    await page.run(`document.getElementById('people').click()`);
    assert.strictEqual(await page.run(`document.getElementById('list').hidden`), false);

    const readRows = () => page.run(`[...document.querySelectorAll('#listItems li button')].map((btn) => {
      const spans = btn.querySelectorAll('span');
      return { name: spans[0].textContent, state: spans[1].textContent, more: btn.querySelector('small').textContent };
    })`);

    assert.deepStrictEqual(await readRows(), [
      { name: 'Web engineer', state: 'Working', more: 'alpha · Build header' },
      { name: 'API engineer', state: 'Working', more: 'beta · Fix auth' },
      { name: 'Claude Code', state: 'Working', more: 'gamma · Write docs' }
    ]);

    const firstRowBox = await page.run(`(() => { const r = document.querySelector('#listItems li button').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await clickAt(page, firstRowBox.x, firstRowBox.y);
    assert.strictEqual((await cardInfo(page)).hidden, false);
    assert.strictEqual((await cardInfo(page)).name, 'Web engineer');

    await sendKey(page, 'Escape');
    assert.strictEqual((await cardInfo(page)).hidden, true);
    assert.strictEqual(await page.run(`document.getElementById('list').hidden`), false);

    await page.state({
      tasks: [
        task({ id: 't1', role: 'web-engineer', project: 'alpha', title: 'Ship header' }),
        task({ id: 't3', role: 'test-engineer', project: 'delta', title: 'Run suite' })
      ],
      sessions: [
        session({ id: 's1', kind: 'claude', project: 'gamma', state: 'blocked', title: 'Review docs' })
      ],
      approvals: []
    });
    assert.deepStrictEqual(await readRows(), [
      { name: 'Web engineer', state: 'Working', more: 'alpha · Ship header' },
      { name: 'Claude Code', state: 'Needs you', more: 'gamma · Review docs' },
      { name: 'Test engineer', state: 'Working', more: 'delta · Run suite' }
    ]);

    await page.state({
      tasks: [
        task({ id: 't1', role: 'web-engineer', project: 'alpha', title: 'Ship header' }),
        task({ id: 't2', role: 'api-engineer', project: 'beta', title: 'Fix auth again' }),
        task({ id: 't3', role: 'test-engineer', project: 'delta', title: 'Run suite' })
      ],
      sessions: [
        session({ id: 's1', kind: 'claude', project: 'gamma', state: 'blocked', title: 'Review docs' })
      ],
      approvals: []
    });
    assert.deepStrictEqual(await readRows(), [
      { name: 'Web engineer', state: 'Working', more: 'alpha · Ship header' },
      { name: 'API engineer', state: 'Working', more: 'beta · Fix auth again' },
      { name: 'Claude Code', state: 'Needs you', more: 'gamma · Review docs' },
      { name: 'Test engineer', state: 'Working', more: 'delta · Run suite' }
    ]);

    await sendKey(page, 'Escape');
    assert.strictEqual(await page.run(`document.getElementById('list').hidden`), true);
    assert.strictEqual(await page.run(`document.getElementById('people').getAttribute('aria-expanded')`), 'false');
  });
});

test('a state update between press and release on a people list row does not lose the click', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const baseTasks = [
      task({ id: 't1', role: 'web-engineer', project: 'alpha', title: 'Build header' }),
      task({ id: 't2', role: 'api-engineer', project: 'beta', title: 'Fix auth' })
    ];
    await page.state({ tasks: baseTasks, sessions: [], approvals: [] });
    await page.run(`document.getElementById('people').click()`);

    const secondRowBox = await page.run(`(() => { const r = document.querySelectorAll('#listItems li button')[1].getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await page.mouse('mousePressed', secondRowBox.x, secondRowBox.y, { buttons: 1 });
    await page.state({
      tasks: [
        task({ id: 't1', role: 'web-engineer', project: 'alpha', title: 'Build header v2' }),
        task({ id: 't2', role: 'api-engineer', project: 'beta', title: 'Fix auth v2' })
      ],
      sessions: [],
      approvals: []
    });
    await page.mouse('mouseReleased', secondRowBox.x, secondRowBox.y, { buttons: 0 });
    const card = await cardInfo(page);
    assert.strictEqual(card.hidden, false);
    assert.strictEqual(card.name, 'API engineer');
    assert.strictEqual(card.title, 'Fix auth v2');
  });
});

test('the people list keeps focus and scroll position across 10 state updates', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const manyTasks = Array.from({ length: 22 }, (_, i) => task({ id: `m${i + 1}`, role: 'web-engineer', project: `proj-${i + 1}`, title: `Work item ${i + 1}` }));
    await page.state({ tasks: manyTasks, sessions: [], approvals: [] });
    await page.run(`document.getElementById('people').click()`);

    const setup = await page.run(`(() => {
      const list = document.getElementById('list');
      list.scrollTop = 180;
      const target = document.querySelectorAll('#listItems li button')[8];
      target.focus({ preventScroll: true });
      return { scrollHeight: list.scrollHeight, clientHeight: list.clientHeight, scrollTop: list.scrollTop };
    })()`);
    assert.ok(setup.scrollHeight > setup.clientHeight);
    assert.ok(setup.scrollTop > 100);

    for (let round = 1; round <= 10; round++) {
      await page.state({
        tasks: manyTasks.map((item, i) => ({ ...item, title: `Work item ${i + 1} rev ${round}`, updatedAt: ago(1) })),
        sessions: [],
        approvals: []
      });
      const check = await page.run(`(() => {
        const list = document.getElementById('list');
        const btn = document.querySelectorAll('#listItems li button')[8];
        return { sameFocus: document.activeElement === btn, scrollTop: list.scrollTop };
      })()`);
      assert.strictEqual(check.sameFocus, true, `focus was lost on update ${round}`);
      assert.ok(Math.abs(check.scrollTop - setup.scrollTop) <= 1, `scroll position moved on update ${round}: ${setup.scrollTop} -> ${check.scrollTop}`);
    }
  });
});

test('demo mode buffers real updates, keeps one timer, and blocks panel actions', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.run(`(() => {
      window.__demoTimers = new Set();
      const origSet = window.setTimeout;
      const origClear = window.clearTimeout;
      window.setTimeout = function (fn, ms, ...args) {
        const id = origSet.call(this, function (...cbArgs) {
          window.__demoTimers.delete(id);
          return typeof fn === 'function' ? fn.apply(this, cbArgs) : undefined;
        }, ms, ...args);
        if (fn === demoStep || String(fn).includes('demoStep')) window.__demoTimers.add(id);
        return id;
      };
      window.clearTimeout = function (id) {
        window.__demoTimers.delete(id);
        return origClear.call(this, id);
      };
    })()`);

    await page.state({
      tasks: [task({ id: 'real-1', role: 'web-engineer', project: 'real-shop', title: 'Real task one' })],
      sessions: [],
      approvals: []
    });
    assert.strictEqual(await page.run(`people.has('task:real-1')`), true);

    await page.run(`document.getElementById('demo').click()`);
    assert.strictEqual(await page.run(`Boolean(demoData)`), true);
    assert.strictEqual(await page.run(`people.has('task:real-1')`), false);
    assert.strictEqual(await page.run(`window.__demoTimers.size`), 1);

    const demoKey = await page.run(`[...people.keys()][0]`);
    assert.ok(demoKey.includes('demo-'));
    const demoPt = await page.pointOf(demoKey);
    await clickAt(page, demoPt.x, demoPt.y);
    const demoCard = await cardInfo(page);
    assert.strictEqual(demoCard.hidden, false);
    assert.strictEqual(demoCard.openHidden, true);

    await page.run(`demoData.approvals = [{ id: 'demo-a1' }]; apply(demoData);`);
    const robot = await screenOf(page, 86, -26);
    await clickAt(page, robot.x, robot.y);
    assert.deepStrictEqual(await page.run('asked'), []);

    await page.state({
      tasks: [task({ id: 'real-2', role: 'security-auditor', project: 'vault', title: 'Arrived during demo' })],
      sessions: [],
      approvals: []
    });
    assert.strictEqual(await page.run(`people.has('task:real-2')`), false);
    assert.strictEqual(await page.run(`[...people.keys()].every((k) => k.includes('demo-'))`), true);

    for (let i = 0; i < 20; i++) {
      await page.run(`document.getElementById('demo').click()`);
    }
    assert.strictEqual(await page.run(`Boolean(demoData)`), true);
    assert.strictEqual(await page.run(`window.__demoTimers.size`), 1);
    assert.strictEqual(await page.run(`people.has('task:real-2')`), false);

    await page.run(`document.getElementById('demo').click()`);
    assert.strictEqual(await page.run(`demoData === null`), true);
    assert.strictEqual(await page.run(`window.__demoTimers.size`), 0);
    assert.strictEqual(await page.run(`people.has('task:real-2')`), true);
    assert.strictEqual(await page.run(`people.has('task:real-1')`), false);
    assert.strictEqual(await page.run(`[...people.keys()].some((k) => k.includes('demo-'))`), false);
  });
});

test('the front desk robot, room lights, and lift shaft respond cleanly even when a top floor disappears', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state({
      tasks: [
        task({ id: 't1', role: 'web-engineer', project: 'shop', title: 'Shop work' }),
        task({ id: 't2', role: 'api-engineer', project: 'billing', title: 'Billing work' }),
        task({ id: 't3', role: 'test-engineer', project: 'top-floor', title: 'Top floor work' })
      ],
      sessions: [],
      approvals: []
    });
    await renderMany(page, 2);

    const robot = await screenOf(page, 86, -26);
    await clickAt(page, robot.x, robot.y);
    assert.deepStrictEqual(await page.run('asked'), []);

    await page.state({
      tasks: [
        task({ id: 't1', role: 'web-engineer', project: 'shop', title: 'Shop work' }),
        task({ id: 't2', role: 'api-engineer', project: 'billing', title: 'Billing work' }),
        task({ id: 't3', role: 'test-engineer', project: 'top-floor', title: 'Top floor work' })
      ],
      sessions: [],
      approvals: [approval({ id: 'a1' })]
    });
    await clickAt(page, robot.x, robot.y);
    await page.until('the approvals open message', 'asked.length >= 1');
    assert.deepStrictEqual(await page.run('asked'), [{ a2a: 1, type: 'open', what: 'approvals' }]);

    const roomCell = await page.run('cellOf(2)');
    const roomClick = await screenOf(page, roomCell.x + 165, roomCell.y - 30);
    await clickAt(page, roomClick.x, roomClick.y);
    await renderMany(page, 20);
    assert.strictEqual(await page.run('switches.get(2).value'), 0);

    await clickAt(page, roomClick.x, roomClick.y);
    await renderMany(page, 20);
    assert.strictEqual(await page.run('switches.get(2).value'), 1);

    const shaftFloor2 = await screenOf(page, 196 + 15, -2 * 64 - 30);
    await clickAt(page, shaftFloor2.x, shaftFloor2.y);
    await page.pass(6);
    assert.ok(Math.abs((await page.view()).liftY - 2) < 0.01);

    await page.state({
      tasks: [
        task({ id: 't1', role: 'web-engineer', project: 'shop', title: 'Shop work' }),
        task({ id: 't2', role: 'api-engineer', project: 'billing', title: 'Billing work' })
      ],
      sessions: [],
      approvals: []
    });
    await page.pass(30);
    const shaftFloor0 = await screenOf(page, 196 + 15, -30);
    await clickAt(page, shaftFloor0.x, shaftFloor0.y);
    await page.pass(6);
    assert.ok(Math.abs((await page.view()).liftY) < 0.01);

    const topShaft = await screenOf(page, 196 + 15, -2 * 64 - 30);
    await clickAt(page, topShaft.x, topShaft.y);
    await page.run('rooms[2].emptySince = Date.now() - 180000; tidyRooms();');
    const floorsAfter = await page.run('floorCount()');
    assert.strictEqual(floorsAfter, 2);
    await page.pass(8);
    const finalLift = (await page.view()).liftY;
    assert.ok(finalLift <= floorsAfter - 1, `lift moved above the roof: lift.y=${finalLift}, max floor=${floorsAfter - 1}`);
  });
});

test('saying hi when a person just left does not fail', { skip: missing || cannot('move the mouse outside the window'), timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state({
      tasks: [task({ id: 't1', role: 'web-engineer', project: 'shop', title: 'Almost done' })],
      sessions: [],
      approvals: []
    });

    const p1 = await page.pointOf('task:t1');
    await clickAt(page, p1.x, p1.y);
    assert.strictEqual((await cardInfo(page)).hidden, false);

    await page.state({ tasks: [], sessions: [], approvals: [] });
    await page.run(`document.getElementById('cardWave').click()`);
    await page.pass(30);
    assert.strictEqual(await page.run(`people.has('task:t1')`), false);
    assert.strictEqual((await cardInfo(page)).hidden, true);
    await page.run(`document.getElementById('cardWave').click()`);
    assert.strictEqual(await page.run(`people.has('task:t1')`), false);

    await page.state({
      tasks: [task({ id: 't2', role: 'api-engineer', project: 'shop', title: 'Mid-click exit' })],
      sessions: [],
      approvals: []
    });
    const p2 = await page.pointOf('task:t2');
    await clickAt(page, p2.x, p2.y);
    const waveBtn = await page.run(`(() => { const r = document.getElementById('cardWave').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await page.mouse('mousePressed', waveBtn.x, waveBtn.y, { buttons: 1 });
    await page.state({ tasks: [], sessions: [], approvals: [] });
    await page.pass(30);
    await page.mouse('mouseReleased', waveBtn.x, waveBtn.y, { buttons: 0 });
    assert.strictEqual(await page.run(`people.has('task:t2')`), false);
    assert.strictEqual((await cardInfo(page)).hidden, true);
  });
});

test('300 random inputs keep the camera and every person finite and Fit restores the building', { skip: missing, timeout: 60000 }, async () => {
  await withPage({ touch: true }, async (page) => {
    const seed = 20261231;
    const rng = makeRng(seed);
    const pick = (items) => items[Math.floor(rng() * items.length)];
    await prepPointers(page);

    let seq = 0;
    const makeState = () => {
      const taskCount = Math.floor(rng() * 5);
      const sessionCount = Math.floor(rng() * 3);
      return {
        tasks: Array.from({ length: taskCount }, (_, i) => task({
          id: `rt-${(seq + i) % 7}`,
          role: pick(['web-engineer', 'api-engineer', 'test-engineer', 'security-auditor']),
          project: pick(['shop', 'billing', 'docs']),
          status: pick(['running', 'running', 'completed', 'cancelled']),
          title: `Step ${seq}`
        })),
        sessions: Array.from({ length: sessionCount }, (_, i) => session({
          id: `rs-${(seq + i) % 4}`,
          kind: pick(['claude', 'codex', 'agy']),
          project: pick(['shop', 'docs']),
          state: pick(['working', 'idle', 'blocked']),
          title: `Chat ${seq}`
        })),
        approvals: rng() > 0.7 ? [approval({ id: `ra-${seq}` })] : []
      };
    };

    await page.state(makeState());
    let width = 1280;
    let height = 820;
    const activeTouch = new Set();
    const keyList = Object.keys(KEYS);
    const buttonIds = ['in', 'out', 'fit', 'people', 'demo', 'cardClose', 'cardWave', 'cardOpen'];
    const sizes = [[1280, 820], [900, 620], [480, 740], [1024, 700]];

    for (let step = 0; step < 300; step++) {
      const roll = rng();
      const x = Math.round(20 + rng() * (width - 40));
      const y = Math.round(20 + rng() * (height - 40));
      if (roll < 0.14) {
        if (rng() < 0.5) {
          const btn = pick(['left', 'left', 'right', 'middle']);
          await page.mouse('mousePressed', x, y, { button: btn, buttons: btn === 'right' ? 2 : btn === 'middle' ? 4 : 1 });
        } else {
          const id = pick([1, 2, 3]);
          activeTouch.add(id);
          await touchPointer(page, 'pointerdown', id, x, y);
        }
      } else if (roll < 0.30) {
        if (activeTouch.size && rng() < 0.5) {
          const id = pick([...activeTouch]);
          await touchPointer(page, 'pointermove', id, x, y);
        } else {
          await page.mouse('mouseMoved', x, y, { buttons: pick([0, 1, 2, 4]) });
        }
      } else if (roll < 0.44) {
        if (activeTouch.size && rng() < 0.5) {
          const id = pick([...activeTouch]);
          activeTouch.delete(id);
          await touchPointer(page, 'pointerup', id, x, y);
        } else {
          await page.mouse('mouseReleased', x, y, { button: pick(['left', 'right', 'middle']), buttons: 0 });
        }
      } else if (roll < 0.54) {
        if (activeTouch.size) {
          const id = pick([...activeTouch]);
          activeTouch.delete(id);
          await touchPointer(page, 'pointercancel', id, x, y);
        } else {
          await page.run(`window.dispatchEvent(new Event('blur'))`);
        }
      } else if (roll < 0.66) {
        const dy = pick([-120, -30, 30, 120]);
        const dx = pick([-30, 0, 30]);
        await page.mouse('mouseWheel', x, y, { deltaX: dx, deltaY: dy, modifiers: rng() < 0.3 ? 2 : 0 });
      } else if (roll < 0.78) {
        await page.run('stage.focus()');
        await sendKey(page, pick(keyList));
      } else if (roll < 0.88) {
        const id = pick(buttonIds);
        await page.run(`document.getElementById(${JSON.stringify(id)})?.click()`);
      } else if (roll < 0.91) {
        const [nextW, nextH] = pick(sizes);
        width = nextW;
        height = nextH;
        await page.resize(width, height);
      } else {
        seq += 1;
        await page.state(makeState(), { reducedMotion: rng() < 0.2, theme: rng() < 0.5 ? 'dark' : 'light' });
      }

      if (step % 15 === 14) {
        await page.pass(0.2);
        const snap = await page.run(`(() => {
          const camOk = Number.isFinite(cam.x) && Number.isFinite(cam.y) && Number.isFinite(cam.toX) && Number.isFinite(cam.toY) && Number.isFinite(scale) && Number.isFinite(lift.y);
          const list = [...people.values()].map((p) => ({
            key: p.key,
            ok: Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.vy) && Number.isFinite(p.floor) && Number.isFinite(p.goal?.x) && Number.isFinite(p.goal?.floor),
            x: String(p.x), y: String(p.y), vy: String(p.vy), floor: String(p.floor)
          }));
          return { camOk, camX: String(cam.x), camY: String(cam.y), scale: String(scale), liftY: String(lift.y), bad: list.filter((p) => !p.ok) };
        })()`);
        const why = `(seed=${seed}, step=${step})`;
        assert.strictEqual(snap.camOk, true, `non-finite camera or lift ${why}: ${JSON.stringify(snap)}`);
        assert.deepStrictEqual(snap.bad, [], `non-finite person ${why}: ${JSON.stringify(snap.bad)}`);
      }
    }

    for (const id of [...activeTouch]) await touchPointer(page, 'pointerup', id, 200, 200);
    await page.mouse('mouseReleased', 200, 200, { buttons: 0 });
    await page.resize(1280, 820);
    if (await page.run('Boolean(demoData)')) await page.run(`document.getElementById('demo').click()`);
    await page.run(`document.getElementById('fit').click()`);
    await page.pass(3);
    await renderMany(page, 1);

    const end = await page.run(`(() => {
      const camOk = Number.isFinite(cam.x) && Number.isFinite(cam.y) && Number.isFinite(scale) && Number.isFinite(lift.y);
      const bad = [...people.values()].filter((p) => !(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.vy) && Number.isFinite(p.floor))).map((p) => p.key);
      return { camOk, camX: String(cam.x), camY: String(cam.y), scale: String(scale), liftY: String(lift.y), bad };
    })()`);
    assert.strictEqual(end.camOk, true, `non-finite end state (seed=${seed}): ${JSON.stringify(end)}`);
    assert.deepStrictEqual(end.bad, [], `non-finite people at end (seed=${seed}): ${JSON.stringify(end.bad)}`);
    assert.ok((await page.isPainted()) > 0.4, `Fit did not show the building (seed=${seed})`);
  });
});
