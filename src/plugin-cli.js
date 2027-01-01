const path = require('path');
const out = require('./cli-output');
const plugins = require('./plugins');
const { marketLabel } = require('./plugin-markets');
const { compareVersions } = require('./updates');

const HELP_COMMANDS = [
  ['a2a-panel plugin list', 'Show installed plugins and what your markets offer'],
  ['a2a-panel plugin install <id>', 'Install or update a plugin. --market <owner/repo> names the market'],
  ['a2a-panel plugin remove <id>', 'Remove an installed plugin'],
  ['a2a-panel plugin market list', 'Show your markets'],
  ['a2a-panel plugin market add <owner/repo>', 'Add the market of another developer (or an https address)'],
  ['a2a-panel plugin market remove <owner/repo>', 'Remove a market. Its installed plugins stay']
];

const MAKER_COMMANDS = [
  ['a2a-panel plugin create <id>', 'Make a new plugin in this folder. --name and --author fill them in'],
  ['a2a-panel plugin add <folder>', 'Try a plugin from a folder in your panel'],
  ['a2a-panel plugin check <folder>', 'Find mistakes in one plugin or in a folder of plugins'],
  ['a2a-panel plugin build-market <folder>', 'Write market.json for your own market. --check only compares']
];

const GUIDE_URL = 'https://a2apanel.com/docs/build-a-plugin';
const kit = () => require('./plugin-kit');
const NOT_CHECKED = 'a2a-panel did not check the plugins of this market. They run in a closed frame, without network and without your token.';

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
    '',
    style.heading('Make your own'),
    style.commands(MAKER_COMMANDS, { indent: '  ', gap: 3 }),
    ''
  ];
  console.log(lines.join('\n'));
}

function parseArgs(args, usage, { options = [], flags = [], words = 1 } = {}) {
  const found = { words: [] };
  for (let at = 0; at < args.length; at++) {
    const arg = args[at];
    if (!arg.startsWith('--')) {
      found.words.push(arg);
      continue;
    }
    const [name, ...inline] = arg.slice(2).split('=');
    if (flags.includes(name) && !inline.length) {
      found[name] = true;
      continue;
    }
    const value = inline.length ? inline.join('=') : args[++at];
    if (!options.includes(name) || !value || (!inline.length && value.startsWith('--'))) throw new Error(`Usage: ${usage}`);
    found[name] = value;
  }
  if (found.words.length !== words) throw new Error(`Usage: ${usage}`);
  return found;
}

async function handleList(style, args) {
  const refresh = args.includes('--refresh');
  const installed = plugins.list();
  const { main: market, added } = await plugins.markets({ refresh });
  const installedById = new Map(installed.map((item) => [item.id, item]));
  const offerFor = (item) => {
    const from = plugins.originOf(item);
    const source = from ? added.find((one) => one.url === from) : market;
    return source && source.plugins.find((one) => one.id === item.id);
  };
  const width = Math.min(style.terminalWidth(), 96);
  const lines = ['', style.heading(`Installed plugins (${installed.length})`)];

  if (!installed.length) {
    lines.push(`  ${style.dim('No plugins installed.')}`);
  } else {
    const idWidth = Math.max(...installed.map((item) => style.visibleLength(item.id)));
    for (const item of installed) {
      const offer = offerFor(item);
      const from = plugins.originOf(item);
      const hasUpdate = Boolean(offer && item.source === 'market' && compareVersions(offer.version, item.version) > 0);
      const badge = hasUpdate ? style.yellow(`update ${offer.version}`) : style.dim(from ? marketLabel(from) : item.source);
      lines.push(
        '',
        `  ${style.padEnd(style.cyan(style.bold(item.id)), idWidth)}  ${item.name} ${style.dim(`v${item.version}`)}${style.sep}${badge}`,
        `    ${style.dim(`reads: ${formatReads(item)}${style.sep}${formatBytes(item.bytes)}`)}`,
        style.wrapText(item.summary, width, '    ')
      );
    }
  }

  const showMarket = (source, title) => {
    lines.push('', style.heading(`${title} (${source.plugins.length})`));
    if (source.url) lines.push(`  ${style.dim(source.url)}`);
    if (source.state === 'error') lines.push(`  ${style.warn(source.error || 'Could not load the plugin market')}`);
    if (!source.plugins.length) lines.push(`  ${style.dim('No plugins offered.')}`);
    const idWidth = Math.max(0, ...source.plugins.map((item) => style.visibleLength(item.id)));
    for (const item of source.plugins) {
      const current = installedById.get(item.id);
      let status = style.dim('available');
      if (current) {
        const sameMarket = current.source === 'market' && offerFor(current) === item;
        status = sameMarket && compareVersions(item.version, current.version) > 0
          ? style.yellow(`update from v${current.version}`)
          : style.green(`installed v${current.version}`);
      }
      lines.push(
        '',
        `  ${style.padEnd(style.cyan(style.bold(item.id)), idWidth)}  ${item.name} ${style.dim(`v${item.version}`)}${style.sep}${status}`,
        `    ${style.dim(`reads: ${formatReads(item)}${style.sep}${formatBytes(item.bytes)}`)}`,
        style.wrapText(item.summary, width, '    ')
      );
    }
    if (source.skipped?.length) lines.push('', `  ${style.dim(`Left out, because another market has the same id: ${source.skipped.join(', ')}`)}`);
    if (source.ignored) lines.push('', `  ${style.dim(`Left out, because they are not valid: ${source.ignored}`)}`);
  };
  showMarket(market, 'Market');
  for (const source of added) showMarket(source, source.label);
  if (added.length) lines.push('', `  ${style.dim('a2a-panel did not check the plugins of markets you added.')}`);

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
  const { words: [id], market } = parseArgs(args, 'a2a-panel plugin install <id> [--market <owner/repo>]', { options: ['market'] });
  const plugin = await plugins.install(id, { market });
  const from = plugins.originOf(plugin);
  const lines = [
    '',
    style.ok(`Installed ${plugin.name} (${plugin.id} v${plugin.version})`),
    '',
    style.fields([
      ['Id', plugin.id],
      ['Version', plugin.version],
      ...(from ? [['Market', marketLabel(from)]] : []),
      ['Reads', formatReads(plugin)],
      ['Size', formatBytes(plugin.bytes)]
    ]),
    ...(from ? ['', style.dim(NOT_CHECKED)] : []),
    ''
  ];
  console.log(lines.join('\n'));
}

function showMarkets(style, { main, added }) {
  const describe = (source) => (source.state === 'error' ? style.warn(source.error) : `${source.plugins.length} plugin${source.plugins.length === 1 ? '' : 's'}`);
  const lines = ['', style.heading('Your plugin markets'), ''];
  lines.push(`  ${style.bold('Main market')}${style.sep}${describe(main)}`, `    ${style.dim(main.url || 'no address')}`);
  for (const source of added) lines.push('', `  ${style.bold(source.label)}${style.sep}${describe(source)}`, `    ${style.dim(source.url)}`);
  if (!added.length) lines.push('', `  ${style.dim('Add one with: a2a-panel plugin market add <owner/repo>')}`);
  lines.push('');
  console.log(lines.join('\n'));
}

async function handleMarket(style, [action, ...rest]) {
  if (!action || action === 'list' || action === 'ls') {
    const { refresh } = parseArgs(rest, 'a2a-panel plugin market list', { flags: ['refresh'], words: 0 });
    showMarkets(style, await plugins.markets({ refresh: Boolean(refresh) }));
    return;
  }
  if (action === 'add') {
    const { words: [address] } = parseArgs(rest, 'a2a-panel plugin market add <owner/repo or https address>');
    const added = await plugins.addMarket(address);
    const ids = added.plugins.map((item) => item.id);
    console.log([
      '',
      style.ok(`Added ${added.label} (${ids.length} plugin${ids.length === 1 ? '' : 's'}${ids.length ? `: ${ids.slice(0, 8).join(', ')}${ids.length > 8 ? ' and more' : ''}` : ''})`),
      ...(added.skipped.length ? [`  ${style.warn(`Left out, because another market has the same id: ${added.skipped.join(', ')}`)}`] : []),
      ...(added.ignored ? [`  ${style.warn(`Left out, because they are not valid: ${added.ignored}`)}`] : []),
      '',
      style.dim(NOT_CHECKED),
      ''
    ].join('\n'));
    return;
  }
  if (action === 'remove' || action === 'rm') {
    const { words: [address] } = parseArgs(rest, 'a2a-panel plugin market remove <owner/repo or https address>');
    const { label, kept } = plugins.removeMarket(address);
    const stay = kept.length ? [`  ${style.dim(`Still installed, without updates: ${kept.join(', ')}`)}`] : [];
    console.log(['', style.ok(`Removed the market ${label}`), ...stay, ''].join('\n'));
    return;
  }
  throw new Error(`Unknown market command "${action}". Use list, add or remove.`);
}

function handleCreate(style, args) {
  const { words: [id], name, author } = parseArgs(args, 'a2a-panel plugin create <id> [--name "My plugin"] [--author "Your name"]', { options: ['name', 'author'] });
  const { folder, manifest } = kit().createPlugin(id, { name, author });
  const shown = path.relative(process.cwd(), folder) || folder;
  console.log([
    '',
    style.ok(`Made ${manifest.name} in ${folder}`),
    '',
    style.commands([
      [`a2a-panel plugin add ${shown}`, 'try it in your panel. Run it again after a change'],
      [`a2a-panel plugin check ${shown}`, 'find mistakes before you share it']
    ], { indent: '  ', gap: 3 }),
    '',
    style.dim(`Guide: ${GUIDE_URL}`),
    ''
  ].join('\n'));
}

function handleCheck(style, args) {
  const { words: [folder] } = parseArgs(args, 'a2a-panel plugin check <folder>');
  const found = kit().inspectFolder(folder);
  const lines = [''];
  for (const item of found) {
    const title = item.manifest ? `${item.manifest.name} (${item.manifest.id} v${item.manifest.version})` : item.name;
    lines.push(item.problems.length ? style.fail(title) : style.ok(title));
    for (const problem of item.problems) lines.push(`  ${style.red('mistake')}  ${problem}`);
    for (const warning of item.warnings) lines.push(`  ${style.yellow('advice')}   ${warning}`);
    lines.push('');
  }
  const broken = found.filter((item) => item.problems.length).length;
  lines.push(broken ? `${broken} of ${found.length} cannot be installed.` : `${found.length} plugin${found.length === 1 ? '' : 's'} can be installed.`, '');
  console.log(lines.join('\n'));
  if (broken) process.exitCode = 1;
}

function handleBuildMarket(style, args) {
  const { words: [folder], check } = parseArgs(args, 'a2a-panel plugin build-market <folder> [--check]', { flags: ['check'] });
  const dir = path.resolve(folder);
  if (check) {
    const { file, data, current } = kit().marketIsCurrent(dir);
    if (!current) throw new Error(`${file} is missing or out of date. Run: a2a-panel plugin build-market ${folder}`);
    console.log(`\n${style.ok(`market.json is up to date (${data.plugins.length} plugins)`)}\n`);
    return;
  }
  const { file, data, changes, others } = kit().writeMarket(dir);
  const lines = ['', style.ok(`Wrote ${file} (${data.plugins.length} plugin${data.plugins.length === 1 ? '' : 's'})`)];
  for (const change of changes) {
    const versions = [change.from, change.to].filter(Boolean).join(' to ');
    lines.push(`  ${change.id} ${style.dim(`${change.kind}, ${versions}`)}`);
    for (const problem of change.problems) lines.push(`    ${style.warn(problem)}`);
    for (const note of change.notes) lines.push(`    ${style.dim(note)}`);
  }
  if (others.length) lines.push(`  ${style.dim(`Folders without a plugin: ${others.join(', ')}`)}`);
  if (!data.plugins.length) lines.push(`  ${style.dim('No plugin folders found. Make one with: a2a-panel plugin create <id>')}`);
  lines.push('');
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
    if (sub === 'market' || sub === 'markets') {
      await handleMarket(style, rest);
      return;
    }
    if (sub === 'create' || sub === 'new') {
      handleCreate(style, rest);
      return;
    }
    if (sub === 'check') {
      handleCheck(style, rest);
      return;
    }
    if (sub === 'build-market') {
      handleBuildMarket(style, rest);
      return;
    }
    throw new Error(`Unknown plugin command "${sub}". Use list, install, remove, market, create, add, check or build-market.`);
  } catch (err) {
    console.error(`\n${errOut.fail(err.message)}\n`);
    process.exit(1);
  }
}

module.exports = { main };
