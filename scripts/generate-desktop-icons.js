#!/usr/bin/env node
/**
 * Generates A2A Panel desktop icons (PNG, ICO, ICNS) with zero dependencies.
 * Matches the terracotta rounded-square + white "A" chevron brand mark.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT_DIR = path.join(__dirname, '..', 'desktop', 'icons');
fs.mkdirSync(OUT_DIR, { recursive: true });

// CRC32 table for PNG chunks.
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  return Math.hypot(px - cx, py - cy);
}

function renderIconPng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const pad = size * 0.06;
  const radius = size * 0.23;
  const half = size / 2;
  const boxHalf = half - pad;

  // Brand terracotta (#C15F3C) -> warm deep shade (#A44A2B)
  const strokeHalf = size * 0.052;
  const xLeft = size * 0.28;
  const xPeak = size * 0.50;
  const xRight = size * 0.72;
  const yBase = size * 0.70;
  const yTop = size * 0.30;
  const yCross = size * 0.58;
  const xCrossL = size * 0.37;
  const xCrossR = size * 0.63;

  for (let y = 0; y < size; y++) {
    const rowOffset = y * (size * 4 + 1);
    raw[rowOffset] = 0; // filter None
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;

      // Signed distance to rounded rect.
      const qx = Math.abs(px - half) - (boxHalf - radius);
      const qy = Math.abs(py - half) - (boxHalf - radius);
      const sdf = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
      const bgAlpha = Math.max(0, Math.min(1, 0.5 - sdf));

      const offset = rowOffset + 1 + x * 4;
      if (bgAlpha <= 0) {
        raw[offset] = 0;
        raw[offset + 1] = 0;
        raw[offset + 2] = 0;
        raw[offset + 3] = 0;
        continue;
      }

      const grad = y / size;
      let r = Math.round(198 - grad * 28);
      let g = Math.round(99 - grad * 22);
      let b = Math.round(64 - grad * 18);

      // Crisp white A-peak mark with subtle crossbar.
      const d1 = distToSegment(px, py, xLeft, yBase, xPeak, yTop);
      const d2 = distToSegment(px, py, xPeak, yTop, xRight, yBase);
      const d3 = distToSegment(px, py, xCrossL, yCross, xCrossR, yCross);
      const dStroke = Math.min(d1, d2, d3 + strokeHalf * 0.18);
      const fgAlpha = Math.max(0, Math.min(1, strokeHalf + 0.6 - dStroke));

      if (fgAlpha > 0) {
        r = Math.round(r * (1 - fgAlpha) + 255 * fgAlpha);
        g = Math.round(g * (1 - fgAlpha) + 255 * fgAlpha);
        b = Math.round(b * (1 - fgAlpha) + 255 * fgAlpha);
      }

      raw[offset] = r;
      raw[offset + 1] = g;
      raw[offset + 2] = b;
      raw[offset + 3] = Math.round(bgAlpha * 255);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function buildIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // ICO
  header.writeUInt16LE(entries.length, 4);

  let offset = 6 + entries.length * 16;
  const dirEntries = [];
  for (const { size, data } of entries) {
    const dir = Buffer.alloc(16);
    dir[0] = size >= 256 ? 0 : size;
    dir[1] = size >= 256 ? 0 : size;
    dir[2] = 0;
    dir[3] = 0;
    dir.writeUInt16LE(1, 4);
    dir.writeUInt16LE(32, 6);
    dir.writeUInt32LE(data.length, 8);
    dir.writeUInt32LE(offset, 12);
    offset += data.length;
    dirEntries.push(dir);
  }
  return Buffer.concat([header, ...dirEntries, ...entries.map((e) => e.data)]);
}

function buildIcns(entries) {
  const chunks = entries.map(({ type, data }) => {
    const hdr = Buffer.alloc(8);
    hdr.write(type, 0, 4, 'ascii');
    hdr.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([hdr, data]);
  });
  const totalLen = 8 + chunks.reduce((sum, c) => sum + c.length, 0);
  const fileHdr = Buffer.alloc(8);
  fileHdr.write('icns', 0, 4, 'ascii');
  fileHdr.writeUInt32BE(totalLen, 4);
  return Buffer.concat([fileHdr, ...chunks]);
}

const png32 = renderIconPng(32);
const png128 = renderIconPng(128);
const png256 = renderIconPng(256);
const png512 = renderIconPng(512);

fs.writeFileSync(path.join(OUT_DIR, '32x32.png'), png32);
fs.writeFileSync(path.join(OUT_DIR, '128x128.png'), png128);
fs.writeFileSync(path.join(OUT_DIR, '128x128@2x.png'), png256);
fs.writeFileSync(path.join(OUT_DIR, 'icon.png'), png512);
fs.writeFileSync(path.join(OUT_DIR, 'icon.ico'), buildIco([{ size: 32, data: png32 }, { size: 128, data: png128 }, { size: 256, data: png256 }]));
fs.writeFileSync(path.join(OUT_DIR, 'icon.icns'), buildIcns([{ type: 'ic07', data: png128 }, { type: 'ic08', data: png256 }, { type: 'ic09', data: png512 }]));

console.log('Generated desktop icons in desktop/icons/');
