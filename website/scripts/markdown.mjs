import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = 'https://github.com/CHANDARA-code/a2a-panel';
const root = fileURLToPath(new URL('../..', import.meta.url));

function versionOf(filePath) {
  const found = filePath.split(path.sep).join('/').match(/\/versioned_docs\/version-([^/]+)\//);
  return found ? found[1] : null;
}

export function onGitHub(target, tag) {
  const [file, hash] = target.split('#');
  const kind = fs.existsSync(path.join(root, file)) && fs.statSync(path.join(root, file)).isDirectory() ? 'tree' : 'blob';
  return `${repo}/${kind}/${tag}/${file}${hash ? `#${hash}` : ''}`;
}

export function forWebsite(filePath, text) {
  if (!/[\\/](docs|versioned_docs)[\\/]/.test(filePath)) return text;
  const version = versionOf(filePath);
  const tag = version ? `v${version}.0` : 'main';
  const pictures = version ? '../../../docs/screenshots/' : 'screenshots/';
  return text
    .replace(/^\[Back to the README\]\(\.\.\/README\.md\)\s*$/gm, '')
    .replace(/<img src="screenshots\/([^"]+)" alt="([^"]*)" width="\d+">/g, '![$2](screenshots/$1 "phone")')
    .replace(/\]\(screenshots\//g, `](${pictures}`)
    .replace(/\]\(\.\.\/(?!\.\.\/)([^)\s]+)\)/g, (whole, target) => `](${onGitHub(target, tag)})`);
}
