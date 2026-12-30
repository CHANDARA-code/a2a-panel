import { act, renderHook } from "@testing-library/react";
import { AxiosError, AxiosHeaders, type AxiosAdapter, type AxiosResponse } from "axios";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMiniAppApi } from "../api/calls";
import { MiniAppApiClient } from "../api/client";
import { useLiveState } from "../state/useLiveState";
import type { State } from "../types";

function makeState(revision: string): State {
  return {
    revision,
    usageStamp: "u-1",
    server: {
      version: "1.0.0",
      startedAt: "2026-12-30T09:00:00.000Z",
      running: 1,
      limit: 6,
    },
    permissions: {
      startWork: true,
      startWorkReason: null,
      terminals: "unlocked",
    },
    tasks: [],
    runs: [],
    sessions: [],
    approvals: [],
  };
}

function makeResponse<T>(
  config: Parameters<AxiosAdapter>[0],
  status: number,
  data: T,
): AxiosResponse<T> {
  return {
    status,
    statusText: String(status),
    headers: AxiosHeaders.from({}),
    config,
    data,
  };
}

describe("useLiveState", () => {
  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    delete (window as { Telegram?: unknown }).Telegram;
  });

  it("polls /api/state then /api/state?after=<revision> and aborts on unmount", async () => {
    vi.useFakeTimers();
    const urls: string[] = [];
    let abortedCount = 0;

    const adapter: AxiosAdapter = async (config) => {
      urls.push(config.url ?? "");
      if (urls.length === 1) {
        return makeResponse(config, 200, makeState("rev-1"));
      }
      if (urls.length === 2) {
        return makeResponse(config, 200, makeState("rev-2"));
      }
      return new Promise((_, reject) => {
        const signal = config.signal as AbortSignal | undefined;
        signal?.addEventListener("abort", () => {
          abortedCount += 1;
          reject(new AxiosError("canceled", "ERR_CANCELED", config));
        });
      });
    };

    const client = new MiniAppApiClient({ adapter });
    const api = createMiniAppApi(client);

    const { result, unmount } = renderHook(() =>
      useLiveState(client, api, { enabled: true }),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.state?.revision).toBe("rev-1");
    expect(urls).toEqual(["/api/state"]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(result.current.state?.revision).toBe("rev-2");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(result.current.connection).toBe("live");
    expect(urls).toEqual(["/api/state", "/api/state?after=rev-1", "/api/state?after=rev-2"]);

    unmount();
    expect(abortedCount).toBe(1);
  });

  it("stops polling when hidden or Telegram deactivated and resumes immediately when visible", async () => {
    vi.useFakeTimers();
    const handlers: Record<string, () => void> = {};
    (window as { Telegram?: unknown }).Telegram = {
      WebApp: {
        onEvent: (event: string, cb: () => void) => {
          handlers[event] = cb;
        },
        offEvent: (event: string) => {
          delete handlers[event];
        },
      },
    };

    const urls: string[] = [];
    let aborted = 0;
    const adapter: AxiosAdapter = async (config) => {
      urls.push(config.url ?? "");
      if (urls.length === 1) {
        return makeResponse(config, 200, makeState("r1"));
      }
      return new Promise((_, reject) => {
        const signal = config.signal as AbortSignal | undefined;
        signal?.addEventListener("abort", () => {
          aborted += 1;
          reject(new AxiosError("canceled", "ERR_CANCELED", config));
        });
      });
    };

    const client = new MiniAppApiClient({ adapter });
    const api = createMiniAppApi(client);
    const { unmount } = renderHook(() => useLiveState(client, api, { enabled: true }));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(urls).toEqual(["/api/state", "/api/state?after=r1"]);

    act(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(aborted).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(urls).toHaveLength(2);

    act(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(urls).toEqual(["/api/state", "/api/state?after=r1", "/api/state"]);

    act(() => {
      handlers.deactivated?.();
    });
    expect(aborted).toBe(2);

    act(() => {
      handlers.activated?.();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(urls).toHaveLength(4);

    unmount();
  });

  it("does not storm on immediate 204 or repeated errors, and recovers via tryNow", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    let calls = 0;
    let mode: "204" | "error" | "ok" = "204";
    let sentR2 = false;

    const adapter: AxiosAdapter = async (config) => {
      calls += 1;
      if (calls === 1) {
        return makeResponse(config, 200, makeState("r1"));
      }
      if (mode === "204") {
        return makeResponse(config, 204, undefined);
      }
      if (mode === "error") {
        throw new AxiosError("Network Error", "ERR_NETWORK", config);
      }
      if (!sentR2) {
        sentR2 = true;
        return makeResponse(config, 200, makeState("r2"));
      }
      return new Promise((_, reject) => {
        const signal = config.signal as AbortSignal | undefined;
        signal?.addEventListener("abort", () => {
          reject(new AxiosError("canceled", "ERR_CANCELED", config));
        });
      });
    };

    const client = new MiniAppApiClient({
      adapter,
      now: () => Date.now(),
      random: () => 0,
      failureThreshold: 5,
      cooldownMs: 30_000,
    });
    const api = createMiniAppApi(client);

    const { result, unmount } = renderHook(() =>
      useLiveState(client, api, { enabled: true, minPauseMs: 500 }),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(calls).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(calls).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(calls).toBe(2);

    mode = "error";
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(result.current.connection).toBe("reconnecting");

    const callsAfterFirstError = calls;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(calls).toBe(callsAfterFirstError);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(16_000);
    });
    expect(result.current.breakerOpen).toBe(true);
    expect(result.current.connection).toBe("offline");
    expect(result.current.retryInSeconds).toBeGreaterThan(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    mode = "ok";
    act(() => {
      result.current.tryNow();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.state?.revision).toBe("r2");
    expect(result.current.connection).toBe("live");
    expect(result.current.breakerOpen).toBe(false);

    act(() => {
      result.current.upsertApproval({
        id: "a1",
        kind: "start-task",
        state: "pending",
        risk: "normal",
        title: "First",
        facts: [],
        details: null,
        source: "mini-app",
        requestedBy: "Alice",
        createdAt: "2026-12-30T10:00:00.000Z",
        expiresAt: "2026-12-30T10:15:00.000Z",
        decidedBy: null,
        decidedAt: null,
        result: null,
        error: null,
        fingerprint: "fp-1",
      });
      result.current.upsertApproval({
        id: "a1",
        kind: "start-task",
        state: "done",
        risk: "normal",
        title: "Updated",
        facts: [],
        details: null,
        source: "mini-app",
        requestedBy: "Alice",
        createdAt: "2026-12-30T10:00:00.000Z",
        expiresAt: "2026-12-30T10:15:00.000Z",
        decidedBy: "Alice",
        decidedAt: "2026-12-30T10:01:00.000Z",
        result: null,
        error: null,
        fingerprint: "fp-1",
      });
      result.current.forceRefresh();
    });
    expect(result.current.state?.approvals[0].title).toBe("Updated");

    unmount();
  });

  it("stops polling when session expires with 401", async () => {
    const adapter: AxiosAdapter = async (config) => {
      throw new AxiosError(
        "401",
        "ERR_BAD_RESPONSE",
        config,
        undefined,
        makeResponse(config, 401, { error: "Expired", code: "session-expired" }),
      );
    };
    const client = new MiniAppApiClient({ adapter, getInitData: () => "" });
    const api = createMiniAppApi(client);
    const { result, unmount } = renderHook(() => useLiveState(client, api, { enabled: true }));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.connection).toBe("offline");
    unmount();
  });
});
