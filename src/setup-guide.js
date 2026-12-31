const os = require('os');
const settings = require('./settings');
const configChanges = require('./config-changes');
const telegram = require('./telegram');
const miniapp = require('./miniapp');
const tunnel = require('./tunnel');
const remoteLock = require('./remote-lock');

const PKG_VERSION = require('../package.json').version;

const PLATFORM_NAMES = {
  darwin: 'macOS',
  win32: 'Windows',
  linux: 'Linux'
};

const TUNNEL_STATE_WORDS = {
  off: 'off',
  missing: 'cloudflared is not installed',
  starting: 'starting',
  online: 'online',
  reconnecting: 'reconnecting',
  error: 'error'
};

function platformName(platform) {
  return PLATFORM_NAMES[platform] || String(platform || 'unknown');
}

function installLine(platform) {
  const entry = tunnel.CLOUDFLARED_INSTALL[platform] || tunnel.CLOUDFLARED_INSTALL.linux;
  if (entry.command) return `${entry.label}: \`${entry.command}\``;
  return `${entry.label}: ${entry.link}`;
}

function formatDefault(entry) {
  if (entry.type === 'secret') return 'enter it in the panel';
  if (entry.type === 'bool') return entry.default ? 'on' : 'off';
  if (entry.default === '' || entry.default === null || entry.default === undefined) return 'empty';
  return entry.unit ? `${entry.default} ${entry.unit}` : String(entry.default);
}

function stepHeading(number, title, done) {
  return `### ${number}. ${title}${done ? '. Done.' : ''}`;
}

function escapeCell(text) {
  return String(text === null || text === undefined ? '' : text).replace(/\|/g, '\\|');
}

function currentState() {
  const chatId = settings.get('A2A_TELEGRAM_CHAT_ID');
  const allowedIds = settings.get('A2A_TELEGRAM_ALLOWED_USER_IDS').split(',').filter(Boolean);
  const tunnelHostnameSet = Boolean(settings.get('A2A_TUNNEL_HOSTNAME'));
  const tunnelTokenSet = Boolean(settings.get('A2A_TUNNEL_TOKEN'));
  const relayHostSet = Boolean(settings.get('A2A_RELAY_HOST'));
  const relayKeySet = Boolean(settings.get('A2A_RELAY_KEY'));
  const tgStatus = telegram.getStatus();
  const appStatus = miniapp.status();
  const lockStatus = remoteLock.status();
  const parsedPort = parseInt(process.env.A2A_PORT || '5188', 10);
  const panelPort = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 5188;

  return {
    version: PKG_VERSION,
    platform: os.platform(),
    panelPort,
    miniAppPort: settings.get('A2A_MINIAPP_PORT'),
    telegramEnabled: settings.get('A2A_TELEGRAM_ENABLED'),
    telegramState: tgStatus.state,
    botTokenSet: Boolean(settings.get('A2A_TELEGRAM_BOT_TOKEN')),
    chatIdSet: Boolean(chatId),
    chatType: chatId ? (chatId.startsWith('-') ? 'group' : 'private') : null,
    allowedUsersCount: allowedIds.length,
    allowRun: settings.get('A2A_TELEGRAM_ALLOW_RUN'),
    workspaceSet: Boolean(settings.get('A2A_TELEGRAM_WORKSPACE')),
    miniAppEnabled: settings.get('A2A_MINIAPP_ENABLED'),
    cloudflaredFound: Boolean(tunnel.findBinary()),
    tunnelMode: relayHostSet || relayKeySet ? 'relay' : tunnelHostnameSet || tunnelTokenSet ? 'own' : 'temporary',
    tunnelHostnameSet,
    tunnelTokenSet,
    relayHostSet,
    relayKeySet,
    tunnelState: appStatus.tunnel.state,
    unlockConfigured: Boolean(lockStatus.configured),
    terminalsEnabled: settings.get('A2A_TELEGRAM_TERMINALS'),
    settings: settings.describe()
  };
}

function buildSetupGuide(state) {
  const panelPort = state.panelPort || 5188;
  const miniAppPort = state.miniAppPort || 5189;
  const system = platformName(state.platform);
  const chatSummary = state.chatIdSet
    ? `set (${state.chatType === 'group' ? 'group' : 'private'})`
    : 'not set';
  const allowedSummary = state.allowedUsersCount || (state.chatIdSet && state.chatType !== 'group' ? 'only the owner of the private chat' : 'none');
  const ownServer = state.tunnelMode === 'relay';
  const addressSummary = ownServer ? 'own server' : state.tunnelMode === 'own' ? 'own address' : 'temporary';
  const tunnelWords = TUNNEL_STATE_WORDS[state.tunnelState] || 'off';

  const botDone = Boolean(state.botTokenSet);
  const chatDone = Boolean(state.chatIdSet && (state.chatType !== 'group' || state.allowedUsersCount > 0));
  const cloudflaredDone = Boolean(state.cloudflaredFound || ownServer);
  const enabledDone = Boolean(state.telegramEnabled && state.miniAppEnabled);
  const addressDone = ownServer
    ? Boolean(state.relayHostSet && state.relayKeySet)
    : state.tunnelMode === 'own'
      ? Boolean(state.tunnelHostnameSet && state.tunnelTokenSet)
      : Boolean(state.miniAppEnabled || state.tunnelState === 'online');
  const terminalsDone = Boolean(state.unlockConfigured && state.terminalsEnabled);
  const checkDone = Boolean(state.tunnelState === 'online' && state.telegramState === 'listening');

  const settingRows = (state.settings || settings.describe())
    .filter((entry) => entry.group === 'telegram' || entry.group === 'miniapp')
    .map((entry) => {
      const approval = configChanges.FREE_SETTINGS.has(entry.key) ? 'applies at once' : 'needs approval';
      return `| \`${entry.key}\` | ${escapeCell(entry.label)} | ${escapeCell(formatDefault(entry))} | ${approval} |`;
    });

  const turnOnJson = JSON.stringify({
    changes: [{ action: 'settings.set', values: { A2A_TELEGRAM_ENABLED: true, A2A_MINIAPP_ENABLED: true } }],
    reason: 'Open the mini app'
  });

  const lines = [
    '# Set up a2a-panel: Telegram bot, mini app and its connection',
    '',
    'You help the user set up the Telegram bot, the Telegram mini app and its connection on this computer. The connection is a Cloudflare tunnel or the user\'s own server; ask which one they want. Go through the steps in order, skip what is already done, ask the user for the steps only they can do, and wait for the answer.',
    '',
    '## Rules',
    '',
    `- Do not ask for tokens in the chat. The user enters them in the panel: http://127.0.0.1:${panelPort}/dashboard, Settings (gear button).`,
    `- Send only port ${miniAppPort} to a tunnel, never the panel port ${panelPort}.`,
    '- Do not edit settings.json yourself. Use the MCP tools a2a_config_read and a2a_config_change. Changes to Telegram, the mini app and the tunnel wait until the user approves them in the panel (bell button).',
    '- Check every step with a2a_config_read and area "telegram" before the next one.',
    '',
    '## Now on this computer',
    '',
    `- Version and system: a2a-panel ${state.version} on ${system}`,
    `- Bot token: ${state.botTokenSet ? 'set' : 'not set'}`,
    `- Chat: ${chatSummary}`,
    `- Allowed people: ${allowedSummary}`,
    `- Starting work from Telegram: ${state.allowRun ? 'on' : 'off'}`,
    `- Workspace: ${state.workspaceSet ? 'set' : 'not set'}`,
    `- Mini app: ${state.miniAppEnabled ? 'on' : 'off'}`,
    `- cloudflared: ${state.cloudflaredFound ? 'found' : 'not found'}`,
    `- Address: ${addressSummary}`,
    `- Tunnel: ${tunnelWords}`,
    `- Unlock code for terminals: ${state.unlockConfigured ? 'set up' : 'not set up'}`,
    `- Terminals: ${state.terminalsEnabled ? 'on' : 'off'}`,
    '',
    '## Steps',
    '',
    stepHeading(1, 'MCP tools', false),
    'If a2a_config_read is missing: run `a2a-panel init` for Claude Code. For other programs, add a stdio MCP server with the command `a2a-panel mcp`. Then restart the program.',
    '',
    stepHeading(2, 'Bot', botDone),
    'Ask the user to open @BotFather in Telegram, send /newbot, pick a name and a username ending in bot, and paste the token in the panel under Settings, Telegram remote control. Do not ask for it in chat.',
    '',
    stepHeading(3, 'Chat and people', chatDone),
    'Ask the user to press Start in the bot (for a group: add the bot and send a message there), then press Find my chat in the panel and select their chat. A group needs Allowed user ids and also a private chat with the bot, because Telegram opens the mini app only from a private chat.',
    '',
    stepHeading(4, 'cloudflared', cloudflaredDone),
    `Install cloudflared on this system: ${installLine(state.platform)}. Not needed with the user's own server.`,
    '',
    stepHeading(5, 'Turn it on', enabledDone),
    'Call a2a_config_change with:',
    '',
    '```json',
    turnOnJson,
    '```',
    '',
    'Wait for the user to approve this change in the panel (bell button).',
    '',
    stepHeading(6, 'Address', addressDone),
    `Temporary address: nothing to do; the address changes at each start and the button in the bot is updated automatically. Own address: create a tunnel in the Cloudflare dashboard (Networks, Tunnels), add a public hostname with service http://localhost:${miniAppPort}, then ask the user to choose "Your own address" in the panel and enter the hostname and the tunnel token there.`,
    '',
    'Own server, without Cloudflare: the user needs a server with a public address, Docker, open ports 80 and 443, and a hostname that points to it. Ask them to choose "Your own server" in the panel, enter the hostname, press "Create key", save, and run the commands shown there on the server. The key is a secret: do not ask for it in the chat. Guide: https://github.com/CHANDARA-code/a2a-panel/blob/main/docs/own-server.md',
    '',
    stepHeading(7, 'Terminals on the phone', terminalsDone),
    'Optional. Ask the user to press "Set up unlock code" in the panel, scan it with an authenticator app, and confirm the 6-digit code. Then turn on A2A_TELEGRAM_TERMINALS (with a2a_config_change or in the panel). Use a private chat.',
    '',
    stepHeading(8, 'Check', checkDone),
    'Check with a2a_config_read (area "telegram") that the tunnel is online. Then ask the user to open the bot in Telegram and press Control or send /app.',
    '',
    '## Settings',
    '',
    '| Key | Meaning | Default | Approval |',
    '| --- | --- | --- | --- |',
    ...settingRows,
    '',
    '## When something does not work',
    '',
    '- cloudflared is not installed: install it, then press Reconnect.',
    '- Cloudflare did not publish its temporary address: a problem at Cloudflare, or the internet provider blocks trycloudflare.com; the panel tries again automatically, or use your own address.',
    `- ... does not lead to the mini app: set the public hostname service in Cloudflare to http://localhost:${miniAppPort}. Cloudflare does not accept the tunnel token: copy the token again and enter it in the panel.`,
    '- Own server: the key in the panel and A2A_RELAY_KEY in the .env file on the server have to be the same. Without a valid certificate, wait a minute after the first start, then check the DNS record and that ports 80 and 443 are open.',
    '- Your Telegram account is not allowed: add the number from the message to Allowed user ids.',
    '- This page was open for too long: close the page and open it again from the bot.'
  ];

  return lines.join('\n') + '\n';
}

module.exports = { buildSetupGuide, currentState };
