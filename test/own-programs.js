const fs = require('node:fs');
const path = require('node:path');
const { processRows } = require('../src/platform');

function stopOwnPrograms(programs, stop = (pid) => process.kill(pid, 'SIGKILL')) {
  const rows = programs.length ? processRows(true) : new Map();
  for (const { pid, start, name } of programs) {
    const row = rows.get(pid);
    if (!row || (name ? !row.command.includes(name) : !start || row.start !== start)) continue;
    try {
      stop(pid);
    } catch (err) {}
  }
}

function recordedTasks(logs) {
  const read = (file) => {
    try {
      return fs.readFileSync(path.join(logs, file), 'utf-8').trim();
    } catch (err) {
      return '';
    }
  };
  let files = [];
  try {
    files = fs.readdirSync(logs);
  } catch (err) {}
  return files.filter((file) => file.endsWith('.pid')).map((file) => ({ pid: Number(read(file)), start: read(file.replace(/\.pid$/, '.start')) }));
}

module.exports = { recordedTasks, stopOwnPrograms };
