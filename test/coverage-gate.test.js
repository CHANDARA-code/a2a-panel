const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  parseLcovFiles,
  parseUnifiedDiff,
  evaluateDiffCoverage,
  formatMarkdownSummary
} = require('../scripts/check-diff-coverage');

test('PR diff coverage gate passes when >= 95% of changed executable lines are covered', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-diff-cov-'));
  try {
    const nodeLcov = path.join(tmp, 'node.lcov');
    const da = [];
    for (let i = 1; i <= 20; i++) da.push(`DA:${i},${i === 20 ? 0 : 3}`); // 19/20 = 95%
    fs.writeFileSync(nodeLcov, `SF:src/accounts.js\n${da.join('\n')}\nend_of_record\n`);

    const diff = [
      'diff --git a/src/accounts.js b/src/accounts.js',
      '--- a/src/accounts.js',
      '+++ b/src/accounts.js',
      '@@ -1,0 +1,20 @@'
    ].join('\n');

    const res = evaluateDiffCoverage(parseUnifiedDiff(diff), parseLcovFiles([nodeLcov]), 95);
    assert.strictEqual(res.passed, true);
    assert.strictEqual(res.pct, 95);
    assert.deepStrictEqual(res.files[0].uncoveredLines, [20]);
    assert.match(formatMarkdownSummary(res), /PASSED/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('PR diff coverage gate blocks merge when < 95% of changed executable lines are covered', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-diff-cov-fail-'));
  try {
    const nodeLcov = path.join(tmp, 'node.lcov');
    const panelLcov = path.join(tmp, 'panel.lcov');
    fs.writeFileSync(
      nodeLcov,
      'SF:src/usage.js\nDA:10,2\nDA:11,0\nDA:12,0\nend_of_record\n'
    );
    fs.writeFileSync(
      panelLcov,
      'SF:src/format.ts\nDA:5,1\nDA:6,1\nend_of_record\n'
    );

    const diff = [
      'diff --git a/src/usage.js b/src/usage.js',
      '+++ b/src/usage.js',
      '@@ -9,0 +10,4 @@',
      'diff --git a/panel/src/format.ts b/panel/src/format.ts',
      '+++ b/panel/src/format.ts',
      '@@ -4,0 +5,2 @@',
      'diff --git a/README.md b/README.md',
      '+++ b/README.md',
      '@@ -1,0 +1,5 @@'
    ].join('\n');

    const res = evaluateDiffCoverage(parseUnifiedDiff(diff), parseLcovFiles([nodeLcov, panelLcov]), 95);
    assert.strictEqual(res.passed, false);
    assert.strictEqual(res.covered, 3);
    assert.strictEqual(res.executable, 5); // line 13 in src/usage.js is non-executable (comment/blank) so ignored
    assert.strictEqual(res.pct, 60);
    assert.match(formatMarkdownSummary(res), /FAILED/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('PR diff coverage gate passes cleanly when only docs, tests, or configs changed', () => {
  const diff = [
    'diff --git a/README.md b/README.md',
    '+++ b/README.md',
    '@@ -1,0 +1,10 @@',
    'diff --git a/test/accounts.test.js b/test/accounts.test.js',
    '+++ b/test/accounts.test.js',
    '@@ -1,0 +1,20 @@'
  ].join('\n');

  const res = evaluateDiffCoverage(parseUnifiedDiff(diff), new Map(), 95);
  assert.strictEqual(res.passed, true);
  assert.strictEqual(res.executable, 0);
  assert.match(formatMarkdownSummary(res), /No executable production source lines changed/);
});
