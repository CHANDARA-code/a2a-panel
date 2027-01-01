import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import Ajv from 'ajv';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..', '..');
const { manifestProblems } = require('../../src/plugins.js');
const json = (...parts) => JSON.parse(fs.readFileSync(path.join(root, ...parts), 'utf8'));
const ajv = new Ajv({ strict: true, strictTypes: false, strictRequired: false, allErrors: true });
const plugin = ajv.addSchema(json('website/static/schemas/plugin.json')).getSchema('https://a2apanel.com/schemas/plugin.json');
const market = ajv.compile(json('website/static/schemas/market.json'));
const good = { id: 'hello-agents', name: 'Hello', version: '1.0.0', summary: 'Says hello.', author: 'You', license: 'MIT', reads: ['tasks'] };

test('the schema of a plugin says the same as a2a-panel', () => {
  const cases = [
    {}, { $schema: 'https://a2apanel.com/schemas/plugin.json', extra: 1 },
    { id: '9router' }, { id: 'ab' }, { id: '123' }, { id: '-abc' }, { id: 'A-b-c' }, { id: 'x'.repeat(41) }, { id: undefined }, { id: 5 },
    { name: '' }, { name: '   ' }, { name: 'x'.repeat(40) }, { name: 'x'.repeat(41) }, { name: 'a\nb' }, { name: 'a\u202eb' }, { name: 'a\u009bb' }, { name: 'អ្នកជំនួយ' }, { name: null },
    { version: '1.0' }, { version: '1.0.0-rc.1' }, { version: 'v1.0.0' }, { version: 1 }, { version: `1.0.0-${'x'.repeat(40)}` },
    { summary: 'x'.repeat(160) }, { summary: 'x'.repeat(161) }, { author: 'x'.repeat(61) }, { license: '' }, { license: undefined },
    { homepage: null }, { homepage: 'https://example.com' }, { homepage: 'https://example.com/a?b#c' }, { homepage: 'http://example.com' }, { homepage: 'https://me:pw@example.com' }, { homepage: 'https://' }, { homepage: '' }, { homepage: 7 }, { homepage: `https://example.com/${'x'.repeat(500)}` },
    { reads: [] }, { reads: undefined }, { reads: 'tasks' }, { reads: ['files'] }, { reads: ['tasks', 'tasks'] }, { reads: ['tasks', 'titles', 'sessions', 'approvals'] },
    { reads: ['accounts'] }, { reads: ['accounts'], services: [] }, { reads: ['accounts'], services: null }, { reads: ['accounts'], services: ['openrouter'] }, { services: null }, { services: ['x'] }, { services: 'openrouter' }, { services: ['A b'] }, { services: Array.from({ length: 11 }, (_, n) => `service-${n}`) },
    { accent: null }, { accent: '#d46f49' }, { accent: '#fff' }, { accent: 'red' },
    { art: null }, { art: '<svg></svg>' }, { art: ' <svg/>' }, { art: 'png' }, { art: `<svg>${'x'.repeat(12300)}` }, { art: 5 }
  ];
  for (const fields of cases) {
    const manifest = JSON.parse(JSON.stringify({ ...good, ...fields, ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value === undefined)) }));
    const problems = manifestProblems(manifest);
    assert.equal(plugin(manifest), problems.length === 0, `${JSON.stringify(fields).slice(0, 120)}: a2a-panel says ${problems.join(', ') || 'fine'}, the schema says ${ajv.errorsText(plugin.errors)}`);
  }
  for (const value of [null, [], 'x', 5]) assert.equal(plugin(value), false);
});

test('the schema of a market accepts our market and refuses broken ones', () => {
  const ours = json('plugins/market.json');
  assert.ok(market(ours), ajv.errorsText(market.errors));
  for (const { id } of ours.plugins) assert.ok(plugin(json('plugins', id, 'plugin.json')), id);
  const [first] = ours.plugins;
  for (const broken of [{}, { schema: 2, plugins: [] }, { schema: 1 }, { schema: 1, plugins: [{ ...first, sha256: 'x' }] }, { schema: 1, plugins: [{ ...first, bytes: 2 ** 21 }] }, { schema: 1, plugins: [{ ...first, id: 'X' }] }, { schema: 1, plugins: [{ ...first, bytes: undefined }] }]) {
    assert.equal(market(broken), false, JSON.stringify(broken).slice(0, 80));
  }
});
