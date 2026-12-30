import { AxiosError, AxiosHeaders, type AxiosAdapter, type AxiosResponse } from "axios";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMiniAppApi, generateClientId } from "../api/calls";
import { MiniAppApiClient, normalizeError, SESSION_EXPIRED_MESSAGE } from "../api/client";
import {
  ApiError,
  CircuitBreaker,
  ConcurrencyLimiter,
  computeBackoffMs,
  parseRetryAfterMs,
  sleepWithSignal,
} from "../api/resilience";
import type { Approval } from "../types";

function makeResponse<T>(
  config: Parameters<AxiosAdapter>[0],
  status: number,
  data: T,
  headers: Record<string, string> = {},
): AxiosResponse<T> {
  return {
    status,
    statusText: String(status),
    headers: AxiosHeaders.from(headers),
    config,
    data,
  };
}

function makeHttpError(
  config: Parameters<AxiosAdapter>[0],
  status: number,
  data: unknown,
  headers: Record<string, string> = {},
): AxiosError {
  return new AxiosError(
    `Request failed with status code ${status}`,
    "ERR_BAD_RESPONSE",
    config,
    undefined,
    makeResponse(config, status, data, headers),
  );
}

function makeNetworkError(config: Parameters<AxiosAdapter>[0], code = "ERR_NETWORK"): AxiosError {
  return new AxiosError("Network Error", code, config);
}

const sampleApproval: Approval = {
  id: "apr-1",
  kind: "start-task",
  state: "pending",
  risk: "normal",
  title: "Start engineer task",
  facts: [{ label: "Role", value: "Engineer" }],
  details: "Fix tests",
  source: "mini-app",
  requestedBy: "Alice",
  createdAt: "2026-12-30T10:00:00.000Z",
  expiresAt: "2026-12-30T10:15:00.000Z",
  decidedBy: null,
  decidedAt: null,
  result: null,
  error: null,
  fingerprint: "fp-1",
};

describe("resilience primitives", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("computes exponential backoff capped at 30s with up to 25% jitter", () => {
    expect(computeBackoffMs(0, () => 0)).toBe(1000);
    expect(computeBackoffMs(0, () => 1)).toBe(1250);
    expect(computeBackoffMs(1, () => 0)).toBe(2000);
    expect(computeBackoffMs(2, () => 0.5)).toBe(4500);
    expect(computeBackoffMs(6, () => 0)).toBe(30000);
    expect(computeBackoffMs(6, () => 1)).toBe(37500);
  });

  it("parses Retry-After in seconds and HTTP-date", () => {
    expect(parseRetryAfterMs(null)).toBeNull();
    expect(parseRetryAfterMs("")).toBeNull();
    expect(parseRetryAfterMs("5")).toBe(5000);
    expect(parseRetryAfterMs(2.5)).toBe(2500);
    expect(parseRetryAfterMs(-1)).toBeNull();
    expect(parseRetryAfterMs("not-a-date")).toBeNull();
    const base = Date.parse("2026-12-30T10:00:00.000Z");
    expect(parseRetryAfterMs("Wed, 30 Dec 2026 10:00:12 GMT", base)).toBe(12000);
    expect(parseRetryAfterMs("Wed, 30 Dec 2026 09:59:50 GMT", base)).toBe(0);
  });

  it("aborts sleepWithSignal cleanly", async () => {
    const controller = new AbortController();
    const promise = sleepWithSignal(5000, controller.signal);
    controller.abort();
    await expect(promise).rejects.toMatchObject({ code: "cancelled" });

    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    await expect(sleepWithSignal(100, alreadyAborted.signal)).rejects.toMatchObject({
      code: "cancelled",
    });
  });

  it("enforces max 4 concurrent requests in FIFO order and handles queued aborts", async () => {
    const limiter = new ConcurrencyLimiter(4);
    let active = 0;
    let maxActive = 0;
    const order: number[] = [];
    const resolvers: (() => void)[] = [];

    const makeTask = (id: number, signal?: AbortSignal) =>
      limiter.run(async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        order.push(id);
        await new Promise<void>((resolve) => {
          resolvers.push(resolve);
        });
        active -= 1;
        return id;
      }, signal);

    const p1 = makeTask(1);
    const p2 = makeTask(2);
    const p3 = makeTask(3);
    const p4 = makeTask(4);
    const p5 = makeTask(5);
    const cancelCtrl = new AbortController();
    const p6 = makeTask(6, cancelCtrl.signal);
    const p7 = makeTask(7);

    expect(limiter.activeCount).toBe(4);
    expect(limiter.waitingCount).toBe(3);

    cancelCtrl.abort();
    await expect(p6).rejects.toMatchObject({ code: "cancelled" });
    expect(limiter.waitingCount).toBe(2);

    while (resolvers.length > 0 || limiter.activeCount > 0) {
      const next = resolvers.shift();
      if (next) next();
      await Promise.resolve();
      await Promise.resolve();
    }

    const results = await Promise.all([p1, p2, p3, p4, p5, p7]);
    expect(results).toEqual([1, 2, 3, 4, 5, 7]);
    expect(maxActive).toBe(4);
    expect(order).toEqual([1, 2, 3, 4, 5, 7]);
  });

  it("opens circuit breaker after 5 failures, rejects while open, and recovers after 30s", () => {
    let now = 100_000;
    const breaker = new CircuitBreaker({ failureThreshold: 5, cooldownMs: 30_000, now: () => now });
    const events: string[] = [];
    const unsub = breaker.subscribe((s) => events.push(s.status));

    for (let i = 0; i < 4; i += 1) {
      breaker.recordFailure();
      expect(breaker.getSnapshot().status).toBe("closed");
    }
    breaker.recordFailure();
    expect(breaker.getSnapshot().status).toBe("open");
    expect(breaker.getRemainingSeconds()).toBe(30);
    expect(() => breaker.beforeRequest()).toThrowError(ApiError);

    now += 10_000;
    expect(breaker.getRemainingSeconds()).toBe(20);
    expect(() => breaker.beforeRequest()).toThrowError(/20 s/);

    now += 20_000;
    expect(() => breaker.beforeRequest()).not.toThrow();
    expect(breaker.getSnapshot().status).toBe("half-open");
    expect(() => breaker.beforeRequest()).toThrowError(ApiError);

    breaker.recordFailure();
    expect(breaker.getSnapshot().status).toBe("open");

    breaker.tryNow();
    expect(breaker.getSnapshot().status).toBe("half-open");
    expect(() => breaker.beforeRequest()).not.toThrow();
    breaker.recordSuccess();
    expect(breaker.getSnapshot().status).toBe("closed");
    breaker.reset();
    unsub();
    expect(events).toContain("open");
    expect(events).toContain("half-open");
    expect(events).toContain("closed");
  });
});

describe("MiniAppApiClient and calls", () => {
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("shares a single re-sign-in across parallel 401 session-expired responses and never touches storage", async () => {
    const lsSpy = vi.spyOn(Storage.prototype, "setItem");
    const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    let signInCount = 0;
    let callsWithNewToken = 0;

    const adapter: AxiosAdapter = async (config) => {
      if (config.url === "/api/session") {
        signInCount += 1;
        await Promise.resolve();
        return makeResponse(config, 201, {
          token: `secret-token-${signInCount}`,
          expiresAt: "2026-12-30T12:00:00.000Z",
          user: { id: 42, name: "Alice" },
        });
      }
      const auth = AxiosHeaders.from(config.headers).get("Authorization");
      if (auth === "Bearer secret-token-1") {
        throw makeHttpError(config, 401, { error: "Expired", code: "session-expired" });
      }
      if (auth === "Bearer secret-token-2") {
        callsWithNewToken += 1;
        return makeResponse(config, 200, { ok: true });
      }
      throw makeHttpError(config, 401, { error: "Missing", code: "session-expired" });
    };

    const client = new MiniAppApiClient({ adapter, getInitData: () => "tg-init-data" });
    await client.signIn();
    expect(signInCount).toBe(1);

    const results = await Promise.all([
      client.request({ method: "GET", url: "/api/options", retryMode: "get" }),
      client.request({ method: "GET", url: "/api/tasks/1", retryMode: "get" }),
      client.request({ method: "GET", url: "/api/tasks/2", retryMode: "get" }),
    ]);

    expect(results).toHaveLength(3);
    expect(signInCount).toBe(2);
    expect(callsWithNewToken).toBe(3);
    expect(lsSpy).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(consoleSpy).not.toHaveBeenCalled();
  });

  it("notifies expired listeners when re-sign-in fails or second 401 occurs", async () => {
    let sessionAttempts = 0;
    const adapter: AxiosAdapter = async (config) => {
      if (config.url === "/api/session") {
        sessionAttempts += 1;
        if (sessionAttempts === 1) {
          return makeResponse(config, 201, {
            token: "tok-1",
            expiresAt: "2026-12-30T12:00:00.000Z",
            user: { id: 1, name: "Bob" },
          });
        }
        throw makeHttpError(config, 401, { error: "Old initData", code: "session-expired" });
      }
      throw makeHttpError(config, 401, { error: "Expired", code: "session-expired" });
    };

    const client = new MiniAppApiClient({ adapter, getInitData: () => "init" });
    const expiredSpy = vi.fn();
    client.onSessionExpired(expiredSpy);
    await client.signIn();

    await expect(
      client.request({ method: "GET", url: "/api/options", retryMode: "get" }),
    ).rejects.toMatchObject({
      code: "session-expired",
      message: SESSION_EXPIRED_MESSAGE,
    });
    expect(expiredSpy).toHaveBeenCalledTimes(1);
    expect(client.hasToken()).toBe(false);
  });

  it("retries GET up to 4 tries with Retry-After taking precedence over backoff", async () => {
    vi.useFakeTimers();
    let attempts = 0;
    const timestamps: number[] = [];

    const adapter: AxiosAdapter = async (config) => {
      attempts += 1;
      timestamps.push(Date.now());
      if (attempts === 1) {
        throw makeHttpError(config, 429, { error: "Slow down", code: "too-many" }, { "Retry-After": "4" });
      }
      if (attempts === 2) {
        throw makeHttpError(config, 503, { error: "Busy", code: "busy" });
      }
      if (attempts === 3) {
        throw makeNetworkError(config);
      }
      return makeResponse(config, 200, {
        roles: [],
        accounts: [],
        teams: [],
        workspaces: [],
        modes: [],
        efforts: [],
      });
    };

    const client = new MiniAppApiClient({
      adapter,
      random: () => 0,
      now: () => Date.now(),
    });
    const api = createMiniAppApi(client);

    const promise = api.fetchOptions();
    await vi.advanceTimersByTimeAsync(4000);
    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(4000);
    const opts = await promise;

    expect(opts.roles).toEqual([]);
    expect(attempts).toBe(4);
    expect(timestamps[1] - timestamps[0]).toBe(4000);
    expect(timestamps[2] - timestamps[1]).toBe(2000);
    expect(timestamps[3] - timestamps[2]).toBe(4000);
  });

  it("retries POST /api/requests up to 4 times with the exact same clientId", async () => {
    vi.useFakeTimers();
    const seenClientIds: string[] = [];

    const adapter: AxiosAdapter = async (config) => {
      const body = typeof config.data === "string" ? JSON.parse(config.data) : config.data;
      seenClientIds.push(body.clientId);
      if (seenClientIds.length < 3) {
        throw makeHttpError(config, 503, { error: "Busy", code: "busy" });
      }
      return makeResponse(config, 201, { approval: sampleApproval });
    };

    const client = new MiniAppApiClient({ adapter, random: () => 0 });
    const api = createMiniAppApi(client);

    const promise = api.createRequest({
      kind: "cancel-task",
      params: { taskId: "task-1" },
    });
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(2000);
    const approval = await promise;

    expect(approval.id).toBe("apr-1");
    expect(seenClientIds).toHaveLength(3);
    expect(new Set(seenClientIds).size).toBe(1);
    expect(seenClientIds[0]).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it("retries POST decision ONLY on network errors, never on 503, and carries approval on 409", async () => {
    vi.useFakeTimers();
    let networkAttempts = 0;

    const netAdapter: AxiosAdapter = async (config) => {
      networkAttempts += 1;
      if (networkAttempts < 3) {
        throw makeNetworkError(config);
      }
      return makeResponse(config, 200, { approval: { ...sampleApproval, state: "done" } });
    };

    const netClient = new MiniAppApiClient({ adapter: netAdapter, random: () => 0 });
    const netApi = createMiniAppApi(netClient);
    const decPromise = netApi.decideApproval("apr-1", "approve", "fp-1");
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(2000);
    const dec = await decPromise;
    expect(dec.state).toBe("done");
    expect(networkAttempts).toBe(3);

    let status503Attempts = 0;
    const statusAdapter: AxiosAdapter = async (config) => {
      status503Attempts += 1;
      throw makeHttpError(config, 503, { error: "Busy", code: "busy" });
    };
    const statusClient = new MiniAppApiClient({ adapter: statusAdapter, random: () => 0 });
    const statusApi = createMiniAppApi(statusClient);
    await expect(statusApi.decideApproval("apr-1", "approve", "fp-1")).rejects.toMatchObject({
      status: 503,
      code: "busy",
    });
    expect(status503Attempts).toBe(1);

    const updatedCard: Approval = { ...sampleApproval, fingerprint: "fp-2", title: "Updated card" };
    const conflictAdapter: AxiosAdapter = async (config) => {
      throw makeHttpError(config, 409, {
        error: "Changed",
        code: "changed",
        approval: updatedCard,
      });
    };
    const conflictClient = new MiniAppApiClient({ adapter: conflictAdapter });
    const conflictApi = createMiniAppApi(conflictClient);
    await expect(conflictApi.decideApproval("apr-1", "approve", "fp-1")).rejects.toMatchObject({
      status: 409,
      code: "changed",
      approval: updatedCard,
    });
  });

  it("never retries other writes (unlock, lock, signOut)", async () => {
    let attempts = 0;
    const adapter: AxiosAdapter = async (config) => {
      attempts += 1;
      throw makeNetworkError(config);
    };
    const client = new MiniAppApiClient({ adapter, failureThreshold: 20 });
    const api = createMiniAppApi(client);

    await expect(api.unlockTerminals("123456")).rejects.toBeInstanceOf(ApiError);
    await expect(api.lockTerminals()).rejects.toBeInstanceOf(ApiError);
    await expect(api.signOut()).rejects.toBeInstanceOf(ApiError);
    expect(attempts).toBe(3);
  });

  it("sends a message again after a lost answer with the same id, but not after a refusal", async () => {
    vi.useFakeTimers();
    const sent: { text: string; clientId: string }[] = [];
    let refuse = false;
    const adapter: AxiosAdapter = async (config) => {
      sent.push(JSON.parse(String(config.data)));
      if (refuse) throw makeHttpError(config, 400, { error: "Too long.", code: "invalid" });
      if (sent.length === 1) throw makeNetworkError(config);
      return makeResponse(config, 202, { delivered: true });
    };
    const api = createMiniAppApi(new MiniAppApiClient({ adapter }));
    const answer = api.sendMessage("Hello");
    await vi.advanceTimersByTimeAsync(2000);
    await expect(answer).resolves.toEqual({ delivered: true });
    expect(sent).toHaveLength(2);
    expect(sent[0].clientId).toMatch(/^[\w-]{8,64}$/);
    expect(sent[1]).toEqual(sent[0]);

    refuse = true;
    await expect(api.sendMessage("Again", "my-own-id")).rejects.toMatchObject({ message: "Too long." });
    expect(sent.slice(2)).toEqual([{ text: "Again", clientId: "my-own-id" }]);
  });

  it("asks for the state without waiting after an outage, and a cancelled try does not block the next one", async () => {
    let now = 0;
    let online = false;
    const urls: string[] = [];
    const adapter: AxiosAdapter = (config) => {
      urls.push(String(config.url));
      if (!online) return Promise.reject(makeNetworkError(config));
      if (urls.length === 6) {
        return new Promise((_, reject) => {
          config.signal?.addEventListener?.("abort", () => reject(new AxiosError("canceled", "ERR_CANCELED", config)));
        });
      }
      return Promise.resolve(makeResponse(config, 200, { revision: "r2" }));
    };
    const client = new MiniAppApiClient({ adapter, now: () => now });
    const api = createMiniAppApi(client);
    for (let i = 0; i < 5; i += 1) await expect(api.fetchState("r1")).rejects.toMatchObject({ code: "network-error" });
    expect(urls.at(-1)).toBe("/api/state?after=r1");
    await expect(api.fetchState("r1")).rejects.toMatchObject({ code: "circuit-open" });

    now = 30_000;
    online = true;
    const controller = new AbortController();
    const hidden = api.fetchState("r1", controller.signal);
    await vi.waitFor(() => expect(urls).toHaveLength(6));
    expect(urls.at(-1)).toBe("/api/state");
    await expect(api.fetchOptions()).rejects.toMatchObject({ code: "circuit-open" });
    controller.abort();
    await expect(hidden).rejects.toMatchObject({ code: "cancelled" });

    await expect(api.fetchState("r1")).resolves.toMatchObject({ revision: "r2" });
    expect(client.breaker.getSnapshot().status).toBe("closed");
    await api.fetchState("r2");
    expect(urls.at(-1)).toBe("/api/state?after=r2");
  });

  it("opens breaker after 5 consecutive failures and recovers after 30s with fake timers", async () => {
    vi.useFakeTimers();
    let calls = 0;
    let shouldFail = true;

    const adapter: AxiosAdapter = async (config) => {
      calls += 1;
      if (shouldFail) {
        throw makeNetworkError(config);
      }
      return makeResponse(config, 200, { minutes: 5 });
    };

    const client = new MiniAppApiClient({
      adapter,
      now: () => Date.now(),
      failureThreshold: 5,
      cooldownMs: 30_000,
    });
    const api = createMiniAppApi(client);

    for (let i = 0; i < 5; i += 1) {
      await expect(api.unlockTerminals("111111")).rejects.toMatchObject({ code: "network-error" });
    }
    expect(calls).toBe(5);
    expect(client.breaker.getSnapshot().status).toBe("open");

    await expect(api.unlockTerminals("222222")).rejects.toMatchObject({ code: "circuit-open" });
    expect(calls).toBe(5);

    shouldFail = false;
    await vi.advanceTimersByTimeAsync(30_000);
    const res = await api.unlockTerminals("333333");
    expect(res.minutes).toBe(5);
    expect(calls).toBe(6);
    expect(client.breaker.getSnapshot().status).toBe("closed");
  });

  it("allows /api/state long-poll to bypass the 4-request concurrency limiter", async () => {
    const resolvers: (() => void)[] = [];
    let stateResolved = false;

    const adapter: AxiosAdapter = async (config) => {
      if (config.url === "/api/state") {
        stateResolved = true;
        return makeResponse(config, 204, undefined);
      }
      await new Promise<void>((resolve) => resolvers.push(resolve));
      return makeResponse(config, 200, { roles: [] });
    };

    const client = new MiniAppApiClient({ adapter, maxConcurrent: 4 });
    const api = createMiniAppApi(client);

    const p1 = api.fetchOptions();
    const p2 = api.fetchOptions();
    const p3 = api.fetchOptions();
    const p4 = api.fetchOptions();
    const p5 = api.fetchOptions();

    expect(client.limiter.activeCount).toBe(4);
    expect(client.limiter.waitingCount).toBe(1);

    const stateRes = await api.fetchState();
    expect(stateRes).toBeNull();
    expect(stateResolved).toBe(true);

    while (resolvers.length > 0 || client.limiter.activeCount > 0) {
      resolvers.shift()?.();
      await Promise.resolve();
      await Promise.resolve();
    }
    await Promise.all([p1, p2, p3, p4, p5]);
  });

  it("normalizes errors without leaking raw Axios messages and covers calls and status fallbacks", async () => {
    const axiosNet = new AxiosError("Axios internal raw message ECONNREFUSED", "ERR_NETWORK");
    const normalized = normalizeError(axiosNet);
    expect(normalized).toBeInstanceOf(ApiError);
    expect(normalized.message).not.toContain("Axios");
    expect(normalized.message).not.toContain("ECONNREFUSED");

    const axiosTimeout = new AxiosError("timeout of 15000ms exceeded", "ECONNABORTED");
    expect(normalizeError(axiosTimeout).code).toBe("timeout");

    const axiosCanceled = new AxiosError("canceled", "ERR_CANCELED");
    expect(normalizeError(axiosCanceled).code).toBe("cancelled");

    const unknownErr = normalizeError("weird");
    expect(unknownErr.code).toBe("unknown-error");

    const dummyCfg = { headers: AxiosHeaders.from({}) };
    for (const [status, expectedCode] of [
      [401, "session-expired"],
      [403, "not-allowed"],
      [404, "not-found"],
      [409, "conflict"],
      [423, "locked"],
      [429, "too-many"],
      [503, "busy"],
      [500, "server-error"],
      [400, "request-error"],
    ] as const) {
      const err = normalizeError(makeHttpError(dummyCfg, status, null));
      expect(err.code).toBe(expectedCode);
      expect(err.message.length).toBeGreaterThan(0);
    }

    expect(generateClientId()).toMatch(/^[0-9a-f-]{36}$/i);

    const adapter: AxiosAdapter = async (config) => {
      if (config.url === "/api/session" && config.method === "post") {
        return makeResponse(config, 201, {
          token: "tok-a",
          expiresAt: "2026-12-30T12:00:00.000Z",
          user: { id: 7, name: "Eve" },
        });
      }
      if (config.url === "/api/sessions/s1/screen") {
        return makeResponse(config, 200, {
          session: { id: "s1", name: "sh", kind: "shell", host: null, state: "idle", message: null },
          text: "$ ls",
        });
      }
      throw makeHttpError(config, 401, { error: "Still expired", code: "session-expired" });
    };

    const client = new MiniAppApiClient({ adapter, getInitData: () => "valid-init" });
    const api = createMiniAppApi(client);
    await api.signIn();
    expect(client.getUser()?.name).toBe("Eve");
    const scr = await api.fetchSessionScreen("s1");
    expect(scr?.text).toBe("$ ls");

    const expiredSpy = vi.fn();
    client.onSessionExpired(expiredSpy);
    await expect(api.fetchOptions()).rejects.toMatchObject({ code: "session-expired" });
    expect(expiredSpy).toHaveBeenCalledTimes(1);

    const noInitClient = new MiniAppApiClient({ adapter, getInitData: () => "" });
    await expect(noInitClient.signIn()).rejects.toMatchObject({ code: "session-expired" });
  });
});
