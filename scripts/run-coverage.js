#!/usr/bin/env node
/**
 * Zero-dependency V8 code coverage runner for a2a-panel (Node backend + CLI + MCP).
 * Captures V8 coverage from both the test runner and spawned child Node processes
 * via NODE_V8_COVERAGE, merges line & function hits per file, writes LCOV and JSON
 * reports under coverage/, and prints a summary table.
 *
 * Usage:
 *   node scripts/run-coverage.js [--min-lines 50] [--markdown coverage/node-summary.md]
 */
const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('url');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const COVERAGE_DIR = path.join(ROOT, 'coverage');
const RAW_DIR = path.join(COVERAGE_DIR, 'v8-raw');

const args = process.argv.slice(2);
const readFlag = (flag) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : null;
};
const minLines = Number(readFlag('--min-lines') || 0);
const markdownOut = readFlag('--markdown');

const INCLUDED_ROOT_FILES = new Set(['cli.js', 'server.js', 'mcp-server.js']);

function isTrackedSource(absPath) {
  const rel = path.relative(ROOT, absPath).split(path.sep).join('/');
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
  if (INCLUDED_ROOT_FILES.has(rel)) return true;
  return rel.startsWith('src/') && rel.endsWith('.js');
}

function buildLineIndex(source) {
  const lines = source.split('\n');
  const offsets = [];
  let pos = 0;
  for (let i = 0; i < lines.length; i++) {
    offsets.push({ line: i + 1, start: pos, end: pos + lines[i].length, text: lines[i] });
    pos += lines[i].length + 1;
  }
  return offsets;
}

function isExecutableLine(text) {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*') || trimmed === '*/') return false;
  if (/^[{}()[\];,]+$/.test(trimmed)) return false;
  return true;
}

/**
 * Computes per-line coverage for a single V8 ScriptCoverage entry.
 * Innermost range covering an offset wins (standard V8 block coverage semantics).
 */
function evaluateScriptCoverage(script, lineIndex) {
  const allRanges = [];
  for (const fn of script.functions || []) {
    for (const r of fn.ranges || []) {
      allRanges.push(r);
    }
  }
  // Sort so smaller (inner) ranges come first; on tie, higher count wins.
  allRanges.sort((a, b) => {
    const lenDiff = (a.endOffset - a.startOffset) - (b.endOffset - b.startOffset);
    if (lenDiff !== 0) return lenDiff;
    return b.count - a.count;
  });

  const lineHits = new Map();
  for (const entry of lineIndex) {
    if (!isExecutableLine(entry.text)) continue;
    // Probe the first non-whitespace character on the line so leading indentation
    // outside a block range does not skew coverage.
    const leadingSpaces = entry.text.length - entry.text.trimStart().length;
    const probeOffset = entry.start + leadingSpaces;

    let matched = null;
    for (const r of allRanges) {
      if (probeOffset >= r.startOffset && probeOffset < r.endOffset) {
        matched = r;
        break;
      }
    }
    if (matched) {
      lineHits.set(entry.line, matched.count);
    }
  }

  const fnHits = new Map();
  for (const fn of script.functions || []) {
    const primary = fn.ranges && fn.ranges[0];
    if (!primary) continue;
    const name = fn.functionName || `<anon@${primary.startOffset}>`;
    if (primary.startOffset === 0 && !fn.functionName) continue; // module wrapper
    const key = `${name}:${primary.startOffset}`;
    const prev = fnHits.get(key) || { name, startOffset: primary.startOffset, count: 0 };
    prev.count = Math.max(prev.count, primary.count);
    fnHits.set(key, prev);
  }

  return { lineHits, fnHits };
}

function offsetToLine(lineIndex, offset) {
  let lo = 0;
  let hi = lineIndex.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (offset < lineIndex[mid].start) hi = mid - 1;
    else if (offset > lineIndex[mid].end) lo = mid + 1;
    else return lineIndex[mid].line;
  }
  return 1;
}

function listTrackedFiles() {
  const results = [];
  for (const name of INCLUDED_ROOT_FILES) {
    const full = path.join(ROOT, name);
    if (fs.existsSync(full)) results.push(full);
  }
  const srcDir = path.join(ROOT, 'src');
  if (fs.existsSync(srcDir)) {
    for (const name of fs.readdirSync(srcDir).sort()) {
      if (name.endsWith('.js')) results.push(path.join(srcDir, name));
    }
  }
  return results;
}

function main() {
  fs.rmSync(RAW_DIR, { recursive: true, force: true });
  fs.mkdirSync(RAW_DIR, { recursive: true });

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
  const testFiles = pkg.scripts.test
    .replace(/^node\s+--test\s+/, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  // Preload helper so spawned server.js child processes flush V8 coverage before
  // test after() hooks terminate them with SIGKILL.
  const flushHelper = path.join(RAW_DIR, '_flush-v8-coverage.cjs');
  fs.writeFileSync(
    flushHelper,
    [
      "const v8 = require('v8');",
      "const http = require('http');",
      'let timer = null;',
      'const flush = () => { timer = null; try { v8.takeCoverage(); } catch (e) {} };',
      'const schedule = () => { if (!timer) { timer = setTimeout(flush, 30); if (timer.unref) timer.unref(); } };',
      'const origEmit = http.Server.prototype.emit;',
      'http.Server.prototype.emit = function (event, req, res, ...rest) {',
      "  if (event === 'request' && res && typeof res.once === 'function') res.once('finish', schedule);",
      '  return origEmit.call(this, event, req, res, ...rest);',
      '};',
      'const periodic = setInterval(flush, 400);',
      'if (periodic.unref) periodic.unref();'
    ].join('\n') + '\n',
    'utf-8'
  );
  const existingNodeOpts = process.env.NODE_OPTIONS ? `${process.env.NODE_OPTIONS} ` : '';
  const requireFlag = `--require=${flushHelper}`;

  console.log(`Running ${testFiles.length} test suites with V8 coverage...`);
  const run = spawnSync(process.execPath, ['--test', ...testFiles], {
    cwd: ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_V8_COVERAGE: RAW_DIR,
      NODE_OPTIONS: `${existingNodeOpts}${requireFlag}`.trim()
    }
  });

  if (run.status !== 0) {
    fs.rmSync(RAW_DIR, { recursive: true, force: true });
    process.exit(run.status || 1);
  }

  // Pre-seed all tracked files so untouched files count as 0% instead of hiding.
  const fileStats = new Map();
  for (const absPath of listTrackedFiles()) {
    const source = fs.readFileSync(absPath, 'utf-8');
    const lineIndex = buildLineIndex(source);
    const lineHits = new Map();
    for (const entry of lineIndex) {
      if (isExecutableLine(entry.text)) lineHits.set(entry.line, 0);
    }
    fileStats.set(absPath, {
      rel: path.relative(ROOT, absPath).split(path.sep).join('/'),
      lineIndex,
      lineHits,
      fnHits: new Map()
    });
  }

  const rawFiles = fs.readdirSync(RAW_DIR).filter((f) => f.endsWith('.json'));
  for (const file of rawFiles) {
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(path.join(RAW_DIR, file), 'utf-8'));
    } catch (err) {
      continue;
    }
    for (const script of parsed.result || []) {
      if (!script.url || !script.url.startsWith('file://')) continue;
      let absPath;
      try {
        absPath = fs.realpathSync(fileURLToPath(script.url));
      } catch (err) {
        continue;
      }
      if (!isTrackedSource(absPath)) continue;
      const target = fileStats.get(absPath);
      if (!target) continue;

      const { lineHits, fnHits } = evaluateScriptCoverage(script, target.lineIndex);
      for (const [line, count] of lineHits) {
        target.lineHits.set(line, (target.lineHits.get(line) || 0) + count);
      }
      for (const [key, info] of fnHits) {
        const prev = target.fnHits.get(key) || { name: info.name, startOffset: info.startOffset, count: 0 };
        prev.count += info.count;
        target.fnHits.set(key, prev);
      }
    }
  }

  const rows = [];
  const lcovParts = [];
  let totalLines = 0;
  let coveredLines = 0;
  let totalFns = 0;
  let coveredFns = 0;

  for (const [, data] of [...fileStats.entries()].sort((a, b) => a[1].rel.localeCompare(b[1].rel))) {
    const linesTotal = data.lineHits.size;
    let linesHit = 0;
    const daLines = [];
    for (const [line, count] of [...data.lineHits.entries()].sort((a, b) => a[0] - b[0])) {
      if (count > 0) linesHit++;
      daLines.push(`DA:${line},${count}`);
    }

    const fnsTotal = data.fnHits.size;
    let fnsHit = 0;
    const fnDecl = [];
    const fndaLines = [];
    for (const info of [...data.fnHits.values()].sort((a, b) => a.startOffset - b.startOffset)) {
      if (info.count > 0) fnsHit++;
      const fnLine = offsetToLine(data.lineIndex, info.startOffset);
      fnDecl.push(`FN:${fnLine},${info.name}`);
      fndaLines.push(`FNDA:${info.count},${info.name}`);
    }

    totalLines += linesTotal;
    coveredLines += linesHit;
    totalFns += fnsTotal;
    coveredFns += fnsHit;

    const linePct = linesTotal ? (linesHit / linesTotal) * 100 : 100;
    const fnPct = fnsTotal ? (fnsHit / fnsTotal) * 100 : 100;
    rows.push({
      file: data.rel,
      linesHit,
      linesTotal,
      linePct: Number(linePct.toFixed(2)),
      fnsHit,
      fnsTotal,
      fnPct: Number(fnPct.toFixed(2))
    });

    lcovParts.push(
      [
        'TN:',
        `SF:${data.rel}`,
        ...fnDecl,
        ...fndaLines,
        `FNF:${fnsTotal}`,
        `FNH:${fnsHit}`,
        ...daLines,
        `LF:${linesTotal}`,
        `LH:${linesHit}`,
        'end_of_record'
      ].join('\n')
    );
  }

  const totalLinePct = totalLines ? Number(((coveredLines / totalLines) * 100).toFixed(2)) : 100;
  const totalFnPct = totalFns ? Number(((coveredFns / totalFns) * 100).toFixed(2)) : 100;

  fs.writeFileSync(path.join(COVERAGE_DIR, 'lcov.info'), lcovParts.join('\n') + '\n', 'utf-8');
  fs.writeFileSync(
    path.join(COVERAGE_DIR, 'coverage-summary.json'),
    JSON.stringify(
      {
        total: {
          lines: { covered: coveredLines, total: totalLines, pct: totalLinePct },
          functions: { covered: coveredFns, total: totalFns, pct: totalFnPct }
        },
        files: rows
      },
      null,
      2
    ) + '\n',
    'utf-8'
  );
  fs.rmSync(RAW_DIR, { recursive: true, force: true });

  console.log('\nNode Backend Code Coverage (incl. spawned server/CLI/MCP processes):');
  console.log('─'.repeat(76));
  console.log(`${'File'.padEnd(32)} ${'Lines'.padStart(18)} ${'Functions'.padStart(22)}`);
  console.log('─'.repeat(76));
  for (const r of rows) {
    const lineCol = `${r.linePct.toFixed(1)}% (${r.linesHit}/${r.linesTotal})`;
    const fnCol = `${r.fnPct.toFixed(1)}% (${r.fnsHit}/${r.fnsTotal})`;
    console.log(`${r.file.padEnd(32)} ${lineCol.padStart(18)} ${fnCol.padStart(22)}`);
  }
  console.log('─'.repeat(76));
  const totalLineCol = `${totalLinePct.toFixed(1)}% (${coveredLines}/${totalLines})`;
  const totalFnCol = `${totalFnPct.toFixed(1)}% (${coveredFns}/${totalFns})`;
  console.log(`${'TOTAL'.padEnd(32)} ${totalLineCol.padStart(18)} ${totalFnCol.padStart(22)}`);
  console.log('─'.repeat(76));
  console.log(`Reports written: coverage/lcov.info, coverage/coverage-summary.json`);

  if (markdownOut) {
    const mdLines = [
      '### Node.js Backend Coverage',
      '',
      `**Lines:** ${totalLinePct.toFixed(1)}% (${coveredLines}/${totalLines}) · **Functions:** ${totalFnPct.toFixed(1)}% (${coveredFns}/${totalFns})`,
      '',
      '<details><summary>Per-file breakdown</summary>',
      '',
      '| File | Lines | Functions |',
      '|---|---:|---:|',
      ...rows.map((r) => `| \`${r.file}\` | ${r.linePct.toFixed(1)}% (${r.linesHit}/${r.linesTotal}) | ${r.fnPct.toFixed(1)}% (${r.fnsHit}/${r.fnsTotal}) |`),
      '',
      '</details>',
      ''
    ];
    fs.mkdirSync(path.dirname(path.resolve(ROOT, markdownOut)), { recursive: true });
    fs.writeFileSync(path.resolve(ROOT, markdownOut), mdLines.join('\n'), 'utf-8');
  }

  if (minLines > 0 && totalLinePct < minLines) {
    console.error(`Coverage gate failed: line coverage ${totalLinePct}% is below minimum ${minLines}%`);
    process.exit(1);
  }
}

main();
