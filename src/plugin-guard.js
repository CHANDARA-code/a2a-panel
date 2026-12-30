const crypto = require('crypto');

const BANNED_TAGS = ['a', 'area', 'link', 'iframe', 'frame', 'frameset', 'fencedframe', 'object', 'embed', 'portal', 'base'];
const SCRIPT_PATTERN = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const SCRIPT_TYPES = ['', 'module', 'text/javascript', 'application/javascript'];

const FRAME_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-DNS-Prefetch-Control': 'off',
  'Connection-Allowlist': '()',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'SAMEORIGIN',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=(), clipboard-read=(), clipboard-write=(), serial=(), hid=(), bluetooth=()'
};

function guard(banned) {
  const root = globalThis;
  if (root.__a2aGuarded === true) return;
  const { apply, defineProperty, getOwnPropertyDescriptor, ownKeys } = Reflect;
  const { charCodeAt, indexOf, toLowerCase } = String.prototype;
  const refuse = (what) => { throw new TypeError(`${what} is not available in plugins`); };
  const fix = (target, key, value) => defineProperty(target, key, { value, writable: false, enumerable: true, configurable: false });
  fix(root, '__a2aGuarded', true);
  for (const key of ownKeys(root)) {
    if (typeof key === 'string' && /^(webkit|moz)?RTC|^(DOMParser|XSLTProcessor)$|^(HTML(Anchor|Area|Link|IFrame|Frame|FrameSet|FencedFrame|Object|Embed|Portal|Base)|SVGA)Element$/.test(key)) fix(root, key, undefined);
  }
  const nameOf = getOwnPropertyDescriptor(Element.prototype, 'localName').get;
  for (const key of ['createElement', 'createElementNS']) {
    const create = Document.prototype[key];
    fix(Document.prototype, key, function (...args) {
      const element = apply(create, this, args);
      const name = apply(toLowerCase, apply(nameOf, element, []), []);
      for (let i = 0; i < banned.length; i++) if (banned[i] === name) refuse(`<${name}>`);
      return element;
    });
  }
  for (const key of ['write', 'writeln', 'execCommand']) fix(Document.prototype, key, () => refuse(`document.${key}`));
  fix(DOMImplementation.prototype, 'createDocument', () => refuse('createDocument'));
  const known = ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'getHTML', 'setHTMLUnsafe'];
  for (const target of [Element.prototype, ShadowRoot.prototype, Document, Document.prototype]) {
    for (const key of ownKeys(target)) if (typeof key === 'string' && /html/i.test(key) && !known.includes(key)) fix(target, key, () => refuse(key));
  }
  const check = (html) => {
    const text = apply(toLowerCase, html, []);
    for (let i = 0; i < banned.length; i++) {
      const tag = `<${banned[i]}`;
      for (let at = apply(indexOf, text, [tag]); at !== -1; at = apply(indexOf, text, [tag, at + 1])) {
        const next = apply(charCodeAt, text, [at + tag.length]);
        if (next === 9 || next === 10 || next === 12 || next === 13 || next === 32 || next === 47 || next === 62) refuse(`${tag}>`);
      }
    }
    return html;
  };
  for (const target of [Element.prototype, ShadowRoot.prototype]) {
    for (const key of ['innerHTML', 'outerHTML']) {
      const own = getOwnPropertyDescriptor(target, key);
      if (own) defineProperty(target, key, { get: own.get, set(html) { apply(own.set, this, [check(`${html}`)]); }, enumerable: true, configurable: false });
    }
  }
  for (const [target, key, at] of [[Element.prototype, 'insertAdjacentHTML', 1], [Element.prototype, 'setHTMLUnsafe', 0], [ShadowRoot.prototype, 'setHTMLUnsafe', 0], [Range.prototype, 'createContextualFragment', 0]]) {
    const insert = target[key];
    if (insert) fix(target, key, function (...args) { args[at] = check(`${args[at]}`); return apply(insert, this, args); });
  }
  if (root.trustedTypes) root.trustedTypes.createPolicy('default', { createHTML: check });
}

const GUARD = `(${guard})(${JSON.stringify(BANNED_TAGS)});`.replace(/\r\n?/g, '\n');

function pageProblem(html) {
  if (html.includes('\0')) return 'index.html contains a character that is not allowed';
  const found = html.match(new RegExp(`<(${BANNED_TAGS.join('|')})[\\t\\n\\f\\r />]`, 'i'));
  if (found) return `index.html must not contain <${found[1].toLowerCase()}>. Links, frames and files from other places do not work in a plugin`;
  for (const [, attributes] of html.matchAll(SCRIPT_PATTERN)) {
    if (/\ssrc\s*=/i.test(attributes)) return 'index.html must not load scripts from another file';
  }
  return null;
}

function scriptType(attributes) {
  const found = attributes.match(/\stype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i);
  return found ? (found[1] ?? found[2] ?? found[3]).trim().toLowerCase() : '';
}

function guardPage(source) {
  const hashes = new Set();
  const html = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(SCRIPT_PATTERN, (whole, attributes, code) => {
    if (!SCRIPT_TYPES.includes(scriptType(attributes))) return whole;
    const strict = /^\s*(["'])use strict\1/.test(code) ? '"use strict";' : '';
    const text = `${strict}${GUARD}${code}`;
    hashes.add(`'sha256-${crypto.createHash('sha256').update(text).digest('base64')}'`);
    return `<script${attributes}>${text}</script>`;
  });
  const policy = [
    'sandbox allow-scripts',
    "default-src 'none'",
    `script-src ${hashes.size ? [...hashes].join(' ') : "'none'"}`,
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'font-src data:',
    'media-src data: blob:',
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'self'",
    "webrtc 'block'",
    "require-trusted-types-for 'script'",
    'trusted-types default'
  ].join('; ');
  return { html: Buffer.from(html), headers: { ...FRAME_HEADERS, 'Content-Security-Policy': policy } };
}

module.exports = { BANNED_TAGS, GUARD, guard, guardPage, pageProblem };
