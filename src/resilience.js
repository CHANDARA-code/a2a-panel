class BreakerOpenError extends Error {
  constructor(retryAfterMs) {
    super(`Circuit breaker is open (retry after ${Math.ceil(retryAfterMs)} ms)`);
    this.name = 'BreakerOpenError';
    this.code = 'BREAKER_OPEN';
    this.retryAfterMs = retryAfterMs;
  }
}

class LimitError extends Error {
  constructor(message = 'Concurrency limit exceeded') {
    super(message);
    this.name = 'LimitError';
    this.code = 'LIMIT_EXCEEDED';
  }
}

function abortError(signal) {
  if (signal && signal.reason instanceof Error) return signal.reason;
  const err = new Error('Operation aborted');
  err.name = 'AbortError';
  return err;
}

function defaultSleep(ms, signal) {
  if (signal && signal.aborted) return Promise.reject(abortError(signal));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal));
    };
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function backoffDelay(attempt, { baseMs = 1000, maxMs = 60000, jitter = 0.25, random = Math.random } = {}) {
  const n = Math.max(1, Number(attempt) || 1);
  const base = Math.max(0, Number(baseMs) || 0);
  const cap = maxMs === undefined || maxMs === null ? Infinity : Math.max(base, Number(maxMs) || 0);
  const exp = Math.min(cap, base * Math.pow(2, n - 1));
  const j = Math.max(0, Number(jitter) || 0);
  const r = Math.min(1, Math.max(0, Number(random()) || 0));
  return Math.round(exp + exp * j * r);
}

async function withRetry(fn, {
  attempts = 3,
  baseMs = 1000,
  maxMs = 60000,
  jitter = 0.25,
  random = Math.random,
  shouldRetry,
  delayFor,
  signal,
  sleep = defaultSleep
} = {}) {
  const maxAttempts = Math.max(1, Number(attempts) || 1);
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal && signal.aborted) throw abortError(signal);
    try {
      return await fn(attempt);
    } catch (err) {
      lastErr = err;
      if (signal && signal.aborted) throw abortError(signal);
      if (attempt >= maxAttempts) throw err;
      if (typeof shouldRetry === 'function' && !shouldRetry(err, attempt)) throw err;
      const customDelay = typeof delayFor === 'function' ? delayFor(err, attempt) : undefined;
      const delay = typeof customDelay === 'number' && Number.isFinite(customDelay) && customDelay >= 0
        ? customDelay
        : backoffDelay(attempt, { baseMs, maxMs, jitter, random });
      if (delay > 0) {
        await sleep(delay, signal);
      }
      if (signal && signal.aborted) throw abortError(signal);
    }
  }
  throw lastErr;
}

function createBreaker({ threshold = 5, cooldownMs = 30000, now = Date.now } = {}) {
  const limit = Math.max(1, Number(threshold) || 5);
  const cooldown = Math.max(0, Number(cooldownMs) || 0);
  let failures = 0;
  let openedAt = null;
  let halfOpenInFlight = false;

  function state() {
    if (openedAt === null) return 'closed';
    if (now() - openedAt >= cooldown) return 'half-open';
    return 'open';
  }

  async function run(fn, { counts } = {}) {
    const current = state();
    if (current === 'open') {
      const retryAfterMs = Math.max(0, cooldown - (now() - openedAt));
      throw new BreakerOpenError(retryAfterMs);
    }
    if (current === 'half-open') {
      if (halfOpenInFlight) {
        throw new BreakerOpenError(cooldown);
      }
      halfOpenInFlight = true;
    }
    try {
      const result = await fn();
      failures = 0;
      openedAt = null;
      halfOpenInFlight = false;
      return result;
    } catch (err) {
      const counted = typeof counts === 'function' ? Boolean(counts(err)) : true;
      if (current === 'half-open') {
        halfOpenInFlight = false;
        if (counted) {
          openedAt = now();
          failures = limit;
        } else {
          openedAt = null;
          failures = 0;
        }
      } else if (counted) {
        failures += 1;
        if (failures >= limit) {
          openedAt = now();
        }
      }
      throw err;
    }
  }

  return { run, state };
}

function createLimiter({ maxInFlight = 1, maxQueue = 0 } = {}) {
  const limit = Math.max(1, Number(maxInFlight) || 1);
  const queueCap = Math.max(0, Number(maxQueue) || 0);
  let inFlight = 0;
  const queue = [];

  function pump() {
    while (inFlight < limit && queue.length > 0) {
      const next = queue.shift();
      inFlight += 1;
      next();
    }
  }

  function run(fn) {
    const execute = () => Promise.resolve().then(fn).finally(() => {
      inFlight -= 1;
      pump();
    });
    if (inFlight < limit) {
      inFlight += 1;
      return execute();
    }
    if (queue.length >= queueCap) {
      return Promise.reject(new LimitError());
    }
    return new Promise((resolve, reject) => {
      queue.push(() => {
        execute().then(resolve, reject);
      });
    });
  }

  return { run };
}

const TRANSIENT_PATTERN = new RegExp([
  '\\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE)\\b',
  'socket hang up',
  'fetch failed',
  'network error',
  'stream disconnected',
  'connection\\s+(?:error|closed|reset|refused|timed\\s*out)',
  '\\b(?:http(?:/\\d(?:\\.\\d)?)?|status(?:\\s+code)?|api\\s+error|error\\s+code)\\s*[:=]?\\s*(?:502|503|504|529)\\b',
  '\\b(?:502\\s+bad\\s+gateway|503\\s+service\\s+unavailable|504\\s+gateway\\s+time[-\\s]?out|529\\s+(?:overloaded|too\\s+many|site\\s+is\\s+overloaded))\\b',
  '\\boverloaded\\b',
  'temporarily unavailable',
  '\\bat capacity\\b'
].join('|'), 'i');

function isTransient(text) {
  if (!text) return false;
  return TRANSIENT_PATTERN.test(String(text));
}

module.exports = {
  BreakerOpenError,
  LimitError,
  backoffDelay,
  withRetry,
  createBreaker,
  createLimiter,
  isTransient
};
