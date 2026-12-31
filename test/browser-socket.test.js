const { test } = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const { connect } = require('./browsers/socket');

const AGREED = 'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n';
const frame = (first, text) => Buffer.concat([Buffer.from([first, Buffer.byteLength(text)]), Buffer.from(text)]);
const until = async (check) => {
  for (const end = Date.now() + 5000; !check(); await new Promise((resolve) => setTimeout(resolve, 5))) assert.ok(Date.now() < end, 'it took too long');
};

async function withServer(greeting, check) {
  const received = [];
  const texts = [];
  const reasons = [];
  let peer;
  const server = net.createServer((socket) => {
    peer = socket;
    socket.on('error', () => {});
    socket.once('data', () => {
      socket.write(greeting);
      socket.on('data', (chunk) => received.push(chunk));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const open = () => connect(`ws://127.0.0.1:${server.address().port}/`, { onText: (text) => texts.push(text), onClose: (reason) => reasons.push(reason) });
  try {
    await check({ open, texts, reasons, received: () => Buffer.concat(received), peer: () => peer });
  } finally {
    peer?.destroy();
    server.close();
  }
}

test('messages arrive whole: sent with the greeting, in one piece, byte by byte and in parts with a ping between', async () => {
  await withServer(Buffer.concat([Buffer.from(AGREED), frame(0x81, 'hello')]), async ({ open, texts, received, peer }) => {
    await open();
    peer().write(Buffer.concat([frame(0x81, 'one'), frame(0x81, 'two')]));
    await until(() => texts.length === 3);
    const long = Buffer.concat([Buffer.from([0x81, 126, 1, 44]), Buffer.alloc(300, 'x')]);
    for (const byte of long) {
      peer().write(Buffer.from([byte]));
      await new Promise(setImmediate);
    }
    peer().write(Buffer.concat([frame(0x01, 'par'), frame(0x89, 'still there?'), frame(0x80, 'ts')]));
    await until(() => texts.length === 5 && received().length === 18);
    assert.deepStrictEqual(texts, ['hello', 'one', 'two', 'x'.repeat(300), 'parts']);
    const pong = received();
    assert.strictEqual(pong[0], 0x8a);
    assert.strictEqual(pong.subarray(6).map((byte, index) => byte ^ pong[2 + (index % 4)]).toString(), 'still there?');
  });
});

test('every message is masked differently, also after thousands of them', async () => {
  await withServer(AGREED, async ({ open, received }) => {
    const socket = await open();
    for (let index = 0; index < 5000; index++) socket.send('hi');
    await until(() => received().length === 5000 * 8);
    const all = received();
    const masks = new Set(Array.from({ length: 5000 }, (_, index) => all.readUInt32BE(index * 8 + 2)));
    assert.ok(masks.size > 4990, `${masks.size} different masks`);
  });
});

test('a lost connection says why: closed with a reason, cut off, refused', async () => {
  await withServer(AGREED, async ({ open, reasons, peer }) => {
    await open();
    peer().write(Buffer.concat([Buffer.from([0x88, 5, 0x03, 0xe9]), Buffer.from('bye')]));
    await until(() => reasons.length === 1);
    assert.deepStrictEqual(reasons, ['1001 bye']);
  });
  await withServer(AGREED, async ({ open, reasons, peer }) => {
    await open();
    peer().end();
    await until(() => reasons.length === 1);
    assert.deepStrictEqual(reasons, ['without a reason']);
  });
  await withServer('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n', async ({ open }) => {
    await assert.rejects(open(), /the answer was 403/);
  });
  await assert.rejects(connect('ws://127.0.0.1:1/', {}), /ECONNREFUSED|EADDRNOTAVAIL/);
});
