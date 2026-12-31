import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp, ConfigProvider } from "antd";
import { useEffect, useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { Approval, MarketPlugin, Plugin, PluginsResponse, Session, Task } from "../api";
import App from "../App";
import { PluginFrame } from "../components/PluginFrame";
import { PluginsView } from "../components/PluginsView";
import { buildState, parseMessage } from "../pluginBridge";
import { lightAntdTheme, ThemeProvider } from "../theme";

type EventHandler = (data: unknown) => void;
type ConnectionState = { connected: boolean; failed: boolean };

const eventRegistry = vi.hoisted(() => {
  const handlers = new Map<string, Set<EventHandler>>();
  const connectionListeners = new Set<(state: ConnectionState) => void>();
  let connection: ConnectionState = { connected: true, failed: false };

  return {
    handlers,
    connectionListeners,
    getConnection: () => connection,
    setConnection: (next: ConnectionState) => {
      connection = next;
      for (const listener of connectionListeners) {
        listener(next);
      }
    },
    emit: (name: string, data: unknown) => {
      const set = handlers.get(name);
      if (!set) return;
      for (const fn of [...set]) {
        fn(data);
      }
    },
    reset: () => {
      handlers.clear();
      connectionListeners.clear();
      connection = { connected: true, failed: false };
    },
  };
});

vi.mock("../events", () => ({
  useServerEvent: (name: string, handler: EventHandler) => {
    const ref = useRef(handler);
    ref.current = handler;
    useEffect(() => {
      const wrapper: EventHandler = (data) => ref.current(data);
      let set = eventRegistry.handlers.get(name);
      if (!set) {
        set = new Set();
        eventRegistry.handlers.set(name, set);
      }
      set.add(wrapper);
      return () => {
        set?.delete(wrapper);
      };
    }, [name]);
  },
  useServerConnection: () => {
    const [state, setState] = useState<ConnectionState>(() => eventRegistry.getConnection());
    useEffect(() => {
      eventRegistry.connectionListeners.add(setState);
      setState(eventRegistry.getConnection());
      return () => {
        eventRegistry.connectionListeners.delete(setState);
      };
    }, []);
    return state;
  },
}));

function makePlugin(overrides: Partial<Plugin> = {}): Plugin {
  return {
    id: "agent-office",
    name: "Agent Office",
    version: "1.0.0",
    summary: "Watch agents move between desks.",
    author: "A2A Team",
    license: "MIT",
    homepage: "https://example.com/agent-office",
    reads: ["tasks", "sessions", "approvals"],
    accent: "#d46f49",
    art: null,
    bytes: 4096,
    sha256: "abc123",
    source: "market",
    ...overrides,
  };
}

function makeMarketPlugin(overrides: Partial<MarketPlugin> = {}): MarketPlugin {
  return {
    ...makePlugin(overrides),
    installedVersion: null,
    updateAvailable: false,
    ...overrides,
  };
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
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
    prompt: "Build the panel",
    account: "claude-1",
    provider: "claude",
    ...overrides,
  };
}

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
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
    ...overrides,
  };
}

function makeApproval(overrides: Partial<Approval> = {}): Approval {
  return {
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
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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

function renderPluginsView(onOpenPlugin = vi.fn(), isMobile = false) {
  return {
    onOpenPlugin,
    ...render(
      <ThemeProvider>
        <ConfigProvider theme={lightAntdTheme}>
          <AntApp>
            <PluginsView isMobile={isMobile} onOpenPlugin={onOpenPlugin} />
          </AntApp>
        </ConfigProvider>
      </ThemeProvider>,
    ),
  };
}

function renderFrame(overrides: Partial<Parameters<typeof PluginFrame>[0]> = {}) {
  const basePlugin = makePlugin();
  const props: Parameters<typeof PluginFrame>[0] = {
    pluginId: basePlugin.id,
    plugin: basePlugin,
    isMobile: false,
    tasks: [makeTask()],
    sessions: [makeSession()],
    approvals: [makeApproval()],
    onBack: vi.fn(),
    onOpenTask: vi.fn(),
    onOpenSession: vi.fn(),
    onOpenApprovals: vi.fn(),
    onOpenAccounts: vi.fn(),
    onNewTask: vi.fn(),
    ...overrides,
  };
  const wrap = (next: Partial<Parameters<typeof PluginFrame>[0]> = {}) => (
    <ThemeProvider>
      <ConfigProvider theme={lightAntdTheme}>
        <AntApp>
          <PluginFrame {...props} {...next} />
        </AntApp>
      </ConfigProvider>
    </ThemeProvider>
  );
  const view = render(wrap());
  return { ...view, props, wrap };
}

describe("Plugin error, cancel and unexpected input handling", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    eventRegistry.reset();
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
    if ("userActivation" in navigator) {
      delete (navigator as unknown as Record<string, unknown>).userActivation;
    }
    Reflect.deleteProperty(document, "fullscreenElement");
    Reflect.deleteProperty(document, "exitFullscreen");
    window.history.replaceState(null, "", "/");
  });

  describe("1. Cancelling Remove", () => {
    it("sends no request on Cancel, Escape, or outside click, keeps the plugin openable, and allows Remove afterwards", async () => {
      const user = userEvent.setup();
      const installed = makePlugin();
      vi.spyOn(api, "installedPlugins").mockResolvedValue([installed]);
      vi.spyOn(api, "plugins").mockResolvedValue({
        installed: [installed],
        market: { url: "https://example.com/market.json", state: "ok", error: null, fetchedAt: null, plugins: [] },
      });
      const removeSpy = vi.spyOn(api, "removePlugin").mockResolvedValue({ removed: true });
      const onOpenPlugin = vi.fn();

      renderPluginsView(onOpenPlugin);

      const removeButton = await screen.findByRole("button", { name: /Remove/i });

      const isPopoverClosed = () => {
        const title = screen.queryByText("Remove Agent Office?");
        const popover = title?.closest(".ant-popover");
        return !popover || /ant-popover-hidden|ant-zoom-big-leave/.test(popover.className);
      };

      await user.click(removeButton);
      await waitFor(() => expect(isPopoverClosed()).toBe(false));
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(isPopoverClosed()).toBe(true));
      expect(removeSpy).not.toHaveBeenCalled();
      await user.click(screen.getByRole("button", { name: /Open/i }));
      expect(onOpenPlugin).toHaveBeenCalledTimes(1);
      expect(onOpenPlugin).toHaveBeenLastCalledWith(installed);

      await user.click(removeButton);
      await waitFor(() => expect(isPopoverClosed()).toBe(false));
      await user.keyboard("{Escape}");
      await waitFor(() => expect(isPopoverClosed()).toBe(true));
      expect(removeSpy).not.toHaveBeenCalled();
      await user.click(screen.getByRole("button", { name: /Open/i }));
      expect(onOpenPlugin).toHaveBeenCalledTimes(2);

      await user.click(removeButton);
      await waitFor(() => expect(isPopoverClosed()).toBe(false));
      await user.click(screen.getByRole("heading", { name: "Plugins" }));
      await waitFor(() => expect(isPopoverClosed()).toBe(true));
      expect(removeSpy).not.toHaveBeenCalled();
      await user.click(screen.getByRole("button", { name: /Open/i }));
      expect(onOpenPlugin).toHaveBeenCalledTimes(3);

      await user.click(removeButton);
      await waitFor(() => expect(isPopoverClosed()).toBe(false));
      const popover = screen.getByText("Remove Agent Office?").closest(".ant-popover") as HTMLElement;
      await user.click(within(popover).getByRole("button", { name: "Remove" }));
      await waitFor(() => {
        expect(removeSpy).toHaveBeenCalledTimes(1);
        expect(removeSpy).toHaveBeenCalledWith("agent-office");
        expect(screen.queryByRole("heading", { name: "Installed" })).not.toBeInTheDocument();
      });
    });
  });

  describe("2. Double and triple click protection", () => {
    it("sends only one request on double and triple click on Install", async () => {
      const user = userEvent.setup();
      const pendingFirst = deferred<Plugin>();
      const pendingSecond = deferred<Plugin>();
      const firstPlugin = makeMarketPlugin({ id: "plugin-a", name: "Plugin A" });
      const secondPlugin = makeMarketPlugin({ id: "plugin-b", name: "Plugin B" });
      vi.spyOn(api, "installedPlugins").mockResolvedValue([]);
      vi.spyOn(api, "plugins").mockResolvedValue({
        installed: [],
        market: { url: "https://example.com/market.json", state: "ok", error: null, fetchedAt: null, plugins: [firstPlugin, secondPlugin] },
      });
      const installSpy = vi.spyOn(api, "installPlugin").mockImplementation((id) =>
        id === "plugin-a" ? pendingFirst.promise : pendingSecond.promise,
      );

      renderPluginsView();
      expect(await screen.findByText("Plugin A")).toBeInTheDocument();
      const cardA = screen.getByText("Plugin A").closest(".ant-card") as HTMLElement;
      const cardB = screen.getByText("Plugin B").closest(".ant-card") as HTMLElement;

      await user.dblClick(within(cardA).getByRole("button", { name: /Install/i }));
      await user.tripleClick(within(cardB).getByRole("button", { name: /Install/i }));

      expect(installSpy.mock.calls.filter(([id]) => id === "plugin-a")).toHaveLength(1);
      expect(installSpy.mock.calls.filter(([id]) => id === "plugin-b")).toHaveLength(1);
      pendingFirst.resolve(makePlugin({ id: "plugin-a", name: "Plugin A" }));
      pendingSecond.resolve(makePlugin({ id: "plugin-b", name: "Plugin B" }));
    });

    it("sends only one request on double and triple click on Update", async () => {
      const user = userEvent.setup();
      const pendingFirst = deferred<Plugin>();
      const pendingSecond = deferred<Plugin>();
      const pluginA = makePlugin({ id: "plugin-a", name: "Plugin A", version: "1.0.0" });
      const pluginB = makePlugin({ id: "plugin-b", name: "Plugin B", version: "1.0.0" });
      vi.spyOn(api, "installedPlugins").mockResolvedValue([pluginA, pluginB]);
      vi.spyOn(api, "plugins").mockResolvedValue({
        installed: [pluginA, pluginB],
        market: {
          url: "https://example.com/market.json",
          state: "ok",
          error: null,
          fetchedAt: null,
          plugins: [
            makeMarketPlugin({ id: "plugin-a", name: "Plugin A", version: "1.2.0", installedVersion: "1.0.0", updateAvailable: true }),
            makeMarketPlugin({ id: "plugin-b", name: "Plugin B", version: "1.3.0", installedVersion: "1.0.0", updateAvailable: true }),
          ],
        },
      });
      const installSpy = vi.spyOn(api, "installPlugin").mockImplementation((id) =>
        id === "plugin-a" ? pendingFirst.promise : pendingSecond.promise,
      );

      renderPluginsView();
      const updateA = await screen.findByRole("button", { name: /Update to 1\.2\.0/i });
      const updateB = screen.getByRole("button", { name: /Update to 1\.3\.0/i });

      await user.dblClick(updateA);
      await user.tripleClick(updateB);

      expect(installSpy.mock.calls.filter(([id]) => id === "plugin-a")).toHaveLength(1);
      expect(installSpy.mock.calls.filter(([id]) => id === "plugin-b")).toHaveLength(1);
      pendingFirst.resolve(makePlugin({ id: "plugin-a", name: "Plugin A", version: "1.2.0" }));
      pendingSecond.resolve(makePlugin({ id: "plugin-b", name: "Plugin B", version: "1.3.0" }));
    });

    it("sends only one request on double and triple click on Remove confirmation", async () => {
      const user = userEvent.setup();
      const pendingFirst = deferred<{ removed: true }>();
      const pendingSecond = deferred<{ removed: true }>();
      const pluginA = makePlugin({ id: "plugin-a", name: "Plugin A" });
      const pluginB = makePlugin({ id: "plugin-b", name: "Plugin B" });
      vi.spyOn(api, "installedPlugins").mockResolvedValue([pluginA, pluginB]);
      vi.spyOn(api, "plugins").mockResolvedValue({
        installed: [pluginA, pluginB],
        market: { url: "https://example.com/market.json", state: "ok", error: null, fetchedAt: null, plugins: [] },
      });
      const removeSpy = vi.spyOn(api, "removePlugin").mockImplementation((id) =>
        id === "plugin-a" ? pendingFirst.promise : pendingSecond.promise,
      );

      renderPluginsView();
      expect(await screen.findByText("Plugin A")).toBeInTheDocument();
      const cardA = screen.getByText("Plugin A").closest(".ant-card") as HTMLElement;
      const cardB = screen.getByText("Plugin B").closest(".ant-card") as HTMLElement;

      await user.click(within(cardA).getByRole("button", { name: /Remove/i }));
      const popoverA = (await screen.findByText("Remove Plugin A?")).closest(".ant-popover") as HTMLElement;
      await user.dblClick(within(popoverA).getByRole("button", { name: "Remove" }));

      await user.click(within(cardB).getByRole("button", { name: /Remove/i }));
      const popoverB = (await screen.findByText("Remove Plugin B?")).closest(".ant-popover") as HTMLElement;
      await user.tripleClick(within(popoverB).getByRole("button", { name: "Remove" }));

      expect({
        doubleClickCalls: removeSpy.mock.calls.filter(([id]) => id === "plugin-a").length,
        tripleClickCalls: removeSpy.mock.calls.filter(([id]) => id === "plugin-b").length,
      }).toEqual({ doubleClickCalls: 1, tripleClickCalls: 1 });
      pendingFirst.resolve({ removed: true });
      pendingSecond.resolve({ removed: true });
    });
  });

  describe("3. Unmount while action is in flight", () => {
    it.each([
      ["install", "success"],
      ["install", "error"],
      ["update", "success"],
      ["update", "error"],
      ["remove", "success"],
      ["remove", "error"],
    ] as const)("leaves no error, warning, or toast on the next page when %s settles with %s after unmount", async (action, outcome) => {
      const user = userEvent.setup();
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const installDeferred = deferred<Plugin>();
      const removeDeferred = deferred<{ removed: true }>();

      const installed = makePlugin({ version: "1.0.0" });
      const response: PluginsResponse =
        action === "install"
          ? {
              installed: [],
              market: { url: "https://example.com/market.json", state: "ok", error: null, fetchedAt: null, plugins: [makeMarketPlugin()] },
            }
          : {
              installed: [installed],
              market: {
                url: "https://example.com/market.json",
                state: "ok",
                error: null,
                fetchedAt: null,
                plugins: [makeMarketPlugin({ version: "1.2.0", installedVersion: "1.0.0", updateAvailable: true })],
              },
            };

      vi.spyOn(api, "installedPlugins").mockResolvedValue(response.installed);
      vi.spyOn(api, "plugins").mockResolvedValue(response);
      vi.spyOn(api, "installPlugin").mockReturnValue(installDeferred.promise);
      vi.spyOn(api, "removePlugin").mockReturnValue(removeDeferred.promise);

      function Shell() {
        const [page, setPage] = useState<"plugins" | "tasks">("plugins");
        return (
          <ThemeProvider>
            <ConfigProvider theme={lightAntdTheme}>
              <AntApp>
                <button type="button" onClick={() => setPage("tasks")}>
                  Leave plugins
                </button>
                {page === "plugins" ? (
                  <PluginsView isMobile={false} onOpenPlugin={vi.fn()} />
                ) : (
                  <div data-testid="other-page">Tasks page</div>
                )}
              </AntApp>
            </ConfigProvider>
          </ThemeProvider>
        );
      }

      render(<Shell />);

      if (action === "install") {
        await user.click(await screen.findByRole("button", { name: /Install/i }));
      } else if (action === "update") {
        await user.click(await screen.findByRole("button", { name: /Update to 1\.2\.0/i }));
      } else {
        await user.click(await screen.findByRole("button", { name: /Remove/i }));
        const popover = (await screen.findByText("Remove Agent Office?")).closest(".ant-popover") as HTMLElement;
        await user.click(within(popover).getByRole("button", { name: "Remove" }));
      }

      await user.click(screen.getByRole("button", { name: "Leave plugins" }));
      expect(screen.getByTestId("other-page")).toBeInTheDocument();

      await act(async () => {
        if (action === "remove") {
          if (outcome === "success") removeDeferred.resolve({ removed: true });
          else removeDeferred.reject(new Error("Remove failed after leaving"));
        } else {
          if (outcome === "success") installDeferred.resolve(makePlugin({ version: "1.2.0" }));
          else installDeferred.reject(new Error("Install failed after leaving"));
        }
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(document.querySelector(".ant-message-notice")).toBeNull();
      expect(screen.queryByText(/Updated Agent Office/)).not.toBeInTheDocument();
      expect(screen.queryByText(/Removed Agent Office/)).not.toBeInTheDocument();
      expect(screen.queryByText(/failed after leaving/)).not.toBeInTheDocument();
      expect(errorSpy).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it("cancels the post-install check timer cleanly if unmounted before the 320 ms transition completes", async () => {
      vi.useFakeTimers();
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.spyOn(api, "installedPlugins").mockResolvedValue([]);
      vi.spyOn(api, "plugins").mockResolvedValue({
        installed: [],
        market: { url: "https://example.com/market.json", state: "ok", error: null, fetchedAt: null, plugins: [makeMarketPlugin()] },
      });
      vi.spyOn(api, "installPlugin").mockResolvedValue(makePlugin());

      const { unmount } = renderPluginsView();
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      fireEvent.click(screen.getByRole("button", { name: /Install/i }));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      unmount();
      act(() => {
        vi.advanceTimersByTime(1000);
      });

      expect(errorSpy).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
    });
  });

  describe("4. Install HTTP/network failures and unreachable market", () => {
    it.each([
      {
        label: "network error",
        failResponse: () => Promise.reject(new TypeError("Failed to fetch")),
        expectedText: "Server unreachable",
      },
      {
        label: "500 with JSON",
        failResponse: () =>
          Promise.resolve(
            new Response(JSON.stringify({ error: "Could not save plugin files" }), {
              status: 500,
              headers: { "Content-Type": "application/json" },
            }),
          ),
        expectedText: "Could not save plugin files",
      },
      {
        label: "502 with HTML",
        failResponse: () =>
          Promise.resolve(
            new Response("<html><body><h1>502 Bad Gateway</h1></body></html>", {
              status: 502,
              headers: { "Content-Type": "text/html" },
            }),
          ),
        expectedText: "Request failed (502)",
      },
      {
        label: "401 unauthorized",
        failResponse: () =>
          Promise.resolve(
            new Response(JSON.stringify({ error: "Unauthorized" }), {
              status: 401,
              headers: { "Content-Type": "application/json" },
            }),
          ),
        expectedText: "Unauthorized",
      },
      {
        label: "409 conflict",
        failResponse: () =>
          Promise.resolve(
            new Response(JSON.stringify({ error: "Plugin is already being installed" }), {
              status: 409,
              headers: { "Content-Type": "application/json" },
            }),
          ),
        expectedText: "Plugin is already being installed",
      },
    ])("handles install failure ($label), keeps the rest of the page, and allows retrying", async ({ failResponse, expectedText }) => {
      const user = userEvent.setup();
      const installedLocal = makePlugin({ id: "local-clock", name: "Local Clock", source: "local" });
      const targetMarket = makeMarketPlugin({ id: "agent-office", name: "Agent Office" });
      const otherMarket = makeMarketPlugin({ id: "log-lens", name: "Log Lens" });
      const installedTarget = makePlugin({ id: "agent-office", name: "Agent Office" });

      let installAttempts = 0;
      globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/plugins?installed=1") {
          return Promise.resolve(
            new Response(JSON.stringify({ installed: [installedLocal] }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
          );
        }
        if (url === "/api/plugins") {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                installed: [installedLocal],
                market: {
                  url: "https://example.com/market.json",
                  state: "ok",
                  error: null,
                  fetchedAt: "2026-12-30T10:00:00.000Z",
                  plugins: [targetMarket, otherMarket],
                },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            ),
          );
        }
        if (url === "/api/plugins/agent-office/install" && init?.method === "POST") {
          installAttempts += 1;
          if (installAttempts === 1) return failResponse();
          return Promise.resolve(
            new Response(JSON.stringify({ plugin: installedTarget }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
          );
        }
        return Promise.reject(new Error(`Unexpected fetch ${url}`));
      }) as typeof fetch;

      renderPluginsView();

      expect(await screen.findByText("Agent Office")).toBeInTheDocument();
      const targetCard = screen.getByText("Agent Office").closest(".ant-card") as HTMLElement;
      await user.click(within(targetCard).getByRole("button", { name: /Install/i }));

      expect(await screen.findByText(expectedText)).toBeInTheDocument();
      expect(document.body.textContent).not.toContain("<html>");

      expect(screen.getByText("Local Clock")).toBeInTheDocument();
      expect(screen.getByText("Log Lens")).toBeInTheDocument();
      expect(screen.getByText("Make your own")).toBeInTheDocument();

      const retryButton = within(targetCard).getByRole("button", { name: /Install/i });
      expect(retryButton).toBeEnabled();
      await user.click(retryButton);

      await waitFor(() => {
        expect(installAttempts).toBe(2);
        const installedSection = screen.getByRole("heading", { name: "Installed" }).closest("section") as HTMLElement;
        expect(within(installedSection).getByText("Agent Office")).toBeInTheDocument();
      });
    });

    it("keeps an installed plugin openable when the market request fails with a 502 error", async () => {
      const user = userEvent.setup();
      const installed = makePlugin({ id: "agent-office", name: "Agent Office" });
      const onOpenPlugin = vi.fn();

      globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/plugins?installed=1") {
          return Promise.resolve(
            new Response(JSON.stringify({ installed: [installed] }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
          );
        }
        if (url === "/api/plugins") {
          return Promise.resolve(
            new Response("<html><body>502 Bad Gateway</body></html>", {
              status: 502,
              headers: { "Content-Type": "text/html" },
            }),
          );
        }
        return Promise.reject(new Error(`Unexpected fetch ${url}`));
      }) as typeof fetch;

      renderPluginsView(onOpenPlugin);

      expect(await screen.findByText("Agent Office")).toBeInTheDocument();
      expect(await screen.findByText("Request failed (502)")).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: /Open/i }));
      expect(onOpenPlugin).toHaveBeenCalledTimes(1);
      expect(onOpenPlugin).toHaveBeenCalledWith(installed);
    });
  });

  describe("5. Garbage messages from plugin frame", () => {
    it("ignores malformed, oversized, object-id, and __proto__ payloads without throwing or acting", () => {
      const { props } = renderFrame();
      const iframe = screen.getByTitle("Agent Office") as HTMLIFrameElement;
      const { fakeWin, postMessage } = attachFakeContentWindow(iframe);

      const protoPayload = JSON.parse('{"__proto__":{"a2a":1,"type":"ready"}}') as unknown;
      const garbagePayloads: unknown[] = [
        null,
        undefined,
        42,
        "ready",
        {},
        [],
        [{ a2a: 1, type: "ready" }],
        { a2a: 0, type: "ready" },
        { a2a: "1", type: "ready" },
        { a2a: 99, type: "ready" },
        { a2a: 1, type: "navigate" },
        { a2a: 1, type: "open", what: "task" },
        { a2a: 1, type: "open", what: "task", id: "x".repeat(129) },
        { a2a: 1, type: "open", what: "session", id: "y".repeat(129) },
        { a2a: 1, type: "open", what: "task", id: { toString: () => "a2a_1" } },
        { a2a: 1, type: "open", what: "session", id: { value: "sess_1" } },
        "__proto__",
        protoPayload,
        { a2a: 1, type: "__proto__" },
        { a2a: 1, type: "open", what: "__proto__" },
        { a2a: 1, type: "open", what: "task", id: "__proto__" },
      ];

      expect(parseMessage({ a2a: 1, type: "open", what: "task", id: "a".repeat(128) })).toEqual({
        type: "open",
        what: "task",
        id: "a".repeat(128),
      });
      expect(parseMessage({ a2a: 1, type: "open", what: "task", id: "a".repeat(129) })).toBeNull();
      expect(parseMessage({ a2a: 1, type: "open", what: "session", id: "b".repeat(129) })).toBeNull();
      expect(parseMessage({ a2a: 1, type: "open", what: "task", id: { toString: () => "a2a_1" } })).toBeNull();
      expect(parseMessage(undefined)).toBeNull();
      expect(parseMessage(42)).toBeNull();
      expect(parseMessage({})).toBeNull();
      expect(parseMessage([])).toBeNull();
      expect(parseMessage(protoPayload)).toBeNull();

      for (const payload of garbagePayloads) {
        expect(() => dispatchPluginMessage(fakeWin, payload)).not.toThrow();
      }

      expect(postMessage).not.toHaveBeenCalled();
      expect(props.onOpenTask).not.toHaveBeenCalled();
      expect(props.onOpenSession).not.toHaveBeenCalled();
      expect(props.onOpenApprovals).not.toHaveBeenCalled();
      expect(props.onBack).not.toHaveBeenCalled();
      expect(iframe.classList.contains("plugin-iframe-ready")).toBe(false);
      expect(({} as Record<string, unknown>).a2a).toBeUndefined();

      dispatchPluginMessage(fakeWin, { a2a: 1, type: "ready" });
      expect(postMessage).toHaveBeenCalledTimes(1);
      expect(iframe.classList.contains("plugin-iframe-ready")).toBe(true);
    });
  });

  describe("6. Removed target open, inactive userActivation on approvals, and burst throttling", () => {
    it("refuses to open a task or session that no longer exists and refuses approvals without userActivation", () => {
      const { props, rerender, wrap } = renderFrame();
      const iframe = screen.getByTitle("Agent Office") as HTMLIFrameElement;
      const { fakeWin } = attachFakeContentWindow(iframe);

      Object.defineProperty(navigator, "userActivation", {
        configurable: true,
        value: { isActive: true },
      });

      rerender(wrap({ tasks: [], sessions: [] }));

      dispatchPluginMessage(fakeWin, { a2a: 1, type: "open", what: "task", id: "a2a_1" });
      dispatchPluginMessage(fakeWin, { a2a: 1, type: "open", what: "session", id: "sess_1" });

      expect(props.onOpenTask).not.toHaveBeenCalled();
      expect(props.onOpenSession).not.toHaveBeenCalled();

      Object.defineProperty(navigator, "userActivation", {
        configurable: true,
        value: { isActive: false },
      });

      dispatchPluginMessage(fakeWin, { a2a: 1, type: "open", what: "approvals" });
      dispatchPluginMessage(fakeWin, { a2a: 1, type: "open", what: "session" });

      expect(props.onOpenApprovals).not.toHaveBeenCalled();
      expect(props.onOpenSession).not.toHaveBeenCalled();
    });

    it("opens only one item when the plugin sends 50 open requests in a row", () => {
      vi.useFakeTimers();
      const { props } = renderFrame();
      const iframe = screen.getByTitle("Agent Office") as HTMLIFrameElement;
      const { fakeWin } = attachFakeContentWindow(iframe);

      Object.defineProperty(navigator, "userActivation", {
        configurable: true,
        value: { isActive: true },
      });

      for (let i = 0; i < 50; i += 1) {
        if (i % 3 === 0) {
          dispatchPluginMessage(fakeWin, { a2a: 1, type: "open", what: "task", id: "a2a_1" });
        } else if (i % 3 === 1) {
          dispatchPluginMessage(fakeWin, { a2a: 1, type: "open", what: "session", id: "sess_1" });
        } else {
          dispatchPluginMessage(fakeWin, { a2a: 1, type: "open", what: "approvals" });
        }
      }

      const totalOpened =
        vi.mocked(props.onOpenTask).mock.calls.length +
        vi.mocked(props.onOpenSession).mock.calls.length +
        vi.mocked(props.onOpenApprovals).mock.calls.length;
      expect(totalOpened).toBe(1);
    });
  });

  describe("7. Pending throttled state update during Back and Reload", () => {
    it("cancels a waiting throttled state update when the user leaves the plugin", () => {
      vi.useFakeTimers();
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const { rerender, unmount, wrap, props } = renderFrame();
      const iframe = screen.getByTitle("Agent Office") as HTMLIFrameElement;
      const { fakeWin, postMessage } = attachFakeContentWindow(iframe);

      dispatchPluginMessage(fakeWin, { a2a: 1, type: "ready" });
      expect(postMessage).toHaveBeenCalledTimes(1);

      act(() => {
        vi.advanceTimersByTime(50);
      });
      rerender(wrap({ tasks: [makeTask({ status: "completed", updatedAt: "2026-12-30T10:02:00.000Z" })] }));
      expect(postMessage).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByRole("button", { name: /Back/i }));
      expect(props.onBack).toHaveBeenCalledTimes(1);
      unmount();

      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(postMessage).toHaveBeenCalledTimes(1);
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it("sends nothing to the old frame on Reload while throttled, and sends the newest state once to the new frame after ready", async () => {
      vi.useFakeTimers();
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const plugin = makePlugin();
      vi.spyOn(api, "installedPlugins").mockResolvedValue([plugin]);

      const { rerender, wrap } = renderFrame({ plugin });
      const firstIframe = screen.getByTitle("Agent Office") as HTMLIFrameElement;
      const { fakeWin: firstWin, postMessage: firstPost } = attachFakeContentWindow(firstIframe);

      dispatchPluginMessage(firstWin, { a2a: 1, type: "ready" });
      expect(firstPost).toHaveBeenCalledTimes(1);

      act(() => {
        vi.advanceTimersByTime(50);
      });
      rerender(wrap({ tasks: [makeTask({ status: "completed", updatedAt: "2026-12-30T10:02:00.000Z" })] }));
      expect(firstPost).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByRole("button", { name: "Reload" }));

      const secondIframe = screen.getByTitle("Agent Office") as HTMLIFrameElement;
      expect(secondIframe).not.toBe(firstIframe);
      const { fakeWin: secondWin, postMessage: secondPost } = attachFakeContentWindow(secondIframe);

      await act(async () => {
        vi.advanceTimersByTime(500);
        await Promise.resolve();
      });

      expect(firstPost).toHaveBeenCalledTimes(1);
      expect(secondPost).not.toHaveBeenCalled();

      rerender(wrap({ tasks: [makeTask({ status: "failed", updatedAt: "2026-12-30T10:03:00.000Z" })] }));
      expect(secondPost).not.toHaveBeenCalled();

      dispatchPluginMessage(secondWin, { a2a: 1, type: "ready" });
      expect(secondPost).toHaveBeenCalledTimes(1);
      expect(secondPost.mock.calls[0][0].data.tasks[0].status).toBe("failed");

      await act(async () => {
        vi.advanceTimersByTime(500);
        await Promise.resolve();
      });
      expect(firstPost).toHaveBeenCalledTimes(1);
      expect(secondPost).toHaveBeenCalledTimes(1);
      expect(errorSpy).not.toHaveBeenCalled();
    });
  });

  describe("8. Duplicate ready, late ready after 8 s timeout, never ready, and Reload timer reset", () => {
    it("handles duplicate ready messages cleanly without errors or timeout", () => {
      vi.useFakeTimers();
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      renderFrame();
      const iframe = screen.getByTitle("Agent Office") as HTMLIFrameElement;
      const { fakeWin, postMessage } = attachFakeContentWindow(iframe);

      dispatchPluginMessage(fakeWin, { a2a: 1, type: "ready" });
      dispatchPluginMessage(fakeWin, { a2a: 1, type: "ready" });

      expect(iframe.classList.contains("plugin-iframe-ready")).toBe(true);
      expect(postMessage).toHaveBeenCalledTimes(2);
      expect(postMessage.mock.calls[1][0]).toEqual(postMessage.mock.calls[0][0]);

      act(() => {
        vi.advanceTimersByTime(10000);
      });
      expect(screen.queryByText("This plugin did not start.")).not.toBeInTheDocument();
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it("clears the timeout message if ready arrives after 8 seconds", () => {
      vi.useFakeTimers();
      renderFrame();
      const iframe = screen.getByTitle("Agent Office") as HTMLIFrameElement;
      const { fakeWin, postMessage } = attachFakeContentWindow(iframe);

      act(() => {
        vi.advanceTimersByTime(8000);
      });
      expect(screen.getByText("This plugin did not start.")).toBeInTheDocument();
      expect(postMessage).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(2000);
      });
      dispatchPluginMessage(fakeWin, { a2a: 1, type: "ready" });

      expect(screen.queryByText("This plugin did not start.")).not.toBeInTheDocument();
      expect(iframe.classList.contains("plugin-iframe-ready")).toBe(true);
      expect(postMessage).toHaveBeenCalledTimes(1);
    });

    it("keeps showing the timeout message and sends no state if ready never arrives", () => {
      vi.useFakeTimers();
      const { rerender, wrap } = renderFrame();
      const iframe = screen.getByTitle("Agent Office") as HTMLIFrameElement;
      const { postMessage } = attachFakeContentWindow(iframe);

      act(() => {
        vi.advanceTimersByTime(8000);
      });
      expect(screen.getByText("This plugin did not start.")).toBeInTheDocument();

      rerender(wrap({ tasks: [makeTask({ status: "completed", updatedAt: "2026-12-30T10:02:00.000Z" })] }));
      act(() => {
        vi.advanceTimersByTime(20000);
      });
      expect(screen.getByText("This plugin did not start.")).toBeInTheDocument();
      expect(postMessage).not.toHaveBeenCalled();
    });

    it("restarts the 8 second timeout when Reload is pressed while still waiting", () => {
      vi.useFakeTimers();
      vi.spyOn(api, "installedPlugins").mockResolvedValue([makePlugin()]);
      renderFrame();

      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(screen.queryByText("This plugin did not start.")).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Reload" }));

      act(() => {
        vi.advanceTimersByTime(4000);
      });
      expect(screen.queryByText("This plugin did not start.")).not.toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(3999);
      });
      expect(screen.queryByText("This plugin did not start.")).not.toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(screen.getByText("This plugin did not start.")).toBeInTheDocument();
    });
  });

  describe("9. External removal, list failure while open, and version update while open", () => {
    it("keeps the open plugin running when the background list check fails", async () => {
      const installedSpy = vi.spyOn(api, "installedPlugins").mockRejectedValue(new Error("Server unreachable"));
      const { rerender, wrap } = renderFrame();
      const iframe = screen.getByTitle("Agent Office") as HTMLIFrameElement;
      const { fakeWin, postMessage } = attachFakeContentWindow(iframe);
      dispatchPluginMessage(fakeWin, { a2a: 1, type: "ready" });
      expect(postMessage).toHaveBeenCalledTimes(1);

      act(() => {
        eventRegistry.emit("plugins", {});
      });

      await waitFor(() => expect(installedSpy).toHaveBeenCalledTimes(1));
      await act(async () => {
        await Promise.resolve();
      });

      expect(screen.getByTitle("Agent Office")).toBe(iframe);
      expect(screen.queryByText("Could not load plugin")).not.toBeInTheDocument();
      expect(screen.queryByText("Plugin not installed")).not.toBeInTheDocument();

      rerender(wrap({ tasks: [makeTask({ status: "completed", updatedAt: "2026-12-30T10:09:00.000Z" })] }));
      await waitFor(() => expect(postMessage.mock.calls.length).toBeGreaterThanOrEqual(2));
    });

    it("loads the new version when it is installed while open, and never gives its data to the old page", async () => {
      const v1 = makePlugin({ version: "1.0.0", name: "Agent Office", reads: ["tasks", "sessions"] });
      const v2 = makePlugin({ version: "2.0.0", name: "Agent Office 2", reads: ["tasks", "titles"], sha256: "newsha" });
      vi.spyOn(api, "installedPlugins").mockResolvedValue([v2]);

      renderFrame({ plugin: v1 });
      const iframe = screen.getByTitle("Agent Office") as HTMLIFrameElement;
      const { fakeWin, postMessage } = attachFakeContentWindow(iframe);
      dispatchPluginMessage(fakeWin, { a2a: 1, type: "ready" });
      expect(postMessage).toHaveBeenCalledTimes(1);
      expect(postMessage.mock.calls[0][0].data.tasks[0].title).toBeUndefined();
      expect(postMessage.mock.calls[0][0].data.sessions).toHaveLength(1);

      act(() => {
        eventRegistry.emit("plugins", {});
      });

      expect(await screen.findByRole("heading", { name: "Agent Office 2" })).toBeInTheDocument();
      const nextFrame = screen.getByTitle("Agent Office 2") as HTMLIFrameElement;
      expect(nextFrame).not.toBe(iframe);
      expect(postMessage).toHaveBeenCalledTimes(1);
      const next = attachFakeContentWindow(nextFrame);
      dispatchPluginMessage(fakeWin, { a2a: 1, type: "ready" });
      expect(next.postMessage).not.toHaveBeenCalled();
      dispatchPluginMessage(next.fakeWin, { a2a: 1, type: "ready" });
      expect(next.postMessage).toHaveBeenCalledTimes(1);
      expect(next.postMessage.mock.calls[0][0].data.tasks[0].title).toBe("Build the panel");
      expect(next.postMessage.mock.calls[0][0].data.sessions).toBeUndefined();
    });

    it("stops sending updates and offers Back to Plugins when removed in another window while open", async () => {
      vi.useFakeTimers();
      vi.spyOn(api, "installedPlugins").mockResolvedValue([]);
      const { props, rerender, wrap } = renderFrame();
      const iframe = screen.getByTitle("Agent Office") as HTMLIFrameElement;
      const { fakeWin, postMessage } = attachFakeContentWindow(iframe);
      dispatchPluginMessage(fakeWin, { a2a: 1, type: "ready" });
      expect(postMessage).toHaveBeenCalledTimes(1);

      act(() => {
        vi.advanceTimersByTime(50);
      });
      rerender(wrap({ tasks: [makeTask({ status: "completed", updatedAt: "2026-12-30T10:02:00.000Z" })] }));

      await act(async () => {
        eventRegistry.emit("plugins", {});
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(screen.getByText("Plugin not installed")).toBeInTheDocument();
      expect(screen.queryByTitle("Agent Office")).not.toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(postMessage).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByRole("button", { name: "Back to Plugins" }));
      expect(props.onBack).toHaveBeenCalledTimes(1);
    });
  });

  describe("10. Full screen refused by browser", () => {
    it("handles requestFullscreen rejection without error and keeps the button as Full screen", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const { container } = renderFrame();
      const wrapper = container.querySelector(".plugin-frame-wrap") as HTMLDivElement;
      const reqFullscreen = vi.fn().mockRejectedValue(new DOMException("Permission denied", "NotAllowedError"));
      wrapper.requestFullscreen = reqFullscreen;

      fireEvent.click(screen.getByRole("button", { name: "Full screen" }));

      await act(async () => {
        await Promise.resolve();
      });

      expect(reqFullscreen).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("button", { name: "Full screen" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Exit full screen" })).not.toBeInTheDocument();
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it("handles missing requestFullscreen without throwing and keeps the button as Full screen", () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const { container } = renderFrame();
      const wrapper = container.querySelector(".plugin-frame-wrap") as HTMLDivElement;
      Object.defineProperty(wrapper, "requestFullscreen", { configurable: true, value: undefined });

      expect(() => fireEvent.click(screen.getByRole("button", { name: "Full screen" }))).not.toThrow();
      expect(screen.getByRole("button", { name: "Full screen" })).toBeInTheDocument();
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it("handles exitFullscreen rejection without error and keeps Exit full screen label", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const { container } = renderFrame();
      const wrapper = container.querySelector(".plugin-frame-wrap") as HTMLDivElement;
      const exitSpy = vi.fn().mockRejectedValue(new DOMException("Exit denied", "NotAllowedError"));
      Object.defineProperty(document, "exitFullscreen", { configurable: true, value: exitSpy });
      Object.defineProperty(document, "fullscreenElement", { configurable: true, value: wrapper });
      fireEvent(document, new Event("fullscreenchange"));

      fireEvent.click(screen.getByRole("button", { name: "Exit full screen" }));
      await act(async () => {
        await Promise.resolve();
      });

      expect(exitSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("button", { name: "Exit full screen" })).toBeInTheDocument();
      expect(errorSpy).not.toHaveBeenCalled();
    });
  });

  describe("11. Missing, strange, and large inputs in buildState", () => {
    it("handles null, empty, drive-root workspaces, undefined titles, and 5000 tasks without leaking paths", () => {
      const strangeWorkspaces: (string | null | undefined)[] = [
        null,
        undefined,
        "",
        "   ",
        "C:\\",
        "D:/",
        "/",
        "/Users/alice/private/secret/alpha-repo",
        "C:\\Users\\bob\\secret\\beta-repo\\",
      ];

      const tasks: Task[] = Array.from({ length: 5000 }, (_, i) => {
        const ws = strangeWorkspaces[i % strangeWorkspaces.length];
        return makeTask({
          id: `t_${i}`,
          workspace: ws as unknown as string,
          startedAt: i === 0 ? (undefined as unknown as string) : new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
          updatedAt: i === 0 ? (undefined as unknown as string) : new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
          prompt: undefined,
          promptPreview: undefined,
        });
      });

      const sessions: Session[] = [
        makeSession({ id: "s_null", workspace: null as unknown as string, name: undefined as unknown as string }),
        makeSession({ id: "s_empty", workspace: "", name: "" }),
        makeSession({ id: "s_root", workspace: "C:\\", name: "  line1\n\tline2  " }),
      ];

      const approvals: Approval[] = [
        makeApproval({ id: "a_undef", title: undefined as unknown as string }),
      ];

      const state = buildState(
        ["tasks", "sessions", "approvals", "titles"],
        { tasks, sessions, approvals },
        { theme: "light", reducedMotion: false },
      );

      expect(state.data.tasks).toHaveLength(100);
      expect(state.data.tasks![0].id).toBe("t_4999");
      expect(state.data.tasks![99].id).toBe("t_4900");

      for (const task of state.data.tasks!) {
        expect(task.project).not.toMatch(/[\\/:]/);
        expect(task.title).toBe("");
      }

      expect(state.data.sessions?.map((s) => ({ id: s.id, project: s.project, title: s.title }))).toEqual([
        { id: "s_null", project: "", title: "" },
        { id: "s_empty", project: "", title: "" },
        { id: "s_root", project: "", title: "line1 line2" },
      ]);

      expect(state.data.approvals).toEqual([
        expect.objectContaining({ id: "a_undef", title: "" }),
      ]);

      const serialized = JSON.stringify(state);
      expect(serialized).not.toContain("/Users/alice");
      expect(serialized).not.toContain("C:\\");
      expect(serialized).not.toContain("secret");
    });
  });

  describe("12. Server connection lost and restored while plugin is open", () => {
    it("keeps the open iframe mounted without reloading and delivers new state after reconnect", async () => {
      const plugin = makePlugin({ id: "agent-office", name: "Agent Office", reads: ["tasks"] });
      vi.spyOn(api, "version").mockResolvedValue({
        name: "a2a-panel",
        current: "0.6.0",
        latest: "0.6.0",
        updateAvailable: false,
        checksEnabled: false,
        checkedAt: null,
        error: null,
        install: "source",
        canUpdate: false,
        command: null,
        notesUrl: null,
        restart: "manual",
        update: { state: "idle", version: null, output: "", error: null, startedAt: null, finishedAt: null },
      });
      vi.spyOn(api, "usage").mockResolvedValue({
        days: 7,
        from: "2026-12-23",
        to: "2026-12-30",
        generatedAt: "2026-12-30T10:00:00.000Z",
        totals: { tasks: 0, total_tokens: 0, cost_usd: 0 },
        accounts: [],
      });
      const installedSpy = vi.spyOn(api, "installedPlugins").mockResolvedValue([plugin]);

      window.history.replaceState(null, "", "#plugins/agent-office");

      render(
        <ThemeProvider>
          <App />
        </ThemeProvider>,
      );

      const iframeBefore = (await screen.findByTitle("Agent Office")) as HTMLIFrameElement;
      expect(iframeBefore.getAttribute("src")).toBe("/dashboard/plugins/agent-office/");
      const { fakeWin, postMessage } = attachFakeContentWindow(iframeBefore);

      dispatchPluginMessage(fakeWin, { a2a: 1, type: "ready" });
      expect(postMessage).toHaveBeenCalledTimes(1);

      act(() => {
        eventRegistry.emit("tasks", { full: true, tasks: [makeTask({ id: "a2a_before", status: "running" })] });
      });
      await waitFor(() => {
        const last = postMessage.mock.calls[postMessage.mock.calls.length - 1]?.[0];
        expect(last?.data?.tasks?.map((t: { id: string }) => t.id)).toEqual(["a2a_before"]);
      });

      act(() => {
        eventRegistry.setConnection({ connected: false, failed: true });
      });
      expect(await screen.findByText("Cannot reach the A2A server")).toBeInTheDocument();
      expect(screen.getByTitle("Agent Office")).toBe(iframeBefore);

      act(() => {
        eventRegistry.setConnection({ connected: true, failed: false });
      });
      await waitFor(() => expect(screen.queryByText("Cannot reach the A2A server")).not.toBeInTheDocument());
      expect(screen.getByTitle("Agent Office")).toBe(iframeBefore);

      act(() => {
        eventRegistry.emit("tasks", {
          full: true,
          tasks: [makeTask({ id: "a2a_after_reconnect", status: "completed", updatedAt: "2026-12-30T11:00:00.000Z" })],
        });
      });

      await waitFor(() => {
        const last = postMessage.mock.calls[postMessage.mock.calls.length - 1]?.[0];
        expect(last?.data?.tasks?.map((t: { id: string }) => t.id)).toEqual(["a2a_after_reconnect"]);
      });
      expect(screen.getByTitle("Agent Office")).toBe(iframeBefore);
      expect(iframeBefore.getAttribute("src")).toBe("/dashboard/plugins/agent-office/");
      expect(installedSpy).toHaveBeenCalledTimes(1);
    });
  });
});
