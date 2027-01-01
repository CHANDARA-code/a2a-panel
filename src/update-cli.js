const fs = require('fs');
const path = require('path');
const out = require('./cli-output');
const updates = require('./updates');
const autostart = require('./autostart');
const plugins = require('./plugins');
const { DATA_DIR, PACKAGE_ROOT } = require('./config');
const { spawnCommand, processExists, isWindows } = require('./platform');

const PACKAGE = require('../package.json');
const RESTART_COMMAND = 'a2a-panel server restart';
const INSTALL_NAMES = {
  'npm-global': 'npm',
  homebrew: 'Homebrew',
  desktop: 'the desktop app installer',
  docker: 'Docker',
  source: 'a git clone',
  other: 'another tool'
};
const HELP_COMMANDS = [
  ['a2a-panel update', 'Install the newest version and restart the server'],
  ['a2a-panel update --check', 'Only show whether there is a newer version'],
  ['a2a-panel upgrade', 'The same as update']
];

class Refusal extends Error {
  constructor(message, { notes = [], commands = [], code = 1 } = {}) {
    super(message);
    this.notes = notes;
    this.commands = commands;
    this.code = code;
  }
}

function print(style, headline, { notes = [], commands = [], title = 'Next' } = {}) {
  const lines = ['', headline];
  if (notes.length) lines.push('', ...notes.map((note) => `  ${style.dim(note)}`));
  if (commands.length) lines.push('', `  ${style.heading(title)}`, style.commands(commands, { indent: '    ', gap: 3 }));
  return [...lines, ''].join('\n');
}

function installedVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf-8')).version || null;
  } catch (err) {
    return null;
  }
}

function connectionProblem(err) {
  if (err.name === 'TimeoutError') return 'no answer within 8 seconds';
  return (err.cause && (err.cause.code || err.cause.message)) || err.message;
}

async function lookForUpdate() {
  try {
    return await updates.askForUpdate();
  } catch (err) {
    throw new Refusal(`Could not look for a newer version: ${connectionProblem(err)}`, {
      notes: [`You have version ${PACKAGE.version}. Check your internet connection and try again.`]
    });
  }
}

function refuseWhileBusy() {
  const { tasks, runs } = updates.activeWork();
  if (!tasks && !runs) return;
  throw new Refusal(`Not updated: ${tasks} task(s) and ${runs} team run(s) are still running`, {
    notes: ['The update restarts the server. Wait until they finish, or cancel them in the panel.'],
    commands: [['a2a-panel tasks', 'show running tasks']]
  });
}

function runVisible(bin, args) {
  return new Promise((resolve) => {
    let cancelled = false;
    let hint = null;
    const child = spawnCommand(bin, args, { stdio: 'inherit', env: process.env });
    const interrupt = () => {
      cancelled = true;
      hint = hint || setTimeout(() => console.error('\nStopping. Press Ctrl-C again to stop at once.'), 1000);
    };
    const terminate = () => {
      cancelled = true;
      child.kill('SIGTERM');
    };
    const finish = (result) => {
      clearTimeout(hint);
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
      resolve({ ok: false, ...result, cancelled });
    };
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', terminate);
    child.on('error', (err) => finish({ reason: err.code === 'ENOENT' ? `"${bin}" was not found` : err.message }));
    child.on('close', (code, signal) => {
      cancelled = cancelled || signal === 'SIGINT' || code === 130;
      finish({ ok: code === 0, reason: signal ? `stopped by ${signal}` : `exit code ${code}` });
    });
  });
}

function stopUpdate(result, problem, command) {
  const version = installedVersion();
  const state = version ? `You still have version ${version}.` : 'The installation is not complete.';
  throw new Refusal(result.cancelled ? 'Update cancelled' : `${problem} (${result.reason})`, {
    notes: result.cancelled ? [state] : [`The output above shows why. ${state}`],
    commands: [[version ? 'a2a-panel update' : command, version ? 'try again' : 'repair it']],
    code: result.cancelled ? 130 : 1
  });
}

function refuseWithoutRights(command) {
  const folder = path.dirname(PACKAGE_ROOT);
  try {
    fs.accessSync(folder, fs.constants.W_OK);
  } catch (err) {
    throw new Refusal(`Not updated: your user may not write to ${folder}`, {
      notes: ['Install the update with administrator rights, then restart the server.'],
      commands: [[isWindows ? command : `sudo ${command}`, 'install the update'], [RESTART_COMMAND, 'start using it']]
    });
  }
}

function startedInBackground() {
  if (process.env.SUDO_USER) return false;
  if (autostart.isInstalled()) return true;
  try {
    return processExists(parseInt(fs.readFileSync(path.join(DATA_DIR, 'server.pid'), 'utf-8'), 10));
  } catch (err) {
    return false;
  }
}

async function useNewVersion(style, version, { running, inBackground, desktop }) {
  const notes = ['Claude Code and other programs use the new version after you restart them.'];
  if (plugins.list().length) notes.push('"a2a-panel plugin list" shows whether your plugins have updates.');
  console.log(print(style, style.ok(`Updated A2A Panel ${PACKAGE.version} to ${version}`), { notes }));
  if (desktop) console.log(`  ${style.warn('Quit A2A Panel and open it again to use the new version.')}\n`);
  if (!running) return;
  if (!inBackground) {
    if (!desktop) console.log(`  ${style.warn('The server still runs the old version. Restart it to use the new one.')}\n`);
    return;
  }
  const restart = await runVisible(process.execPath, [path.join(PACKAGE_ROOT, 'cli.js'), 'server', 'restart']);
  if (!restart.ok) {
    throw new Refusal(`Version ${version} is installed, but the server did not restart (${restart.reason})`, {
      commands: [[RESTART_COMMAND, 'try again']]
    });
  }
}

async function serverState(probeServer) {
  const running = (await probeServer()).state === 'ours';
  return { running, inBackground: running && startedInBackground() };
}

async function updateWithNpm(style, info, probeServer) {
  refuseWhileBusy();
  refuseWithoutRights(info.command);
  const server = await serverState(probeServer);
  console.log(`\n${style.heading(`Updating A2A Panel ${info.current} to ${info.latest} with npm`)}\n`);
  const wanted = `${PACKAGE.name}@${info.latest}`;
  const download = await runVisible(updates.npmBin(), ['cache', 'add', wanted]);
  if (!download.ok || download.cancelled) stopUpdate(download, 'npm could not download the update', info.command);
  const result = await runVisible(updates.npmBin(), ['install', '-g', '--prefer-offline', wanted]);
  if (!result.ok) stopUpdate(result, 'npm could not install the update', info.command);
  const version = installedVersion();
  if (version !== info.latest) {
    throw new Refusal(`npm finished, but this copy is still version ${version || 'unknown'}`, {
      notes: [`This copy is in ${PACKAGE_ROOT}. npm may use another folder.`],
      commands: [['npm root -g', 'show the folder npm uses'], [info.command, 'try again']]
    });
  }
  await useNewVersion(style, version, { ...server, desktop: false });
}

async function updateWithHomebrew(style, probeServer) {
  refuseWhileBusy();
  const { cask, brew } = updates.homebrewCask();
  const command = `brew update && brew upgrade --cask ${cask}`;
  const server = await serverState(probeServer);
  console.log(`\n${style.heading(`Updating A2A Panel ${PACKAGE.version} with Homebrew`)}\n`);
  const refresh = await runVisible(brew, ['update']);
  if (!refresh.ok || refresh.cancelled) stopUpdate(refresh, 'Homebrew could not look for updates', command);
  const upgrade = await runVisible(brew, ['upgrade', '--cask', cask]);
  if (!upgrade.ok) stopUpdate(upgrade, 'Homebrew could not install the update', command);
  const version = installedVersion();
  if (!version) stopUpdate({ reason: 'the app is missing' }, 'Homebrew could not install the update', command);
  if (version !== PACKAGE.version) {
    await useNewVersion(style, version, { ...server, desktop: true });
    return;
  }
  const info = await updates.askForUpdate().catch(() => null);
  if (!info || !info.updateAvailable) {
    console.log(print(style, style.ok(`A2A Panel ${version} is the newest version`)));
    return;
  }
  const onTestVersions = cask.endsWith('-beta');
  throw new Refusal(`Version ${info.latest} is out, but Homebrew still offers ${version} as "${cask}"`, {
    notes: [onTestVersions ? 'You use the test versions. To change to the normal versions (your data stays):' : 'Try again later.'],
    commands: onTestVersions
      ? [[`brew uninstall --cask ${cask}`, 'remove the test version'], ['brew install --cask CHANDARA-code/tap/a2a-panel', 'install the normal version']]
      : []
  });
}

function manualSteps(info) {
  const tools = {
    docker: {
      notes: ['Run this on the computer with Docker, in the folder of your compose file. It also restarts the panel.'],
      commands: [[info.command, 'install the update']]
    },
    source: {
      notes: [`Run this in ${PACKAGE_ROOT}:`],
      commands: [[info.command, 'get the update'], [RESTART_COMMAND, 'start using it']]
    },
    desktop: {
      notes: [`Download the installer for your system: ${info.downloadUrl}`, 'Then quit A2A Panel, install the new version and open it again. Your data stays.'],
      commands: []
    }
  };
  return tools[info.install] || {
    notes: ['Update it with the tool you installed it with, for example:'],
    commands: [
      [`npm install -g ${PACKAGE.name}@${info.latest}`, 'npm'],
      [`pnpm add -g ${PACKAGE.name}@${info.latest}`, 'pnpm'],
      [RESTART_COMMAND, 'start using it']
    ]
  };
}

function showNewest(style, info) {
  const newer = info.current !== info.latest;
  const notes = newer && info.install === 'npm-global' ? [`Test versions: npm install -g ${PACKAGE.name}@next`] : [];
  const text = newer ? `is newer than the latest release (${info.latest})` : 'is the newest version';
  console.log(print(style, style.ok(`A2A Panel ${info.current} ${text}`), { notes }));
}

function showAvailable(style, info) {
  console.log(print(style, style.dot(`Version ${info.latest} is available. You have ${info.current}.`), {
    notes: [`Installed with ${INSTALL_NAMES[info.install]}`, `What's new: ${info.notesUrl}`],
    commands: [['a2a-panel update', ['npm-global', 'homebrew'].includes(info.install) ? 'install it' : 'show how to install it']]
  }));
}

async function update(style, args, probeServer) {
  const unknown = args.find((arg) => arg !== '--check');
  if (unknown) {
    throw new Refusal(`Unknown option "${unknown}"`, { commands: HELP_COMMANDS.slice(0, 2) });
  }
  const check = args.includes('--check');
  if (!check && (await updates.installKind()) === 'homebrew') {
    await updateWithHomebrew(style, probeServer);
    return;
  }
  const info = await lookForUpdate();
  if (!info.updateAvailable) {
    showNewest(style, info);
    return;
  }
  if (check) {
    showAvailable(style, info);
    return;
  }
  if (info.install === 'npm-global') {
    await updateWithNpm(style, info, probeServer);
    return;
  }
  throw new Refusal(`Version ${info.latest} is available, but this copy cannot update itself (installed with ${INSTALL_NAMES[info.install]})`, manualSteps(info));
}

async function main(args, { probeServer }) {
  const style = out.createOutput();
  if (args.some((arg) => ['help', '--help', '-h'].includes(arg))) {
    console.log(['', style.heading('Update A2A Panel'), '', style.commands(HELP_COMMANDS, { indent: '  ', gap: 3 }), ''].join('\n'));
    return;
  }
  try {
    await update(style, args, probeServer);
  } catch (err) {
    const errOut = out.forStream(process.stderr);
    console.error(print(errOut, errOut.fail(err.message), { notes: err.notes, commands: err.commands, title: 'What you can do' }));
    process.exitCode = Number.isInteger(err.code) ? err.code : 1;
  }
}

module.exports = { main };
