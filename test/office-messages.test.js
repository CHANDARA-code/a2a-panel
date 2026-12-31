const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { cannot, missing, openOffices, task, session, ago } = require('./office-page');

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
const roomSeatKeys = (view) => view.rooms.flatMap((room) => room.seats.filter(Boolean));

const shiftClock = (page, ms) => page.run(`(() => {
  if (!window.__realDate) {
    const RealDate = Date;
    window.__realDate = RealDate;
    window.__timeOffset = 0;
    function ShiftedDate(...args) {
      if (!new.target) return new RealDate(RealDate.now() + window.__timeOffset).toString();
      return args.length ? new RealDate(...args) : new RealDate(RealDate.now() + window.__timeOffset);
    }
    ShiftedDate.prototype = RealDate.prototype;
    Object.setPrototypeOf(ShiftedDate, RealDate);
    ShiftedDate.now = () => RealDate.now() + window.__timeOffset;
    window.Date = ShiftedDate;
  }
  window.__timeOffset += ${ms};
  return Date.now();
})()`);

async function passUntil(page, label, expression, maxSeconds = 60, step = 0.1) {
  for (let elapsed = 0; elapsed <= maxSeconds; elapsed += step) {
    if (await page.run(expression)) return;
    await page.pass(step);
  }
  throw new Error(`did not reach "${label}" within ${maxSeconds}s of office time`);
}

async function collectDurationTexts(page) {
  return page.run(`(() => {
    const texts = [];
    if (!document.getElementById('card').hidden) {
      texts.push(...[...document.querySelectorAll('#cardFacts dd')].map((el) => el.textContent.trim()));
    }
    if (!document.getElementById('list').hidden) {
      texts.push(document.getElementById('listItems').textContent);
    }
    texts.push(...[...document.querySelectorAll('#feed li')].map((el) => el.textContent.trim()));
    const origFill = screen.fillText.bind(screen);
    screen.fillText = (text, ...rest) => {
      texts.push(String(text));
      return origFill(text, ...rest);
    };
    try {
      render();
    } finally {
      screen.fillText = origFill;
    }
    return texts;
  })()`);
}

function assertCleanDurations(texts, label, maxHours = 48) {
  const joined = texts.join('\n');
  assert.ok(!joined.includes('NaN'), `${label}: found NaN in ${joined}`);
  assert.ok(!joined.includes('undefined'), `${label}: found undefined in ${joined}`);
  const negative = joined.match(/-\d+:\d{2}/);
  assert.strictEqual(negative, null, `${label}: found negative duration ${negative?.[0]} in ${joined}`);
  const hourMatches = [...joined.matchAll(/(\d+):\d{2}\s*h/g)];
  for (const match of hourMatches) {
    const hours = Number(match[1]);
    assert.ok(hours <= maxHours, `${label}: found absurd duration ${match[0]} (limit ${maxHours} h)`);
  }
}

function datePartsInZone(ms, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms));
  const get = (type) => Number(parts.find((part) => part.type === type).value);
  return { year: get('year'), month: get('month'), day: get('day'), key: `${get('year')}-${get('month')}-${get('day')}` };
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

test('ignores messages with bad protocol, wrong type, or non-panel source and accepts valid messages with extra fields', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const initial = task({ id: 'keep-1', project: 'shop', role: 'web-engineer' });
    await page.state({ tasks: [initial], sessions: [], approvals: [] }, { theme: 'light', reducedMotion: false });

    const before = await page.run(`({
      keys: [...people.keys()],
      theme: document.documentElement.dataset.theme,
      reduced,
      hud: [...document.querySelectorAll('#hud .chip')].map((el) => el.textContent.trim()),
      feed: [...document.querySelectorAll('#feed li')].map((el) => el.textContent.trim())
    })`);

    const ignoredPayloads = [
      { type: 'state', theme: 'dark', reducedMotion: true, data: { tasks: [], sessions: [], approvals: [] } },
      { a2a: 2, type: 'state', theme: 'dark', reducedMotion: true, data: { tasks: [], sessions: [], approvals: [] } },
      { a2a: '1', type: 'state', theme: 'dark', reducedMotion: true, data: { tasks: [], sessions: [], approvals: [] } },
      { a2a: 1, type: 'unknown', theme: 'dark', reducedMotion: true, data: { tasks: [], sessions: [], approvals: [] } },
      { a2a: 1, theme: 'dark', reducedMotion: true, data: { tasks: [], sessions: [], approvals: [] } },
      null,
      'state',
      42,
      []
    ];

    await page.run(`(() => {
      window.__seenMessages = 0;
      addEventListener('message', () => { window.__seenMessages += 1; });
      const payloads = ${JSON.stringify(ignoredPayloads)};
      for (const payload of payloads) postMessage(payload, '*');
      const evil = { a2a: 1, type: 'state', theme: 'dark', reducedMotion: true, data: { tasks: [], sessions: [], approvals: [] } };
      dispatchEvent(new MessageEvent('message', { data: evil, source: null }));
      const frame = document.createElement('iframe');
      frame.id = 'foreign-frame';
      frame.srcdoc = '<script>parent.postMessage(' + JSON.stringify(evil) + ', "*");</' + 'script>';
      document.body.appendChild(frame);
    })()`);

    await page.until('all ignored messages delivered', `window.__seenMessages >= ${ignoredPayloads.length + 2}`);
    await page.run(`document.getElementById('foreign-frame')?.remove()`);

    const after = await page.run(`({
      keys: [...people.keys()],
      theme: document.documentElement.dataset.theme,
      reduced,
      hud: [...document.querySelectorAll('#hud .chip')].map((el) => el.textContent.trim()),
      feed: [...document.querySelectorAll('#feed li')].map((el) => el.textContent.trim())
    })`);
    assert.deepStrictEqual(after, before);

    const next = task({ id: 'extra-1', project: 'docs', role: 'api-engineer' });
    await page.run(`(() => {
      window.__gotExtra = false;
      const done = (event) => {
        if (event.data?.extraFlag === 'ok') {
          window.__gotExtra = true;
          removeEventListener('message', done);
        }
      };
      addEventListener('message', done);
      postMessage({
        a2a: 1,
        type: 'state',
        theme: 'dark',
        reducedMotion: true,
        extraFlag: 'ok',
        unknownNested: { a: [1, 2, 3] },
        data: { tasks: [${JSON.stringify(next)}], sessions: [], approvals: [], extraData: 'ignored' }
      }, '*');
    })()`);
    await page.until('extra-field message applied', 'window.__gotExtra === true');
    assert.strictEqual(await page.run('document.documentElement.dataset.theme'), 'dark');
    assert.strictEqual(await page.run('reduced'), true);
    assert.ok((await page.everyone()).some((person) => person.key === 'task:extra-1'));
  });
});

test('ignores state messages whose data is null, string, array or number without clearing the office', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const t1 = task({ id: 'stay-1', project: 'shop' });
    await page.state({ tasks: [t1], sessions: [], approvals: [] });

    for (const badData of [null, 'broken', [task({ id: 'from-array' })], 42]) {
      await page.run(`(() => {
        window.__gotBad = false;
        const done = () => { window.__gotBad = true; removeEventListener('message', done); };
        addEventListener('message', done);
        postMessage({ a2a: 1, type: 'state', theme: 'dark', reducedMotion: false, data: ${JSON.stringify(badData)} }, '*');
      })()`);
      await page.until('bad data message delivered', 'window.__gotBad === true');
      const person = await page.run('people.get("task:stay-1") ? { status: people.get("task:stay-1").status } : null');
      assert.deepStrictEqual(person, { status: 'work' }, `data=${JSON.stringify(badData)} should not evict existing people`);
    }
  });
});

test('keeps the last good theme and reducedMotion when a message sends invalid values', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const data = { tasks: [task({ id: 'pref-1', project: 'shop' })], sessions: [], approvals: [] };
    await page.state(data, { theme: 'light', reducedMotion: true });
    assert.strictEqual(await page.run('document.documentElement.dataset.theme'), 'light');
    assert.strictEqual(await page.run('reduced'), true);

    for (const bad of [
      { theme: 'neon', reducedMotion: undefined },
      { theme: null, reducedMotion: null },
      { theme: 123, reducedMotion: 0 },
      { theme: '', reducedMotion: '' }
    ]) {
      await page.run(`(() => {
        window.__prefDone = false;
        const onMsg = () => { window.__prefDone = true; removeEventListener('message', onMsg); };
        addEventListener('message', onMsg);
        postMessage({ a2a: 1, type: 'state', theme: ${JSON.stringify(bad.theme)}, reducedMotion: ${JSON.stringify(bad.reducedMotion)}, data: ${JSON.stringify(data)} }, '*');
      })()`);
      await page.until('invalid preference message delivered', 'window.__prefDone === true');
      assert.strictEqual(await page.run('document.documentElement.dataset.theme'), 'light');
      assert.strictEqual(await page.run('reduced'), true);
    }

    await page.state(data, { theme: 'dark', reducedMotion: false });
    assert.strictEqual(await page.run('document.documentElement.dataset.theme'), 'dark');
    assert.strictEqual(await page.run('reduced'), false);

    for (const bad of [
      { theme: 'bright', reducedMotion: 'false' },
      { theme: {}, reducedMotion: 1 },
      { theme: ['light'], reducedMotion: 'yes' }
    ]) {
      await page.run(`(() => {
        window.__prefDone = false;
        const onMsg = () => { window.__prefDone = true; removeEventListener('message', onMsg); };
        addEventListener('message', onMsg);
        postMessage({ a2a: 1, type: 'state', theme: ${JSON.stringify(bad.theme)}, reducedMotion: ${JSON.stringify(bad.reducedMotion)}, data: ${JSON.stringify(data)} }, '*');
      })()`);
      await page.until('invalid preference message delivered', 'window.__prefDone === true');
      assert.strictEqual(await page.run('document.documentElement.dataset.theme'), 'dark');
      assert.strictEqual(await page.run('reduced'), false);
    }
  });
});

test('handles 2000 state messages at once, ends in the last state, draws again and doubles nobody', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const finalTasks = Array.from({ length: 4 }, (_, i) => task({ id: `final-t-${i}`, project: `proj-${i % 2}`, role: 'web-engineer', title: `Final task ${i}` }));
    const finalSessions = Array.from({ length: 2 }, (_, i) => session({ id: `final-s-${i}`, project: `proj-${i}`, state: 'working', title: `Final session ${i}` }));

    await page.run(`(() => {
      window.__floodCount = 0;
      window.__floodListener = (event) => {
        if (event.data?.a2a === 1 && event.data?.type === 'state') window.__floodCount += 1;
      };
      addEventListener('message', window.__floodListener);
      const nowIso = new Date().toISOString();
      for (let i = 0; i < 1999; i++) {
        const active = [
          { id: 'flood-' + (i % 6), role: 'web-engineer', account: 'work', provider: 'claude', project: 'p-' + (i % 3), status: i % 5 === 0 ? 'completed' : 'running', startedAt: nowIso, finishedAt: i % 5 === 0 ? nowIso : null, updatedAt: nowIso, title: 'Flood ' + i },
          { id: 'steady-1', role: 'api-engineer', account: 'work', provider: 'codex', project: 'p-0', status: 'running', startedAt: nowIso, finishedAt: null, updatedAt: nowIso, title: 'Steady' }
        ];
        postMessage({ a2a: 1, type: 'state', theme: 'dark', reducedMotion: false, data: { tasks: active, sessions: [], approvals: [] } }, '*');
      }
      postMessage({ a2a: 1, type: 'state', theme: 'dark', reducedMotion: false, data: { tasks: ${JSON.stringify(finalTasks)}, sessions: ${JSON.stringify(finalSessions)}, approvals: [] } }, '*');
    })()`);

    await page.until('all 2000 messages handled', 'window.__floodCount === 2000', 15000);
    await page.run(`removeEventListener('message', window.__floodListener)`);

    await page.run(`(() => { const draw = render; window.drawnAgain = false; render = () => { draw(); window.drawnAgain = true; render = draw; }; })()`);
    await page.until('the next picture', 'window.drawnAgain === true');

    const expectedKeys = [
      ...finalTasks.map((item) => `task:${item.id}`),
      ...finalSessions.map((item) => `session:${item.id}`)
    ].sort();
    const active = await page.run(`[...people.values()].filter((p) => p.status === 'work').map((p) => p.key).sort()`);
    assert.deepStrictEqual(active, expectedKeys);

    const view = await page.view();
    const seats = roomSeatKeys(view);
    assert.strictEqual(seats.length, expectedKeys.length);
    assert.strictEqual(new Set(seats).size, expectedKeys.length);
    assert.deepStrictEqual(seats.slice().sort(), expectedKeys);

    await passUntil(page, 'transient flood people gone', `people.size === ${expectedKeys.length}`, 30);
    assert.strictEqual((await page.everyone()).length, expectedKeys.length);
    assert.ok((await page.isPainted()) > 0.5);
  });
});

test('handles out-of-order states and a status flipping back and forth 50 times', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const t1 = task({ id: 'order-1', project: 'shop', role: 'web-engineer' });
    await page.state({ tasks: [t1], sessions: [], approvals: [] });
    await page.state({ tasks: [{ ...t1, status: 'completed', finishedAt: ago(0) }], sessions: [], approvals: [] });
    assert.strictEqual((await hudChips(page)).done, '1 done today');

    await page.state({ tasks: [{ ...t1, status: 'running', finishedAt: null }], sessions: [], approvals: [] });
    await passUntil(page, 'reopened task back at desk', '(() => { const p = people.get("task:order-1"); return Boolean(p && p.status === "work" && p.settled && p.pose === "type"); })()', 25);
    assert.strictEqual((await page.everyone()).length, 1);
    assert.deepStrictEqual(roomSeatKeys(await page.view()), ['task:order-1']);
    assert.strictEqual((await hudChips(page)).done, '0 done today');

    await page.state({ tasks: [{ ...t1, status: 'completed', finishedAt: ago(0) }], sessions: [], approvals: [] });
    await shiftClock(page, 4 * 60 * 1000);
    await page.pass(0.1);
    await passUntil(page, 'completed task left office', 'people.size === 0', 30);

    await page.state({ tasks: [{ ...t1, status: 'running', finishedAt: null }], sessions: [], approvals: [] });
    await passUntil(page, 'task returned after leaving', '(() => { const p = people.get("task:order-1"); return Boolean(p && p.status === "work" && p.settled); })()', 25);
    assert.strictEqual((await page.everyone()).length, 1);
    assert.deepStrictEqual(roomSeatKeys(await page.view()), ['task:order-1']);

    const flipSummary = await page.run(`(() => {
      const base = ${JSON.stringify(t1)};
      const sess = ${JSON.stringify(session({ id: 'flip-s1', project: 'shop', state: 'working' }))};
      for (let i = 0; i < 50; i++) {
        const nowIso = new Date().toISOString();
        const taskState = i % 2 === 0
          ? { ...base, status: 'completed', finishedAt: nowIso }
          : { ...base, status: 'running', finishedAt: null };
        const sessionState = { ...sess, state: ['working', 'blocked', 'idle'][i % 3] };
        apply({ tasks: [taskState], sessions: [sessionState], approvals: [] });
        update(0.05);
      }
      apply({ tasks: [{ ...base, status: 'running', finishedAt: null }], sessions: [{ ...sess, state: 'working' }], approvals: [] });
      for (let step = 0; step < 500; step++) update(0.05);
      tidyRooms();
      const seatKeys = rooms.flatMap((room) => room.seats.filter(Boolean));
      const spotKeys = [...spots.values()];
      const overlap = seatKeys.filter((key) => spotKeys.includes(key));
      const nonFinite = [...people.values()].filter((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y));
      return {
        peopleKeys: [...people.keys()].sort(),
        seatKeys: seatKeys.sort(),
        uniqueSeats: new Set(seatKeys).size,
        overlap,
        nonFinite: nonFinite.length,
        feedCount: document.querySelectorAll('#feed li').length,
        settled: [...people.values()].every((p) => p.settled)
      };
    })()`);

    assert.deepStrictEqual(flipSummary.peopleKeys, ['session:flip-s1', 'task:order-1']);
    assert.deepStrictEqual(flipSummary.seatKeys, ['session:flip-s1', 'task:order-1']);
    assert.strictEqual(flipSummary.uniqueSeats, 2);
    assert.deepStrictEqual(flipSummary.overlap, []);
    assert.strictEqual(flipSummary.nonFinite, 0);
    assert.ok(flipSummary.feedCount <= 4);
    assert.strictEqual(flipSummary.settled, true);
  });
});

test('tells the same finished or failed task only once even when sent 100 times', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const runDone = task({ id: 'repeat-done-1', role: 'web-engineer', project: 'alpha' });
    const runFail = task({ id: 'repeat-fail-1', role: 'api-engineer', project: 'beta' });
    await page.state({ tasks: [runDone, runFail], sessions: [], approvals: [] });

    await page.run(`(() => {
      window.__told = [];
      new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) window.__told.push(node.textContent.trim());
        }
      }).observe(document.getElementById('feed'), { childList: true });
    })()`);

    const nowIso = ago(0);
    const repeated = [
      { ...runDone, status: 'completed', finishedAt: nowIso },
      { ...runFail, status: 'failed', finishedAt: nowIso },
      task({ id: 'repeat-done-2', role: 'code-reviewer', project: 'gamma', status: 'completed', startedAt: ago(5), finishedAt: nowIso }),
      task({ id: 'repeat-fail-2', role: 'bug-triager', project: 'delta', status: 'failed', startedAt: ago(5), finishedAt: nowIso })
    ];

    await page.run(`(() => {
      window.__repeatDelivered = 0;
      const onMsg = (event) => {
        if (event.data?.a2a === 1 && event.data?.type === 'state') window.__repeatDelivered += 1;
      };
      addEventListener('message', onMsg);
      const data = { tasks: ${JSON.stringify(repeated)}, sessions: [], approvals: [] };
      for (let i = 0; i < 100; i++) {
        postMessage({ a2a: 1, type: 'state', theme: 'dark', reducedMotion: false, data }, '*');
      }
    })()`);

    await page.until('100 repeated messages handled', 'window.__repeatDelivered === 100');
    await passUntil(page, 'failed person walked out', '!people.has("task:repeat-fail-1")', 35);
    await page.state({ tasks: repeated, sessions: [], approvals: [] });

    const told = await page.run('window.__told');
    assert.strictEqual(told.filter((line) => line.includes('Web engineer finished in alpha')).length, 1, JSON.stringify(told));
    assert.strictEqual(told.filter((line) => line.includes('API engineer failed in beta')).length, 1, JSON.stringify(told));
    assert.strictEqual(told.filter((line) => line.includes('Code reviewer finished in gamma')).length, 1, JSON.stringify(told));
    assert.strictEqual(told.filter((line) => line.includes('Bug triager failed in delta')).length, 1, JSON.stringify(told));
    assert.strictEqual(told.length, 4, JSON.stringify(told));
  });
});

test('keeps a task and a session with the same id separate in rooms, list, cards and open events', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const sharedTask = task({ id: 'same-99', role: 'web-engineer', project: 'shop', title: 'Task work' });
    const sharedSession = session({ id: 'same-99', kind: 'claude', project: 'docs', title: 'Session chat', state: 'working' });

    await page.state({ tasks: [sharedTask], sessions: [sharedSession], approvals: [] });
    const everyone = await page.everyone();
    assert.deepStrictEqual(everyone.map((p) => p.key).sort(), ['session:same-99', 'task:same-99']);
    assert.deepStrictEqual(roomSeatKeys(await page.view()).sort(), ['session:same-99', 'task:same-99']);

    await page.run('togglePeople(true)');
    assert.strictEqual(await page.run('document.querySelectorAll("#listItems li").length'), 2);

    await page.run('openCard(people.get("task:same-99")); document.getElementById("cardOpen").click();');
    await page.run('openCard(people.get("session:same-99")); document.getElementById("cardOpen").click();');
    await page.until('both open messages sent', 'asked.length === 2');
    const asked = await page.run('asked.map(({ what, id }) => ({ what, id }))');
    assert.deepStrictEqual(asked, [
      { what: 'task', id: 'same-99' },
      { what: 'session', id: 'same-99' }
    ]);

    await page.state({ tasks: [{ ...sharedTask, status: 'cancelled' }], sessions: [sharedSession], approvals: [] });
    await passUntil(page, 'cancelled task leaves while session stays', '!people.has("task:same-99") && people.has("session:same-99")', 30);
    assert.deepStrictEqual(roomSeatKeys(await page.view()), ['session:same-99']);
  });
});

test('handles numeric, empty, 10000-character and prototype-keyword ids safely', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const longId = 'z'.repeat(10000);
    const specialIds = ['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty'];
    const tasks = [
      task({ id: 0, project: 'shop', role: 'web-engineer', title: 'Zero id' }),
      task({ id: 12345, project: 'shop', role: 'api-engineer', title: 'Number id' }),
      task({ id: '', project: 'shop', title: 'Empty id' }),
      task({ id: '   ', project: 'shop', title: 'Spaces id' }),
      task({ id: Number.NaN, project: 'shop', title: 'NaN id' }),
      task({ id: Number.POSITIVE_INFINITY, project: 'shop', title: 'Inf id' }),
      task({ id: longId, project: 'docs', role: 'test-engineer', title: 'Long id' }),
      ...specialIds.map((id) => task({ id, project: 'core', role: 'code-reviewer', title: `Special ${id}` }))
    ];
    const sessions = [
      session({ id: 0, project: 'shop', state: 'working' }),
      session({ id: '', project: 'shop', state: 'working' }),
      session({ id: '__proto__', project: 'core', state: 'working' }),
      session({ id: 'constructor', project: 'core', state: 'working' })
    ];

    await page.state({ tasks, sessions, approvals: [] });

    const expectedKeys = [
      'task:0',
      'task:12345',
      `task:${longId}`,
      ...specialIds.map((id) => `task:${id}`),
      'session:0',
      'session:__proto__',
      'session:constructor'
    ].sort();

    const actualKeys = (await page.everyone()).map((p) => p.key).sort();
    assert.deepStrictEqual(actualKeys, expectedKeys);
    assert.strictEqual(roomSeatKeys(await page.view()).length, expectedKeys.length);

    await page.run('togglePeople(true)');
    for (const key of ['task:0', `task:${longId}`, 'task:__proto__', 'task:constructor', 'task:toString', 'session:__proto__']) {
      await page.run(`openCard(people.get(${JSON.stringify(key)}))`);
      const facts = await page.run('document.getElementById("cardFacts").textContent');
      assert.ok(!facts.includes('NaN') && !facts.includes('undefined') && !facts.includes('[object'));
    }

    const protoClean = await page.run('Object.prototype.polluted === undefined && ({}).toString === Object.prototype.toString');
    assert.strictEqual(protoClean, true);

    await page.state({ tasks: [], sessions: [], approvals: [] });
    await passUntil(page, 'all special-id people left', 'people.size === 0', 40);
  });
});

test('never shows negative or NaN durations for finished-before-start, future start and invalid date text', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state({ tasks: [], sessions: [], approvals: [] });

    const cases = [
      task({ id: 'd-before', role: 'web-engineer', project: 'shop', status: 'completed', startedAt: ago(10), finishedAt: ago(120) }),
      task({ id: 'd-future-start', role: 'api-engineer', project: 'shop', status: 'running', startedAt: ago(-3600), finishedAt: null }),
      task({ id: 'd-invalid', role: 'test-engineer', project: 'shop', status: 'running', startedAt: 'not-a-date', finishedAt: 'nope' })
    ];
    await page.state({ tasks: cases, sessions: [], approvals: [] });
    await page.run('togglePeople(true)');

    for (const key of ['task:d-before', 'task:d-future-start', 'task:d-invalid']) {
      await page.run(`openCard(people.get(${JSON.stringify(key)}))`);
      const texts = await collectDurationTexts(page);
      assertCleanDurations(texts, key);
      const timeFact = await page.run('[...document.querySelectorAll("#cardFacts dd")].at(-1).textContent.trim()');
      assert.match(timeFact, /^0:0\d$/, `${key}: expected near 0:00, got ${timeFact}`);
    }

    const futureEnd = task({ id: 'd-future-end', role: 'code-reviewer', project: 'shop', startedAt: ago(90) });
    const freshFutureEnd = task({
      id: 'd-future-end-new',
      role: 'bug-triager',
      project: 'shop',
      status: 'completed',
      startedAt: ago(40),
      finishedAt: ago(-7200)
    });
    await page.state({ tasks: [futureEnd], sessions: [], approvals: [] });
    await page.state({
      tasks: [{ ...futureEnd, status: 'completed', finishedAt: ago(-3600) }, freshFutureEnd],
      sessions: [],
      approvals: []
    });
    assert.ok(await page.run('people.has("task:d-future-end")'), 'a task that just finished must stay when its end date is still in the future');
    await page.run('openCard(people.get("task:d-future-end"))');
    const futureTexts = await collectDurationTexts(page);
    assertCleanDurations(futureTexts, 'future end', 1);
    const futureTime = await page.run('[...document.querySelectorAll("#cardFacts dd")].at(-1).textContent.trim()');
    assert.ok(!/\d+:\d{2}\s*h/.test(futureTime), `future end must not count time that has not happened, got ${futureTime}`);
    if (await page.run('people.has("task:d-future-end-new")')) {
      await page.run('openCard(people.get("task:d-future-end-new"))');
      assertCleanDurations(await collectDurationTexts(page), 'fresh future end', 1);
    }

    const feed = await feedTexts(page);
    assertCleanDurations(feed, 'feed', 1);
    assert.ok(!feed.some((line) => /\d+:\d{2}\s*h/.test(line)), `feed counted a future end as hours: ${JSON.stringify(feed)}`);
  });
});

test('rejects 1970, year 9999 and far-future end dates instead of showing absurd durations', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    await page.state({ tasks: [], sessions: [], approvals: [] });

    const cases = [
      task({ id: 'd-1970-run', role: 'web-engineer', project: 'shop', status: 'running', startedAt: '1970-01-01T00:00:00Z', finishedAt: null }),
      task({ id: 'd-1970-done', role: 'api-engineer', project: 'shop', status: 'completed', startedAt: '1970-01-01T00:00:00Z', finishedAt: ago(1) }),
      task({ id: 'd-9999-end', role: 'test-engineer', project: 'shop', status: 'completed', startedAt: ago(60), finishedAt: '9999-12-31T23:59:59Z' }),
      task({ id: 'd-9999-start', role: 'code-reviewer', project: 'shop', status: 'running', startedAt: '9999-01-01T00:00:00Z', finishedAt: null })
    ];
    await page.state({ tasks: cases, sessions: [], approvals: [] });
    await page.run('togglePeople(true)');

    for (const key of ['task:d-1970-run', 'task:d-1970-done', 'task:d-9999-end', 'task:d-9999-start']) {
      if (await page.run(`people.has(${JSON.stringify(key)})`)) {
        await page.run(`openCard(people.get(${JSON.stringify(key)}))`);
        const texts = await collectDurationTexts(page);
        assertCleanDurations(texts, key, 24);
      }
    }

    assertCleanDurations(await feedTexts(page), 'feed', 24);

    await shiftClock(page, 4 * 60 * 1000);
    await page.pass(0.1);
    await passUntil(page, 'year-9999 finished task leaves lounge', '!people.has("task:d-9999-end")', 30);
  });
});

test('handles a 3-hour forward clock jump and a 1-hour backward clock jump without negative times', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const tRun = task({ id: 'jump-run', project: 'alpha', startedAt: ago(120) });
    const tDone = task({ id: 'jump-done', project: 'alpha', status: 'completed', startedAt: ago(180), finishedAt: ago(10) });
    const tOldRoom = task({ id: 'jump-room', project: 'vacant', startedAt: ago(120) });
    const sWork = session({ id: 'jump-sw', project: 'alpha', state: 'working', createdAt: ago(300) });
    const sIdle = session({ id: 'jump-si', project: 'alpha', state: 'idle', createdAt: ago(300) });

    await page.state({ tasks: [tRun, tDone, tOldRoom], sessions: [sWork, sIdle], approvals: [] });
    await page.state({ tasks: [tRun, tDone], sessions: [sWork, sIdle], approvals: [] });
    await passUntil(page, 'vacant room agent left', '!people.has("task:jump-room")', 30);
    await page.pass(0.1);

    await shiftClock(page, 3 * 3600 * 1000);
    await page.pass(0.1);
    await passUntil(page, 'finished task left after 3h jump', '!people.has("task:jump-done")', 30);

    const afterForward = (await page.everyone()).map((p) => p.key).sort();
    assert.deepStrictEqual(afterForward, ['session:jump-si', 'session:jump-sw', 'task:jump-run']);
    assert.strictEqual((await page.view()).rooms.some((room) => room.project === 'vacant'), false);

    await page.run('openCard(people.get("task:jump-run"))');
    const forwardTime = await page.run('[...document.querySelectorAll("#cardFacts dd")].at(-1).textContent.trim()');
    assert.match(forwardTime, /^3:0\d h$/);
    assertCleanDurations(await collectDurationTexts(page), 'after 3h forward');

    const nowMs = await page.run('Date.now()');
    const tRecent = task({ id: 'jump-recent', project: 'alpha', startedAt: new Date(nowMs - 60000).toISOString() });
    const tDone2 = task({ id: 'jump-done-2', project: 'alpha', status: 'completed', startedAt: new Date(nowMs - 120000).toISOString(), finishedAt: new Date(nowMs - 10000).toISOString() });
    await page.state({ tasks: [tRun, tRecent, tDone2], sessions: [sWork, sIdle], approvals: [] });
    await page.pass(1);

    await shiftClock(page, -3600 * 1000);
    await page.state({ tasks: [tRun, tRecent, tDone2], sessions: [sWork, sIdle], approvals: [] });
    await page.pass(1);

    const afterBack = (await page.everyone()).map((p) => p.key).sort();
    assert.deepStrictEqual(afterBack, ['session:jump-si', 'session:jump-sw', 'task:jump-done-2', 'task:jump-recent', 'task:jump-run']);

    await page.run('togglePeople(true)');
    for (const key of afterBack) {
      await page.run(`openCard(people.get(${JSON.stringify(key)}))`);
      assertCleanDurations(await collectDurationTexts(page), `after 1h back (${key})`);
    }
    await page.run('openCard(people.get("task:jump-recent"))');
    const recentTime = await page.run('[...document.querySelectorAll("#cardFacts dd")].at(-1).textContent.trim()');
    assert.strictEqual(recentTime, '0:00');
  });
});

test('frees empty rooms and sends finished people home on time after a 1-hour backward clock jump', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const tTemp = task({ id: 'back-room', project: 'temp-room', startedAt: ago(60) });
    const tDone = task({ id: 'back-done', project: 'shop', startedAt: ago(120) });
    await page.state({ tasks: [tTemp, tDone], sessions: [], approvals: [] });

    await page.state({ tasks: [{ ...tDone, status: 'completed', finishedAt: ago(0) }], sessions: [], approvals: [] });
    await passUntil(page, 'temp-room emptied', '!people.has("task:back-room")', 30);
    await page.pass(0.1);

    await shiftClock(page, -3600 * 1000);
    await page.pass(0.1);

    await shiftClock(page, 4 * 60 * 1000);
    await page.pass(0.1);
    await passUntil(page, 'finished person leaves after 4 minutes', '!people.has("task:back-done")', 30);
    assert.strictEqual((await page.view()).rooms.some((room) => room.project === 'temp-room'), false);
  });
});

test('resets done today when midnight passes while the office is open', { skip: missing, timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const lateMs = await page.run(`(() => {
      const now = new Date();
      const nearMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 0, 0).getTime();
      return nearMidnight - Date.now();
    })()`);
    const beforeMidnight = await shiftClock(page, lateMs);

    const oldDone = [
      task({ id: 'mid-1', status: 'completed', startedAt: new Date(beforeMidnight - 120000).toISOString(), finishedAt: new Date(beforeMidnight - 60000).toISOString() }),
      task({ id: 'mid-2', status: 'completed', startedAt: new Date(beforeMidnight - 90000).toISOString(), finishedAt: new Date(beforeMidnight - 30000).toISOString() })
    ];
    await page.state({ tasks: oldDone, sessions: [], approvals: [] });
    assert.strictEqual(await page.run('doneToday'), 2);
    assert.strictEqual((await hudChips(page)).done, '2 done today');

    const afterMidnight = await shiftClock(page, 2 * 60 * 1000);
    await page.state({ tasks: oldDone, sessions: [], approvals: [] });
    assert.strictEqual(await page.run('doneToday'), 0);
    assert.strictEqual((await hudChips(page)).done, '0 done today');

    const newDayTask = task({ id: 'mid-3', status: 'completed', startedAt: new Date(afterMidnight - 40000).toISOString(), finishedAt: new Date(afterMidnight - 10000).toISOString() });
    await page.state({ tasks: [...oldDone, newDayTask], sessions: [], approvals: [] });
    assert.strictEqual(await page.run('doneToday'), 1);
    assert.strictEqual((await hudChips(page)).done, '1 done today');
  });
});

test('recalculates done today when timezone changes across a day boundary', { skip: missing || cannot('change the time zone'), timeout: 60000 }, async () => {
  await withPage({}, async (page) => {
    const now = Date.now();
    const pp = datePartsInZone(now, 'Asia/Phnom_Penh');
    const ki = datePartsInZone(now, 'Pacific/Kiritimati');

    let boundaryMs;
    let expectedInPhnomPenh;
    let expectedInKiritimati;
    if (pp.key === ki.key) {
      boundaryMs = Date.UTC(pp.year, pp.month - 1, pp.day, 0, 0, 0) - 9 * 3600 * 1000;
      expectedInPhnomPenh = 0;
      expectedInKiritimati = 1;
    } else {
      boundaryMs = Date.UTC(ki.year, ki.month - 1, ki.day, 0, 0, 0) - 16 * 3600 * 1000;
      expectedInPhnomPenh = 1;
      expectedInKiritimati = 0;
    }

    const boundaryTask = task({
      id: 'tz-1',
      status: 'completed',
      startedAt: new Date(boundaryMs - 60000).toISOString(),
      finishedAt: new Date(boundaryMs).toISOString()
    });

    await page.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Phnom_Penh' });
    await page.state({ tasks: [boundaryTask], sessions: [], approvals: [] });
    await page.run('render()');
    assert.strictEqual(await page.run('doneToday'), expectedInPhnomPenh);
    assert.strictEqual((await hudChips(page)).done, `${expectedInPhnomPenh} done today`);

    await page.send('Emulation.setTimezoneOverride', { timezoneId: 'Pacific/Kiritimati' });
    await page.state({ tasks: [boundaryTask], sessions: [], approvals: [] });
    await page.run('render()');
    assert.strictEqual(await page.run('doneToday'), expectedInKiritimati);
    assert.strictEqual((await hudChips(page)).done, `${expectedInKiritimati} done today`);

    await page.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Phnom_Penh' });
    await page.state({ tasks: [boundaryTask], sessions: [], approvals: [] });
    assert.strictEqual(await page.run('doneToday'), expectedInPhnomPenh);
    assert.strictEqual((await hudChips(page)).done, `${expectedInPhnomPenh} done today`);
  });
});

test('keeps people, sprites, rooms, particles, feed rows and DOM nodes bounded across 30 simulated minutes', { skip: missing, timeout: 60000 }, async () => {
  const rand = makeRng(20261231);
  const randInt = (max) => Math.floor(rand() * max);
  const pickOne = (items) => items[randInt(items.length)];

  const projects = ['shop', 'blog', 'docs', 'core', 'mobile', 'infra', 'pay', 'auth'];
  const roles = ['web-engineer', 'api-engineer', 'test-engineer', 'code-reviewer', 'security-auditor'];
  const providers = ['claude', 'codex', 'antigravity', 'shell'];
  const kinds = ['claude', 'codex', 'agy', 'shell'];

  const tasks = [];
  const sessions = [];
  let approvalsList = [];
  let seq = 0;
  const startNow = Date.now();
  const plan = [];

  for (let step = 1; step <= 360; step++) {
    const nowMs = startNow + step * 5000;
    const nowIso = new Date(nowMs).toISOString();
    const roll = rand();

    if (roll < 0.28 && tasks.length < 16) {
      tasks.push({
        id: `m-t-${++seq}`,
        role: pickOne(roles),
        account: `acct-${seq % 4}`,
        provider: pickOne(providers),
        project: pickOne(projects),
        status: 'running',
        startedAt: nowIso,
        finishedAt: null,
        updatedAt: nowIso,
        title: `Task ${seq}`
      });
    } else if (roll < 0.42 && sessions.length < 6) {
      sessions.push({
        id: `m-s-${++seq}`,
        kind: pickOne(kinds),
        account: `acct-${seq % 3}`,
        project: pickOne(projects),
        state: pickOne(['starting', 'working']),
        createdAt: nowIso,
        updatedAt: nowIso,
        title: `Session ${seq}`
      });
    } else if (roll < 0.62 && tasks.length) {
      const running = tasks.filter((item) => item.status === 'running');
      if (running.length) {
        const picked = pickOne(running);
        picked.status = pickOne(['completed', 'completed', 'failed', 'cancelled']);
        picked.finishedAt = nowIso;
        picked.updatedAt = nowIso;
      }
    } else if (roll < 0.78 && tasks.length) {
      const ended = tasks.findIndex((item) => item.status !== 'running');
      if (ended !== -1) tasks.splice(ended, 1);
      else tasks.splice(randInt(tasks.length), 1);
    } else if (roll < 0.90 && sessions.length) {
      const picked = pickOne(sessions);
      picked.state = pickOne(['working', 'blocked', 'idle', 'error', 'done']);
      picked.updatedAt = nowIso;
    } else if (sessions.length > 2) {
      sessions.splice(randInt(sessions.length), 1);
    } else {
      approvalsList = rand() < 0.4 ? [{ id: `m-a-${++seq}`, kind: 'task', risk: 'normal', createdAt: nowIso, title: 'Approve' }] : [];
    }

    if (tasks.length > 14) {
      const idx = tasks.findIndex((item) => item.status !== 'running');
      if (idx !== -1) tasks.splice(idx, 1);
    }

    plan.push({
      step,
      data: {
        tasks: tasks.map((item) => ({ ...item })),
        sessions: sessions.map((item) => ({ ...item })),
        approvals: approvalsList.map((item) => ({ ...item }))
      }
    });
  }

  await withPage({}, async (page) => {
    await page.state({ tasks: [], sessions: [], approvals: [] });
    await page.run('togglePeople(true)');
    await shiftClock(page, 0);

    const summary = await page.run(`(() => {
      const steps = ${JSON.stringify(plan)};
      const sample = () => ({
        people: people.size,
        sprites: sprites.size,
        rooms: rooms.length,
        roomArts: roomArts.size,
        particles: particles.length,
        feedRows: document.querySelectorAll('#feed li').length,
        domNodes: document.querySelectorAll('*').length
      });
      let at10 = null;
      let at30 = null;
      const max = { people: 0, sprites: 0, rooms: 0, particles: 0, feedRows: 0, domNodes: 0 };
      for (const entry of steps) {
        window.__timeOffset += 5000;
        apply(entry.data);
        for (let tick = 0; tick < 25; tick++) update(0.2);
        tidyRooms();
        if (entry.step % 2 === 0 || entry.step === 120 || entry.step === 360) render();
        const cur = sample();
        for (const key of Object.keys(max)) max[key] = Math.max(max[key], cur[key]);
        if (entry.step === 120) at10 = cur;
        if (entry.step === 360) at30 = cur;
      }
      return { at10, at30, max };
    })()`);

    assert.ok(summary.at10 && summary.at30);
    assert.ok(summary.max.people <= 25, `people grew too high: ${JSON.stringify(summary)}`);
    assert.ok(summary.max.rooms <= 16, `rooms grew too high: ${JSON.stringify(summary)}`);
    assert.ok(summary.max.sprites <= 400, `sprites grew too high: ${JSON.stringify(summary)}`);
    assert.ok(summary.max.particles <= 160, `particles grew too high: ${JSON.stringify(summary)}`);
    assert.ok(summary.max.feedRows <= 4, `feed rows exceeded 4: ${JSON.stringify(summary)}`);
    assert.ok(summary.max.domNodes <= 240, `DOM nodes grew too high: ${JSON.stringify(summary)}`);

    assert.ok(summary.at30.people <= summary.at10.people + 15, `minute 30 vs 10 people: ${JSON.stringify(summary)}`);
    assert.ok(summary.at30.sprites <= Math.max(summary.at10.sprites * 2 + 40, 200), `minute 30 vs 10 sprites: ${JSON.stringify(summary)}`);
    assert.ok(summary.at30.rooms <= summary.at10.rooms + 6, `minute 30 vs 10 rooms: ${JSON.stringify(summary)}`);
    assert.ok(summary.at30.roomArts <= summary.at10.roomArts + 6, `minute 30 vs 10 roomArts: ${JSON.stringify(summary)}`);
    assert.ok(summary.at30.particles <= summary.at10.particles + 80, `minute 30 vs 10 particles: ${JSON.stringify(summary)}`);
    assert.ok(summary.at30.feedRows <= 4, `minute 30 feed rows: ${JSON.stringify(summary)}`);
    assert.ok(summary.at30.domNodes <= summary.at10.domNodes + 80, `minute 30 vs 10 DOM nodes: ${JSON.stringify(summary)}`);
    assert.ok((await page.isPainted()) > 0.5);
  });
});
