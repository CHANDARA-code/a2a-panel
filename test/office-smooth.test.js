const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { cannot, missing, openOffices, task, ago } = require('./office-page');

let office;

before(async () => {
  if (!missing) office = await openOffices();
});

after(async () => {
  if (office) await office.close();
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const makeLongText = (prefix, targetLength, denseEmoji = false) => {
  const chunk = denseEmoji ? '🚀🎉🔥💻🌟🎯🧩' : 'គម្រោង🚀🎉🔥💻✨-';
  let text = prefix;
  while (text.length < targetLength) text += chunk;
  return text;
};

test('resizing the window in small steps never shows a blank canvas', { skip: missing, timeout: 60000 }, async () => {
  const page = await office.open({ width: 1280, height: 820 });
  try {
    const data = {
      tasks: [
        task({ id: 'r1', project: 'alpha', role: 'web-engineer' }),
        task({ id: 'r2', project: 'beta', role: 'api-engineer' })
      ],
      sessions: [],
      approvals: []
    };
    await page.state(data, { reducedMotion: false });
    await page.until('painted canvas', '(() => { const d = screen.getImageData(Math.floor(stage.width / 2), Math.floor(stage.height / 2), 1, 1).data; return d[3] > 0; })()');

    const measureSteps = (startWidth, delta) => page.run(`new Promise((resolve) => {
      let measuring = false;
      let checks = 0;
      let blanks = 0;
      const observer = new ResizeObserver(() => {
        if (!measuring) return;
        checks += 1;
        if (stage.width <= 0 || stage.height <= 0) {
          blanks += 1;
          return;
        }
        const alpha = screen.getImageData(Math.floor(stage.width / 2), Math.floor(stage.height / 2), 1, 1).data[3];
        if (alpha === 0) blanks += 1;
      });
      observer.observe(stage);
      let step = 0;
      requestAnimationFrame(() => {
        measuring = true;
        function next() {
          if (step >= 40) {
            requestAnimationFrame(() => {
              observer.disconnect();
              stage.style.width = '';
              resolve({ checks, blanks });
            });
            return;
          }
          stage.style.width = (${startWidth} + step * ${delta}) + 'px';
          step += 1;
          requestAnimationFrame(next);
        }
        requestAnimationFrame(next);
      });
    })`);

    const normal = await measureSteps(820, 6);
    assert.ok(normal.checks >= 35, `expected at least 35 resize observations, got ${normal.checks}`);
    assert.strictEqual(normal.blanks, 0, `expected 0 blank frames during resize, got ${normal.blanks} of ${normal.checks}`);

    await page.state(data, { reducedMotion: true });
    await page.until('painted canvas in reduced motion', '(() => { const d = screen.getImageData(Math.floor(stage.width / 2), Math.floor(stage.height / 2), 1, 1).data; return d[3] > 0; })()');

    const reduced = await measureSteps(1060, -6);
    assert.ok(reduced.checks >= 35, `expected at least 35 resize observations in reduced motion, got ${reduced.checks}`);
    assert.strictEqual(reduced.blanks, 0, `expected 0 blank frames during reduced-motion resize, got ${reduced.blanks} of ${reduced.checks}`);
    assert.deepStrictEqual(page.errors, []);
  } finally {
    await page.close();
  }
});

test('zoom, fit, demo and adding a room paint on the very next animation frame', { skip: missing, timeout: 60000 }, async () => {
  const page = await office.open({ width: 1280, height: 820 });
  try {
    const checkAction = (name, actionBody) => page.run(`new Promise((resolve) => {
      const start = lastFrame;
      function waitSync() {
        if (lastFrame !== start) {
          const beforeScale = scale;
          const beforeFloors = floorCount();
          ${actionBody}
          requestAnimationFrame(() => {
            const { data } = screen.getImageData(0, 0, stage.width, stage.height);
            let painted = 0;
            const total = Math.floor(data.length / (4 * 97));
            for (let at = 3; at < data.length; at += 4 * 97) if (data[at]) painted += 1;
            resolve({ name: ${JSON.stringify(name)}, ratio: total ? painted / total : 0, beforeScale, afterScale: scale, beforeFloors, afterFloors: floorCount() });
          });
          return;
        }
        requestAnimationFrame(waitSync);
      }
      requestAnimationFrame(waitSync);
    })`);

    const checkRoomAdd = (nextData, reducedMotion) => page.run(`new Promise((resolve) => {
      const start = lastFrame;
      function waitSync() {
        if (lastFrame !== start) {
          const beforeFloors = floorCount();
          const onMessage = (event) => {
            if (event.data?.type !== 'state') return;
            removeEventListener('message', onMessage);
            requestAnimationFrame(() => {
              const { data } = screen.getImageData(0, 0, stage.width, stage.height);
              let painted = 0;
              const total = Math.floor(data.length / (4 * 97));
              for (let at = 3; at < data.length; at += 4 * 97) if (data[at]) painted += 1;
              resolve({ ratio: total ? painted / total : 0, beforeFloors, afterFloors: floorCount() });
            });
          };
          addEventListener('message', onMessage);
          postMessage(${JSON.stringify({ a2a: 1, type: 'state', theme: 'dark', reducedMotion, data: nextData })}, '*');
          return;
        }
        requestAnimationFrame(waitSync);
      }
      requestAnimationFrame(waitSync);
    })`);

    for (const reducedMotion of [false, true]) {
      const baseData = {
        tasks: [
          task({ id: `f1-${reducedMotion}`, project: `p-a-${reducedMotion}` }),
          task({ id: `f2-${reducedMotion}`, project: `p-b-${reducedMotion}` })
        ],
        sessions: [],
        approvals: []
      };
      await page.state(baseData, { reducedMotion });

      const results = [];
      for (const [label, body] of [
        ['zoom in', 'document.getElementById("in").click();'],
        ['zoom out', 'document.getElementById("out").click();'],
        ['fit', 'document.getElementById("fit").click();'],
        ['demo on', 'document.getElementById("demo").click();'],
        ['demo off', 'document.getElementById("demo").click();']
      ]) {
        results.push(await checkAction(label, body));
      }

      for (const result of results) {
        assert.ok(result.ratio > 0.5, `${result.name} (reducedMotion=${reducedMotion}) left canvas blank on next frame (painted=${result.ratio.toFixed(3)})`);
      }

      const growData = {
        tasks: [
          ...baseData.tasks,
          task({ id: `f3-${reducedMotion}`, project: `p-c-${reducedMotion}` }),
          task({ id: `f4-${reducedMotion}`, project: `p-d-${reducedMotion}` }),
          task({ id: `f5-${reducedMotion}`, project: `p-e-${reducedMotion}` }),
          task({ id: `f6-${reducedMotion}`, project: `p-f-${reducedMotion}` })
        ],
        sessions: [],
        approvals: []
      };
      const grown = await checkRoomAdd(growData, reducedMotion);
      assert.ok(grown.afterFloors > grown.beforeFloors, `expected floor count to increase (${grown.beforeFloors} -> ${grown.afterFloors})`);
      assert.ok(grown.ratio > 0.5, `adding a room (reducedMotion=${reducedMotion}) left canvas blank on next frame (painted=${grown.ratio.toFixed(3)})`);
    }

    assert.deepStrictEqual(page.errors, []);
  } finally {
    await page.close();
  }
});

test('dragging the view draws every animation frame while resting draws at most 30 per second', { skip: missing, timeout: 60000 }, async () => {
  const page = await office.open({ width: 1280, height: 820 });
  try {
    await page.state({
      tasks: [
        task({ id: 'd1', project: 'alpha' }),
        task({ id: 'd2', project: 'alpha' }),
        task({ id: 'd3', project: 'beta' }),
        task({ id: 'd4', project: 'gamma' })
      ],
      sessions: [],
      approvals: []
    });
    await page.run(`(() => {
      document.getElementById('in').click();
      document.getElementById('in').click();
      window.__drawState = { draws: 0, drewInRaf: false };
      const orig = screen.drawImage.bind(screen);
      screen.drawImage = function(...args) {
        window.__drawState.draws += 1;
        window.__drawState.drewInRaf = true;
        return orig(...args);
      };
    })()`);

    await page.mouse('mousePressed', 100, 100);
    await page.mouse('mouseMoved', 120, 100, { buttons: 1 });
    await sleep(40);

    await page.run(`(() => {
      window.__dragProbe = { active: true, rafs: 0, drawnRafs: 0, from: cam.x };
      window.__drawState.drewInRaf = false;
      function tick() {
        const p = window.__dragProbe;
        if (!p.active) return;
        p.rafs += 1;
        if (window.__drawState.drewInRaf) p.drawnRafs += 1;
        window.__drawState.drewInRaf = false;
        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    })()`);

    for (let i = 1; i <= 36 || await page.run('window.__dragProbe.rafs < 20'); i++) {
      await page.mouse('mouseMoved', 120 + (i % 200) * 3, 100 + (i % 3), { buttons: 1 });
      await sleep(10);
    }

    const dragResult = await page.run(`(() => {
      window.__dragProbe.active = false;
      return { ...window.__dragProbe, moved: cam.x !== window.__dragProbe.from };
    })()`);
    await page.mouse('mouseReleased', 228, 100);

    assert.strictEqual(dragResult.moved, true);
    assert.ok(dragResult.drawnRafs >= dragResult.rafs - 1, `expected a picture on every animation frame while dragging, got ${dragResult.drawnRafs} of ${dragResult.rafs}`);

    await sleep(150);
    const restResult = await page.run(`new Promise((resolve) => {
      const start = performance.now();
      const startDraws = window.__drawState.draws;
      setTimeout(() => {
        const elapsedMs = performance.now() - start;
        resolve({ draws: window.__drawState.draws - startDraws, elapsedMs });
      }, 1200);
    })`);
    const restFps = restResult.draws / (restResult.elapsedMs / 1000);
    assert.ok(restResult.draws >= 3, `expected animation to continue at rest, got ${restResult.draws} draws`);
    assert.ok(restFps <= 34, `expected at most ~30 draws per second at rest, got ${restFps.toFixed(1)}`);
    assert.deepStrictEqual(page.errors, []);
  } finally {
    await page.close();
  }
});

test('camera moves to its goal at the same speed at 60 and 30 updates per second', { skip: missing, timeout: 60000 }, async () => {
  const page = await office.open({ width: 1280, height: 820 });
  try {
    await page.state({
      tasks: [task({ id: 'c1', project: 'alpha' }), task({ id: 'c2', project: 'beta' })],
      sessions: [],
      approvals: []
    }, { reducedMotion: false });

    const result = await page.run(`(() => {
      cam.free = false;
      cam.toX = 260;
      cam.toY = -120;
      cam.x = 60;
      cam.y = 0;
      update(1 / 30);
      const once = { x: cam.x, y: cam.y };
      cam.x = 60;
      cam.y = 0;
      update(1 / 60);
      update(1 / 60);
      const twice = { x: cam.x, y: cam.y };
      return { once, twice };
    })()`);

    assert.ok(Math.abs(result.once.x - 60) > 1, `expected camera X to move, got ${result.once.x}`);
    assert.ok(Math.abs(result.once.y) > 1, `expected camera Y to move, got ${result.once.y}`);
    assert.ok(
      Math.abs(result.once.x - result.twice.x) < 0.25,
      `camera X differed between 1x(1/30) (${result.once.x.toFixed(3)}) and 2x(1/60) (${result.twice.x.toFixed(3)})`
    );
    assert.ok(
      Math.abs(result.once.y - result.twice.y) < 0.25,
      `camera Y differed between 1x(1/30) (${result.once.y.toFixed(3)}) and 2x(1/60) (${result.twice.y.toFixed(3)})`
    );
    assert.deepStrictEqual(page.errors, []);
  } finally {
    await page.close();
  }
});

test('nobody jumps while twenty people join, finish and get cancelled over a minute', { skip: missing, timeout: 60000 }, async () => {
  const page = await office.open({ width: 1280, height: 820 });
  try {
    const initialTasks = Array.from({ length: 6 }, (_, i) => task({
      id: `j${i + 1}`,
      project: `proj-${i % 3}`,
      role: `engineer-${i + 1}`,
      status: 'running'
    }));
    await page.state({ tasks: initialTasks, sessions: [], approvals: [] }, { reducedMotion: false });

    const allTasks = Array.from({ length: 20 }, (_, i) => task({
      id: `j${i + 1}`,
      project: `proj-${i % 6}`,
      role: `engineer-${i + 1}`,
      status: 'running'
    }));

    const result = await page.run(`(() => {
      const pool = ${JSON.stringify(allTasks)};
      let active = pool.slice(0, 6).map((item) => ({ ...item }));
      const events = {
        40: () => {
          active = active.concat(pool.slice(6, 11).map((item) => ({ ...item })));
        },
        240: () => {
          const now = new Date().toISOString();
          for (const item of active) {
            if (item.id === 'j1' || item.id === 'j2' || item.id === 'j3') { item.status = 'completed'; item.finishedAt = now; }
            if (item.id === 'j4' || item.id === 'j5') { item.status = 'cancelled'; item.finishedAt = now; }
          }
          active = active.concat(pool.slice(11, 16).map((item) => ({ ...item })));
        },
        500: () => {
          const now = new Date().toISOString();
          for (const item of active) {
            if (item.id === 'j6' || item.id === 'j7' || item.id === 'j8' || item.id === 'j9') { item.status = 'completed'; item.finishedAt = now; }
            if (item.id === 'j10' || item.id === 'j11' || item.id === 'j12') { item.status = 'cancelled'; item.finishedAt = now; }
          }
          active = active.concat(pool.slice(16, 20).map((item) => ({ ...item })));
        },
        800: () => {
          const now = new Date().toISOString();
          for (const item of active) {
            if (item.id === 'j13' || item.id === 'j14' || item.id === 'j15') { item.status = 'completed'; item.finishedAt = now; }
            if (item.id === 'j16' || item.id === 'j17' || item.id === 'j18') { item.status = 'cancelled'; item.finishedAt = now; }
          }
        },
        1000: () => {
          const now = new Date().toISOString();
          for (const item of active) {
            if (item.id === 'j19') { item.status = 'completed'; item.finishedAt = now; }
            if (item.id === 'j20') { item.status = 'cancelled'; item.finishedAt = now; }
          }
        }
      };
      const violations = [];
      let walkSteps = 0;
      let liftSteps = 0;
      for (let step = 0; step < 1200; step++) {
        if (events[step]) {
          events[step]();
          apply({ tasks: active, sessions: [], approvals: [] });
        }
        const before = new Map();
        for (const p of people.values()) {
          before.set(p.key, { x: p.x, y: p.y, floor: p.floor, walking: p.walking, riding: p.riding, waiting: p.waiting, held: p.held, falling: p.falling });
        }
        update(0.05);
        for (const p of people.values()) {
          const b = before.get(p.key);
          if (!b || b.held || p.held || b.falling || p.falling) continue;
          const dist = Math.hypot(p.x - b.x, p.y - b.y);
          const liftMove = b.riding || p.riding;
          if (b.walking || p.walking) walkSteps += 1;
          if (liftMove) liftSteps += 1;
          const limit = liftMove ? 30 : 5;
          if (dist > limit) {
            violations.push({ step, key: p.key, dist, limit, before: b, after: { x: p.x, y: p.y, floor: p.floor, walking: p.walking, riding: p.riding, waiting: p.waiting } });
          }
        }
        if (step % 20 === 19) tidyRooms();
      }
      return { walkSteps, liftSteps, violations: violations.slice(0, 5), totalViolations: violations.length };
    })()`);

    assert.ok(result.walkSteps > 100, `expected people to walk during simulation, got ${result.walkSteps} walk steps`);
    assert.ok(result.liftSteps > 20, `expected people to ride the lift during simulation, got ${result.liftSteps} lift steps`);
    assert.strictEqual(
      result.totalViolations,
      0,
      `found ${result.totalViolations} jump(s): ${JSON.stringify(result.violations)}`
    );
    assert.deepStrictEqual(page.errors, []);
  } finally {
    await page.close();
  }
});

test('returning after a ten minute hidden tab settles everyone with no pile of particles or messages', { skip: missing, timeout: 60000 }, async () => {
  const page = await office.open({ width: 1280, height: 820 });
  try {
    const first = Array.from({ length: 10 }, (_, i) => task({
      id: `h${i + 1}`,
      project: `proj-${i % 4}`,
      role: `agent-${i + 1}`,
      status: 'running'
    }));
    await page.state({ tasks: first, sessions: [], approvals: [] }, { reducedMotion: false });

    const second = [
      ...first.slice(0, 6).map((item) => ({ ...item, status: 'completed', finishedAt: ago(1) })),
      ...first.slice(6, 8).map((item) => ({ ...item, status: 'cancelled', finishedAt: ago(1) })),
      ...first.slice(8, 10),
      ...Array.from({ length: 6 }, (_, i) => task({
        id: `hnew-${i + 1}`,
        project: `proj-${i % 5}`,
        role: `new-agent-${i + 1}`,
        status: 'running'
      }))
    ];
    await page.state({ tasks: second, sessions: [], approvals: [] }, { reducedMotion: false });

    const beforeJump = await page.run(`({
      unsettled: [...people.values()].filter((p) => !p.settled).length,
      particles: particles.length
    })`);
    assert.ok(beforeJump.unsettled > 0, 'expected unsettled people before the 10-minute jump');
    assert.ok(beforeJump.particles > 100, `expected confetti particles before the jump, got ${beforeJump.particles}`);

    const afterJump = await page.run(`new Promise((resolve) => {
      const targetLast = lastFrame - 10 * 60 * 1000;
      lastFrame = targetLast;
      function waitTick() {
        if (lastFrame !== targetLast) {
          const away = [...people.values()]
            .filter((p) => !p.held)
            .filter((p) => !p.settled || Math.abs(p.x - p.goal.x) > 1 || p.floor !== p.goal.floor)
            .map((p) => ({ key: p.key, x: p.x, floor: p.floor, goal: p.goal, settled: p.settled }));
          resolve({
            away,
            particles: particles.length,
            feedCount: document.querySelectorAll('#feed li').length
          });
          return;
        }
        requestAnimationFrame(waitTick);
      }
      requestAnimationFrame(waitTick);
    })`);

    assert.deepStrictEqual(afterJump.away, [], `expected everyone at their goal immediately after 10-minute jump`);
    assert.ok(afterJump.particles <= 20, `expected particles cleared after 10-minute jump, got ${afterJump.particles}`);
    assert.ok(afterJump.feedCount <= 4, `expected at most 4 feed messages, got ${afterJump.feedCount}`);
    assert.deepStrictEqual(page.errors, []);
  } finally {
    await page.close();
  }
});

test('three hundred tasks across sixty projects leave caches, collections and DOM back near the start', { skip: missing, timeout: 60000 }, async () => {
  const page = await office.open({ width: 1280, height: 820 });
  try {
    await page.state({ tasks: [], sessions: [], approvals: [] }, { reducedMotion: false });
    const base = await page.run(`(() => {
      update(0.05);
      render();
      return {
        sprites: sprites.size,
        roomArts: roomArts.size,
        particles: particles.length,
        people: people.size,
        rooms: rooms.length,
        dom: document.querySelectorAll('*').length
      };
    })()`);

    const summary = await page.run(`(() => {
      let peakSprites = 0;
      let peakRoomArts = 0;
      let taskIndex = 0;
      for (let p = 0; p < 60; p++) {
        const batch = [];
        for (let k = 0; k < 5; k++) {
          taskIndex += 1;
          batch.push({
            id: 'mem-' + taskIndex,
            role: 'specialist-' + taskIndex,
            account: 'acct-' + (taskIndex % 25),
            provider: ['claude', 'codex', 'antigravity', 'shell'][taskIndex % 4],
            project: 'project-' + p,
            status: 'running',
            startedAt: new Date(Date.now() - 60000).toISOString(),
            finishedAt: null,
            updatedAt: new Date().toISOString(),
            title: 'Task ' + taskIndex
          });
        }
        apply({ tasks: batch, sessions: [], approvals: [] });
        for (const person of people.values()) settle(person);
        update(0.05);
        render();
        peakSprites = Math.max(peakSprites, sprites.size);
        peakRoomArts = Math.max(peakRoomArts, roomArts.size);
        apply({ tasks: [], sessions: [], approvals: [] });
        for (let step = 0; step < 300 && people.size > 0; step++) update(0.05);
        for (const room of rooms) room.emptySince = Date.now() - TO_LET_MS - 1000;
        tidyRooms();
      }
      for (let step = 0; step < 80; step++) update(0.05);
      for (const room of rooms) room.emptySince = Date.now() - TO_LET_MS - 1000;
      tidyRooms();
      render();
      return {
        peakSprites,
        peakRoomArts,
        after: {
          sprites: sprites.size,
          roomArts: roomArts.size,
          particles: particles.length,
          people: people.size,
          rooms: rooms.length,
          dom: document.querySelectorAll('*').length
        }
      };
    })()`);

    assert.strictEqual(summary.after.people, 0, `expected 0 people left, got ${summary.after.people}`);
    assert.strictEqual(summary.after.rooms, 0, `expected 0 rooms left, got ${summary.after.rooms}`);
    assert.ok(summary.after.particles <= 5, `expected particles near 0, got ${summary.after.particles}`);
    assert.ok(
      summary.after.roomArts <= base.roomArts + 6,
      `expected roomArts back near start (${base.roomArts}), got ${summary.after.roomArts} (peak ${summary.peakRoomArts})`
    );
    assert.ok(
      summary.after.sprites <= base.sprites + 20,
      `expected sprites back near start (${base.sprites}), got ${summary.after.sprites} (peak ${summary.peakSprites})`
    );
    assert.ok(
      summary.after.dom <= base.dom + 10,
      `expected DOM nodes back near start (${base.dom}), got ${summary.after.dom}`
    );
    assert.deepStrictEqual(page.errors, []);
  } finally {
    await page.close();
  }
});

test('long folder names, Khmer and emoji reuse text measurements and never draw half an emoji', { skip: missing, timeout: 60000 }, async () => {
  const page = await office.open({ width: 1280, height: 820 });
  try {
    const tasks = Array.from({ length: 100 }, (_, i) => {
      const projectIndex = Math.floor(i / 4);
      const dense = projectIndex % 2 === 0;
      const boundaryTitle = i < 16 ? `${'w'.repeat(14 + i)}🚀W` : makeLongText(`ការងារ-${i}-`, 160, i % 2 === 0);
      return task({
        id: `u${i}`,
        project: makeLongText(`គម្រោង-${projectIndex}-`, 250, dense),
        role: makeLongText(`វិស្វករ-${i}-`, 48, i % 2 === 0),
        title: boundaryTitle,
        status: 'running'
      });
    });
    await page.state({ tasks, sessions: [], approvals: [] }, { reducedMotion: false });

    const result = await page.run(`(() => {
      const hasLoneSurrogate = (text) => {
        for (let i = 0; i < text.length; i++) {
          const code = text.charCodeAt(i);
          if (code >= 0xd800 && code <= 0xdbff) {
            const next = text.charCodeAt(i + 1);
            if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
            i += 1;
          } else if (code >= 0xdc00 && code <= 0xdfff) {
            return true;
          }
        }
        return false;
      };
      let spoken = 0;
      for (const person of people.values()) {
        if (spoken < 24) {
          person.say = person.title;
          person.sayUntil = clock + 20;
          spoken += 1;
        }
      }
      update(0.05);
      render();

      let measureCalls = 0;
      let fillCalls = 0;
      const broken = [];
      const origMeasure = screen.measureText.bind(screen);
      const origFill = screen.fillText.bind(screen);
      screen.measureText = function(text) {
        measureCalls += 1;
        return origMeasure(text);
      };
      screen.fillText = function(text, ...rest) {
        fillCalls += 1;
        const str = String(text);
        if (hasLoneSurrogate(str)) broken.push(str);
        return origFill(text, ...rest);
      };
      try {
        render();
      } finally {
        screen.measureText = origMeasure;
        screen.fillText = origFill;
      }
      return { measureCalls, fillCalls, brokenCount: broken.length, sampleBroken: broken.slice(0, 3) };
    })()`);

    assert.ok(result.fillCalls >= 10, `expected visible labels to be drawn, got ${result.fillCalls} fillText calls`);
    assert.strictEqual(
      result.brokenCount,
      0,
      `found ${result.brokenCount} text string(s) with lone surrogates passed to fillText`
    );
    assert.ok(
      result.measureCalls <= result.fillCalls * 3,
      `expected at most 3 measureText calls per drawn label after warm-up, got ${result.measureCalls} for ${result.fillCalls} labels`
    );
    assert.deepStrictEqual(page.errors, []);
  } finally {
    await page.close();
  }
});

test('two hundred people keep updates and pictures fast and still react to clicks', { skip: missing, timeout: 60000 }, async () => {
  const page = await office.open({ width: 1280, height: 820 });
  try {
    const tasks = Array.from({ length: 200 }, (_, i) => task({
      id: `big-${i}`,
      project: `proj-${Math.floor(i / 4)}`,
      role: `engineer-${i % 15}`,
      account: `acct-${i % 6}`,
      title: `Work item ${i}`
    }));
    await page.state({ tasks, sessions: [], approvals: [] }, { reducedMotion: false });

    const timing = await page.run(`(() => {
      update(0.05);
      render();
      const iters = 10;
      const u0 = performance.now();
      for (let i = 0; i < iters; i++) update(0.05);
      const u1 = performance.now();
      const r0 = performance.now();
      for (let i = 0; i < iters; i++) render();
      const r1 = performance.now();
      return { updateMs: (u1 - u0) / iters, renderMs: (r1 - r0) / iters };
    })()`);

    const updateLimitMs = 30;
    const renderLimitMs = 100;
    assert.ok(timing.updateMs < updateLimitMs, `update(0.05) took ${timing.updateMs.toFixed(2)} ms (limit ${updateLimitMs} ms)`);
    assert.ok(timing.renderMs < renderLimitMs, `render() took ${timing.renderMs.toFixed(2)} ms (limit ${renderLimitMs} ms)`);

    const target = await page.run(`(() => {
      for (const person of people.values()) {
        const x = ((person.x - Math.round(cam.x - scene.width / 2)) * scale) / dpr;
        const y = ((person.y - 14 - Math.round(cam.y - scene.height / 2)) * scale) / dpr;
        if (x >= 80 && x <= 1120 && y >= 90 && y <= 760) {
          return { key: person.key, name: person.name, x, y };
        }
      }
      return null;
    })()`);
    assert.ok(target, 'expected at least one visible person to click');

    await page.tapAt({ x: target.x, y: target.y });
    await page.until('the person card', '!document.getElementById("card").hidden');
    const cardName = await page.run('document.getElementById("cardName").textContent');
    assert.strictEqual(cardName, target.name);
    assert.deepStrictEqual(page.errors, []);
  } finally {
    await page.close();
  }
});

test('twenty updates per second changing only updatedAt do not relayout, recreate list rows or stall frames', { skip: missing, timeout: 60000 }, async () => {
  const page = await office.open({ width: 1280, height: 820 });
  try {
    const tasks = Array.from({ length: 8 }, (_, i) => task({
      id: `s${i}`,
      project: `proj-${i % 3}`,
      role: `engineer-${i}`,
      title: `Steady task ${i}`
    }));
    await page.state({ tasks, sessions: [], approvals: [] }, { reducedMotion: false });
    await page.run('document.getElementById("people").click()');
    await page.until('people list rows', '!document.getElementById("list").hidden && document.getElementById("listItems").children.length === 8');

    const result = await page.run(`new Promise((resolve) => {
      const baseTasks = ${JSON.stringify(tasks)};
      const listItems = document.getElementById('listItems');
      const initialRows = [...listItems.children];
      const initialWidth = stage.width;
      const widthDesc = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width');
      let widthSets = 0;
      Object.defineProperty(stage, 'width', {
        get() { return widthDesc.get.call(this); },
        set(value) { widthSets += 1; widthDesc.set.call(this, value); },
        configurable: true
      });
      let addedRows = 0;
      let removedRows = 0;
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          addedRows += record.addedNodes.length;
          removedRows += record.removedNodes.length;
        }
      });
      observer.observe(listItems, { childList: true });

      let running = true;
      let rafCount = 0;
      const clockStart = clock;
      function countRaf() {
        if (!running) return;
        rafCount += 1;
        requestAnimationFrame(countRaf);
      }
      requestAnimationFrame(countRaf);

      let updatesSent = 0;
      const timer = setInterval(() => {
        updatesSent += 1;
        const stamp = new Date(Date.now() + updatesSent).toISOString();
        const nextTasks = baseTasks.map((item) => ({ ...item, updatedAt: stamp }));
        postMessage({ a2a: 1, type: 'state', theme: 'dark', reducedMotion: false, data: { tasks: nextTasks, sessions: [], approvals: [] } }, '*');
        if (updatesSent >= 100) {
          clearInterval(timer);
          setTimeout(() => {
            running = false;
            observer.disconnect();
            delete stage.width;
            const currentRows = [...listItems.children];
            const sameRows = currentRows.length === initialRows.length && currentRows.every((row, i) => row === initialRows[i]);
            resolve({
              updatesSent,
              widthSets,
              widthChanged: stage.width !== initialWidth,
              addedRows,
              removedRows,
              sameRows,
              rafCount,
              clockDelta: clock - clockStart
            });
          }, 80);
        }
      }, 50);
    })`);

    assert.strictEqual(result.updatesSent, 100);
    assert.strictEqual(result.widthSets, 0, `expected no layout width writes, got ${result.widthSets}`);
    assert.strictEqual(result.widthChanged, false, 'expected stage.width not to change');
    assert.strictEqual(result.addedRows, 0, `expected no list rows recreated, got ${result.addedRows} added nodes`);
    assert.strictEqual(result.sameRows, true, 'expected the exact same DOM row elements in the People list');
    assert.ok(result.rafCount >= 30, `expected animation frames to continue, got ${result.rafCount}`);
    assert.ok(result.clockDelta > 1, `expected office clock to advance, got ${result.clockDelta.toFixed(2)}s`);
    assert.deepStrictEqual(page.errors, []);
  } finally {
    await page.close();
  }
});

test('a single error inside a frame does not stop the animation once the next update repairs the data', { skip: missing || cannot('report a repeated error once'), timeout: 60000 }, async () => {
  const page = await office.open({ width: 1280, height: 820 });
  try {
    const first = task({ id: 'e1', project: 'alpha', role: 'web-engineer' });
    const second = task({ id: 'e2', project: 'beta', role: 'api-engineer' });
    await page.state({ tasks: [first, second], sessions: [], approvals: [] }, { reducedMotion: false });
    await sleep(80);

    await page.run(`(() => {
      const target = people.get('task:e1');
      target.goal = null;
    })()`);
    await sleep(100);

    await page.state({
      tasks: [{ ...first, project: 'gamma' }, second],
      sessions: [],
      approvals: []
    }, { reducedMotion: false });

    const progress = await page.run(`new Promise((resolve) => {
      let draws = 0;
      const orig = screen.drawImage.bind(screen);
      screen.drawImage = function(...args) {
        draws += 1;
        return orig(...args);
      };
      const startClock = clock;
      setTimeout(() => {
        screen.drawImage = orig;
        resolve({ clockDelta: clock - startClock, draws });
      }, 300);
    })`);

    assert.ok(progress.clockDelta > 0.1, `expected office clock to keep advancing after repair, got ${progress.clockDelta.toFixed(3)}s`);
    assert.ok(progress.draws >= 3, `expected pictures to keep drawing after repair, got ${progress.draws}`);
    assert.strictEqual(page.errors.length, 1, 'the same error is reported once, not in every picture');
    assert.match(page.errors[0], /reading 'floor'|\.floor/);
  } finally {
    await page.close();
  }
});

test('at every usual screen size the desks are visible and people are large enough to see', { skip: missing || cannot('change the pixel ratio'), timeout: 60000 }, async () => {
  const page = await office.open({ width: 1280, height: 800 });
  try {
    await page.state({ tasks: ['shop', 'blog', 'panel'].map((project) => task({ project })), sessions: [], approvals: [] });
    const sizes = [[390, 844, 3], [390, 844, 2], [390, 844, 1], [412, 915, 2.625], [360, 740, 3], [360, 740, 2], [320, 560, 2], [600, 700, 1], [700, 700, 1], [768, 900, 2], [820, 700, 1], [820, 700, 1.5], [860, 700, 1.25], [1280, 800, 1], [1280, 800, 2], [1920, 1000, 1], [2560, 1300, 1]];
    for (const [width, height, deviceScaleFactor] of sizes) {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false });
      await page.until(`the size ${width} x ${height} at ${deviceScaleFactor}`, `width === ${width} && Math.abs(dpr - ${deviceScaleFactor}) < 0.01`);
      const view = await page.run(`({ cols, zoom: scale / dpr, left: cam.toX - scene.width / 2, right: cam.toX + scene.width / 2, rooms: cols === 2 ? buildingW() : ROOM_W })`);
      const at = `${width} x ${height} at ${deviceScaleFactor}: ${JSON.stringify(view)}`;
      assert.ok(view.left <= 0, `the first desk is hidden, ${at}`);
      assert.ok(view.right >= view.rooms - 20, `the last desk is hidden, ${at}`);
      assert.ok(view.zoom >= 1.3, `people are too small, ${at}`);
    }
    assert.deepStrictEqual(page.errors, []);
  } finally {
    await page.close();
  }
});
