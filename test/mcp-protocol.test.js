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
  if (!proc || proc.exitCode !== null) return;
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

function validateSchema(value, schema, at = '$') {
  const errors = [];
  if (!schema || typeof schema !== 'object') return errors;
  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    const matchesType = (t) => {
      if (t === 'null') return value === null;
      if (t === 'array') return Array.isArray(value);
      if (t === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value);
      if (t === 'integer') return typeof value === 'number' && Number.isInteger(value);
      if (t === 'number') return typeof value === 'number' && Number.isFinite(value);
      if (t === 'string') return typeof value === 'string';
      if (t === 'boolean') return typeof value === 'boolean';
      return false;
    };
    if (!allowed.some(matchesType)) {
      errors.push(`${at}: expected type ${allowed.join('|')}, got ${value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value}`);
      return errors;
    }
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${at}: value ${JSON.stringify(value)} not in enum`);
  }
  if (Array.isArray(value) && schema.items) {
    for (let i = 0; i < value.length; i++) {
      errors.push(...validateSchema(value[i], schema.items, `${at}[${i}]`));
    }
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const props = schema.properties || {};
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(value, key) || value[key] === undefined) {
          errors.push(`${at}: missing required property "${key}"`);
        }
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.prototype.hasOwnProperty.call(props, key)) {
          errors.push(`${at}: unexpected additional property "${key}"`);
        }
      }
    }
    for (const [key, propSchema] of Object.entries(props)) {
      if (Object.prototype.hasOwnProperty.call(value, key) && value[key] !== undefined) {
        errors.push(...validateSchema(value[key], propSchema, `${at}.${key}`));
      }
    }
  }
  return errors;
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

test('structuredContent matches outputSchema for every structured tool and excludes account emails', async () => {
  const sb = await createSandbox();
  fs.writeFileSync(path.join(sb.accountsDir, 'accounts.json'), JSON.stringify({
    accounts: [],
    systemStatus: {
      claude: {
        state: 'signed-in',
        detail: 'Signed in as alice.secret@example.com',
        email: 'alice.secret@example.com',
        plan: 'pro',
        checkedAt: new Date().toISOString(),
        warning: null
      }
    },
    systemLimits: {
      claude: {
        checkedAt: new Date().toISOString(),
        status: 'ok',
        detail: null,
        windows: [{ name: 'five_hour', label: '5-hour', usedPercent: 15, resetsAt: null }]
      }
    },
    systemBudgets: {},
    systemIdentities: {
      claude: { email: 'alice.secret@example.com', name: 'Alice' }
    }
  }, null, 2));

  const teamPlan = {
    summary: 'Single planned task',
    tasks: [
      {
        id: 't1',
        title: 'Inspect workspace',
        assignee: 'agy',
        role: 'code-reviewer',
        prompt: 'Inspect the workspace files',
        acceptance_criteria: ['ok'],
        verification_command: null,
        depends_on: []
      }
    ]
  };
  fs.writeFileSync(path.join(sb.teamsDir, 'alpha.json'), JSON.stringify({
    id: 'alpha',
    name: 'Alpha Team',
    description: 'Test team',
    leader: { account: 'agy', model: null, effort: 'low', instructions: '' },
    members: [{ account: 'agy', roles: ['code-reviewer'], notes: 'Reviewer' }],
    preset: null,
    workspace: sb.workspace,
    maxParallel: 1,
    review: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  }, null, 2));

  const mcp = spawnMcp(sb.env);
  try {
    const listRes = await mcp.request('tools/list', { _meta: modernMeta() });
    const schemaByName = new Map(listRes.result.tools.map((t) => [t.name, t.outputSchema]));

    const expectedStructuredTools = [
      'a2a_list_accounts',
      'a2a_get_task_status',
      'a2a_list_expert_agents',
      'a2a_list_teams',
      'a2a_get_team_run',
      'a2a_account_usage',
      'a2a_session_list',
      'a2a_dispatch_to_antigravity',
      'a2a_validate_delivery'
    ];
    for (const name of expectedStructuredTools) {
      assert.ok(schemaByName.get(name), `Missing outputSchema for ${name}`);
    }

    const checkStructured = (name, res) => {
      assert.strictEqual(res.error, undefined, `${name} returned RPC error`);
      assert.ok(res.result.structuredContent !== undefined, `${name} missing structuredContent`);
      const errs = validateSchema(res.result.structuredContent, schemaByName.get(name));
      assert.deepStrictEqual(errs, [], `${name} schema validation failed: ${errs.join('; ')}`);
    };

    const accRes = await mcp.request('tools/call', { name: 'a2a_list_accounts', arguments: {}, _meta: modernMeta() });
    checkStructured('a2a_list_accounts', accRes);
    assert.ok(!JSON.stringify(accRes.result.structuredContent).includes('alice.secret@example.com'));
    assert.ok(!JSON.stringify(accRes.result.structuredContent).includes('@example.com'));

    const usageRes = await mcp.request('tools/call', { name: 'a2a_account_usage', arguments: {}, _meta: modernMeta() });
    checkStructured('a2a_account_usage', usageRes);
    assert.ok(!JSON.stringify(usageRes.result.structuredContent).includes('alice.secret@example.com'));

    const agentsRes = await mcp.request('tools/call', { name: 'a2a_list_expert_agents', arguments: {}, _meta: modernMeta() });
    checkStructured('a2a_list_expert_agents', agentsRes);
    assert.ok(agentsRes.result.structuredContent.skills.length >= 10);

    const teamsRes = await mcp.request('tools/call', { name: 'a2a_list_teams', arguments: {}, _meta: modernMeta() });
    checkStructured('a2a_list_teams', teamsRes);
    assert.strictEqual(teamsRes.result.structuredContent.teams[0].id, 'alpha');

    const dispatchRes = await mcp.request('tools/call', {
      name: 'a2a_dispatch_to_antigravity',
      arguments: { role: 'api-engineer', task_description: 'check output schema', workspace_path: sb.workspace, mode: 'plan' },
      _meta: modernMeta()
    });
    checkStructured('a2a_dispatch_to_antigravity', dispatchRes);
    assert.strictEqual(dispatchRes.result.structuredContent.status, 'completed');
    assert.strictEqual(dispatchRes.result.structuredContent.provider, 'agy');
    assert.ok(dispatchRes.result.structuredContent.taskId.startsWith('a2a_'));

    const statusRes = await mcp.request('tools/call', {
      name: 'a2a_get_task_status',
      arguments: { task_id: dispatchRes.result.structuredContent.taskId },
      _meta: modernMeta()
    });
    checkStructured('a2a_get_task_status', statusRes);
    assert.strictEqual(statusRes.result.structuredContent.id, dispatchRes.result.structuredContent.taskId);

    const validateRes = await mcp.request('tools/call', {
      name: 'a2a_validate_delivery',
      arguments: { task_summary: 'done', acceptance_criteria: 'passes', workspace_path: sb.workspace },
      _meta: modernMeta()
    });
    checkStructured('a2a_validate_delivery', validateRes);

    fs.writeFileSync(
      path.join(sb.home, '.agy-replay'),
      JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '```json\n' + JSON.stringify(teamPlan) + '\n```', usage: { total_tokens: 12 } } }) + '\n'
    );
    const runTeamRes = await mcp.request('tools/call', {
      name: 'a2a_run_team',
      arguments: { team: 'alpha', goal: 'Plan inspect', workspace_path: sb.workspace, mode: 'plan' },
      _meta: modernMeta()
    });
    const runId = /Run: (run_\S+)/.exec(runTeamRes.result.content[0].text)[1];
    const teamRunRes = await mcp.request('tools/call', {
      name: 'a2a_get_team_run',
      arguments: { run_id: runId },
      _meta: modernMeta()
    });
    checkStructured('a2a_get_team_run', teamRunRes);
    assert.strictEqual(teamRunRes.result.structuredContent.id, runId);
    assert.strictEqual(teamRunRes.result.structuredContent.status, 'planned');

    assert.deepStrictEqual(mcp.invalidStdoutLines, []);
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
    assert.strictEqual(doneTask.result.structuredContent.status, blocking.result.structuredContent.status);
    assert.strictEqual(doneTask.result.structuredContent.output, blocking.result.structuredContent.output);
    assert.strictEqual(doneTask.result.structuredContent.account, blocking.result.structuredContent.account);
    assert.strictEqual(doneTask.result.structuredContent.provider, blocking.result.structuredContent.provider);
    assert.deepStrictEqual(doneTask.result.structuredContent.usage, blocking.result.structuredContent.usage);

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
