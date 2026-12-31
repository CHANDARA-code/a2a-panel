#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SOURCE = path.join(__dirname, 'gateway-plugins');
const WIRES = ['M88 58C124 58 120 90 142 90', 'M88 122C124 122 120 90 142 90', 'M198 90C222 90 218 42 236 42', 'M198 90H236', 'M198 90C222 90 218 138 236 138'];

function artOf({ accent }) {
  const wires = WIRES.map((d) => `<path d="${d}"/>`).join('');
  const dots = WIRES.map((d, index) => `<path class="p" style="animation-delay:${index * -0.5}s" d="${d}"/>`).join('');
  const boxes = [[32, 42], [32, 106], [236, 26], [236, 74], [236, 122]]
    .map(([x, y]) => `<rect x="${x}" y="${y}" width="56" height="32" rx="9"/><rect class="l" x="${x + 12}" y="${y + 13}" width="32" height="6" rx="3"/>`)
    .join('');
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180">',
    '<style>@keyframes m{to{stroke-dashoffset:-100}}.p{stroke:#fff;stroke-width:5;stroke-dasharray:0 100;animation:m 2.5s linear infinite}.l{fill:', accent.light, ';opacity:.45}@media (prefers-reduced-motion:reduce){.p{animation:none;opacity:0}}</style>',
    `<path fill="${accent.light}" d="M0 0h320v180H0z"/>`,
    `<g fill="none" stroke="#fff" stroke-opacity=".45" stroke-width="2">${wires}</g>`,
    `<g fill="none" stroke-linecap="round">${dots.replaceAll('<path ', '<path pathLength="100" ')}</g>`,
    `<g fill="#fff">${boxes}<rect x="142" y="62" width="56" height="56" rx="16"/></g>`,
    `<path fill="none" stroke="${accent.light}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" d="M156 90h26M172 78l12 12-12 12"/>`,
    '</svg>'
  ].join('');
}

function filesOf(gateway, template) {
  const { id, name, version, summary, accent, connect, page } = gateway;
  const manifest = {
    id,
    name,
    version,
    summary,
    author: 'CHANDARA-code',
    license: 'MIT',
    homepage: `https://github.com/CHANDARA-code/a2a-panel/blob/main/docs/plugins.md#${id}`,
    reads: ['tasks', 'accounts'],
    services: connect.map(({ service }) => service),
    accent: accent.light,
    art: artOf(gateway)
  };
  const values = {
    __TITLE__: name,
    __ACCENT_LIGHT__: accent.light,
    __ACCENT_DARK__: accent.dark,
    __GATEWAY__: JSON.stringify({ name, connect, ...page }, null, 2).replaceAll('<', '\\u003c')
  };
  return {
    'plugin.json': `${JSON.stringify(manifest, null, 2)}\n`,
    'index.html': template.replace(/__[A-Z_]+?__/g, (mark) => values[mark])
  };
}

function gatewayFiles() {
  const template = fs.readFileSync(path.join(SOURCE, 'page.html'), 'utf-8');
  return require('./gateway-plugins/gateways').flatMap((gateway) =>
    Object.entries(filesOf(gateway, template)).map(([file, content]) => ({ file: path.join('plugins', gateway.id, file), content })));
}

function outdatedFiles(root = ROOT) {
  return gatewayFiles().filter(({ file, content }) => {
    const target = path.join(root, file);
    return !fs.existsSync(target) || fs.readFileSync(target, 'utf-8') !== content;
  });
}

function main() {
  const outdated = outdatedFiles();
  for (const { file, content } of outdated) {
    fs.mkdirSync(path.dirname(path.join(ROOT, file)), { recursive: true });
    fs.writeFileSync(path.join(ROOT, file), content);
  }
  console.log(outdated.length ? `Wrote ${outdated.map(({ file }) => file).join(', ')}.` : 'The gateway plugins are up to date.');
}

if (require.main === module) main();

module.exports = { outdatedFiles };
