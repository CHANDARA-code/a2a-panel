import { afterEach, describe, expect, it, vi } from "vitest";
import { api, streamSession } from "../api";
import type { SessionStreamEvent, SessionStreamStatus } from "../api";

function makeStreamResponse(chunks: Uint8Array[], status = 200): Response {
  let index = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(chunks[index]);
        index += 1;
      } else {
        controller.close();
      }
    },
  });
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("sessions API and streamSession SSE parser", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.querySelector('meta[name="a2a-token"]')?.remove();
  });

  it("sends X-A2A-Token on all sessions, notes, and hosts requests including GET", async () => {
    const meta = document.createElement("meta");
    meta.name = "a2a-token";
    meta.content = "secret-token-123";
    document.head.appendChild(meta);

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url === "/api/sessions") {
        return new Response(JSON.stringify({ supported: true, reason: null, sessions: [], hosts: [], session: { id: "s1" } }), { status: 200 });
      }
      if (url.startsWith("/api/session-notes")) {
        return new Response(JSON.stringify({ notes: [], note: { id: "n1", at: "", from: "user", text: "hi" }, ok: true }), { status: 200 });
      }
      if (url === "/api/session-hosts") {
        return new Response(JSON.stringify({ hosts: [{ label: "Box", target: "me@box" }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ session: { id: "s1" }, ok: true }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await api.sessions();
    await api.createSession({ name: "S1", kind: "shell", workspace: "/tmp" });
    await api.updateSession("s1", { name: "S2", goal: "Ship", allowAgentInput: true });
    await api.deleteSession("s1");
    await api.sendSessionMessage("s1", "hello");
    await api.sendSessionInput("s1", "\r");
    await api.resizeSession("s1", 100, 30);
    await api.markSessionSeen("s1");
    await api.stopSession("s1");
    await api.resumeSession("s1");
    await api.sessionNotes("/tmp/my repo");
    await api.createSessionNote("/tmp/my repo", "Note body");
    await api.deleteSessionNote("n1");
    await api.saveSessionHosts([{ label: "Box", target: "me@box" }]);
    await api.remoteLock();
    await api.setupRemoteLock();
    await api.confirmRemoteLock("123456");
    await api.lockRemoteLock();
    await api.deleteRemoteLock();

    expect(fetchMock).toHaveBeenCalledTimes(19);
    for (const [, init] of fetchMock.mock.calls) {
      const headers = new Headers((init as RequestInit).headers);
      expect(headers.get("X-A2A-Token")).toBe("secret-token-123");
    }
    expect(fetchMock.mock.calls[0][0]).toBe("/api/sessions");
    expect(fetchMock.mock.calls[2][1]).toMatchObject({ method: "PATCH" });
    expect(fetchMock.mock.calls[10][0]).toBe("/api/session-notes?workspace=%2Ftmp%2Fmy%20repo");
    expect(fetchMock.mock.calls[13][1]).toMatchObject({ method: "PUT" });
    expect(fetchMock.mock.calls[14][0]).toBe("/api/remote-lock");
    expect(fetchMock.mock.calls[15][0]).toBe("/api/remote-lock/setup");
    expect(fetchMock.mock.calls[15][1]).toMatchObject({ method: "POST" });
    expect(fetchMock.mock.calls[16][0]).toBe("/api/remote-lock/confirm");
    expect(fetchMock.mock.calls[16][1]).toMatchObject({ method: "POST", body: JSON.stringify({ code: "123456" }) });
    expect(fetchMock.mock.calls[17][0]).toBe("/api/remote-lock/lock");
    expect(fetchMock.mock.calls[17][1]).toMatchObject({ method: "POST" });
    expect(fetchMock.mock.calls[18][0]).toBe("/api/remote-lock");
    expect(fetchMock.mock.calls[18][1]).toMatchObject({ method: "DELETE" });
  });

  it("parses events split arbitrarily across chunks and split multi-byte UTF-8 sequences", async () => {
    const meta = document.createElement("meta");
    meta.name = "a2a-token";
    meta.content = "tok-stream";
    document.head.appendChild(meta);

    const encoder = new TextEncoder();
    const raw =
      ": keepalive comment\r\n" +
      'event: snapshot\r\ndata: {"data":"Hello 🚀 日本語","cols":90,"rows":28}\r\n\r\n' +
      'event: data\ndata: {"data":"é café"}\n\n' +
      'event: resize\rdata: {"cols":120,"rows":40}\r\r' +
      "event: data\ndata: not-json\n\n" +
      'event: unknown\ndata: {"x":1}\n\n' +
      "event: end\ndata: {}\n\n";
    const fullBytes = encoder.encode(raw);

    const tinyChunks: Uint8Array[] = [];
    for (let i = 0; i < fullBytes.length; i += 3) {
      tinyChunks.push(fullBytes.slice(i, i + 3));
    }

    const fetchMock = vi.fn().mockResolvedValue(makeStreamResponse(tinyChunks));
    vi.stubGlobal("fetch", fetchMock);

    const events: SessionStreamEvent[] = [];
    const statuses: SessionStreamStatus[] = [];
    const controller = new AbortController();

    await streamSession("sess/1", {
      signal: controller.signal,
      onEvent: (ev) => events.push(ev),
      onStatusChange: (status) => statuses.push(status),
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/sessions/sess%2F1/stream");
    const sentHeaders = new Headers((fetchMock.mock.calls[0][1] as RequestInit).headers);
    expect(sentHeaders.get("X-A2A-Token")).toBe("tok-stream");

    expect(events).toEqual([
      { type: "snapshot", data: "Hello 🚀 日本語", cols: 90, rows: 28 },
      { type: "data", data: "é café" },
      { type: "resize", cols: 120, rows: 40 },
      { type: "end" },
    ]);
    expect(statuses).toEqual(["connecting", "connected", "ended"]);
  });

  it("reconnects with exponential backoff after dropped connections and network/5xx errors", async () => {
    vi.useFakeTimers();
    const encoder = new TextEncoder();
    let call = 0;
    const fetchMock = vi.fn().mockImplementation(async () => {
      call += 1;
      if (call === 1) {
        throw new Error("network down");
      }
      if (call === 2) {
        return new Response(JSON.stringify({ error: "Temporary overload" }), { status: 503 });
      }
      if (call === 3) {
        return new Response(null, { status: 200 });
      }
      if (call === 4) {
        return makeStreamResponse([encoder.encode('event: data\ndata: {"data":"partial"}\n\n')]);
      }
      return makeStreamResponse([
        encoder.encode('event: snapshot\ndata: {"data":"recovered","cols":80,"rows":24}\n\n'),
        encoder.encode("event: end\ndata: {}\n\n"),
      ]);
    });
    vi.stubGlobal("fetch", fetchMock);

    const events: SessionStreamEvent[] = [];
    const statuses: { status: SessionStreamStatus; error?: string }[] = [];
    const controller = new AbortController();

    const runPromise = streamSession("s-reconnect", {
      signal: controller.signal,
      initialBackoffMs: 100,
      maxBackoffMs: 1000,
      onEvent: (ev) => events.push(ev),
      onStatusChange: (status, error) => statuses.push({ status, error }),
    });

    await vi.advanceTimersByTimeAsync(100);
    await vi.advanceTimersByTimeAsync(200);
    await vi.advanceTimersByTimeAsync(400);
    await vi.advanceTimersByTimeAsync(100);
    await runPromise;

    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(events).toEqual([
      { type: "data", data: "partial" },
      { type: "snapshot", data: "recovered", cols: 80, rows: 24 },
      { type: "end" },
    ]);
    expect(statuses.some((s) => s.status === "reconnecting" && s.error === "Temporary overload")).toBe(true);
    expect(statuses[statuses.length - 1]?.status).toBe("ended");
  });

  it("stops with error status on 4xx client errors without retrying", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: "Session not found" }), { status: 404 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const statuses: { status: SessionStreamStatus; error?: string }[] = [];
    const controller = new AbortController();

    await streamSession("missing", {
      signal: controller.signal,
      onEvent: vi.fn(),
      onStatusChange: (status, error) => statuses.push({ status, error }),
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(statuses).toEqual([
      { status: "connecting", error: undefined },
      { status: "error", error: "Session not found" },
    ]);
  });

  it("stops immediately when aborted during a read or during backoff wait", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    let call = 0;

    const fetchMock = vi.fn().mockImplementation(async () => {
      call += 1;
      if (call === 1) {
        throw new Error("offline");
      }
      return makeStreamResponse([]);
    });
    vi.stubGlobal("fetch", fetchMock);

    const runPromise = streamSession("s-abort", {
      signal: controller.signal,
      initialBackoffMs: 5000,
      onEvent: vi.fn(),
    });

    await Promise.resolve();
    await Promise.resolve();
    controller.abort();
    await runPromise;

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("cancels an active stream read cleanly when aborted", async () => {
    const controller = new AbortController();
    let cancelCalled = false;
    const body = new ReadableStream<Uint8Array>({
      start() {},
      cancel() {
        cancelCalled = true;
      },
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { status: 200 })));

    const runPromise = streamSession("s-active-abort", {
      signal: controller.signal,
      onEvent: vi.fn(),
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    await runPromise;

    expect(cancelCalled).toBe(true);
  });
});
