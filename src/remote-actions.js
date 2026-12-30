const crypto = require('crypto');
const path = require('path');
const settings = require('./settings');
const approvals = require('./approvals');
const remoteLock = require('./remote-lock');
const sessionClient = require('./session-client');
const { hideSecrets } = require('./secret-filter');

const { ApprovalError } = approvals;
const MAX_SESSION_TEXT = 4000;
const MAX_QUESTION = 6000;
const PLAN_APPROVAL_MINUTES = 24 * 60;
const PROMPT_PREVIEW = 1500;
const MODE_WORDS = { 'accept-edits': 'May change files and run commands', plan: 'Only reads and plans' };
const CHANNEL_WORDS = new Set(['mini-app', 'telegram']);

let hooks = {
  validateTask: () => 'not connected',
  startTask: () => {
    throw new Error('not connected');
  },
  cancelTask: () => ({ ok: false, error: 'not connected' }),
  listTasks: () => []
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

async function readSession(id, lines) {
  try {
    return await sessionClient.request('read', { id, lines, source: 'telegram' }, { start: false });
  } catch (err) {
    throw new ApprovalError(err.message, err.code === 404 ? 404 : 409, 'invalid');
  }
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
    await sessionClient.request('send', { id: sessionId, text, source: 'telegram' }, { start: false });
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
  'agent-question': agentQuestion
})) approvals.register(kind, action);

const REMOTE_KINDS = ['start-task', 'start-team', 'cancel-task', 'cancel-run', 'session-send'];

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

module.exports = { connect, mayStartWork, workspaces, terminalAccess, requireTerminals, readSession, followSession, syncPlans, REMOTE_KINDS };
