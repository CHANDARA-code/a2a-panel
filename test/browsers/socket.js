const crypto = require('node:crypto');
const http = require('node:http');

const TEXT = 1;
const CLOSE = 8;
const PING = 9;
const PONG = 10;
const LAST = 0x80;
const MASKED = 0x80;

function frameOf(kind, data) {
  const headSize = data.length < 126 ? 2 : data.length < 65536 ? 4 : 10;
  const head = Buffer.alloc(headSize);
  head[0] = LAST | kind;
  head[1] = MASKED | (headSize === 2 ? data.length : headSize === 4 ? 126 : 127);
  if (headSize === 4) head.writeUInt16BE(data.length, 2);
  if (headSize === 10) head.writeBigUInt64BE(BigInt(data.length), 2);
  const mask = crypto.randomBytes(4);
  return Buffer.concat([head, mask, data.map((byte, index) => byte ^ mask[index % 4])]);
}

function sizesOf(bytes) {
  if (bytes.length < 2) return { frame: 2 };
  const short = bytes[1] & 0x7f;
  const head = short === 126 ? 4 : short === 127 ? 10 : 2;
  if (bytes.length < head) return { frame: head };
  const data = short === 126 ? bytes.readUInt16BE(2) : short === 127 ? Number(bytes.readBigUInt64BE(2)) : short;
  return { head, frame: head + data };
}

function readFrames(onFrame) {
  let chunks = [];
  let held = 0;
  let needed = 2;
  return (chunk) => {
    chunks.push(chunk);
    held += chunk.length;
    if (held < needed) return;
    let bytes = Buffer.concat(chunks);
    let sizes = sizesOf(bytes);
    while (bytes.length >= sizes.frame) {
      if (sizes.head) {
        onFrame({ kind: bytes[0] & 0x0f, last: Boolean(bytes[0] & LAST), data: bytes.subarray(sizes.head, sizes.frame) });
        bytes = bytes.subarray(sizes.frame);
      }
      sizes = sizesOf(bytes);
    }
    chunks = [bytes];
    held = bytes.length;
    needed = sizes.frame;
  };
}

function connect(address, { onText, onClose }) {
  return new Promise((resolve, reject) => {
    const request = http.get(address.replace(/^ws:/, 'http:'), {
      agent: false,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64') }
    });
    request.once('error', reject);
    request.once('response', (res) => {
      res.resume();
      reject(new Error(`the answer was ${res.statusCode}`));
    });
    request.once('upgrade', (res, socket, head) => {
      let parts = [];
      let reason = 'without a reason';
      const read = readFrames(({ kind, last, data }) => {
        if (kind === PING) return void socket.write(frameOf(PONG, data));
        if (kind === PONG) return;
        if (kind === CLOSE) {
          reason = data.length < 2 ? reason : `${data.readUInt16BE(0)} ${data.subarray(2)}`.trim();
          return void socket.end(frameOf(CLOSE, data));
        }
        parts.push(data);
        if (!last) return;
        const text = Buffer.concat(parts).toString();
        parts = [];
        onText(text);
      });
      socket.setNoDelay(true);
      socket.on('error', (err) => (reason = err.message));
      socket.once('close', () => onClose(reason));
      socket.on('data', read);
      resolve({ send: (text) => socket.write(frameOf(TEXT, Buffer.from(text))) });
      if (head.length) read(head);
    });
  });
}

module.exports = { connect };
