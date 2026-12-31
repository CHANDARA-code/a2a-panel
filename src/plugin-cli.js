const out = require('./cli-output');
const plugins = require('./plugins');
const { compareVersions } = require('./updates');

const HELP_COMMANDS = [
  ['a2a-panel plugin list', 'Show installed plugins and market offers'],
  ['a2a-panel plugin install <id>', 'Install or update a plugin from the market'],
  ['a2a-panel plugin add <folder>', 'Install a plugin from a local folder'],
  ['a2a-panel plugin remove <id>', 'Remove an installed plugin']
];

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function formatReads({ reads = [], services = [] }) {
  const names = reads.map((read) => (read === 'accounts' ? `accounts (${services.join(', ')})` : read));
  return names.join(', ') || 'none';
}

function showHelp(style) {
  const lines = [
    '',
    style.heading('A2A Panel plugins'),
    style.dim('Extra pages that run inside a closed frame in the panel.'),
    '',
    style.commands(HELP_COMMANDS, { indent: '  ', gap: 3 }),
    ''
  ];
  console.log(lines.join('\n'));
}

async function handleList(style, args) {
  const refresh = args.includes('--refresh');
  const installed = plugins.list();
  const market = await plugins.market({ refresh });
  const installedById = new Map(installed.map((item) => [item.id, item]));
  const marketById = new Map(market.plugins.map((item) => [item.id, item]));
  const width = Math.min(style.terminalWidth(), 96);
  const lines = ['', style.heading(`Installed plugins (${installed.length})`)];

  if (!installed.length) {
    lines.push(`  ${style.dim('No plugins installed.')}`);
  } else {
    const idWidth = Math.max(...installed.map((item) => style.visibleLength(item.id)));
    for (const item of installed) {
      const offer = marketById.get(item.id);
      const hasUpdate = Boolean(offer && item.source === 'market' && compareVersions(offer.version, item.version) > 0);
      const badge = hasUpdate ? style.yellow(`update ${offer.version}`) : style.dim(item.source);
      lines.push(
        '',
        `  ${style.padEnd(style.cyan(style.bold(item.id)), idWidth)}  ${item.name} ${style.dim(`v${item.version}`)}${style.sep}${badge}`,
        `    ${style.dim(`reads: ${formatReads(item)}${style.sep}${formatBytes(item.bytes)}`)}`,
        style.wrapText(item.summary, width, '    ')
      );
    }
  }

  lines.push('', style.heading(`Market (${market.plugins.length})`));
  if (market.url) lines.push(`  ${style.dim(market.url)}`);
  if (market.state === 'error') {
    lines.push(`  ${style.warn(market.error || 'Could not load the plugin market')}`);
  }
  if (!market.plugins.length) {
    lines.push(`  ${style.dim('No plugins offered.')}`);
  } else {
    const idWidth = Math.max(...market.plugins.map((item) => style.visibleLength(item.id)));
    for (const item of market.plugins) {
      const current = installedById.get(item.id);
      let status = style.dim('available');
      if (current) {
        if (current.source === 'market' && compareVersions(item.version, current.version) > 0) {
          status = style.yellow(`update from v${current.version}`);
        } else {
          status = style.green(`installed v${current.version}`);
        }
      }
      lines.push(
        '',
        `  ${style.padEnd(style.cyan(style.bold(item.id)), idWidth)}  ${item.name} ${style.dim(`v${item.version}`)}${style.sep}${status}`,
        `    ${style.dim(`reads: ${formatReads(item)}${style.sep}${formatBytes(item.bytes)}`)}`,
        style.wrapText(item.summary, width, '    ')
      );
    }
  }

  lines.push(
    '',
    `  ${style.heading('Next')}`,
    style.commands([
      ['a2a-panel plugin install <id>', 'install or update a plugin'],
      ['a2a-panel plugin add <folder>', 'install from a local folder'],
      ['a2a-panel plugin remove <id>', 'remove an installed plugin']
    ], { indent: '    ', gap: 3 }),
    ''
  );
  console.log(lines.join('\n'));
}

async function handleInstall(style, args) {
  const id = args[0];
  if (!id) throw new Error('Usage: a2a-panel plugin install <id>');
  const plugin = await plugins.install(id);
  const lines = [
    '',
    style.ok(`Installed ${plugin.name} (${plugin.id} v${plugin.version})`),
    '',
    style.fields([
      ['Id', plugin.id],
      ['Version', plugin.version],
      ['Reads', formatReads(plugin)],
      ['Size', formatBytes(plugin.bytes)]
    ]),
    ''
  ];
  console.log(lines.join('\n'));
}

function handleAdd(style, args) {
  const folder = args[0];
  if (!folder) throw new Error('Usage: a2a-panel plugin add <folder>');
  const plugin = plugins.addFolder(folder);
  const lines = [
    '',
    style.ok(`Added ${plugin.name} (${plugin.id} v${plugin.version})`),
    '',
    style.fields([
      ['Id', plugin.id],
      ['Version', plugin.version],
      ['Source', plugin.source],
      ['Reads', formatReads(plugin)],
      ['Size', formatBytes(plugin.bytes)]
    ]),
    ''
  ];
  console.log(lines.join('\n'));
}

function handleRemove(style, args) {
  const id = args[0];
  if (!id) throw new Error('Usage: a2a-panel plugin remove <id>');
  plugins.remove(id);
  console.log(`\n${style.ok(`Removed plugin ${id}`)}\n`);
}

async function main(args = []) {
  const style = out.createOutput();
  const errOut = out.forStream(process.stderr);
  const [sub, ...rest] = args;
  try {
    if (!sub || sub === 'help' || sub === '--help' || sub === '-h') {
      showHelp(style);
      return;
    }
    if (sub === 'list' || sub === 'ls') {
      await handleList(style, rest);
      return;
    }
    if (sub === 'install') {
      await handleInstall(style, rest);
      return;
    }
    if (sub === 'add') {
      handleAdd(style, rest);
      return;
    }
    if (sub === 'remove' || sub === 'rm') {
      handleRemove(style, rest);
      return;
    }
    throw new Error(`Unknown plugin command "${sub}". Use list, install, add or remove.`);
  } catch (err) {
    console.error(`\n${errOut.fail(err.message)}\n`);
    process.exit(1);
  }
}

module.exports = { main };
