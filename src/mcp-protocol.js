const readline = require('readline');

const MODERN_VERSION = '2026-07-28';
const SUPPORTED_MODERN_VERSIONS = [MODERN_VERSION];
const SUPPORTED_LEGACY_VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'];
const DEFAULT_LEGACY_VERSION = '2025-11-25';

const META_PROTOCOL_VERSION = 'io.modelcontextprotocol/protocolVersion';
const META_CLIENT_CAPABILITIES = 'io.modelcontextprotocol/clientCapabilities';
const META_CLIENT_INFO = 'io.modelcontextprotocol/clientInfo';
const META_LOG_LEVEL = 'io.modelcontextprotocol/logLevel';
const META_SERVER_INFO = 'io.modelcontextprotocol/serverInfo';
const EXT_TASKS = 'io.modelcontextprotocol/tasks';

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
const MISSING_REQUIRED_CLIENT_CAPABILITY = -32021;
const UNSUPPORTED_PROTOCOL_VERSION = -32022;

const MODERN_ONLY_METHODS = new Set(['server/discover', 'tasks/get', 'tasks/cancel', 'tasks/update']);
const TASK_ACTIONS = { 'tasks/get': 'get', 'tasks/cancel': 'cancel', 'tasks/update': 'update' };

class RpcError extends Error {
  constructor(code, message, data) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidRequestId(value) {
  return typeof value === 'string' || (typeof value === 'number' && Number.isInteger(value));
}

function isValidProgressToken(value) {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
}

function idKey(id) {
  return `${typeof id}:${id}`;
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function hasModernMetaKey(meta) {
  if (!isPlainObject(meta)) return false;
  return Object.keys(meta).some((key) => key.startsWith('io.modelcontextprotocol/'));
}

function hasTasksExtension(clientCapabilities) {
  if (!isPlainObject(clientCapabilities)) return false;
  const extensions = clientCapabilities.extensions;
  if (!isPlainObject(extensions)) return false;
  return isPlainObject(extensions[EXT_TASKS]);
}

function negotiateLegacyVersion(requested) {
  if (typeof requested === 'string' && SUPPORTED_LEGACY_VERSIONS.includes(requested)) {
    return requested;
  }
  return DEFAULT_LEGACY_VERSION;
}

function buildErrorObject(code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return err;
}

function createMcpProtocol(options) {
  const {
    serverInfo,
    instructions = '',
    tools = [],
    callTool,
    tasks = null,
    discoverTtlMs = 3600000,
    discoverCacheScope = 'private',
    toolsTtlMs = 300000,
    toolsCacheScope = 'private',
    onClose = null,
    write
  } = options;

  const toolMap = new Map();
  for (const tool of tools) {
    toolMap.set(tool.name, tool);
  }

  let closed = false;
  let legacyVersion = null;
  const inFlight = new Map();
  const closeController = new AbortController();

  function sendRaw(message) {
    if (closed) return;
    write(JSON.stringify(message) + '\n');
  }

  function sendResult(id, result) {
    sendRaw({ jsonrpc: '2.0', id, result });
  }

  function sendError(id, code, message, data) {
    const msg = { jsonrpc: '2.0', error: buildErrorObject(code, message, data) };
    if (id !== undefined) msg.id = id;
    sendRaw(msg);
  }

  function sendNotification(method, params) {
    const msg = { jsonrpc: '2.0', method };
    if (params !== undefined) msg.params = params;
    sendRaw(msg);
  }

  function decorateModernResult(result, defaultResultType = 'complete') {
    const base = isPlainObject(result) ? { ...result } : {};
    if (typeof base.resultType !== 'string' || !base.resultType) {
      base.resultType = defaultResultType;
    }
    const existingMeta = isPlainObject(base._meta) ? { ...base._meta } : {};
    existingMeta[META_SERVER_INFO] = { ...serverInfo };
    base._meta = existingMeta;
    return base;
  }

  function buildDiscoverResult() {
    const capabilities = { tools: {} };
    if (tasks) {
      capabilities.extensions = { [EXT_TASKS]: {} };
    }
    const result = {
      resultType: 'complete',
      supportedVersions: [...SUPPORTED_MODERN_VERSIONS],
      capabilities,
      ttlMs: discoverTtlMs,
      cacheScope: discoverCacheScope
    };
    if (instructions) result.instructions = instructions;
    return decorateModernResult(result, 'complete');
  }

  function buildInitializeResult(requestedVersion) {
    legacyVersion = negotiateLegacyVersion(requestedVersion);
    const result = {
      protocolVersion: legacyVersion,
      capabilities: { tools: {} },
      serverInfo: { ...serverInfo }
    };
    if (instructions) result.instructions = instructions;
    return result;
  }

  function extractProgressToken(params) {
    if (!isPlainObject(params) || !isPlainObject(params._meta)) return { valid: true, token: undefined };
    if (!hasOwn(params._meta, 'progressToken') || params._meta.progressToken === undefined) {
      return { valid: true, token: undefined };
    }
    if (!isValidProgressToken(params._meta.progressToken)) {
      return { valid: false, token: undefined };
    }
    return { valid: true, token: params._meta.progressToken };
  }

  function parseModernMeta(params) {
    if (!isPlainObject(params) || !isPlainObject(params._meta)) {
      throw new RpcError(INVALID_PARAMS, 'Missing required _meta fields');
    }
    const meta = params._meta;
    if (!hasOwn(meta, META_PROTOCOL_VERSION) || typeof meta[META_PROTOCOL_VERSION] !== 'string' || !meta[META_PROTOCOL_VERSION].trim()) {
      throw new RpcError(INVALID_PARAMS, `Missing or invalid _meta["${META_PROTOCOL_VERSION}"]`);
    }
    const requestedVersion = meta[META_PROTOCOL_VERSION];
    if (!SUPPORTED_MODERN_VERSIONS.includes(requestedVersion)) {
      throw new RpcError(UNSUPPORTED_PROTOCOL_VERSION, 'Unsupported protocol version', {
        supported: [...SUPPORTED_MODERN_VERSIONS],
        requested: requestedVersion
      });
    }
    if (!hasOwn(meta, META_CLIENT_CAPABILITIES) || !isPlainObject(meta[META_CLIENT_CAPABILITIES])) {
      throw new RpcError(INVALID_PARAMS, `Missing or invalid _meta["${META_CLIENT_CAPABILITIES}"]`);
    }
    if (hasOwn(meta, META_CLIENT_INFO) && meta[META_CLIENT_INFO] !== undefined) {
      if (!isPlainObject(meta[META_CLIENT_INFO]) || typeof meta[META_CLIENT_INFO].name !== 'string' || typeof meta[META_CLIENT_INFO].version !== 'string') {
        throw new RpcError(INVALID_PARAMS, `Invalid _meta["${META_CLIENT_INFO}"]`);
      }
    }
    if (hasOwn(meta, META_LOG_LEVEL) && meta[META_LOG_LEVEL] !== undefined && typeof meta[META_LOG_LEVEL] !== 'string') {
      throw new RpcError(INVALID_PARAMS, `Invalid _meta["${META_LOG_LEVEL}"]`);
    }
    const progress = extractProgressToken(params);
    if (!progress.valid) {
      throw new RpcError(INVALID_PARAMS, 'Invalid _meta.progressToken');
    }
    return {
      protocolVersion: requestedVersion,
      clientCapabilities: meta[META_CLIENT_CAPABILITIES],
      clientInfo: meta[META_CLIENT_INFO] || null,
      progressToken: progress.token
    };
  }

  function handleCancelledNotification(params) {
    if (!isPlainObject(params)) return;
    const reqId = params.requestId;
    if (!isValidRequestId(reqId)) return;
    const key = idKey(reqId);
    const entry = inFlight.get(key);
    if (!entry || entry.cancelled) return;
    entry.cancelled = true;
    inFlight.delete(key);
    entry.controller.abort(typeof params.reason === 'string' ? params.reason : 'Cancelled');
  }

  function createContext(entry, era, protocolVersion, clientCapabilities, progressToken) {
    let lastProgress = -Infinity;
    return {
      era,
      protocolVersion,
      clientCapabilities,
      supportsTasks: era === 'modern' && Boolean(tasks) && hasTasksExtension(clientCapabilities),
      progressToken,
      signal: entry.controller.signal,
      closeSignal: closeController.signal,
      isCancelled: () => entry.cancelled || entry.controller.signal.aborted,
      isClosed: () => closed,
      sendProgress: (progress, total, message) => {
        if (progressToken === undefined) return false;
        if (entry.cancelled || entry.finished || closed || entry.controller.signal.aborted) return false;
        const value = Number(progress);
        if (!Number.isFinite(value) || value <= lastProgress) return false;
        lastProgress = value;
        const noteParams = { progressToken, progress: value };
        if (total !== undefined && total !== null && Number.isFinite(Number(total))) {
          noteParams.total = Number(total);
        }
        if (typeof message === 'string' && message.length > 0) {
          noteParams.message = message;
        }
        sendNotification('notifications/progress', noteParams);
        return true;
      }
    };
  }

  function settle(outcome, finalize) {
    return outcome && typeof outcome.then === 'function' ? outcome.then(finalize) : finalize(outcome);
  }

  function refuseCursor(params) {
    if (params.cursor !== undefined) throw new RpcError(INVALID_PARAMS, 'Invalid cursor');
  }

  function checkToolCall({ name, arguments: args }) {
    if (typeof name !== 'string' || !name) throw new RpcError(INVALID_PARAMS, 'Missing or invalid tool name');
    if (args !== undefined && !isPlainObject(args)) throw new RpcError(INVALID_PARAMS, 'Tool arguments must be an object');
    if (!toolMap.has(name)) throw new RpcError(INVALID_PARAMS, `Unknown tool: ${name}`);
  }

  function executeModern(method, params, metaInfo, entry) {
    if (method === 'server/discover') return buildDiscoverResult();
    if (method === 'tools/list') {
      refuseCursor(params);
      return decorateModernResult({ tools, ttlMs: toolsTtlMs, cacheScope: toolsCacheScope });
    }
    if (method === 'tools/call') {
      checkToolCall(params);
      const ctx = createContext(entry, 'modern', metaInfo.protocolVersion, metaInfo.clientCapabilities, metaInfo.progressToken);
      return settle(callTool(params.name, params.arguments || {}, ctx), (result) => {
        if (result && result.resultType === 'task' && !ctx.supportsTasks) throw new RpcError(INTERNAL_ERROR, 'Cannot return task without client tasks capability');
        return decorateModernResult(result);
      });
    }
    if (tasks && TASK_ACTIONS[method]) {
      if (typeof params.taskId !== 'string' || !params.taskId) throw new RpcError(INVALID_PARAMS, 'Missing or invalid taskId');
      if (method === 'tasks/update' && !isPlainObject(params.inputResponses)) throw new RpcError(INVALID_PARAMS, 'Missing or invalid inputResponses');
      return settle(tasks[TASK_ACTIONS[method]](params.taskId, params.inputResponses), (result) => decorateModernResult(result));
    }
    throw new RpcError(METHOD_NOT_FOUND, `Method not found: ${method}`);
  }

  function executeLegacy(method, params, entry) {
    if (method === 'initialize') return buildInitializeResult(params.protocolVersion);
    if (method === 'ping') return {};
    if (method === 'tools/list') {
      refuseCursor(params);
      return { tools };
    }
    if (method === 'tools/call') {
      checkToolCall(params);
      const progress = extractProgressToken(params);
      if (!progress.valid) throw new RpcError(INVALID_PARAMS, 'Invalid _meta.progressToken');
      const ctx = createContext(entry, 'legacy', legacyVersion || DEFAULT_LEGACY_VERSION, {}, progress.token);
      return settle(callTool(params.name, params.arguments || {}, ctx), (result) => {
        if (result && result.resultType === 'task') throw new RpcError(INTERNAL_ERROR, 'Cannot return task to legacy client');
        return result || {};
      });
    }
    throw new RpcError(METHOD_NOT_FOUND, `Method not found: ${method}`);
  }

  function handleMessage(rawMessage) {
    if (closed) return;
    if (Array.isArray(rawMessage) || !isPlainObject(rawMessage)) {
      sendError(null, INVALID_REQUEST, Array.isArray(rawMessage) ? 'Invalid Request: batch requests are not supported' : 'Invalid Request');
      return;
    }

    const hasId = hasOwn(rawMessage, 'id');
    const validId = hasId && isValidRequestId(rawMessage.id);

    if (hasId && !validId) {
      sendError(null, INVALID_REQUEST, 'Invalid Request: id must be a string or integer');
      return;
    }

    if (rawMessage.jsonrpc !== '2.0' || typeof rawMessage.method !== 'string' || !rawMessage.method.trim()) {
      sendError(hasId ? rawMessage.id : null, INVALID_REQUEST, 'Invalid Request');
      return;
    }

    if (rawMessage.params !== undefined && !isPlainObject(rawMessage.params)) {
      if (hasId) {
        sendError(rawMessage.id, INVALID_REQUEST, 'Invalid Request: params must be an object');
      }
      return;
    }

    const method = rawMessage.method;
    const params = rawMessage.params || {};

    if (!hasId) {
      if (method === 'notifications/cancelled') {
        handleCancelledNotification(params);
      }
      return;
    }

    const id = rawMessage.id;
    const key = idKey(id);
    if (inFlight.has(key)) {
      sendError(id, INVALID_REQUEST, 'Duplicate in-flight request id');
      return;
    }

    const meta = isPlainObject(params._meta) ? params._meta : null;
    const isModern = hasModernMetaKey(meta) || MODERN_ONLY_METHODS.has(method);

    let metaInfo = null;
    if (isModern) {
      try {
        metaInfo = parseModernMeta(params);
      } catch (err) {
        sendError(id, err.code, err.message, err.data);
        return;
      }
    }

    const entry = { id, controller: new AbortController(), cancelled: false, finished: false };
    inFlight.set(key, entry);

    const finishSuccess = (result) => {
      entry.finished = true;
      inFlight.delete(key);
      if (entry.cancelled || closed) return;
      sendResult(id, result);
    };

    const finishError = (err) => {
      entry.finished = true;
      inFlight.delete(key);
      if (entry.cancelled || closed) return;
      sendError(id, err instanceof RpcError ? err.code : INTERNAL_ERROR, err.message, err.data);
    };

    try {
      const outcome = isModern ? executeModern(method, params, metaInfo, entry) : executeLegacy(method, params, entry);
      if (outcome && typeof outcome.then === 'function') {
        outcome.then(finishSuccess, finishError);
      } else {
        finishSuccess(outcome);
      }
    } catch (err) {
      finishError(err);
    }
  }

  function handleLine(line) {
    if (closed) return;
    const trimmed = String(line || '').trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      sendError(null, PARSE_ERROR, 'Parse error');
      return;
    }
    handleMessage(parsed);
  }

  function close() {
    if (closed) return;
    closed = true;
    closeController.abort('Connection closed');
    inFlight.clear();
    if (typeof onClose === 'function') {
      onClose();
    }
  }

  function attachStdio(input) {
    const rl = readline.createInterface({
      input,
      terminal: false,
      crlfDelay: Infinity
    });
    rl.on('line', handleLine);
    rl.on('close', close);
    return rl;
  }

  return {
    handleLine,
    handleMessage,
    attachStdio,
    close,
    isClosed: () => closed,
    inFlightCount: () => inFlight.size
  };
}

module.exports = {
  MODERN_VERSION,
  SUPPORTED_MODERN_VERSIONS,
  SUPPORTED_LEGACY_VERSIONS,
  DEFAULT_LEGACY_VERSION,
  META_PROTOCOL_VERSION,
  META_CLIENT_CAPABILITIES,
  META_CLIENT_INFO,
  META_LOG_LEVEL,
  META_SERVER_INFO,
  EXT_TASKS,
  PARSE_ERROR,
  INVALID_REQUEST,
  METHOD_NOT_FOUND,
  INVALID_PARAMS,
  INTERNAL_ERROR,
  MISSING_REQUIRED_CLIENT_CAPABILITY,
  UNSUPPORTED_PROTOCOL_VERSION,
  RpcError,
  createMcpProtocol
};
