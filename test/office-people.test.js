const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { missing, openOffices, task, session, approval, ago } = require('./office-page');

let offices;

before(async () => {
  if (missing) return;
  offices = await openOffices();
});

after(async () => {
  if (offices) await offices.close();
});

async function withPage(options, run) {
  const page = await offices.open(options);
  try {
    await run(page);
    assert.deepStrictEqual(page.errors, []);
  } finally {
    await page.close();
  }
}

const hudChips = (page) => page.run(`Object.fromEntries([...document.querySelectorAll('#hud .chip')].map((chip) => [chip.dataset.name, chip.textContent.trim()]))`);
const feedTexts = (page) => page.run(`[...document.querySelectorAll('#feed li')].map((item) => item.textContent.trim())`);
const emptyState = (page) => page.run(`({ shown: !document.getElementById('empty').hidden, text: document.getElementById('empty').textContent.trim() })`);
const cardState = (page) => page.run(`({ open: !document.getElementById('card').hidden, hasSelected: selected !== null, name: document.getElementById('cardName').textContent, title: document.getElementById('cardTitle').textContent, facts: document.getElementById('cardFacts').textContent })`);
const roomSeatKeys = (view) => view.rooms.flatMap((room) => room.seats.filter(Boolean));

const shiftTime = (page, ms) => page.run(`(() => {
  if (!window.__realDateNow) {
    window.__realDateNow = Date.now.bind(Date);
    window.__timeOffset = 0;
    Date.now = () => window.__realDateNow() + window.__timeOffset;
  }
  window.__timeOffset += ${ms};
})()`);

const personDetail = (page, key) => page.run(`(() => {
  const person = people.get(${JSON.stringify(key)});
  if (!person) return null;
  const lounge = cellOf(1);
  return {
    key: person.key,
    status: person.status,
    pose: person.pose,
    mood: person.mood,
    dir: person.dir,
    x: person.x,
    y: person.y,
    floor: person.floor,
    walking: Boolean(person.walking),
    waiting: Boolean(person.waiting),
    riding: Boolean(person.riding),
    held: Boolean(person.held),
    falling: Boolean(person.falling),
    settled: Boolean(person.settled),
    goal: person.goal,
    inLounge: person.floor === lounge.floor && person.x >= lounge.x && person.x < lounge.x + ROOM_W
  };
})()`);

async function passUntil(page, label, expression, maxSeconds = 60, step = 0.1) {
  for (let elapsed = 0; elapsed <= maxSeconds; elapsed += step) {
    if (await page.run(expression)) return;
    await page.pass(step);
  }
  throw new Error(`did not reach "${label}" within ${maxSeconds}s of office time`);
}

async function checkVisibleTexts(page, label) {
  const texts = await page.run(`(() => {
    const out = [];
    for (const id of ['hud', 'list', 'card', 'feed', 'empty']) {
      const el = document.getElementById(id);
      if (el && !el.hidden) out.push(el.textContent);
    }
    const original = screen.fillText.bind(screen);
    screen.fillText = (text, ...rest) => {
      out.push(String(text));
      return original(text, ...rest);
    };
    try {
      render();
    } finally {
      screen.fillText = original;
    }
    return out;
  })()`);
  const joined = texts.join('\n');
  for (const bad of ['NaN', 'undefined', 'null', '[object']) {
    assert.ok(!joined.includes(bad), `${label}: visible text must not contain ${bad}, got:\n${joined}`);
  }
}

async function runBrokenDataSuite(page, reducedMotion) {
  const opt = { reducedMotion };
  let n = 0;
  const goodTask = (tag) => task({ id: `good-t-${tag}-${++n}`, role: 'web-engineer', title: `Good task ${n}`, project: 'shop', account: 'work' });
  const goodSession = (tag) => session({ id: `good-s-${tag}-${++n}`, kind: 'claude', title: `Good session ${n}`, project: 'shop', account: 'work' });

  const cases = [
    ['data is null', null, []],
    ['data is undefined', undefined, []],
    ['data is a text', 'broken', []],
    ['data is a number', 42, []],
    ['tasks is null', () => { const s = goodSession('t-null'); return [{ tasks: null, sessions: [s], approvals: null }, [`session:${s.id}`]]; }],
    ['tasks is undefined', () => { const s = goodSession('t-undef'); return [{ tasks: undefined, sessions: [s], approvals: undefined }, [`session:${s.id}`]]; }],
    ['tasks is a text', () => { const s = goodSession('t-str'); return [{ tasks: 'not-a-list', sessions: [s], approvals: 'nope' }, [`session:${s.id}`]]; }],
    ['tasks is a number', () => { const s = goodSession('t-num'); return [{ tasks: 123, sessions: [s], approvals: 99 }, [`session:${s.id}`]]; }],
    ['tasks is an object', () => { const s = goodSession('t-obj'); return [{ tasks: { bad: true }, sessions: [s], approvals: { bad: true } }, [`session:${s.id}`]]; }],
    ['sessions is null', () => { const t = goodTask('s-null'); return [{ tasks: [t], sessions: null, approvals: [] }, [`task:${t.id}`]]; }],
    ['sessions is a text', () => { const t = goodTask('s-str'); return [{ tasks: [t], sessions: 'bad', approvals: [] }, [`task:${t.id}`]]; }],
    ['sessions is a number', () => { const t = goodTask('s-num'); return [{ tasks: [t], sessions: 7, approvals: [] }, [`task:${t.id}`]]; }],
    ['sessions is an object', () => { const t = goodTask('s-obj'); return [{ tasks: [t], sessions: { a: 1 }, approvals: [] }, [`task:${t.id}`]]; }],
    ['null entries in lists', () => { const t = goodTask('null-entry'); const s = goodSession('null-entry'); return [{ tasks: [null, undefined, t], sessions: [null, s], approvals: [null] }, [`task:${t.id}`, `session:${s.id}`]]; }],
    ['entries without id', () => { const t = goodTask('no-id'); const s = goodSession('no-id'); return [{ tasks: [{ role: 'web-engineer', status: 'running', project: 'shop' }, t], sessions: [{ kind: 'claude', state: 'working', project: 'shop' }, s], approvals: [] }, [`task:${t.id}`, `session:${s.id}`]]; }],
    ['entries with number id', () => { const t = goodTask('num-id'); return [{ tasks: [task({ id: 777 }), t], sessions: [session({ id: 888 })], approvals: [] }, [`task:${t.id}`]]; }],
    ['entries with duplicate ids', () => { const t = goodTask('dup-id'); return [{ tasks: [task({ id: 'dup-1', title: 'First' }), task({ id: 'dup-1', title: 'Second' }), t], sessions: [session({ id: 'dup-s1', title: 'One' }), session({ id: 'dup-s1', title: 'Two' })], approvals: [] }, [`task:${t.id}`, 'task:dup-1', 'session:dup-s1']]; }],
    ['unknown status and state', () => { const t = goodTask('unk'); const s = goodSession('unk'); return [{ tasks: [task({ id: 'unk-t', status: 'mystery' }), t], sessions: [session({ id: 'unk-s', state: 'mystery' }), s], approvals: [] }, [`task:${t.id}`, `session:${s.id}`]]; }],
    ['status constructor and __proto__', () => { const t = goodTask('proto'); const s = goodSession('proto'); return [{ tasks: [task({ id: 'ctor-t', status: 'constructor', provider: 'constructor' }), task({ id: 'proto-t', status: '__proto__', provider: '__proto__' }), t], sessions: [session({ id: 'ctor-s', state: 'constructor', kind: 'constructor' }), session({ id: 'proto-s', state: '__proto__', kind: '__proto__' }), s], approvals: [] }, [`task:${t.id}`, `session:${s.id}`]]; }],
    ['invalid, missing, very old and future dates', () => { const t = goodTask('dates'); return [{ tasks: [task({ id: 'bad-d1', startedAt: 'not-a-date', finishedAt: 'nope' }), task({ id: 'bad-d2', startedAt: undefined, finishedAt: undefined }), task({ id: 'bad-d3', startedAt: '1970-01-01T00:00:00Z', finishedAt: null }), task({ id: 'bad-d4', startedAt: '2099-01-01T00:00:00Z', finishedAt: '2099-01-01T00:00:00Z' }), task({ id: 'bad-d5', status: 'completed', startedAt: 'bad', finishedAt: '2099-01-01T00:00:00Z' }), t], sessions: [session({ id: 'bad-sd1', createdAt: 'nope' }), session({ id: 'bad-sd2', createdAt: undefined }), session({ id: 'bad-sd3', createdAt: '2099-01-01T00:00:00Z' })], approvals: [] }, [`task:${t.id}`]]; }],
    ['missing role, title, project, provider and account', () => { const t = goodTask('missing-fields'); return [{ tasks: [{ id: 'bare-t', status: 'running' }, t], sessions: [{ id: 'bare-s', state: 'working' }], approvals: [] }, [`task:${t.id}`, 'task:bare-t', 'session:bare-s']]; }],
    ['numbers where texts belong', () => { const t = goodTask('num-texts'); return [{ tasks: [{ id: 'num-t', status: 'running', role: 123456, title: 9876543210123456, project: 555666777888999, provider: 111, account: 222 }, t], sessions: [{ id: 'num-s', state: 'working', kind: 123, title: 456, project: 789, account: 101 }], approvals: [] }, [`task:${t.id}`]]; }],
    ['objects where texts belong', () => { const t = goodTask('obj-texts'); return [{ tasks: [{ id: 'obj-t', status: 'running', role: { a: 1 }, title: { b: 2 }, project: { c: 3 }, provider: { d: 4 }, account: { e: 5 } }, t], sessions: [{ id: 'obj-s', state: 'working', kind: { a: 1 }, title: { b: 2 }, project: { c: 3 }, account: { e: 5 } }], approvals: [] }, [`task:${t.id}`]]; }]
  ];

  await page.run(`togglePeople(true)`);

  for (const entry of cases) {
    const label = entry[0];
    const [payload, expectedKeys] = typeof entry[1] === 'function' ? entry[1]() : [entry[1], entry[2]];
    await page.state(payload, opt);
    const clockBefore = await page.run('clock');
    await page.pass(0.2);
    const clockAfter = await page.run('clock');
    assert.ok(clockAfter > clockBefore, `${label}: office clock must keep growing`);
    const everyone = await page.everyone();
    const present = new Set(everyone.map((p) => p.key));
    for (const key of expectedKeys) {
      assert.ok(present.has(key), `${label}: good entry ${key} must be shown`);
    }
    await page.run(`togglePeople(true)`);
    for (const person of everyone) {
      await page.run(`openCard(people.get(${JSON.stringify(person.key)}))`);
      await checkVisibleTexts(page, `${label} (card ${person.key})`);
    }
    if (!everyone.length) await checkVisibleTexts(page, label);
    await page.run(`closeCard()`);
    assert.deepStrictEqual(page.errors, [], `${label}: unexpected page errors`);

    const recovery = goodTask('recover');
    await page.state({ tasks: [recovery], sessions: [], approvals: [] }, opt);
    await page.pass(0.2);
    const recovered = await page.everyone();
    assert.ok(recovered.some((p) => p.key === `task:${recovery.id}`), `${label}: next good message must work`);
    assert.deepStrictEqual(page.errors, [], `${label}: unexpected page errors after recovery`);
  }
}

test('cancelling a running task stops the person, frees the seat and shows the empty office hint', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const t1 = task({ id: 'cancel-1', role: 'web-engineer', project: 'shop' });
    await page.state({ tasks: [t1], sessions: [], approvals: [] });
    await page.run('openCard(people.get("task:cancel-1"))');
    assert.strictEqual((await cardState(page)).open, true);

    const beforeCancel = await personDetail(page, 'task:cancel-1');
    assert.strictEqual(beforeCancel.status, 'work');
    assert.strictEqual(beforeCancel.settled, true);
    assert.strictEqual(beforeCancel.pose, 'type');
    assert.deepStrictEqual(roomSeatKeys(await page.view()), ['task:cancel-1']);
    assert.strictEqual((await hudChips(page)).work, '1 working');
    assert.strictEqual((await emptyState(page)).shown, false);

    await page.state({ tasks: [{ ...t1, status: 'cancelled' }], sessions: [], approvals: [] });

    const afterCancel = await personDetail(page, 'task:cancel-1');
    assert.strictEqual(afterCancel.status, 'quit');
    assert.strictEqual(afterCancel.goal.pose, 'gone');
    assert.ok((await feedTexts(page)).some((line) => line.includes('was stopped')));
    assert.deepStrictEqual(roomSeatKeys(await page.view()), []);
    assert.strictEqual((await hudChips(page)).work, '0 working');

    await passUntil(page, 'on the way out', 'people.get("task:cancel-1")?.walking', 3);
    const leaving = await personDetail(page, 'task:cancel-1');
    assert.strictEqual(leaving.settled, false);

    await passUntil(page, 'person gone', 'people.size === 0', 30);
    assert.deepStrictEqual(await page.everyone(), []);
    assert.deepStrictEqual((await page.view()).riders, []);
    const empty = await emptyState(page);
    assert.strictEqual(empty.shown, true);
    assert.ok(empty.text.includes('Nobody is working'));
    assert.strictEqual((await cardState(page)).open, false);
  });
});

test('cancelling a task works while walking, waiting, riding, sitting, held, falling and resting', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state({ tasks: [], sessions: [], approvals: [] });

    const tWalk = task({ id: 'sit-walk', project: 'shop' });
    await page.state({ tasks: [tWalk], sessions: [], approvals: [] });
    await page.pass(0.5);
    const walking = await personDetail(page, 'task:sit-walk');
    assert.strictEqual(walking.walking, true);
    assert.strictEqual(walking.settled, false);
    await page.state({ tasks: [{ ...tWalk, status: 'cancelled' }], sessions: [], approvals: [] });
    await passUntil(page, 'walking person gone', 'people.size === 0', 30);
    assert.deepStrictEqual((await page.view()).riders, []);

    await page.run('lift.call = 1');
    await page.pass(2);
    const tWait = task({ id: 'sit-wait', project: 'shop' });
    await page.state({ tasks: [tWait], sessions: [], approvals: [] });
    await passUntil(page, 'waiting for lift', 'Boolean(people.get("task:sit-wait")?.waiting)', 20, 0.05);
    const waiting = await personDetail(page, 'task:sit-wait');
    assert.strictEqual(waiting.waiting, true);
    assert.strictEqual(waiting.riding, false);
    await page.state({ tasks: [{ ...tWait, status: 'cancelled' }], sessions: [], approvals: [] });
    await passUntil(page, 'waiting person gone', 'people.size === 0', 30);
    assert.deepStrictEqual((await page.view()).riders, []);

    await page.run('lift.call = 0');
    await page.pass(2);
    const tRide = task({ id: 'sit-ride', project: 'shop' });
    await page.state({ tasks: [tRide], sessions: [], approvals: [] });
    await passUntil(page, 'riding the lift', 'Boolean(people.get("task:sit-ride")?.riding)', 20, 0.05);
    const riding = await personDetail(page, 'task:sit-ride');
    assert.strictEqual(riding.riding, true);
    assert.ok((await page.view()).riders.includes('task:sit-ride'));
    await page.state({ tasks: [{ ...tRide, status: 'cancelled' }], sessions: [], approvals: [] });
    await passUntil(page, 'riding person gone', 'people.size === 0', 30);
    assert.deepStrictEqual((await page.view()).riders, []);

    const tSit = task({ id: 'sit-desk', project: 'shop' });
    await page.state({ tasks: [tSit], sessions: [], approvals: [] });
    await passUntil(page, 'sitting at desk', 'Boolean(people.get("task:sit-desk")?.settled)', 20);
    assert.strictEqual((await personDetail(page, 'task:sit-desk')).pose, 'type');
    await page.state({ tasks: [{ ...tSit, status: 'cancelled' }], sessions: [], approvals: [] });
    await passUntil(page, 'sitting person gone', 'people.size === 0', 30);
    assert.deepStrictEqual((await page.view()).riders, []);

    const tHeld = task({ id: 'sit-held', project: 'shop' });
    await page.state({ tasks: [tHeld], sessions: [], approvals: [] });
    await passUntil(page, 'settled before grab', 'Boolean(people.get("task:sit-held")?.settled)', 20);
    const heldPoint = await page.pointOf('task:sit-held');
    await page.mouse('mousePressed', heldPoint.x, heldPoint.y);
    await page.mouse('mouseMoved', heldPoint.x + 18, heldPoint.y - 30, { buttons: 1 });
    assert.strictEqual((await personDetail(page, 'task:sit-held')).held, true);
    await page.state({ tasks: [{ ...tHeld, status: 'cancelled' }], sessions: [], approvals: [] });
    await page.mouse('mouseReleased', heldPoint.x + 18, heldPoint.y - 30);
    await passUntil(page, 'held person gone', 'people.size === 0', 30);
    assert.deepStrictEqual((await page.view()).riders, []);

    const tFall = task({ id: 'sit-fall', project: 'shop' });
    await page.state({ tasks: [tFall], sessions: [], approvals: [] });
    await passUntil(page, 'settled before drop', 'Boolean(people.get("task:sit-fall")?.settled)', 20);
    const fallPoint = await page.pointOf('task:sit-fall');
    await page.mouse('mousePressed', fallPoint.x, fallPoint.y);
    await page.mouse('mouseMoved', fallPoint.x + 12, fallPoint.y - 55, { buttons: 1 });
    await page.mouse('mouseReleased', fallPoint.x + 12, fallPoint.y - 55);
    assert.strictEqual((await personDetail(page, 'task:sit-fall')).falling, true);
    await page.state({ tasks: [{ ...tFall, status: 'cancelled' }], sessions: [], approvals: [] });
    await passUntil(page, 'falling person gone', 'people.size === 0', 30);
    assert.deepStrictEqual((await page.view()).riders, []);

    const tRest = task({ id: 'sit-rest', project: 'shop' });
    await page.state({ tasks: [tRest], sessions: [], approvals: [] });
    await passUntil(page, 'settled before resting', 'Boolean(people.get("task:sit-rest")?.settled)', 20);
    await page.state({ tasks: [{ ...tRest, status: 'completed', finishedAt: ago(1) }], sessions: [], approvals: [] });
    await passUntil(page, 'settled in lounge', '(() => { const p = people.get("task:sit-rest"); const l = cellOf(1); return Boolean(p && p.settled && p.floor === l.floor && p.x >= l.x && p.x < l.x + ROOM_W); })()', 25);
    assert.strictEqual((await personDetail(page, 'task:sit-rest')).inLounge, true);
    await page.state({ tasks: [{ ...tRest, status: 'cancelled' }], sessions: [], approvals: [] });
    await passUntil(page, 'resting person gone', 'people.size === 0', 30);
    assert.deepStrictEqual((await page.view()).riders, []);
  });
});

test('resizing between wide and narrow while a cancelled person rides the lift never traps them', { skip: missing, timeout: 60000 }, async () => {
  await withPage({ width: 1280, height: 820 }, async (page) => {
    const keepA = task({ id: 'keep-a', project: 'alpha' });
    const keepB = task({ id: 'keep-b', project: 'beta' });
    await page.state({ tasks: [keepA, keepB], sessions: [], approvals: [] });
    assert.strictEqual((await page.view()).cols, 2);

    const tWide = task({ id: 'lift-wide', project: 'gamma' });
    await page.state({ tasks: [keepA, keepB, tWide], sessions: [], approvals: [] });
    await passUntil(page, 'riding in wide layout', 'Boolean(people.get("task:lift-wide")?.riding) && lift.y > 0.35', 25, 0.05);
    await page.state({ tasks: [keepA, keepB, { ...tWide, status: 'cancelled' }], sessions: [], approvals: [] });
    assert.strictEqual((await personDetail(page, 'task:lift-wide')).riding, true);
    await page.resize(600, 820);
    assert.strictEqual((await page.view()).cols, 1);
    await passUntil(page, 'person gone after 1280 to 600 resize', '!people.has("task:lift-wide")', 30);
    assert.deepStrictEqual((await page.view()).riders, []);

    await page.run('lift.call = 0');
    await page.pass(4);
    const tNarrow = task({ id: 'lift-narrow', project: 'gamma' });
    await page.state({ tasks: [keepA, keepB, tNarrow], sessions: [], approvals: [] });
    await passUntil(page, 'riding in narrow layout', 'Boolean(people.get("task:lift-narrow")?.riding) && lift.y > 0.35', 25, 0.05);
    await page.state({ tasks: [keepA, keepB, { ...tNarrow, status: 'cancelled' }], sessions: [], approvals: [] });
    assert.strictEqual((await personDetail(page, 'task:lift-narrow')).riding, true);
    await page.resize(1280, 820);
    assert.strictEqual((await page.view()).cols, 2);
    await passUntil(page, 'person gone after 600 to 1280 resize', '!people.has("task:lift-narrow")', 30);
    assert.deepStrictEqual((await page.view()).riders, []);
  });
});

test('a failed task leaves sadly for good and a finished task celebrates, rests in the lounge and leaves after three minutes', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state({ tasks: [], sessions: [], approvals: [] });

    const tFail = task({ id: 'fail-1', project: 'shop' });
    await page.state({ tasks: [tFail], sessions: [], approvals: [] });
    await passUntil(page, 'failed task settled', 'Boolean(people.get("task:fail-1")?.settled)', 20);
    const failedTask = { ...tFail, status: 'failed', finishedAt: ago(0) };
    await page.state({ tasks: [failedTask], sessions: [], approvals: [] });

    const sad = await personDetail(page, 'task:fail-1');
    assert.strictEqual(sad.status, 'fail');
    assert.strictEqual(sad.mood, 'sad');
    assert.ok((await feedTexts(page)).some((line) => line.includes('failed')));

    await passUntil(page, 'failed person gone', 'people.size === 0', 40);
    for (let i = 0; i < 3; i++) {
      await page.state({ tasks: [failedTask], sessions: [], approvals: [] });
      await page.pass(1);
    }
    assert.deepStrictEqual(await page.everyone(), []);

    const tDone = task({ id: 'done-1', project: 'shop' });
    await page.state({ tasks: [tDone], sessions: [], approvals: [] });
    await passUntil(page, 'finished task settled', 'Boolean(people.get("task:done-1")?.settled)', 20);
    const finishedTask = { ...tDone, status: 'completed', finishedAt: ago(0) };
    await page.state({ tasks: [finishedTask], sessions: [], approvals: [] });

    const cheering = await personDetail(page, 'task:done-1');
    const confetti = await page.run('particles.filter((bit) => !bit.glyph && Boolean(bit.color)).length');
    assert.strictEqual(cheering.status, 'done');
    assert.strictEqual(cheering.mood, 'cheer');
    assert.ok((await feedTexts(page)).some((line) => line.includes('finished')));
    assert.ok(confetti >= 20, `expected confetti particles, got ${confetti}`);
    assert.deepStrictEqual(await hudChips(page), { work: '0 working', ask: '0 need you', rest: '1 on a break', done: '1 done today' });

    await passUntil(page, 'finished person resting in lounge', '(() => { const p = people.get("task:done-1"); const l = cellOf(1); return Boolean(p && p.settled && p.floor === l.floor && p.x >= l.x && p.x < l.x + ROOM_W); })()', 25);
    assert.strictEqual((await personDetail(page, 'task:done-1')).inLounge, true);

    await shiftTime(page, 185000);
    await page.pass(0.1);
    await passUntil(page, 'finished person leaves after 3 minutes', 'people.size === 0', 30);
    assert.deepStrictEqual(await hudChips(page), { work: '0 working', ask: '0 need you', rest: '0 on a break', done: '1 done today' });

    await page.state({ tasks: [finishedTask], sessions: [], approvals: [] });
    await page.pass(0.5);
    assert.deepStrictEqual(await page.everyone(), []);
    assert.deepStrictEqual(await hudChips(page), { work: '0 working', ask: '0 need you', rest: '0 on a break', done: '1 done today' });
  });
});

test('a task that already ended when the office first hears of it is reported once, and old news stays quiet', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const old = task({ id: 'before', role: 'api-engineer', status: 'failed', finishedAt: ago(2) });
    await page.state({ tasks: [old], sessions: [], approvals: [] });
    assert.deepStrictEqual(await feedTexts(page), []);
    const quick = [
      old,
      task({ id: 'quick-fail', role: 'bug-triager', status: 'failed', startedAt: ago(1), finishedAt: ago(0) }),
      task({ id: 'quick-stop', role: 'test-engineer', status: 'cancelled', startedAt: ago(1), finishedAt: ago(0) }),
      task({ id: 'quick-done', role: 'code-reviewer', status: 'completed', startedAt: ago(1), finishedAt: ago(0) }),
      task({ id: 'long-ago', role: 'web-engineer', status: 'failed', startedAt: ago(900), finishedAt: ago(600) })
    ];
    await page.run(`window.told = []; new MutationObserver((changes) => { for (const change of changes) for (const item of change.addedNodes) window.told.push(item.textContent.trim()); }).observe(document.getElementById('feed'), { childList: true })`);
    await page.state({ tasks: quick, sessions: [], approvals: [] });
    await page.state({ tasks: quick, sessions: [], approvals: [] });
    const told = await page.run('window.told');
    assert.strictEqual(told.length, 3, JSON.stringify(told));
    assert.ok(told.some((text) => text.includes('Bug triager failed in shop')));
    assert.ok(told.some((text) => text.includes('Test engineer was stopped in shop')));
    assert.ok(told.some((text) => text.includes('Code reviewer finished in shop')));
    assert.deepStrictEqual((await page.everyone()).map((person) => person.key), ['task:quick-done']);
  });
});

test('a cancelled task that runs again while leaving turns round, takes a seat and exists only once', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const t1 = task({ id: 'rejoin-1', project: 'shop' });
    await page.state({ tasks: [t1], sessions: [], approvals: [] });
    await page.state({ tasks: [{ ...t1, status: 'cancelled' }], sessions: [], approvals: [] });
    await passUntil(page, 'walking out on ground floor', '(() => { const p = people.get("task:rejoin-1"); return Boolean(p && p.floor === 0 && p.walking && p.dir === -1 && p.x < 190); })()', 20, 0.05);

    const leaving = await personDetail(page, 'task:rejoin-1');
    assert.strictEqual(leaving.status, 'quit');
    assert.strictEqual(leaving.dir, -1);

    await page.state({ tasks: [t1], sessions: [], approvals: [] });
    await page.pass(0.2);
    const turned = await personDetail(page, 'task:rejoin-1');
    assert.strictEqual((await page.everyone()).length, 1);
    assert.strictEqual(turned.status, 'work');
    assert.strictEqual(turned.dir, 1);

    await passUntil(page, 'seated again', 'Boolean(people.get("task:rejoin-1")?.settled)', 25);
    const back = await personDetail(page, 'task:rejoin-1');
    assert.strictEqual((await page.everyone()).length, 1);
    assert.strictEqual(back.pose, 'type');
    assert.deepStrictEqual(roomSeatKeys(await page.view()), ['task:rejoin-1']);
  });
});

test('a task that disappears from the data leaves, returns when it reappears and leaves again when removed', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const t1 = task({ id: 'vanish-1', project: 'shop' });
    await page.state({ tasks: [t1], sessions: [], approvals: [] });
    assert.strictEqual((await page.everyone()).length, 1);
    assert.deepStrictEqual(roomSeatKeys(await page.view()), ['task:vanish-1']);

    await page.state({ tasks: [], sessions: [], approvals: [] });
    assert.deepStrictEqual(roomSeatKeys(await page.view()), []);
    await passUntil(page, 'gone after first removal', 'people.size === 0', 30);
    assert.strictEqual((await emptyState(page)).shown, true);

    await page.state({ tasks: [t1], sessions: [], approvals: [] });
    await passUntil(page, 'settled after return', 'Boolean(people.get("task:vanish-1")?.settled)', 25);
    const returned = await personDetail(page, 'task:vanish-1');
    assert.strictEqual((await page.everyone()).length, 1);
    assert.strictEqual(returned.status, 'work');
    assert.strictEqual(returned.pose, 'type');
    assert.deepStrictEqual(roomSeatKeys(await page.view()), ['task:vanish-1']);
    assert.strictEqual((await emptyState(page)).shown, false);

    await page.state({ tasks: [], sessions: [], approvals: [] });
    await passUntil(page, 'gone after second removal', 'people.size === 0', 30);
    assert.deepStrictEqual(roomSeatKeys(await page.view()), []);
    assert.strictEqual((await emptyState(page)).shown, true);
  });
});

test('a session moves through starting, working, blocked, working, error, idle and stopped with the right place, pose and chips', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const base = session({ id: 'flow-1', kind: 'claude', project: 'shop', state: 'starting' });
    const key = 'session:flow-1';

    await page.state({ tasks: [], sessions: [base], approvals: [] });
    let info = await personDetail(page, key);
    assert.strictEqual(info.settled, true);
    assert.strictEqual(info.pose, 'type');
    assert.deepStrictEqual(roomSeatKeys(await page.view()), [key]);
    assert.deepStrictEqual(await hudChips(page), { work: '1 working', ask: '0 need you', rest: '0 on a break', done: '0 done today' });

    await page.state({ tasks: [], sessions: [{ ...base, state: 'working' }], approvals: [] });
    await page.pass(0.5);
    info = await personDetail(page, key);
    assert.strictEqual(info.settled, true);
    assert.strictEqual(info.pose, 'type');
    assert.deepStrictEqual(roomSeatKeys(await page.view()), [key]);
    assert.deepStrictEqual(await hudChips(page), { work: '1 working', ask: '0 need you', rest: '0 on a break', done: '0 done today' });

    await page.state({ tasks: [], sessions: [{ ...base, state: 'blocked' }], approvals: [] });
    await passUntil(page, 'blocked pose', 'people.get("session:flow-1")?.settled && people.get("session:flow-1")?.pose === "raise"', 5);
    info = await personDetail(page, key);
    assert.strictEqual(info.pose, 'raise');
    assert.deepStrictEqual(roomSeatKeys(await page.view()), [key]);
    assert.deepStrictEqual(await hudChips(page), { work: '0 working', ask: '1 needs you', rest: '0 on a break', done: '0 done today' });

    await page.state({ tasks: [], sessions: [{ ...base, state: 'working' }], approvals: [] });
    await passUntil(page, 'back to working', 'people.get("session:flow-1")?.settled && people.get("session:flow-1")?.pose === "type"', 5);
    info = await personDetail(page, key);
    assert.strictEqual(info.pose, 'type');
    assert.deepStrictEqual(roomSeatKeys(await page.view()), [key]);
    assert.deepStrictEqual(await hudChips(page), { work: '1 working', ask: '0 need you', rest: '0 on a break', done: '0 done today' });

    await page.state({ tasks: [], sessions: [{ ...base, state: 'error' }], approvals: [] });
    await passUntil(page, 'error pose', 'people.get("session:flow-1")?.settled && people.get("session:flow-1")?.pose === "sad"', 5);
    info = await personDetail(page, key);
    assert.strictEqual(info.pose, 'sad');
    assert.deepStrictEqual(roomSeatKeys(await page.view()), [key]);
    assert.deepStrictEqual(await hudChips(page), { work: '0 working', ask: '0 need you', rest: '0 on a break', done: '0 done today' });

    await page.state({ tasks: [], sessions: [{ ...base, state: 'idle' }], approvals: [] });
    await passUntil(page, 'idle in lounge', '(() => { const p = people.get("session:flow-1"); const l = cellOf(1); return Boolean(p && p.settled && p.floor === l.floor && p.x >= l.x && p.x < l.x + ROOM_W); })()', 25);
    info = await personDetail(page, key);
    assert.strictEqual(info.inLounge, true);
    assert.ok(['sofa', 'paddle', 'cup', 'type', 'stand'].includes(info.pose));
    assert.deepStrictEqual(roomSeatKeys(await page.view()), []);
    assert.deepStrictEqual(await hudChips(page), { work: '0 working', ask: '0 need you', rest: '1 on a break', done: '0 done today' });

    await page.state({ tasks: [], sessions: [], approvals: [] });
    await passUntil(page, 'stopped session gone', 'people.size === 0', 30);
    assert.deepStrictEqual(await hudChips(page), { work: '0 working', ask: '0 need you', rest: '0 on a break', done: '0 done today' });
    assert.strictEqual((await emptyState(page)).shown, true);
  });
});

test('broken, missing and wrong-typed data never stops the office or leaks NaN, undefined, null or [object', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await runBrokenDataSuite(page, false);
  });
});

test('HTML-like text in role, title, project and account is shown as plain text and never runs', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state({ tasks: [], sessions: [], approvals: [] });

    const badRole = '<img src=x onerror=window.xss=1>';
    const badTitle = '<script>window.xss=2</script>';
    const badProject = '<img src=x onerror=window.xss=3>';
    const badAccount = '<script>window.xss=4</script>';
    const t1 = task({ id: 'xss-1', role: badRole, title: badTitle, project: badProject, account: badAccount });

    await page.state({ tasks: [t1], sessions: [], approvals: [] });

    const feed = await feedTexts(page);
    assert.ok(feed.some((line) => line.includes(badRole) && line.includes(badProject)));

    await page.run('document.getElementById("people").click()');
    const listText = await page.run('document.getElementById("listItems").textContent');
    assert.ok(listText.includes(badRole));
    assert.ok(listText.includes(badProject));
    assert.ok(listText.includes(badTitle));

    await page.run('document.querySelector("#listItems button").click()');
    const card = await cardState(page);
    assert.strictEqual(card.open, true);
    assert.strictEqual(card.name, badRole);
    assert.strictEqual(card.title, badTitle);
    assert.ok(card.facts.includes(badProject));
    assert.ok(card.facts.includes(badAccount));

    const domCheck = await page.run(`({
      xss: typeof window.xss,
      imgs: document.querySelectorAll('img').length,
      scripts: document.querySelectorAll('script').length,
      injected: document.querySelectorAll('#list img, #list script, #card img, #card script, #feed img, #feed script').length
    })`);
    assert.strictEqual(domCheck.xss, 'undefined');
    assert.strictEqual(domCheck.imgs, 0);
    assert.strictEqual(domCheck.scripts, 1);
    assert.strictEqual(domCheck.injected, 0);
  });
});

test('100 tasks in 25 projects plus 40 sessions all get unique seats and shrink back to the small office when cleared', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const initialFloors = (await page.view()).floors;
    const tasks = Array.from({ length: 100 }, (_, i) => task({ id: `big-t-${i}`, project: `proj-${i % 25}` }));
    const sessions = Array.from({ length: 40 }, (_, i) => session({ id: `big-s-${i}`, project: `proj-${i % 25}` }));

    const assertEverySeatUnique = async (expectedCount) => {
      const everyone = await page.everyone();
      const view = await page.view();
      const seatKeys = roomSeatKeys(view);
      assert.strictEqual(everyone.length, expectedCount);
      assert.strictEqual(seatKeys.length, expectedCount);
      assert.strictEqual(new Set(seatKeys).size, expectedCount);
      const occupied = new Set(seatKeys);
      for (const person of everyone) {
        assert.ok(occupied.has(person.key), `${person.key} must have a seat`);
      }
      return view;
    };

    await page.state({ tasks, sessions, approvals: [] });
    const bigView = await assertEverySeatUnique(140);
    assert.ok(bigView.floors > initialFloors);

    const cancelled = tasks.map((item) => ({ ...item, status: 'cancelled' }));
    await page.state({ tasks: cancelled, sessions: [], approvals: [] });
    await page.pass(2);

    await page.state({ tasks, sessions, approvals: [] });
    await assertEverySeatUnique(140);

    await page.state({ tasks: cancelled, sessions: [], approvals: [] });
    for (let left = 900; left > 0; left -= 30) {
      if ((await page.run('people.size')) === 0) break;
      await page.pass(30);
    }
    assert.deepStrictEqual(await page.everyone(), []);
    assert.deepStrictEqual((await page.view()).riders, []);

    await shiftTime(page, 130000);
    await page.pass(0.1);
    const smallView = await page.view();
    assert.strictEqual(smallView.rooms.length, 0);
    assert.strictEqual(smallView.floors, initialFloors);
    assert.strictEqual((await emptyState(page)).shown, true);
  });
});

test('five agents in one project use two rooms with distinct room numbers even after a room is given away and reused', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const initial = Array.from({ length: 5 }, (_, i) => task({ id: `room-t-${i}`, project: 'shop' }));
    await page.state({ tasks: initial, sessions: [], approvals: [] });

    let shopRooms = (await page.view()).rooms.filter((room) => room.project === 'shop');
    assert.strictEqual(shopRooms.length, 2);
    assert.deepStrictEqual(shopRooms.map((room) => room.part).sort((a, b) => a - b), [1, 2]);
    assert.strictEqual(roomSeatKeys(await page.view()).length, 5);

    const roomOneKeys = new Set(shopRooms.find((room) => room.part === 1).seats.filter(Boolean));
    const afterFourCancel = initial.map((item) => (roomOneKeys.has(`task:${item.id}`) ? { ...item, status: 'cancelled' } : item));
    await page.state({ tasks: afterFourCancel, sessions: [], approvals: [] });
    await passUntil(page, 'four agents left', 'people.size === 1', 30);

    await page.pass(0.1);
    await shiftTime(page, 130000);
    await page.pass(0.1);
    const afterFree = await page.view();
    assert.strictEqual(afterFree.rooms.filter((room) => room.project === 'shop').length, 1);
    assert.strictEqual(afterFree.rooms.some((room) => !room.project), true);

    const survivor = initial.find((item) => !roomOneKeys.has(`task:${item.id}`));
    const newcomers = Array.from({ length: 4 }, (_, i) => task({ id: `room-new-${i}`, project: 'shop' }));
    await page.state({ tasks: [survivor, ...newcomers], sessions: [], approvals: [] });

    shopRooms = (await page.view()).rooms.filter((room) => room.project === 'shop');
    assert.strictEqual(shopRooms.length, 2);
    const parts = shopRooms.map((room) => room.part);
    assert.strictEqual(new Set(parts).size, parts.length, `room numbers must be distinct, got ${JSON.stringify(parts)}`);
    assert.ok(parts.every((part) => part >= 1));
    assert.strictEqual(roomSeatKeys(await page.view()).length, 5);
  });
});

test('500 random updates with resizes and reduced motion preserve every invariant and empty cleanly', { skip: missing, timeout: 60000 }, async () => {
  const seed = Number(process.env.A2A_OFFICE_SEED) || 20261231;
  let state = seed >>> 0;
  const nextRand = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const randInt = (max) => Math.floor(nextRand() * max);
  const pickOne = (list) => list[randInt(list.length)];

  await withPage({ width: 1280, height: 820 }, async (page) => {
    await page.run(`(() => {
      window.__waiters = [];
      addEventListener('message', (event) => {
        if (event.data?.a2a === 1 && event.data.type === 'state' && window.__waiters.length) {
          window.__waiters.shift()();
        }
      });
      window.__sendState = (payload, reducedMotion) => new Promise((resolve) => {
        window.__waiters.push(resolve);
        postMessage({ a2a: 1, type: 'state', theme: 'dark', reducedMotion, data: payload }, '*');
      });
      window.__checkInvariants = (step) => {
        for (const [name, value] of [['cam.x', cam.x], ['cam.y', cam.y], ['cam.toX', cam.toX], ['cam.toY', cam.toY], ['scale', scale], ['lift.y', lift.y], ['lift.wait', lift.wait]]) {
          if (typeof value !== 'number' || !Number.isFinite(value)) return 'step ' + step + ': non-finite ' + name + '=' + value;
        }
        const seen = new Set();
        for (let r = 0; r < rooms.length; r++) {
          for (let s = 0; s < rooms[r].seats.length; s++) {
            const key = rooms[r].seats[s];
            if (!key) continue;
            if (!people.has(key)) return 'step ' + step + ': seat points to missing person ' + key;
            if (seen.has(key)) return 'step ' + step + ': person in two seats ' + key;
            seen.add(key);
          }
        }
        const riderSet = new Set(lift.riders);
        for (const rider of lift.riders) {
          if (people.get(rider.key) !== rider) return 'step ' + step + ': lift rider not in people ' + rider.key;
          if (!rider.riding) return 'step ' + step + ': lift rider has riding=false ' + rider.key;
        }
        for (const person of people.values()) {
          if (person.riding && !riderSet.has(person)) return 'step ' + step + ': person has riding=true but not in lift.riders ' + person.key;
          for (const [k, v] of Object.entries(person)) {
            if (typeof v === 'number' && !Number.isFinite(v)) return 'step ' + step + ': non-finite person.' + k + '=' + v + ' on ' + person.key;
          }
          if (person.goal) {
            for (const [k, v] of Object.entries(person.goal)) {
              if (typeof v === 'number' && !Number.isFinite(v)) return 'step ' + step + ': non-finite goal.' + k + '=' + v + ' on ' + person.key;
            }
          }
        }
        return null;
      };
    })()`);

    const projects = ['shop', 'blog', 'docs', 'core', 'mobile', 'infra', 'pay', 'auth'];
    const roles = ['web-engineer', 'api-engineer', 'test-engineer', 'code-reviewer', 'security-auditor'];
    const kinds = ['claude', 'codex', 'agy', 'shell'];
    const tasks = [];
    const sessions = [];
    let approvalsList = [];
    let seq = 0;
    let reducedMotion = false;
    let wide = true;
    const plan = [];

    for (let step = 1; step <= 500; step++) {
      const roll = nextRand();
      if (roll < 0.24 && tasks.length < 24) {
        tasks.push(task({ id: `f-t-${++seq}`, role: pickOne(roles), project: pickOne(projects), status: 'running' }));
      } else if (roll < 0.36 && sessions.length < 12) {
        sessions.push(session({ id: `f-s-${++seq}`, kind: pickOne(kinds), project: pickOne(projects), state: pickOne(['starting', 'working']) }));
      } else if (roll < 0.48 && tasks.length) {
        const picked = pickOne(tasks);
        picked.status = 'cancelled';
        picked.finishedAt = ago(0);
      } else if (roll < 0.56 && tasks.length) {
        const picked = pickOne(tasks);
        picked.status = 'failed';
        picked.finishedAt = ago(0);
      } else if (roll < 0.66 && tasks.length) {
        const picked = pickOne(tasks);
        picked.status = 'completed';
        picked.finishedAt = nextRand() < 0.3 ? ago(200) : ago(0);
      } else if (roll < 0.76 && (tasks.length || sessions.length)) {
        if (tasks.length && (!sessions.length || nextRand() < 0.65)) tasks.splice(randInt(tasks.length), 1);
        else sessions.splice(randInt(sessions.length), 1);
      } else if (roll < 0.88 && sessions.length) {
        pickOne(sessions).state = pickOne(['starting', 'working', 'blocked', 'error', 'idle', 'done']);
      } else if (roll < 0.94 && tasks.length) {
        const picked = pickOne(tasks);
        picked.status = 'running';
        picked.finishedAt = null;
        if (nextRand() < 0.3) picked.project = pickOne(projects);
      } else {
        approvalsList = nextRand() < 0.5 ? [approval({ id: `f-a-${++seq}` })] : [];
      }

      if (nextRand() < 0.14) reducedMotion = !reducedMotion;
      const resizeTo = nextRand() < 0.04 ? ((wide = !wide) ? 1280 : 600) : 0;
      const timeShift = nextRand() < 0.05 ? 40000 + randInt(160000) : 0;
      const passSeconds = Number((0.05 + nextRand() * 1.4).toFixed(2));
      plan.push({
        step,
        resizeTo,
        timeShift,
        reducedMotion,
        passSeconds,
        data: { tasks: tasks.map((item) => ({ ...item })), sessions: sessions.map((item) => ({ ...item })), approvals: approvalsList.map((item) => ({ ...item })) }
      });
    }

    let cursor = 0;
    while (cursor < plan.length) {
      const batch = [];
      while (cursor < plan.length) {
        const item = plan[cursor++];
        batch.push(item);
        if (item.resizeTo) break;
      }
      const last = batch[batch.length - 1];
      const beforeResize = last.resizeTo ? batch.slice(0, -1) : batch;

      if (beforeResize.length) {
        const problem = await page.run(`(async () => {
          const items = ${JSON.stringify(beforeResize)};
          for (const item of items) {
            if (item.timeShift) {
              if (!window.__realDateNow) {
                window.__realDateNow = Date.now.bind(Date);
                window.__timeOffset = 0;
                Date.now = () => window.__realDateNow() + window.__timeOffset;
              }
              window.__timeOffset += item.timeShift;
            }
            await window.__sendState(item.data, item.reducedMotion);
            for (let left = item.passSeconds; left > 0; left -= 0.05) update(0.05);
            tidyRooms();
            const err = window.__checkInvariants(item.step);
            if (err) return err;
          }
          return null;
        })()`);
        assert.strictEqual(problem, null, `seed=${seed}: ${problem}`);
      }

      if (last.resizeTo) {
        if (last.timeShift) await shiftTime(page, last.timeShift);
        await page.run(`window.__sendState(${JSON.stringify(last.data)}, ${last.reducedMotion})`);
        await page.resize(last.resizeTo, 820);
        await page.pass(last.passSeconds);
        const problem = await page.run(`window.__checkInvariants(${last.step})`);
        assert.strictEqual(problem, null, `seed=${seed}: ${problem}`);
      }
      assert.deepStrictEqual(page.errors, [], `seed=${seed}: uncaught page error`);
    }

    await page.state({ tasks: [], sessions: [], approvals: [] }, { reducedMotion: false });
    for (let left = 300; left > 0; left -= 15) {
      if ((await page.run('people.size')) === 0) break;
      await page.pass(15);
    }
    assert.strictEqual(await page.run('people.size'), 0, `seed=${seed}: everybody must leave with empty data`);
    assert.deepStrictEqual((await page.view()).riders, [], `seed=${seed}: lift riders must be empty at end`);
    assert.deepStrictEqual(roomSeatKeys(await page.view()), [], `seed=${seed}: all seats must be empty at end`);
  });
});

test('with reduced motion, cancelling a task frees the seat, shows the empty hint and closes an open card', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const t1 = task({ id: 'rm-cancel-1', project: 'shop' });
    await page.state({ tasks: [t1], sessions: [], approvals: [] }, { reducedMotion: true });
    assert.deepStrictEqual(roomSeatKeys(await page.view()), ['task:rm-cancel-1']);

    await page.run('document.getElementById("people").click()');
    await page.run('document.querySelector("#listItems button").click()');
    assert.strictEqual((await cardState(page)).open, true);

    await page.state({ tasks: [{ ...t1, status: 'cancelled' }], sessions: [], approvals: [] }, { reducedMotion: true });
    assert.ok((await feedTexts(page)).some((line) => line.includes('was stopped')));
    assert.deepStrictEqual(roomSeatKeys(await page.view()), []);
    assert.strictEqual((await hudChips(page)).work, '0 working');

    await page.pass(0.2);
    assert.deepStrictEqual(await page.everyone(), []);
    const empty = await emptyState(page);
    assert.strictEqual(empty.shown, true);
    assert.ok(empty.text.includes('Nobody is working'));
    const card = await cardState(page);
    assert.strictEqual(card.open, false);
    assert.strictEqual(card.hasSelected, false);
  });
});

test('with reduced motion, failed tasks leave for good and finished tasks rest in the lounge and close their card when leaving', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state({ tasks: [], sessions: [], approvals: [] }, { reducedMotion: true });

    const tFail = task({ id: 'rm-fail-1', project: 'shop' });
    await page.state({ tasks: [tFail], sessions: [], approvals: [] }, { reducedMotion: true });
    await page.run('openCard(people.get("task:rm-fail-1"))');
    assert.strictEqual((await cardState(page)).open, true);

    const failedTask = { ...tFail, status: 'failed', finishedAt: ago(0) };
    await page.state({ tasks: [failedTask], sessions: [], approvals: [] }, { reducedMotion: true });
    assert.ok((await feedTexts(page)).some((line) => line.includes('failed')));
    await page.pass(0.2);
    assert.deepStrictEqual(await page.everyone(), []);
    assert.strictEqual((await cardState(page)).open, false);

    for (let i = 0; i < 3; i++) {
      await page.state({ tasks: [failedTask], sessions: [], approvals: [] }, { reducedMotion: true });
      await page.pass(0.2);
    }
    assert.deepStrictEqual(await page.everyone(), []);

    const tDone = task({ id: 'rm-done-1', project: 'shop' });
    await page.state({ tasks: [tDone], sessions: [], approvals: [] }, { reducedMotion: true });
    const finishedTask = { ...tDone, status: 'completed', finishedAt: ago(0) };
    await page.state({ tasks: [finishedTask], sessions: [], approvals: [] }, { reducedMotion: true });

    assert.strictEqual(await page.run('particles.length'), 0);
    const resting = await personDetail(page, 'task:rm-done-1');
    assert.strictEqual(resting.status, 'done');
    assert.strictEqual(resting.settled, true);
    assert.strictEqual(resting.inLounge, true);
    assert.deepStrictEqual(await hudChips(page), { work: '0 working', ask: '0 need you', rest: '1 on a break', done: '1 done today' });

    await page.run('openCard(people.get("task:rm-done-1"))');
    assert.strictEqual((await cardState(page)).open, true);

    await shiftTime(page, 185000);
    await page.pass(0.1);
    await page.pass(0.2);
    assert.deepStrictEqual(await page.everyone(), []);
    assert.strictEqual((await cardState(page)).open, false);
    assert.deepStrictEqual(await hudChips(page), { work: '0 working', ask: '0 need you', rest: '0 on a break', done: '1 done today' });
  });
});

test('with reduced motion, broken, missing and wrong-typed data never stops the office or leaks bad text', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await runBrokenDataSuite(page, true);
  });
});
