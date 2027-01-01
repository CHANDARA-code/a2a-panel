#!/usr/bin/env node

const path = require('path');
const fs = require('fs');
const http = require('http');
const { spawn } = require('child_process');
const { DATA_DIR, PACKAGE_ROOT } = require('./config');
const { getAgentCard, runAgyTask, cancelTask, activeTasks, readUsageTotals } = require('./dispatcher');
const presets = require('./presets');
const autostart = require('./autostart');
const accounts = require('./accounts');
const providers = require('./providers');
const teams = require('./teams');
const settings = require('./settings');
const out = require('./cli-output');
const { execFileSyncCommand, isWindows, processExists, processRow, killProcessTree } = require('./platform');

const PORT = parseInt(process.env.A2A_PORT || '5188', 10);
const HOST = process.env.A2A_HOST || '127.0.0.1';
const PKG_VERSION = require('../package.json').version;
const PID_FILE = path.join(DATA_DIR, 'server.pid');
const OPEN_COMMAND = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const SERVER_SERVICE_NAME = 'antigravity-a2a-protocol-server';
const START_TIMEOUT_MS = 10000;
const STOP_TIMEOUT_MS = 5000;
const POLL_INTERVAL_MS = 100;
const PORT_RELEASE_MS = 3000;
const IN_DOCKER = process.env.A2A_DOCKER === '1';
const SERVER_COMMAND = /(a2a-panel|agy-bridge)[\\/]server\.js/;

const HELP_SECTIONS = [
  {
    title: 'Start here',
    commands: [
      ['a2a-panel status', 'Show server status, agents and active work'],
      ['a2a-panel dashboard [--no-open]', 'Open the web panel in your browser'],
      ['a2a-panel doctor', 'Check Node.js, CLIs, sign-in and Claude Code setup'],
      ['a2a-panel init [--dry-run]', 'Register A2A Panel as an MCP server in Claude Code'],
      ['a2a-panel list', 'List available developer roles and specialties']
    ]
  },
  {
    title: 'Tasks',
    commands: [
      ['a2a-panel run <role> "<prompt>"', 'Dispatch a task to a developer role'],
      ['a2a-panel tasks', 'List running and recent tasks (alias: ps)'],
      ['a2a-panel logs [taskId] [-f]', 'Show or stream logs of a task'],
      ['a2a-panel usage [--days N]', 'Show token usage, quota windows and budgets']
    ],
    note: 'Run options: --workspace, --mode, --effort, --async, --preset, --account'
  },
  {
    title: 'Accounts',
    commands: [
      ['a2a-panel accounts [list]', 'List accounts and sign-in status'],
      ['a2a-panel accounts add <id> --provider <p>', 'Add an account (agy, claude, codex)'],
      ['a2a-panel accounts add <id> --service <s>', 'Add an API key account (stdin or A2A_API_KEY)'],
      ['a2a-panel accounts duplicate <id>', 'Use one sign-in for more agents (--count, --model)'],
      ['a2a-panel accounts key <id>', 'Replace an API key (--base-url, --fast-model)'],
      ['a2a-panel accounts services', 'List supported API providers and local gateways'],
      ['a2a-panel accounts budget <id>', 'Set or clear a token budget (--period, --tokens)'],
      ['a2a-panel accounts login <id>', 'Sign in to an account in this terminal'],
      ['a2a-panel accounts check <id>', 'Check account sign-in status'],
      ['a2a-panel accounts token <id>', 'Save a one-year Claude token (--remove)'],
      ['a2a-panel accounts logout <id>', 'Sign out of an account (Claude Code, Codex)'],
      ['a2a-panel accounts delete <id>', 'Delete an account and its isolated profile']
    ]
  },
  {
    title: 'Teams',
    commands: [
      ['a2a-panel teams [list]', 'List configured developer teams'],
      ['a2a-panel teams show <id>', 'Show team leader, members and settings'],
      ['a2a-panel teams templates', 'List starter team templates'],
      ['a2a-panel teams new <id> --template <t>', 'Create a team from a template'],
      ['a2a-panel teams new <id> --file <f>', 'Create a team from a JSON file'],
      ['a2a-panel teams delete <id>', 'Delete a team'],
      ['a2a-panel teams run <id> "<goal>"', 'Run a team on a goal (--workspace, --plan)'],
      ['a2a-panel teams runs', 'List recent team runs'],
      ['a2a-panel teams execute <runId>', 'Execute a planned team run']
    ]
  },
  {
    title: 'Presets',
    commands: [
      ['a2a-panel presets [list]', 'List preference presets'],
      ['a2a-panel presets show <id>', 'Print a preset\'s markdown files'],
      ['a2a-panel presets templates', 'List starter preset templates'],
      ['a2a-panel presets new <id>', 'Create a preset (--template <t> | --from <id>)'],
      ['a2a-panel presets default <id|none>', 'Set or clear the default preset'],
      ['a2a-panel presets delete <id>', 'Delete a preset']
    ]
  },
  {
    title: 'Sessions',
    commands: [
      ['a2a-panel session list', 'Show all terminal sessions'],
      ['a2a-panel session new <type> <name>', 'Start a session (shell, claude, codex, agy)'],
      ['a2a-panel session open <name>', 'Attach to a session (Ctrl-] leaves it running)'],
      ['a2a-panel session send <name> "<text>"', 'Send text or hand over a task (--no-wait)'],
      ['a2a-panel session read <name> [--lines N]', 'Show the latest answer and end of the screen'],
      ['a2a-panel session stop <name>', 'Stop a running session'],
      ['a2a-panel session resume <name>', 'Continue a stopped session'],
      ['a2a-panel session delete <name>', 'Delete a stopped session'],
      ['a2a-panel session notes [add "<text>"]', 'Read or add notes shared in this folder']
    ]
  },
  {
    title: 'Plugins',
    commands: [
      ['a2a-panel plugin list', 'Show installed plugins and market offers'],
      ['a2a-panel plugin install <id>', 'Install or update a plugin from the market'],
      ['a2a-panel plugin remove <id>', 'Remove an installed plugin'],
      ['a2a-panel plugin market add <owner/repo>', 'Add the plugin market of another developer'],
      ['a2a-panel plugin create <id>', 'Make your own plugin. "a2a-panel plugin" shows all commands']
    ]
  },
  {
    title: 'Server',
    commands: [
      ['a2a-panel server start', 'Start the server in the background'],
      ['a2a-panel server stop', 'Stop the background server'],
      ['a2a-panel server restart', 'Restart the server'],
      ['a2a-panel server run', 'Run the server in the foreground'],
      ['a2a-panel autostart [status]', 'Show whether the server starts at login'],
      ['a2a-panel autostart enable', 'Start the server and panel at login'],
      ['a2a-panel autostart disable', 'Stop starting the server at login']
    ]
  },
  {
    title: 'Other',
    commands: [
      ['a2a-panel update [--check]', 'Install the newest version (alias: upgrade)'],
      ['a2a-panel mcp', 'Run the MCP server for Claude Code (stdio)'],
      ['a2a-panel version', 'Print the A2A Panel version'],
      ['a2a-panel help', 'Show this help']
    ]
  }
];

function renderHelpSections(sections, title, subtitle) {
  const style = out.createOutput();
  const width = Math.max(...sections.flatMap((s) => s.commands.map(([cmd]) => style.visibleLength(cmd))));
  const lines = ['', style.heading(title)];
  if (subtitle) lines.push(style.dim(subtitle));
  for (const section of sections) {
    lines.push('', style.heading(section.title));
    lines.push(style.commands(section.commands, { indent: '  ', gap: 2, minWidth: width }));
    if (section.note) lines.push(`  ${style.dim(section.note)}`);
  }
  lines.push('');
  return lines.join('\n');
}

function showHelp() {
  console.log(renderHelpSections(
    HELP_SECTIONS,
    `A2A Panel ${PKG_VERSION}`,
    'Delegate coding work across Antigravity, Claude Code and Codex agents.'
  ));
}

function showServerHelp() {
  const serverSection = HELP_SECTIONS.find((section) => section.title === 'Server');
  console.log(renderHelpSections(
    [serverSection],
    `A2A Panel ${PKG_VERSION}`,
    'Manage the background server and login service.'
  ));
}

async function handleList() {
  const style = out.createOutput();
  const card = getAgentCard();
  const roles = card.skills || card.roles || [];
  const width = style.terminalWidth();
  const idWidth = Math.max(0, ...roles.map((r) => style.visibleLength(r.id)));
  const lines = ['', style.heading(`A2A Panel roles (${roles.length})`)];
  for (const role of roles) {
    lines.push('', `  ${style.padEnd(style.cyan(style.bold(role.id)), idWidth)}  ${role.name}`);
    if (role.description) {
      lines.push(style.dim(style.wrapText(role.description, Math.min(width, 96), '    ')));
    }
  }
  lines.push(
    '',
    `  ${style.heading('Next')}`,
    style.commands([['a2a-panel run <role> "<prompt>"', 'dispatch a task to a role']], { indent: '    ', gap: 3 }),
    ''
  );
  console.log(lines.join('\n'));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function hostForUrl(host) {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

function serverUrl(pathname = '') {
  return `http://${hostForUrl(HOST)}:${PORT}${pathname}`;
}

function hostDescription() {
  return LOOPBACK_HOSTS.has(HOST)
    ? `${HOST}:${PORT}, only reachable from this computer`
    : `${HOST}:${PORT}`;
}

function loginServiceName() {
  const kind = autostart.platform();
  if (kind === 'launchd') return autostart.LABEL;
  if (kind === 'startup') return autostart.STARTUP_FILE;
  return autostart.UNIT;
}

function probeServer(timeoutMs = 1200) {
  return new Promise((resolve) => {
    let settled = false;
    let connected = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const req = http.get({ hostname: HOST, port: PORT, path: '/health', timeout: timeoutMs }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        if (res.statusCode === 200) {
          try {
            const parsed = JSON.parse(body);
            if (parsed && parsed.service === SERVER_SERVICE_NAME) {
              finish({ state: 'ours', data: parsed });
              return;
            }
          } catch (err) {}
        }
        finish({ state: 'other', answered: true });
      });
    });
    req.on('socket', (socket) => {
      socket.once('connect', () => { connected = true; });
    });
    req.on('timeout', () => {
      req.destroy();
      finish({ state: connected ? 'other' : 'free' });
    });
    req.on('error', (err) => {
      if (err && err.code === 'ECONNREFUSED') {
        finish({ state: 'free' });
        return;
      }
      if (connected || (err && (err.code === 'ECONNRESET' || err.code === 'HPE_INVALID_CONSTANT'))) {
        finish({ state: 'other' });
        return;
      }
      finish({ state: 'free' });
    });
  });
}

async function probePort() {
  const deadline = Date.now() + PORT_RELEASE_MS;
  let probe = await probeServer();
  while (probe.state === 'other' && !probe.answered && Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    probe = await probeServer();
  }
  return probe;
}

function fetchJson(pathname, timeoutMs = 400) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const req = http.get({ hostname: HOST, port: PORT, path: pathname, timeout: timeoutMs }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        if (res.statusCode !== 200) return finish(null);
        try {
          finish(JSON.parse(body));
        } catch (err) {
          finish(null);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      finish(null);
    });
    req.on('error', () => finish(null));
  });
}

function safeFileSize(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch (err) {
    return 0;
  }
}

function readAddedErrorLines(filePath, startOffset = 0, maxLines = 8) {
  try {
    const size = fs.statSync(filePath).size;
    const from = size >= startOffset ? startOffset : 0;
    const length = size - from;
    if (length <= 0) return [];
    const readLen = Math.min(length, 65536);
    const readFrom = size - readLen;
    const buf = Buffer.alloc(readLen);
    const fd = fs.openSync(filePath, 'r');
    try {
      fs.readSync(fd, buf, 0, readLen, readFrom);
    } finally {
      fs.closeSync(fd);
    }
    return buf
      .toString('utf-8')
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line.trim().length > 0)
      .slice(-maxLines);
  } catch (err) {
    return [];
  }
}

function readPidFile() {
  try {
    const raw = fs.readFileSync(PID_FILE, 'utf-8').trim();
    const pid = parseInt(raw, 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch (err) {
    return null;
  }
}

function savedServer(probe) {
  const pid = readPidFile();
  if (!pid || !processExists(pid)) return { state: fs.existsSync(PID_FILE) ? 'stale' : 'none', pid };
  if (probe.state === 'ours' && probe.data.pid) return { state: probe.data.pid === pid ? 'ours' : 'stale', pid };
  const row = processRow(pid);
  if (!row || !row.command) return { state: 'unknown', pid };
  const ours = row.command.includes(path.join(PACKAGE_ROOT, 'server.js')) || SERVER_COMMAND.test(row.command);
  return { state: ours ? 'ours' : 'stale', pid };
}

function otherPortCommand(command) {
  const port = PORT === 5190 ? 5191 : 5190;
  return isWindows ? `$env:A2A_PORT=${port}; ${command}` : `A2A_PORT=${port} ${command}`;
}

function removePidFile(expectedPid) {
  try {
    if (!fs.existsSync(PID_FILE)) return;
    if (expectedPid !== undefined && readPidFile() !== expectedPid) return;
    fs.unlinkSync(PID_FILE);
  } catch (err) {}
}

function formatAgents(style) {
  let list;
  try {
    list = accounts.listAccounts();
  } catch (err) {
    return null;
  }
  const order = ['claude', 'codex', 'agy'];
  const byProvider = new Map();
  for (const acc of list) {
    if (!acc || !acc.provider) continue;
    const state = acc.status && acc.status.state;
    const prev = byProvider.get(acc.provider);
    if (state === 'signed-in') {
      byProvider.set(acc.provider, 'signed-in');
    } else if (state === 'signed-out' && prev !== 'signed-in') {
      byProvider.set(acc.provider, 'signed-out');
    } else if (state === 'error' && prev !== 'signed-in' && prev !== 'signed-out') {
      byProvider.set(acc.provider, 'error');
    } else if (!prev) {
      byProvider.set(acc.provider, 'unknown');
    }
  }
  const keys = [...new Set([...order, ...byProvider.keys()])].filter((k) => byProvider.has(k));
  const signedIn = [];
  const signedOut = [];
  const errored = [];
  for (const key of keys) {
    const name = (providers.PROVIDERS[key] && providers.PROVIDERS[key].name) || key;
    const state = byProvider.get(key);
    if (state === 'signed-in') signedIn.push(name);
    else if (state === 'signed-out') signedOut.push(name);
    else if (state === 'error') errored.push(name);
  }
  const parts = [];
  if (signedIn.length) parts.push(`${signedIn.join(', ')} signed in`);
  if (signedOut.length) parts.push(`${signedOut.join(', ')} signed out`);
  if (errored.length) parts.push(`${errored.join(', ')} error`);
  return parts.length ? parts.join(style.sep) : null;
}

async function getTelegramSummary(serverOnline) {
  if (serverOnline) {
    const live = await fetchJson('/api/telegram/status', 350);
    const st = live && live.status;
    if (st && typeof st.state === 'string') {
      if (st.state === 'listening') return st.bot ? `on (@${st.bot})` : 'on';
      return st.state;
    }
  }
  try {
    const enabled = settings.get('A2A_TELEGRAM_ENABLED');
    if (!enabled) return 'off';
    const configured = Boolean(settings.get('A2A_TELEGRAM_BOT_TOKEN') && settings.get('A2A_TELEGRAM_CHAT_ID'));
    return configured ? 'on' : 'incomplete';
  } catch (err) {
    return null;
  }
}

function within(promise, ms) {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); });
  return Promise.race([promise, late]).catch(() => null).finally(() => clearTimeout(timer));
}

async function getSessionsSummary() {
  const { SESSIONS_DIR } = require('./session-paths');
  if (!fs.existsSync(SESSIONS_DIR)) return null;
  const conn = await within(require('./session-client').connect({ start: false }), 300);
  if (!conn) return null;
  const hello = await within(conn.request('hello'), 300);
  conn.close();
  return hello && hello.live > 0 ? `${hello.live} open` : null;
}

const DOCKER_COMMANDS = [
  ['docker compose logs -f', 'follow the log'],
  ['docker compose restart', 'restart the server'],
  ['docker compose down', 'stop the server, your data stays']
];

async function printServerPanel({ state, health, managed, pid, showStatusHint = true, showUptime = false }) {
  const style = out.createOutput();
  const [telegramState, sessionsSummary] = await Promise.all([
    getTelegramSummary(true),
    getSessionsSummary()
  ]);
  const agents = formatAgents(style);
  const running = health && health.panelVersion;
  const oldServer = `The server is ${running ? `version ${running}` : 'an older version'}, this command is ${PKG_VERSION}. Run "a2a-panel server restart" to update it.`;
  const effectivePid = (health && health.pid) || pid || (managed ? autostart.status().pid : readPidFile());
  const serviceLabel = IN_DOCKER ? 'Docker container' : managed
    ? `login service (${loginServiceName()})${effectivePid ? `, PID ${effectivePid}` : ''}`
    : `background process${effectivePid ? `, PID ${effectivePid}` : ''}`;
  const uptimeVal = showUptime && health && typeof health.uptime === 'number' && health.uptime >= 1
    ? style.duration(health.uptime)
    : null;
  const tasksVal = health && health.activeTaskCount > 0 ? `${health.activeTaskCount} running` : null;
  const logFile = managed ? autostart.logFiles().out : path.join(DATA_DIR, 'server.log');

  const fieldBlock = style.fields([
    ['Panel', serverUrl('/dashboard')],
    ['Host', hostDescription()],
    ['Service', serviceLabel],
    ['Uptime', uptimeVal],
    ['Agents', agents],
    ['Telegram', telegramState],
    ['Sessions', sessionsSummary],
    ['Tasks', tasksVal],
    ['Logs', IN_DOCKER ? 'docker compose logs' : style.homePath(logFile)]
  ]);

  const nextCommands = IN_DOCKER ? DOCKER_COMMANDS : [
    ['a2a-panel dashboard', 'open the panel in your browser'],
    showStatusHint
      ? ['a2a-panel status', 'see what is running']
      : ['a2a-panel tasks', 'list running and recent tasks'],
    ['a2a-panel server stop', 'stop the server'],
    !managed ? ['a2a-panel autostart enable', 'start it at every login'] : null
  ];

  const lines = [
    '',
    style.ok(`A2A Panel ${running ? `${running} ` : ''}${state}`),
    ...(running === PKG_VERSION ? [] : ['', `  ${style.warn(oldServer)}`]),
    '',
    fieldBlock,
    '',
    `  ${style.heading('Next')}`,
    style.commands(nextCommands, { indent: '    ', gap: 3 }),
    ''
  ];
  console.log(lines.join('\n'));
}

function printPortInUseAndExit() {
  const errOut = out.forStream(process.stderr);
  const command = autostart.isInstalled() ? 'a2a-panel autostart enable' : 'a2a-panel server start';
  const lines = [
    '',
    errOut.fail(`Port ${PORT} is used by another program`),
    '',
    `  ${errOut.heading('Choose another port')}`,
    errOut.commands([[otherPortCommand(command), 'start on a different port']], { indent: '    ', gap: 3 }),
    ''
  ];
  console.error(lines.join('\n'));
  process.exit(1);
}

function printStartFailureAndExit({ reason, exitCode, errLogPath, errOffset, detail }) {
  const errOut = out.forStream(process.stderr);
  let headline = 'A2A Panel failed to start';
  if (reason === 'exited') {
    headline = exitCode !== null && exitCode !== undefined
      ? `A2A Panel failed to start (exited with code ${exitCode})`
      : 'A2A Panel exited before becoming ready';
  } else if (reason === 'timeout') {
    headline = `A2A Panel did not answer within ${Math.round(START_TIMEOUT_MS / 1000)} s`;
  }
  const errorLines = errLogPath ? readAddedErrorLines(errLogPath, errOffset, 8) : [];
  const lines = ['', errOut.fail(headline)];
  if (detail) {
    lines.push('', `  ${detail}`);
  }
  if (errorLines.length) {
    lines.push('');
    for (const line of errorLines) lines.push(`  ${errOut.dim(line)}`);
  }
  if (errLogPath) {
    lines.push('', errOut.fields([['Logs', errOut.homePath(errLogPath)]], { indent: '  ', gap: 2, minWidth: 4 }));
  }
  lines.push('');
  console.error(lines.join('\n'));
  process.exit(1);
}

async function waitForHealth({ child, isExited, timeoutMs = START_TIMEOUT_MS }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child && (isExited() || !processExists(child.pid))) {
      return { ok: false, reason: 'exited' };
    }
    const probe = await probeServer(500);
    if (probe.state === 'ours') {
      if (child) {
        if (isExited() || !processExists(child.pid)) return { ok: false, reason: 'exited' };
        if (probe.data && probe.data.pid && probe.data.pid !== child.pid) {
          await sleep(POLL_INTERVAL_MS);
          continue;
        }
      }
      return { ok: true, data: probe.data };
    }
    await sleep(POLL_INTERVAL_MS);
  }
  if (child && (isExited() || !processExists(child.pid))) {
    return { ok: false, reason: 'exited' };
  }
  return { ok: false, reason: 'timeout' };
}

async function waitForProcessExit(pid, timeoutMs = STOP_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!processExists(pid)) return true;
    await sleep(POLL_INTERVAL_MS);
  }
  return !processExists(pid);
}

async function waitForServerDown() {
  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while ((await probeServer(400)).state === 'ours' && Date.now() < deadline) await sleep(POLL_INTERVAL_MS);
}

async function handleStatus() {
  const style = out.createOutput();
  const managed = autostart.isInstalled();
  const probe = await probeServer();
  if (probe.state === 'ours') {
    await printServerPanel({
      state: 'is running',
      health: probe.data,
      managed,
      showStatusHint: false,
      showUptime: true
    });
    return;
  }

  const [telegramState, sessionsSummary] = await Promise.all([
    getTelegramSummary(false),
    getSessionsSummary()
  ]);
  const agents = formatAgents(style);
  const atLogin = autostart.status();
  const atLoginVal = atLogin.installed ? `on (${atLogin.detail})` : 'off';

  const headline = probe.state === 'other'
    ? style.warn(`A2A Panel is not running (port ${PORT} is used by another program)`)
    : style.dot('A2A Panel is not running');

  const fieldBlock = style.fields([
    ['At login', atLoginVal],
    ['Agents', agents],
    ['Telegram', telegramState],
    ['Sessions', sessionsSummary]
  ]);

  const startCommands = probe.state === 'other'
    ? [[otherPortCommand(managed ? 'a2a-panel autostart enable' : 'a2a-panel server start'), 'start on a different port']]
    : [
        ['a2a-panel server start', 'start the server in the background'],
        !managed ? ['a2a-panel autostart enable', 'start it at every login'] : null
      ];

  const lines = [
    '',
    headline,
    '',
    fieldBlock,
    '',
    `  ${style.dim('Claude Code still works without the server through MCP.')}`,
    '',
    `  ${style.heading('Start it')}`,
    style.commands(startCommands, { indent: '    ', gap: 3 }),
    ''
  ];
  console.log(lines.join('\n'));
}

async function startServerFlow({ mode = 'start' } = {}) {
  const managed = autostart.isInstalled();
  if (mode === 'start') {
    const existing = await probePort();
    if (existing.state === 'ours') {
      await printServerPanel({
        state: 'is already running',
        health: existing.data,
        managed
      });
      return;
    }
    if (existing.state === 'other') {
      printPortInUseAndExit();
    }
  }

  if (managed) {
    const errLogPath = autostart.logFiles().err;
    const errOffset = safeFileSize(errLogPath);
    const result = mode === 'restart' ? autostart.restart() : autostart.start();
    if (!result.ok) {
      printStartFailureAndExit({
        reason: 'service',
        errLogPath,
        errOffset,
        detail: result.output || `Could not start login service (${loginServiceName()})`
      });
    }
    const waited = await waitForHealth({});
    if (!waited.ok) {
      printStartFailureAndExit({ reason: waited.reason, errLogPath, errOffset });
    }
    await printServerPanel({
      state: mode === 'restart' ? 'restarted' : 'is running',
      health: waited.data,
      managed: true
    });
    return;
  }

  if (mode === 'restart') {
    const existing = await probePort();
    if (existing.state === 'other') {
      printPortInUseAndExit();
    }
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });
  const outLogPath = path.join(DATA_DIR, 'server.log');
  const errLogPath = path.join(DATA_DIR, 'server.err');
  const errOffset = safeFileSize(errLogPath);

  const outLog = fs.openSync(outLogPath, 'a');
  const errLog = fs.openSync(errLogPath, 'a');
  let child;
  try {
    child = spawn(process.execPath, [path.join(PACKAGE_ROOT, 'server.js')], {
      detached: true,
      windowsHide: isWindows,
      stdio: ['ignore', outLog, errLog]
    });
  } finally {
    fs.closeSync(outLog);
    fs.closeSync(errLog);
  }

  let exited = false;
  let exitCode = null;
  child.once('exit', (code) => {
    exited = true;
    exitCode = code;
  });
  child.unref();

  fs.writeFileSync(PID_FILE, String(child.pid));

  const waited = await waitForHealth({ child, isExited: () => exited });
  if (!waited.ok) {
    if (!exited && processExists(child.pid)) {
      try {
        process.kill(child.pid, 'SIGTERM');
      } catch (err) {}
    }
    removePidFile(child.pid);
    printStartFailureAndExit({ reason: waited.reason, exitCode, errLogPath, errOffset });
  }

  await printServerPanel({
    state: mode === 'restart' ? 'restarted' : 'is running',
    health: waited.data,
    managed: false,
    pid: child.pid
  });
}

async function stopServerFlow({ quiet = false } = {}) {
  const style = out.createOutput();
  const errOut = out.forStream(process.stderr);
  const managed = autostart.isInstalled();

  if (managed) {
    const before = autostart.status();
    const result = autostart.stop();
    if (!result.ok) {
      console.error(`\n${errOut.fail(`Could not stop A2A Panel (${loginServiceName()})`)}${result.output ? `\n  ${result.output}` : ''}\n`);
      process.exit(1);
    }
    await waitForServerDown();
    if (!quiet) {
      const pidText = before.pid ? `, PID ${before.pid}` : '';
      const lines = [
        '',
        style.ok(`Stopped A2A Panel (login service ${loginServiceName()}${pidText})`),
        '',
        `  ${style.dim('It starts again at your next login.')}`,
        `  ${style.dim('Run "a2a-panel autostart disable" to turn that off.')}`,
        ''
      ];
      console.log(lines.join('\n'));
    }
    return;
  }

  const probe = await probeServer();
  const { state, pid } = savedServer(probe);
  if (state === 'unknown') {
    console.error(`\n${errOut.fail(`Could not check whether PID ${pid} is A2A Panel, so nothing was stopped. Try again.`)}\n`);
    process.exit(1);
  }
  if (state === 'stale') removePidFile();
  if (state !== 'ours' && probe.state === 'ours') {
    const where = IN_DOCKER
      ? 'It is the main program of this Docker container. Use "docker compose restart" or "docker compose down".'
      : 'Stop it where you started it: in its terminal or in the desktop app.';
    const elsewhere = `A2A Panel is running${probe.data.pid ? ` (PID ${probe.data.pid})` : ''}, but "a2a-panel server start" did not start it`;
    console.error(`\n${errOut.fail(elsewhere)}\n\n  ${where}\n`);
    process.exit(1);
  }
  if (state !== 'ours') {
    if (!quiet) {
      console.log(`\n${state === 'stale' ? style.warn('A2A Panel was not running (removed stale PID file)') : style.dot('A2A Panel is not running')}\n`);
    }
    return;
  }

  try {
    process.kill(pid, 'SIGTERM');
  } catch (err) {
    if (err.code !== 'ESRCH') {
      console.error(`\n${errOut.fail(`Could not stop A2A Panel (PID ${pid}): ${err.message}`)}\n`);
      process.exit(1);
    }
  }

  let gone = await waitForProcessExit(pid, STOP_TIMEOUT_MS);
  if (!gone) {
    try {
      killProcessTree(pid, 'SIGKILL');
    } catch (err) {}
    gone = await waitForProcessExit(pid, 1000);
  }
  if (!gone) {
    console.error(`\n${errOut.fail(`A2A Panel (PID ${pid}) did not stop within ${Math.round(STOP_TIMEOUT_MS / 1000)} s`)}\n`);
    process.exit(1);
  }

  removePidFile(pid);
  if (!quiet) {
    console.log(`\n${style.ok(`Stopped A2A Panel (background process, PID ${pid})`)}\n`);
  }
}

async function handleServer(subcmd) {
  if (subcmd === 'help' || subcmd === '--help' || subcmd === '-h') {
    showServerHelp();
    return;
  }

  if (subcmd === 'run') {
    const style = out.createOutput();
    const lines = [
      '',
      style.dot(`Starting A2A Panel ${PKG_VERSION}`),
      '',
      style.fields([
        ['Panel', serverUrl('/dashboard')],
        ['Host', hostDescription()]
      ], { indent: '  ', gap: 2, minWidth: 5 }),
      '',
      `  ${style.dim('Press Ctrl+C to stop.')}`,
      ''
    ];
    console.log(lines.join('\n'));
    require('./server').startServer();
    return;
  }

  if (subcmd === 'status') {
    await handleStatus();
    return;
  }

  if (subcmd === 'start') {
    await startServerFlow({ mode: 'start' });
    return;
  }

  if (subcmd === 'stop') {
    await stopServerFlow({ quiet: false });
    return;
  }

  if (subcmd === 'restart') {
    if (autostart.isInstalled()) {
      await startServerFlow({ mode: 'restart' });
      return;
    }
    await stopServerFlow({ quiet: true });
    await startServerFlow({ mode: 'restart' });
    return;
  }

  const errOut = out.forStream(process.stderr);
  const valid = [
    ['a2a-panel server start', 'Start the server in the background'],
    ['a2a-panel server stop', 'Stop the background server'],
    ['a2a-panel server restart', 'Restart the server'],
    ['a2a-panel server status', 'Show whether the server is running'],
    ['a2a-panel server run', 'Run the server in the foreground']
  ];
  const lines = [
    '',
    errOut.fail(`Unknown server command "${subcmd}"`),
    '',
    `  ${errOut.heading('Valid commands')}`,
    errOut.commands(valid, { indent: '    ', gap: 3 }),
    ''
  ];
  console.error(lines.join('\n'));
  process.exit(1);
}

async function stopManualServer() {
  if (!fs.existsSync(PID_FILE)) return;
  await stopServerFlow({ quiet: true });
}

async function handleAutostart(args) {
  const sub = args[0] || 'status';
  const style = out.createOutput();
  const errOut = out.forStream(process.stderr);
  try {
    if (sub === 'status') {
      const state = autostart.status();
      if (state.installed) {
        const statusDetail = `${state.detail}${state.pid ? `, PID ${state.pid}` : ''}`;
        const lines = [
          '',
          style.ok('Start at login is on'),
          '',
          style.fields([
            ['Service', statusDetail],
            ['File', style.homePath(autostart.servicePath())],
            ['Logs', style.homePath(autostart.logFiles().out)]
          ], { indent: '  ', gap: 2, minWidth: 7 })
        ];
        if (autostart.lingerEnabled() === false) {
          lines.push('', `  ${style.dim('Starts when you log in. For boot without login: sudo loginctl enable-linger $USER')}`);
        }
        lines.push('');
        console.log(lines.join('\n'));
      } else {
        const lines = [
          '',
          style.dot('Start at login is off'),
          '',
          `  ${style.heading('Next')}`,
          style.commands([['a2a-panel autostart enable', 'start the server and panel at login']], { indent: '    ', gap: 3 }),
          ''
        ];
        console.log(lines.join('\n'));
      }
      return;
    }
    if (sub === 'enable') {
      if (args.includes('--dry-run')) {
        const { file, content } = autostart.enable({ dryRun: true });
        console.log(`# ${file}\n${content}`);
        return;
      }
      if (!autostart.isInstalled()) await stopManualServer();
      const { file } = autostart.enable();
      const lines = [
        '',
        style.ok('A2A Panel now starts at login'),
        '',
        style.fields([
          ['Service', style.homePath(file)],
          ['Panel', serverUrl('/dashboard')],
          ['Logs', style.homePath(autostart.logFiles().out)]
        ], { indent: '  ', gap: 2, minWidth: 7 }),
        '',
        `  ${style.dim('Your current PATH was saved in the service. Run "a2a-panel autostart enable" again if you move agy, Node.js or this folder.')}`
      ];
      if (autostart.lingerEnabled() === false) {
        lines.push(`  ${style.dim('Starts when you log in. For boot without login: sudo loginctl enable-linger $USER')}`);
      }
      lines.push('');
      console.log(lines.join('\n'));
      return;
    }
    if (sub === 'disable') {
      const removed = autostart.disable();
      console.log(
        removed
          ? `\n${style.ok('A2A Panel no longer starts at login and was stopped')}\n`
          : `\n${style.dot('Start at login was not enabled')}\n`
      );
      return;
    }
    throw new Error(`Unknown autostart command "${sub}". Use status, enable or disable.`);
  } catch (err) {
    console.error(`\n${errOut.fail(err.message)}\n`);
    process.exit(1);
  }
}

async function handleRun(args) {
  if (args.length < 2) {
    console.error('Error: "a2a-panel run" requires <role> and "<prompt>"');
    console.error('Example: a2a-panel run web-engineer "Create a responsive login form"');
    process.exit(1);
  }

  let role = null;
  let prompt = null;
  let workspace = process.cwd();
  let mode = 'accept-edits';
  let effort = 'high';
  let isAsync = false;
  let preset;
  let account;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--workspace' && args[i + 1]) {
      workspace = path.resolve(args[i + 1]);
      i++;
    } else if (args[i] === '--mode' && args[i + 1]) {
      mode = args[i + 1];
      i++;
    } else if (args[i] === '--effort' && args[i + 1]) {
      effort = args[i + 1];
      i++;
    } else if (args[i] === '--preset' && args[i + 1]) {
      preset = args[i + 1];
      i++;
    } else if (args[i] === '--account' && args[i + 1]) {
      account = args[i + 1];
      i++;
    } else if (args[i] === '--async') {
      isAsync = true;
    } else if (!args[i].startsWith('--') && role === null) {
      role = args[i];
    } else if (!args[i].startsWith('--') && prompt === null) {
      prompt = args[i];
    } else {
      console.error(`Error: unrecognized argument "${args[i]}"`);
      process.exit(1);
    }
  }

  if (!role) {
    console.error('Error: "a2a-panel run" requires a <role>');
    process.exit(1);
  }

  if (!prompt || !prompt.trim()) {
    console.error('Error: "a2a-panel run" requires a non-empty "<prompt>" (flags may appear before or after it)');
    process.exit(1);
  }

  let presetId;
  try {
    presetId = presets.resolvePresetId(preset);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }

  console.log(`\n\x1b[1m\x1b[34m[A2A Dispatch]\x1b[0m Assigning task to \x1b[36m${role}\x1b[0m on account \x1b[36m${account || 'agy'}\x1b[0m...`);
  console.log(`Workspace: ${workspace}`);
  console.log(`Mode: ${mode} | Effort: ${effort} | Preset: ${presetId || 'none'}`);
  console.log(`------------------------------------------------------------------------`);

  const dispatch = (options) => {
    try {
      return runAgyTask(options);
    } catch (err) {
      console.error(`Error: ${err.message}`);
      process.exit(1);
    }
  };

  if (isAsync) {
    const { taskId } = dispatch({ role, prompt, workspace, mode, effort, preset, account });
    console.log(`Task dispatched in background.`);
    console.log(`Task ID: ${taskId}`);
    return;
  }

  let interrupted = false;
  const stopOnSignal = (signal) => {
    if (interrupted) process.exit(130);
    interrupted = true;
    console.error(`\n[A2A] ${signal} received, stopping the task (press again to force quit)...`);
    cancelTask(foreground.taskId);
  };
  process.on('SIGINT', () => stopOnSignal('SIGINT'));
  process.on('SIGTERM', () => stopOnSignal('SIGTERM'));

  const foreground = dispatch({
    role,
    prompt,
    workspace,
    mode,
    effort,
    preset,
    account,
    onChunk: (chunk) => {
      process.stdout.write(chunk);
    },
    onDone: (taskRecord) => {
      console.log(`\n------------------------------------------------------------------------`);
      console.log(`\x1b[32m[A2A Finished]\x1b[0m Status: ${taskRecord.status.toUpperCase()} (Exit code: ${taskRecord.exitCode})`);
      if (taskRecord.error) console.log(`Error: ${taskRecord.error}`);
    },
    onError: (err) => {
      console.error(`\n\x1b[31m[A2A Error]\x1b[0m ${err.message}`);
      process.exit(1);
    }
  });
}

function handlePresets(args) {
  const [sub = 'list', id, ...rest] = args;
  const option = (name) => {
    const index = rest.indexOf(name);
    return index >= 0 ? rest[index + 1] : undefined;
  };
  try {
    if (sub === 'list') {
      const list = presets.listPresets();
      if (!list.length) {
        console.log('No presets yet. Create one from a template, for example:');
        console.log('  a2a-panel presets templates');
        console.log('  a2a-panel presets new my-team --template nestjs-react');
        return;
      }
      console.log(`\nPresets (${presets.PRESETS_DIR})`);
      for (const preset of list) {
        console.log(`\n\x1b[1m\x1b[36m${preset.id}\x1b[0m${preset.isDefault ? ' \x1b[32m(default)\x1b[0m' : ''}  ${preset.title}`);
        if (preset.description) console.log(`  ${preset.description}`);
        for (const file of preset.files) console.log(`  - ${file.name}${file.roles ? `  [${file.roles.join(', ')}]` : '  [all roles]'}`);
      }
      return;
    }
    if (sub === 'templates') {
      for (const template of presets.listTemplates()) {
        console.log(`\x1b[1m${template.id}\x1b[0m  ${template.title}\n  ${template.description}\n  files: ${template.files.map((f) => f.name).join(', ')}\n`);
      }
      return;
    }
    if (!id) throw new Error(`"a2a-panel presets ${sub}" needs a preset id`);
    if (sub === 'show') {
      const preset = presets.getPreset(id);
      console.log(`# ${preset.title}${preset.isDefault ? ' (default)' : ''}\n${preset.description}`);
      for (const file of preset.files) console.log(`\n===== ${file.name} =====\n${file.content.trim()}`);
      return;
    }
    if (sub === 'new') {
      const preset = presets.createPreset({ id, template: option('--template'), from: option('--from'), title: option('--title') });
      console.log(`Created preset "${preset.id}" with ${preset.files.length} file(s) in ${path.join(presets.PRESETS_DIR, preset.id)}`);
      return;
    }
    if (sub === 'default') {
      const value = presets.setDefaultPresetId(id === 'none' ? null : id);
      console.log(value ? `Default preset is now "${value}".` : 'No default preset. Tasks run without preferences unless one is given.');
      return;
    }
    if (sub === 'delete') {
      presets.deletePreset(id);
      console.log(`Deleted preset "${id}".`);
      return;
    }
    throw new Error(`Unknown presets command "${sub}". Use list, show, templates, new, default or delete.`);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

async function handleTasks() {
  const style = out.createOutput();
  const logsDir = process.env.A2A_LOGS_DIR || path.join(DATA_DIR, 'logs');
  const probe = await probeServer();

  let tasks = [];
  if (probe.state === 'ours') {
    const data = await fetchJson('/tasks', 1500);
    tasks = (data && Array.isArray(data.tasks)) ? data.tasks : [];
  }

  if (tasks.length === 0 && fs.existsSync(logsDir)) {
    const files = fs.readdirSync(logsDir).filter((f) => f.endsWith('.log'));
    tasks = files.map((f) => {
      const id = f.replace('.log', '');
      const stat = fs.statSync(path.join(logsDir, f));
      return {
        id,
        role: 'unknown',
        status: 'completed',
        startedAt: stat.birthtime.toISOString(),
        finishedAt: stat.mtime.toISOString(),
        workspace: ''
      };
    }).sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt)).slice(0, 15);
  }

  if (tasks.length === 0) {
    console.log(`\n${style.heading('A2A Panel tasks')}\n\n  ${style.dim('No recent tasks.')}\n`);
    return;
  }

  const rows = tasks.map((t) => ({
    id: String(t.id || ''),
    role: String(t.role || 'developer'),
    status: String(t.status || 'unknown'),
    started: style.relativeTime(t.startedAt)
  }));

  const headers = ['TASK ID', 'ROLE', 'STATUS', 'STARTED'];
  const widths = [
    Math.max(headers[0].length, ...rows.map((r) => r.id.length)),
    Math.max(headers[1].length, ...rows.map((r) => r.role.length)),
    Math.max(headers[2].length, ...rows.map((r) => r.status.length)),
    Math.max(headers[3].length, ...rows.map((r) => r.started.length))
  ];

  const maxLine = style.terminalWidth();
  const overhead = 2 + 2 * 3;
  const totalWidth = () => overhead + widths[0] + widths[1] + widths[2] + widths[3];
  if (totalWidth() > maxLine) {
    const shrink = (idx, minVal) => {
      const excess = totalWidth() - maxLine;
      if (excess <= 0) return;
      widths[idx] = Math.max(minVal, widths[idx] - excess);
    };
    shrink(1, 10);
    shrink(0, 12);
    shrink(3, 8);
    shrink(2, 6);
  }

  const colorStatus = (statusText, rawStatus) => {
    if (rawStatus === 'running') return style.yellow(statusText);
    if (rawStatus === 'completed') return style.green(statusText);
    if (rawStatus === 'failed') return style.red(statusText);
    return style.dim(statusText);
  };

  const lines = [
    '',
    style.heading('A2A Panel tasks'),
    '',
    `  ${style.dim(`${style.padEnd(headers[0], widths[0])}  ${style.padEnd(headers[1], widths[1])}  ${style.padEnd(headers[2], widths[2])}  ${headers[3]}`)}`
  ];

  for (const r of rows) {
    const idCell = style.padEnd(style.truncate(r.id, widths[0]), widths[0]);
    const roleCell = style.padEnd(style.truncate(r.role, widths[1]), widths[1]);
    const statusText = style.truncate(r.status, widths[2]);
    const statusCell = style.padEnd(colorStatus(statusText, r.status), widths[2]);
    const startedCell = style.truncate(r.started, widths[3]);
    lines.push(`  ${idCell}  ${roleCell}  ${statusCell}  ${startedCell}`);
  }

  lines.push('', `  ${style.dim('Tip: run "a2a-panel logs <taskId> -f" to stream a task\'s output.')}`, '');
  console.log(lines.join('\n'));
}

async function readStdin() {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text.trim();
}

const endText = ({ status }) => (status.state === 'signed-in' && status.endsAt ? ` (ends by ${status.endsAt.slice(0, 10)})` : '');

async function handleAccounts(args) {
  const [sub = 'list', id] = args;
  const confirmDefault = (account, action) => {
    if (account.system && !args.includes('--yes')) {
      throw new Error(`"${id}" is your default ${providers.PROVIDERS[account.provider].name} sign-in, used outside a2a-panel too. ${action} it with --yes, or add a separate account with "a2a-panel accounts add <id> --provider ${account.provider}".`);
    }
  };
  try {
    if (sub === 'list') {
      const list = accounts.listAccounts();
      console.log('\n--- Configured Accounts ---');
      console.log('-------------------------------------------------------------------------------------------------');
      console.log(`${'ID'.padEnd(16)} ${'PROVIDER'.padEnd(14)} ${'STATUS'.padEnd(14)} ${'LABEL'.padEnd(25)} DETAILS`);
      console.log('-------------------------------------------------------------------------------------------------');
      for (const a of list) {
        const pName = (providers.PROVIDERS[a.provider] && providers.PROVIDERS[a.provider].name) || a.provider;
        let coloredState = a.status.state;
        if (a.status.state === 'signed-in') coloredState = `\x1b[32m${a.status.state}\x1b[0m`;
        else if (a.status.state === 'signed-out') coloredState = `\x1b[31m${a.status.state}\x1b[0m`;
        else if (a.status.state === 'error') coloredState = `\x1b[31m${a.status.state}\x1b[0m`;
        console.log(`${a.id.padEnd(16)} ${pName.padEnd(14)} ${coloredState.padEnd(23)} ${a.label.slice(0, 24).padEnd(25)} ${a.status.detail || ''}${endText(a)}`);
      }
      console.log('-------------------------------------------------------------------------------------------------\n');
      return;
    }
    if (sub === 'services') {
      const { listServices } = require('./api-services');
      const all = listServices();
      const cloud = all.filter((s) => s.category !== 'gateway');
      const gateways = all.filter((s) => s.category === 'gateway');
      console.log('\nAPI services for "a2a-panel accounts add <id> --service <service>":\n');
      console.log('Cloud API providers:');
      for (const service of cloud) {
        console.log(`${service.id.padEnd(20)} ${service.name.padEnd(40)} runs with ${providers.PROVIDERS[service.engine].name}${service.region !== 'Global' && service.region !== 'Any' ? ` (${service.region})` : ''}`);
      }
      console.log('\nLocal routers & open-source gateways (Free Claude Code, 9Router, LiteLLM, Ollama, …):');
      for (const service of gateways) {
        const extra = [service.baseUrl || 'custom URL', service.keyOptional ? 'key optional' : null].filter(Boolean).join(', ');
        console.log(`${service.id.padEnd(20)} ${service.name.padEnd(40)} runs with ${providers.PROVIDERS[service.engine].name} (${extra})`);
      }
      console.log('\nPipe the key in, for example: printf %s "$DEEPSEEK_KEY" | a2a-panel accounts add deepseek-1 --service deepseek');
      console.log('Or add a local gateway:       a2a-panel accounts add fcc-1 --service free-claude-code\n');
      return;
    }
    if (sub === 'add' || sub === 'key') {
      if (!id) throw new Error(sub === 'add'
        ? 'Usage: a2a-panel accounts add <id> (--provider <agy|claude|codex> | --service <service>) [--label <l>] [--model <m>]'
        : 'Usage: a2a-panel accounts key <id> [--base-url <u>] [--fast-model <m>] (key on stdin or in A2A_API_KEY)');
      const options = {};
      for (let i = 2; i < args.length; i++) {
        const name = { '--provider': 'provider', '--label': 'label', '--model': 'model', '--service': 'service', '--base-url': 'baseUrl', '--fast-model': 'fastModel' }[args[i]];
        if (name && args[i + 1] !== undefined) {
          options[name] = args[i + 1];
          i++;
        }
      }
      if (sub === 'key' || options.service) {
        const apiServices = require('./api-services');
        const svc = options.service ? apiServices.getService(options.service) : null;
        const key = process.stdin.isTTY ? (process.env.A2A_API_KEY || '') : await readStdin();
        if (!key && sub === 'add' && !(svc && svc.keyOptional)) {
          throw new Error('Pipe the API key in (printf %s "$KEY" | a2a-panel accounts add ...) or set A2A_API_KEY');
        }
        const account = sub === 'add'
          ? accounts.createAccount({ id, provider: options.provider, label: options.label, model: options.model, apiKey: { service: options.service, key, baseUrl: options.baseUrl, fastModel: options.fastModel } })
          : accounts.setApiKey(id, { key: key || undefined, baseUrl: options.baseUrl, fastModel: options.fastModel, model: options.model });
        const checked = await accounts.checkAccount(account.id);
        console.log(`${sub === 'add' ? 'Created' : 'Updated'} API key account "${checked.id}" (${apiServices.getService(checked.apiKey.service).name}, runs with ${providers.PROVIDERS[checked.provider].name}): ${checked.status.detail}`);
        return;
      }
      if (!options.provider) throw new Error('--provider is required (agy, claude, codex), or --service for an API key account');
      const created = accounts.createAccount({ id, provider: options.provider, label: options.label, model: options.model });
      console.log(`Created account "${created.id}" for ${providers.PROVIDERS[created.provider].name}.`);
      return;
    }
    if (sub === 'budget') {
      if (!id) throw new Error('Usage: a2a-panel accounts budget <id> --period day|week|month --tokens N [--stop] | --clear');
      const account = accounts.getAccount(id);
      if (!account) throw new Error(`Account "${id}" not found`);
      if (args.includes('--clear')) {
        accounts.setAccountBudget(id, null);
        console.log(`Cleared budget for account "${id}".`);
        return;
      }
      let period = null;
      let tokens = null;
      let stop = false;
      for (let i = 2; i < args.length; i++) {
        if (args[i] === '--period' && args[i + 1]) {
          period = args[i + 1];
          i++;
        } else if (args[i] === '--tokens' && args[i + 1]) {
          tokens = parseInt(args[i + 1], 10);
          i++;
        } else if (args[i] === '--stop') {
          stop = true;
        }
      }
      if (!period || !['day', 'week', 'month'].includes(period)) {
        throw new Error('Invalid or missing --period (must be day, week, or month)');
      }
      if (!tokens || !Number.isInteger(tokens) || tokens < 1000) {
        throw new Error('Invalid or missing --tokens (must be an integer >= 1000)');
      }
      accounts.setAccountBudget(id, { period, tokens, stop });
      console.log(`Set ${period} budget of ${tokens.toLocaleString('en-US')} tokens for account "${id}" (stop: ${stop ? 'on' : 'off'}).`);
      return;
    }
    if (sub === 'login') {
      if (!id) throw new Error('Usage: a2a-panel accounts login <id>');
      const account = accounts.getAccount(id);
      if (!account) throw new Error(`Account "${id}" not found`);
      if (account.apiKey) throw new Error(`Account "${id}" uses an API key. Replace it with: a2a-panel accounts key ${id}`);
      accounts.requireOwnSignIn(account);
      confirmDefault(account, 'Sign in to');
      const env = accounts.accountEnv(account);
      const bin = providers.resolveBin(account.provider);
      if (account.provider === 'agy') {
        console.log(`\nLaunching Antigravity sign-in for account "${id}".`);
        console.log('Please sign in in the interactive interface, then quit the CLI to return here.\n');
        execFileSyncCommand(bin, [], { env, stdio: 'inherit' });
      } else {
        const cmdArgs = providers.loginArgs(account.provider, 'terminal');
        execFileSyncCommand(bin, cmdArgs, { env, stdio: 'inherit' });
      }
      const checked = await accounts.checkAccount(id);
      if (checked.status.state === 'signed-in') {
        const fresh = accounts.getAccount(id);
        fresh.signedInHere = true;
        fresh.status = { ...fresh.status, warning: null };
        accounts.saveAccount(fresh);
      }
      console.log(`\nAccount "${id}" status: ${checked.status.state} (${checked.status.detail})\n`);
      return;
    }
    if (sub === 'check') {
      if (!id) throw new Error('Usage: a2a-panel accounts check <id>');
      const checked = await accounts.checkAccount(id);
      console.log(`\nAccount "${id}": ${checked.status.state} - ${checked.status.detail}${endText(checked)}`);
      if (checked.status.warning) console.log(`Warning: ${checked.status.warning}`);
      if (accounts.attentionOf(checked)) console.log(accounts.signInAdvice(checked));
      console.log();
      return;
    }
    if (sub === 'logout') {
      if (!id) throw new Error('Usage: a2a-panel accounts logout <id>');
      const account = accounts.getAccount(id);
      if (!account) throw new Error(`Account "${id}" not found`);
      if (account.apiKey) throw new Error(`Account "${id}" uses an API key; delete the account to remove it`);
      accounts.requireOwnSignIn(account);
      if (account.provider === 'agy') {
        throw new Error('Antigravity has no sign-out command; delete the account to remove its sign-in');
      }
      confirmDefault(account, 'Sign out of');
      const cmdArgs = providers.logoutArgs(account.provider);
      const bin = providers.resolveBin(account.provider);
      const env = accounts.accountEnv(account);
      execFileSyncCommand(bin, cmdArgs, { env, stdio: 'inherit' });
      accounts.markSignedOut(id, 'Logged out', { onPurpose: true });
      console.log(`Signed out account "${id}".`);
      return;
    }
    if (sub === 'token') {
      if (!id) throw new Error('Usage: a2a-panel accounts token <id> [--remove] (token from "claude setup-token", on stdin or in CLAUDE_CODE_OAUTH_TOKEN)');
      if (args.includes('--remove')) accounts.removeYearToken(id);
      else accounts.setYearToken(id, process.stdin.isTTY ? process.env.CLAUDE_CODE_OAUTH_TOKEN : await readStdin());
      const checked = await accounts.checkAccount(id);
      console.log(`${args.includes('--remove') ? 'Removed the one-year token of' : 'Saved the one-year token of'} "${id}": ${checked.status.detail}${endText(checked)}`);
      return;
    }
    if (sub === 'duplicate') {
      if (!id) throw new Error('Usage: a2a-panel accounts duplicate <id> [--count <1-10>] [--model <m>]');
      const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
      const copies = accounts.duplicateAccount(id, { count: Number(option('--count') || 1), model: option('--model') });
      console.log(`Created ${copies.map((copy) => `"${copy.id}"`).join(', ')}.${copies[0].sharesSignInWith ? ` Same sign-in and usage limits as "${copies[0].sharesSignInWith}".` : ''}`);
      return;
    }
    if (sub === 'delete') {
      if (!id) throw new Error('Usage: a2a-panel accounts delete <id>');
      accounts.deleteAccount(id);
      console.log(`Deleted account "${id}".`);
      return;
    }
    throw new Error(`Unknown accounts command "${sub}". Use list, add, duplicate, login, token, check, logout or delete.`);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

async function followTeamRun(runId) {
  let cancelled = false;
  const onSigInt = () => {
    if (cancelled) process.exit(130);
    cancelled = true;
    console.log(`\nCancelling team run "${runId}"...`);
    try {
      teams.cancelRun(runId);
    } catch (err) {}
  };
  process.on('SIGINT', onSigInt);

  const taskStates = new Map();
  let lastStatus = null;
  let lastReviewStatus = null;

  while (true) {
    let run;
    try {
      run = teams.getRun(runId);
    } catch (err) {
      break;
    }

    if (run.status !== lastStatus) {
      if (lastStatus !== null) {
        console.log(`[Run Status] ${lastStatus} -> ${run.status}`);
      }
      lastStatus = run.status;
    }

    if (run.tasks) {
      for (const t of run.tasks) {
        const key = t.id;
        const prev = taskStates.get(key);
        if (prev !== t.status) {
          taskStates.set(key, t.status);
          const errorMsg = t.error ? ` (${t.error})` : '';
          console.log(`[Task ${t.id}] ${t.title} -> ${t.status} [${t.assignee} / ${t.role}]${errorMsg}`);
        }
      }
    }

    if (run.review && run.review.status !== lastReviewStatus) {
      lastReviewStatus = run.review.status;
      console.log(`[Review] Status: ${run.review.status}`);
    }

    if (['planned', 'completed', 'failed', 'cancelled', 'stale'].includes(run.status)) {
      console.log(`\nTeam run finished with status: \x1b[1m${run.status.toUpperCase()}\x1b[0m`);
      if (run.error) console.log(`Error: ${run.error}`);
      if (run.summary) console.log(`Plan: ${run.summary}`);
      if (run.review && run.review.output) console.log(`Review:\n${run.review.output}`);
      console.log(`Total tokens: ${run.usage?.total_tokens || 0}\n`);
      break;
    }

    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  process.removeListener('SIGINT', onSigInt);
}

async function handleTeams(args) {
  const [sub = 'list', id, ...rest] = args;
  const option = (name) => {
    const index = rest.indexOf(name);
    return index >= 0 ? rest[index + 1] : undefined;
  };
  try {
    if (sub === 'list') {
      const list = teams.listTeams();
      if (!list.length) {
        console.log('No teams configured yet.');
        return;
      }
      console.log('\n--- Configured Developer Teams ---');
      console.log('-------------------------------------------------------------------------------------------------');
      console.log(`${'ID'.padEnd(16)} ${'NAME'.padEnd(25)} ${'LEADER'.padEnd(16)} ${'MEMBERS'.padEnd(10)} PARALLEL REVIEW`);
      console.log('-------------------------------------------------------------------------------------------------');
      for (const t of list) {
        console.log(`${t.id.padEnd(16)} ${t.name.slice(0, 24).padEnd(25)} ${t.leader.account.padEnd(16)} ${String(t.members.length).padEnd(10)} ${String(t.maxParallel).padEnd(8)} ${t.review ? 'yes' : 'no'}`);
      }
      console.log('-------------------------------------------------------------------------------------------------\n');
      return;
    }

    if (sub === 'show') {
      if (!id) throw new Error('Usage: a2a-panel teams show <id>');
      const t = teams.getTeam(id);
      console.log(`\nTeam: ${t.name} (${t.id})`);
      if (t.description) console.log(`Description: ${t.description}`);
      console.log(`Leader: account=${t.leader.account}, model=${t.leader.model || 'default'}, effort=${t.leader.effort}`);
      if (t.leader.instructions) console.log(`Instructions: ${t.leader.instructions}`);
      console.log(`Workspace: ${t.workspace || '(none)'} | Preset: ${t.preset || 'default'} | MaxParallel: ${t.maxParallel} | Review: ${t.review}`);
      console.log('Members:');
      for (const m of t.members) {
        console.log(`  - ${m.account}: roles=${m.roles && m.roles.length ? m.roles.join(', ') : 'any'}${m.notes ? ` (${m.notes})` : ''}`);
      }
      console.log();
      return;
    }

    if (sub === 'templates') {
      for (const t of teams.listTeamTemplates()) {
        const roles = [...new Set(t.members.flatMap((m) => m.roles))].join(', ');
        console.log(`${t.id.padEnd(14)} ${t.title}\n${' '.repeat(15)}${t.description}\n${' '.repeat(15)}Roles: ${roles}\n`);
      }
      console.log('Create one with: a2a-panel teams new <id> --template <template>');
      return;
    }

    if (sub === 'new' && option('--template')) {
      if (!id) throw new Error('Usage: a2a-panel teams new <id> --template <template>');
      const { template, ...draft } = teams.draftFromTemplate(option('--template'));
      const created = teams.createTeam({ ...draft, id });
      console.log(`Created team "${created.id}" (${created.name}) from template "${template}".`);
      console.log(`Leader: ${created.leader.account}. Members: ${created.members.map((m) => `${m.account} (${m.roles.join(', ')})`).join('; ')}.`);
      console.log(`Change it in the panel (Teams) or with a JSON file and "a2a-panel teams new <id> --file".`);
      return;
    }

    if (sub === 'new') {
      if (!id) throw new Error('Usage: a2a-panel teams new <id> --file <team.json>');
      const filePath = option('--file');
      if (!filePath) throw new Error('--file <path> or --template <template> is required');
      if (!fs.existsSync(filePath)) throw new Error(`File not found: ${filePath}`);
      const raw = fs.readFileSync(filePath, 'utf-8');
      let data;
      try {
        data = JSON.parse(raw);
      } catch (err) {
        throw new Error(`Invalid JSON in ${filePath}: ${err.message}`);
      }
      const created = teams.createTeam({ ...data, id });
      console.log(`Created team "${created.id}" (${created.name}).`);
      return;
    }

    if (sub === 'delete') {
      if (!id) throw new Error('Usage: a2a-panel teams delete <id>');
      teams.deleteTeam(id);
      console.log(`Deleted team "${id}".`);
      return;
    }

    if (sub === 'runs') {
      const runs = teams.listRuns();
      if (!runs.length) {
        console.log('No team runs found.');
        return;
      }
      console.log('\n--- Recent Team Runs ---');
      console.log('-------------------------------------------------------------------------------------------------');
      console.log(`${'RUN ID'.padEnd(25)} ${'TEAM'.padEnd(16)} ${'STATUS'.padEnd(12)} ${'TOKENS'.padEnd(10)} GOAL`);
      console.log('-------------------------------------------------------------------------------------------------');
      for (const r of runs) {
        console.log(`${r.id.padEnd(25)} ${r.teamId.padEnd(16)} ${r.status.padEnd(12)} ${String(r.usage?.total_tokens || 0).padEnd(10)} ${r.goal.slice(0, 30)}`);
      }
      console.log('-------------------------------------------------------------------------------------------------\n');
      return;
    }

    if (sub === 'execute') {
      if (!id) throw new Error('Usage: a2a-panel teams execute <runId>');
      let run = teams.executeRun(id);
      console.log(`\nExecuting team run "${id}" (team: ${run.teamName})...`);
      await followTeamRun(id);
      return;
    }

    if (sub === 'run') {
      if (!id) throw new Error('Usage: a2a-panel teams run <id> "<goal>" [--workspace <path>] [--plan]');
      const goal = rest.find((arg, index) => !arg.startsWith('-') && rest[index - 1] !== '--workspace') || '';
      if (!goal) throw new Error('Goal is required');
      const workspace = option('--workspace');
      const isPlan = rest.includes('--plan');
      const mode = isPlan ? 'plan' : 'accept-edits';

      const initialRun = teams.startRun({ teamId: id, goal, workspace, mode });
      console.log(`\nStarted team run "${initialRun.id}" for team "${initialRun.teamName}" (mode: ${mode}).`);
      await followTeamRun(initialRun.id);
      return;
    }

    throw new Error(`Unknown teams command "${sub}". Use list, show, new, delete, run, runs or execute.`);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

function handleUsage(args = []) {
  let days = 30;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--days' && args[i + 1]) {
      const parsed = parseInt(args[i + 1], 10);
      if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 90) {
        days = parsed;
      }
      i++;
    }
  }
  const totals = readUsageTotals();
  const fmt = (n) => (typeof n === 'number' ? n.toLocaleString('en-US') : '0');
  console.log(`\nAntigravity usage across ${fmt(totals.tasks)} task(s)`);
  console.log(`  total     ${fmt(totals.total_tokens)}`);
  console.log(`  input     ${fmt(totals.input_tokens)}`);
  console.log(`  output    ${fmt(totals.output_tokens)}`);
  console.log(`  thinking  ${fmt(totals.thinking_tokens)}`);
  console.log(`  cached    ${fmt(totals.cache_read_tokens)}`);
  const roles = Object.entries(totals.byRole).sort((a, b) => b[1].total_tokens - a[1].total_tokens);
  if (roles.length) {
    console.log('\nBy role');
    for (const [role, info] of roles) {
      console.log(`  ${role.padEnd(26)} ${String(info.tasks).padStart(4)} task(s)  ${fmt(info.total_tokens)} tokens`);
    }
  }
  const { getAccountsUsageReport, describeLimits } = require('./usage');
  const report = getAccountsUsageReport(days);
  if (report.accounts && report.accounts.length) {
    console.log(`\nBy account (${days} days: ${report.from} to ${report.to})`);
    for (const a of report.accounts) {
      const pName = (providers.PROVIDERS[a.provider] && providers.PROVIDERS[a.provider].name) || a.provider;
      console.log(`  ${a.id.padEnd(16)} (${pName}, ${a.label})`);
      console.log(`    today: ${fmt(a.today.total_tokens)} tokens · 7 days: ${fmt(a.last7d.total_tokens)} tokens · ${days} days: ${fmt(a.totals.total_tokens)} tokens`);
      const limits = describeLimits(a.limits);
      if (limits.length) console.log(`    quota:   ${limits.join(' · ')}`);
      if (a.budget) {
        const bUsed = a.budgetUsed ? `${a.budgetUsed.percent}% (${fmt(a.budgetUsed.tokens)} / ${fmt(a.budget.tokens)})` : `0% (0 / ${fmt(a.budget.tokens)})`;
        console.log(`    budget:  ${bUsed} per ${a.budget.period}${a.budget.stop ? ' [enforced: stop on limit]' : ''}`);
      }
    }
  }
  console.log('\nThese tokens ran on Antigravity, not in your Claude context. Claude only paid for the short result it read back.\n');
}

async function handleLogs(args) {
  const logsDir = path.join(DATA_DIR, 'logs');
  let follow = false;
  let targetId = null;

  for (const arg of args) {
    if (arg === '-f' || arg === '--follow') {
      follow = true;
    } else if (!arg.startsWith('-')) {
      targetId = arg;
    }
  }

  let logPath = null;
  if (targetId) {
    const directPath = path.join(logsDir, targetId.endsWith('.log') ? targetId : `${targetId}.log`);
    if (fs.existsSync(directPath)) {
      logPath = directPath;
    } else {
      console.error(`Task log not found for ID "${targetId}". Check available tasks with "a2a tasks".`);
      return;
    }
  } else {
    // Find latest log in logsDir or fallback to server.log
    if (fs.existsSync(logsDir)) {
      const files = fs.readdirSync(logsDir)
        .filter(f => f.endsWith('.log'))
        .map(f => ({ name: f, time: fs.statSync(path.join(logsDir, f)).mtime }))
        .sort((a, b) => b.time - a.time);

      if (files.length > 0) {
        logPath = path.join(logsDir, files[0].name);
        console.log(`\x1b[90m[Showing latest task log: ${files[0].name}]\x1b[0m\n`);
      }
    }
    if (!logPath) {
      logPath = path.join(DATA_DIR, 'server.log');
      console.log(`\x1b[90m[Showing A2A server log]\x1b[0m\n`);
    }
  }

  if (follow) {
    console.log(`\x1b[36mStreaming ${path.basename(logPath)} (Ctrl+C to stop)...\x1b[0m\n`);
    let offset = 0;
    const readNew = () => {
      try {
        if (!fs.existsSync(logPath)) return;
        const size = fs.statSync(logPath).size;
        if (size < offset) offset = 0;
        if (size === offset) return;
        const fd = fs.openSync(logPath, 'r');
        try {
          const buf = Buffer.alloc(size - offset);
          fs.readSync(fd, buf, 0, buf.length, offset);
          offset = size;
          process.stdout.write(buf.toString('utf-8'));
        } finally {
          fs.closeSync(fd);
        }
      } catch (err) {}
    };
    readNew();
    const timer = setInterval(readNew, 250);
    let watcher = null;
    try {
      watcher = fs.watch(path.dirname(logPath), (_, name) => {
        if (!name || name === path.basename(logPath)) readNew();
      });
    } catch (err) {}
    process.on('SIGINT', () => {
      clearInterval(timer);
      if (watcher) watcher.close();
      process.exit(0);
    });
  } else {
    if (fs.existsSync(logPath)) {
      const content = fs.readFileSync(logPath, 'utf-8');
      console.log(content || '(Log is empty)');
    } else {
      console.log('Log file does not exist yet.');
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    showHelp();
    return;
  }

  if (cmd === 'list') {
    await handleList();
    return;
  }

  if (cmd === 'status') {
    await handleStatus();
    return;
  }

  if (cmd === 'tasks' || cmd === 'ps') {
    await handleTasks();
    return;
  }

  if (cmd === 'doctor') {
    const { runDoctor, printDoctor } = require('./setup');
    process.exit(printDoctor(runDoctor()) ? 0 : 1);
  }

  if (cmd === 'init') {
    const { runInit } = require('./setup');
    process.exit(runInit({ dryRun: args.includes('--dry-run') }) ? 0 : 1);
  }

  if (cmd === 'version' || cmd === '--version' || cmd === '-v') {
    console.log(require('../package.json').version);
    return;
  }

  if (cmd === 'usage') {
    handleUsage(args.slice(1));
    return;
  }

  if (cmd === 'logs') {
    await handleLogs(args.slice(1));
    return;
  }

  if (cmd === 'dashboard') {
    const panelUrl = serverUrl('/dashboard');
    console.log(panelUrl);
    if (!args.includes('--no-open')) spawn(OPEN_COMMAND, [panelUrl], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
    return;
  }

  if (cmd === 'server') {
    await handleServer(args[1] || 'start');
    return;
  }

  if (cmd === 'mcp') {
    require('./mcp-server');
    return;
  }

  if (cmd === 'autostart') {
    await handleAutostart(args.slice(1));
    return;
  }

  if (cmd === 'accounts' || cmd === 'account') {
    await handleAccounts(args.slice(1));
    return;
  }

  if (cmd === 'teams' || cmd === 'team') {
    await handleTeams(args.slice(1));
    return;
  }

  if (cmd === 'presets' || cmd === 'preset') {
    handlePresets(args.slice(1));
    return;
  }

  if (cmd === 'plugin' || cmd === 'plugins') {
    await require('./plugin-cli').main(args.slice(1));
    return;
  }

  if (cmd === 'update' || cmd === 'upgrade') {
    await require('./update-cli').main(args.slice(1), { probeServer });
    return;
  }

  if (cmd === 'run') {
    await handleRun(args.slice(1));
    return;
  }

  console.error(`Unknown command: "${cmd}". Run "a2a-panel help" for usage.`);
  process.exit(1);
}

main();

