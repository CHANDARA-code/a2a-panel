import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, pageIds } from '../docs-meta.mjs';
import { forWebsite } from './markdown.mjs';

const site = path.resolve(import.meta.dirname, '..');
const build = path.join(site, 'build');
const origin = 'https://a2apanel.com';
const [latest] = JSON.parse(fs.readFileSync(path.join(site, 'versions.json'), 'utf8'));

function pagesIn(folder) {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) return entry.name === 'plugin-frames' ? [] : pagesIn(full);
    return entry.name.endsWith('.html') ? [full] : [];
  });
}

const hashes = new Set();
for (const page of pagesIn(build)) {
  const html = fs.readFileSync(page, 'utf8');
  for (const [, attributes, code] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (/\ssrc=/.test(attributes) || /application\/ld\+json/.test(attributes) || !code) continue;
    hashes.add(`'sha256-${crypto.createHash('sha256').update(code).digest('base64')}'`);
  }
}
if (hashes.size > 12) throw new Error(`${hashes.size} different inline scripts do not fit into one header`);

const policy = [
  "default-src 'self'",
  `script-src 'self' https://static.cloudflareinsights.com ${[...hashes].sort().join(' ')}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "media-src 'self'",
  "connect-src 'self' https://cloudflareinsights.com",
  "worker-src 'self' blob:",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  'upgrade-insecure-requests'
].join('; ');

const framePolicy = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";

fs.writeFileSync(path.join(build, '_headers'), `/*
  Content-Security-Policy: ${policy}
  Strict-Transport-Security: max-age=31536000
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()
  Cross-Origin-Opener-Policy: same-origin

/assets/*
  Cache-Control: public, max-age=31536000, immutable

/schemas/*
  Access-Control-Allow-Origin: *

/*.txt
  Content-Type: text/plain; charset=utf-8

/plugin-frames/*
  ! Content-Security-Policy
  ! X-Frame-Options
  Content-Security-Policy: ${framePolicy}
  X-Frame-Options: SAMEORIGIN
  X-DNS-Prefetch-Control: off
  Connection-Allowlist: ()
  X-Robots-Tag: noindex
`);

fs.writeFileSync(path.join(build, '_redirects'), `/docs /docs/introduction 302
/docs/next /docs/next/introduction 302
/install /docs/install 302
/github https://github.com/CHANDARA-code/a2a-panel 302
/npm https://www.npmjs.com/package/a2a-panel 302
`);

const sources = path.join(site, 'versioned_docs', `version-${latest}`);
const intro = '# a2a-panel\n\n> a2a-panel lets Claude Code lead a team of Antigravity, Claude Code and Codex agents. Tasks run on your computer, each on its own account, and you control them from a web panel, a terminal or Telegram. MIT licensed, for macOS, Linux and Windows.\n';
const list = [];
const full = [intro];
for (const id of pageIds) {
  const file = path.join(sources, `${id}.md`);
  if (!fs.existsSync(file)) throw new Error(`${id}.md is missing in version ${latest}`);
  const text = forWebsite(file, fs.readFileSync(file, 'utf8')).replace(/!\[([^\]]*)\]\([^)]*\)/g, '').trim();
  const { sidebar_label: label, description } = describe(file);
  list.push(`- [${label}](${origin}/docs/${id}): ${description}`);
  full.push(text);
}
fs.writeFileSync(path.join(build, 'llms.txt'), `${intro}\nEverything in one file: ${origin}/llms-full.txt\n\n## Documentation, version ${latest}\n\n${list.join('\n')}\n\n## More\n\n- [Plugin market](${origin}/plugins)\n- [Changelog](${origin}/changelog)\n- [Source code](https://github.com/CHANDARA-code/a2a-panel)\n`);
fs.writeFileSync(path.join(build, 'llms-full.txt'), `${full.join('\n\n---\n\n')}\n`);
fs.writeFileSync(path.join(build, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${origin}/sitemap.xml\n`);

console.log(`Wrote headers with ${hashes.size} script hashes, redirects, robots.txt and llms.txt.`);
