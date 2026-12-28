const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const CHANGES_LIMIT = 2000;
const STAT_PATHS_LIMIT = 200;
const GIT_FLAGS = ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.quotePath=false'];

function git(cwd, args) {
  try {
    return execFileSync('git', [...GIT_FLAGS, '-C', cwd, ...args], { encoding: 'utf-8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (err) {
    return null;
  }
}

function fingerprint(file) {
  try {
    const stat = fs.lstatSync(file);
    return `${stat.size}:${stat.mtimeMs}`;
  } catch (err) {
    return 'missing';
  }
}

function snapshotWorkspace(cwd) {
  const top = git(cwd, ['rev-parse', '--show-toplevel']);
  if (top === null) return null;
  const root = top.replace(/\r?\n$/, '');
  const listed = git(cwd, ['status', '--porcelain', '-z', '--untracked-files=all'])
    ?? git(cwd, ['status', '--porcelain', '-z', '--untracked-files=normal']);
  if (listed === null) return null;
  const files = new Map();
  const fields = listed.split('\0');
  for (let i = 0; i < fields.length; i++) {
    if (!fields[i]) continue;
    const state = fields[i].slice(0, 2);
    const name = fields[i].slice(3);
    if (/[RC]/.test(state)) i++;
    files.set(name, { state, mark: `${state} ${fingerprint(path.join(root, name))}` });
  }
  return { root, files };
}

function describeChanges(cwd, before) {
  const after = snapshotWorkspace(cwd);
  if (!after) return '';
  const known = before ? before.files : new Map();
  const changed = [...after.files].filter(([name, file]) => known.get(name)?.mark !== file.mark);
  const cleared = [...known.keys()].filter((name) => !after.files.has(name));
  const lines = [
    ...changed.map(([name, file]) => `${file.state} ${name}`),
    ...cleared.map((name) => `-- ${name} (had uncommitted changes before the task, has none now)`)
  ];
  if (!lines.length) return '';
  const sections = [lines.join('\n')];
  const tracked = changed.filter(([, file]) => file.state !== '??').map(([name]) => name);
  if (tracked.length && tracked.length <= STAT_PATHS_LIMIT) {
    const stat = git(after.root, ['diff', '--stat', '--', ...tracked]);
    if (stat && stat.trim()) {
      sections.push(stat.trimEnd());
      if (tracked.some((name) => known.has(name))) sections.push('Line counts include edits made before the task.');
    }
  }
  return sections.join('\n\n').slice(0, CHANGES_LIMIT);
}

module.exports = { snapshotWorkspace, describeChanges };
