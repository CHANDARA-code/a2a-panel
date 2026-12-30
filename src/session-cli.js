const fs = require('fs');

const HELP = `
a2a-panel session: terminals that keep running, for you and your agents

  session list                          Show all sessions
  session new <shell|claude|codex|agy> <name> [options]
      --folder <path>  --account <id>  --computer <name>  --goal "<text>"
      --autonomy <mode>  --effort <low|medium|high|xhigh|max>
      --model <model>  --prompt "<first message>"
      Modes: ask, edits, plan, guarded (runs low-risk steps by itself), auto (everything without asking)
  session open <name>                   Use a session in this terminal (Ctrl-] leaves it running)
  session send <name> "<text>"          Type a message; inside a session it is handed over as a task
      --no-wait                         Do not wait for the answer (inside a session)
  session read <name> [--lines N]       Show the latest answer and the end of the screen
  session mode <name> [<mode>] [--effort <effort>]
                                        Show or change what the agent may do
  session stop <name>                   Stop a session
  session resume <name>                 Continue a stopped session
  session delete <name>                 Delete a stopped session
  session notes [add "<text>"]          Read or add notes shared in this folder
`;
const LEAVE_KEY = '\x1d';

function parse(args) {
  const options = {};
  const words = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--no-wait') options.noWait = true;
    else if (args[i].startsWith('--')) options[args[i].slice(2)] = args[++i];
    else words.push(args[i]);
  }
  return { options, words };
}

async function readInput() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf-8');
}

async function report([id, event, inline]) {
  const timer = setTimeout(() => process.exit(0), 4000);
  try {
    const payload = JSON.parse(inline || (await readInput()) || '{}');
    const connection = await require('./session-client').connect({ start: false });
    if (connection) {
      const { session_id, source, tool_name, notification_type, message, last_assistant_message, error, error_details } = payload;
      const short = event === 'codex'
        ? { type: payload.type, 'thread-id': payload['thread-id'], 'last-assistant-message': payload['last-assistant-message'] }
        : { session_id, source, tool_name, notification_type, message, last_assistant_message, error, error_details };
      await connection.request('report', { id, event, payload: short });
      connection.close();
    }
  } catch (err) {}
  clearTimeout(timer);
  process.exit(0);
}

async function openSession(client, id) {
  if (!process.stdin.isTTY) throw new Error('Open a session from a real terminal');
  const connection = await client.connect({ start: true });
  const { session } = await connection.request('read', { id, lines: 1 });
  const size = () => connection.request('resize', { id: session.id, cols: Math.max(20, process.stdout.columns), rows: Math.max(5, process.stdout.rows) }).catch(() => {});
  const leave = (text) => {
    process.stdin.setRawMode(false);
    process.stdout.write(`\x1b[?1049l\x1b[?2004l\x1b[?25h\x1b[0m\r\n${text}\n`);
    process.exit(0);
  };
  connection.on('data', (event) => process.stdout.write(event.data));
  connection.on('end', () => leave(`"${session.name}" ended.`));
  connection.on('close', () => leave('The session host stopped.'));
  const snapshot = await connection.request('attach', { id: session.id });
  if (!snapshot.live) throw new Error(`"${session.name}" is stopped. Resume it with: a2a-panel session resume "${session.name}"`);
  process.stdin.setEncoding('utf8');
  process.stdin.setRawMode(true);
  process.stdout.write(`\x1b[2J\x1b[H${snapshot.data}`);
  await size();
  process.stdout.on('resize', size);
  process.stdin.on('data', (data) => {
    if (data === LEAVE_KEY) leave(`"${session.name}" keeps running.`);
    else connection.request('input', { id: session.id, data, source: 'cli' }).catch(() => {});
  });
}

async function command(name, args) {
  const client = require('./session-client');
  const tools = require('./session-tools');
  const { options, words } = parse(args);
  const inside = process.env.A2A_SESSION_ID || null;
  const needed = (value, what) => {
    if (!value) throw new Error(`Give ${what}. "a2a-panel session help" shows how.`);
    return value;
  };
  const idOf = async (target) => (await client.request('read', { id: needed(target, 'the name of a session'), lines: 1 })).session.id;
  if (name === 'list' || name === 'ls') {
    const { sessions } = await client.request('list');
    return sessions.length ? sessions.map(tools.describe).join('\n\n') : 'There are no sessions yet. Start one with: a2a-panel session new claude api';
  }
  if (name === 'new') {
    const { session } = await client.request('create', {
      kind: needed(words[0], 'a type: shell, claude, codex or agy'), name: words[1], workspace: options.folder || (options.computer ? '~' : process.cwd()), account: options.account, host: options.computer,
      goal: options.goal, autonomy: options.autonomy, effort: options.effort, model: options.model, prompt: options.prompt, from: inside, source: inside ? 'session' : 'cli'
    });
    return `Started.\n${tools.describe(session)}\n\nOpen it here with: a2a-panel session open "${session.name}"`;
  }
  if (name === 'open') return openSession(client, needed(words[0], 'the name of a session'));
  if (name === 'send') {
    needed(words[0], 'the name of a session');
    const text = needed(words.slice(1).join(' '), 'the text to send');
    if (inside) return tools.run('a2a_session_send', { session: words[0], task: text, wait_seconds: options.noWait ? 0 : undefined });
    await client.request('send', { id: words[0], text, source: 'cli' });
    return 'Sent.';
  }
  if (name === 'read') return tools.run('a2a_session_read', { session: needed(words[0], 'the name of a session'), lines: options.lines });
  if (name === 'notes') return tools.run('a2a_session_note', words[0] === 'add' ? { text: needed(words.slice(1).join(' '), 'the text of the note') } : {});
  if (name === 'mode') {
    const id = await idOf(words[0]);
    if (words[1] || options.effort) await client.request('mode', { id, autonomy: words[1], effort: options.effort, source: inside ? 'session' : 'cli' });
    return tools.describe((await client.request('read', { id, lines: 1 })).session);
  }
  if (name === 'stop' || name === 'resume') {
    const { session } = await client.request(name, { id: await idOf(words[0]), source: 'cli' });
    return `${name === 'stop' ? 'Stopped' : 'Resumed'} "${session.name}".`;
  }
  if (name === 'delete') {
    await client.request('remove', { id: await idOf(words[0]) });
    return 'Deleted.';
  }
  if (name === undefined || name === 'help' || name === '--help') return HELP;
  throw new Error(`Unknown session command "${name}".\n${HELP}`);
}

async function main([name, ...args]) {
  if (name === 'report') return report(args);
  if (name === 'host') {
    const { audit } = require('./session-audit');
    process.on('uncaughtException', (err) => audit('internal-error', { error: String((err && err.stack) || err).slice(0, 2000) }));
    process.on('unhandledRejection', (err) => audit('internal-error', { error: String((err && err.stack) || err).slice(0, 2000) }));
    try {
      const host = await require('./session-host').run();
      if (!host) process.exit(0);
    } catch (err) {
      console.error(`[a2a session host] ${err.message}`);
      process.exit(1);
    }
    return undefined;
  }
  try {
    const text = await command(name, args);
    if (text === undefined) return undefined;
    fs.writeSync(1, `${text}\n`);
    process.exit(0);
  } catch (err) {
    fs.writeSync(2, `${err.message}\n`);
    process.exit(1);
  }
  return undefined;
}

module.exports = { main, parse };
