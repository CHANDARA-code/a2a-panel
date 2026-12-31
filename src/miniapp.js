const path = require('path');
const settings = require('./settings');
const auth = require('./miniapp-auth');
const approvals = require('./approvals');
const actions = require('./remote-actions');
const remoteLock = require('./remote-lock');
const tunnel = require('./tunnel');
const relay = require('./relay-client');
const { create: createGateway, GatewayError } = require('./miniapp-gateway');
const { hideSecrets } = require('./secret-filter');
const usage = require('./usage');
const conversations = require('./conversations');

const VERSION = require('../package.json').version;
const STARTED_AT = new Date().toISOString();
const STATE_TASKS = 50;
const STATE_RUNS = 20;
const STATE_DECIDED = 20;
const USAGE_DAYS = 7;
const MAX_MESSAGE = 4000;
const SCREEN_LINES = 120;
const SCREEN_CHARS = 20000;
const PORT_RETRY_MS = 15000;

let hooks = { listTasks: () => [], taskDetail: () => null, listRoles: () => [], sessions: () => [], sendToLeader: () => false, setButton: async () => ({ state: 'off', error: null }), onStatus: () => {} };
let gateway = null;
let listening = { listening: false, port: 0, error: null };
let instance = '';
let button = { state: 'off', error: null };
let buttonKey = '';
let buttonCall = Promise.resolve();
let portTimer = null;
let starting = 0;

function connect(next) {
  hooks = { ...hooks, ...next };
}

const teams = () => require('./teams');
const relayChosen = () => Boolean(settings.get('A2A_RELAY_HOST') || settings.get('A2A_RELAY_KEY'));
const connection = () => (relayChosen() ? relay : tunnel);
const publicHost = () => {
  if (relayChosen()) return settings.get('A2A_RELAY_HOST') || null;
  const { url } = tunnel.getStatus();
  return url ? new URL(url).host.toLowerCase() : settings.get('A2A_TUNNEL_HOSTNAME') || null;
};

function taskView({ id, role, account, provider, status, startedAt, finishedAt, promptPreview, cancellable, error }) {
  return { id, role, account: account || 'agy', provider: provider || 'agy', status, startedAt, finishedAt, preview: hideSecrets(promptPreview), cancellable, error: error ? hideSecrets(error) : null };
}

function usageView({ id, label, provider, sharesSignInWith, today, last7d, limits, budget, budgetUsed }) {
  return { id, label, provider, sharesSignInWith, today, last7d, limits: limits && { ...limits, detail: limits.detail ? hideSecrets(limits.detail) : null }, budget, budgetUsed };
}

function runView(run) {
  return {
    id: run.id,
    teamName: run.teamName || run.teamId,
    goal: hideSecrets(run.goal),
    status: run.status,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt || null,
    error: run.error ? hideSecrets(run.error) : null,
    tasks: (run.tasks || []).map(({ id, title, role, assignee, status, tries }) => ({ id, title, role, assignee, status, tries: tries || 1 }))
  };
}

function sessionView({ id, name, kind, host, state, message, workspace, resumable, autonomy, effort }, unlocked = true) {
  return {
    id, name, kind, host: host || null, state, resumable: Boolean(resumable), autonomy: (unlocked && kind !== 'shell' && autonomy) || null, effort: (unlocked && effort) || null,
    message: unlocked && message ? hideSecrets(message) : null,
    folder: unlocked && workspace ? path.basename(workspace) || workspace : null
  };
}

const source = {
  requestKinds: actions.REMOTE_KINDS,

  state(user) {
    const terminals = actions.terminalAccess(user.id);
    const work = actions.mayStartWork();
    const tasks = hooks.listTasks();
    const { pending, history } = approvals.list({ history: STATE_DECIDED });
    return {
      usageStamp: usage.usageStamp(),
      server: { version: VERSION, startedAt: STARTED_AT, running: tasks.filter((task) => task.status === 'running').length, limit: settings.get('A2A_MAX_CONCURRENT') },
      permissions: { startWork: work.allowed, startWorkReason: work.reason, terminals },
      tasks: tasks.slice(0, STATE_TASKS).map(taskView),
      runs: teams().listRuns({ limit: STATE_RUNS }).map(runView),
      sessions: terminals === 'off' ? [] : hooks.sessions().map((session) => sessionView(session, terminals === 'unlocked')),
      approvals: [...pending, ...history]
    };
  },

  options() {
    const accounts = require('./accounts').listAccounts();
    return {
      roles: hooks.listRoles().map(({ id, name }) => ({ id, name })),
      accounts: accounts.map((account) => ({ id: account.id, label: account.label, provider: account.provider, ready: Boolean(account.status && account.status.state === 'signed-in') })),
      teams: teams().listTeams().map(({ id, name, workspace }) => ({ id, name, workspace: workspace || null })),
      workspaces: actions.workspaces().map((folder) => ({ path: folder, name: path.basename(folder) || folder })),
      modes: ['accept-edits', 'plan'],
      efforts: ['low', 'medium', 'high']
    };
  },

  usage() {
    return { accounts: usage.getAccountsUsageReport(USAGE_DAYS).accounts.map(usageView) };
  },

  task(id) {
    const detail = hooks.taskDetail(id);
    if (!detail) throw new GatewayError('This task does not exist anymore.', 404, 'unknown');
    return { ...taskView(detail), prompt: hideSecrets(detail.prompt), workspace: detail.workspace, log: hideSecrets(detail.log) };
  },

  async screen(id, context, { touch }) {
    actions.requireTerminals(context, { touch });
    const { session, text } = await actions.readSession(id, SCREEN_LINES);
    return {
      session: sessionView(session),
      text: hideSecrets(text).slice(-SCREEN_CHARS)
    };
  },

  followScreen: (id, onOutput) => actions.followSession(id, onOutput),

  async renameSession(id, name, context) {
    actions.requireTerminals(context);
    return { session: sessionView(await actions.renameSession(id, name)) };
  },

  conversations(context, { touch }) {
    actions.requireTerminals(context, { touch });
    const hidden = new Set(hooks.sessions().map(({ conversationId }) => conversationId).filter(Boolean));
    return { conversations: conversations.list({ hidden }) };
  },

  conversation(tool, id, context, { touch }) {
    actions.requireTerminals(context, { touch });
    const found = conversations.read(tool, id);
    if (!found) throw new GatewayError('This conversation does not exist anymore.', 404, 'unknown');
    return found;
  },

  renameConversation(tool, id, name, context) {
    actions.requireTerminals(context);
    return { conversation: actions.renameConversation(tool, id, name) };
  },

  followConversations: (onChange) => conversations.followList(onChange),
  followConversation: (tool, id, onChange) => conversations.follow(tool, id, onChange),

  message(text, user) {
    if (typeof text !== 'string' || !text.trim()) throw new GatewayError('Write a message first.', 400, 'invalid');
    if (text.length > MAX_MESSAGE) throw new GatewayError(`The message is longer than ${MAX_MESSAGE} characters.`, 400, 'invalid');
    return { delivered: hooks.sendToLeader(text.trim(), user.name) };
  },

  unlock(code, user) {
    if (actions.terminalAccess(user.id) === 'off') throw new GatewayError('Controlling terminals from Telegram is off. Turn it on in the panel under Settings.', 403, 'not-allowed');
    try {
      return remoteLock.unlock(user.id, code);
    } catch (err) {
      if (!(err instanceof remoteLock.LockError)) throw err;
      throw new GatewayError(err.message, err.code === 429 ? 429 : 403, err.code === 429 ? 'too-many' : 'wrong-code');
    } finally {
      changed();
    }
  },

  lock(user) {
    remoteLock.lock(user.id);
    changed();
  }
};

function tunnelView() {
  const state = connection().getStatus();
  if (!settings.get('A2A_MINIAPP_ENABLED')) return { ...state, state: 'off', url: null };
  const problem = tunnelProblem();
  return problem ? { ...state, state: 'error', mode: relayChosen() ? 'relay' : 'own', url: null, lastError: problem, nextTryAt: null } : state;
}

function status() {
  const { who, ids, reason } = auth.access();
  return {
    enabled: settings.get('A2A_MINIAPP_ENABLED'),
    gateway: { ...listening, port: listening.port || settings.get('A2A_MINIAPP_PORT') },
    tunnel: tunnelView(),
    access: { who, count: ids.length, reason },
    button
  };
}

const publish = () => hooks.onStatus(status());

function changed(topic) {
  if (gateway) gateway.changed(topic);
}

function tunnelProblem() {
  if (relayChosen()) {
    if (!settings.get('A2A_RELAY_KEY')) return 'Add the server key too, or remove the address of your server.';
    return settings.get('A2A_RELAY_HOST') ? null : 'Add the address of your server too, or remove the server key.';
  }
  const hostname = settings.get('A2A_TUNNEL_HOSTNAME');
  const token = settings.get('A2A_TUNNEL_TOKEN');
  if (Boolean(hostname) === Boolean(token)) return null;
  return hostname ? 'Add the tunnel token too, or remove the address.' : 'Add your address too, or remove the tunnel token.';
}

async function updateButton() {
  const enabled = settings.get('A2A_MINIAPP_ENABLED');
  const { url, state } = tunnelView();
  const { ids } = auth.access();
  const target = enabled && state === 'online' ? url : null;
  if (enabled && !target) return;
  const key = JSON.stringify([target, ids]);
  if (key === buttonKey) return;
  if (!target && !buttonKey) return;
  buttonKey = key;
  const call = hooks.setButton({ url: target, users: ids }).catch((err) => ({ state: 'failed', error: err.message }));
  buttonCall = call;
  const next = await call;
  if (key !== buttonKey) return;
  button = next;
  if (next.state === 'failed') buttonKey = 'failed';
  publish();
}

function closeGateway() {
  clearTimeout(portTimer);
  portTimer = null;
  starting++;
  if (gateway) gateway.close();
  gateway = null;
  listening = { listening: false, port: 0, error: null };
}

async function openGateway(port) {
  closeGateway();
  const mine = starting;
  instance = tunnel.newInstance();
  const next = createGateway({ source, instance, publicHost });
  try {
    const used = await next.listen(port);
    if (mine !== starting) {
      next.close();
      return false;
    }
    gateway = next;
    listening = { listening: true, port: used, error: null };
    return true;
  } catch (err) {
    if (mine !== starting) return false;
    listening = { listening: false, port, error: err.code === 'EADDRINUSE' ? `Port ${port} is used by another program. Choose another one under Advanced.` : err.message };
    portTimer = setTimeout(reconfigure, PORT_RETRY_MS);
    portTimer.unref();
    return false;
  }
}

let applied = '';
let tokenUsed = '';

function disconnect() {
  tunnel.configure(null);
  relay.configure(null);
}

async function reconfigure() {
  const enabled = settings.get('A2A_MINIAPP_ENABLED');
  const botToken = settings.get('A2A_TELEGRAM_BOT_TOKEN');
  if (botToken !== tokenUsed) {
    auth.signOutAll();
    tokenUsed = botToken;
    buttonKey = buttonKey && 'changed';
  }
  if (!enabled) {
    if (applied) {
      applied = '';
      auth.signOutAll();
      disconnect();
      closeGateway();
    }
    publish();
    await updateButton();
    return;
  }
  const port = settings.get('A2A_MINIAPP_PORT');
  if (applied !== String(port) || !listening.listening) {
    applied = String(port);
    disconnect();
    if (!(await openGateway(port))) {
      publish();
      return;
    }
  }
  const { port: used } = listening;
  if (tunnelProblem()) {
    disconnect();
  } else if (relayChosen()) {
    tunnel.configure(null);
    relay.configure({ port: used, instance, hostname: settings.get('A2A_RELAY_HOST'), key: settings.get('A2A_RELAY_KEY') });
  } else {
    relay.configure(null);
    tunnel.configure({ port: used, instance, hostname: settings.get('A2A_TUNNEL_HOSTNAME'), token: settings.get('A2A_TUNNEL_TOKEN'), bin: settings.get('A2A_CLOUDFLARED_BIN') });
  }
  changed();
  publish();
  await updateButton();
}

function reconnect() {
  if (!settings.get('A2A_MINIAPP_ENABLED')) return status();
  buttonKey = buttonKey && 'changed';
  if (!listening.listening) reconfigure().catch(() => {});
  else connection().reconnect();
  return status();
}

function telegramReady() {
  buttonCall.then(() => {
    if (button.state === 'set') return;
    buttonKey = buttonKey && 'changed';
    return updateButton();
  }).catch(() => {});
}

function stopNow() {
  tunnel.stopNow();
  relay.stopNow();
  closeGateway();
}

for (const way of [tunnel, relay]) {
  way.onChange(() => {
    publish();
    updateButton().catch(() => {});
  });
}
approvals.onChange(() => changed());

module.exports = { connect, reconfigure, reconnect, status, changed, stopNow, telegramReady, publicUrl: () => tunnelView().url, isListening: () => listening.listening };
