const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { missing, openOffices, task, session, approval, ago } = require('./office-page');

const options = { skip: missing, timeout: 60000 };
let offices;

before(async () => {
  if (!missing) offices = await openOffices();
});

after(async () => {
  if (offices) await offices.close();
});

async function withPage(run, size) {
  const page = await offices.open(size);
  try {
    await run(page);
    assert.deepStrictEqual(page.errors, []);
  } finally {
    await page.close();
  }
}

const news = (page) => page.run(`[...document.querySelectorAll('#feed li')].map((item) => item.textContent.trim())`);
const state = (tasks, sessions = [], approvals = []) => ({ tasks, sessions, approvals });
const watchBubbles = (page) => page.run(`(() => { window.bubbles = []; const draw = bubble; bubble = (x, y, text, loud) => { window.bubbles.push({ x, y, text }); draw(x, y, text, loud); }; })()`);
const drawn = (page) => page.run('(() => { window.bubbles = []; render(); return window.bubbles; })()');

test('the bubble of somebody who asks for help leaves the screen together with the person', options, async () => {
  await withPage(async (page) => {
    await page.state(state(['one', 'two', 'three', 'four', 'five', 'six'].map((project) => task({ project })), [session({ id: 'top', project: 'seven', state: 'blocked' })]));
    await page.pass(20);
    await watchBubbles(page);
    const asking = async () => (await drawn(page)).filter(({ text }) => text === 'I need you!');
    await page.run(`(() => { zoom(1); zoom(1); zoom(1); cam.free = true; const person = people.get('session:top'); setCam(person.x, person.y); })()`);
    assert.strictEqual((await asking()).length, 1);
    await page.run(`setCam(cam.x, floorY(0))`);
    assert.deepStrictEqual(await asking(), []);
    await page.run(`(() => { const person = people.get('session:top'); setCam(person.x + scene.width, person.y); })()`);
    assert.deepStrictEqual(await asking(), []);
  });
});

test('the pointer of a bubble always stays at the bubble', options, async () => {
  await withPage(async (page) => {
    const gaps = await page.run(`(() => {
      const gaps = [];
      let box = null;
      const boxOf = round;
      round = (x, y, w, h, r, color) => { box = { left: x, right: x + w }; boxOf(x, y, w, h, r, color); };
      const lineTo = screen.lineTo.bind(screen);
      let points = [];
      screen.lineTo = (x, y) => { points.push(x); lineTo(x, y); };
      for (const x of [-40, 0, 6, stage.width / 2, stage.width - 6, stage.width, stage.width + 40]) { points = []; bubble(x, 300, 'I need you!', true); gaps.push(Math.max(box.left - Math.min(...points), Math.max(...points) - box.right)); }
      delete screen.lineTo;
      return gaps;
    })()`);
    assert.ok(gaps.every((gap) => gap <= 0), JSON.stringify(gaps));
  });
});

test('a quick change of mind is seen at once: nobody cheers or cries about something that is over', options, async () => {
  await withPage(async (page) => {
    const start = ['stop', 'again', 'retry', 'gone'].map((id) => task({ id, project: id }));
    await page.state(state(start));
    await page.pass(20);
    const [stop, again, retry, gone] = start;
    const ended = { finishedAt: ago(0) };
    await page.state(state([{ ...stop, status: 'completed', ...ended }, { ...again, status: 'completed', ...ended }, { ...retry, status: 'failed', ...ended }, { ...gone, status: 'completed', ...ended }]));
    assert.deepStrictEqual(await page.run(`['stop', 'again', 'retry', 'gone'].map((id) => people.get('task:' + id).mood)`), ['cheer', 'cheer', 'sad', 'cheer']);
    await page.state(state([{ ...stop, status: 'cancelled', ...ended }, again, retry]));
    assert.deepStrictEqual(await page.run(`['stop', 'again', 'retry', 'gone'].map((id) => { const { mood, moodLeft } = people.get('task:' + id); return [mood, moodLeft]; })`), Array(4).fill(['', 0]));
    await page.pass(0.4);
    assert.deepStrictEqual(await page.run(`['stop', 'gone'].map((id) => people.get('task:' + id).walking)`), [true, true]);
  });
});

test('the open card shows new data at once', options, async () => {
  await withPage(async (page) => {
    const old = task({ id: 'card', title: 'Old title', project: 'shop' });
    await page.state(state([old]));
    const card = await page.run(`(() => {
      openCard(people.get('task:card'));
      apply({ tasks: [${JSON.stringify({ ...old, title: 'New title', project: 'billing', account: 'personal' })}], sessions: [], approvals: [] });
      return [document.getElementById('cardTitle').textContent, document.getElementById('cardFacts').textContent];
    })()`);
    assert.strictEqual(card[0], 'New title');
    assert.match(card[1], /billing.*personal/);
  });
});

test('work that ended a while ago is not celebrated again', options, async () => {
  await withPage(async (page) => {
    await page.state(state([]));
    await page.state(state([task({ id: 'old', status: 'completed', startedAt: ago(300), finishedAt: ago(100) })]));
    assert.deepStrictEqual(await news(page), []);
    assert.deepStrictEqual(await page.run(`[particles.length, people.get('task:old').mood, people.get('task:old').status]`), [0, '', 'done']);
  });
});

test('with less motion nothing moves by itself, and what flew before is gone at once', options, async () => {
  await withPage(async (page) => {
    const data = state(['a', 'b', 'c', 'd', 'e', 'f'].map((project) => task({ project })), [session({ state: 'idle' })], [approval()]);
    await page.state(data);
    await page.pass(10);
    await page.run(`party({ x: 40, y: 0 })`);
    assert.ok((await page.run('particles.length')) > 10);
    await page.state(data, { reducedMotion: true });
    assert.strictEqual(await page.run('particles.length'), 0);
    const result = await page.run(`(() => {
      const picture = () => { render(); return stage.toDataURL(); };
      const hour = hourNow();
      const time = Date.now();
      hourNow = () => hour;
      Date.now = () => time;
      const speechOf = speech;
      speech = () => null;
      machine.steam = 5;
      touchThing({ x: cat.x, y: 0 });
      const first = picture();
      const same = [];
      for (let i = 0; i < 40; i++) { update(0.17); same.push(picture() === first); }
      speech = speechOf;
      return { still: same.every(Boolean), particles: particles.length, hop: cat.hop };
    })()`);
    assert.deepStrictEqual(result, { still: true, particles: 0, hop: 0 });
  });
});

test('drawing alone makes no steam, and steam does not depend on how often the picture is drawn', options, async () => {
  await withPage(async (page) => {
    await page.state(state(Array.from({ length: 40 }, (_, i) => task({ project: `p${i % 12}` }))));
    await page.pass(20);
    assert.strictEqual(await page.run(`(() => { update(0.001); render(); passedTime = 0; particles.length = 0; for (let i = 0; i < 200; i++) render(); return particles.length; })()`), 0);
  });
});

test('the closed people list forgets people who left', options, async () => {
  await withPage(async (page) => {
    await page.state(state(Array.from({ length: 12 }, () => task())));
    await page.run('togglePeople(true); togglePeople(false)');
    await page.state(state([]));
    await page.until('an empty office', `(update(0.1), tidyRooms(), people.size === 0)`, 30000);
    assert.deepStrictEqual(await page.run(`[listRows.size, document.querySelectorAll('#listItems li').length]`), [0, 0]);
  });
});

test('a role without letters still gets a readable name', options, async () => {
  await withPage(async (page) => {
    await page.state(state(['---', '   ', '_', '', null].map((role, i) => task({ id: `r${i}`, role }))));
    assert.deepStrictEqual(await page.run(`[...people.values()].map(({ name }) => name)`), Array(5).fill('Agent'));
  });
});

test('stopping the demo removes its news, and many messages keep no timers for removed ones', options, async () => {
  await withPage(async (page) => {
    await page.state(state([task({ id: 'real' })]));
    await page.run(`setDemo(true); tell('Somebody in the demo', 'work')`);
    await page.run('setDemo(false)');
    assert.deepStrictEqual(await news(page), []);
    assert.deepStrictEqual(await page.run('[...people.keys()]'), ['task:real']);
    await page.run(`for (let i = 0; i < 30; i++) tell('News ' + i, 'work')`);
    assert.deepStrictEqual(await news(page), ['News 26', 'News 27', 'News 28', 'News 29']);
    assert.strictEqual(await page.run('newsTimers.size'), 4);
  });
});

test('floors that are gone keep no light switches', options, async () => {
  await withPage(async (page) => {
    await page.state(state(Array.from({ length: 8 }, (_, i) => task({ project: `p${i}` }))));
    await page.run('render()');
    const before = await page.run('switches.size');
    await page.state(state([]));
    await page.run(`(() => { const now = Date.now.bind(Date); let ahead = 0; Date.now = () => now() + ahead; for (let i = 0; i < 400; i++) { ahead += 1000; update(0.1); if (i % 10 === 0) tidyRooms(); } render(); })()`);
    const [switches, places] = await page.run('[switches.size, floorCount() * cols]');
    assert.ok(before > switches && switches <= places, `${before} -> ${switches}, ${places} places`);
  });
});

test('counters that change together never cover each other, on wide and narrow screens', options, async () => {
  for (const size of [{ width: 1280, height: 820 }, { width: 390, height: 780, touch: true }]) {
    await withPage(async (page) => {
      await page.state(state([]));
      const covered = await page.run(`(async () => {
        apply(${JSON.stringify(state([task(), task(), task({ status: 'completed', finishedAt: ago(1) })], [session({ state: 'blocked' }), session({ state: 'idle' })], [approval()]))});
        const seen = [];
        let moving = 0;
        for (let i = 0; i < 30; i++) {
          await new Promise(requestAnimationFrame);
          const chips = [...document.querySelectorAll('.chip')].filter((chip) => chip.offsetWidth).map((chip) => chip.getBoundingClientRect());
          moving += document.getAnimations().length;
          for (const [at, one] of chips.entries()) for (const other of chips.slice(at + 1)) if (one.left < other.right && other.left < one.right && one.top < other.bottom && other.top < one.bottom) seen.push([one.right, other.left]);
        }
        return { seen, moving: moving > 0 };
      })()`);
      assert.deepStrictEqual(covered, { seen: [], moving: true });
    }, size);
  }
});

test('less motion in the panel also stops the counters, the card, the list and the news', options, async () => {
  await withPage(async (page) => {
    await page.state(state([task({ id: 'one' })]), { reducedMotion: true });
    const running = await page.run(`(async () => {
      apply(${JSON.stringify(state([task({ id: 'one', status: 'failed', finishedAt: ago(1) }), task()], [session({ state: 'blocked' })]))});
      openCard([...people.values()][0]);
      togglePeople(true);
      await new Promise(requestAnimationFrame);
      return document.getAnimations().length;
    })()`);
    assert.strictEqual(running, 0);
    await page.state(state([task({ id: 'one' })]), { reducedMotion: false });
    assert.strictEqual(await page.run(`document.documentElement.hasAttribute('data-still')`), false);
  });
});

test('a session that ends is told once, a cleared task list is not news', options, async () => {
  await withPage(async (page) => {
    const terminal = session({ id: 'end', kind: 'shell', project: 'shop' });
    await page.state(state([task({ id: 'old', status: 'completed', finishedAt: ago(5) })], [terminal]));
    await page.state(state([], []));
    await page.state(state([], []));
    assert.deepStrictEqual(await news(page), ['Shell session ended in shop']);
    await page.until('an empty office', '(update(0.1), tidyRooms(), people.size === 0)', 30000);
    assert.deepStrictEqual(await news(page), ['Shell session ended in shop']);
  });
});

test('a repeated task id is one person', options, async () => {
  await withPage(async (page) => {
    await page.state(state([task({ id: 'same', title: 'First' }), task({ id: 'same', title: 'Second' })]));
    assert.deepStrictEqual((await page.everyone()).map(({ key }) => key), ['task:same']);
  });
});

test('a task that finished yesterday does not count for today', options, async () => {
  await withPage(async (page) => {
    const noon = new Date();
    noon.setDate(noon.getDate() - 1);
    noon.setHours(12, 0, 0, 0);
    await page.state(state([task({ status: 'completed', startedAt: noon.toISOString(), finishedAt: noon.toISOString() })]));
    assert.strictEqual(await page.run(`document.querySelector('.chip[data-name="done"]').textContent`), '0 done today');
  });
});

test('ten thousand different names do not fill the memory', options, async () => {
  await withPage(async (page) => {
    assert.ok((await page.run(`(() => { for (let i = 0; i < 10000; i++) fitText('name-' + i, 80); return fitCache.size; })()`)) <= 2000);
  });
});
