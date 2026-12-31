const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const settings = require('./settings');
const approvals = require('./approvals');
const teams = require('./teams');
const presets = require('./presets');
const accounts = require('./accounts');
const providers = require('./providers');
const apiServices = require('./api-services');
const telegram = require('./telegram');
const miniapp = require('./miniapp');
const { getAgentCard } = require('./dispatcher');
const { processExists } = require('./platform');
const { formatBudget } = require('./config-tools');
const { hideSecrets, HIDDEN } = require('./secret-filter');
const { audit } = require('./session-audit');

const { ApprovalError } = approvals;
const PKG_VERSION = require('../package.json').version;

const FREE_SETTINGS = new Set([
  'A2A_TASK_TIMEOUT_MS',
  'A2A_IDLE_TIMEOUT_MS',
  'A2A_MAX_CONCURRENT',
  'A2A_MAX_OUTPUT_CHARS',
  'A2A_KILL_ESCALATION_MS',
  'A2A_VERIFY_TIMEOUT_MS',
  'A2A_LOG_RETENTION_DAYS',
  'A2A_MAX_SESSIONS',
  'A2A_KEEP_SIGN_INS',
  'A2A_TASK_MAX_MEMORY_MB',
  'A2A_TASK_MAX_CPU_PERCENT',
  'A2A_TASK_LOW_PRIORITY',
  'A2A_TEAM_ATTEMPTS',
  'A2A_TEAM_FIX_ROUNDS',
  'A2A_UPDATE_CHECK',
  'A2A_TELEGRAM_NOTIFY_TASKS',
  'A2A_TELEGRAM_NOTIFY_RUNS',
  'A2A_TELEGRAM_NOTIFY_SESSIONS',
  'A2A_TELEGRAM_NOTIFY_ACCOUNTS'
]);

const ACTIONS = new Set([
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
]);

const MAX_CHANGES = 20;
const MAX_REASON_CHARS = 1000;
const TEAM_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;
const TEAM_RESERVED = new Set(['none', 'default', 'batch']);
const TEAM_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const UNFINISHED_RUN_STATUSES = new Set(['planning', 'planned', 'running', 'reviewing']);
const PRESET_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;
const PRESET_RESERVED = new Set(['none', 'default']);
const PRESET_FILE_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}\.md$/;
const ACCOUNT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;
const ACCOUNT_RESERVED = new Set(['agy', 'claude', 'codex', 'none', 'default', 'system', 'logins']);
const API_KEY_PATTERN = /^[\x21-\x7e]{8,1024}$/;
const LOCAL_KEY_PATTERN = /^[\x21-\x7e]{1,1024}$/;
const BUDGET_PERIODS = new Set(['day', 'week', 'month']);
const HIGH_RISK_GROUPS = new Set(['telegram', 'miniapp']);
const SECRET_MARKER = '__secretSlot';
const RESTART_ERROR = 'Ask the AI to send the change again: the server was restarted in the meantime.';
const PANEL_ONLY_ERROR = 'Approve this in the panel on your computer.';
const DEFINITION_BY_KEY = new Map(settings.DEFINITIONS.map((def) => [def.key, def]));

class ConfigChangeError extends Error {
  constructor(message, code = 400) {
    super(message);
    this.code = code;
  }
}

let hooks = {
  onSettingsChanged: async () => {},
  onTeamsChanged: () => {},
  onPresetsChanged: () => {},
  onAccountsChanged: () => {}
};

function connect(next) {
  hooks = { ...hooks, ...next };
}

const secretVault = new Map();
const approvalSecrets = new Map();

approvals.onChange((card) => {
  if (card.kind !== 'config-change') return;
  if (card.state === 'pending' || card.state === 'executing') return;
  const ref = approvalSecrets.get(card.id);
  if (ref) {
    secretVault.delete(ref);
    approvalSecrets.delete(card.id);
  }
});

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function scrubText(text, secrets = []) {
  let clean = hideSecrets(String(text || ''));
  for (const secret of secrets) {
    if (secret && typeof secret === 'string') clean = clean.split(secret).join(HIDDEN);
  }
  return clean;
}

function formatSettingValue(def, value) {
  if (def.type === 'secret') return value ? 'set' : 'not set';
  if (def.type === 'bool') return value ? 'on' : 'off';
  if (value === '' || value === null || value === undefined) return '(empty)';
  return def.unit ? `${value} ${def.unit}` : String(value);
}

function loosensLimit(before, after) {
  if (!before || !before.stop) return false;
  return !after || !after.stop || after.period !== before.period || after.tokens > before.tokens;
}

function createOverlay() {
  const existingAccounts = new Map(accounts.listAccounts().map((a) => [a.id, { ...a, budget: a.budget ? { ...a.budget } : null, apiKey: a.apiKey ? { ...a.apiKey } : null }]));
  const existingTeams = new Map(teams.listTeams().map((t) => [t.id, { ...t, leader: t.leader ? { ...t.leader } : null, members: (t.members || []).map((m) => ({ ...m })) }]));
  const existingPresets = new Map(presets.listPresets().map((p) => [p.id, { ...p }]));
  const currentSettings = new Map();
  for (const def of settings.DEFINITIONS) {
    if (def.group === 'hidden') continue;
    currentSettings.set(def.key, settings.get(def.key));
  }
  return {
    accounts: existingAccounts,
    teams: existingTeams,
    presets: existingPresets,
    defaultPreset: presets.getDefaultPresetId(),
    settings: currentSettings
  };
}

function nextAccountId(provider, overlay) {
  for (let n = 2; ; n++) {
    const candidate = `${provider}-${n}`;
    if (!overlay.accounts.has(candidate) && !ACCOUNT_RESERVED.has(candidate)) return candidate;
  }
}

function nextTemplateTeamId(templateId, overlay) {
  let candidate = templateId;
  for (let n = 2; overlay.teams.has(candidate) || TEAM_RESERVED.has(candidate); n++) {
    candidate = `${templateId}-${n}`;
  }
  return candidate;
}

function validModelValue(model) {
  const value = typeof model === 'string' ? model.trim() : '';
  if (!value) return null;
  if (!providers.MODEL_PATTERN.test(value)) {
    throw new ConfigChangeError('Invalid model name: use letters, digits and . : _ - / ~ @ + [ ] (at most 128)');
  }
  return value;
}

function validatePresetFiles(files) {
  if (!Array.isArray(files)) throw new ConfigChangeError('files must be a list');
  if (files.length > 30) throw new ConfigChangeError('A preset can hold at most 30 files');
  const seen = new Set();
  return files.map((file) => {
    if (!file || typeof file.name !== 'string' || !PRESET_FILE_PATTERN.test(file.name)) {
      throw new ConfigChangeError(`Invalid file name "${file && file.name}". Use lowercase letters, digits, "-", "_" or "." and end with .md`);
    }
    if (seen.has(file.name)) throw new ConfigChangeError(`Duplicate file name "${file.name}"`);
    seen.add(file.name);
    if (typeof file.content !== 'string') throw new ConfigChangeError(`File "${file.name}" has no content`);
    if (file.content.length > 20000) throw new ConfigChangeError(`File "${file.name}" is longer than 20000 characters`);
    return { name: file.name, content: file.content };
  });
}

function validateTeamBody(data, overlay) {
  const { name, description, leader, members, preset, workspace, maxParallel, review } = data;
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 80) {
    throw new ConfigChangeError('name is required and must be at most 80 characters');
  }
  if (description !== undefined && description !== null) {
    if (typeof description !== 'string' || description.length > 300) {
      throw new ConfigChangeError('description must be at most 300 characters');
    }
  }
  if (!isPlainObject(leader)) throw new ConfigChangeError('leader is required');
  if (typeof leader.account !== 'string' || !overlay.accounts.has(leader.account)) {
    throw new ConfigChangeError(`Leader account "${leader.account}" does not exist`);
  }
  const effort = leader.effort || 'medium';
  if (!TEAM_EFFORTS.has(effort)) throw new ConfigChangeError(`Invalid leader effort "${leader.effort}"`);
  let model = leader.model || null;
  if (model !== null) {
    if (typeof model !== 'string' || !providers.MODEL_PATTERN.test(model)) throw new ConfigChangeError('Invalid leader model');
  }
  const instructions = leader.instructions || '';
  if (typeof instructions !== 'string' || instructions.length > 8000) {
    throw new ConfigChangeError('leader instructions must be at most 8000 characters');
  }
  if (!Array.isArray(members) || members.length < 1 || members.length > 12) {
    throw new ConfigChangeError('members must be an array of 1 to 12 members');
  }
  const card = getAgentCard();
  const allRoles = new Set((card.skills || card.roles || []).map((s) => s.id));
  const seenAccounts = new Set();
  const validatedMembers = [];
  for (const member of members) {
    if (!isPlainObject(member) || typeof member.account !== 'string') {
      throw new ConfigChangeError('member account is required');
    }
    if (!overlay.accounts.has(member.account)) {
      throw new ConfigChangeError(`Member account "${member.account}" does not exist`);
    }
    if (seenAccounts.has(member.account)) {
      throw new ConfigChangeError(`Duplicate member account "${member.account}"`);
    }
    seenAccounts.add(member.account);
    let roles = [];
    if (member.roles !== undefined && member.roles !== null) {
      if (!Array.isArray(member.roles)) throw new ConfigChangeError('member roles must be an array');
      for (const role of member.roles) {
        if (!allRoles.has(role)) throw new ConfigChangeError(`Unknown role "${role}" for member "${member.account}"`);
      }
      roles = [...member.roles];
    }
    let notes = '';
    if (member.notes !== undefined && member.notes !== null) {
      if (typeof member.notes !== 'string' || member.notes.length > 300) {
        throw new ConfigChangeError('member notes must be at most 300 characters');
      }
      notes = member.notes;
    }
    validatedMembers.push({ account: member.account, roles, notes });
  }
  let validatedPreset = null;
  if (preset !== undefined && preset !== null) {
    if (preset === 'none' || preset === '') {
      validatedPreset = preset === 'none' ? 'none' : null;
    } else {
      if (typeof preset !== 'string') throw new ConfigChangeError('preset must be null, "none" or a preset id');
      if (!overlay.presets.has(preset)) throw new ConfigChangeError(`Unknown preset "${preset}"`);
      validatedPreset = preset;
    }
  }
  let validatedWorkspace = null;
  if (workspace !== undefined && workspace !== null && workspace !== '') {
    if (typeof workspace !== 'string' || !path.isAbsolute(workspace)) {
      throw new ConfigChangeError('workspace must be an absolute path or null');
    }
    let stat;
    try {
      stat = fs.statSync(workspace);
    } catch (err) {
      throw new ConfigChangeError('workspace directory does not exist');
    }
    if (!stat.isDirectory()) throw new ConfigChangeError('workspace is not a directory');
    validatedWorkspace = workspace;
  }
  const effectiveMaxParallel = maxParallel === undefined ? 1 : maxParallel;
  if (!Number.isInteger(effectiveMaxParallel) || effectiveMaxParallel < 1 || effectiveMaxParallel > 4) {
    throw new ConfigChangeError('maxParallel must be an integer between 1 and 4');
  }
  const effectiveReview = review === undefined ? false : review;
  if (typeof effectiveReview !== 'boolean') throw new ConfigChangeError('review must be a boolean');
  return {
    name: name.trim(),
    description: (description && typeof description === 'string' && description.trim()) || '',
    leader: { account: leader.account, model, effort, instructions },
    members: validatedMembers,
    preset: validatedPreset,
    workspace: validatedWorkspace,
    maxParallel: effectiveMaxParallel,
    review: effectiveReview
  };
}

function validateBudget(budget, existing) {
  if (budget === null) return null;
  if (!isPlainObject(budget)) throw new ConfigChangeError('budget must be an object { period, tokens, stop } or null');
  const { period, tokens, stop = existing ? existing.stop : undefined } = budget;
  if (!BUDGET_PERIODS.has(period)) throw new ConfigChangeError('Budget period must be day, week, or month');
  if (!Number.isInteger(tokens) || tokens < 1000) throw new ConfigChangeError('Budget tokens must be an integer >= 1000');
  if (typeof stop !== 'boolean') throw new ConfigChangeError('Budget stop must be a boolean');
  return { period, tokens, stop };
}

function validateOneChange(change, overlay) {
  if (!isPlainObject(change)) throw new ConfigChangeError('Each change must be an object');
  const { action } = change;
  if (typeof action !== 'string' || !ACTIONS.has(action)) {
    throw new ConfigChangeError(`Unknown action "${action}"`);
  }

  if (action === 'settings.set') {
    if (!isPlainObject(change.values) || Object.keys(change.values).length === 0) {
      throw new ConfigChangeError('values must be a non-empty object of settings');
    }
    let checked;
    try {
      checked = settings.check(change.values);
    } catch (err) {
      throw new ConfigChangeError(err.message, err.code || 400);
    }
    let needsApproval = false;
    let highRisk = false;
    const facts = [];
    const entries = [];
    for (const [key, parsed] of Object.entries(checked)) {
      const def = DEFINITION_BY_KEY.get(key);
      if (!FREE_SETTINGS.has(key)) needsApproval = true;
      if (HIGH_RISK_GROUPS.has(def.group)) highRisk = true;
      const oldVal = overlay.settings.get(key);
      const nextVal = parsed === null ? def.default : parsed;
      const isSecretValue = def.type === 'secret' && parsed !== null && parsed !== '';
      const oldText = formatSettingValue(def, oldVal);
      const newText = isSecretValue
        ? 'new value (hidden)'
        : parsed === null
          ? `${formatSettingValue(def, def.default)} (default)`
          : formatSettingValue(def, nextVal);
      facts.push({ label: def.label, value: `${oldText} → ${newText}` });
      entries.push({ key, def, value: parsed, isSecretValue, oldText, newText });
      overlay.settings.set(key, nextVal);
    }
    return {
      action,
      needsApproval,
      highRisk,
      facts,
      entries,
      normalized: { action, values: checked }
    };
  }

  if (action === 'team.create') {
    let base = {};
    if (change.template !== undefined && change.template !== null) {
      if (typeof change.template !== 'string') throw new ConfigChangeError('template must be a string');
      try {
        base = teams.draftFromTemplate(change.template);
      } catch (err) {
        throw new ConfigChangeError(err.message, err.code || 400);
      }
      base.id = nextTemplateTeamId(change.template, overlay);
    }
    const id = change.id !== undefined ? change.id : base.id;
    if (typeof id !== 'string' || !TEAM_ID_PATTERN.test(id) || TEAM_RESERVED.has(id)) {
      throw new ConfigChangeError('Invalid team id');
    }
    if (overlay.teams.has(id)) throw new ConfigChangeError(`Team "${id}" already exists`, 409);
    const mergedLeader = change.leader !== undefined
      ? (isPlainObject(change.leader) && isPlainObject(base.leader) ? { ...base.leader, ...change.leader } : change.leader)
      : base.leader;
    const candidate = {
      name: change.name !== undefined ? change.name : base.name,
      description: change.description !== undefined ? change.description : base.description,
      leader: mergedLeader,
      members: change.members !== undefined ? change.members : base.members,
      preset: change.preset !== undefined ? change.preset : base.preset,
      workspace: change.workspace !== undefined ? change.workspace : base.workspace,
      maxParallel: change.maxParallel !== undefined ? change.maxParallel : base.maxParallel,
      review: change.review !== undefined ? change.review : base.review
    };
    const validated = validateTeamBody(candidate, overlay);
    const teamRecord = { id, ...validated };
    overlay.teams.set(id, teamRecord);
    return {
      action,
      needsApproval: false,
      highRisk: false,
      facts: [{ label: `Team ${id}`, value: `none → ${validated.name}` }],
      normalized: { action, id, ...validated }
    };
  }

  if (action === 'team.update') {
    const { id } = change;
    if (typeof id !== 'string' || !TEAM_ID_PATTERN.test(id)) throw new ConfigChangeError(`Invalid team id "${id}"`);
    const existing = overlay.teams.get(id);
    if (!existing) throw new ConfigChangeError(`Team "${id}" not found`, 404);
    const fields = ['name', 'description', 'leader', 'members', 'preset', 'workspace', 'maxParallel', 'review'];
    const provided = fields.filter((field) => change[field] !== undefined);
    if (!provided.length) throw new ConfigChangeError('Provide at least one field to update on the team');
    const mergedLeader = change.leader !== undefined
      ? (isPlainObject(change.leader) && isPlainObject(existing.leader) ? { ...existing.leader, ...change.leader } : change.leader)
      : existing.leader;
    const candidate = { ...existing };
    for (const field of provided) candidate[field] = field === 'leader' ? mergedLeader : change[field];
    const validated = validateTeamBody(candidate, overlay);
    overlay.teams.set(id, { id, ...validated });
    return {
      action,
      needsApproval: false,
      highRisk: false,
      facts: [{ label: `Team ${id}`, value: `${existing.name} → ${validated.name} (${provided.join(', ')})` }],
      normalized: { action, id, patch: { ...validated }, updatedFields: provided }
    };
  }

  if (action === 'team.delete') {
    const { id } = change;
    if (typeof id !== 'string' || !TEAM_ID_PATTERN.test(id)) throw new ConfigChangeError(`Invalid team id "${id}"`);
    const existing = overlay.teams.get(id);
    if (!existing) throw new ConfigChangeError(`Team "${id}" not found`, 404);
    const live = teams.listRuns({ teamId: id, limit: Infinity }).find((run) => UNFINISHED_RUN_STATUSES.has(run.status) && run.pid > 1 && processExists(run.pid));
    if (live) {
      throw new ConfigChangeError(`Team "${id}" has an unfinished run (${live.id} is ${live.status}). Cancel it or wait for it to finish first.`, 409);
    }
    overlay.teams.delete(id);
    return {
      action,
      needsApproval: true,
      highRisk: false,
      facts: [{ label: `Team ${id}`, value: `${existing.name} → deleted` }],
      normalized: { action, id, previousName: existing.name }
    };
  }

  if (action === 'preset.create') {
    const { id, title, description, template, from, files } = change;
    if (typeof id !== 'string' || !PRESET_ID_PATTERN.test(id) || PRESET_RESERVED.has(id)) {
      throw new ConfigChangeError('Preset id must be lowercase letters, digits and "-" (and not "none" or "default")');
    }
    if (overlay.presets.has(id)) throw new ConfigChangeError(`Preset "${id}" already exists`, 409);
    if (template && from) throw new ConfigChangeError('Choose either template or from, not both');
    if (title !== undefined && (typeof title !== 'string' || title.length > 80)) {
      throw new ConfigChangeError('title must be at most 80 characters');
    }
    if (description !== undefined && (typeof description !== 'string' || description.length > 300)) {
      throw new ConfigChangeError('description must be at most 300 characters');
    }
    let resolvedTitle = (title || '').trim() || id;
    if (template !== undefined && template !== null) {
      const tpl = presets.listTemplates().find((entry) => entry.id === template);
      if (!tpl) throw new ConfigChangeError(`Unknown template "${template}"`, 404);
      resolvedTitle = (title || '').trim() || tpl.title || id;
    } else if (from !== undefined && from !== null) {
      const sourcePreset = overlay.presets.get(from);
      if (!sourcePreset) throw new ConfigChangeError(`Unknown preset "${from}"`, 404);
      resolvedTitle = (title || '').trim() || `${sourcePreset.title} (copy)`;
    }
    const cleanedFiles = files !== undefined ? validatePresetFiles(files) : undefined;
    overlay.presets.set(id, { id, title: resolvedTitle, description: (description || '').trim() });
    return {
      action,
      needsApproval: false,
      highRisk: false,
      facts: [{ label: `Preset ${id}`, value: `none → ${resolvedTitle}` }],
      normalized: { action, id, title, description, template, from, files: cleanedFiles, resolvedTitle }
    };
  }

  if (action === 'preset.update') {
    const { id, title, description, files } = change;
    if (typeof id !== 'string' || !overlay.presets.has(id)) throw new ConfigChangeError(`Unknown preset "${id}"`, 404);
    if (title === undefined && description === undefined && files === undefined) {
      throw new ConfigChangeError('Provide title, description or files to update');
    }
    if (title !== undefined && (typeof title !== 'string' || title.length > 80)) {
      throw new ConfigChangeError('title must be at most 80 characters');
    }
    if (description !== undefined && (typeof description !== 'string' || description.length > 300)) {
      throw new ConfigChangeError('description must be at most 300 characters');
    }
    const cleanedFiles = files !== undefined ? validatePresetFiles(files) : undefined;
    const existing = overlay.presets.get(id);
    const nextTitle = title !== undefined ? ((title || '').trim() || id) : existing.title;
    overlay.presets.set(id, { ...existing, title: nextTitle, description: description !== undefined ? (description || '').trim() : existing.description });
    return {
      action,
      needsApproval: false,
      highRisk: false,
      facts: [{ label: `Preset ${id}`, value: `${existing.title} → ${nextTitle}` }],
      normalized: { action, id, title, description, files: cleanedFiles, previousTitle: existing.title, nextTitle }
    };
  }

  if (action === 'preset.default') {
    const raw = change.id;
    let target = null;
    if (raw !== null && raw !== '' && raw !== 'none' && raw !== undefined) {
      if (typeof raw !== 'string' || !overlay.presets.has(raw)) throw new ConfigChangeError(`Unknown preset "${raw}"`, 404);
      target = raw;
    }
    const previous = overlay.defaultPreset;
    overlay.defaultPreset = target;
    return {
      action,
      needsApproval: false,
      highRisk: false,
      facts: [{ label: 'Default preset', value: `${previous || 'none'} → ${target || 'none'}` }],
      normalized: { action, id: target, previous }
    };
  }

  if (action === 'preset.delete') {
    const { id } = change;
    if (typeof id !== 'string' || !overlay.presets.has(id)) throw new ConfigChangeError(`Unknown preset "${id}"`, 404);
    const existing = overlay.presets.get(id);
    overlay.presets.delete(id);
    if (overlay.defaultPreset === id) overlay.defaultPreset = null;
    return {
      action,
      needsApproval: true,
      highRisk: false,
      facts: [{ label: `Preset ${id}`, value: `${existing.title} → deleted` }],
      normalized: { action, id, previousTitle: existing.title }
    };
  }

  if (action === 'account.create') {
    const hasServiceFields = change.service !== undefined || change.apiKey !== undefined || change.baseUrl !== undefined || change.fastModel !== undefined;
    let provider = change.provider;
    let service = null;
    let key = '';
    let baseUrl = null;
    let fastModel = null;
    if (hasServiceFields) {
      if (typeof change.service !== 'string' || !change.service.trim()) {
        throw new ConfigChangeError('service is required when apiKey, baseUrl or fastModel is set');
      }
      service = apiServices.getService(change.service);
      if (!service) throw new ConfigChangeError(`Unknown API service "${change.service}"`);
      if (provider && provider !== service.engine) {
        throw new ConfigChangeError(`${service.name} runs with ${providers.PROVIDERS[service.engine].name}, not ${providers.PROVIDERS[provider] ? providers.PROVIDERS[provider].name : provider}`);
      }
      provider = provider || service.engine;
      if (change.apiKey !== undefined && change.apiKey !== null && typeof change.apiKey !== 'string') {
        throw new ConfigChangeError('apiKey must be a string');
      }
      key = typeof change.apiKey === 'string' ? change.apiKey.trim() : '';
      if (!key && service.keyOptional && service.defaultKey) key = service.defaultKey;
      const keyPattern = service.keyOptional ? LOCAL_KEY_PATTERN : API_KEY_PATTERN;
      if (key && !keyPattern.test(key)) {
        throw new ConfigChangeError(service.keyOptional ? 'The API key must be 1 to 1024 characters without spaces' : 'The API key must be 8 to 1024 characters without spaces');
      }
      if (!key) throw new ConfigChangeError('Paste the API key');
      try {
        baseUrl = accounts.validBaseUrl(change.baseUrl, service);
      } catch (err) {
        throw new ConfigChangeError(err.message, err.code || 400);
      }
      fastModel = validModelValue(change.fastModel);
    }
    if (!provider || !providers.PROVIDERS[provider]) {
      throw new ConfigChangeError(`Unknown provider "${provider}"`);
    }
    const id = change.id !== undefined ? change.id : nextAccountId(provider, overlay);
    if (typeof id !== 'string' || !ACCOUNT_ID_PATTERN.test(id)) throw new ConfigChangeError('Invalid account id');
    if (ACCOUNT_RESERVED.has(id)) throw new ConfigChangeError(`Account id "${id}" is reserved`);
    if (overlay.accounts.has(id)) throw new ConfigChangeError(`Account "${id}" already exists`, 409);
    let model = validModelValue(change.model);
    if (service && !model && service.models.main) model = service.models.main;
    if (service && apiServices.serviceNeedsModel(service) && !model) {
      throw new ConfigChangeError(`Choose the ${service.name} model this account uses`);
    }
    const label = (typeof change.label === 'string' && change.label.trim()) || id;
    const suppliedSecret = Boolean(typeof change.apiKey === 'string' && change.apiKey.trim());
    const needsApproval = Boolean(service || suppliedSecret || (typeof change.baseUrl === 'string' && change.baseUrl.trim()));
    const detailParts = [providers.PROVIDERS[provider].name];
    if (service) detailParts.push(service.name);
    if (baseUrl || (service && service.baseUrl)) detailParts.push(baseUrl || service.baseUrl);
    if (suppliedSecret) detailParts.push('API key: new value (hidden)');
    overlay.accounts.set(id, {
      id,
      provider,
      label,
      model,
      system: false,
      budget: null,
      apiKey: service ? { service: service.id, baseUrl, fastModel } : null
    });
    return {
      action,
      needsApproval,
      highRisk: false,
      facts: [{ label: `Account ${id}`, value: `none → ${label} (${detailParts.join(', ')})` }],
      secretApiKey: suppliedSecret ? key : null,
      normalized: {
        action,
        id,
        provider,
        label,
        model,
        service: service ? service.id : null,
        apiKey: service ? key : null,
        suppliedSecret,
        baseUrl: change.baseUrl,
        fastModel
      }
    };
  }

  if (action === 'account.update') {
    const { id, label, model, budget } = change;
    if (typeof id !== 'string' || !overlay.accounts.has(id)) throw new ConfigChangeError(`Account "${id}" not found`, 404);
    if (label === undefined && model === undefined && budget === undefined) {
      throw new ConfigChangeError('Provide label, model or budget to update');
    }
    const existing = overlay.accounts.get(id);
    if (existing.system && (label !== undefined || model !== undefined)) {
      throw new ConfigChangeError('Cannot modify label or model of a system account');
    }
    const nextLabel = label !== undefined ? ((typeof label === 'string' && label.trim()) || id) : existing.label;
    const nextModel = model !== undefined ? validModelValue(model) : existing.model;
    if (existing.apiKey && model !== undefined) {
      const service = apiServices.getService(existing.apiKey.service);
      if (service && apiServices.serviceNeedsModel(service) && !(nextModel || service.models.main)) {
        throw new ConfigChangeError(`Choose the ${service.name} model this account uses`);
      }
    }
    const nextBudget = budget !== undefined ? validateBudget(budget, existing.budget) : existing.budget;
    const facts = [];
    if (label !== undefined) facts.push({ label: `Account ${id} label`, value: `${existing.label} → ${nextLabel}` });
    if (model !== undefined) facts.push({ label: `Account ${id} model`, value: `${existing.model || '(default)'} → ${nextModel || '(default)'}` });
    if (budget !== undefined) facts.push({ label: `Account ${id} budget`, value: `${formatBudget(existing.budget)} → ${formatBudget(nextBudget)}` });
    overlay.accounts.set(id, { ...existing, label: nextLabel, model: nextModel, budget: nextBudget });
    return {
      action,
      needsApproval: loosensLimit(existing.budget, nextBudget),
      highRisk: false,
      facts,
      normalized: { action, id, label, model, budget: budget !== undefined ? nextBudget : undefined }
    };
  }

  if (action === 'account.delete') {
    const { id } = change;
    if (typeof id !== 'string' || !overlay.accounts.has(id)) throw new ConfigChangeError(`Account "${id}" not found`, 404);
    const existing = overlay.accounts.get(id);
    if (existing.system) throw new ConfigChangeError('Cannot delete system account');
    const copies = [...overlay.accounts.values()].filter((acc) => acc.sharesSignInWith === id).map((acc) => acc.id);
    if (copies.length) {
      throw new ConfigChangeError(`${copies.join(', ')} ${copies.length === 1 ? 'uses' : 'use'} the sign-in of "${id}". Delete the ${copies.length === 1 ? 'copy' : 'copies'} first.`, 409);
    }
    const usingTeams = [...overlay.teams.values()]
      .filter((team) => (team.leader && team.leader.account === id) || (team.members || []).some((m) => m.account === id))
      .map((team) => team.name);
    if (usingTeams.length) {
      throw new ConfigChangeError(`Account "${id}" is used by team(s): ${usingTeams.join(', ')}. Change those teams first.`, 409);
    }
    overlay.accounts.delete(id);
    return {
      action,
      needsApproval: true,
      highRisk: true,
      facts: [{ label: `Account ${id}`, value: `${existing.label} → deleted` }],
      normalized: { action, id, previousLabel: existing.label }
    };
  }

  throw new ConfigChangeError(`Unknown action "${action}"`);
}

function validatePlan(changes, reason) {
  if (!Array.isArray(changes) || changes.length < 1 || changes.length > MAX_CHANGES) {
    throw new ConfigChangeError(`changes must be a list of 1 to ${MAX_CHANGES} changes`);
  }
  if (reason !== undefined && reason !== null) {
    if (typeof reason !== 'string' || reason.length > MAX_REASON_CHARS) {
      throw new ConfigChangeError(`reason must be text of at most ${MAX_REASON_CHARS} characters`);
    }
  }
  const overlay = createOverlay();
  const validated = [];
  const rawSecrets = [];
  let needsApproval = false;
  let highRisk = false;

  for (let i = 0; i < changes.length; i++) {
    const item = changes[i];
    try {
      const result = validateOneChange(item, overlay);
      validated.push(result);
      if (result.needsApproval) needsApproval = true;
      if (result.highRisk) highRisk = true;
      if (result.entries) {
        for (const entry of result.entries) {
          if (entry.isSecretValue) rawSecrets.push(entry.value);
        }
      }
      if (result.secretApiKey) rawSecrets.push(result.secretApiKey);
    } catch (err) {
      const label = isPlainObject(item) && typeof item.action === 'string' ? item.action : 'change';
      throw new ConfigChangeError(`Change ${i + 1} (${label}): ${scrubText(err.message, rawSecrets)}`, err.code || 400);
    }
  }

  const facts = validated.flatMap((entry) => entry.facts);
  const cleanReason = reason && reason.trim() ? scrubText(reason.trim(), rawSecrets) : null;
  return { validated, facts, needsApproval, risk: highRisk ? 'high' : 'normal', reason: cleanReason, rawSecrets };
}

function stripSecretsForStorage(validated) {
  const secrets = {};
  const storedChanges = validated.map((item, index) => {
    const copy = { ...item.normalized };
    if (copy.action === 'settings.set') {
      const values = {};
      for (const entry of item.entries) {
        if (entry.isSecretValue) {
          const slot = `${index}:setting:${entry.key}`;
          secrets[slot] = entry.value;
          values[entry.key] = { [SECRET_MARKER]: slot };
        } else {
          values[entry.key] = entry.value;
        }
      }
      copy.values = values;
    } else if (copy.action === 'account.create' && copy.suppliedSecret && copy.apiKey) {
      const slot = `${index}:apiKey`;
      secrets[slot] = copy.apiKey;
      copy.apiKey = { [SECRET_MARKER]: slot };
    }
    return copy;
  });
  const hasSecrets = Object.keys(secrets).length > 0;
  return { storedChanges, secrets: hasSecrets ? secrets : null };
}

function rehydrateStoredChanges(storedChanges, secrets) {
  return storedChanges.map((item) => {
    if (item.action === 'settings.set') {
      const values = {};
      for (const [key, val] of Object.entries(item.values)) {
        if (isPlainObject(val) && typeof val[SECRET_MARKER] === 'string') {
          values[key] = secrets[val[SECRET_MARKER]];
        } else {
          values[key] = val;
        }
      }
      return { action: 'settings.set', values };
    }
    if (item.action === 'account.create') {
      const next = {
        action: 'account.create',
        id: item.id,
        provider: item.provider,
        label: item.label,
        model: item.model
      };
      if (item.service) {
        next.service = item.service;
        next.baseUrl = item.baseUrl;
        next.fastModel = item.fastModel;
        if (isPlainObject(item.apiKey) && typeof item.apiKey[SECRET_MARKER] === 'string') {
          next.apiKey = secrets[item.apiKey[SECRET_MARKER]];
        } else if (item.apiKey !== null && item.apiKey !== undefined) {
          next.apiKey = item.apiKey;
        }
      }
      return next;
    }
    if (item.action === 'team.update') {
      const next = { action: 'team.update', id: item.id };
      for (const field of item.updatedFields) next[field] = item.patch[field];
      return next;
    }
    return { ...item };
  });
}

async function applyPlan(plan) {
  const summary = [];
  const nextSteps = [];
  const touched = { settings: false, teams: false, presets: false, accounts: false };

  const notifyTouched = async () => {
    if (touched.settings) await hooks.onSettingsChanged();
    if (touched.teams) hooks.onTeamsChanged();
    if (touched.presets) hooks.onPresetsChanged();
    if (touched.accounts) hooks.onAccountsChanged();
  };

  for (let i = 0; i < plan.validated.length; i++) {
    const item = plan.validated[i];
    const change = item.normalized;
    try {
      if (change.action === 'settings.set') {
        settings.update(change.values);
        touched.settings = true;
        for (const fact of item.facts) summary.push(`${fact.label}: ${fact.value}`);
        if (change.values.A2A_TELEGRAM_ENABLED === true && !settings.get('A2A_TELEGRAM_CHAT_ID')) {
          nextSteps.push('Open your bot in Telegram, press Start, and add A2A_TELEGRAM_CHAT_ID.');
        }
        if (change.values.A2A_TELEGRAM_TERMINALS === true) {
          nextSteps.push('Set up the authenticator code in the panel under Settings before controlling terminals from Telegram.');
        }
      } else if (change.action === 'team.create') {
        const { action, ...body } = change;
        teams.createTeam(body);
        touched.teams = true;
        for (const fact of item.facts) summary.push(`${fact.label}: ${fact.value}`);
      } else if (change.action === 'team.update') {
        teams.updateTeam(change.id, change.patch);
        touched.teams = true;
        for (const fact of item.facts) summary.push(`${fact.label}: ${fact.value}`);
      } else if (change.action === 'team.delete') {
        teams.deleteTeam(change.id);
        touched.teams = true;
        for (const fact of item.facts) summary.push(`${fact.label}: ${fact.value}`);
      } else if (change.action === 'preset.create') {
        const created = presets.createPreset({
          id: change.id,
          title: change.title,
          description: change.description,
          template: change.template,
          from: change.from
        });
        if (change.files !== undefined) {
          presets.updatePreset(change.id, {
            title: change.title !== undefined ? change.title : created.title,
            description: change.description !== undefined ? change.description : created.description,
            files: change.files
          });
        }
        touched.presets = true;
        for (const fact of item.facts) summary.push(`${fact.label}: ${fact.value}`);
      } else if (change.action === 'preset.update') {
        const existing = presets.getPreset(change.id);
        presets.updatePreset(change.id, {
          title: change.title !== undefined ? change.title : existing.title,
          description: change.description !== undefined ? change.description : existing.description,
          files: change.files !== undefined ? change.files : existing.files
        });
        touched.presets = true;
        for (const fact of item.facts) summary.push(`${fact.label}: ${fact.value}`);
      } else if (change.action === 'preset.default') {
        presets.setDefaultPresetId(change.id);
        touched.presets = true;
        for (const fact of item.facts) summary.push(`${fact.label}: ${fact.value}`);
      } else if (change.action === 'preset.delete') {
        presets.deletePreset(change.id);
        touched.presets = true;
        for (const fact of item.facts) summary.push(`${fact.label}: ${fact.value}`);
      } else if (change.action === 'account.create') {
        const apiKeyPayload = change.service
          ? { service: change.service, key: change.apiKey, baseUrl: change.baseUrl, fastModel: change.fastModel }
          : undefined;
        accounts.createAccount({
          id: change.id,
          provider: change.provider,
          label: change.label,
          model: change.model,
          apiKey: apiKeyPayload
        });
        touched.accounts = true;
        for (const fact of item.facts) summary.push(`${fact.label}: ${fact.value}`);
        if (!change.service) nextSteps.push(`Sign in: a2a-panel accounts login ${change.id}`);
      } else if (change.action === 'account.update') {
        if (change.label !== undefined || change.model !== undefined) {
          accounts.updateAccount(change.id, { label: change.label, model: change.model });
        }
        if (change.budget !== undefined) {
          accounts.setAccountBudget(change.id, change.budget);
        }
        touched.accounts = true;
        for (const fact of item.facts) summary.push(`${fact.label}: ${fact.value}`);
      } else if (change.action === 'account.delete') {
        accounts.deleteAccount(change.id);
        touched.accounts = true;
        for (const fact of item.facts) summary.push(`${fact.label}: ${fact.value}`);
      }
    } catch (err) {
      await notifyTouched().catch(() => {});
      const remaining = plan.validated.slice(i).flatMap((entry) => entry.facts.map((fact) => `${fact.label}: ${fact.value}`));
      const appliedText = summary.length ? summary.join('; ') : 'none';
      const notAppliedText = remaining.join('; ');
      throw new Error(`Applied: ${appliedText}. Not applied: ${notAppliedText}. Reason: ${scrubText(err.message, plan.rawSecrets)}`);
    }
  }

  await notifyTouched();
  return { summary, nextSteps };
}

const configChangeAction = {
  check(params, context) {
    if (!context || context.via !== 'panel') {
      throw new ApprovalError(PANEL_ONLY_ERROR, 403, 'not-allowed');
    }
  },
  describe({ storedChanges, facts, risk, reason, secretRef }) {
    const count = facts.length;
    return {
      title: `Change the setup of a2a-panel: ${count} ${count === 1 ? 'change' : 'changes'}`,
      risk,
      facts,
      details: reason || null,
      onlyInPanel: true,
      params: { changes: storedChanges, secretRef: secretRef || null }
    };
  },
  async run(params, context) {
    if (!context || context.via !== 'panel') {
      throw new ApprovalError(PANEL_ONLY_ERROR, 403, 'not-allowed');
    }
    const secretRef = params && params.secretRef;
    let secrets = null;
    if (secretRef) {
      secrets = secretVault.get(secretRef);
      if (!secrets) throw new Error(RESTART_ERROR);
    }
    try {
      const rehydrated = rehydrateStoredChanges(params.changes || [], secrets || {});
      const plan = validatePlan(rehydrated, null);
      return await applyPlan(plan);
    } finally {
      if (secretRef) secretVault.delete(secretRef);
    }
  },
  reject(params) {
    if (params && params.secretRef) secretVault.delete(params.secretRef);
    return null;
  }
};

approvals.register('config-change', configChangeAction);

async function submitChanges({ changes, reason, source = 'agent', requestedBy = 'An agent' } = {}) {
  const plan = validatePlan(changes, reason);
  if (!plan.needsApproval) {
    const applied = await applyPlan(plan);
    audit('config-changed', { by: requestedBy, changes: applied.summary });
    return { status: 'applied', summary: applied.summary, nextSteps: applied.nextSteps };
  }
  const { storedChanges, secrets } = stripSecretsForStorage(plan.validated);
  const secretRef = secrets ? `sec_${crypto.randomBytes(16).toString('hex')}` : null;
  if (secretRef) secretVault.set(secretRef, secrets);
  try {
    const { approval } = await approvals.create({
      kind: 'config-change',
      params: {
        storedChanges,
        facts: plan.facts,
        risk: plan.risk,
        reason: plan.reason,
        secretRef
      },
      source,
      requestedBy
    });
    if (secretRef) approvalSecrets.set(approval.id, secretRef);
    return { status: 'pending', approval };
  } catch (err) {
    if (secretRef) secretVault.delete(secretRef);
    throw err;
  }
}

function readConfig() {
  const describedSettings = settings.describe().map((entry) => ({
    ...entry,
    needsApproval: !FREE_SETTINGS.has(entry.key)
  }));
  const sanitizedAccounts = accounts.listAccounts().map((account) => {
    const serviceId = account.apiKey ? account.apiKey.service : null;
    const service = serviceId ? apiServices.getService(serviceId) : null;
    return {
      id: account.id,
      label: account.label,
      provider: account.provider,
      system: Boolean(account.system),
      model: account.model || null,
      sharesSignInWith: account.sharesSignInWith || null,
      signInState: (account.status && account.status.state) || 'unknown',
      budget: account.budget ? { period: account.budget.period, tokens: account.budget.tokens, stop: Boolean(account.budget.stop) } : null,
      service: serviceId,
      serviceName: service ? service.name : serviceId,
      baseUrl: account.apiKey ? (account.apiKey.baseUrl || null) : null,
      hasApiKey: Boolean(account.apiKey),
      hasYearToken: Boolean(account.yearToken)
    };
  });
  const teamList = teams.listTeams().map((team) => ({
    id: team.id,
    name: team.name,
    description: team.description || '',
    leader: team.leader ? { account: team.leader.account, model: team.leader.model || null, effort: team.leader.effort } : null,
    members: (team.members || []).map((member) => ({ account: member.account, roles: member.roles || [], notes: member.notes || '' })),
    preset: team.preset || null,
    workspace: team.workspace || null,
    maxParallel: team.maxParallel,
    review: Boolean(team.review)
  }));
  const teamTemplates = teams.listTeamTemplates().map((tpl) => ({
    id: tpl.id,
    title: tpl.title,
    description: tpl.description || '',
    leader: { provider: tpl.leader.provider, effort: tpl.leader.effort },
    members: (tpl.members || []).map((member) => ({ provider: member.provider, roles: member.roles || [] })),
    maxParallel: tpl.maxParallel,
    review: Boolean(tpl.review)
  }));
  const serviceList = apiServices.listServices().map((service) => ({
    id: service.id,
    name: service.name,
    provider: service.engine,
    category: service.category,
    region: service.region,
    baseUrl: service.baseUrl,
    baseUrlRequired: service.baseUrlRequired,
    needsModel: service.needsModel,
    keyOptional: service.keyOptional
  }));
  const tgStatus = telegram.getStatus();
  const appStatus = miniapp.status();
  const chatId = settings.get('A2A_TELEGRAM_CHAT_ID');
  const allowedIds = settings.get('A2A_TELEGRAM_ALLOWED_USER_IDS').split(',').filter(Boolean);
  return {
    version: PKG_VERSION,
    settings: describedSettings,
    accounts: sanitizedAccounts,
    teams: { list: teamList, templates: teamTemplates },
    presets: { list: presets.listPresets(), defaultPreset: presets.getDefaultPresetId(), templates: presets.listTemplates() },
    services: serviceList,
    telegram: {
      enabled: settings.get('A2A_TELEGRAM_ENABLED'),
      state: tgStatus.state,
      bot: tgStatus.bot || null,
      botTokenSet: Boolean(settings.get('A2A_TELEGRAM_BOT_TOKEN')),
      chatIdSet: Boolean(chatId),
      chatType: chatId ? (chatId.startsWith('-') ? 'group' : 'private') : null,
      allowedUsersCount: allowedIds.length,
      allowRun: settings.get('A2A_TELEGRAM_ALLOW_RUN'),
      workspace: settings.get('A2A_TELEGRAM_WORKSPACE') || null,
      terminals: settings.get('A2A_TELEGRAM_TERMINALS'),
      lastError: tgStatus.lastError ? hideSecrets(tgStatus.lastError) : null,
      miniapp: {
        enabled: appStatus.enabled,
        gatewayListening: appStatus.gateway.listening,
        port: appStatus.gateway.port,
        tunnelState: appStatus.tunnel.state,
        tunnelMode: appStatus.tunnel.mode || (settings.get('A2A_TUNNEL_HOSTNAME') ? 'own' : 'quick'),
        tunnelHostname: settings.get('A2A_TUNNEL_HOSTNAME') || null,
        tunnelTokenSet: Boolean(settings.get('A2A_TUNNEL_TOKEN')),
        relayHost: settings.get('A2A_RELAY_HOST') || null,
        relayKeySet: Boolean(settings.get('A2A_RELAY_KEY')),
        tunnelUrl: appStatus.tunnel.url || null,
        tunnelError: appStatus.tunnel.lastError ? hideSecrets(appStatus.tunnel.lastError) : null,
        accessWho: appStatus.access.who,
        accessCount: appStatus.access.count,
        accessReason: appStatus.access.reason || null
      }
    }
  };
}

module.exports = {
  FREE_SETTINGS,
  RESTART_ERROR,
  PANEL_ONLY_ERROR,
  ConfigChangeError,
  connect,
  readConfig,
  submitChanges,
  validatePlan
};
