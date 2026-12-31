const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { findBrowser, openBrowser } = require('./browser-driver');

const OFFICE_HTML = process.env.A2A_OFFICE_HTML || path.join(__dirname, '..', 'plugins', 'agent-office', 'index.html');
const missing = typeof WebSocket === 'undefined' ? 'needs Node 22' : !findBrowser() ? 'no Chrome, Chromium or Edge on this computer' : false;
if (missing && process.env.A2A_REQUIRE_BROWSER) throw new Error(`The browser tests must run here, but ${missing}`);

const ago = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
let count = 0;
const task = (fields = {}) => ({ id: `t${++count}`, role: 'web-engineer', account: 'work', provider: 'claude', project: 'shop', status: 'running', startedAt: ago(60), finishedAt: null, updatedAt: ago(1), title: 'Fix the login form', ...fields });
const session = (fields = {}) => ({ id: `s${++count}`, kind: 'claude', account: 'work', project: 'shop', state: 'working', createdAt: ago(300), updatedAt: ago(1), title: 'Summer menu', ...fields });
const approval = (fields = {}) => ({ id: `a${++count}`, kind: 'task', risk: 'normal', createdAt: ago(5), expiresAt: ago(-600), title: 'Start a task', ...fields });

async function openOffices() {
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(fs.readFileSync(OFFICE_HTML));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await openBrowser();
  } catch (err) {
    server.close();
    throw err;
  }

  async function open({ width = 1280, height = 820, touch = false } = {}) {
    const page = await browser.openPage(`http://127.0.0.1:${server.address().port}/`, { width, height });
    if (touch) await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await page.until('the office', `location.port !== '' && document.readyState === 'complete' && typeof people !== 'undefined' && cam.ready === true`);
    await page.run(`window.asked = []; addEventListener('message', ({ data }) => { if (data?.type === 'open') asked.push(data); });`);

    page.state = async (data, { theme = 'dark', reducedMotion = false } = {}) => {
      await page.run(`new Promise((resolve) => { postMessage(${JSON.stringify({ a2a: 1, type: 'state', theme, reducedMotion, data })}, '*'); setTimeout(resolve, 30); })`);
    };
    page.pass = (seconds) => page.run(`(() => { for (let left = ${seconds}; left > 0; left -= 0.05) update(0.05); tidyRooms(); })()`);
    page.everyone = () => page.run(`[...people.values()].map(({ key, name, status, x, y, floor, settled, riding, waiting, held, falling, walking, pose, project }) => ({ key, name, status, x, y, floor, settled, riding, waiting, held, falling, walking, pose, project, goal: people.get(key).goal }))`);
    page.view = () => page.run(`({ camX: cam.x, camY: cam.y, scale, width: stage.width, height: stage.height, cols, floors: floorCount(), rooms: rooms.map(({ project, part, seats }) => ({ project, part, seats })), liftY: lift.y, riders: lift.riders.map(({ key }) => key) })`);
    page.pointOf = (key) => page.run(`(() => { const person = people.get(${JSON.stringify(key)}); return { x: ((person.x - Math.round(cam.x - scene.width / 2)) * scale) / dpr, y: ((person.y - 14 - Math.round(cam.y - scene.height / 2)) * scale) / dpr }; })()`);
    page.isPainted = () => page.run(`(() => { const { data } = screen.getImageData(0, 0, stage.width, stage.height); let painted = 0; for (let at = 3; at < data.length; at += 4 * 97) if (data[at]) painted += 1; return painted / (data.length / (4 * 97)); })()`);
    page.resize = async (nextWidth, nextHeight) => {
      await page.send('Emulation.setDeviceMetricsOverride', { width: nextWidth, height: nextHeight, deviceScaleFactor: 2, mobile: touch });
      await page.until('the new size', `Math.abs(width - ${nextWidth}) <= 1 && Math.abs(height - ${nextHeight}) <= 1`);
    };
    page.mouse = (type, x, y, extra = {}) => page.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !extra.buttons ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1, ...extra });
    page.touch = (type, points) => page.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(({ x, y }, id) => ({ x, y, id })) });
    return page;
  }

  return {
    open,
    close: async () => {
      try {
        await browser.close();
      } finally {
        server.closeAllConnections();
        server.close();
      }
    }
  };
}

module.exports = { missing, openOffices, task, session, approval, ago };
