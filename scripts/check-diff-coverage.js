#!/usr/bin/env node
/**
 * Enforces minimum line coverage (default 95%) on newly added or modified
 * executable lines in a PR / commit diff across Node.js, React (panel/), and
 * Rust (desktop/) LCOV reports. Zero external dependencies.
 *
 * Usage:
 *   node scripts/check-diff-coverage.js \
 *     --base <git-ref-or-sha> \
 *     --min 95 \
 *     --lcov coverage/lcov.info \
 *     --lcov coverage/panel/lcov.info \
 *     --lcov coverage/desktop/lcov.info \
 *     [--markdown coverage/diff-summary.md]
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function normalizeRepoPath(rawPath, lcovDir) {
  let clean = rawPath.trim().replace(/\\/g, '/');
  if (path.isAbsolute(rawPath)) {
    clean = path.relative(ROOT, rawPath).replace(/\\/g, '/');
  } else {
    // Handle relative paths emitted from subpackages (e.g., panel/ vitest emits "src/App.tsx"
    // or cargo-llvm-cov emits "desktop/src/config.rs" or "src/config.rs").
    const rootCandidate = path.join(ROOT, clean);
    if (!fs.existsSync(rootCandidate)) {
      if (fs.existsSync(path.join(ROOT, 'panel', clean))) {
        clean = `panel/${clean}`;
      } else if (fs.existsSync(path.join(ROOT, 'desktop', clean))) {
        clean = `desktop/${clean}`;
      } else if (lcovDir && fs.existsSync(path.resolve(lcovDir, clean))) {
        clean = path.relative(ROOT, path.resolve(lcovDir, clean)).replace(/\\/g, '/');
      }
    }
  }
  return clean.replace(/^\.\//, '');
}

/**
 * Parses one or more LCOV files into Map<repoRelPath, Map<lineNumber, hits>>.
 * Merging sums hit counts for duplicate records so multi-suite LCOV merges cleanly.
 */
function parseLcovFiles(lcovPaths) {
  const coverage = new Map();
  for (const filePath of lcovPaths) {
    if (!fs.existsSync(filePath)) continue;
    const text = fs.readFileSync(filePath, 'utf-8');
    const lcovDir = path.dirname(path.resolve(filePath));
    let current = null;
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.startsWith('SF:')) {
        const rel = normalizeRepoPath(line.slice(3), lcovDir);
        if (!coverage.has(rel)) coverage.set(rel, new Map());
        current = coverage.get(rel);
      } else if (line.startsWith('DA:') && current) {
        const parts = line.slice(3).split(',');
        const lineNum = Number(parts[0]);
        const hits = Number(parts[1]);
        if (Number.isInteger(lineNum) && lineNum > 0 && Number.isFinite(hits)) {
          current.set(lineNum, (current.get(lineNum) || 0) + hits);
        }
      } else if (line === 'end_of_record') {
        current = null;
      }
    }
  }
  return coverage;
}

/**
 * Parses unified-0 `git diff` output into Map<repoRelPath, Set<changedNewLineNumber>>.
 */
function parseUnifiedDiff(diffText) {
  const changed = new Map();
  let currentFile = null;
  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith('+++ ')) {
      const target = line.slice(4).trim();
      if (target === '/dev/null') {
        currentFile = null;
      } else {
        currentFile = target.replace(/^b\//, '').replace(/\\/g, '/');
        if (!changed.has(currentFile)) changed.set(currentFile, new Set());
      }
    } else if (line.startsWith('@@ ') && currentFile) {
      // Example: @@ -10,0 +11,4 @@ or @@ -5 +5 @@
      const match = line.match(/\+(\d+)(?:,(\d+))?/);
      if (!match) continue;
      const start = Number(match[1]);
      const count = match[2] === undefined ? 1 : Number(match[2]);
      const set = changed.get(currentFile);
      for (let i = 0; i < count; i++) {
        set.add(start + i);
      }
    }
  }
  return changed;
}

function isProductionSource(relPath) {
  if (/^(cli|server|mcp-server)\.js$/.test(relPath)) return true;
  if (relPath.startsWith('src/') && relPath.endsWith('.js')) return true;
  if (
    relPath.startsWith('panel/src/') &&
    /\.(ts|tsx)$/.test(relPath) &&
    !relPath.startsWith('panel/src/__tests__/') &&
    !relPath.startsWith('panel/src/test/') &&
    relPath !== 'panel/src/main.tsx'
  ) {
    return true;
  }
  if (
    relPath.startsWith('panel/miniapp/src/') &&
    /\.(ts|tsx)$/.test(relPath) &&
    !relPath.startsWith('panel/miniapp/src/__tests__/') &&
    relPath !== 'panel/miniapp/src/main.tsx'
  ) {
    return true;
  }
  if (relPath.startsWith('desktop/src/') && relPath.endsWith('.rs') && relPath !== 'desktop/src/main.rs') {
    return true;
  }
  return false;
}

/**
 * Evaluates diff coverage for changed production source lines present in LCOV.
 */
function evaluateDiffCoverage(changedFilesMap, lcovMap, minPct = 95) {
  const files = [];
  let totalExecutable = 0;
  let totalCovered = 0;

  for (const [relPath, lineSet] of [...changedFilesMap.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!isProductionSource(relPath)) continue;
    const fileCov = lcovMap.get(relPath);
    if (!fileCov) continue;

    let executable = 0;
    let covered = 0;
    const uncoveredLines = [];
    for (const lineNum of [...lineSet].sort((a, b) => a - b)) {
      if (!fileCov.has(lineNum)) continue; // blank, comment, type-only, or non-executable line
      executable++;
      if (fileCov.get(lineNum) > 0) {
        covered++;
      } else {
        uncoveredLines.push(lineNum);
      }
    }

    if (executable === 0) continue;
    totalExecutable += executable;
    totalCovered += covered;
    files.push({
      file: relPath,
      covered,
      executable,
      pct: Number(((covered / executable) * 100).toFixed(2)),
      uncoveredLines
    });
  }

  const pct = totalExecutable === 0 ? 100 : Number(((totalCovered / totalExecutable) * 100).toFixed(2));
  const passed = totalExecutable === 0 || pct >= minPct;
  return { passed, pct, minPct, covered: totalCovered, executable: totalExecutable, files };
}

function formatMarkdownSummary(result) {
  const badge = result.passed ? 'PASSED' : 'FAILED';
  const lines = [
    `### PR Diff Code Coverage Gate (${badge})`,
    ''
  ];
  if (result.executable === 0) {
    lines.push(`No executable production source lines changed in this diff — **passed (gate: ${result.minPct}%)**.`, '');
    return lines.join('\n');
  }
  lines.push(
    `**Changed lines covered:** **${result.pct.toFixed(1)}%** (${result.covered}/${result.executable}) · **Required:** ${result.minPct}%`,
    '',
    '| File | Changed Lines Covered | Uncovered Lines |',
    '|---|---:|---|'
  );
  for (const f of result.files) {
    const missed = f.uncoveredLines.length
      ? f.uncoveredLines.slice(0, 12).map((n) => `L${n}`).join(', ') + (f.uncoveredLines.length > 12 ? ', …' : '')
      : '—';
    lines.push(`| \`${f.file}\` | ${f.pct.toFixed(1)}% (${f.covered}/${f.executable}) | ${missed} |`);
  }
  lines.push('');
  return lines.join('\n');
}

function main() {
  const args = process.argv.slice(2);
  let base = null;
  let head = 'HEAD';
  let minPct = 95;
  let markdownOut = null;
  const lcovPaths = [];

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--base' && args[i + 1]) base = args[++i];
    else if (args[i] === '--head' && args[i + 1]) head = args[++i];
    else if (args[i] === '--min' && args[i + 1]) minPct = Number(args[++i]);
    else if (args[i] === '--lcov' && args[i + 1]) lcovPaths.push(args[++i]);
    else if (args[i] === '--markdown' && args[i + 1]) markdownOut = args[++i];
  }

  if (!base) {
    console.error('Usage: node scripts/check-diff-coverage.js --base <git-ref> [--head HEAD] [--min 95] --lcov <path>...');
    process.exit(2);
  }
  if (!lcovPaths.length) {
    console.error('At least one --lcov <path> is required');
    process.exit(2);
  }

  let diffText = '';
  try {
    diffText = execFileSync('git', ['diff', '--unified=0', '--no-color', `${base}...${head}`], {
      cwd: ROOT,
      encoding: 'utf-8',
      maxBuffer: 20 * 1024 * 1024
    });
  } catch (err) {
    // Fallback to two-dot diff when merge-base is unavailable (shallow clone).
    diffText = execFileSync('git', ['diff', '--unified=0', '--no-color', base, head], {
      cwd: ROOT,
      encoding: 'utf-8',
      maxBuffer: 20 * 1024 * 1024
    });
  }

  const changedMap = parseUnifiedDiff(diffText);
  const lcovMap = parseLcovFiles(lcovPaths);
  const result = evaluateDiffCoverage(changedMap, lcovMap, minPct);

  console.log('\nPR Diff Code Coverage Gate:');
  console.log('─'.repeat(72));
  if (result.executable === 0) {
    console.log(`No executable production source lines changed (gate: >= ${minPct}%) -> PASSED`);
  } else {
    for (const f of result.files) {
      const missed = f.uncoveredLines.length ? `  missed: ${f.uncoveredLines.slice(0, 10).join(', ')}` : '';
      console.log(`${f.file.padEnd(38)} ${f.pct.toFixed(1).padStart(5)}% (${f.covered}/${f.executable})${missed}`);
    }
    console.log('─'.repeat(72));
    console.log(`DIFF TOTAL: ${result.pct.toFixed(1)}% (${result.covered}/${result.executable}) — required >= ${minPct}% -> ${result.passed ? 'PASSED' : 'FAILED'}`);
  }
  console.log('─'.repeat(72));

  if (markdownOut) {
    const md = formatMarkdownSummary(result);
    fs.mkdirSync(path.dirname(path.resolve(ROOT, markdownOut)), { recursive: true });
    fs.writeFileSync(path.resolve(ROOT, markdownOut), md, 'utf-8');
  }

  if (!result.passed) {
    console.error(`\nMerge blocked: PR diff coverage ${result.pct.toFixed(1)}% is below required ${minPct}%. Add tests covering the uncovered changed lines above.`);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  parseLcovFiles,
  parseUnifiedDiff,
  isProductionSource,
  evaluateDiffCoverage,
  formatMarkdownSummary
};
