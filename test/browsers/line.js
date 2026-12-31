const http = require('node:http');
const { TELEGRAM_SCRIPT, sleep } = require('./shared');

const LOCAL_TELEGRAM = '/telegram-for-tests.js';
let lines = 0;

async function sendLocalTelegram(answer, res) {
  const parts = [];
  try {
    for await (const part of answer) parts.push(part);
  } catch (err) {
    return void res.destroy();
  }
  const html = Buffer.concat(parts).toString('utf-8').replace('https://telegram.org/js/telegram-web-app.js', LOCAL_TELEGRAM);
  const { 'transfer-encoding': chunked, ...headers } = answer.headers;
  res.writeHead(answer.statusCode, { ...headers, 'content-length': Buffer.byteLength(html) });
  res.end(html);
}

function openLine(targetPort, { answersForTelegram = false } = {}) {
  const address = `10.9.0.${++lines}`;
  const requests = [];
  const losing = [];
  let broken = false;
  let slowBy = 0;
  const server = http.createServer((req, res) => {
    if (broken) return void req.socket.destroy();
    if (answersForTelegram && req.url === LOCAL_TELEGRAM) {
      res.setHeader('Content-Type', 'text/javascript');
      return void res.end(TELEGRAM_SCRIPT);
    }
    const request = { method: req.method, url: req.url, at: Date.now(), status: 0 };
    requests.push(request);
    const headers = { ...req.headers, host: `127.0.0.1:${targetPort}`, 'cf-connecting-ip': address };
    if (answersForTelegram) delete headers['accept-encoding'];
    if (headers.origin) headers.origin = `http://127.0.0.1:${targetPort}`;
    const upstream = http.request({ host: '127.0.0.1', port: targetPort, method: req.method, path: req.url, headers }, async (answer) => {
      if (slowBy) await sleep(slowBy);
      const lost = losing.findIndex((rule) => rule.method === req.method && req.url.includes(rule.url));
      if (lost !== -1) {
        losing.splice(lost, 1);
        answer.resume();
        answer.on('end', () => req.socket.destroy());
        return;
      }
      request.status = answer.statusCode;
      if (answersForTelegram && /text\/html/.test(answer.headers['content-type'])) return void sendLocalTelegram(answer, res);
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    upstream.on('error', () => req.socket.destroy());
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    port: server.address().port,
    requests,
    loseAnswer: (method, url) => losing.push({ method, url }),
    slow: (ms) => {
      slowBy = ms;
    },
    cut: () => {
      broken = true;
      server.closeAllConnections();
    },
    repair: () => {
      broken = false;
    },
    close: () => {
      server.closeAllConnections();
      server.close();
    }
  })));
}

module.exports = { openLine };
