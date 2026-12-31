const AREAS = ['overview', 'settings', 'accounts', 'teams', 'presets', 'services', 'telegram'];

const ACTIONS = [
  'settings.set',
  'team.create',
  'team.update',
  'team.delete',
  'preset.create',
  'preset.update',
  'preset.default',
  'preset.delete',
  'account.create',
  'account.update',
  'account.delete'
];

const TOOLS = [
  {
    name: 'a2a_config_read',
    title: 'Read a2a-panel Configuration',
    description: 'Read the current configuration of a2a-panel: overview, settings, accounts, teams, presets, API services or Telegram and mini app status. Secrets, email addresses and sign-in folders are never returned.',
    inputSchema: {
      type: 'object',
      properties: {
        area: {
          type: 'string',
          enum: AREAS,
          description: 'Which part of the setup to read. Default: overview.'
        }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  },
  {
    name: 'a2a_config_change',
    title: 'Change a2a-panel Configuration',
    description: 'Change settings, teams, presets or accounts in a2a-panel. Validates all changes before applying any. Harmless changes apply at once. Changes that open remote access, change executable or registry sources, delete something, or include an API key, endpoint address or secret create one approval card that only the user at the computer can approve in the panel.',
    inputSchema: {
      type: 'object',
      properties: {
        changes: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          description: 'List of 1 to 20 changes to validate together and apply in order.',
          items: {
            type: 'object',
            properties: {
              action: {
                type: 'string',
                enum: ACTIONS,
                description: [
                  'Action to perform:',
                  '- settings.set: set keys via values ({ KEY: value }, null resets to default). Free limit/notification keys apply at once; all other keys need panel approval.',
                  '- team.create: create a team with id, name, leader, members (and optional description, preset, workspace, maxParallel, review) OR from template with optional id, name, description, workspace, preset, maxParallel, review, leader, members.',
                  '- team.update: update team by id with any of name, description, leader, members, preset, workspace, maxParallel, review.',
                  '- team.delete: delete team by id (needs panel approval).',
                  '- preset.create: create preset with id and optional title, description, template, from, files.',
                  '- preset.update: update preset by id with title, description and/or files.',
                  '- preset.default: set default preset by id, or null/"none" to clear.',
                  '- preset.delete: delete preset by id (needs panel approval).',
                  '- account.create: create account with provider (agy, claude, codex), optional id, label, model; for an API service also pass service, apiKey, baseUrl, fastModel (needs panel approval when service, apiKey or baseUrl is used).',
                  '- account.update: update account by id with label, model and/or budget ({ period: day|week|month, tokens: >=1000, stop: bool } or null to remove). Removing or loosening a budget that stops the account needs panel approval.',
                  '- account.delete: delete account by id (needs high-risk panel approval).'
                ].join(' ')
              },
              values: {
                type: 'object',
                description: 'For settings.set: map of setting keys to new values; null resets a key to its default.'
              },
              id: {
                type: ['string', 'null'],
                description: 'Resource id for team.*, preset.*, account.*. Optional for team.create with template and for account.create. Use null or "none" with preset.default to clear the default preset.'
              },
              template: {
                type: 'string',
                description: 'Starter template id for team.create (from teams area) or preset.create (from presets area).'
              },
              from: {
                type: 'string',
                description: 'For preset.create: existing preset id to copy.'
              },
              name: {
                type: 'string',
                description: 'For team.create and team.update: team name, up to 80 characters.'
              },
              title: {
                type: 'string',
                description: 'For preset.create and preset.update: preset title, up to 80 characters.'
              },
              description: {
                type: 'string',
                description: 'Short description (up to 300 characters) for team.create, team.update, preset.create or preset.update.'
              },
              leader: {
                type: 'object',
                description: 'For team.create and team.update: { account, model?, effort?: low|medium|high|xhigh|max, instructions? }.',
                properties: {
                  account: { type: 'string' },
                  model: { type: ['string', 'null'] },
                  effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'] },
                  instructions: { type: 'string' }
                }
              },
              members: {
                type: 'array',
                description: 'For team.create and team.update: 1 to 12 members [{ account, roles?: string[], notes? }].',
                items: {
                  type: 'object',
                  properties: {
                    account: { type: 'string' },
                    roles: { type: 'array', items: { type: 'string' } },
                    notes: { type: 'string' }
                  },
                  required: ['account']
                }
              },
              preset: {
                type: ['string', 'null'],
                description: 'For team.create and team.update: preset id, "none", or null.'
              },
              workspace: {
                type: ['string', 'null'],
                description: 'For team.create and team.update: absolute path to an existing directory, or null.'
              },
              maxParallel: {
                type: 'number',
                description: 'For team.create and team.update: integer 1 to 4.'
              },
              review: {
                type: 'boolean',
                description: 'For team.create and team.update: whether the leader reviews changes after tasks finish.'
              },
              files: {
                type: 'array',
                description: 'For preset.create and preset.update: up to 30 markdown files [{ name: "*.md", content }].',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    content: { type: 'string' }
                  },
                  required: ['name', 'content']
                }
              },
              provider: {
                type: 'string',
                enum: ['agy', 'claude', 'codex'],
                description: 'For account.create: CLI provider (agy, claude or codex). Optional when service is given.'
              },
              label: {
                type: 'string',
                description: 'For account.create and account.update: display label.'
              },
              service: {
                type: 'string',
                description: 'For account.create: API service id from a2a_config_read (area "services").'
              },
              apiKey: {
                type: 'string',
                description: 'For account.create with a service: API key secret. Held in server memory only while awaiting approval and never saved in approvals or printed.'
              },
              baseUrl: {
                type: 'string',
                description: 'For account.create with a service: custom endpoint URL (https://, or http://localhost for local gateways).'
              },
              model: {
                type: ['string', 'null'],
                description: 'For account.create and account.update: default model id.'
              },
              fastModel: {
                type: ['string', 'null'],
                description: 'For account.create with a Claude API service: optional smaller/faster model id.'
              },
              budget: {
                type: ['object', 'null'],
                description: 'For account.update: { period: "day"|"week"|"month", tokens: integer >= 1000, stop: boolean }, or null to remove the budget. stop true ends work at the limit, false only warns. When you change an existing budget, leave stop out to keep the current choice.',
                properties: {
                  period: { type: 'string', enum: ['day', 'week', 'month'] },
                  tokens: { type: 'number' },
                  stop: { type: 'boolean' }
                }
              }
            },
            required: ['action']
          }
        },
        reason: {
          type: 'string',
          description: 'Optional plain explanation shown to the user on the approval card (up to 1000 characters). Do not include secrets here.'
        }
      },
      required: ['changes'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }
  }
];

const NAMES = new Set(TOOLS.map((tool) => tool.name));
const handles = (name) => NAMES.has(name);

function formatValue(setting) {
  if (setting.type === 'secret') return setting.isSet ? 'set' : 'not set';
  if (setting.type === 'bool') return setting.value ? 'on' : 'off';
  if (setting.value === '' || setting.value === null || setting.value === undefined) return '(empty)';
  return setting.unit ? `${setting.value} ${setting.unit}` : String(setting.value);
}

function formatDefault(setting) {
  if (setting.type === 'secret') return 'not set';
  if (setting.type === 'bool') return setting.default ? 'on' : 'off';
  if (setting.default === '' || setting.default === null || setting.default === undefined) return '(empty)';
  return setting.unit ? `${setting.default} ${setting.unit}` : String(setting.default);
}

function formatRange(setting) {
  if (setting.min !== undefined && setting.max !== undefined) return `${setting.min}..${setting.max}`;
  if (setting.min !== undefined) return `>= ${setting.min}`;
  if (setting.max !== undefined) return `<= ${setting.max}`;
  return null;
}

function formatBudget(budget) {
  if (!budget) return 'none';
  return `${budget.tokens.toLocaleString('en-US')} tokens a ${budget.period}, then ${budget.stop ? 'stop' : 'only warn'}`;
}

function formatOverview(config) {
  const signedIn = config.accounts.filter((a) => a.signInState === 'signed-in').length;
  const tg = config.telegram;
  const app = tg.miniapp;
  const lines = [
    `a2a-panel ${config.version}`,
    `Accounts: ${signedIn} of ${config.accounts.length} signed in`,
    `Teams: ${config.teams.list.length}${config.teams.list.length ? ` (${config.teams.list.map((t) => t.id).join(', ')})` : ''}`,
    `Default preset: ${config.presets.defaultPreset || 'none'}`,
    `Telegram: ${tg.enabled ? tg.state : 'off'}${tg.bot ? ` (@${tg.bot})` : ''}`,
    `Mini app: ${app.enabled ? `on (tunnel: ${app.tunnelState})` : 'off'}`
  ];

  const missing = [];
  if (signedIn === 0) {
    const first = config.accounts[0];
    missing.push(`No account is signed in: run "a2a-panel accounts login ${first ? first.id : 'claude'}" on the computer, or add an API service account with { action: "account.create", service: "<service>", apiKey: "<key>" }.`);
  }
  if (!config.teams.list.length) {
    const sampleTpl = config.teams.templates[0] ? config.teams.templates[0].id : 'review-audit';
    missing.push(`No teams configured: { action: "team.create", template: "${sampleTpl}" }.`);
  }
  if (!config.presets.defaultPreset) {
    if (config.presets.list.length) {
      missing.push(`No default preset: { action: "preset.default", id: "${config.presets.list[0].id}" }.`);
    } else {
      const samplePresetTpl = config.presets.templates[0] ? config.presets.templates[0].id : 'nestjs-react';
      missing.push(`No default preset: { action: "preset.create", id: "${samplePresetTpl}", template: "${samplePresetTpl}" } and { action: "preset.default", id: "${samplePresetTpl}" }.`);
    }
  }
  if (!config.accounts.some((a) => a.budget)) {
    const target = config.accounts[0] ? config.accounts[0].id : 'agy';
    missing.push(`No token budget set: { action: "account.update", id: "${target}", budget: { period: "day", tokens: 1000000, stop: false } }.`);
  }
  if (!tg.enabled || !tg.botTokenSet || !tg.chatIdSet) {
    const needed = {};
    if (!tg.enabled) needed.A2A_TELEGRAM_ENABLED = true;
    if (!tg.botTokenSet) needed.A2A_TELEGRAM_BOT_TOKEN = '<bot token>';
    if (!tg.chatIdSet) needed.A2A_TELEGRAM_CHAT_ID = '<chat id>';
    missing.push(`Telegram not fully set up: { action: "settings.set", values: ${JSON.stringify(needed)} }.`);
  } else if (tg.chatType === 'group' && tg.allowedUsersCount === 0) {
    missing.push('Telegram group chat has no allowed user ids: { action: "settings.set", values: { A2A_TELEGRAM_ALLOWED_USER_IDS: "<user ids>" } }.');
  }
  if (!app.enabled) {
    missing.push('Mini app is off: { action: "settings.set", values: { A2A_MINIAPP_ENABLED: true } }.');
  } else if (Boolean(app.relayHost) !== Boolean(app.relayKeySet)) {
    missing.push(`The connection to the user's own server is incomplete: { action: "settings.set", values: { ${app.relayHost ? 'A2A_RELAY_KEY' : 'A2A_RELAY_HOST'}: "<value>" } }.`);
  } else if (!app.relayHost && Boolean(app.tunnelHostname) !== Boolean(app.tunnelTokenSet)) {
    const key = app.tunnelHostname ? 'A2A_TUNNEL_TOKEN' : 'A2A_TUNNEL_HOSTNAME';
    missing.push(`Mini app custom tunnel is incomplete: { action: "settings.set", values: { ${key}: "<value>" } }.`);
  }

  lines.push('', 'Not set up yet:');
  if (missing.length) {
    for (const item of missing) lines.push(`- ${item}`);
  } else {
    lines.push('- Everything is set up.');
  }
  return lines.join('\n');
}

function formatSettings(config) {
  const groups = new Map();
  for (const setting of config.settings) {
    if (!groups.has(setting.group)) groups.set(setting.group, []);
    groups.get(setting.group).push(setting);
  }
  const sections = [];
  for (const [group, items] of groups) {
    const lines = [`[${group}]`];
    for (const s of items) {
      const range = formatRange(s);
      const parts = [
        `type=${s.type}`,
        ...(range ? [`range=${range}`] : []),
        ...(s.unit ? [`unit=${s.unit}`] : []),
        `default=${formatDefault(s)}`,
        `current=${formatValue(s)}`,
        s.source === 'env' ? 'source=env (cannot be changed here)' : `source=${s.source}`,
        s.needsApproval ? 'needs approval' : 'free'
      ];
      lines.push(`- ${s.key} (${s.label}): ${parts.join(', ')}`);
      lines.push(`  ${s.help}`);
    }
    sections.push(lines.join('\n'));
  }
  return sections.join('\n\n');
}

function formatAccounts(config) {
  if (!config.accounts.length) return 'No accounts configured.';
  return config.accounts.map((a) => {
    const parts = [
      `provider=${a.provider}`,
      `state=${a.signInState}`,
      `budget=${formatBudget(a.budget)}`
    ];
    if (a.service) parts.push(`service=${a.serviceName || a.service}`);
    if (a.baseUrl) parts.push(`address=${a.baseUrl}`);
    if (a.model) parts.push(`model=${a.model}`);
    if (a.sharesSignInWith) parts.push(`shares sign-in with=${a.sharesSignInWith}`);
    return `- ${a.id} ("${a.label}"): ${parts.join(', ')}`;
  }).join('\n');
}

function formatTeams(config) {
  const lines = ['Configured teams:'];
  if (!config.teams.list.length) {
    lines.push('- (none)');
  } else {
    for (const t of config.teams.list) {
      const members = t.members.map((m) => `${m.account} [${m.roles.length ? m.roles.join(', ') : 'any'}]`).join('; ');
      lines.push(`- ${t.id} ("${t.name}"): leader=${t.leader ? `${t.leader.account} (${t.leader.effort})` : 'none'}, workspace=${t.workspace || '(none)'}, members=${members}`);
    }
  }
  lines.push('', 'Team templates (use with team.create { template }):');
  if (!config.teams.templates.length) {
    lines.push('- (none)');
  } else {
    for (const tpl of config.teams.templates) {
      lines.push(`- ${tpl.id} ("${tpl.title}"): ${tpl.description}`);
    }
  }
  return lines.join('\n');
}

function formatPresets(config) {
  const lines = [`Presets (default: ${config.presets.defaultPreset || 'none'}):`];
  if (!config.presets.list.length) {
    lines.push('- (none)');
  } else {
    for (const p of config.presets.list) {
      const files = (p.files || []).map((f) => f.name).join(', ') || '(none)';
      lines.push(`- ${p.id}${p.isDefault ? ' (default)' : ''}: ${p.title}${p.description ? ` — ${p.description}` : ''} | files: ${files}`);
    }
  }
  lines.push('', 'Preset templates (use with preset.create { id, template }):');
  if (!config.presets.templates.length) {
    lines.push('- (none)');
  } else {
    for (const tpl of config.presets.templates) {
      lines.push(`- ${tpl.id}: ${tpl.title}${tpl.description ? ` — ${tpl.description}` : ''}`);
    }
  }
  return lines.join('\n');
}

function formatServices(config) {
  return config.services.map((s) => {
    const flags = [
      `provider=${s.provider}`,
      s.needsModel ? 'model required' : 'model optional',
      s.baseUrlRequired ? 'address required' : s.baseUrl ? `default address=${s.baseUrl}` : 'default provider address',
      s.keyOptional ? 'apiKey optional' : 'apiKey required'
    ];
    return `- ${s.id} (${s.name}): ${flags.join(', ')}`;
  }).join('\n');
}

function formatTelegram(config) {
  const tg = config.telegram;
  const app = tg.miniapp;
  const lines = [
    `Telegram remote control: ${tg.enabled ? 'on' : 'off'} (state: ${tg.state})`,
    `Bot: ${tg.bot ? `@${tg.bot}` : 'not connected'}, token: ${tg.botTokenSet ? 'set' : 'not set'}`,
    `Chat: ${tg.chatIdSet ? `set (${tg.chatType})` : 'not set'}`,
    `Allowed people: ${tg.allowedUsersCount > 0 ? `${tg.allowedUsersCount} user${tg.allowedUsersCount === 1 ? '' : 's'}` : tg.chatType === 'private' ? 'private chat owner only' : '0'}`,
    `Start work from Telegram: ${tg.allowRun ? 'on' : 'off'}`,
    `Workspace: ${tg.workspace || 'not set'}`,
    `Terminal control: ${tg.terminals ? 'on' : 'off'}`,
    `Mini app: ${app.enabled ? 'on' : 'off'} (gateway: ${app.gatewayListening ? `listening on port ${app.port}` : `not listening, port ${app.port}`}, access: ${app.accessWho}, ${app.accessCount} allowed)`,
    `Tunnel: ${app.tunnelState} (mode: ${app.tunnelMode}${app.tunnelHostname ? `, hostname: ${app.tunnelHostname}` : ''}, token: ${app.tunnelTokenSet ? 'set' : 'not set'}${app.tunnelUrl ? `, url: ${app.tunnelUrl}` : ''})`,
    `Own server: ${app.relayHost || 'not set'}, key: ${app.relayKeySet ? 'set' : 'not set'}`
  ];
  if (tg.lastError) lines.push(`Telegram error: ${tg.lastError}`);
  if (app.tunnelError) lines.push(`Tunnel error: ${app.tunnelError}`);
  if (app.accessReason) lines.push(`Mini app access note: ${app.accessReason}`);

  const missing = [];
  if (!tg.botTokenSet) missing.push('Bot token (A2A_TELEGRAM_BOT_TOKEN)');
  if (!tg.chatIdSet) missing.push('Chat id (A2A_TELEGRAM_CHAT_ID; press Start in the Telegram chat first)');
  if (!tg.enabled) missing.push('Enable Telegram (A2A_TELEGRAM_ENABLED: true)');
  if (tg.chatType === 'group' && tg.allowedUsersCount === 0) missing.push('Allowed user ids for group chat (A2A_TELEGRAM_ALLOWED_USER_IDS)');
  if (tg.allowRun && !tg.workspace) missing.push('Workspace for /run (A2A_TELEGRAM_WORKSPACE)');
  if (app.enabled && Boolean(app.relayHost) !== Boolean(app.relayKeySet)) {
    missing.push(app.relayHost ? 'Server key (A2A_RELAY_KEY)' : 'Address of the own server (A2A_RELAY_HOST)');
  } else if (app.enabled && !app.relayHost && Boolean(app.tunnelHostname) !== Boolean(app.tunnelTokenSet)) {
    missing.push(app.tunnelHostname ? 'Tunnel token (A2A_TUNNEL_TOKEN)' : 'Tunnel hostname (A2A_TUNNEL_HOSTNAME)');
  }
  if (missing.length) {
    lines.push('', 'Missing:');
    for (const item of missing) lines.push(`- ${item}`);
  }
  return lines.join('\n');
}

function formatRead(area, config) {
  if (area === 'settings') return formatSettings(config);
  if (area === 'accounts') return formatAccounts(config);
  if (area === 'teams') return formatTeams(config);
  if (area === 'presets') return formatPresets(config);
  if (area === 'services') return formatServices(config);
  if (area === 'telegram') return formatTelegram(config);
  return formatOverview(config);
}

function formatAppliedLines(summary, nextSteps) {
  const lines = [...(summary || [])];
  if (nextSteps && nextSteps.length) {
    for (const step of nextSteps) lines.push(step);
  }
  return lines.join('\n');
}

function formatApprovalOutcome(approval) {
  if (approval.state === 'done') {
    const body = formatAppliedLines(approval.result && approval.result.summary, approval.result && approval.result.nextSteps);
    return {
      text: body ? `APPROVED by ${approval.decidedBy} at ${approval.decidedAt}.\n${body}` : `APPROVED by ${approval.decidedBy} at ${approval.decidedAt}.`,
      isError: false
    };
  }
  if (approval.state === 'rejected') {
    return {
      text: `REJECTED by ${approval.decidedBy} at ${approval.decidedAt}. Nothing was changed.`,
      isError: false
    };
  }
  if (approval.state === 'failed') {
    return {
      text: `FAILED: ${approval.error || 'The changes could not be applied.'}`,
      isError: true
    };
  }
  return {
    text: 'NO ANSWER in time. Nothing was changed.',
    isError: false
  };
}

async function run(name, args = {}, helpers = {}) {
  if (name === 'a2a_config_read') {
    const area = args.area || 'overview';
    const config = await helpers.serverRequest('/api/config', null, 15000, 'GET');
    return formatRead(area, config);
  }
  if (name === 'a2a_config_change') {
    const response = await helpers.serverRequest('/api/config/changes', {
      changes: args.changes,
      reason: args.reason
    }, 30000, 'POST');
    if (response.status === 'applied') {
      return formatAppliedLines(response.summary, response.nextSteps) || 'No changes applied.';
    }
    const decided = await helpers.waitForApproval(response.approval);
    if (!decided) return null;
    return formatApprovalOutcome(decided);
  }
  throw new Error(`Unknown config tool: ${name}`);
}

module.exports = { TOOLS, handles, run, formatBudget, formatRead, formatApprovalOutcome };
