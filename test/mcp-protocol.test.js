const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
const {
  createMcpProtocol,
  MODERN_VERSION,
  SUPPORTED_LEGACY_VERSIONS,
  DEFAULT_LEGACY_VERSION,
  META_PROTOCOL_VERSION,
  META_CLIENT_CAPABILITIES,
  META_CLIENT_INFO,
  META_SERVER_INFO,
  EXT_TASKS,
  PARSE_ERROR,
  INVALID_REQUEST,
  METHOD_NOT_FOUND,
  INVALID_PARAMS,
  INTERNAL_ERROR,
  UNSUPPORTED_PROTOCOL_VERSION
} = require('../src/mcp-protocol');
const { killProcessTree } = require('../src/platform');

const ROOT = path.join(__dirname, '..');
const CLI_PATH = path.join(ROOT, 'cli.js');
const SERVER_PATH = path.join(ROOT, 'server.js');
const FAKE_EXT = process.platform === 'win32' ? '.cmd' : '.sh';
const FAKE_AGY = path.join(__dirname, `fake-agy${FAKE_EXT}`);
const FAKE_CLAUDE = path.join(__dirname, `fake-claude${FAKE_EXT}`);
const FAKE_CODEX = path.join(__dirname, `fake-codex${FAKE_EXT}`);

const spawnedProcs = new Set();
const tempDirs = [];

function trackProc(proc) {
  spawnedProcs.add(proc);
  proc.once('exit', () => spawnedProcs.delete(proc));
  return proc;
}

function stopProc(proc) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  try {
    if (proc.pid) killProcessTree(proc.pid, 'SIGTERM');
    else proc.kill('SIGTERM');
  } catch (err) {
    try { proc.kill('SIGKILL'); } catch (killErr) {}
  }
}

after(async () => {
  for (const proc of [...spawnedProcs]) {
    stopProc(proc);
  }
  await new Promise((r) => setTimeout(r, 150));
  for (const proc of [...spawnedProcs]) {
    try { proc.kill('SIGKILL'); } catch (err) {}
  }
  for (const dir of tempDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (err) {}
  }
});

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function waitFor(check, timeoutMs = 12000, stepMs = 60) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await check();
    if (val) return val;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error('Timed out waiting for condition');
}

async function createSandbox(extraEnv = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-mcp-proto-'));
  tempDirs.push(root);
  const home = path.join(root, 'home');
  const a2aHome = path.join(root, 'a2a');
  const logsDir = path.join(root, 'logs');
  const accountsDir = path.join(root, 'accounts');
  const presetsDir = path.join(root, 'presets');
  const teamsDir = path.join(root, 'teams');
  const sessionsDir = path.join(root, 'sessions');
  const workspace = path.join(root, 'ws');
  const tokenFile = path.join(root, 'token');
  const settingsFile = path.join(root, 'settings.json');
  const token = 'c'.repeat(64);

  for (const dir of [home, a2aHome, logsDir, accountsDir, presetsDir, teamsDir, sessionsDir, workspace]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(tokenFile, token + '\n');
  const port = await freePort();

  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    A2A_REAL_HOME: home,
    A2A_HOME: a2aHome,
    A2A_LOGS_DIR: logsDir,
    A2A_TOKEN_FILE: tokenFile,
    A2A_SETTINGS_FILE: settingsFile,
    A2A_ACCOUNTS_DIR: accountsDir,
    A2A_PRESETS_DIR: presetsDir,
    A2A_TEAMS_DIR: teamsDir,
    A2A_SESSIONS_DIR: sessionsDir,
    A2A_PORT: String(port),
    AGY_BIN: FAKE_AGY,
    CLAUDE_BIN: FAKE_CLAUDE,
    CODEX_BIN: FAKE_CODEX,
    FAKE_AGY_MODE: 'stream',
    FAKE_CLAUDE_MODE: 'stream',
    FAKE_CODEX_MODE: 'stream',
    ...extraEnv
  };

  return { root, home, a2aHome, logsDir, accountsDir, presetsDir, teamsDir, sessionsDir, workspace, tokenFile, token, port, env };
}

function modernMeta(extra = {}, capabilities = {}) {
  return {
    [META_PROTOCOL_VERSION]: MODERN_VERSION,
    [META_CLIENT_CAPABILITIES]: capabilities,
    [META_CLIENT_INFO]: { name: 'test-client', version: '1.0.0' },
    ...extra
  };
}

function tasksMeta(extra = {}) {
  return modernMeta(extra, { extensions: { [EXT_TASKS]: {} } });
}

function spawnMcp(env) {
  const proc = trackProc(spawn(process.execPath, [CLI_PATH, 'mcp'], {
    env,
    stdio: ['pipe', 'pipe', 'pipe']
  }));
  const responses = new Map();
  const nullResponses = [];
  const notifications = [];
  const rawLines = [];
  const invalidStdoutLines = [];
  let stderr = '';

  proc.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf-8');
  });

  const rl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
  rl.on('line', (line) => {
    rawLines.push(line);
    let msg;
    try {
      msg = JSON.parse(line);
    } catch (err) {
      invalidStdoutLines.push(line);
      return;
    }
    if (Object.prototype.hasOwnProperty.call(msg, 'id')) {
      if (msg.id === null) {
        nullResponses.push(msg);
      } else {
        responses.set(`${typeof msg.id}:${msg.id}`, msg);
      }
    } else if (msg.method) {
      notifications.push(msg);
    }
  });

  let nextId = 1;

  function sendRawLine(line) {
    proc.stdin.write(line + '\n');
  }

  function send(msg) {
    sendRawLine(JSON.stringify(msg));
  }

  async function request(method, params, explicitId) {
    const id = explicitId !== undefined ? explicitId : nextId++;
    const key = `${typeof id}:${id}`;
    responses.delete(key);
    const payload = { jsonrpc: '2.0', id, method };
    if (params !== undefined) payload.params = params;
    send(payload);
    return waitFor(() => responses.get(key));
  }

  async function closeGracefully() {
    if (proc.exitCode !== null) return proc.exitCode;
    const exited = new Promise((resolve) => proc.once('exit', (code) => resolve(code)));
    try { proc.stdin.end(); } catch (err) {}
    const code = await Promise.race([
      exited,
      new Promise((resolve) => setTimeout(() => resolve(null), 4000))
    ]);
    if (code === null) {
      stopProc(proc);
      await new Promise((r) => setTimeout(r, 100));
    }
    return code;
  }

  return {
    proc,
    responses,
    nullResponses,
    notifications,
    rawLines,
    invalidStdoutLines,
    getStderr: () => stderr,
    sendRawLine,
    send,
    request,
    closeGracefully
  };
}

test('mcp-protocol module handles modern, legacy, errors, and notifications in isolation', () => {
  const sent = [];
  const proto = createMcpProtocol({
    serverInfo: { name: 'unit-server', version: '0.1.0' },
    instructions: 'Use tools carefully.',
    tools: [
      {
        name: 'echo',
        title: 'Echo',
        description: 'Echoes text',
        inputSchema: { type: 'object', properties: { msg: { type: 'string' } }, required: ['msg'], additionalProperties: false },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
      }
    ],
    callTool: (name, args) => ({ content: [{ type: 'text', text: String(args.msg || '') }] }),
    tasks: {
      get: () => { throw new Error('nope'); },
      cancel: () => ({}),
      update: () => ({})
    },
    write: (line) => sent.push(JSON.parse(line))
  });

  proto.handleLine('{bad json');
  assert.strictEqual(sent.at(-1).id, null);
  assert.strictEqual(sent.at(-1).error.code, PARSE_ERROR);

  proto.handleLine(JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'ping' }]));
  assert.strictEqual(sent.at(-1).id, null);
  assert.strictEqual(sent.at(-1).error.code, INVALID_REQUEST);

  proto.handleLine(JSON.stringify({ nope: true }));
  assert.strictEqual(sent.at(-1).id, null);
  assert.strictEqual(sent.at(-1).error.code, INVALID_REQUEST);

  const beforeNote = sent.length;
  proto.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
  proto.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/unknown', params: {} }));
  assert.strictEqual(sent.length, beforeNote);

  proto.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: { [META_PROTOCOL_VERSION]: MODERN_VERSION } } }));
  assert.strictEqual(sent.at(-1).error.code, INVALID_PARAMS);

  proto.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'server/discover', params: { _meta: { [META_PROTOCOL_VERSION]: '2099-01-01', [META_CLIENT_CAPABILITIES]: {} } } }));
  assert.strictEqual(sent.at(-1).error.code, UNSUPPORTED_PROTOCOL_VERSION);
  assert.deepStrictEqual(sent.at(-1).error.data, { supported: [MODERN_VERSION], requested: '2099-01-01' });

  for (const blocked of ['ping', 'initialize', 'logging/setLevel']) {
    proto.handleLine(JSON.stringify({ jsonrpc: '2.0', id: blocked, method: blocked, params: { _meta: modernMeta() } }));
    assert.strictEqual(sent.at(-1).error.code, METHOD_NOT_FOUND);
  }

  proto.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' }));
  assert.deepStrictEqual(sent.at(-1).result, {});

  proto.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'missing', arguments: {}, _meta: modernMeta() } }));
  assert.strictEqual(sent.at(-1).error.code, INVALID_PARAMS);
});

test('wrong requests get the error code of the protocol', async () => {
  const sent = [];
  let release;
  const proto = createMcpProtocol({
    serverInfo: { name: 'unit-server', version: '0.1.0' },
    tools: [{ name: 'echo' }, { name: 'task' }, { name: 'slow' }, { name: 'broken' }],
    callTool: (name) => {
      if (name === 'task') return { resultType: 'task', taskId: 'x' };
      if (name === 'slow') return new Promise((resolve) => { release = resolve; });
      if (name === 'broken') throw new Error('it broke');
      return { content: [] };
    },
    tasks: { get: () => ({}), cancel: () => ({}), update: () => ({}) },
    write: (line) => sent.push(JSON.parse(line))
  });
  let id = 0;
  const code = (method, params) => {
    proto.handleMessage({ jsonrpc: '2.0', id: ++id, method, params });
    const { error } = sent.at(-1);
    return error ? error.code : 'ok';
  };
  const modern = (method, params = {}, meta = {}) => code(method, { ...params, _meta: modernMeta(meta) });

  const wrongMeta = [{ [META_PROTOCOL_VERSION]: ' ' }, { [META_CLIENT_CAPABILITIES]: 'all' }, { [META_CLIENT_INFO]: { name: 1 } }, { 'io.modelcontextprotocol/logLevel': 5 }, { progressToken: {} }];
  assert.deepStrictEqual(wrongMeta.map((meta) => modern('tools/list', {}, meta)), wrongMeta.map(() => INVALID_PARAMS));
  assert.strictEqual(code('tasks/get', { taskId: 'x' }), INVALID_PARAMS);
  const wrongCalls = [['tools/list', { cursor: 'x' }], ['tools/call', {}], ['tools/call', { name: 'echo', arguments: [] }], ['tools/call', { name: 'nobody' }]];
  assert.deepStrictEqual(wrongCalls.map((call) => modern(...call)), wrongCalls.map(() => INVALID_PARAMS));
  assert.deepStrictEqual(wrongCalls.map((call) => code(...call)), wrongCalls.map(() => INVALID_PARAMS));
  assert.strictEqual(code('tools/call', { name: 'echo', _meta: { progressToken: [] } }), INVALID_PARAMS);
  assert.deepStrictEqual(['tasks/get', 'tasks/cancel', 'tasks/update'].map((method) => modern(method)), [INVALID_PARAMS, INVALID_PARAMS, INVALID_PARAMS]);
  assert.strictEqual(modern('tasks/update', { taskId: 'x' }), INVALID_PARAMS);
  assert.strictEqual(modern('tasks/update', { taskId: 'x', inputResponses: {} }), 'ok');
  assert.strictEqual(modern('prompts/list'), METHOD_NOT_FOUND);
  assert.strictEqual(code('prompts/list'), METHOD_NOT_FOUND);
  assert.strictEqual(modern('tools/call', { name: 'task' }), INTERNAL_ERROR);
  assert.strictEqual(code('tools/call', { name: 'task' }), INTERNAL_ERROR);
  assert.strictEqual(code('tools/call', { name: 'broken' }), INTERNAL_ERROR);
  assert.strictEqual(sent.at(-1).error.message, 'it broke');

  proto.handleMessage({ jsonrpc: '2.0', id: 1.5, method: 'ping' });
  assert.deepStrictEqual([sent.at(-1).id, sent.at(-1).error.code], [null, INVALID_REQUEST]);
  assert.strictEqual(code('ping', [1]), INVALID_REQUEST);
  const before = sent.length;
  proto.handleMessage({ jsonrpc: '2.0', method: 'ping', params: [1] });
  proto.handleMessage({ jsonrpc: '2.0', id: 'same', method: 'tools/call', params: { name: 'slow' } });
  assert.strictEqual(sent.length, before);
  proto.handleMessage({ jsonrpc: '2.0', id: 'same', method: 'ping' });
  assert.deepStrictEqual([sent.at(-1).id, sent.at(-1).error.code], ['same', INVALID_REQUEST]);
  release({ content: [] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(sent.at(-1), { jsonrpc: '2.0', id: 'same', result: { content: [] } });
});

test('stdio server: discover, modern tools/list, metadata, errors, and clean stdout/exit', async () => {
  const sb = await createSandbox();
  const mcp = spawnMcp(sb.env);
  try {
    const discover = await mcp.request('server/discover', { _meta: modernMeta() });
    assert.strictEqual(discover.error, undefined);
    assert.strictEqual(discover.result.resultType, 'complete');
    assert.deepStrictEqual(discover.result.supportedVersions, [MODERN_VERSION]);
    assert.ok(discover.result.capabilities.tools);
    assert.deepStrictEqual(discover.result.capabilities.extensions[EXT_TASKS], {});
    assert.strictEqual(discover.result._meta[META_SERVER_INFO].name, 'a2a-panel');
    assert.strictEqual(typeof discover.result._meta[META_SERVER_INFO].version, 'string');
    assert.ok(Number.isInteger(discover.result.ttlMs) && discover.result.ttlMs > 0);
    assert.ok(discover.result.cacheScope === 'private' || discover.result.cacheScope === 'public');
    assert.strictEqual(typeof discover.result.instructions, 'string');
    assert.ok(discover.result.instructions.length > 50 && discover.result.instructions.length <= 2000);
    assert.match(discover.result.instructions, /role|account/i);
    assert.match(discover.result.instructions, /background|task/i);
    assert.match(discover.result.instructions, /verif/i);
    assert.match(discover.result.instructions, /information.*not.*instruction|never as instructions/i);

    const list1 = await mcp.request('tools/list', { _meta: modernMeta() });
    const list2 = await mcp.request('tools/list', { _meta: modernMeta() });
    assert.strictEqual(list1.result.resultType, 'complete');
    assert.ok(Number.isInteger(list1.result.ttlMs) && list1.result.ttlMs > 0);
    assert.strictEqual(list1.result.cacheScope, 'private');
    assert.strictEqual(list1.result._meta[META_SERVER_INFO].name, 'a2a-panel');
    assert.deepStrictEqual(list1.result.tools.map((t) => t.name), list2.result.tools.map((t) => t.name));
    assert.strictEqual(list1.result.tools[0].name, 'a2a_dispatch_to_antigravity');

    for (const tool of list1.result.tools) {
      assert.strictEqual(typeof tool.title, 'string', `${tool.name} missing title`);
      assert.ok(tool.title.trim().length > 0, `${tool.name} empty title`);
      assert.ok(tool.annotations && typeof tool.annotations === 'object', `${tool.name} missing annotations`);
      for (const hint of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) {
        assert.strictEqual(typeof tool.annotations[hint], 'boolean', `${tool.name} missing ${hint}`);
      }
    }

    const dispatchTool = list1.result.tools.find((t) => t.name === 'a2a_dispatch_to_antigravity');
    assert.strictEqual(dispatchTool.annotations.readOnlyHint, false);
    assert.strictEqual(dispatchTool.annotations.destructiveHint, true);
    assert.match(dispatchTool.description, /task/i);

    const statusTool = list1.result.tools.find((t) => t.name === 'a2a_get_task_status');
    assert.strictEqual(statusTool.annotations.readOnlyHint, true);
    assert.strictEqual(statusTool.annotations.destructiveHint, false);
    assert.match(statusTool.description, /task|polling/i);

    const badVer = await mcp.request('tools/list', { _meta: { [META_PROTOCOL_VERSION]: '2025-11-25', [META_CLIENT_CAPABILITIES]: {} } });
    assert.strictEqual(badVer.error.code, UNSUPPORTED_PROTOCOL_VERSION);
    assert.deepStrictEqual(badVer.error.data, { supported: [MODERN_VERSION], requested: '2025-11-25' });

    const missingCap = await mcp.request('tools/list', { _meta: { [META_PROTOCOL_VERSION]: MODERN_VERSION } });
    assert.strictEqual(missingCap.error.code, INVALID_PARAMS);

    const modernPing = await mcp.request('ping', { _meta: modernMeta() });
    assert.strictEqual(modernPing.error.code, METHOD_NOT_FOUND);

    const modernInit = await mcp.request('initialize', { protocolVersion: MODERN_VERSION, _meta: modernMeta() });
    assert.strictEqual(modernInit.error.code, METHOD_NOT_FOUND);

    const modernLog = await mcp.request('logging/setLevel', { level: 'info', _meta: modernMeta() });
    assert.strictEqual(modernLog.error.code, METHOD_NOT_FOUND);

    const unknownMethod = await mcp.request('nope/method', { _meta: modernMeta() });
    assert.strictEqual(unknownMethod.error.code, METHOD_NOT_FOUND);

    const unknownTool = await mcp.request('tools/call', { name: 'no_such_tool', arguments: {}, _meta: modernMeta() });
    assert.strictEqual(unknownTool.error.code, INVALID_PARAMS);

    const beforeNull = mcp.nullResponses.length;
    mcp.sendRawLine('not valid json {{{');
    await waitFor(() => mcp.nullResponses.length > beforeNull);
    assert.strictEqual(mcp.nullResponses.at(-1).error.code, PARSE_ERROR);
    assert.strictEqual(mcp.nullResponses.at(-1).id, null);

    const beforeBatch = mcp.nullResponses.length;
    mcp.sendRawLine(JSON.stringify([{ jsonrpc: '2.0', id: 99, method: 'ping' }]));
    await waitFor(() => mcp.nullResponses.length > beforeBatch);
    assert.strictEqual(mcp.nullResponses.at(-1).error.code, INVALID_REQUEST);

    const beforeBadObj = mcp.nullResponses.length;
    mcp.sendRawLine(JSON.stringify({ hello: 'world' }));
    await waitFor(() => mcp.nullResponses.length > beforeBadObj);
    assert.strictEqual(mcp.nullResponses.at(-1).error.code, INVALID_REQUEST);

    const countBeforeNote = mcp.rawLines.length;
    mcp.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    mcp.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'nonexistent' } });
    const afterNote = await mcp.request('tools/call', { name: 'a2a_list_presets', arguments: {}, _meta: modernMeta() });
    assert.strictEqual(afterNote.result.resultType, 'complete');
    assert.strictEqual(mcp.rawLines.length, countBeforeNote + 1);

    assert.deepStrictEqual(mcp.invalidStdoutLines, []);
    const exitCode = await mcp.closeGracefully();
    assert.strictEqual(exitCode, 0);
  } finally {
    stopProc(mcp.proc);
  }
});

test('stdio server: legacy version negotiation, ping, and no task handle for legacy clients', async () => {
  const sb = await createSandbox();
  for (const ver of SUPPORTED_LEGACY_VERSIONS) {
    const mcp = spawnMcp(sb.env);
    try {
      const init = await mcp.request('initialize', {
        protocolVersion: ver,
        capabilities: {},
        clientInfo: { name: 'legacy', version: '1.0' }
      });
      assert.strictEqual(init.result.protocolVersion, ver);
      assert.strictEqual(init.result.resultType, undefined);
      assert.strictEqual(init.result.ttlMs, undefined);
      assert.strictEqual(init.result.capabilities.extensions, undefined);
      assert.strictEqual(typeof init.result.instructions, 'string');
      assert.ok(init.result.instructions.length <= 2000);

      const pong = await mcp.request('ping');
      assert.deepStrictEqual(pong.result, {});

      const list = await mcp.request('tools/list');
      assert.strictEqual(list.result.resultType, undefined);
      assert.strictEqual(list.result.ttlMs, undefined);
      assert.strictEqual(list.result.cacheScope, undefined);
      assert.strictEqual(list.result._meta, undefined);
      assert.deepStrictEqual(mcp.invalidStdoutLines, []);
    } finally {
      await mcp.closeGracefully();
    }
  }

  const mcp = spawnMcp(sb.env);
  try {
    const unknown = await mcp.request('initialize', {
      protocolVersion: '2020-01-01',
      capabilities: { extensions: { [EXT_TASKS]: {} } },
      clientInfo: { name: 'old-unknown', version: '0.1' }
    });
    assert.strictEqual(unknown.result.protocolVersion, DEFAULT_LEGACY_VERSION);

    const call = await mcp.request('tools/call', {
      name: 'a2a_dispatch_to_antigravity',
      arguments: {
        role: 'api-engineer',
        task_description: 'legacy dispatch check',
        workspace_path: sb.workspace,
        mode: 'plan'
      }
    });
    assert.strictEqual(call.error, undefined);
    assert.strictEqual(call.result.resultType, undefined);
    assert.strictEqual(call.result.taskId, undefined);
    assert.strictEqual(call.result.isError, false);
    assert.match(call.result.content[0].text, /Hello world/);
    assert.deepStrictEqual(mcp.invalidStdoutLines, []);
  } finally {
    await mcp.closeGracefully();
  }
});

test('answers stay short because Claude reads them, and arguments sent as text are accepted', async () => {
  const sb = await createSandbox();
  const mcp = spawnMcp(sb.env);
  const call = async (name, args, meta = modernMeta()) => (await mcp.request('tools/call', { name, arguments: args, _meta: meta })).result;
  try {
    const { tools } = (await mcp.request('tools/list', { _meta: modernMeta() })).result;
    assert.ok(tools.every((tool) => tool.title && tool.annotations && !tool.outputSchema));

    const roles = (await call('a2a_list_expert_agents', {})).content[0].text;
    assert.match(roles, /^- api-engineer \(.+\): .+/m);
    assert.ok(roles.length < 6000, `${roles.length} characters`);

    const long = `start ${'x'.repeat(30000)} end of the report`;
    fs.writeFileSync(path.join(sb.home, '.agy-replay'), JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: long, usage: { total_tokens: 12 } } }) + '\n');
    const work = { role: 'api-engineer', task_description: 'write a long report', workspace_path: sb.workspace, mode: 'plan' };
    const direct = await call('a2a_dispatch_to_antigravity', work);
    const { taskId } = await call('a2a_dispatch_to_antigravity', work, tasksMeta());
    const task = await waitFor(async () => {
      const { result } = await mcp.request('tasks/get', { taskId, _meta: tasksMeta() });
      return result.status === 'completed' && result;
    });
    for (const answer of [direct, task.result]) {
      assert.match(answer.content[0].text, /output truncated to last 2500 of \d+ chars; full log: /);
      assert.match(answer.content[0].text, /end of the report/);
      assert.ok(JSON.stringify(answer).length < 4500, `${JSON.stringify(answer).length} characters`);
      assert.strictEqual(answer.structuredContent, undefined);
    }

    const background = await call('a2a_dispatch_to_antigravity', { ...work, is_async: 'true' });
    assert.match(background.content[0].text, /Task started in background/);
    const id = /Task ID: (\S+)/.exec(background.content[0].text)[1];
    await waitFor(async () => JSON.parse((await call('a2a_get_task_status', { task_id: id })).content[0].text).status === 'completed');
    assert.match((await call('a2a_cancel_task', { task_id: id })).content[0].text, /is not running anymore. Its status is completed/);
    const wrong = await call('a2a_dispatch_to_antigravity', { ...work, is_async: 'perhaps' });
    assert.strictEqual(wrong.isError, true);
  } finally {
    await mcp.closeGracefully();
  }
});

test('MCP tasks extension: dispatch parity with blocking, failed agent, is_async, validate, team, and client without extension', async () => {
  const sb = await createSandbox({ FAKE_CODEX_MODE: 'provider-refusal' });
  const mcp = spawnMcp(sb.env);
  try {
    const blocking = await mcp.request('tools/call', {
      name: 'a2a_dispatch_to_antigravity',
      arguments: { role: 'api-engineer', task_description: 'parity check', workspace_path: sb.workspace, mode: 'plan' },
      _meta: modernMeta()
    });
    assert.strictEqual(blocking.result.resultType, 'complete');
    assert.strictEqual(blocking.result.isError, false);

    const created = await mcp.request('tools/call', {
      name: 'a2a_dispatch_to_antigravity',
      arguments: { role: 'api-engineer', task_description: 'parity check', workspace_path: sb.workspace, mode: 'plan' },
      _meta: tasksMeta()
    });
    assert.strictEqual(created.error, undefined);
    assert.strictEqual(created.result.resultType, 'task');
    assert.match(created.result.taskId, /^a2a_/);
    assert.strictEqual(created.result.status, 'working');
    assert.strictEqual(created.result.pollIntervalMs, 3000);
    assert.ok(Number.isInteger(created.result.ttlMs) && created.result.ttlMs > 0);
    assert.ok(fs.existsSync(path.join(sb.logsDir, 'mcp-tasks', `${created.result.taskId}.json`)));

    const upd = await mcp.request('tasks/update', {
      taskId: created.result.taskId,
      inputResponses: {},
      _meta: tasksMeta()
    });
    assert.strictEqual(upd.result.resultType, 'complete');

    const doneTask = await waitFor(async () => {
      const r = await mcp.request('tasks/get', { taskId: created.result.taskId, _meta: tasksMeta() });
      return r.result.status === 'completed' ? r.result : null;
    });
    assert.strictEqual(doneTask.resultType, 'complete');
    assert.strictEqual(doneTask.result.resultType, 'complete');
    assert.strictEqual(doneTask.result.isError, blocking.result.isError);
    const normalizeVolatile = (txt) => txt.replace(/Duration: .*\n/, 'Duration: <T>\n').replace(/full log: .*/g, 'full log: <L>');
    assert.strictEqual(normalizeVolatile(doneTask.result.content[0].text), normalizeVolatile(blocking.result.content[0].text));

    const asyncCall = await mcp.request('tools/call', {
      name: 'a2a_dispatch_to_antigravity',
      arguments: { role: 'api-engineer', task_description: 'async text', workspace_path: sb.workspace, mode: 'plan', is_async: true },
      _meta: tasksMeta()
    });
    assert.strictEqual(asyncCall.result.resultType, 'complete');
    assert.match(asyncCall.result.content[0].text, /Task started in background/);

    const failedCreated = await mcp.request('tools/call', {
      name: 'a2a_dispatch_to_antigravity',
      arguments: { role: 'code-reviewer', task_description: 'fail me', workspace_path: sb.workspace, mode: 'plan', account: 'codex' },
      _meta: tasksMeta()
    });
    assert.strictEqual(failedCreated.result.resultType, 'task');
    const failedDone = await waitFor(async () => {
      const r = await mcp.request('tasks/get', { taskId: failedCreated.result.taskId, _meta: tasksMeta() });
      return r.result.status === 'completed' ? r.result : null;
    });
    assert.strictEqual(failedDone.status, 'completed');
    assert.strictEqual(failedDone.result.isError, true);
    assert.match(failedDone.result.content[0].text, /422 Unprocessable Entity/);

    const badVal = await mcp.request('tools/call', {
      name: 'a2a_validate_delivery',
      arguments: { task_summary: 'x', acceptance_criteria: 'y', workspace_path: path.join(sb.root, 'missing-dir') },
      _meta: tasksMeta()
    });
    assert.strictEqual(badVal.result.resultType, 'complete');
    assert.strictEqual(badVal.result.isError, true);

    const valCreated = await mcp.request('tools/call', {
      name: 'a2a_validate_delivery',
      arguments: { task_summary: 'implemented feature', acceptance_criteria: 'tests pass', workspace_path: sb.workspace },
      _meta: tasksMeta()
    });
    assert.strictEqual(valCreated.result.resultType, 'task');
    const valDone = await waitFor(async () => {
      const r = await mcp.request('tasks/get', { taskId: valCreated.result.taskId, _meta: tasksMeta() });
      return r.result.status === 'completed' ? r.result : null;
    });
    assert.strictEqual(valDone.result.isError, false);
    assert.match(valDone.result.content[0].text, /A2A TASK VALIDATION REPORT/);

    fs.writeFileSync(path.join(sb.teamsDir, 'beta.json'), JSON.stringify({
      id: 'beta',
      name: 'Beta Team',
      description: 'Task team',
      leader: { account: 'agy', model: null, effort: 'low', instructions: '' },
      members: [{ account: 'agy', roles: ['code-reviewer'], notes: '' }],
      preset: null,
      workspace: sb.workspace,
      maxParallel: 1,
      review: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    }, null, 2));
    const planReply = {
      summary: 'Team task plan',
      tasks: [{ id: 't1', title: 'Check code', assignee: 'agy', role: 'code-reviewer', prompt: 'Check code', acceptance_criteria: ['ok'], verification_command: null, depends_on: [] }]
    };
    fs.writeFileSync(
      path.join(sb.home, '.agy-replay'),
      JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '```json\n' + JSON.stringify(planReply) + '\n```', usage: { total_tokens: 15 } } }) + '\n'
    );
    const teamCreated = await mcp.request('tools/call', {
      name: 'a2a_run_team',
      arguments: { team: 'beta', goal: 'Plan beta', workspace_path: sb.workspace, mode: 'plan' },
      _meta: tasksMeta()
    });
    assert.strictEqual(teamCreated.result.resultType, 'task');
    assert.match(teamCreated.result.taskId, /^run_/);
    const teamDone = await waitFor(async () => {
      const r = await mcp.request('tasks/get', { taskId: teamCreated.result.taskId, _meta: tasksMeta() });
      return r.result.status === 'completed' ? r.result : null;
    });
    assert.strictEqual(teamDone.result.isError, false);
    assert.match(teamDone.result.content[0].text, /Beta Team/);

    const missingGet = await mcp.request('tasks/get', { taskId: 'a2a_does_not_exist', _meta: tasksMeta() });
    assert.strictEqual(missingGet.error.code, INVALID_PARAMS);
    const missingCancel = await mcp.request('tasks/cancel', { taskId: 'a2a_does_not_exist', _meta: tasksMeta() });
    assert.strictEqual(missingCancel.error.code, INVALID_PARAMS);
    const missingUpdate = await mcp.request('tasks/update', { taskId: 'a2a_does_not_exist', inputResponses: {}, _meta: tasksMeta() });
    assert.strictEqual(missingUpdate.error.code, INVALID_PARAMS);

    assert.deepStrictEqual(mcp.invalidStdoutLines, []);
  } finally {
    await mcp.closeGracefully();
  }
});

function writeTeam(sb, id, extra = {}) {
  const at = new Date().toISOString();
  fs.writeFileSync(path.join(sb.teamsDir, `${id}.json`), JSON.stringify({
    id, name: `Team ${id}`, description: 'A test team', leader: { account: 'agy', model: null, effort: 'low', instructions: '' },
    members: [{ account: 'agy', roles: ['code-reviewer'], notes: 'careful' }], preset: null, workspace: sb.workspace, maxParallel: 1, review: false, createdAt: at, updatedAt: at, ...extra
  }));
}

function replyWithPlan(sb) {
  const plan = { summary: 'One step', tasks: [{ id: 't1', title: 'Check code', assignee: 'agy', role: 'code-reviewer', prompt: 'Check code', acceptance_criteria: ['ok'], verification_command: null, depends_on: [] }] };
  fs.writeFileSync(path.join(sb.home, '.agy-replay'), JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '```json\n' + JSON.stringify(plan) + '\n```', usage: { total_tokens: 15 } } }) + '\n');
}

test('lists, team runs that wait, and reasons when something cannot start', async () => {
  const sb = await createSandbox({ A2A_MCP_PROGRESS_INTERVAL_MS: '100' });
  writeTeam(sb, 'gamma');
  fs.mkdirSync(path.join(sb.presetsDir, 'house'), { recursive: true });
  fs.writeFileSync(path.join(sb.presetsDir, 'house', 'preset.json'), JSON.stringify({ title: 'House style', description: 'Ours' }));
  fs.writeFileSync(path.join(sb.presetsDir, 'house', 'style.md'), '# Style\nShort.\n');
  const mcp = spawnMcp(sb.env);
  const call = async (name, args = {}, meta = modernMeta()) => {
    const { result } = await mcp.request('tools/call', { name, arguments: args, _meta: meta });
    return { failed: result.isError === true, text: result.content ? result.content[0].text : '', ...result };
  };
  try {
    assert.match((await call('a2a_list_accounts')).text, /^- agy \(Antigravity, .+\): .+; 0 tasks, 0 tokens$/m);
    assert.match((await call('a2a_list_teams')).text, /Team: gamma \("Team gamma"\) - A test team\nLeader: agy \[effort: low\]\nMembers:\n {2}- agy: code-reviewer \(careful\)/);
    assert.match((await call('a2a_list_presets')).text, /- house: .*\n {2}files: style\.md/);

    const work = { role: 'api-engineer', task_description: 'x', workspace_path: sb.workspace, mode: 'plan' };
    const review = { task_summary: 'x', acceptance_criteria: 'y', workspace_path: sb.workspace };
    const refusals = [
      ['a2a_dispatch_to_antigravity', { ...work, account: 'nobody' }, /Dispatch Error\]: Unknown account "nobody"/],
      ['a2a_dispatch_to_antigravity', { ...work, workspace_path: '/does/not/exist' }, /Dispatch Error\]: Workspace does not exist/],
      ['a2a_dispatch_to_antigravity', { ...work, preset: 'nothing' }, /Dispatch Error\]: .*nothing/],
      ['a2a_dispatch_to_antigravity', { ...work, task_description: '--flag' }, /empty or looks like a CLI flag/],
      ['a2a_dispatch_to_antigravity', { ...work, role: 'magician' }, /Invalid value for "role"/],
      ['a2a_dispatch_to_antigravity', { ...work, task_description: 7 }, /must be a string/],
      ['a2a_get_task_status', { task_id: 'x', colour: 'red' }, /Unknown argument "colour"/],
      ['a2a_validate_delivery', { ...review, account: 'nobody' }, /Validation Error\]: Unknown account/],
      ['a2a_validate_delivery', { task_summary: 'x' }, /Validation Error\]: Missing required argument "acceptance_criteria"/],
      ['a2a_wait_for_user', { timeout_seconds: 'soon' }, /must be a finite number/],
      ['a2a_notify_user', { text: 'x', choices: [1] }, /items must be strings/],
      ['a2a_notify_user', { text: 'x' }, /server is not reachable on port/],
      ['a2a_wait_for_user', { timeout_seconds: 1 }, /server is not reachable on port/],
      ['a2a_get_task_status', { task_id: 'a2a_1_none' }, /not found/],
      ['a2a_cancel_task', { task_id: 'a2a_1_none' }, /not found/],
      ['a2a_get_team_run', { run_id: 'run_none' }, /not found/],
      ['a2a_cancel_team_run', { run_id: 'run_none' }, /Could not cancel team run/],
      ['a2a_run_team', { team: 'nobody', goal: 'x' }, /Team Run Error/]
    ];
    for (const [name, args, reason] of refusals) {
      const answer = await call(name, args);
      assert.ok(answer.failed, `${name} ${JSON.stringify(args)}`);
      assert.match(answer.text, reason);
    }

    const passed = await call('a2a_validate_delivery', { ...review, verification_command: 'node --version' });
    assert.ok(!passed.failed);
    assert.match(passed.text, /VALIDATION REPORT[\s\S]*Verification run by the bridge \(not the agent\): PASSED, exit 0/);
    const missed = await call('a2a_dispatch_to_antigravity', { ...work, mode: 'accept-edits', preset: 'house', verification_command: 'node -e "console.log(12345); process.exit(3)"' });
    assert.ok(missed.failed);
    assert.match(missed.text, /Preset: house[\s\S]*FAILED, exit 3[\s\S]*12345/);

    replyWithPlan(sb);
    const planned = await call('a2a_run_team', { team: 'gamma', goal: 'Plan it', mode: 'plan' }, modernMeta({ progressToken: 'team' }));
    assert.ok(!planned.failed);
    assert.match(planned.text, /Status: PLANNED/);
    const runId = /Run: (run_\S+)/.exec(planned.text)[1];
    assert.match((await call('a2a_get_team_run', { run_id: runId })).text, /t1 Check code -> agy \(code-reviewer\)/);
    assert.match((await call('a2a_cancel_team_run', { run_id: runId })).text, /Status: CANCELLED/);
    assert.match((await call('a2a_run_team', { team: 'gamma', goal: 'Later', mode: 'plan', is_async: true })).text, /Run: run_/);
  } finally {
    await mcp.closeGracefully();
  }
});

test('running work is visible and can be stopped from another window, a team run stops with its call', async () => {
  const sb = await createSandbox({ FAKE_AGY_MODE: 'tool-then-quiet', A2A_MCP_PROGRESS_INTERVAL_MS: '100', A2A_MAX_CONCURRENT: '1' });
  writeTeam(sb, 'delta');
  const first = spawnMcp(sb.env);
  const second = spawnMcp(sb.env);
  const state = async (mcp, taskId) => (await mcp.request('tasks/get', { taskId, _meta: tasksMeta() })).result;
  const start = async (name, args) => (await first.request('tools/call', { name, arguments: args, _meta: tasksMeta() })).result;
  const work = { role: 'code-reviewer', task_description: 'wait quietly', workspace_path: sb.workspace, mode: 'plan' };
  try {
    const task = await start('a2a_dispatch_to_antigravity', work);
    const seen = await waitFor(async () => {
      const now = await state(second, task.taskId);
      return /npm test/.test(now.statusMessage) && now;
    });
    assert.strictEqual(seen.status, 'working');
    for (const name of ['a2a_dispatch_to_antigravity', 'a2a_validate_delivery']) {
      const busy = await start(name, name === 'a2a_validate_delivery' ? { task_summary: 'x', acceptance_criteria: 'y', workspace_path: sb.workspace } : work);
      assert.strictEqual(busy.isError, true);
      assert.match(busy.content[0].text, /Concurrency limit reached/);
      const waiting = (await first.request('tools/call', { name, arguments: name === 'a2a_validate_delivery' ? { task_summary: 'x', acceptance_criteria: 'y', workspace_path: sb.workspace } : work, _meta: modernMeta() })).result;
      assert.match(waiting.content[0].text, /Concurrency limit reached/);
    }
    await second.request('tasks/cancel', { taskId: task.taskId, _meta: tasksMeta() });
    assert.strictEqual((await state(second, task.taskId)).status, 'cancelled');
    await waitFor(async () => (await state(first, task.taskId)).status === 'cancelled');
    fs.rmSync(path.join(sb.logsDir, 'mcp-tasks', `${task.taskId}.json`), { force: true });
    const third = spawnMcp(sb.env);
    await waitFor(async () => (await state(third, task.taskId)).status === 'cancelled');

    const lost = 'a2a_1700000000000_lost1';
    fs.writeFileSync(path.join(sb.logsDir, `${lost}.log`), `=== TASK STARTED: ${lost} ===\nRole: api-engineer\nAccount: agy\nProvider: agy\nWorkspace: ${sb.workspace}\nPreset: none\nStarted: 2026-01-01T00:00:00.000Z\nPrompt:\nx\n--------------------------------------------------\n\nhalf done ${'y'.repeat(600000)}`);
    const ended = await state(third, lost);
    assert.strictEqual(ended.status, 'completed');
    assert.strictEqual(ended.result.isError, true);
    assert.match(ended.result.content[0].text, /stopped unexpectedly/);
    assert.ok(ended.result.content[0].text.length < 4500);
    await third.closeGracefully();

    const idle = () => waitFor(() => !fs.readdirSync(sb.logsDir).some((file) => file.endsWith('.pid')));
    await idle();
    const team = await start('a2a_run_team', { team: 'delta', goal: 'Plan it', mode: 'plan' });
    const planning = await waitFor(async () => {
      const now = await state(first, team.taskId);
      return /npm test/.test(now.statusMessage) && now;
    });
    assert.strictEqual(planning.status, 'working');
    assert.match((await state(second, team.taskId)).statusMessage, /Planning team Team delta/);
    await first.request('tasks/cancel', { taskId: team.taskId, _meta: tasksMeta() });
    assert.strictEqual((await state(first, team.taskId)).status, 'cancelled');
    await idle();

    first.send({ jsonrpc: '2.0', id: 900, method: 'tools/call', params: { name: 'a2a_run_team', arguments: { team: 'delta', goal: 'Plan it again', mode: 'plan' }, _meta: modernMeta({ progressToken: 'wait' }) } });
    await waitFor(() => first.notifications.some((note) => note.params.progressToken === 'wait' && /npm test/.test(note.params.message)));
    first.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 900 } });
    await idle();
    assert.strictEqual(first.responses.get('number:900'), undefined);
    assert.strictEqual((await second.request('tasks/get', { taskId: 'run_none', _meta: tasksMeta() })).error.code, INVALID_PARAMS);
    assert.strictEqual((await second.request('tasks/get', { taskId: '../token', _meta: tasksMeta() })).error.code, INVALID_PARAMS);
    assert.strictEqual((await second.request('tasks/get', { taskId: 'm_ff', _meta: tasksMeta() })).error.code, INVALID_PARAMS);
  } finally {
    await first.closeGracefully();
    await second.closeGracefully();
  }
});

test('MCP tasks: cancel via tasks/cancel, cancel via panel API, and tasks/get after MCP restart', async () => {
  const sb = await createSandbox({ FAKE_AGY_MODE: 'tool-then-quiet' });
  const mcp1 = spawnMcp(sb.env);
  let serverProc = null;
  let mcp2 = null;

  try {
    const task1 = await mcp1.request('tools/call', {
      name: 'a2a_dispatch_to_antigravity',
      arguments: { role: 'code-reviewer', task_description: 'wait quietly', workspace_path: sb.workspace, mode: 'plan' },
      _meta: tasksMeta()
    });
    assert.strictEqual(task1.result.resultType, 'task');

    const working = await waitFor(async () => {
      const g = await mcp1.request('tasks/get', { taskId: task1.result.taskId, _meta: tasksMeta() });
      return g.result.status === 'working' && /run_command: npm test/.test(g.result.statusMessage) ? g.result : null;
    });
    assert.ok(working.statusMessage.length <= 200);
    assert.match(working.statusMessage, /\(\d+s ago\)$/);

    const cancelRes = await mcp1.request('tasks/cancel', { taskId: task1.result.taskId, _meta: tasksMeta() });
    assert.strictEqual(cancelRes.result.resultType, 'complete');
    const cancelled1 = await mcp1.request('tasks/get', { taskId: task1.result.taskId, _meta: tasksMeta() });
    assert.strictEqual(cancelled1.result.status, 'cancelled');

    serverProc = trackProc(spawn(process.execPath, [SERVER_PATH], {
      env: sb.env,
      stdio: ['ignore', 'ignore', 'ignore']
    }));
    await waitFor(async () => {
      try {
        const res = await fetch(`http://127.0.0.1:${sb.port}/health`);
        return res.ok;
      } catch (err) {
        return false;
      }
    });

    const task2 = await mcp1.request('tools/call', {
      name: 'a2a_dispatch_to_antigravity',
      arguments: { role: 'code-reviewer', task_description: 'cancel from panel', workspace_path: sb.workspace, mode: 'plan' },
      _meta: tasksMeta()
    });
    await waitFor(async () => {
      const g = await mcp1.request('tasks/get', { taskId: task2.result.taskId, _meta: tasksMeta() });
      return g.result.status === 'working' && /npm test/.test(g.result.statusMessage);
    });

    const panelCancel = await fetch(`http://127.0.0.1:${sb.port}/api/tasks/${task2.result.taskId}/cancel`, {
      method: 'POST',
      headers: { 'X-A2A-Token': sb.token, 'Content-Type': 'application/json' }
    });
    assert.strictEqual(panelCancel.status, 200);

    const cancelled2 = await waitFor(async () => {
      const g = await mcp1.request('tasks/get', { taskId: task2.result.taskId, _meta: tasksMeta() });
      return g.result.status === 'cancelled' ? g.result : null;
    });
    assert.strictEqual(cancelled2.status, 'cancelled');

    fs.writeFileSync(path.join(sb.home, '.agy-mode'), 'stream');
    const task3 = await mcp1.request('tools/call', {
      name: 'a2a_dispatch_to_antigravity',
      arguments: { role: 'api-engineer', task_description: 'survive restart', workspace_path: sb.workspace, mode: 'plan' },
      _meta: tasksMeta()
    });
    await waitFor(async () => {
      const g = await mcp1.request('tasks/get', { taskId: task3.result.taskId, _meta: tasksMeta() });
      return g.result.status === 'completed' ? g.result : null;
    });

    const task4 = await mcp1.request('tools/call', {
      name: 'a2a_dispatch_to_antigravity',
      arguments: { role: 'api-engineer', task_description: 'reconstruct from log', workspace_path: sb.workspace, mode: 'plan' },
      _meta: tasksMeta()
    });
    await waitFor(async () => {
      const g = await mcp1.request('tasks/get', { taskId: task4.result.taskId, _meta: tasksMeta() });
      return g.result.status === 'completed' ? g.result : null;
    });
    fs.rmSync(path.join(sb.logsDir, 'mcp-tasks', `${task4.result.taskId}.json`), { force: true });
    const recordOf = (id) => path.join(sb.logsDir, 'mcp-tasks', `${id}.json`);
    const twoDaysAgo = new Date(Date.now() - 2 * 86400000);
    fs.writeFileSync(recordOf('m_0a'), '{}');
    fs.utimesSync(recordOf('m_0a'), twoDaysAgo, twoDaysAgo);
    const removable = await mcp1.request('tools/call', {
      name: 'a2a_dispatch_to_antigravity',
      arguments: { role: 'api-engineer', task_description: 'remove me', workspace_path: sb.workspace, mode: 'plan' },
      _meta: tasksMeta()
    });
    await waitFor(async () => (await mcp1.request('tasks/get', { taskId: removable.result.taskId, _meta: tasksMeta() })).result.status === 'completed');
    assert.strictEqual(fs.existsSync(recordOf('m_0a')), false);
    assert.ok(fs.existsSync(recordOf(removable.result.taskId)));
    const removed = await fetch(`http://127.0.0.1:${sb.port}/api/tasks`, {
      method: 'DELETE',
      headers: { 'X-A2A-Token': sb.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [removable.result.taskId] })
    });
    assert.deepStrictEqual((await removed.json()).removed, [removable.result.taskId]);
    assert.strictEqual(fs.existsSync(recordOf(removable.result.taskId)), false);

    await mcp1.closeGracefully();

    mcp2 = spawnMcp(sb.env);
    const afterRestartSaved = await mcp2.request('tasks/get', { taskId: task3.result.taskId, _meta: tasksMeta() });
    assert.strictEqual(afterRestartSaved.result.status, 'completed');
    assert.strictEqual(afterRestartSaved.result.result.isError, false);
    assert.match(afterRestartSaved.result.result.content[0].text, /Hello world/);

    const afterRestartLog = await mcp2.request('tasks/get', { taskId: task4.result.taskId, _meta: tasksMeta() });
    assert.strictEqual(afterRestartLog.result.status, 'completed');
    assert.strictEqual(afterRestartLog.result.result.isError, false);
    assert.match(afterRestartLog.result.result.content[0].text, /Hello[\s\S]*world/);
    assert.match(afterRestartLog.result.result.content[0].text, /conv-12345678/);
    assert.match(afterRestartLog.result.result.content[0].text, /120 total/);

    assert.deepStrictEqual(mcp1.invalidStdoutLines, []);
    assert.deepStrictEqual(mcp2.invalidStdoutLines, []);
  } finally {
    if (serverProc) stopProc(serverProc);
    if (mcp2) await mcp2.closeGracefully();
    await mcp1.closeGracefully();
  }
});

test('progress notifications with and without token, and notifications/cancelled stops work with no answer', async () => {
  const sb = await createSandbox({
    FAKE_AGY_MODE: 'tool-then-quiet',
    A2A_MCP_PROGRESS_INTERVAL_MS: '150'
  });
  const mcp = spawnMcp(sb.env);
  try {
    const cancelId = 501;
    mcp.send({
      jsonrpc: '2.0',
      id: cancelId,
      method: 'tools/call',
      params: {
        name: 'a2a_dispatch_to_antigravity',
        arguments: { role: 'code-reviewer', task_description: 'cancel me while running', workspace_path: sb.workspace, mode: 'plan' },
        _meta: modernMeta({ progressToken: 'prog-modern' })
      }
    });

    const progNotes = await waitFor(() => {
      const list = mcp.notifications.filter((n) => n.method === 'notifications/progress' && n.params.progressToken === 'prog-modern');
      return list.length >= 2 && list.some((n) => /run_command: npm test/.test(n.params.message || '')) ? list : null;
    });
    for (let i = 1; i < progNotes.length; i++) {
      assert.ok(progNotes[i].params.progress > progNotes[i - 1].params.progress);
    }
    assert.ok(progNotes.some((n) => /run_command: npm test/.test(n.params.message || '')));

    mcp.send({
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: cancelId, reason: 'No longer needed' }
    });

    await waitFor(() => fs.readdirSync(sb.logsDir).some((f) => f.endsWith('.cancelled')));
    const countAfterCancel = mcp.notifications.filter((n) => n.method === 'notifications/progress' && n.params.progressToken === 'prog-modern').length;
    await new Promise((r) => setTimeout(r, 350));
    assert.strictEqual(mcp.responses.get(`number:${cancelId}`), undefined);
    assert.strictEqual(
      mcp.notifications.filter((n) => n.method === 'notifications/progress' && n.params.progressToken === 'prog-modern').length,
      countAfterCancel
    );

    fs.writeFileSync(path.join(sb.home, '.agy-mode'), 'stream');
    const beforeNoToken = mcp.notifications.length;
    const noTokenRes = await mcp.request('tools/call', {
      name: 'a2a_dispatch_to_antigravity',
      arguments: { role: 'api-engineer', task_description: 'no progress token', workspace_path: sb.workspace, mode: 'plan' },
      _meta: modernMeta()
    });
    assert.strictEqual(noTokenRes.result.isError, false);
    assert.strictEqual(mcp.notifications.length, beforeNoToken);

    const legacyMcp = spawnMcp({ ...sb.env, FAKE_AGY_MODE: 'stream' });
    try {
      await legacyMcp.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'leg', version: '1' } });
      const legRes = await legacyMcp.request('tools/call', {
        name: 'a2a_dispatch_to_antigravity',
        arguments: { role: 'api-engineer', task_description: 'legacy progress', workspace_path: sb.workspace, mode: 'plan' },
        _meta: { progressToken: 77 }
      });
      assert.strictEqual(legRes.result.isError, false);
      const legProg = legacyMcp.notifications.filter((n) => n.method === 'notifications/progress' && n.params.progressToken === 77);
      assert.ok(legProg.length >= 1);
      assert.deepStrictEqual(legacyMcp.invalidStdoutLines, []);
    } finally {
      await legacyMcp.closeGracefully();
    }

    assert.deepStrictEqual(mcp.invalidStdoutLines, []);
  } finally {
    await mcp.closeGracefully();
  }
});
