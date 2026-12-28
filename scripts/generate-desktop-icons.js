#!/usr/bin/env node
/**
 * Generates A2A Panel desktop icons (PNG, ICO, ICNS, SVG) with zero dependencies.
 * Renders the "Apex Relay" brand mark: warm terracotta rounded squircle with a
 * crisp architectural ivory "A" and a two-node Agent-to-Agent relay crossbar.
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

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

// Signed distance to a rounded rectangle centered at (cx, cy).
function sdRoundRect(px, py, cx, cy, hx, hy, r) {
  const qx = Math.abs(px - cx) - (hx - r);
  const qy = Math.abs(py - cy) - (hy - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

// Signed distance to a convex polygon (CCW or CW vertices); negative inside.
function sdPolygon(px, py, pts) {
  let d = Infinity;
  let inside = false;
  const n = pts.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    const ex = xj - xi;
    const ey = yj - yi;
    const wx = px - xi;
    const wy = py - yi;
    const lenSq = ex * ex + ey * ey;
    const t = lenSq === 0 ? 0 : clamp((wx * ex + wy * ey) / lenSq, 0, 1);
    const dx = wx - ex * t;
    const dy = wy - ey * t;
    const segD = Math.hypot(dx, dy);
    if (segD < d) d = segD;

    const cond = (yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (cond) inside = !inside;
  }
  return inside ? -d : d;
}

// Normalized Apex Relay geometry (coordinates in [0, 1]).
const A_OUTER = [
  [0.440, 0.235],
  [0.560, 0.235],
  [0.785, 0.770],
  [0.673, 0.770],
  [0.500, 0.3586],
  [0.327, 0.770],
  [0.215, 0.770]
];

const NODE_Y = 0.555;
const NODE_LX = 0.3614;
const NODE_RX = 0.6386;
const NODE_R = 0.068;
const GAP_R = 0.089;
const BAR_HY = 0.025;

// Signed distance to the full Apex Relay foreground mark (negative inside).
function sdApexMark(u, v) {
  // Architectural A-frame with slightly softened corners via small rounding at top.
  const dOuter = sdPolygon(u, v, A_OUTER);

  // Subtract circular cutout rings around left & right agent nodes.
  const dLeftGap = Math.hypot(u - NODE_LX, v - NODE_Y) - GAP_R;
  const dRightGap = Math.hypot(u - NODE_RX, v - NODE_Y) - GAP_R;
  const dCut = Math.min(dLeftGap, dRightGap);
  const dPillars = Math.max(dOuter, -dCut);

  // Agent-to-Agent relay barbell (two circular nodes + horizontal bridge bar).
  const dLeftNode = Math.hypot(u - NODE_LX, v - NODE_Y) - NODE_R;
  const dRightNode = Math.hypot(u - NODE_RX, v - NODE_Y) - NODE_R;
  const dBar = sdRoundRect(u, v, 0.5, NODE_Y, (NODE_RX - NODE_LX) / 2, BAR_HY, BAR_HY);
  const dRelay = Math.min(dLeftNode, dRightNode, dBar);

  return Math.min(dPillars, dRelay);
}

function renderIconPng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const ss = size <= 64 ? 4 : 2;
  const invSs = 1 / ss;
  const invSamples = 1 / (ss * ss);
  const halfBox = 0.44; // 6% outer margin each side (macOS icon optical grid)
  const cornerR = 0.215;

  for (let y = 0; y < size; y++) {
    const rowOffset = y * (size * 4 + 1);
    raw[rowOffset] = 0; // filter None

    for (let x = 0; x < size; x++) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = (x + (sx + 0.5) * invSs) / size;
          const v = (y + (sy + 0.5) * invSs) / size;

          const dBg = sdRoundRect(u, v, 0.5, 0.5, halfBox, halfBox, cornerR);
          const bgCov = clamp(0.5 - dBg * size, 0, 1);
          if (bgCov <= 0) continue;

          // Rich warm terracotta gradient (#D46F49 -> #983E20) with gentle radial top warmth.
          const grad = clamp((v - 0.06) / 0.88, 0, 1);
          const rad = Math.hypot(u - 0.5, v - 0.22);
          const glow = Math.max(0, 1 - rad * 1.45) * 10;

          let r = 212 - grad * 60 + glow;
          let g = 111 - grad * 49 + glow * 0.65;
          let b = 73 - grad * 41 + glow * 0.45;

          // Subtle tactile inner bevel rim (brighter top highlight, deeper bottom edge).
          if (dBg > -0.022) {
            const edgeFactor = smoothstep(-0.022, -0.002, dBg);
            const topBias = clamp(1 - grad * 2.2, 0, 1);
            const botBias = clamp((grad - 0.55) * 2.2, 0, 1);
            r += edgeFactor * (topBias * 26 - botBias * 22);
            g += edgeFactor * (topBias * 22 - botBias * 16);
            b += edgeFactor * (topBias * 18 - botBias * 12);
          }

          // Soft drop shadow beneath the ivory Apex Relay symbol.
          const dShadow = sdApexMark(u, v - 0.015);
          if (dShadow < 0.030) {
            const shAlpha = (1 - smoothstep(-0.005, 0.030, dShadow)) * 0.24;
            r = r * (1 - shAlpha) + 68 * shAlpha;
            g = g * (1 - shAlpha) + 22 * shAlpha;
            b = b * (1 - shAlpha) + 8 * shAlpha;
          }

          // Foreground ivory (#FAF9F5) Apex Relay mark.
          const dFg = sdApexMark(u, v);
          const fgCov = clamp(0.5 - dFg * size, 0, 1);
          if (fgCov > 0) {
            const fgR = 250;
            const fgG = 249;
            const fgB = 245;
            r = r * (1 - fgCov) + fgR * fgCov;
            g = g * (1 - fgCov) + fgG * fgCov;
            b = b * (1 - fgCov) + fgB * fgCov;
          }

          accR += clamp(r, 0, 255) * bgCov;
          accG += clamp(g, 0, 255) * bgCov;
          accB += clamp(b, 0, 255) * bgCov;
          accA += bgCov;
        }
      }

      const offset = rowOffset + 1 + x * 4;
      const finalA = accA * invSamples;
      if (finalA <= 0) {
        raw[offset] = 0;
        raw[offset + 1] = 0;
        raw[offset + 2] = 0;
        raw[offset + 3] = 0;
      } else {
        raw[offset] = Math.round(accR / accA);
        raw[offset + 1] = Math.round(accG / accA);
        raw[offset + 2] = Math.round(accB / accA);
        raw[offset + 3] = Math.round(finalA * 255);
      }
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

const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" fill="none">
  <defs>
    <linearGradient id="a2a-bg" x1="256" y1="30" x2="256" y2="482" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#D46F49"/>
      <stop offset="55%" stop-color="#C15F3C"/>
      <stop offset="100%" stop-color="#983E20"/>
    </linearGradient>
    <linearGradient id="a2a-rim" x1="256" y1="30" x2="256" y2="482" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.30"/>
      <stop offset="35%" stop-color="#FFFFFF" stop-opacity="0.04"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0.22"/>
    </linearGradient>
    <mask id="a2a-cut">
      <rect width="512" height="512" fill="#FFFFFF"/>
      <circle cx="185" cy="284" r="45.5" fill="#000000"/>
      <circle cx="327" cy="284" r="45.5" fill="#000000"/>
    </mask>
  </defs>
  <rect x="30" y="30" width="452" height="452" rx="110" fill="url(#a2a-bg)"/>
  <rect x="32" y="32" width="448" height="448" rx="108" stroke="url(#a2a-rim)" stroke-width="4"/>
  <path d="M225 120 H287 L402 394 H345 L256 184 L167 394 H110 Z" fill="#FAF9F5" mask="url(#a2a-cut)"/>
  <rect x="185" y="271" width="142" height="26" rx="13" fill="#FAF9F5"/>
  <circle cx="185" cy="284" r="35" fill="#FAF9F5"/>
  <circle cx="327" cy="284" r="35" fill="#FAF9F5"/>
</svg>
`;

const png32 = renderIconPng(32);
const png128 = renderIconPng(128);
const png256 = renderIconPng(256);
const png512 = renderIconPng(512);

fs.writeFileSync(path.join(OUT_DIR, '32x32.png'), png32);
fs.writeFileSync(path.join(OUT_DIR, '128x128.png'), png128);
fs.writeFileSync(path.join(OUT_DIR, '128x128@2x.png'), png256);
fs.writeFileSync(path.join(OUT_DIR, 'icon.png'), png512);
fs.writeFileSync(path.join(OUT_DIR, 'icon.svg'), ICON_SVG);
fs.writeFileSync(path.join(OUT_DIR, 'icon.ico'), buildIco([{ size: 32, data: png32 }, { size: 128, data: png128 }, { size: 256, data: png256 }]));
fs.writeFileSync(path.join(OUT_DIR, 'icon.icns'), buildIcns([{ type: 'ic07', data: png128 }, { type: 'ic08', data: png256 }, { type: 'ic09', data: png512 }]));

console.log('Generated Apex Relay desktop icons in desktop/icons/');
