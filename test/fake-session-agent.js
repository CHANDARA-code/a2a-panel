const fs = require('fs');
const { spawn } = require('child_process');

const argv = process.argv.slice(2);

function optionValue(flag) {
  const index = argv.indexOf(flag);
  return index !== -1 && index + 1 < argv.length ? argv[index + 1] : null;
}

function findNotify() {
  for (let i = 0; i < argv.length - 1; i++) {
    if (argv[i] === '-c' && argv[i + 1].startsWith('notify=')) {
      return JSON.parse(argv[i + 1].slice('notify='.length));
    }
  }
  return null;
}

const settingsRaw = optionValue('--settings');
const settings = settingsRaw ? JSON.parse(settingsRaw) : null;
const notifyCmd = findNotify();
const mode = settings ? 'claude' : notifyCmd ? 'codex' : 'agy';
const sessionId = optionValue('--session-id') || optionValue('--resume') || (argv[0] === 'resume' && argv[1]) || process.env.FAKE_SESSION_CONVERSATION_ID || 'fake-conv-12345678';

if (process.env.FAKE_SESSION_LOG) {
  fs.appendFileSync(process.env.FAKE_SESSION_LOG, `${JSON.stringify({ mode, argv, sessionId, env: { A2A_SESSION_ID: process.env.A2A_SESSION_ID || null, A2A_SESSION_NAME: process.env.A2A_SESSION_NAME || null, HOME: process.env.HOME || null, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR || null, CODEX_HOME: process.env.CODEX_HOME || null } })}\n`);
}

const FOOTERS = {
  claude: { manual: '⏸ manual mode on', acceptEdits: '⏵⏵ accept edits on', plan: '⏸ plan mode on', auto: '⏵⏵ auto mode on', bypassPermissions: '⏵⏵ bypass permissions on' },
  agy: { auto: 'auto · Fake · high', plan: 'plan · Fake · high', manual: 'Fake · high', 'accept-edits': 'accept-edits · Fake · high' }
};
const startedFree = argv.includes('--dangerously-skip-permissions');
const cycle = Object.keys(FOOTERS[mode] || {}).filter((name) => (name !== 'bypassPermissions' || startedFree));
const offersAuto = () => !fs.existsSync(`${process.env.FAKE_SESSION_LOG}.no-auto`);
let permissionMode = mode === 'claude' ? (startedFree ? 'bypassPermissions' : optionValue('--permission-mode')) : startedFree ? 'auto' : optionValue('--mode');
if (permissionMode === 'default') permissionMode = 'manual';
const showMode = () => cycle.length && process.stdout.write(`${mode === 'agy' ? '? for shortcuts        ' : '  '}${FOOTERS[mode][permissionMode]}${mode === 'claude' ? ' (shift+tab to cycle) · ← for agents   ◐ medium · /effort' : ''}\r\n`);

function nextMode() {
  const offered = cycle.filter((name) => name !== 'auto' || offersAuto());
  permissionMode = offered[(offered.indexOf(permissionMode) + 1) % offered.length];
  setTimeout(showMode, 30);
}

let hookChain = Promise.resolve();

function runClaudeHook(event, payload) {
  const groups = settings && settings.hooks && settings.hooks[event];
  if (!Array.isArray(groups) || !groups.length) return Promise.resolve();
  const cmd = groups[0] && groups[0].hooks && groups[0].hooks[0] && groups[0].hooks[0].command;
  if (!cmd) return Promise.resolve();
  const body = JSON.stringify({ session_id: sessionId, permission_mode: permissionMode === 'manual' ? 'default' : permissionMode, ...(optionValue('--effort') ? { effort: { level: optionValue('--effort') } } : {}), ...payload });
  hookChain = hookChain.then(() => new Promise((resolve) => {
    const child = spawn('/bin/sh', ['-c', cmd], { stdio: ['pipe', 'ignore', 'ignore'], env: process.env });
    child.on('error', () => resolve());
    child.on('close', () => resolve());
    child.stdin.on('error', () => {});
    child.stdin.end(body);
  }));
  return hookChain;
}

function runCodexNotify(payload) {
  if (!Array.isArray(notifyCmd) || !notifyCmd.length) return Promise.resolve();
  const [bin, ...args] = notifyCmd;
  const body = JSON.stringify({ 'thread-id': sessionId, ...payload });
  hookChain = hookChain.then(() => new Promise((resolve) => {
    const child = spawn(bin, [...args, body], { stdio: 'ignore', env: process.env });
    child.on('error', () => resolve());
    child.on('close', () => resolve());
  }));
  return hookChain;
}

let pendingTimer = null;
let pendingPermission = null;
let pendingChild = null;
let busyInterval = null;

function clearPending() {
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  if (busyInterval) {
    clearInterval(busyInterval);
    busyInterval = null;
  }
  if (pendingChild) {
    try {
      pendingChild.kill('SIGTERM');
    } catch (err) {}
    pendingChild = null;
  }
  pendingPermission = null;
}

function extractRule(text) {
  const lines = text.split('\n');
  const ruleLine = lines.find((line) => line.startsWith('RULE:'));
  return ruleLine ? ruleLine.slice(5).trim() : null;
}

function handleClaudePrompt(text) {
  clearPending();
  const rule = extractRule(text);
  runClaudeHook('UserPromptSubmit', {});
  if (rule === 'echo-raw') {
    process.stdout.write(`Echo: ${text}\r\n`);
    runClaudeHook('Stop', { last_assistant_message: text });
    return;
  }
  if (rule === 'secret') {
    const leak = 'Result token sk-1234567890abcdef1234567890 done';
    process.stdout.write(`${leak}\r\n`);
    runClaudeHook('Stop', { last_assistant_message: leak });
    return;
  }
  if (rule === 'quiet') {
    process.stdout.write('working quietly...\r\n');
    return;
  }
  if (rule && rule.startsWith('exit ')) {
    const code = Number(rule.slice(5).trim()) || 0;
    hookChain.then(() => process.exit(code));
    return;
  }
  if (rule && rule.startsWith('fail ')) {
    const reason = rule.slice(5).trim();
    process.stdout.write(`Error: ${reason}\r\n`);
    runClaudeHook('StopFailure', { error: reason, error_details: reason, last_assistant_message: reason });
    return;
  }
  if (rule && rule.startsWith('delay ')) {
    const match = rule.match(/^delay\s+(\d+)\s*([\s\S]*)$/);
    const ms = match ? Number(match[1]) : 300;
    const reply = match && match[2] ? match[2].trim() : 'delayed done';
    process.stdout.write(`working ${ms}ms...\r\n`);
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      process.stdout.write(`${reply}\r\n`);
      runClaudeHook('Stop', { last_assistant_message: reply });
    }, ms);
    return;
  }
  if (rule && rule.startsWith('permission ')) {
    const tool = rule.slice(11).trim() || 'Bash';
    process.stdout.write(`Allow ${tool}? [y/n]\r\n`);
    runClaudeHook('PermissionRequest', { tool_name: tool });
    pendingPermission = { kind: 'permission', tool };
    return;
  }
  if (rule && rule.startsWith('notify-blocked ')) {
    const msg = rule.slice(15).trim() || 'Needs input';
    process.stdout.write(`${msg}\r\n`);
    runClaudeHook('Notification', { notification_type: 'permission_prompt', message: msg });
    pendingPermission = { kind: 'notify', tool: 'Bash' };
    return;
  }
  if (rule && rule.startsWith('delegate ')) {
    const rest = rule.slice(9).trim();
    const space = rest.indexOf(' ');
    const target = space === -1 ? rest : rest.slice(0, space);
    const task = space === -1 ? 'hello' : rest.slice(space + 1).trim();
    const cli = process.env.A2A_PANEL_CLI;
    const child = spawn(process.execPath, [cli, 'session', 'send', target, task], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    pendingChild = child;
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { out += chunk.toString('utf8'); });
    child.on('close', (code) => {
      if (pendingChild === child) pendingChild = null;
      const answer = `delegated(${code}): ${out.trim()}`;
      process.stdout.write(`${answer}\r\n`);
      runClaudeHook('Stop', { last_assistant_message: answer });
    });
    return;
  }
  const answer = `Answer: ${text}`;
  process.stdout.write(`${answer}\r\n`);
  runClaudeHook('Stop', { last_assistant_message: answer });
}

function handleCodexPrompt(text) {
  clearPending();
  const rule = extractRule(text);
  if (rule === 'quiet') {
    process.stdout.write('Allow command?\r\n❯ 1. Yes\r\n  2. No\r\nEnter to confirm\r\n');
    return;
  }
  if (rule === 'silent') {
    process.stdout.write('codex silent answer\r\n');
    return;
  }
  if (rule && rule.startsWith('exit ')) {
    process.exit(Number(rule.slice(5).trim()) || 0);
  }
  if (rule && rule.startsWith('delay ')) {
    const match = rule.match(/^delay\s+(\d+)\s*([\s\S]*)$/);
    const ms = match ? Number(match[1]) : 300;
    const reply = match && match[2] ? match[2].trim() : 'codex delayed';
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      process.stdout.write(`${reply}\r\n`);
      runCodexNotify({ type: 'agent-turn-complete', 'last-assistant-message': reply });
    }, ms);
    return;
  }
  const answer = `Codex: ${text}`;
  process.stdout.write(`${answer}\r\n`);
  runCodexNotify({ type: 'agent-turn-complete', 'last-assistant-message': answer });
}

function handleAgyPrompt(text) {
  clearPending();
  const rule = extractRule(text);
  if (rule && rule.startsWith('exit ')) {
    process.exit(Number(rule.slice(5).trim()) || 0);
  }
  if (rule === 'busy') {
    let count = 0;
    busyInterval = setInterval(() => {
      count++;
      process.stdout.write(`step ${count}\r\n`);
      if (count >= 12) {
        clearInterval(busyInterval);
        busyInterval = null;
        process.stdout.write('Agy busy finished\r\n');
      }
    }, 200);
    return;
  }
  process.stdout.write(`Agy answer: ${text}\r\n`);
}

function submitPrompt(raw) {
  const text = raw.replace(/\r\n?/g, '\n').trim();
  if (!text) return;
  if (mode === 'claude') handleClaudePrompt(text);
  else if (mode === 'codex') handleCodexPrompt(text);
  else handleAgyPrompt(text);
}

function approvePermission() {
  const perm = pendingPermission;
  pendingPermission = null;
  if (perm.kind === 'notify') {
    process.stdout.write('resuming after failure\r\n');
    runClaudeHook('PostToolUseFailure', { tool_name: perm.tool });
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      process.stdout.write('Continued\r\n');
      runClaudeHook('Stop', { last_assistant_message: 'Continued' });
    }, 80);
    return;
  }
  process.stdout.write(`Running ${perm.tool}\r\n`);
  runClaudeHook('PostToolUse', { tool_name: perm.tool });
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    const answer = `Approved ${perm.tool}`;
    process.stdout.write(`${answer}\r\n`);
    runClaudeHook('Stop', { last_assistant_message: answer });
  }, 200);
}

if (process.stdin.isTTY && typeof process.stdin.setRawMode === 'function') {
  process.stdin.setRawMode(true);
}
process.stdin.setEncoding('utf8');
process.stdin.resume();

let inputStream = '';
let inPaste = false;
let buffer = '';

let escapeTimer = null;

function loneEscape() {
  if (inputStream !== '\x1b') return;
  inputStream = '';
  processPlain('\x1b');
}

process.stdin.on('data', (chunk) => {
  clearTimeout(escapeTimer);
  escapeTimer = setTimeout(loneEscape, 60);
  inputStream += chunk;
  while (inputStream.length) {
    if (inPaste) {
      const end = inputStream.indexOf('\x1b[201~');
      if (end !== -1) {
        buffer += inputStream.slice(0, end);
        inputStream = inputStream.slice(end + 6);
        inPaste = false;
        continue;
      }
      if (inputStream.length > 6 && !inputStream.includes('\x1b')) {
        buffer += inputStream;
        inputStream = '';
      }
      break;
    }
    const start = inputStream.indexOf('\x1b[200~');
    if (start === 0) {
      inputStream = inputStream.slice(6);
      inPaste = true;
      continue;
    }
    if (start > 0) {
      const prefix = inputStream.slice(0, start);
      inputStream = inputStream.slice(start);
      processPlain(prefix);
      continue;
    }
    if (inputStream.startsWith('\x1b') && inputStream.length < 6 && '\x1b[200~'.startsWith(inputStream)) {
      break;
    }
    const plain = inputStream;
    inputStream = '';
    processPlain(plain);
  }
});

let menuChoice = process.env.FAKE_SESSION_LOG && fs.existsSync(`${process.env.FAKE_SESSION_LOG}.menu`) ? 1 : 0;
if (menuChoice) process.stdout.write('Update available!\r\n❯ 1. Update now\r\n  2. Skip\r\nPress enter to continue\r\n');

function answerMenu(text) {
  if (text === '\x1b[B') menuChoice = 2;
  const chosen = /^[12]$/.test(text) ? Number(text) : text === '\r' ? menuChoice : 0;
  if (!chosen) return;
  menuChoice = 0;
  process.stdout.write(`\x1b[2J\x1b[Hchose ${chosen}\r\n❯ \r\n`);
}

function processPlain(text) {
  if (text === '\x1b[Z' && cycle.length && !menuChoice && !pendingPermission) {
    nextMode();
    return;
  }
  if (menuChoice) {
    answerMenu(text);
    return;
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\x03') {
      clearPending();
      buffer = '';
      process.stdout.write('^C\r\n');
      if (mode === 'claude') runClaudeHook('Interrupt', {});
      continue;
    }
    if (pendingPermission && (ch === 'y' || ch === 'Y' || ch === '\r' || ch === '\n')) {
      approvePermission();
      continue;
    }
    if (pendingPermission && (ch === 'n' || ch === 'N' || ch === '\x1b')) {
      clearPending();
      process.stdout.write('Denied\r\n');
      if (mode === 'claude') runClaudeHook('Interrupt', {});
      continue;
    }
    if (ch === '\x1b') {
      if (!pendingTimer) continue;
      clearPending();
      process.stdout.write('Interrupted\r\n');
      if (mode === 'claude') runClaudeHook('Interrupt', {});
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      const line = buffer;
      buffer = '';
      submitPrompt(line);
      continue;
    }
    buffer += ch;
  }
}

for (const signal of ['SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    clearPending();
    process.exit(0);
  });
}

if (mode === 'claude') {
  process.stdout.write('\x1b[?2004h');
  if (process.env.FAKE_SESSION_TRUST_PROMPT === '1') {
    process.stdout.write('Do you trust this folder?\r\n❯ 1. Yes\r\n  2. No\r\nEnter to confirm\r\n');
  } else {
    process.stdout.write('fake-claude ready\r\n');
    showMode();
    runClaudeHook('SessionStart', {});
  }
} else if (mode === 'codex') {
  process.stdout.write('\x1b[?2004h');
  process.stdout.write('fake-codex ready\r\n');
} else {
  process.stdout.write('\x1b[?2004h');
  if (process.env.FAKE_SESSION_SILENT_START !== '1') {
    process.stdout.write('fake-agy ready\r\n');
    showMode();
  }
}
