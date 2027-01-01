import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { pageIds } from '../docs-meta.mjs';
import { forWebsite } from '../scripts/markdown.mjs';

const site = path.resolve(import.meta.dirname, '..');
const root = path.resolve(site, '..');
const build = path.join(site, 'build');
const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8');
const json = (...parts) => JSON.parse(read(...parts));
const market = json(root, 'plugins/market.json');
const versions = json(site, 'versions.json');

const files = (folder) => fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.relative(build, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
const all = files(build);
const pages = all.filter((file) => file.endsWith('.html') && !file.startsWith('plugin-frames/'));
const headers = Object.fromEntries(read(build, '_headers').split('\n\n').map((block) => {
  const [route, ...lines] = block.trim().split('\n');
  return [route, lines.map((line) => line.trim())];
}));

test('every documentation page has a title, a description and a place in the sidebar', () => {
  const sidebar = read(site, 'sidebars.js');
  const sources = fs.readdirSync(path.join(root, 'docs')).filter((name) => name.endsWith('.md') && !/^(design|research)-/.test(name)).map((name) => name.slice(0, -3));
  assert.deepEqual(sources.filter((id) => !pageIds.includes(id)), [], 'add these pages to docs-meta.mjs');
  assert.deepEqual(pageIds.filter((id) => !sidebar.includes(`'${id}'`)), [], 'add these pages to sidebars.js');
  for (const file of pages.filter((name) => name.startsWith('docs/') && !name.startsWith('docs/next/'))) {
    assert.match(read(build, file), /<meta[^>]+name="?description"?[^>]+content="?[^">]{20,}/, `${file} has no description`);
  }
});

test('design notes and research stay out of the website', () => {
  assert.deepEqual(all.filter((file) => /(design|research)-/.test(file) && file.endsWith('.html')), []);
});

test('the newest version is first and the unreleased pages are not indexed', () => {
  assert.ok(all.includes('docs/introduction.html'));
  assert.ok(all.includes('docs/next/introduction.html'));
  assert.match(read(build, 'docs/next/introduction.html'), /name="?robots"?[^>]+noindex/);
  assert.doesNotMatch(read(build, 'docs/introduction.html'), /noindex/);
  assert.doesNotMatch(read(build, 'sitemap.xml'), /docs\/next/);
  assert.match(read(build, 'sitemap.xml'), /https:\/\/a2apanel\.com\/docs\/install</);
  const released = json(root, 'package.json').version.match(/^(\d+\.\d+)\.\d+$/);
  if (released) assert.equal(versions[0], released[1], `run: npm run docs:version -- ${released[1]}`);
});

test('every market plugin has a page and a closed preview', () => {
  for (const { id } of market.plugins) {
    assert.ok(all.includes(`plugins/${id}.html`), `${id} has no page`);
    const frame = read(build, 'plugin-frames', `${id}.html`);
    assert.match(frame, /^<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"/i);
    assert.match(frame, /connect-src 'none'/);
    assert.doesNotMatch(frame.match(/content="([^"]+)"/)[1], /unsafe-inline'[^;]*script|script-src[^;]*unsafe/);
  }
});

test('the preview headers keep a plugin away from the website', () => {
  const lines = headers['/plugin-frames/*'];
  assert.ok(lines.includes('! Content-Security-Policy'));
  const policy = lines.find((line) => line.startsWith('Content-Security-Policy:'));
  assert.match(policy, /sandbox allow-scripts;/);
  assert.doesNotMatch(policy, /allow-same-origin/);
  assert.match(policy, /default-src 'none'/);
  assert.match(policy, /frame-ancestors 'self'/);
});

test('the security policy allows exactly the scripts that are on the pages', () => {
  const policy = headers['/*'].find((line) => line.startsWith('Content-Security-Policy:'));
  assert.doesNotMatch(policy.match(/script-src[^;]+/)[0], /unsafe/);
  assert.deepEqual(policy.match(/https:\/\/[^ ;]+/g).sort(), ['https://cloudflareinsights.com', 'https://static.cloudflareinsights.com']);
  const allowed = new Set(policy.match(/sha256-[A-Za-z0-9+/=]+/g));
  const used = new Set();
  for (const page of pages) {
    for (const [, attributes, code] of read(build, page).matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
      if (/\ssrc=/.test(attributes)) {
        assert.match(attributes, /src="?\//, `${page} loads a script from another website`);
      } else if (!/ld\+json/.test(attributes) && code) {
        used.add(`sha256-${crypto.createHash('sha256').update(code).digest('base64')}`);
      }
    }
    assert.ok(!/<[^>]+\son(click|load|error)=/i.test(read(build, page)), `${page} has a script inside an attribute`);
  }
  assert.deepEqual([...used].sort(), [...allowed].sort());
  assert.ok(headers['/*'].every((line) => line.length < 2000), 'Cloudflare ignores longer header lines');
});

test('nothing private is in the website', () => {
  const names = all.filter((file) => /(^|\/)(\.env|token$|settings\.json|.*\.(wav|log|pid|map)$)/.test(file));
  assert.deepEqual(names, []);
  const secret = /\b(sk-(ant|or|proj)-[A-Za-z0-9_-]{16,}|xai-[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|npm_[A-Za-z0-9]{30,}|\d{8,10}:AA[A-Za-z0-9_-]{30,})/;
  for (const file of all.filter((name) => /\.(html|js|json|txt|xml|css)$/.test(name))) assert.ok(!secret.test(read(build, file)), `${file} looks like it holds a key`);
});

test('browsers learn the character set early enough', () => {
  for (const file of all.filter((name) => name.endsWith('.html'))) assert.match(fs.readFileSync(path.join(build, file)).subarray(0, 1024).toString('latin1'), /<meta charset="?utf-8/i, file);
});

test('the news channel is on the start page, in the footer and above the versions in the changelog', () => {
  const channel = /href="?https:\/\/t\.me\/a2apanel"?[ >]/g;
  assert.equal(read(build, 'index.html').match(channel)?.length, 2);
  assert.equal(read(build, 'docs/introduction.html').match(channel)?.length, 1);
  const changelog = read(build, 'changelog.html');
  assert.equal(changelog.match(channel)?.length, 2);
  assert.ok(changelog.indexOf('Telegram channel A2A-Panel') < changelog.indexOf('<h2'));
});

test('no file is larger than Cloudflare accepts', () => {
  assert.deepEqual(all.filter((file) => fs.statSync(path.join(build, file)).size > 25 * 1024 * 1024), []);
  assert.ok(all.length < 20000);
});

test('AI programs find the documentation as plain text', () => {
  const list = read(build, 'llms.txt');
  const full = read(build, 'llms-full.txt');
  for (const id of pageIds) assert.ok(list.includes(`https://a2apanel.com/docs/${id})`), `${id} is missing in llms.txt`);
  assert.ok(full.includes('# Accounts') && full.includes('# Plugin reference'));
  assert.deepEqual(full.split('\n').filter((line) => /!\[|Back to the README/.test(line)), []);
});

test('Markdown is changed only where the website needs it', () => {
  const now = path.join(root, 'docs/plugins.md');
  const old = path.join(site, 'versioned_docs/version-0.7/plugins.md');
  const text = 'See [code](../src/plugins.js), [folder](../plugins) and [page](accounts.md#a).\n![One](screenshots/17-tasks.png)\n<img src="screenshots/08-mobile.png" alt="Mobile layout" width="320">\n\n[Back to the README](../README.md)\n';
  const current = forWebsite(now, text);
  assert.ok(current.includes('(https://github.com/CHANDARA-code/a2a-panel/blob/main/src/plugins.js)'));
  assert.ok(current.includes('(https://github.com/CHANDARA-code/a2a-panel/tree/main/plugins)'));
  assert.ok(current.includes('(accounts.md#a)'));
  assert.ok(current.includes('![Mobile layout](screenshots/08-mobile.png "phone")'));
  assert.doesNotMatch(current, /README/);
  const released = forWebsite(old, text);
  assert.ok(released.includes('/blob/v0.7.0/src/plugins.js'));
  assert.ok(released.includes('![One](../../../docs/screenshots/17-tasks.png)'));
  assert.equal(forWebsite(path.join(site, 'src/pages/changelog.md'), text), text);
});
