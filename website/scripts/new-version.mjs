import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pageIds } from '../docs-meta.mjs';

const site = path.resolve(import.meta.dirname, '..');
const version = process.argv[2];

if (!/^\d+\.\d+$/.test(version || '')) {
  console.error('Usage: npm run docs:version -- 0.8');
  process.exit(1);
}

const target = path.join(site, 'versioned_docs', `version-${version}`);
if (fs.existsSync(target)) {
  console.error(`Version ${version} exists already. Edit its pages in ${path.relative(process.cwd(), target)}.`);
  process.exit(1);
}

execFileSync(process.execPath, [path.join(site, 'node_modules/@docusaurus/core/bin/docusaurus.mjs'), 'docs:version', version], { cwd: site, stdio: 'inherit' });
for (const name of fs.readdirSync(target)) {
  if (!pageIds.includes(path.basename(name, '.md'))) fs.rmSync(path.join(target, name), { recursive: true });
}
console.log(`Saved the pages for ${version}. It is now the version people see first.`);
