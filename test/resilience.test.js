const { test } = require('node:test');
const assert = require('node:assert');
const {
  BreakerOpenError,
  LimitError,
  backoffDelay,
  withRetry,
  createBreaker,
  createLimiter,
  isTransient
} = require('../src/resilience');

test('backoffDelay doubles from baseMs up to maxMs and adds up to jitter share', () => {
  assert.strictEqual(backoffDelay(1, { baseMs: 1000, maxMs: 10000, jitter: 0.25, random: () => 0 }), 1000);
  assert.strictEqual(backoffDelay(2, { baseMs: 1000, maxMs: 10000, jitter: 0.25, random: () => 0 }), 2000);
  assert.strictEqual(backoffDelay(3, { baseMs: 1000, maxMs: 10000, jitter: 0.25, random: () => 0 }), 4000);
  assert.strictEqual(backoffDelay(4, { baseMs: 1000, maxMs: 10000, jitter: 0.25, random: () => 0 }), 8000);
  assert.strictEqual(backoffDelay(5, { baseMs: 1000, maxMs: 10000, jitter: 0.25, random: () => 0 }), 10000);
  assert.strictEqual(backoffDelay(1, { baseMs: 1000, maxMs: 10000, jitter: 0.25, random: () => 1 }), 1250);
  assert.strictEqual(backoffDelay(5, { baseMs: 1000, maxMs: 10000, jitter: 0.25, random: () => 0.5 }), 11250);
});

test('withRetry retries, honors delayFor and shouldRetry, rethrows last error, and stops on abort', async () => {
  const sleeps = [];
  let calls = 0;
  const result = await withRetry(async (attempt) => {
    calls++;
    if (attempt < 3) {
      const err = new Error(`fail-${attempt}`);
      err.retryMs = attempt === 1 ? 42 : null;
      throw err;
    }
    return 'ok';
  }, {
    attempts: 4,
    baseMs: 100,
    maxMs: 1000,
    jitter: 0,
    delayFor: (err) => (typeof err.retryMs === 'number' ? err.retryMs : undefined),
    sleep: async (ms) => { sleeps.push(ms); }
  });
  assert.strictEqual(result, 'ok');
  assert.strictEqual(calls, 3);
  assert.deepStrictEqual(sleeps, [42, 200]);

  let nonRetryCalls = 0;
  await assert.rejects(
    () => withRetry(async () => {
      nonRetryCalls++;
      throw new Error('fatal');
    }, {
      attempts: 3,
      shouldRetry: () => false,
      sleep: async () => {}
    }),
    /fatal/
  );
  assert.strictEqual(nonRetryCalls, 1);

  let exhaustedCalls = 0;
  await assert.rejects(
    () => withRetry(async (attempt) => {
      exhaustedCalls++;
      throw new Error(`err-${attempt}`);
    }, {
      attempts: 3,
      baseMs: 10,
      maxMs: 50,
      sleep: async () => {}
    }),
    /err-3/
  );
  assert.strictEqual(exhaustedCalls, 3);

  const preAborted = new AbortController();
  preAborted.abort(new Error('already cancelled'));
  let preCalls = 0;
  await assert.rejects(
    () => withRetry(async () => {
      preCalls++;
      return 'never';
    }, { attempts: 3, signal: preAborted.signal }),
    /already cancelled/
  );
  assert.strictEqual(preCalls, 0);

  const midAbort = new AbortController();
  let midCalls = 0;
  const started = Date.now();
  const promise = withRetry(async () => {
    midCalls++;
    throw new Error('transient');
  }, {
    attempts: 5,
    baseMs: 60000,
    maxMs: 60000,
    signal: midAbort.signal
  });
  setTimeout(() => midAbort.abort(new Error('stop now')), 30);
  await assert.rejects(() => promise, /stop now/);
  assert.strictEqual(midCalls, 1);
  assert.ok(Date.now() - started < 1000);
});

test('createBreaker opens after threshold counted failures, half-opens with one probe, and closes or reopens', async () => {
  let clock = 1000;
  const breaker = createBreaker({ threshold: 3, cooldownMs: 5000, now: () => clock });
  assert.strictEqual(breaker.state(), 'closed');

  await assert.rejects(
    () => breaker.run(async () => { throw new Error('ignored'); }, { counts: () => false }),
    /ignored/
  );
  assert.strictEqual(breaker.state(), 'closed');

  for (let i = 0; i < 2; i++) {
    await assert.rejects(() => breaker.run(async () => { throw new Error('boom'); }), /boom/);
    assert.strictEqual(breaker.state(), 'closed');
  }

  await assert.rejects(() => breaker.run(async () => { throw new Error('boom-3'); }), /boom-3/);
  assert.strictEqual(breaker.state(), 'open');

  let calledWhileOpen = false;
  clock += 1200;
  await assert.rejects(
    () => breaker.run(async () => { calledWhileOpen = true; return 'x'; }),
    (err) => err instanceof BreakerOpenError && err.retryAfterMs === 3800
  );
  assert.strictEqual(calledWhileOpen, false);

  clock += 4000;
  assert.strictEqual(breaker.state(), 'half-open');

  let releaseProbe;
  const probe = breaker.run(() => new Promise((resolve, reject) => { releaseProbe = { resolve, reject }; }));
  let secondCalled = false;
  await assert.rejects(
    () => breaker.run(async () => { secondCalled = true; return 'nope'; }),
    (err) => err instanceof BreakerOpenError
  );
  assert.strictEqual(secondCalled, false);

  releaseProbe.reject(new Error('probe failed'));
  await assert.rejects(() => probe, /probe failed/);
  assert.strictEqual(breaker.state(), 'open');

  clock += 5000;
  assert.strictEqual(breaker.state(), 'half-open');
  const recovered = await breaker.run(async () => 'healthy');
  assert.strictEqual(recovered, 'healthy');
  assert.strictEqual(breaker.state(), 'closed');
});

test('createLimiter caps concurrency, preserves FIFO queue order, rejects overflow, and frees failed slots', async () => {
  const limiter = createLimiter({ maxInFlight: 2, maxQueue: 2 });
  const order = [];
  const gates = [];
  const makeTask = (label, shouldFail = false) => () => new Promise((resolve, reject) => {
    order.push(`start:${label}`);
    gates.push({
      label,
      finish: () => {
        order.push(`end:${label}`);
        if (shouldFail) reject(new Error(`fail:${label}`));
        else resolve(label);
      }
    });
  });

  const p1 = limiter.run(makeTask('a', true));
  const p2 = limiter.run(makeTask('b'));
  const p3 = limiter.run(makeTask('c'));
  const p4 = limiter.run(makeTask('d'));

  await assert.rejects(() => limiter.run(async () => 'overflow'), LimitError);

  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(order, ['start:a', 'start:b']);

  gates[0].finish();
  await assert.rejects(() => p1, /fail:a/);
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(order, ['start:a', 'start:b', 'end:a', 'start:c']);

  gates[1].finish();
  assert.strictEqual(await p2, 'b');
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(order, ['start:a', 'start:b', 'end:a', 'start:c', 'end:b', 'start:d']);

  gates[2].finish();
  gates[3].finish();
  assert.strictEqual(await p3, 'c');
  assert.strictEqual(await p4, 'd');
});

test('isTransient matches transient errors and rejects bare numbers inside unrelated text', () => {
  const positives = [
    'read ECONNRESET',
    'connect ECONNREFUSED 127.0.0.1:443',
    'request failed: ETIMEDOUT',
    'getaddrinfo EAI_AGAIN api.example.com',
    'getaddrinfo ENOTFOUND api.example.com',
    'write EPIPE',
    'socket hang up',
    'TypeError: fetch failed',
    'Network error while reading stream',
    'Stream disconnected unexpectedly',
    'Connection error while contacting upstream',
    'connection closed prematurely',
    'connection reset by peer',
    'HTTP 502',
    'HTTP/1.1 503',
    'status 504',
    'status code: 529',
    'API Error: 529',
    '503 Service Unavailable',
    '502 Bad Gateway',
    '504 Gateway Timeout',
    'Server is overloaded, please retry',
    'Service temporarily unavailable',
    'Model is currently at capacity'
  ];
  for (const sample of positives) {
    assert.strictEqual(isTransient(sample), true, `expected transient: ${sample}`);
  }

  const negatives = [
    '',
    null,
    undefined,
    '502 tests passed',
    'SyntaxError at line 503',
    'Processed 504 records',
    'Found 529 files in repo',
    'error on line 503 of app.js',
    'Simulated dev crash',
    'TypeError: Cannot read properties of undefined',
    'AssertionError: expected 503 to equal 200'
  ];
  for (const sample of negatives) {
    assert.strictEqual(isTransient(sample), false, `expected non-transient: ${sample}`);
  }
});
