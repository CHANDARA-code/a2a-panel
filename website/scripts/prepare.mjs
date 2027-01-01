import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { onGitHub } from './markdown.mjs';

const require = createRequire(import.meta.url);
const site = path.resolve(import.meta.dirname, '..');
const root = path.resolve(site, '..');
const { guardPage, pageProblem } = require('../../src/plugin-guard.js');

const frames = path.join(site, 'static/plugin-frames');
fs.rmSync(frames, { recursive: true, force: true });
fs.mkdirSync(frames, { recursive: true });

const { plugins } = JSON.parse(fs.readFileSync(path.join(root, 'plugins/market.json'), 'utf8'));
const read = (id) => fs.readFileSync(path.join(root, 'plugins', id, 'index.html'), 'utf8');

function writeFrame(id, page) {
  const problem = pageProblem(page);
  if (problem) throw new Error(`${id}: ${problem}`);
  const { html, headers } = guardPage(page);
  const policy = headers['Content-Security-Policy'].split('; ').filter((rule) => !/^(sandbox|frame-ancestors)/.test(rule)).join('; ');
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy}">`;
  const text = html.toString('utf8');
  const doctype = text.match(/^\s*<!doctype[^>]*>/i)?.[0] ?? '';
  fs.writeFileSync(path.join(frames, `${id}.html`), `${doctype}<meta charset="utf-8">${meta}${text.slice(doctype.length)}`);
}

for (const { id } of plugins) writeFrame(id, read(id));

const clock = 'return now.getHours() + now.getMinutes() / 60;';
const office = read('agent-office');
if (!office.includes(clock) || !office.includes('</style>')) throw new Error('The picture on the start page needs a change: Agent Office reads the time in another way now');
writeFrame('hero', office.replace(clock, 'return document.documentElement.dataset.theme === "light" ? 10.5 : 19.5;').replace('</style>', '.hud, .tools, #feed, .panel { display: none !important; }</style>'));

const changelog = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8')
  .replace(/\n## \[Unreleased\]\s*(?=\n## )/, '\n')
  .replace(/\]\((?!https?:|#)([^)\s]+)\)/g, (whole, target) => `](${onGitHub(target, 'main')})`);
const start = changelog.indexOf('\n## ');
if (start < 0) throw new Error('The changelog has no versions');
const news = '\nNew versions are also announced in the [Telegram channel A2A-Panel](https://t.me/a2apanel).\n';
const facts = '---\ntitle: Changelog\ndescription: What is new, changed and fixed in every version of a2a-panel.\nhide_table_of_contents: false\n---\n\n';
fs.writeFileSync(path.join(site, 'src/pages/changelog.md'), facts + changelog.slice(0, start) + news + changelog.slice(start));

console.log(`Prepared ${plugins.length} plugin previews and the changelog.`);
