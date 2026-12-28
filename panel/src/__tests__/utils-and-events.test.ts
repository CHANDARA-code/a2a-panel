import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import {
  formatAgo,
  formatCompactNumber,
  formatDateTime,
  formatDuration,
  formatDurationUntil,
  formatUptime,
} from "../format";
import { readRoles, setRoles, stripFrontmatter } from "../frontmatter";

describe("format helpers", () => {
  it("formats durations, uptimes, compact numbers, and dates accurately", () => {
    expect(formatDuration(null)).toBe("-");
    expect(formatDuration(45_000)).toBe("45s");
    expect(formatDuration(125_000)).toBe("2m 5s");
    expect(formatDuration(3_720_000)).toBe("1h 2m");

    expect(formatUptime(30)).toBe("30s");
    expect(formatUptime(180)).toBe("3m");
    expect(formatUptime(7200)).toBe("2h");
    expect(formatUptime(172800)).toBe("2d");

    expect(formatCompactNumber(500)).toBe("500");
    expect(formatCompactNumber(1_500)).toBe("1.5k");
    expect(formatCompactNumber(2_000_000)).toBe("2M");
    expect(formatCompactNumber(3_400_000_000)).toBe("3.4B");

    expect(formatDateTime(null)).toBe("-");
    expect(formatDateTime("not-a-date")).toBe("-");
    expect(formatDateTime("2026-01-01T00:00:00.000Z")).not.toBe("-");

    expect(formatAgo("invalid")).toBe("-");
    expect(formatAgo(new Date(Date.now() - 10_000).toISOString())).toMatch(/\ds ago/);
    expect(formatAgo(new Date(Date.now() - 180_000).toISOString())).toBe("3m ago");
    expect(formatAgo(new Date(Date.now() - 7200_000).toISOString())).toBe("2h ago");
    expect(formatAgo(new Date(Date.now() - 172800_000).toISOString())).toBe("2d ago");

    expect(formatDurationUntil(null)).toBe("-");
    expect(formatDurationUntil("invalid")).toBe("-");
    expect(formatDurationUntil(new Date(Date.now() - 1000).toISOString())).toBe("0m");
    expect(formatDurationUntil(new Date(Date.now() + 30_500).toISOString())).toMatch(/\ds/);
    expect(formatDurationUntil(new Date(Date.now() + 5 * 60_000 + 500).toISOString())).toBe("5m");
    expect(formatDurationUntil(new Date(Date.now() + 3 * 3600_000 + 15 * 60_000 + 500).toISOString())).toBe("3h 15m");
    expect(formatDurationUntil(new Date(Date.now() + 49 * 3600_000 + 500).toISOString())).toBe("2d 1h");
  });
});

describe("frontmatter helpers", () => {
  it("reads inline and YAML list roles, rewrites them, and strips frontmatter", () => {
    expect(readRoles("plain text")).toEqual([]);
    expect(readRoles("---\nroles: [web-engineer, 'qa']\n---\nBody")).toEqual(["web-engineer", "qa"]);
    expect(readRoles("---\nroles:\n  - api-engineer\n  - \"security\"\n---\nBody")).toEqual(["api-engineer", "security"]);
    expect(readRoles("---\ntitle: demo\n---\nBody")).toEqual([]);

    expect(setRoles("Body", [])).toBe("Body");
    expect(setRoles("Body", ["web-engineer"])).toBe("---\nroles: [web-engineer]\n---\nBody");
    expect(setRoles("---\ntitle: demo\nroles:\n  - old\n---\nBody", ["new"])).toBe("---\ntitle: demo\nroles: [new]\n---\nBody");
    expect(setRoles("---\nroles: [only]\n---\nBody", [])).toBe("Body");

    expect(stripFrontmatter("---\nroles: [a]\n---\nHello")).toBe("Hello");
    expect(stripFrontmatter("Hello")).toBe("Hello");
  });
});

describe("events SSE 24/7 reconnection", () => {
  class MockEventSource {
    static CLOSED = 2;
    static instances: MockEventSource[] = [];
    readyState = 1;
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    listeners = new Map<string, Set<(ev: MessageEvent) => void>>();
    closed = false;

    constructor(public url: string) {
      MockEventSource.instances.push(this);
    }

    addEventListener(name: string, fn: (ev: MessageEvent) => void) {
      if (!this.listeners.has(name)) this.listeners.set(name, new Set());
      this.listeners.get(name)!.add(fn);
    }

    removeEventListener(name: string, fn: (ev: MessageEvent) => void) {
      this.listeners.get(name)?.delete(fn);
    }

    emit(name: string, payload: string) {
      for (const fn of this.listeners.get(name) || []) {
        fn({ data: payload } as MessageEvent);
      }
    }

    close() {
      this.closed = true;
      this.readyState = MockEventSource.CLOSED;
    }
  }

  beforeEach(() => {
    vi.useFakeTimers();
    MockEventSource.instances = [];
    vi.stubGlobal("EventSource", MockEventSource);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("delivers JSON events, backs off on disconnect, and reconnects cleanly", async () => {
    vi.resetModules();
    const { useServerConnection, useServerEvent } = await import("../events");
    const received: unknown[] = [];

    const { result, unmount } = renderHook(() => {
      const conn = useServerConnection();
      useServerEvent("tasks", (data) => received.push(data));
      return conn;
    });

    expect(MockEventSource.instances.length).toBe(1);
    const first = MockEventSource.instances[0];

    act(() => {
      first.onopen?.();
      first.emit("tasks", JSON.stringify({ tasks: [{ id: "t1" }] }));
      first.emit("tasks", "not-valid-json");
    });
    expect(result.current.connected).toBe(true);
    expect(received).toEqual([{ tasks: [{ id: "t1" }] }]);

    // Simulate connection drop -> closed -> exponential backoff reconnect (1s)
    act(() => {
      first.readyState = MockEventSource.CLOSED;
      first.onerror?.();
    });
    expect(result.current.failed).toBe(true);

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(MockEventSource.instances.length).toBe(2);

    unmount();
    expect(MockEventSource.instances[1].closed).toBe(true);
  });

  it("closes on hidden tab, reconnects on visible, and recovers on online event", async () => {
    vi.resetModules();
    const { useServerConnection } = await import("../events");
    const originalHidden = Object.getOwnPropertyDescriptor(document, "hidden");
    const setHidden = (value: boolean) => {
      Object.defineProperty(document, "hidden", { configurable: true, value });
    };

    try {
      setHidden(false);
      const { result, unmount } = renderHook(() => useServerConnection());
      expect(MockEventSource.instances.length).toBe(1);
      const first = MockEventSource.instances[0];

      act(() => {
        first.onopen?.();
      });
      expect(result.current.connected).toBe(true);

      act(() => {
        setHidden(true);
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(first.closed).toBe(true);

      act(() => {
        setHidden(false);
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(MockEventSource.instances.length).toBe(2);
      const second = MockEventSource.instances[1];

      act(() => {
        second.onerror?.();
      });
      expect(result.current.failed).toBe(true);

      act(() => {
        window.dispatchEvent(new Event("online"));
      });
      expect(second.closed).toBe(true);
      expect(MockEventSource.instances.length).toBe(3);

      unmount();
      expect(MockEventSource.instances[2].closed).toBe(true);
    } finally {
      if (originalHidden) Object.defineProperty(document, "hidden", originalHidden);
      else delete (document as { hidden?: boolean }).hidden;
    }
  });
});

describe("api.probeApiService", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("posts probe payload to /api/api-services/probe and returns parsed result", async () => {
    const expected = {
      reachable: true,
      state: "signed-in" as const,
      detail: "Ollama responded at http://127.0.0.1:11434 (1 model discovered).",
      url: "http://127.0.0.1:11434/api/tags",
      latencyMs: 5,
      models: [{ id: "qwen2.5-coder:32b", name: "qwen2.5-coder:32b" }],
    };
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => expected,
    });
    vi.stubGlobal("fetch", fetchMock);

    const { api } = await import("../api");
    const result = await api.probeApiService({ service: "ollama", baseUrl: "http://127.0.0.1:11434" });

    expect(result).toEqual(expected);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/api-services/probe",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ service: "ollama", baseUrl: "http://127.0.0.1:11434" }),
      }),
    );
  });
});
