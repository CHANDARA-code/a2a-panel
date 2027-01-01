const jobs = [
  ['web-engineer', 'Fix the login form on phones', 'coffee-shop'],
  ['api-engineer', 'Add search to the orders API', 'coffee-shop'],
  ['test-engineer', 'Write tests for the cart', 'coffee-shop'],
  ['bug-triager', 'Find out why emails arrive twice', 'travel-app'],
  ['code-reviewer', 'Review the payment changes', 'travel-app'],
  ['devops-engineer', 'Make the build faster', 'travel-app'],
  ['mobile-engineer', 'Add dark mode to the app', 'blog'],
  ['security-auditor', 'Check the sign-in page', 'booking'],
  ['solution-architect', 'Plan the calendar page', 'booking'],
  ['web-performance-auditor', 'Make the start page faster', 'blog']
];
const providers = ['antigravity', 'claude', 'codex'];
const minute = 60000;

const taskAt = (number, startedAt, service) => {
  const [role, title, project] = jobs[number % jobs.length];
  return {
    id: `demo-${number}`,
    role,
    title,
    project,
    provider: service ? 'claude' : providers[number % 3],
    account: service ? `${service}-1` : ['work', 'home', 'agy-2'][number % 3],
    status: 'running',
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: null,
    updatedAt: new Date(startedAt).toISOString()
  };
};

export function startDemo(now, service) {
  const tasks = [7, 6, 5, 4, 3, 2, 1, 0].map((number) => taskAt(number, now - (number * 1.7 + 1) * minute, service));
  for (const number of [6, 7]) Object.assign(tasks.find((task) => task.id === `demo-${number}`), { status: 'completed', finishedAt: new Date(now - minute).toISOString() });
  return {
    turn: 0,
    next: 8,
    service,
    tasks,
    sessions: [
      { id: 'demo-s1', kind: 'claude', title: 'Summer menu', project: 'coffee-shop', state: 'working', account: 'work', createdAt: new Date(now - 22 * minute).toISOString(), updatedAt: new Date(now).toISOString() },
      { id: 'demo-s2', kind: 'codex', title: 'Travel photos', project: 'travel-app', state: 'idle', account: 'home', createdAt: new Date(now - 40 * minute).toISOString(), updatedAt: new Date(now).toISOString() }
    ],
    approvals: []
  };
}

export function nextDemo(state, now) {
  const at = new Date(now).toISOString();
  const step = ['start', 'ask', 'finish', 'answer', 'start', 'finish', 'block', 'start', 'unblock', 'finish'][state.turn % 10];
  const next = { ...state, turn: state.turn + 1 };
  if (step === 'start') {
    next.tasks = [taskAt(state.next, now, state.service), ...state.tasks].slice(0, 14);
    next.next = state.next + 1;
  }
  if (step === 'finish') {
    const oldest = state.tasks.filter((task) => task.status === 'running').at(-1);
    next.tasks = state.tasks.map((task) => (task === oldest ? { ...task, status: 'completed', finishedAt: at, updatedAt: at } : task));
  }
  if (step === 'ask') next.approvals = [{ id: 'demo-a1', kind: 'command', risk: 'high', title: 'Update the orders database', createdAt: at, expiresAt: new Date(now + 10 * minute).toISOString() }];
  if (step === 'answer') next.approvals = [];
  if (step === 'block' || step === 'unblock') {
    next.sessions = state.sessions.map((session, index) => (index ? session : { ...session, state: step === 'block' ? 'blocked' : 'working', updatedAt: at }));
  }
  return next;
}

const withoutTitle = ({ title, ...rest }) => rest;

export function dataFor({ reads, services }, state) {
  const data = {};
  const show = (items) => (reads.includes('titles') ? items : items.map(withoutTitle));
  if (reads.includes('tasks')) data.tasks = show(state.tasks);
  if (reads.includes('sessions')) data.sessions = show(state.sessions);
  if (reads.includes('approvals')) data.approvals = show(state.approvals);
  if (reads.includes('accounts')) {
    data.accounts = services.slice(0, 1).map((service) => ({ id: `${service}-1`, label: 'My first account', service, provider: 'claude', model: 'auto', state: 'signed-in' }));
  }
  return data;
}
