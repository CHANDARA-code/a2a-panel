const crypto = require('crypto');

const CONNECT_PATH = '/.relay/connect';
const HEALTH_PATH = '/.relay/health';
const PROTOCOL = 'a2a-relay-1';
const KEY_PATTERN = /^[A-Za-z0-9_-]{32,200}$/;
const REPLACED = 'replaced';
const PASSED_ON = ['accept', 'accept-language', 'authorization', 'content-length', 'content-type', 'origin', 'user-agent'];
const PING_EVERY_MS = Number(process.env.A2A_RELAY_PING_MS) || 20000;
const PING_TIMEOUT_MS = Number(process.env.A2A_RELAY_PING_TIMEOUT_MS) || 10000;

const acceptOf = (key) => crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');

function keepAlive(session, socket) {
  socket.allowHalfOpen = false;
  socket.once('end', () => session.destroy());
  socket.once('close', () => session.destroy());
  let answerTimer = null;
  const timer = setInterval(() => {
    if (answerTimer || session.destroyed) return;
    answerTimer = setTimeout(() => session.destroy(), PING_TIMEOUT_MS);
    try {
      session.ping(() => {
        clearTimeout(answerTimer);
        answerTimer = null;
      });
    } catch (err) {
      session.destroy();
    }
  }, PING_EVERY_MS);
  timer.unref();
  session.once('close', () => {
    clearInterval(timer);
    clearTimeout(answerTimer);
  });
}

const LINK_LIMITS = { maxSessionMemory: 1e6, maxSessionInvalidFrames: 1e9, maxSessionRejectedStreams: 1e9, streamResetBurst: 1e9, streamResetRate: 1e9 };

module.exports = { LINK_LIMITS, CONNECT_PATH, HEALTH_PATH, PROTOCOL, KEY_PATTERN, REPLACED, PASSED_ON, acceptOf, keepAlive };
