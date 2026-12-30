const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PACKAGE_ROOT } = require('./config');
const settings = require('./settings');
const approvals = require('./approvals');
const remoteLock = require('./remote-lock');
const sessionClient = require('./session-client');
const conversations = require('./conversations');
const { KINDS } = require('./session-agents');
const modes = require('./session-modes');
const { hideSecrets } = require('./secret-filter');

const { ApprovalError } = approvals;
const MAX_SESSION_TEXT = 4000;
const LIST_WAIT_MS = 1000;
const MAX_QUESTION = 6000;
const PLAN_APPROVAL_MINUTES = 24 * 60;
const PROMPT_PREVIEW = 1500;
const MODE_WORDS = { 'accept-edits': 'May change files and run commands', plan: 'Only reads and plans' };
const TOKENS_NOTE = 'The agent reads the earlier conversation again, which uses tokens of your plan.';
const CHANNEL_WORDS = new Set(['mini-app', 'telegram']);
const VERSION = require(path.join(PACKAGE_ROOT, 'package.json')).version;

let hooks = {
  validateTask: () => 'not connected',
  startTask: () => {
    throw new Error('not connected');
  },
  cancelTask: () => ({ ok: false, error: 'not connected' }),
  listTasks: () => [],
  sessions: () => []
};

function connect(next) {
  hooks = { ...hooks, ...next };
}

const teams = () => require('./teams');
const isRemote = (context) => CHANNEL_WORDS.has(context.via);
const invalid = (message) => new ApprovalError(message, 400, 'invalid');
const refused = (message) => new ApprovalError(message, 403, 'not-allowed');
const short = (text, max) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, max);
const fingerprint = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

function mayStartWork() {
  if (settings.get('A2A_TELEGRAM_ALLOW_RUN')) return { allowed: true, reason: null };
  return { allowed: false, reason: 'Starting work from Telegram is off. Turn on "Allow starting work from Telegram" in the panel under Settings.' };
}

function requireStartWork(context) {
  const { allowed, reason } = mayStartWork();
  if (isRemote(context) && !allowed) throw refused(reason);
}

function workspaces() {
  const found = new Set();
  const main = settings.get('A2A_TELEGRAM_WORKSPACE');
  if (main) found.add(main);
  for (const team of teams().listTeams()) if (team.workspace) found.add(team.workspace);
  for (const task of hooks.listTasks()) {
    if (found.size >= 20) break;
    if (task.workspace) found.add(task.workspace);
  }
  return [...found].filter((folder) => path.isAbsolute(folder));
}

function requireWorkspace(folder) {
  if (typeof folder !== 'string' || !workspaces().includes(folder)) {
    throw refused('This folder cannot be used from Telegram. Choose one from the list, or set it as "Workspace for /run" in the panel under Settings.');
  }
}

function accountLabel(id) {
  if (!id) return 'Default';
  const account = require('./accounts').getAccount(id);
  return account ? `${account.label} (${account.id})` : id;
}

const startTask = {
  check: (params, context) => requireStartWork(context),
  describe({ role, account, prompt, workspace, mode = 'accept-edits', effort = 'high' }, context) {
    requireStartWork(context);
    if (isRemote(context)) requireWorkspace(workspace);
    const params = { role, prompt, workspace, mode, effort, ...(account ? { account } : {}) };
    const problem = hooks.validateTask(params);
    if (problem) throw invalid(problem);
    return {
      title: `Start ${role}`,
      risk: 'normal',
      facts: [
        { label: 'Agent', value: role },
        { label: 'Account', value: accountLabel(account) },
        { label: 'Folder', value: workspace },
        { label: 'Rights', value: MODE_WORDS[mode] },
        { label: 'Effort', value: effort }
      ],
      details: prompt,
      params
    };
  },
  run(params, context) {
    requireStartWork(context);
    return { taskId: hooks.startTask(params).taskId };
  }
};

const startTeam = {
  check: (params, context) => requireStartWork(context),
  describe({ teamId, goal, workspace }, context) {
    requireStartWork(context);
    if (typeof teamId !== 'string') throw invalid('Choose a team.');
    let team;
    try {
      team = teams().getTeam(teamId);
    } catch (err) {
      throw invalid('This team does not exist anymore.');
    }
    if (typeof goal !== 'string' || !goal.trim() || goal.length > 20000 || goal.trim().startsWith('--')) throw invalid('Describe the goal of the team.');
    const folder = workspace || team.workspace || settings.get('A2A_TELEGRAM_WORKSPACE');
    if (!folder) throw invalid('This team has no folder. Choose one.');
    if (isRemote(context)) requireWorkspace(folder);
    return {
      title: `Let ${team.name} plan`,
      risk: 'normal',
      facts: [
        { label: 'Team', value: team.name },
        { label: 'Leader', value: accountLabel(team.leader.account) },
        { label: 'Members', value: String(team.members.length) },
        { label: 'Folder', value: folder },
        { label: 'What happens', value: 'The leader only plans. You approve the plan before anything is built.' }
      ],
      details: goal.trim(),
      params: { teamId, goal: goal.trim(), workspace: folder }
    };
  },
  run(params, context) {
    requireStartWork(context);
    const run = teams().startRun({ ...params, mode: 'plan' });
    if (run.status === 'failed') throw new Error(run.error);
    return { runId: run.id };
  }
};

const planOf = (run) => fingerprint(run.tasks.map((task) => [task.id, task.assignee, task.role, task.prompt, task.verification_command, task.depends_on]));

function plannedRun(runId) {
  let run;
  try {
    run = teams().getRun(runId);
  } catch (err) {
    throw invalid('This team run does not exist anymore.');
  }
  if (run.status !== 'planned') throw invalid(`This plan does not wait for you anymore. The team run is ${run.status}.`);
  return run;
}

function planText(run) {
  const steps = run.tasks.map((task, index) => {
    const prompt = hideSecrets(task.prompt);
    const rest = prompt.length - PROMPT_PREVIEW;
    return [
      `${index + 1}. ${task.title}`,
      `${task.role} on ${task.assignee}`,
      ...(task.verification_command ? [`Command that runs on your computer: ${task.verification_command}`] : []),
      rest > 0 ? `${prompt.slice(0, PROMPT_PREVIEW)}\n… ${rest} more characters, see the panel` : prompt
    ].join('\n');
  });
  return [...(run.summary ? [run.summary] : []), ...steps].join('\n\n');
}

const buildPlan = {
  minutes: PLAN_APPROVAL_MINUTES,
  check: (params, context) => requireStartWork(context),
  describe({ runId }) {
    const run = plannedRun(runId);
    const commands = run.tasks.filter((task) => task.verification_command).length;
    const fixRounds = run.team?.review ? settings.get('A2A_TEAM_FIX_ROUNDS') : 0;
    return {
      title: `Build the plan of ${run.teamName || run.teamId}`,
      risk: commands ? 'high' : 'normal',
      facts: [
        { label: 'Goal', value: short(run.goal, 300) },
        { label: 'Folder', value: run.workspace },
        { label: 'Tasks', value: String(run.tasks.length) },
        { label: 'Commands', value: commands ? `${commands} run on your computer as checks` : 'None' },
        ...(fixRounds ? [{ label: 'After the review', value: `The leader may add up to ${fixRounds} round${fixRounds === 1 ? '' : 's'} of fixes without asking again` }] : [])
      ],
      details: planText(run),
      params: { runId, plan: planOf(run) }
    };
  },
  run({ runId, plan }, context) {
    requireStartWork(context);
    if (planOf(plannedRun(runId)) !== plan) throw new Error('The plan changed after you saw it, so nothing was built. Look at it in the panel.');
    teams().executeRun(runId);
    return { runId };
  },
  reject({ runId }) {
    teams().cancelRun(runId);
    return { runId };
  }
};

const cancelTask = {
  describe({ taskId }) {
    const task = hooks.listTasks().find((entry) => entry.id === taskId);
    if (!task || !task.cancellable) throw invalid('This task is not running anymore.');
    return {
      title: `Stop ${task.role}`,
      facts: [
        { label: 'Agent', value: task.role },
        { label: 'Account', value: accountLabel(task.account) },
        { label: 'Folder', value: task.workspace }
      ],
      details: hideSecrets(task.promptPreview),
      params: { taskId }
    };
  },
  run({ taskId }) {
    const result = hooks.cancelTask(taskId);
    if (!result.ok) throw new Error(result.error || 'The task could not be stopped.');
    return { taskId };
  }
};

const OPEN_RUNS = ['planning', 'planned', 'running', 'reviewing'];

const cancelRun = {
  describe({ runId }) {
    let run;
    try {
      run = teams().getRun(runId);
    } catch (err) {
      throw invalid('This team run does not exist anymore.');
    }
    if (!OPEN_RUNS.includes(run.status)) throw invalid('This team run is already over.');
    return {
      title: `Stop the run of ${run.teamName || run.teamId}`,
      facts: [
        { label: 'State', value: run.status },
        { label: 'Folder', value: run.workspace },
        { label: 'Tasks', value: `${run.tasks.filter((task) => task.status === 'completed').length} of ${run.tasks.length} done` }
      ],
      details: hideSecrets(run.goal),
      params: { runId }
    };
  },
  run({ runId }) {
    if (!OPEN_RUNS.includes(teams().getRun(runId).status)) throw new Error('This team run is already over.');
    teams().cancelRun(runId);
    return { runId };
  }
};

function terminalAccess(userId) {
  if (!settings.get('A2A_TELEGRAM_TERMINALS') || !remoteLock.configured()) return 'off';
  return remoteLock.isUnlocked(userId) ? 'unlocked' : 'locked';
}

function requireTerminals(context, { touch = true } = {}) {
  if (!isRemote(context)) return;
  const state = terminalAccess(context.userId);
  if (state === 'off') throw refused('Controlling terminals from Telegram is off. Turn it on in the panel under Settings.');
  if (state === 'locked') throw new ApprovalError('Terminal control is locked. Enter the code from your authenticator app.', 423, 'locked');
  remoteLock.isUnlocked(context.userId, { touch });
}

async function askHost(method, params) {
  try {
    return await sessionClient.request(method, { ...params, source: 'telegram' }, { start: method === 'create' || method === 'resume' });
  } catch (err) {
    const gone = err.code === 404 && params.id;
    throw new ApprovalError(gone ? 'This session does not exist anymore.' : err.message, err.code === 404 ? 404 : 409, 'invalid');
  }
}

async function requireSameVersion() {
  const { version, live } = await sessionClient.request('hello', {}, { start: false }).catch(() => ({ live: 0 }));
  if (live && version !== VERSION) throw new ApprovalError('Your open sessions belong to another version of a2a-panel. Stop them, then try again.', 409, 'invalid');
}

async function untilSeen(isThere) {
  for (const end = Date.now() + LIST_WAIT_MS; !isThere(hooks.sessions()) && Date.now() < end;) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const untilListed = (id, listed) => untilSeen((sessions) => sessions.some((session) => session.id === id) === listed);

const readSession = (id, lines) => askHost('read', { id, lines });

async function renameSession(id, name) {
  if (typeof name !== 'string' || !name.trim()) throw invalid('Write a name.');
  return (await askHost('update', { id, name: short(name, 60) })).session;
}

async function followSession(id, onOutput) {
  const connection = await sessionClient.connect();
  if (!connection) return () => {};
  connection.on('data', onOutput);
  connection.on('end', onOutput);
  try {
    await connection.request('attach', { id });
  } catch (err) {
    connection.close();
    throw err;
  }
  return () => connection.close();
}

function renameConversation(tool, id, name) {
  if (typeof name !== 'string' || !name.trim()) throw invalid('Write a name.');
  try {
    return conversations.rename(tool, id, short(name, 60));
  } catch (err) {
    throw new ApprovalError(err.message, 409, 'invalid');
  }
}

const lastLines = (text) => fingerprint(text.split('\n').filter((line) => line.trim()).slice(-2));

const sessionSend = {
  check: (params, context) => requireTerminals(context),
  async describe({ sessionId, text }, context) {
    requireTerminals(context);
    if (typeof sessionId !== 'string') throw invalid('Choose a session.');
    if (typeof text !== 'string' || !text.trim()) throw invalid('Write what to send.');
    if (text.length > MAX_SESSION_TEXT) throw invalid(`The text is longer than ${MAX_SESSION_TEXT} characters.`);
    const { session, text: screen } = await readSession(sessionId, 32);
    if (session.state === 'stopped') throw invalid(`${session.name} is stopped.`);
    checkNotElsewhere(session);
    return {
      title: `Send to ${session.name}`,
      risk: 'high',
      facts: [
        { label: 'Session', value: session.name },
        { label: 'Type', value: session.kind === 'shell' ? 'Shell: the text runs as a command' : session.kind },
        { label: 'Computer', value: session.host || 'This computer' },
        { label: 'Folder', value: session.workspace }
      ],
      details: text,
      params: { sessionId, text, seen: lastLines(screen) }
    };
  },
  async run({ sessionId, text, seen }, context) {
    requireTerminals(context);
    const { session, text: screen, question } = await readSession(sessionId, 32);
    if ((session.kind === 'shell' || question) && lastLines(screen) !== seen) {
      throw new Error('The screen changed after you wrote this, so nothing was sent. Look at the session again.');
    }
    checkNotElsewhere(session);
    await sessionClient.request('send', { id: sessionId, text, source: 'telegram' }, { start: false });
    return { sessionId };
  }
};

const toolWord = (kind) => conversations.TOOL_NAMES[kind] || 'Terminal';

function folderOf(text) {
  const raw = typeof text === 'string' && text.trim() ? text.trim() : settings.get('A2A_TELEGRAM_WORKSPACE') || os.homedir();
  const folder = raw === '~' || raw.startsWith('~/') ? path.join(os.homedir(), raw.slice(1)) : raw;
  if (!path.isAbsolute(folder)) throw invalid('Give the full path of the folder.');
  if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw invalid(`This folder does not exist: ${short(folder, 200)}`);
  return path.resolve(folder);
}

function firstMessage(text) {
  if (text === undefined || text === null || text === '') return null;
  if (typeof text !== 'string') throw invalid('The message must be text.');
  if (text.length > MAX_SESSION_TEXT) throw invalid(`The text is longer than ${MAX_SESSION_TEXT} characters.`);
  return text.trim() || null;
}

function agentChoices(kind, { autonomy = 'ask', effort }) {
  const chosen = { autonomy: modes.atStart(kind, autonomy), effort: effort || null };
  const problem = modes.problemWith(kind, chosen);
  if (problem) throw invalid(`${problem}.`);
  return chosen;
}

const choiceFacts = (kind, { autonomy, effort }) => [{ label: 'Mode', value: modes.wordsFor(kind, autonomy) }, ...(effort ? [{ label: 'Effort', value: modes.effortLabel(effort) }] : [])];

function accountOf(id, kind) {
  if (!id) return null;
  const { getAccount } = require('./accounts');
  const account = getAccount(String(id));
  if (!account || account.provider !== kind) throw invalid(`There is no ${toolWord(kind)} account "${short(id, 60)}".`);
  return account;
}

const sessionStart = {
  check: (params, context) => requireTerminals(context),
  describe({ kind, name, workspace, account, autonomy, effort, prompt }, context) {
    requireTerminals(context);
    if (!KINDS.includes(kind)) throw invalid('Choose Claude Code, Codex, Antigravity or a terminal.');
    if (name !== undefined && typeof name !== 'string') throw invalid('The name must be text.');
    const folder = folderOf(workspace);
    const text = firstMessage(prompt);
    const isShell = kind === 'shell';
    const chosen = isShell ? null : accountOf(account, kind);
    const choices = isShell ? { autonomy: 'ask', effort: null } : agentChoices(kind, { autonomy, effort });
    const title = short(name, 60) || `${toolWord(kind)} in ${path.basename(folder) || folder}`;
    return {
      title: `Start ${title}`,
      risk: isShell || choices.autonomy === 'auto' ? 'high' : 'normal',
      facts: [
        { label: 'Type', value: toolWord(kind) },
        { label: 'Folder', value: folder },
        ...(isShell ? [] : [{ label: 'Account', value: chosen ? chosen.label : 'Default' }, ...choiceFacts(kind, choices)])
      ],
      details: text ? `${isShell ? 'First command' : 'First message'}:\n${text}` : null,
      params: { kind, name: title, workspace: folder, account: chosen ? chosen.id : null, ...choices, prompt: text }
    };
  },
  async run(params, context) {
    requireTerminals(context);
    const { session } = await askHost('create', params);
    await untilListed(session.id, true);
    return { sessionId: session.id };
  }
};

const WAY_BACK = {
  'VS Code': 'Back at the computer: stop the session here first, then write in the same VS Code tab. It knows everything from here.',
  'a terminal': 'Back at the computer: stop the session here first, then run "claude --resume" in the same folder. It knows everything from here.'
};

const sessionContinue = {
  check: (params, context) => requireTerminals(context),
  async describe({ tool, conversationId, autonomy, effort, prompt, copy: wanted }, context) {
    requireTerminals(context);
    await requireSameVersion();
    const talk = conversations.find(tool, conversationId);
    if (!talk) throw invalid('This conversation does not exist anymore.');
    const copy = Boolean(talk.openIn && (wanted === true || !talk.movable));
    const moved = Boolean(talk.openIn && !copy);
    const choices = agentChoices(talk.tool, { autonomy: autonomy || talk.autonomy || undefined, effort });
    const text = firstMessage(prompt);
    const about = copy
      ? [{ label: 'Copy', value: `The original stays open in ${talk.openIn}. The copy knows everything up to now.` }]
      : moved ? [{ label: 'Moves here', value: `Claude Code ends in ${talk.openIn}.${talk.working ? ' It is working there right now, and that step stops.' : ''} ${WAY_BACK[talk.openIn]}` }] : [];
    return {
      title: `${moved ? 'Move here:' : copy ? 'Continue a copy of' : 'Continue'} ${talk.title}`,
      risk: choices.autonomy === 'auto' || (moved && talk.working) ? 'high' : 'normal',
      facts: [
        { label: 'Type', value: talk.toolName },
        { label: 'Folder', value: talk.folder },
        ...choiceFacts(talk.tool, choices),
        ...about
      ],
      details: `${text ? `Next message:\n${text}\n\n` : ''}${TOKENS_NOTE}`,
      params: { tool: talk.tool, conversationId: talk.id, copy, moved, ...choices, prompt: text }
    };
  },
  async run({ tool, conversationId, copy, moved, autonomy, effort, prompt }, context) {
    requireTerminals(context);
    await requireSameVersion();
    const talk = conversations.find(tool, conversationId);
    if (!talk) throw new Error('This conversation does not exist anymore.');
    if (talk.openIn && !copy && !moved) throw new Error(`This conversation was opened in ${talk.openIn} in the meantime, so nothing was started. Open it again to choose.`);
    if (talk.openIn && moved) await conversations.endWindows(conversationId);
    const { session } = await askHost('create', { kind: tool, name: talk.title.slice(0, 60), workspace: talk.folder, account: talk.account, autonomy, effort, prompt, conversation: { id: conversationId, copy } });
    await untilListed(session.id, true);
    return { sessionId: session.id };
  }
};

function checkNotElsewhere({ kind, conversationId }) {
  const place = kind === 'claude' && conversationId && conversations.openTwice(conversationId);
  if (place) throw invalid(`You went on with this conversation in ${place}, so writing here would split it in two. Stop this session, then open the conversation under "On this computer" and move it here again.`);
}

function sessionAction({ title, details, when, wrongState, method, input, result = ({ sessionId }) => ({ sessionId }) }) {
  const target = async (sessionId, context) => {
    requireTerminals(context);
    if (typeof sessionId !== 'string') throw invalid('Choose a session.');
    const { session } = await readSession(sessionId, 1);
    if (!when(session)) throw invalid(`${session.name} ${wrongState}`);
    return session;
  };
  return {
    check: (params, context) => requireTerminals(context),
    async describe({ sessionId }, context) {
      const session = await target(sessionId, context);
      return {
        title: `${title} ${session.name}`,
        facts: [{ label: 'Type', value: toolWord(session.kind) }, { label: 'Computer', value: session.host || 'This computer' }, { label: 'Folder', value: session.workspace }],
        details,
        params: { sessionId }
      };
    },
    async run(params, context) {
      const session = await target(params.sessionId, context);
      await askHost(method, { id: session.id, ...(input ? input(session) : {}) });
      if (method === 'remove') await untilListed(session.id, false);
      return result(params);
    }
  };
}

const isOpen = ({ state }) => state !== 'stopped';
const isStopped = ({ state }) => state === 'stopped';

const sessionInterrupt = sessionAction({
  title: 'Interrupt', method: 'input', when: isOpen, wrongState: 'is stopped.',
  details: 'Ends what is running now, like the Esc key for an agent or Ctrl+C in a terminal. The session stays open.',
  input: ({ kind }) => ({ data: kind === 'shell' ? '\x03' : '\x1b' })
});
const sessionStop = sessionAction({ title: 'Stop', method: 'stop', when: isOpen, wrongState: 'is already stopped.', details: 'Ends the program. You can start the session again later.' });
const sessionResume = sessionAction({ title: 'Start again:', method: 'resume', when: isStopped, wrongState: 'is still open.', details: 'Starts the session again. An agent continues its conversation.' });
const sessionRemove = sessionAction({
  title: 'Delete', method: 'remove', when: isStopped, wrongState: 'is still open. Stop it first.', result: () => null,
  details: 'Removes the session and its saved screen from a2a-panel. Your files stay, and so does the conversation that the agent itself saved.'
});

const sessionMode = {
  check: (params, context) => requireTerminals(context),
  async describe({ sessionId, autonomy, effort }, context) {
    requireTerminals(context);
    if (typeof sessionId !== 'string') throw invalid('Choose a session.');
    await requireSameVersion();
    const { session, change } = await askHost('mode', { id: sessionId, autonomy, effort, check: true });
    const newMode = change.autonomy !== session.autonomy;
    const newEffort = change.effort !== (session.effort || null);
    if (!newMode && !newEffort) throw invalid(`${session.name} already works like this.`);
    const [before, after] = [modes.labelOf(session.kind, session.autonomy), modes.labelOf(session.kind, change.autonomy)];
    return {
      title: newMode ? `Set ${session.name} to ${after}` : `Set the effort of ${session.name} to ${modes.effortLabel(change.effort)}`,
      risk: newMode && change.autonomy === 'auto' ? 'high' : 'normal',
      facts: [
        ...(newMode ? [{ label: 'Mode now', value: before }, { label: 'New mode', value: modes.wordsFor(session.kind, change.autonomy) }] : []),
        ...(newEffort ? [{ label: 'Effort now', value: modes.effortLabel(session.effort) }, { label: 'New effort', value: modes.effortLabel(change.effort) }] : []),
        { label: 'Type', value: toolWord(session.kind) },
        { label: 'Folder', value: session.workspace }
      ],
      details: isStopped(session)
        ? 'Takes effect when you start the session again.'
        : change.restart ? `${toolWord(session.kind)} starts again for this and goes on with the same conversation. ${TOKENS_NOTE}` : 'Takes effect at once. The session keeps running.',
      params: { sessionId, autonomy: change.autonomy, effort: change.effort, restart: change.restart }
    };
  },
  async run({ sessionId, autonomy, effort, restart }, context) {
    requireTerminals(context);
    const { session } = await askHost('mode', { id: sessionId, autonomy, effort, restart });
    await untilSeen((sessions) => sessions.some((item) => item.id === sessionId && item.autonomy === session.autonomy && (item.effort || null) === (session.effort || null)));
    return { sessionId };
  }
};

const KEYS = { enter: ['Enter', '\r'], up: ['Up', '\x1b[A'], down: ['Down', '\x1b[B'], left: ['Left', '\x1b[D'], right: ['Right', '\x1b[C'], tab: ['Tab', '\t'], space: ['Space', ' '], escape: ['Esc', '\x1b'] };
const MAX_KEYS = 12;
const KEY_PAUSE_MS = 90;

const sessionKeys = {
  check: (params, context) => requireTerminals(context),
  async describe({ sessionId, keys }, context) {
    requireTerminals(context);
    if (typeof sessionId !== 'string') throw invalid('Choose a session.');
    if (!Array.isArray(keys) || !keys.length || keys.length > MAX_KEYS || keys.some((key) => !Object.hasOwn(KEYS, key))) throw invalid(`Choose 1 to ${MAX_KEYS} keys.`);
    const { session, text } = await readSession(sessionId, 32);
    if (!isOpen(session)) throw invalid(`${session.name} is stopped.`);
    return {
      title: `Press keys in ${session.name}`,
      risk: 'high',
      facts: [{ label: 'Keys', value: keys.map((key) => KEYS[key][0]).join(', ') }, { label: 'Type', value: toolWord(session.kind) }, { label: 'Folder', value: session.workspace }],
      details: text.split('\n').filter((line) => line.trim()).slice(-8).join('\n'),
      params: { sessionId, keys, seen: lastLines(text) }
    };
  },
  async run({ sessionId, keys, seen }, context) {
    requireTerminals(context);
    const { text } = await readSession(sessionId, 32);
    if (lastLines(text) !== seen) throw new Error('The screen changed after you chose the keys, so nothing was pressed. Look at the session again.');
    for (const key of keys) {
      await askHost('input', { id: sessionId, data: KEYS[key][1] });
      await new Promise((resolve) => setTimeout(resolve, KEY_PAUSE_MS));
    }
    return { sessionId };
  }
};

function savedConversation(tool, id) {
  const talk = conversations.find(tool, id);
  if (!talk) throw invalid('This conversation does not exist anymore.');
  return talk;
}

const conversationFacts = (talk) => [{ label: 'Type', value: talk.toolName }, { label: 'Folder', value: talk.folder }];

const conversationRemove = {
  check: (params, context) => requireTerminals(context),
  describe({ tool, conversationId }, context) {
    requireTerminals(context);
    const talk = savedConversation(tool, conversationId);
    if (talk.tool === 'agy') throw invalid('Antigravity conversations can only be deleted in Antigravity.');
    if (talk.openIn) throw invalid(`This conversation is open in ${talk.openIn}. Close it there first.`);
    return {
      title: `Delete ${talk.title}`,
      risk: 'high',
      facts: conversationFacts(talk),
      details: talk.tool === 'codex' ? 'Codex archives this conversation. "codex unarchive" brings it back.' : `The conversation disappears from Claude Code. Its file is kept in ${conversations.DELETED_FOLDER}, so you can bring it back.`,
      params: { tool: talk.tool, conversationId: talk.id }
    };
  },
  async run({ tool, conversationId }, context) {
    requireTerminals(context);
    await conversations.remove(tool, conversationId);
    return null;
  }
};

const agentQuestion = {
  describe({ title, details, risk }) {
    if (typeof title !== 'string' || !title.trim()) throw invalid('title is required');
    if (title.length > 200) throw invalid('title is longer than 200 characters');
    if (details !== undefined && (typeof details !== 'string' || details.length > MAX_QUESTION)) throw invalid(`details must be text of at most ${MAX_QUESTION} characters`);
    if (risk !== undefined && risk !== 'normal' && risk !== 'high') throw invalid('risk must be "normal" or "high"');
    return { title: hideSecrets(title), risk, facts: [], details: details ? hideSecrets(details) : null, params: {} };
  }
};

for (const [kind, action] of Object.entries({
  'start-task': startTask,
  'start-team': startTeam,
  'build-plan': buildPlan,
  'cancel-task': cancelTask,
  'cancel-run': cancelRun,
  'session-send': sessionSend,
  'session-start': sessionStart,
  'session-continue': sessionContinue,
  'session-interrupt': sessionInterrupt,
  'session-stop': sessionStop,
  'session-resume': sessionResume,
  'session-remove': sessionRemove,
  'session-mode': sessionMode,
  'session-keys': sessionKeys,
  'conversation-remove': conversationRemove,
  'agent-question': agentQuestion
})) approvals.register(kind, action);

const REMOTE_KINDS = ['start-task', 'start-team', 'cancel-task', 'cancel-run', 'session-send', 'session-start', 'session-continue', 'session-interrupt', 'session-stop', 'session-resume', 'session-remove', 'session-mode', 'session-keys', 'conversation-remove'];

function waitsForBuild(runId) {
  try {
    const run = teams().getRun(runId);
    return run.status === 'planned' && !run.planApproved;
  } catch (err) {
    return false;
  }
}

async function syncPlans() {
  approvals.withdraw((record) => record.kind === 'build-plan' && !waitsForBuild(record.params.runId), 'The plan was decided somewhere else.');
  for (const { id: runId } of teams().listRuns({ limit: 20 }).filter((run) => run.status === 'planned' && !run.planApproved)) {
    if (approvals.has((record) => record.clientId === runId)) continue;
    await approvals.create({ kind: 'build-plan', params: { runId }, source: 'team', requestedBy: 'Team leader', clientId: runId }).catch(() => {});
  }
}

module.exports = { connect, mayStartWork, workspaces, terminalAccess, requireTerminals, readSession, renameSession, renameConversation, followSession, syncPlans, REMOTE_KINDS };
