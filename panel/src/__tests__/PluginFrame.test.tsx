import { act, fireEvent, render, screen } from "@testing-library/react";
import { App as AntApp, ConfigProvider } from "antd";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { Approval, Plugin, Session, Task } from "../api";
import { PluginFrame } from "../components/PluginFrame";
import { useServerEvent } from "../events";
import { lightAntdTheme, ThemeProvider } from "../theme";

vi.mock("../events", () => ({
  useServerEvent: vi.fn(),
  useServerConnection: () => ({ connected: true, failed: false }),
}));

const basePlugin: Plugin = {
  id: "hello-agents",
  name: "Hello Agents",
  version: "1.0.0",
  summary: "Shows live agents.",
  author: "A2A",
  license: "MIT",
  homepage: null,
  reads: ["tasks", "sessions", "approvals"],
  accent: "#d46f49",
  art: null,
  bytes: 2048,
  sha256: "abc",
  source: "market",
};

const baseTask: Task = {
  id: "a2a_1",
  role: "web-engineer",
  workspace: "/Users/dev/secret/demo-app",
  startedAt: "2026-12-30T10:00:00.000Z",
  finishedAt: null,
  updatedAt: "2026-12-30T10:01:00.000Z",
  durationMs: null,
  status: "running",
  exitCode: null,
  sizeBytes: 100,
  cancellable: true,
  cancelRequested: false,
  error: null,
  account: "claude-1",
  provider: "claude",
};

const baseSession: Session = {
  id: "sess_1",
  name: "Main terminal",
  kind: "claude",
  account: "claude-1",
  workspace: "/Users/dev/secret/demo-app",
  host: null,
  goal: "",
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
  createdAt: "2026-12-30T09:00:00.000Z",
  startedAt: "2026-12-30T09:00:00.000Z",
  updatedAt: "2026-12-30T09:10:00.000Z",
  stoppedAt: null,
  resumable: true,
};

const baseApproval: Approval = {
  id: "apr_1",
  kind: "start-task",
  state: "pending",
  risk: "normal",
  title: "Start task",
  facts: [],
  details: null,
  source: "panel",
  requestedBy: "user",
  createdAt: "2026-12-30T09:00:00.000Z",
  expiresAt: "2026-12-30T09:15:00.000Z",
  decidedBy: null,
  decidedAt: null,
  result: null,
  error: null,
  fingerprint: "fp_1",
};

function attachFakeContentWindow(iframe: HTMLIFrameElement) {
  const postMessage = vi.fn();
  const fakeWin = { postMessage } as unknown as Window;
  Object.defineProperty(iframe, "contentWindow", {
    configurable: true,
    value: fakeWin,
  });
  return { fakeWin, postMessage };
}

function dispatchPluginMessage(source: MessageEventSource | null, data: unknown) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { source, data }));
  });
}

function renderFrame(overrides: Partial<Parameters<typeof PluginFrame>[0]> = {}) {
  const props: Parameters<typeof PluginFrame>[0] = {
    pluginId: basePlugin.id,
    plugin: basePlugin,
    isMobile: false,
    tasks: [baseTask],
    sessions: [baseSession],
    approvals: [baseApproval],
    onBack: vi.fn(),
    onOpenTask: vi.fn(),
    onOpenSession: vi.fn(),
    onOpenApprovals: vi.fn(),
    onOpenAccounts: vi.fn(),
    onNewTask: vi.fn(),
    ...overrides,
  };
  const view = render(
    <ThemeProvider>
      <ConfigProvider theme={lightAntdTheme}>
        <AntApp>
          <PluginFrame {...props} />
        </AntApp>
      </ConfigProvider>
    </ThemeProvider>,
  );
  return { ...view, props };
}

describe("PluginFrame", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    if ("userActivation" in navigator) {
      delete (navigator as unknown as Record<string, unknown>).userActivation;
    }
  });

  it("renders bar without Remove, enforces exact sandbox attributes, and requests fullscreen on wrapper", () => {
    const { container } = renderFrame();

    expect(screen.getByRole("button", { name: /Back/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Hello Agents" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Reload/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Full screen/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Remove/i })).not.toBeInTheDocument();

    const iframe = screen.getByTitle("Hello Agents") as HTMLIFrameElement;
    expect(iframe.tagName).toBe("IFRAME");
    expect(iframe.getAttribute("src")).toBe("/dashboard/plugins/hello-agents/");
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
    expect(iframe.getAttribute("referrerpolicy")).toBe("no-referrer");

    const wrapper = container.querySelector(".plugin-frame-wrap") as HTMLDivElement;
    const reqFullscreen = vi.fn().mockResolvedValue(undefined);
    wrapper.requestFullscreen = reqFullscreen;

    fireEvent.click(screen.getByRole("button", { name: /Full screen/i }));
    expect(reqFullscreen).toHaveBeenCalledTimes(1);
  });

  it("ignores messages whose event.source is not the iframe contentWindow", () => {
    const { props } = renderFrame();
    const iframe = screen.getByTitle("Hello Agents") as HTMLIFrameElement;
    const { fakeWin, postMessage } = attachFakeContentWindow(iframe);
    const foreignWin = { postMessage: vi.fn() } as unknown as Window;

    dispatchPluginMessage(foreignWin, { a2a: 1, type: "ready" });
    dispatchPluginMessage(window, { a2a: 1, type: "ready" });
    dispatchPluginMessage(null, { a2a: 1, type: "ready" });
    dispatchPluginMessage(foreignWin, { a2a: 1, type: "open", what: "task", id: "a2a_1" });

    expect(postMessage).not.toHaveBeenCalled();
    expect(props.onOpenTask).not.toHaveBeenCalled();
    expect(iframe.classList.contains("plugin-iframe-ready")).toBe(false);

    dispatchPluginMessage(fakeWin, { a2a: 1, type: "ready" });
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ a2a: 1, type: "state" }),
      "*",
    );
    expect(iframe.classList.contains("plugin-iframe-ready")).toBe(true);
  });

  it("notices less motion that was switched on while the page was being drawn, and every later change", () => {
    let less = false;
    let changed = () => {};
    const usual = window.matchMedia;
    vi.stubGlobal("matchMedia", (query: string) => {
      const answer = usual(query);
      if (query !== "(prefers-reduced-motion: reduce)") return answer;
      const addEventListener = (_name: string, listener: () => void) => {
        less = true;
        changed = listener;
      };
      return Object.defineProperty({ ...answer, addEventListener }, "matches", { get: () => less });
    });
    vi.useFakeTimers();
    renderFrame();
    const { fakeWin, postMessage } = attachFakeContentWindow(screen.getByTitle("Hello Agents") as HTMLIFrameElement);
    dispatchPluginMessage(fakeWin, { a2a: 1, type: "ready" });
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ reducedMotion: true }), "*");
    less = false;
    act(() => {
      changed();
      vi.advanceTimersByTime(300);
    });
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ reducedMotion: false }), "*");
  });

  it("throttles state updates to at most once per 250 ms, always sends the newest, and skips duplicates", () => {
    vi.useFakeTimers();
    const { rerender, props } = renderFrame();
    const iframe = screen.getByTitle("Hello Agents") as HTMLIFrameElement;
    const { fakeWin, postMessage } = attachFakeContentWindow(iframe);

    dispatchPluginMessage(fakeWin, { a2a: 1, type: "ready" });
    expect(postMessage).toHaveBeenCalledTimes(1);

    const wrap = (nextProps: Partial<Parameters<typeof PluginFrame>[0]>) => (
      <ThemeProvider>
        <ConfigProvider theme={lightAntdTheme}>
          <AntApp>
            <PluginFrame {...props} {...nextProps} />
          </AntApp>
        </ConfigProvider>
      </ThemeProvider>
    );

    rerender(wrap({ tasks: [{ ...baseTask }] }));
    vi.advanceTimersByTime(300);
    expect(postMessage).toHaveBeenCalledTimes(1);

    rerender(wrap({ tasks: [{ ...baseTask, status: "completed", updatedAt: "2026-12-30T10:02:00.000Z" }] }));
    expect(postMessage).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(50);
    rerender(wrap({ tasks: [{ ...baseTask, status: "failed", updatedAt: "2026-12-30T10:03:00.000Z" }] }));
    vi.advanceTimersByTime(50);
    rerender(wrap({ tasks: [{ ...baseTask, status: "cancelled", updatedAt: "2026-12-30T10:04:00.000Z" }] }));
    expect(postMessage).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(150);
    expect(postMessage).toHaveBeenCalledTimes(3);
    expect(postMessage.mock.calls[2][0].data.tasks[0].status).toBe("cancelled");

    vi.advanceTimersByTime(50);
    rerender(wrap({ tasks: [{ ...baseTask, status: "stale", updatedAt: "2026-12-30T10:05:00.000Z" }] }));
    vi.advanceTimersByTime(50);
    rerender(wrap({ tasks: [{ ...baseTask, status: "cancelled", updatedAt: "2026-12-30T10:04:00.000Z" }] }));
    vi.advanceTimersByTime(200);
    expect(postMessage).toHaveBeenCalledTimes(3);
  });

  it("validates open ids, rate limits open to once per 500 ms, and enforces userActivation", () => {
    vi.useFakeTimers();
    const { props } = renderFrame();
    const iframe = screen.getByTitle("Hello Agents") as HTMLIFrameElement;
    const { fakeWin } = attachFakeContentWindow(iframe);

    dispatchPluginMessage(fakeWin, { a2a: 1, type: "open", what: "task", id: "unknown_task" });
    dispatchPluginMessage(fakeWin, { a2a: 1, type: "open", what: "session", id: "unknown_session" });
    expect(props.onOpenTask).not.toHaveBeenCalled();
    expect(props.onOpenSession).not.toHaveBeenCalled();

    Object.defineProperty(navigator, "userActivation", {
      configurable: true,
      value: { isActive: false },
    });
    dispatchPluginMessage(fakeWin, { a2a: 1, type: "open", what: "task", id: "a2a_1" });
    expect(props.onOpenTask).not.toHaveBeenCalled();

    Object.defineProperty(navigator, "userActivation", {
      configurable: true,
      value: { isActive: true },
    });
    dispatchPluginMessage(fakeWin, { a2a: 1, type: "open", what: "task", id: "a2a_1" });
    expect(props.onOpenTask).toHaveBeenCalledTimes(1);
    expect(props.onOpenTask).toHaveBeenCalledWith("a2a_1");

    vi.advanceTimersByTime(200);
    dispatchPluginMessage(fakeWin, { a2a: 1, type: "open", what: "approvals" });
    expect(props.onOpenApprovals).not.toHaveBeenCalled();

    vi.advanceTimersByTime(350);
    dispatchPluginMessage(fakeWin, { a2a: 1, type: "open", what: "approvals" });
    expect(props.onOpenApprovals).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(500);
    dispatchPluginMessage(fakeWin, { a2a: 1, type: "open", what: "session", id: "sess_1" });
    expect(props.onOpenSession).toHaveBeenCalledWith("sess_1");
  });

  it("shows timeout message after 8 s without ready and recovers on Reload", () => {
    vi.useFakeTimers();
    renderFrame();

    expect(screen.queryByText("This plugin did not start.")).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(7999);
    });
    expect(screen.queryByText("This plugin did not start.")).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByText("This plugin did not start.")).toBeInTheDocument();

    const reloadButtons = screen.getAllByRole("button", { name: /Reload/i });
    fireEvent.click(reloadButtons[reloadButtons.length - 1]);
    expect(screen.queryByText("This plugin did not start.")).not.toBeInTheDocument();

    const nextIframe = screen.getByTitle("Hello Agents") as HTMLIFrameElement;
    const { fakeWin } = attachFakeContentWindow(nextIframe);
    dispatchPluginMessage(fakeWin, { a2a: 1, type: "ready" });

    act(() => {
      vi.advanceTimersByTime(9000);
    });
    expect(screen.queryByText("This plugin did not start.")).not.toBeInTheDocument();
  });

  it("loads plugin metadata by id when opened directly via reload", async () => {
    const installedSpy = vi.spyOn(api, "installedPlugins").mockResolvedValue([basePlugin]);
    const marketSpy = vi.spyOn(api, "plugins");

    renderFrame({ plugin: null, pluginId: "hello-agents" });

    expect(await screen.findByTitle("Hello Agents")).toBeInTheDocument();
    expect(installedSpy).toHaveBeenCalledTimes(1);
    expect(marketSpy).not.toHaveBeenCalled();
  });

  it("stops a plugin that leaves its page, tells the user and starts it again only on request", async () => {
    vi.spyOn(api, "installedPlugins").mockResolvedValue([basePlugin]);
    const { props } = renderFrame();
    const iframe = screen.getByTitle("Hello Agents") as HTMLIFrameElement;
    const { fakeWin, postMessage } = attachFakeContentWindow(iframe);
    dispatchPluginMessage(fakeWin, { a2a: 1, type: "ready" });
    fireEvent.load(iframe);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    fireEvent.load(iframe);
    expect(screen.getByRole("alert")).toHaveTextContent("tried to open another page, so the panel stopped it");
    expect(screen.queryByTitle("Hello Agents")).not.toBeInTheDocument();
    postMessage.mockClear();
    dispatchPluginMessage(fakeWin, { a2a: 1, type: "open", what: "approvals" });
    expect(props.onOpenApprovals).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();

    fireEvent.click(screen.getAllByRole("button", { name: /Reload/ })[0]);
    expect(await screen.findByTitle("Hello Agents")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("stops a plugin as soon as the browser blocks its way out", () => {
    renderFrame();
    const violation = (effectiveDirective: string) => act(() => {
      document.dispatchEvent(Object.assign(new Event("securitypolicyviolation"), { effectiveDirective }));
    });
    violation("img-src");
    expect(screen.getByTitle("Hello Agents")).toBeInTheDocument();
    violation("frame-src");
    expect(screen.queryByTitle("Hello Agents")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("explains why a plugin could not be loaded and tries again", async () => {
    const installed = vi.spyOn(api, "installedPlugins").mockRejectedValueOnce(new Error("The panel is offline")).mockResolvedValue([basePlugin]);
    renderFrame({ plugin: null });
    expect(await screen.findByText("The panel is offline")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByTitle("Hello Agents")).toBeInTheDocument();
    expect(installed).toHaveBeenCalledTimes(2);
  });

  it("closes the page of a plugin that was removed somewhere else", async () => {
    const handlers = new Map<string, (data: unknown) => void>();
    vi.mocked(useServerEvent).mockImplementation((name, handler) => {
      handlers.set(name, handler as (data: unknown) => void);
    });
    vi.spyOn(api, "installedPlugins").mockResolvedValue([]);
    renderFrame();
    expect(screen.getByTitle("Hello Agents")).toBeInTheDocument();
    act(() => handlers.get("plugins")?.({}));
    expect(await screen.findByText("Plugin not installed")).toBeInTheDocument();
    expect(screen.queryByTitle("Hello Agents")).not.toBeInTheDocument();
  });

  it("leaves full screen with the same button", () => {
    const { container } = renderFrame();
    const exit = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(document, "exitFullscreen", { configurable: true, value: exit });
    Object.defineProperty(document, "fullscreenElement", { configurable: true, value: container.querySelector(".plugin-frame-wrap") });
    fireEvent(document, new Event("fullscreenchange"));
    fireEvent.click(screen.getByRole("button", { name: "Exit full screen" }));
    expect(exit).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, "fullscreenElement", { configurable: true, value: null });
    fireEvent(document, new Event("fullscreenchange"));
    expect(screen.getByRole("button", { name: "Full screen" })).toBeInTheDocument();
    Reflect.deleteProperty(document, "exitFullscreen");
    Reflect.deleteProperty(document, "fullscreenElement");
  });
});
