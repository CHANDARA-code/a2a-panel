const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { codeFor } = require('../src/remote-lock');
const { killProcessTree } = require('../src/platform');
const { findBrowser, openBrowser, openLine, removeFolder, sleep } = require('./browser-driver');

const ROOT = path.join(__dirname, '..');
const TOKEN = 'j'.repeat(64);
const BOT_TOKEN = '123456789:AAH' + 'j'.repeat(32);
const USER = 7770001;
const FINISHED_TASKS = 45;
const missing = !fs.existsSync(path.join(ROOT, 'panel', 'dist', 'miniapp', 'index.html')) ? 'the mini app is not built (npm run build:panel)'
  : typeof WebSocket === 'undefined' ? 'needs Node 22'
    : !findBrowser() ? 'no Chrome, Chromium or Edge on this computer' : false;
if (missing && process.env.A2A_REQUIRE_BROWSER) throw new Error(`The browser tests must run here, but ${missing}`);

const script = (name) => path.join(__dirname, process.platform === 'win32' ? `${name}.cmd` : `${name}.sh`);
const TIMELINE = () => line.requests.map(({ method, url, at, status }) => `${((at - line.requests[0].at) / 1000).toFixed(1)}s ${method} ${url.slice(0, 60)} ${status}`).join('\n');
const LIVE = `document.querySelector('.conn-indicator')?.innerText.trim() === 'live'`;
let telegram;
let server;
let browser;
let page;
let line;

const freePort = () => new Promise((resolve) => {
  const probe = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

function startTelegram() {
  const stub = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const method = req.url.split('/').pop();
      const result = { getMe: { id: 1, username: 'journey_bot' }, getWebhookInfo: { url: '' }, getUpdates: [], sendMessage: { message_id: 1, chat: { id: USER } } }[method] ?? true;
      setTimeout(() => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true, result }));
      }, method === 'getUpdates' ? 300 : 0);
    });
  });
  return new Promise((resolve) => stub.listen(0, '127.0.0.1', () => resolve(stub)));
}

function writeFinishedTask(logs, workspace, number) {
  const id = `a2a_17000000${String(number).padStart(5, '0')}_done`;
  const startedAt = new Date(Date.now() - (number + 1) * 3600000);
  const file = path.join(logs, `${id}.log`);
  fs.writeFileSync(file, `=== TASK STARTED: ${id} ===\nRole: web-engineer\nAccount: agy\nProvider: agy\nWorkspace: ${workspace}\nPreset: none\nPreferences: none\nStarted: ${startedAt.toISOString()}\nPrompt:\n### TASK\nFinished job number ${number}\n${'-'.repeat(50)}\n\nAll done.\n\n=== TASK FINISHED: Exit code 0 (completed) ===\n`);
  const finishedAt = new Date(startedAt.getTime() + 60000);
  fs.utimesSync(file, finishedAt, finishedAt);
}

async function startServer() {
  const [port, appPort] = [await freePort(), await freePort()];
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-journey-'));
  const [workspace, home, logs] = ['shop', 'home', 'logs'].map((name) => path.join(box, name));
  for (const folder of [workspace, home, logs]) fs.mkdirSync(folder);
  for (let number = 0; number < FINISHED_TASKS; number++) writeFinishedTask(logs, workspace, number);
  fs.writeFileSync(path.join(box, 'token'), TOKEN);
  fs.writeFileSync(path.join(box, 'settings.json'), JSON.stringify({
    A2A_TELEGRAM_ENABLED: true, A2A_TELEGRAM_BOT_TOKEN: BOT_TOKEN, A2A_TELEGRAM_CHAT_ID: String(USER), A2A_TELEGRAM_ALLOW_RUN: true, A2A_TELEGRAM_WORKSPACE: workspace,
    A2A_MINIAPP_ENABLED: true, A2A_MINIAPP_PORT: appPort
  }));
  const agent = (name) => {
    if (process.platform === 'win32') return script(`fake-${name}`);
    const file = path.join(box, `${name}.sh`);
    fs.writeFileSync(file, `#!/bin/sh\ncase "$*" in *a2a_session_list*|*notify=*|"--mode "*) exec "${process.execPath}" "${path.join(__dirname, 'fake-session-agent.js')}" "$@";; esac\nexec "${script(`fake-${name}`)}" "$@"\n`, { mode: 0o755 });
    return file;
  };
  const env = {
    ...process.env, HOME: home, FAKE_SESSION_LOG: path.join(box, 'session-agents.log'), A2A_REAL_HOME: home, A2A_HOME: box, A2A_TOKEN_FILE: path.join(box, 'token'), A2A_LOGS_DIR: logs, A2A_PORT: String(port),
    A2A_UPDATE_CHECK: '0', A2A_KEEP_SIGN_INS: '0', A2A_TELEGRAM_API: `http://127.0.0.1:${telegram.address().port}`, A2A_CLOUDFLARED_BIN: script('fake-cloudflared'),
    A2A_TEST_NODE: process.execPath, A2A_TUNNEL_PROBE_BASE: `http://127.0.0.1:${appPort}`, A2A_TUNNEL_PROBE_DELAYS: '20,40,80',
    AGY_BIN: agent('agy'), CLAUDE_BIN: agent('claude'), CODEX_BIN: agent('codex')
  };
  delete env.FAKE_AGY_MODE;
  delete env.CLAUDE_CONFIG_DIR;
  const started = { box, home, workspace, appPort, output: '' };
  started.agent = (mode) => fs.writeFileSync(path.join(home, '.agy-mode'), mode);
  started.panel = async (method, url, body) => {
    const answer = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { 'X-A2A-Token': TOKEN, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return answer.json();
  };
  started.start = async () => {
    started.proc = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const stream of [started.proc.stdout, started.proc.stderr]) stream.on('data', (chunk) => (started.output += chunk));
    const deadline = Date.now() + 20000;
    while (!(await fetch(`http://127.0.0.1:${appPort}/healthz`).then((answer) => answer.ok, () => false))) {
      if (Date.now() > deadline) {
        started.proc.kill('SIGKILL');
        throw new Error(`the server did not start: ${started.output}`);
      }
      await sleep(50);
    }
  };
  started.stop = async () => {
    if (started.proc.exitCode !== null || started.proc.signalCode !== null) return;
    const gone = new Promise((resolve) => started.proc.once('exit', resolve));
    started.proc.kill();
    await gone;
  };
  started.stopTasks = () => {
    for (const file of fs.readdirSync(logs).filter((name) => name.endsWith('.pid'))) {
      try {
        killProcessTree(Number(fs.readFileSync(path.join(logs, file), 'utf-8')), 'SIGKILL');
      } catch (err) {}
    }
  };
  started.ask = async (title, extra = {}) => (await started.panel('POST', '/api/approvals', { title, details: 'A question of the test.', ...extra })).approval;
  started.stateOf = async (id) => {
    const { pending, history } = await started.panel('GET', '/api/approvals');
    return [...pending, ...history].find((item) => item.id === id)?.state;
  };
  started.decide = ({ id, fingerprint }, decision) => started.panel('POST', `/api/approvals/${id}/decision`, { decision, fingerprint });
  started.tasks = async () => (await started.panel('GET', '/api/tasks')).tasks.filter((task) => !task.id.endsWith('_done'));
  await started.start();
  return started;
}

function launchData() {
  const fields = { auth_date: String(Math.floor(Date.now() / 1000)), query_id: 'AAE', user: JSON.stringify({ id: USER, first_name: 'Ada' }) };
  const text = Object.keys(fields).sort().map((name) => `${name}=${fields[name]}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  return new URLSearchParams({ ...fields, hash: crypto.createHmac('sha256', secret).update(text).digest('hex') }).toString();
}

async function openApp(options) {
  const opened = await browser.openPage(`http://127.0.0.1:${line.port}/#tgWebAppData=${encodeURIComponent(launchData())}&tgWebAppVersion=8.0`, options);
  await opened.until('the live page', LIVE, 15000);
  return opened;
}

function stopSessionHost() {
  const file = path.join(server.box, 'sessions', 'host.sock');
  if (!fs.existsSync(file)) return undefined;
  return new Promise((resolve) => {
    const socket = net.connect(file);
    socket.on('error', resolve);
    socket.on('close', resolve);
    socket.on('data', () => {});
    socket.write(`${JSON.stringify({ id: 1, method: 'shutdown', params: { force: true } })}\n`);
    setTimeout(() => socket.destroy(), 2000).unref();
  });
}

const goTo = (tab) => page.tap(tab, '.tab-bar');

async function requestTask(prompt) {
  await goTo('New');
  await page.type('#new-prompt', prompt);
  await page.tap('Continue');
  await page.shows('Start web-engineer');
}

async function allowTerminals() {
  const { secret } = await server.panel('POST', '/api/remote-lock/setup', {});
  const code = (shift) => codeFor(secret, Math.floor(Date.now() / 30000) + shift);
  await server.panel('POST', '/api/remote-lock/confirm', { code: code(-1) });
  await server.panel('PUT', '/api/settings', { values: { A2A_TELEGRAM_TERMINALS: true } });
  return code;
}

async function unlockSessions() {
  const code = await allowTerminals();
  await goTo('Sessions');
  await page.type('#unlock-code', code(0));
  await page.tap('Unlock');
  await page.shows('On this computer');
}

async function approve(title) {
  await page.until(`the card "${title}"`, `document.querySelector('.approval-card')?.innerText.includes(${JSON.stringify(title)})`);
  await page.tap('Approve', '.approval-card');
  await page.shows(`Approved: ${title}`);
}

const SCREEN = `(document.querySelector('[aria-label="Session screen"]')?.textContent || '')`;

function openAtTheDesk(id, title) {
  const claude = path.join(server.home, '.claude');
  const project = path.join(claude, 'projects', fs.realpathSync(server.workspace).replace(/[^A-Za-z0-9]/g, '-'));
  for (const folder of [project, path.join(claude, 'sessions')]) fs.mkdirSync(folder, { recursive: true });
  const cwd = fs.realpathSync(server.workspace);
  const rows = [{ type: 'user', cwd, entrypoint: 'claude-vscode', permissionMode: 'auto', message: { role: 'user', content: 'The checkout is slow' } }, { type: 'assistant', effort: 'xhigh', message: { role: 'assistant', content: [{ type: 'text', text: 'I am looking at it.' }] } }, { type: 'ai-title', aiTitle: title }];
  fs.writeFileSync(path.join(project, `${id}.jsonl`), rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
  const desk = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', 'claude'], { stdio: 'ignore' });
  const file = path.join(claude, 'sessions', `${desk.pid}.json`);
  fs.writeFileSync(file, JSON.stringify({ pid: desk.pid, sessionId: id, cwd, entrypoint: 'claude-vscode', status: 'idle', startedAt: Date.now() }));
  desk.once('exit', () => fs.rmSync(file, { force: true }));
  return desk;
}

async function approveAndOpen() {
  await page.tap('Approve', '.approval-card');
  await page.shows('Approved: Start web-engineer');
  await page.tap('Open task', '.feedback-card');
}

if (!missing) {
  before(async () => {
    telegram = await startTelegram();
    const results = await Promise.allSettled([startServer(), openBrowser()]);
    [server, browser] = results.map(({ value }) => value);
    const failed = results.find(({ status }) => status === 'rejected');
    if (failed) throw failed.reason;
  });

  after(async () => {
    try {
      if (server) await stopSessionHost();
      await Promise.all([browser?.close(), server?.stop()]);
    } finally {
      server?.stopTasks();
      telegram?.closeAllConnections();
      telegram?.close();
    }
    if (server) await removeFolder(server.box);
  });

  beforeEach(async () => {
    server.agent('stream');
    line = await openLine(server.appPort);
    page = await openApp();
  });

  afterEach(async () => {
    if (process.env.JOURNEY_TIMELINE) console.log(TIMELINE());
    const { errors } = page;
    try {
      await page.close();
    } finally {
      line.close();
    }
    for (const item of (await server.panel('GET', '/api/approvals')).pending) await server.decide(item, 'reject');
    for (const task of await server.tasks()) if (task.status === 'running') await server.panel('POST', `/api/tasks/${task.id}/cancel`);
    assert.deepStrictEqual(errors, [], 'the page threw errors');
  });
}

const journey = (name, run, skip = false) => test(name, { skip: missing || skip, timeout: 90000 }, run);

journey('a task goes from the first tap to "Done" without a reload', async () => {
  await requestTask('Add a search box to the shop');
  assert.strictEqual((await server.tasks()).length, 0, 'nothing may start before the approval');
  await approveAndOpen();
  await page.shows('Hello');
  await page.shows('Done');
  assert.strictEqual((await server.tasks()).length, 1);
});

journey('text that is not sent yet stays when the person looks at another page', async () => {
  await goTo('New');
  await page.type('#new-prompt', 'A long description that took two minutes to type');
  await page.type('#leader-message', 'Half a message');
  await goTo('Overview');
  await page.tap('web-engineer', '.app-main');
  await page.tap('Back');
  await goTo('New');
  await page.until('the form', `!!document.querySelector('#new-prompt')`);
  assert.strictEqual(await page.run(`document.querySelector('#new-prompt').value`), 'A long description that took two minutes to type');
  assert.strictEqual(await page.run(`document.querySelector('#leader-message').value`), 'Half a message');
});

journey('Back returns to the same place in a long list', async () => {
  await page.shows('Finished job number 20');
  const target = `[...document.querySelectorAll('.list-card')].find((card) => card.textContent.includes('Finished job number 20'))`;
  await page.run(`${target}.scrollIntoView({ block: 'center' })`);
  const before = await page.run('Math.round(scrollY)');
  assert.ok(before > 500, 'the list must be long enough for this test');
  await page.tapAt(await page.run(`(() => { const { left, top, width, height } = ${target}.getBoundingClientRect(); return { x: left + width / 2, y: top + height / 2 }; })()`));
  await page.shows('Workspace');
  assert.strictEqual(await page.run('Math.round(scrollY)'), 0, 'a task opens at its top');
  await page.tap('Back');
  await page.shows('Finished job number 20');
  await sleep(200);
  assert.ok(Math.abs((await page.run('Math.round(scrollY)')) - before) < 5, `the list was at ${before}, after Back it is at ${await page.run('Math.round(scrollY)')}`);
});

journey('the log of a running task grows while the person watches it', async () => {
  server.agent('busy');
  await requestTask('A job that writes a lot');
  await approveAndOpen();
  const length = () => page.run(`document.querySelector('[aria-label="Task log"]')?.textContent.length || 0`);
  await page.until('the log', `!!document.querySelector('[aria-label="Task log"]')`);
  const seen = new Set();
  for (const until = Date.now() + 6000; Date.now() < until; await sleep(50)) seen.add(await length());
  assert.ok(seen.size >= 4, `in 6 seconds of work the log on the screen changed only ${seen.size - 1} times`);
});

journey('a single new line in a quiet task or terminal shows up quickly', async () => {
  server.agent('tool-then-quiet');
  await requestTask('A job that says little');
  await approveAndOpen();
  await page.until('the log', `!!document.querySelector('[aria-label="Task log"]')`);
  const [{ id }] = (await server.tasks()).filter((task) => task.status === 'running');
  const log = path.join(server.box, 'logs', `${id}.log`);
  await sleep(3000);
  for (const word of ['first', 'second', 'third']) {
    fs.appendFileSync(log, `the ${word} sparse line\n`);
    const waited = await page.timed(() => page.shows(`the ${word} sparse line`));
    assert.ok(waited < 8000, `the ${word} line needed ${waited} ms`);
    await sleep(500);
  }
});

journey('after a short break of the connection the page says "live" again at once', async () => {
  line.cut();
  await page.until('the warning', `!(${LIVE})`);
  await sleep(500);
  line.repair();
  const waited = await page.timed(() => page.until('live', LIVE, 40000));
  assert.ok(waited < 4000, `the connection worked again, but the page said "reconnecting" for ${waited} ms more`);
});

journey('a phone that is online again does not wait for the next try', async () => {
  await page.network({ offline: true });
  line.cut();
  await sleep(9000);
  line.repair();
  await page.network();
  const waited = await page.timed(() => page.until('live', LIVE, 40000));
  assert.ok(waited < 2000, `the phone was online again, but the page needed ${waited} ms`);
});

journey('a double tap on Approve never decides the next request', async () => {
  const [first, second, third] = [await server.ask('Question one?'), await server.ask('Question two?'), await server.ask('Question three?')];
  await goTo('Approvals');
  await page.shows('Pending (3)');
  await sleep(1000);
  const place = await page.place('Approve', '.approval-card');
  for (const wait of [0, 90, 150, 250]) {
    await sleep(wait);
    await page.tapAt(place);
  }
  await sleep(800);
  const states = await Promise.all([third, second, first].map(({ id }) => server.stateOf(id)));
  assert.deepStrictEqual(states, ['done', 'pending', 'pending'], 'four quick taps on one spot must approve one request only');
});

journey('a request that appears under the finger is not decided by that tap', async () => {
  const old = await server.ask('The one the person reads?');
  await goTo('Approvals');
  await page.shows('The one the person reads?');
  const place = await page.place('Approve', '.approval-card');
  const fresh = await server.ask('A new one that pushes the list?');
  await page.shows('A new one that pushes the list?');
  await page.tapAt(place);
  await sleep(600);
  assert.strictEqual(await server.stateOf(fresh.id), 'pending', 'the person never read this request');
  assert.ok(['pending', 'done'].includes(await server.stateOf(old.id)));
});

journey('an approval whose answer gets lost still ends with a clear result and one task', async () => {
  await requestTask('Only once please');
  const known = (await server.tasks()).length;
  line.loseAnswer('POST', '/decision');
  await page.tap('Approve');
  await page.shows('Approved: Start web-engineer', 15000);
  assert.strictEqual((await server.tasks()).length, known + 1);
});

journey('a message whose answer gets lost is not delivered twice', async () => {
  await server.panel('POST', '/api/telegram/inbox/wait', { timeoutSeconds: 0 });
  await goTo('New');
  await page.type('#leader-message', 'Exactly one copy');
  line.loseAnswer('POST', '/api/messages');
  await page.tap('Send message');
  await page.until('an answer', `!!document.querySelector('[aria-live="polite"].banner')`, 15000);
  if (await page.run(`!!document.querySelector('#leader-message').value`)) {
    await page.tap('Send message');
    await page.shows('your team leader.');
  }
  await sleep(300);
  const { messages = [] } = await server.panel('POST', '/api/telegram/inbox/wait', { timeoutSeconds: 0 });
  assert.deepStrictEqual(messages.map(({ text }) => text), ['Exactly one copy']);
});

journey('a person can still approve while a team keeps changing the page', async () => {
  const wanted = await server.ask('The important one?', { risk: 'normal' });
  await goTo('Approvals');
  const until = Date.now() + 28000;
  let round = 0;
  while (Date.now() < until) {
    const noise = await server.ask(`Noise ${round++}`);
    await sleep(60);
    await server.decide(noise, 'reject');
    await sleep(60);
  }
  await page.shows('The important one?');
  await page.until('a calm list', `document.querySelectorAll('.approval-card').length === 1`);
  await sleep(700);
  assert.ok(await page.run(LIVE), `after ${round} changes the page says "${await page.run(`document.querySelector('.conn-indicator').innerText`)}"`);
  await page.tap('Approve', '.approval-card');
  await page.shows('Approved: The important one?');
  assert.strictEqual(await server.stateOf(wanted.id), 'done');
});

journey('pages that were open before show their content at once on a slow connection', async () => {
  await goTo('Usage');
  await page.until('usage', `!document.body.innerText.includes('Loading usage')`);
  await goTo('New');
  await page.until('the form', `!!document.querySelector('#new-prompt')`);
  await page.network({ latency: 1500 });
  await goTo('Usage');
  await sleep(150);
  assert.ok(!(await page.text()).includes('Loading'), 'Usage shows only "Loading usage..." again');
  await goTo('New');
  await sleep(150);
  assert.ok(await page.run(`!!document.querySelector('#new-prompt')`), 'New shows no form until the options are loaded again');
});

journey('the New page does not jump away while its choices arrive', async () => {
  await page.network({ latency: 700 });
  await goTo('New');
  const topOfMessage = `Math.round(document.querySelector('#leader-message')?.getBoundingClientRect().top + scrollY)`;
  const early = await page.until('the message field', topOfMessage);
  await page.type('#new-prompt', 'Typed before the choices are there');
  await page.until('the choices', `!!document.querySelector('#new-role option[value="web-engineer"]')`);
  const late = await page.run(topOfMessage);
  assert.ok(Math.abs(late - early) <= 2, `the message field moved by ${late - early} pixels`);
  assert.strictEqual(await page.run(`document.querySelector('#new-prompt').value`), 'Typed before the choices are there');
});

journey('fields do not make an iPhone zoom in, and every button is big enough for a thumb', async () => {
  await server.ask('Big enough?');
  const small = [];
  for (const tab of ['Overview', 'Approvals', 'New', 'Usage']) {
    await goTo(tab);
    await sleep(400);
    small.push(...await page.run(`[...document.querySelectorAll('input, select, textarea')].filter((field) => parseFloat(getComputedStyle(field).fontSize) < 16).map((field) => '${tab}: text of ' + field.id + ' is ' + getComputedStyle(field).fontSize)`));
    small.push(...await page.run(`[...document.querySelectorAll('button')].filter((button) => button.offsetHeight && button.offsetHeight < 44).map((button) => '${tab}: button ' + button.textContent.trim().slice(0, 20) + ' is ' + button.offsetHeight + ' px high')`));
  }
  assert.deepStrictEqual([...new Set(small)], []);
});

journey('the page stays quick with 50 requests and a full list on a slow phone', async () => {
  for (let number = 0; number < 50; number++) await server.ask(`Request number ${number}`, { details: 'line of details\n'.repeat(12) });
  await goTo('Approvals');
  await page.shows('Pending (50)');
  await page.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.run(`window.__slow = []; new PerformanceObserver((list) => list.getEntries().forEach((entry) => window.__slow.push(Math.round(entry.duration)))).observe({ entryTypes: ['longtask'] }); true`);
  const switches = [];
  for (const [tab, sign] of [['Overview', 'Finished job number 3'], ['Approvals', 'Request number 49'], ['Overview', 'Finished job number 3'], ['Approvals', 'Request number 49']]) {
    const { x, y } = await page.place(tab, '.tab-bar');
    await page.run(`window.__shown = new Promise((resolve) => { const from = performance.now(); document.querySelector('.tab-bar').addEventListener('click', () => { const look = () => document.body.innerText.includes(${JSON.stringify(sign)}) ? resolve(Math.round(performance.now() - from)) : requestAnimationFrame(look); requestAnimationFrame(look); }, { once: true }); }); window.__from = performance.now(); true`);
    const startedAt = Date.now();
    await page.tapAt({ x, y });
    await page.run('window.__shown');
    switches.push(Date.now() - startedAt);
  }
  await sleep(4000);
  const slow = await page.run('window.__slow');
  await page.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  assert.ok(Math.max(...switches) < 600, `switching pages took ${switches.join(', ')} ms`);
  assert.ok(slow.filter((ms) => ms > 250).length === 0, `the page was frozen for ${slow.join(', ')} ms`);
});

journey('a terminal session: unlock, watch it live, keep the text, send after approval', async () => {
  const code = await allowTerminals();
  const { session } = await server.panel('POST', '/api/sessions', { name: 'website', kind: 'shell', workspace: path.join(server.box, 'shop') });
  await goTo('Sessions');
  await page.shows('Terminals are locked');
  await page.type('#unlock-code', '000000');
  await page.tap('Unlock');
  await page.shows('code is wrong');
  await page.run(`document.querySelector('#unlock-code').select()`);
  await page.type('#unlock-code', code(0));
  await page.tap('Unlock');
  await page.tap('website');
  await page.until('the screen', `!!document.querySelector('[aria-label="Session screen"]') && !document.body.innerText.includes('Loading screen')`);
  const screen = `document.querySelector('[aria-label="Session screen"]').textContent`;
  await page.until('the prompt of the shell', `!['', 'Screen is empty.'].includes(${screen}.trim())`);
  await sleep(500);

  await server.panel('POST', `/api/sessions/${session.id}/input`, { data: 'echo live-$((40+1))\r' });
  await page.until('output without a reload', `${screen}.includes('live-41')`, 6000);

  await server.panel('POST', `/api/sessions/${session.id}/input`, { data: 'for n in 1 2 3; do sleep 3; echo quiet-$((n+50)); done\r' });
  await page.until('the first line of a quiet command', `${screen}.includes('quiet-51')`, 8000);
  for (const word of ['quiet-52', 'quiet-53']) {
    const waited = await page.timed(() => page.until(word, `${screen}.includes('${word}')`, 15000));
    assert.ok(waited < 4500, `${word} needed ${waited} ms, 3000 of them for the command itself`);
  }
  await sleep(500);

  await page.type('#session-send-input', 'echo phone-$((40+2))');
  await page.tap('Back');
  await page.tap('website');
  await page.until('the text', `document.querySelector('#session-send-input')?.value === 'echo phone-$((40+2))'`, 3000);
  await page.tap('Send');
  await page.shows('Shell: the text runs as a command');
  await page.tap('Approve', '.approval-card');
  await page.shows('Approved: Send to website');
  assert.match((await page.run('window.__telegram.questions')).join(), /High risk request/);
  await goTo('Sessions');
  await page.tap('website');
  await page.until('the answer', `${screen}.includes('phone-42')`, 6000);
  assert.strictEqual(await page.run(`document.querySelector('#session-send-input').value`), '', 'sent text must be gone');
  await page.tap('Back');
  await page.tap('Lock');
  await page.shows('Terminals are locked');
  await server.panel('POST', `/api/sessions/${session.id}/stop`, {});
  await server.panel('DELETE', `/api/sessions/${session.id}`);
}, process.platform === 'win32' && 'terminal sessions need macOS or Linux');

journey('a session from the phone alone: start, answer its menu, write, rename, stop, start again, delete', async () => {
  await unlockSessions();
  const menu = path.join(server.box, 'session-agents.log.menu');
  fs.writeFileSync(menu, '');
  await page.tap('New session');
  await page.tap('Claude Code', '.app-main');
  await page.type('#session-name', 'shop work');
  await page.type('#session-prompt', 'Hello from the bus');
  await page.tap('Continue');
  await approve('Start shop work');
  await page.tap('Open session', '.feedback-card');
  await page.until('the menu', `${SCREEN}.includes('2. Skip')`, 8000);
  await page.shows('Answer with keys', 20000);
  fs.rmSync(menu);
  await page.tap('Down', '.key-row');
  await page.tap('Enter', '.key-row');
  await page.tap('Press these keys');
  await approve('Press keys in shop work');
  await page.tap('Open session', '.feedback-card');
  await page.until('the choice', `${SCREEN}.includes('chose 2')`, 6000);
  await page.type('#session-send-input', 'RULE: delay 60000 done');
  await page.tap('Send');
  await approve('Send to shop work');
  await page.tap('Open session', '.feedback-card');
  await page.tap('Interrupt');
  await approve('Interrupt shop work');
  await page.tap('Open session', '.feedback-card');
  await page.tap('Rename');
  await page.run(`document.querySelector('#session-new-name').select()`);
  await page.type('#session-new-name', 'web shop');
  await page.tap('Save name');
  await page.until('the new name', `document.querySelector('.detail-title').innerText === 'web shop'`, 3000);
  await page.tap('Stop');
  await approve('Stop web shop');
  await page.tap('Open session', '.feedback-card');
  await page.tap('Start again');
  await approve('Start again: web shop');
  await page.tap('Open session', '.feedback-card');
  await page.tap('Stop');
  await approve('Stop web shop');
  await page.tap('Open session', '.feedback-card');
  await page.tap('Delete');
  await approve('Delete web shop');
  await goTo('Sessions');
  await page.until('an empty list', `!document.querySelector('.app-main').innerText.includes('web shop')`, 3000);
}, process.platform === 'win32' && 'terminal sessions need macOS or Linux');

journey('the mode and effort of a session change from the phone, and changes at the computer show up', async () => {
  await unlockSessions();
  const lastArgs = () => fs.readFileSync(path.join(server.box, 'session-agents.log'), 'utf-8').trim().split('\n').map((row) => JSON.parse(row)).at(-1).argv.join(' ');
  const startedWith = async (args) => {
    for (const end = Date.now() + 10000; !lastArgs().includes(args); await sleep(50)) assert.ok(Date.now() < end, `expected a start with ${args}, the last one was ${lastArgs()}`);
  };
  const mode = (label) => page.until(`the mode ${label}`, `document.querySelector('.mode-label')?.innerText === 'Mode: ${label}'`, 6000);
  const footer = (words) => page.until(words, `${SCREEN}.trim().split('\\n').at(-1).includes('${words}')`, 6000);
  await page.tap('New session');
  await page.tap('Claude Code', '.app-main');
  await page.type('#session-name', 'mode work');
  await page.tap('Mode: Manual');
  await page.tap('Accept edits', '.mode-list');
  await page.tap('Continue');
  await page.shows('Accept edits: Edits and deletes project files without asking');
  await approve('Start mode work');
  await page.tap('Open session', '.feedback-card');
  await footer('accept edits on');
  await startedWith('--permission-mode acceptEdits');
  await mode('Accept edits');

  await page.tap('Mode: Accept edits');
  await page.tap('Plan', '.mode-list');
  await page.tap('Change it');
  await page.shows('Takes effect at once');
  await approve('Set mode work to Plan');
  await page.tap('Open session', '.feedback-card');
  await footer('plan mode on');
  await mode('Plan');

  const { sessions } = await server.panel('GET', '/api/sessions');
  const { id } = sessions.find(({ name }) => name === 'mode work');
  await server.panel('POST', `/api/sessions/${id}/input`, { data: '\x1b[Z' });
  await mode('Auto');

  await page.tap('Mode: Auto');
  await page.pick('#session-mode-effort', 'high');
  await page.tap('Change it');
  await page.shows('goes on with the same conversation');
  await approve('Set the effort of mode work to High');
  await page.tap('Open session', '.feedback-card');
  await page.shows('Effort: High');
  await startedWith('--permission-mode auto --effort high');
  await footer('auto mode on');
  await page.tap('Stop');
  await approve('Stop mode work');
  await page.tap('Open session', '.feedback-card');
  await page.tap('Delete');
  await approve('Delete mode work');
}, process.platform === 'win32' && 'terminal sessions need macOS or Linux');

journey('a conversation that is open in VS Code moves to the phone, and can be renamed and deleted', async () => {
  const id = '44444444-2222-4333-8444-555555555555';
  const desk = openAtTheDesk(id, 'Slow checkout');
  const ended = new Promise((resolve) => desk.once('exit', (code, signal) => resolve(signal)));
  await unlockSessions();
  await page.tap('Slow checkout');
  await page.shows('I am looking at it.');
  await page.shows('Move it here');
  await page.shows('Mode: Auto');
  await page.shows('Effort: Extra high');
  await page.type('#conversation-message', 'RULE: echo-raw');
  await page.tap('Move here and continue');
  assert.strictEqual(desk.exitCode, null, 'the window stays open until the approval');
  await approve('Move here: Slow checkout');
  assert.strictEqual(await ended, 'SIGTERM');
  await page.tap('Open session', '.feedback-card');
  await page.until('the answer', `${SCREEN}.includes('Echo: RULE: echo-raw')`, 8000);
  const started = fs.readFileSync(path.join(server.box, 'session-agents.log'), 'utf-8').trim().split('\n').map((row) => JSON.parse(row)).at(-1).argv;
  assert.deepStrictEqual([started[0], started[1], started.includes('--fork-session')], ['--resume', id, false], 'the same conversation');
  assert.match(started.join(' '), /--permission-mode auto --effort xhigh/, 'with the mode and effort it had in VS Code');
  await page.tap('Stop');
  await approve('Stop Slow checkout');
  await page.tap('Open session', '.feedback-card');
  await page.tap('Delete');
  await approve('Delete Slow checkout');
  await goTo('Sessions');
  await page.shows('Sessions (0)', 1000);
  await page.tap('Slow checkout');
  await page.shows('The same conversation goes on');
  await page.tap('Rename');
  await page.run(`document.querySelector('#conversation-new-name').select()`);
  await page.type('#conversation-new-name', 'Fast checkout');
  await page.tap('Save name');
  await page.until('the new name', `document.querySelector('.detail-title').innerText === 'Fast checkout'`, 3000);
  await page.tap('Delete');
  await approve('Delete Fast checkout');
  await goTo('Sessions');
  await page.shows('No conversations on this computer yet', 3000);
}, process.platform === 'win32' && 'terminal sessions need macOS or Linux');

journey('nothing is asked again and again while nothing happens', async () => {
  await sleep(1500);
  const seen = line.requests.length;
  await sleep(8000);
  assert.deepStrictEqual(line.requests.slice(seen).map(({ method, url }) => `${method} ${url}`), []);
});

journey('a restart of the panel is survived with the text that was typed', async () => {
  await goTo('New');
  await page.type('#new-prompt', 'Typed before the restart');
  await server.stop();
  await page.until('the warning', `!(${LIVE})`);
  await server.start();
  await page.until('live', LIVE, 20000);
  assert.strictEqual(await page.run(`document.querySelector('#new-prompt').value`), 'Typed before the restart');
  await page.tap('Continue');
  await page.shows('Start web-engineer');
});

journey('the Back button of Telegram works like the one on the page', async () => {
  await page.tap('web-engineer', '.app-main');
  await page.shows('Workspace');
  assert.ok(await page.run('window.__telegram.backVisible'));
  await page.run('window.__telegram.back.forEach((run) => run())');
  await page.shows('Finished job number 1');
  assert.ok(!(await page.run('window.__telegram.backVisible')));
});
