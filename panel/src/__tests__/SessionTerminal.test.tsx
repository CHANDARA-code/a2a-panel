import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp, ConfigProvider } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as apiModule from "../api";
import type { Session, SessionStreamOptions } from "../api";
import { joinedSyllables, SessionTerminal } from "../components/SessionTerminal";
import { darkAntdTheme, lightAntdTheme, ThemeProvider, useTheme } from "../theme";

type CsiRecord = {
  id: { prefix?: string; intermediates?: string; final: string };
  callback: (params: (number | number[])[]) => boolean;
};

type OscRecord = {
  ident: number;
  callback: (data: string) => boolean;
};

const xtermMocks = vi.hoisted(() => {
  const instances: MockTerminal[] = [];
  let fitError = false;
  let nextCols = 80;
  let nextRows = 24;

  class MockTerminal {
    options: Record<string, unknown>;
    cols = 80;
    rows = 24;
    csiHandlers: CsiRecord[] = [];
    oscHandlers: OscRecord[] = [];
    dataListeners: ((data: string) => void)[] = [];
    writes: string[] = [];
    resetCount = 0;
    openedIn: HTMLElement | null = null;
    disposed = false;
    loadedAddons: unknown[] = [];

    parser = {
      registerCsiHandler: (id: CsiRecord["id"], callback: CsiRecord["callback"]) => {
        this.csiHandlers.push({ id, callback });
        return { dispose: vi.fn() };
      },
      registerOscHandler: (ident: number, callback: OscRecord["callback"]) => {
        this.oscHandlers.push({ ident, callback });
        return { dispose: vi.fn() };
      },
    };

    constructor(options: Record<string, unknown> = {}) {
      this.options = options;
      instances.push(this);
    }

    joiner: ((text: string) => [number, number][]) | null = null;
    registerCharacterJoiner(handler: (text: string) => [number, number][]) {
      if (!this.options.allowProposedApi) throw new Error("allowProposedApi is off");
      this.joiner = handler;
      return 1;
    }
    loadAddon(addon: { activate?: (term: MockTerminal) => void }) {
      this.loadedAddons.push(addon);
      addon.activate?.(this);
    }

    open(el: HTMLElement) {
      this.openedIn = el;
    }

    onData(listener: (data: string) => void) {
      this.dataListeners.push(listener);
      return {
        dispose: () => {
          this.dataListeners = this.dataListeners.filter((fn) => fn !== listener);
        },
      };
    }

    emitData(data: string) {
      for (const listener of [...this.dataListeners]) {
        listener(data);
      }
    }

    reset() {
      this.resetCount += 1;
    }

    write(data: string) {
      this.writes.push(data);
    }

    dispose() {
      this.disposed = true;
    }
  }

  class MockFitAddon {
    term: MockTerminal | null = null;
    activate(term: MockTerminal) {
      this.term = term;
    }
    fit() {
      if (fitError) throw new Error("not visible");
      if (this.term) {
        this.term.cols = nextCols;
        this.term.rows = nextRows;
      }
    }
    dispose() {}
  }

  return {
    instances,
    MockTerminal,
    MockFitAddon,
    setFitSize(cols: number, rows: number) {
      nextCols = cols;
      nextRows = rows;
    },
    setFitError(val: boolean) {
      fitError = val;
    },
    reset() {
      instances.length = 0;
      fitError = false;
      nextCols = 80;
      nextRows = 24;
    },
  };
});

vi.mock("@xterm/xterm", () => ({
  Terminal: xtermMocks.MockTerminal,
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: xtermMocks.MockFitAddon,
}));

vi.mock("@xterm/xterm/css/xterm.css", () => ({}));

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    id: "sess-1",
    name: "Build shell",
    kind: "shell",
    account: null,
    workspace: "/Users/dev/project",
    host: null,
    goal: "Run tests",
    autonomy: "ask",
    model: null,
    state: "working",
    estimated: false,
    message: "",
    lastAnswer: "",
    allowAgentInput: false,
    queued: 0,
    exitCode: null,
    cols: 80,
    rows: 24,
    createdAt: "2026-12-28T10:00:00.000Z",
    startedAt: "2026-12-28T10:00:01.000Z",
    updatedAt: "2026-12-28T10:01:00.000Z",
    stoppedAt: null,
    resumable: true,
    ...overrides,
  };
}

function ThemeHarness({ session, isMobile = false, onSessionUpdated }: { session: Session; isMobile?: boolean; onSessionUpdated?: (s: Session) => void }) {
  const { mode, toggleTheme } = useTheme();
  return (
    <ConfigProvider theme={mode === "dark" ? darkAntdTheme : lightAntdTheme}>
      <AntApp>
        <button type="button" onClick={toggleTheme}>
          Toggle theme
        </button>
        <SessionTerminal session={session} isMobile={isMobile} onSessionUpdated={onSessionUpdated} />
      </AntApp>
    </ConfigProvider>
  );
}

describe("SessionTerminal", () => {
  it("draws every Khmer, Burmese and Hindi syllable as one piece and leaves other text alone", () => {
    const pieces = (text: string) => joinedSyllables(text).map(([start, end]) => text.slice(start, end));
    expect(pieces("typed-23 សួស្តី 👋")).toEqual(["សួ", "ស្តី"]);
    expect(pieces("ក្រុម ABC é ไทย")).toEqual(["ក្រុ"]);
    expect(pieces("नमस्ते")).toEqual(["स्ते"]);
    expect(pieces("plain text 1. [x]")).toEqual([]);
  });

  let resizeCallbacks: ResizeObserverCallback[] = [];
  let streamCalls: { id: string; options: SessionStreamOptions }[] = [];

  beforeEach(() => {
    xtermMocks.reset();
    resizeCallbacks = [];
    streamCalls = [];

    class CapturingResizeObserver {
      callback: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.callback = cb;
        resizeCallbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }

    Object.defineProperty(window, "ResizeObserver", {
      writable: true,
      value: CapturingResizeObserver,
    });

    vi.spyOn(apiModule, "streamSession").mockImplementation(async (id, options) => {
      streamCalls.push({ id, options });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  it("registers silent parser handlers for all terminal queries and disables clickable links", async () => {
    const inputSpy = vi.spyOn(apiModule.api, "sendSessionInput").mockResolvedValue({ ok: true });

    render(
      <ThemeProvider>
        <ThemeHarness session={makeSession()} />
      </ThemeProvider>,
    );

    await waitFor(() => expect(xtermMocks.instances.length).toBe(1));
    const term = xtermMocks.instances[0];

    const csiSpecs = term.csiHandlers.map((h) => h.id);
    expect(csiSpecs).toEqual(
      expect.arrayContaining([
        { final: "c" },
        { prefix: ">", final: "c" },
        { prefix: "=", final: "c" },
        { final: "n" },
        { prefix: "?", final: "n" },
        { prefix: "?", intermediates: "$", final: "p" },
        { intermediates: "$", final: "p" },
        { prefix: ">", final: "q" },
      ]),
    );
    for (const handler of term.csiHandlers) {
      expect(handler.callback([])).toBe(true);
    }

    for (const oscCode of [4, 10, 11, 12]) {
      const handler = term.oscHandlers.find((h) => h.ident === oscCode);
      expect(handler).toBeDefined();
      expect(handler!.callback("?")).toBe(true);
      expect(handler!.callback("0;?")).toBe(true);
      expect(handler!.callback("?;?")).toBe(true);
      expect(handler!.callback("0;rgb:ff/00/00")).toBe(false);
    }

    const osc8 = term.oscHandlers.find((h) => h.ident === 8);
    expect(osc8).toBeDefined();
    expect(osc8!.callback(";https://example.com")).toBe(true);

    const linkHandler = term.options.linkHandler as { activate: () => void };
    expect(typeof linkHandler.activate).toBe("function");
    expect(() => linkHandler.activate()).not.toThrow();

    await waitFor(() => expect(streamCalls.length).toBe(1));
    act(() => {
      streamCalls[0].options.onEvent({ type: "snapshot", data: "boot output\x1b[c", cols: 80, rows: 24 });
      streamCalls[0].options.onEvent({ type: "data", data: "more output" });
      streamCalls[0].options.onStatusChange?.("ended");
    });

    expect(term.resetCount).toBe(1);
    expect(term.writes).toEqual(["boot output\x1b[c", "more output"]);
    expect(inputSpy).not.toHaveBeenCalled();
    expect(screen.getByText("Stream ended")).toBeInTheDocument();
  });

  it("keeps input strictly ordered, never sends two requests in flight, and combines queued keystrokes", async () => {
    const resolvers: (() => void)[] = [];
    const sentPayloads: string[] = [];
    vi.spyOn(apiModule.api, "sendSessionInput").mockImplementation(async (_id, data) => {
      sentPayloads.push(data);
      await new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });
      return { ok: true };
    });

    render(
      <ThemeProvider>
        <ThemeHarness session={makeSession()} />
      </ThemeProvider>,
    );

    await waitFor(() => expect(xtermMocks.instances.length).toBe(1));
    const term = xtermMocks.instances[0];

    act(() => {
      term.emitData("a");
      term.emitData("b");
      term.emitData("c");
    });

    expect(sentPayloads).toEqual(["a"]);
    expect(resolvers.length).toBe(1);

    await act(async () => {
      resolvers[0]();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(sentPayloads).toEqual(["a", "bc"]);
    expect(resolvers.length).toBe(2);

    await act(async () => {
      resolvers[1]();
      await Promise.resolve();
    });

    act(() => {
      term.emitData("d");
    });
    expect(sentPayloads).toEqual(["a", "bc", "d"]);
  });

  it("debounces resize by 200ms, clamps bounds, and skips unchanged sizes", async () => {
    vi.useFakeTimers();
    const resizeSpy = vi.spyOn(apiModule.api, "resizeSession").mockResolvedValue({ ok: true });

    render(
      <ThemeProvider>
        <ThemeHarness session={makeSession({ cols: 80, rows: 24 })} />
      </ThemeProvider>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(xtermMocks.instances.length).toBe(1);
    expect(resizeSpy).not.toHaveBeenCalled();

    xtermMocks.setFitSize(100, 30);
    act(() => {
      resizeCallbacks.forEach((cb) => cb([], {} as ResizeObserver));
    });
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    expect(resizeSpy).not.toHaveBeenCalled();

    xtermMocks.setFitSize(500, 3);
    act(() => {
      resizeCallbacks.forEach((cb) => cb([], {} as ResizeObserver));
    });
    await act(async () => {
      vi.advanceTimersByTime(199);
    });
    expect(resizeSpy).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(resizeSpy).toHaveBeenCalledTimes(1);
    expect(resizeSpy).toHaveBeenCalledWith("sess-1", 400, 5);

    act(() => {
      resizeCallbacks.forEach((cb) => cb([], {} as ResizeObserver));
    });
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    expect(resizeSpy).toHaveBeenCalledTimes(1);

    xtermMocks.setFitError(true);
    act(() => {
      resizeCallbacks.forEach((cb) => cb([], {} as ResizeObserver));
    });
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    expect(resizeSpy).toHaveBeenCalledTimes(1);
  });

  it("sends messages with Enter, inserts newline with Shift+Enter, supports quick keys, and handles errors", async () => {
    const user = userEvent.setup();
    const sendSpy = vi
      .spyOn(apiModule.api, "sendSessionMessage")
      .mockResolvedValueOnce({ ok: true })
      .mockRejectedValueOnce(new Error("Send failed"));
    const inputSpy = vi.spyOn(apiModule.api, "sendSessionInput").mockResolvedValue({ ok: true });

    render(
      <ThemeProvider>
        <ThemeHarness session={makeSession()} isMobile />
      </ThemeProvider>,
    );

    await waitFor(() => expect(xtermMocks.instances.length).toBe(1));

    const box = screen.getByLabelText("Message to send to session");
    await user.type(box, "Line 1{Shift>}{Enter}{/Shift}Line 2");
    expect(sendSpy).not.toHaveBeenCalled();

    fireEvent.keyDown(box, { key: "Enter", shiftKey: false });
    await waitFor(() => expect(sendSpy).toHaveBeenCalledWith("sess-1", "Line 1\nLine 2"));
    await waitFor(() => expect(box).toHaveValue(""));

    await user.type(box, "Retry me");
    await user.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(2));
    expect(box).toHaveValue("Retry me");

    const keyButtons: [string, string][] = [
      ["Send Enter key", "\r"],
      ["Send Escape key", "\x1b"],
      ["Send Up arrow key", "\x1b[A"],
      ["Send Down arrow key", "\x1b[B"],
      ["Send Tab key", "\t"],
      ["Send Control C", "\x03"],
    ];

    for (const [label, seq] of keyButtons) {
      await user.click(screen.getByRole("button", { name: label }));
      await waitFor(() => expect(inputSpy).toHaveBeenCalledWith("sess-1", seq));
    }

    await user.click(screen.getByRole("button", { name: "Toggle theme" }));
    expect(xtermMocks.instances[0].options.theme).toBeDefined();
  });

  it("calls /seen once when opening a done session and renders stream alerts and stopped state", async () => {
    const updatedSession = makeSession({ id: "sess-done", state: "idle" });
    const seenSpy = vi.spyOn(apiModule.api, "markSessionSeen").mockResolvedValue(updatedSession);
    const onUpdated = vi.fn();

    const { rerender } = render(
      <ThemeProvider>
        <ThemeHarness session={makeSession({ id: "sess-done", state: "done" })} onSessionUpdated={onUpdated} />
      </ThemeProvider>,
    );

    await waitFor(() => expect(seenSpy).toHaveBeenCalledTimes(1));
    expect(seenSpy).toHaveBeenCalledWith("sess-done");
    expect(onUpdated).toHaveBeenCalledWith(updatedSession);

    rerender(
      <ThemeProvider>
        <ThemeHarness session={makeSession({ id: "sess-done", state: "done", updatedAt: "2026-12-28T10:02:00.000Z" })} onSessionUpdated={onUpdated} />
      </ThemeProvider>,
    );
    expect(seenSpy).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(streamCalls.length).toBe(1));
    act(() => {
      streamCalls[0].options.onStatusChange?.("reconnecting", "Server unreachable.");
    });
    expect(screen.getByText("Reconnecting to the terminal stream.")).toBeInTheDocument();

    act(() => {
      streamCalls[0].options.onStatusChange?.("error", "Session gone.");
    });
    expect(screen.getByText("Could not connect to the terminal stream.")).toBeInTheDocument();

    rerender(
      <ThemeProvider>
        <ThemeHarness session={makeSession({ id: "sess-done", state: "stopped" })} onSessionUpdated={onUpdated} />
      </ThemeProvider>,
    );
    expect(screen.getByLabelText("Message to send to session")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Send Enter key" })).toBeDisabled();
    expect(screen.getByText("This session is stopped. You can still review the terminal output above.")).toBeInTheDocument();
  });

  it("shows error toast when raw terminal input request fails", async () => {
    vi.spyOn(apiModule.api, "sendSessionInput").mockRejectedValue(new Error("Input rejected"));

    render(
      <ThemeProvider>
        <ThemeHarness session={makeSession()} />
      </ThemeProvider>,
    );

    await waitFor(() => expect(xtermMocks.instances.length).toBe(1));
    act(() => {
      xtermMocks.instances[0].emitData("x");
    });

    expect(await screen.findByText("Input rejected")).toBeInTheDocument();
  });
});
