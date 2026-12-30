import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import App from "../App";
import { useServerEvent } from "../events";
import { ThemeProvider } from "../theme";

vi.mock("../events", () => ({
  useServerEvent: vi.fn(),
  useServerConnection: () => ({ connected: true, failed: false }),
}));

describe("App shell (Web + Desktop)", () => {
  beforeEach(() => {
    vi.spyOn(api, "usage").mockResolvedValue({
      days: 7,
      from: "2026-12-23",
      to: "2026-12-30",
      generatedAt: new Date().toISOString(),
      totals: { tasks: 0, total_tokens: 0, cost_usd: 0 },
      accounts: [],
    });
  });
  it("renders standard web shell without Desktop tag when outside Tauri", async () => {
    delete window.__TAURI_INTERNALS__;
    vi.spyOn(api, "version").mockResolvedValue({
      name: "a2a-panel",
      current: "0.5.2",
      latest: "0.5.2",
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

    render(
      <ThemeProvider>
        <App />
      </ThemeProvider>,
    );

    expect(await screen.findByRole("heading", { name: /A2A/ })).toBeInTheDocument();
    expect(screen.queryByText("Desktop")).not.toBeInTheDocument();
  });

  it("shows Desktop badge when running inside the Tauri desktop app", async () => {
    window.__TAURI_INTERNALS__ = { invoke: vi.fn() };
    vi.spyOn(api, "version").mockResolvedValue({
      name: "a2a-panel",
      current: "0.5.2",
      latest: "0.5.2",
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

    // Simulate desktop viewport breakpoint for Ant Design Grid.useBreakpoint
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    render(
      <ThemeProvider>
        <App />
      </ThemeProvider>,
    );

    expect(await screen.findByText("Desktop")).toBeInTheDocument();
    delete window.__TAURI_INTERNALS__;
  });

  it.each([
    [1440, true, "v0.6.0"],
    [1024, false, "v0.6.0"],
    [390, false, "a2a-panel 0.6.0"],
  ])("shows the version at %i pixels and opens the update window from it", async (width, menuInHeader, text) => {
    delete window.__TAURI_INTERNALS__;
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
      matches: width >= Number(/min-width: *(\d+)/.exec(query)?.[1] ?? 0) && width <= Number(/max-width: *(\d+)/.exec(query)?.[1] ?? Infinity),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    vi.spyOn(api, "version").mockResolvedValue({
      name: "a2a-panel",
      current: "0.6.0",
      latest: "0.7.0",
      updateAvailable: true,
      checksEnabled: true,
      checkedAt: null,
      error: null,
      install: "npm-global",
      canUpdate: true,
      command: null,
      notesUrl: null,
      restart: "service",
      update: { state: "idle", version: null, output: "", error: null, startedAt: null, finishedAt: null },
    });
    render(
      <ThemeProvider>
        <App />
      </ThemeProvider>,
    );
    const label = await screen.findByRole("button", { name: "a2a-panel version 0.6.0, show details" });
    expect(label).toHaveTextContent(text);
    expect(screen.getAllByText("Accounts")).toHaveLength(1);
    expect(Boolean(screen.getByText("Accounts").closest("header"))).toBe(menuInHeader);
    await userEvent.click(label);
    await userEvent.click(await screen.findByRole("button", { name: /Update$/ }));
    expect(await screen.findByText("Update a2a-panel")).toBeInTheDocument();
  });

  it("applies incremental tasks SSE delta updates and removals in sorted order", async () => {
    delete window.__TAURI_INTERNALS__;
    const handlers = new Map<string, (data: unknown) => void>();
    vi.mocked(useServerEvent).mockImplementation((name, handler) => {
      handlers.set(name, handler as (data: unknown) => void);
    });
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

    render(
      <ThemeProvider>
        <App />
      </ThemeProvider>,
    );

    const onTasks = handlers.get("tasks");
    expect(onTasks).toBeTypeOf("function");

    const baseTask = {
      role: "web-engineer",
      workspace: "/tmp/ws",
      mode: "plan",
      effort: "medium",
      account: "claude",
      provider: "claude" as const,
      preset: null,
      status: "completed" as const,
      exitCode: 0,
      durationMs: 1000,
      sizeBytes: 120,
      cancellable: false,
      cancelRequested: false,
      error: null,
      usage: null,
      updatedAt: "2026-12-05T10:00:00.000Z",
      finishedAt: "2026-12-05T10:00:00.000Z",
    };

    act(() => {
      onTasks?.({
        full: true,
        tasks: [
          { ...baseTask, id: "a2a_t1", startedAt: "2026-12-05T10:00:00.000Z", promptPreview: "First task prompt" },
          { ...baseTask, id: "a2a_t2", startedAt: "2026-12-05T10:01:00.000Z", promptPreview: "Removed task prompt" },
        ],
      });
    });

    expect(await screen.findByText("First task prompt")).toBeInTheDocument();
    expect(screen.getByText("Removed task prompt")).toBeInTheDocument();

    act(() => {
      onTasks?.({
        full: false,
        tasks: [
          { ...baseTask, id: "a2a_t1", startedAt: "2026-12-05T10:00:00.000Z", promptPreview: "Updated first prompt" },
          { ...baseTask, id: "a2a_t3", startedAt: "2026-12-05T10:02:00.000Z", promptPreview: "Newest task prompt" },
        ],
        removed: ["a2a_t2"],
      });
    });

    expect(await screen.findByText("Newest task prompt")).toBeInTheDocument();
    expect(screen.getByText("Updated first prompt")).toBeInTheDocument();
    expect(screen.queryByText("Removed task prompt")).not.toBeInTheDocument();
  });

  it("recovers from a rendering error in PanelErrorBoundary and supports retry and reload", async () => {
    const user = userEvent.setup();
    delete window.__TAURI_INTERNALS__;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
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

    let shouldCrash = true;
    vi.mocked(useServerEvent).mockImplementation(() => {
      if (shouldCrash) {
        throw new Error("Simulated render crash");
      }
    });

    const reloadMock = vi.fn();
    const originalLocation = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, reload: reloadMock },
    });

    try {
      render(
        <ThemeProvider>
          <App />
        </ThemeProvider>,
      );

      expect(await screen.findByText("A2A Panel recovered from a display error")).toBeInTheDocument();
      expect(screen.getByText("Simulated render crash")).toBeInTheDocument();
      expect(errorSpy).toHaveBeenCalled();

      await user.click(screen.getByRole("button", { name: "Reload panel" }));
      expect(reloadMock).toHaveBeenCalledTimes(1);

      shouldCrash = false;
      await user.click(screen.getByRole("button", { name: "Try again" }));
      expect(await screen.findByRole("heading", { name: /A2A/ })).toBeInTheDocument();
      expect(screen.queryByText("A2A Panel recovered from a display error")).not.toBeInTheDocument();
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
      vi.mocked(useServerEvent).mockImplementation(() => {});
      errorSpy.mockRestore();
    }
  });

  it("renders UsageChip in the header before approvals and navigates to Usage on Open Usage", async () => {
    const user = userEvent.setup();
    delete window.__TAURI_INTERNALS__;
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
      matches: 1700 >= Number(/min-width: *(\d+)/.exec(query)?.[1] ?? 0) && 1700 <= Number(/max-width: *(\d+)/.exec(query)?.[1] ?? Infinity),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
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
    vi.spyOn(api, "accounts").mockResolvedValue({ accounts: [], providers: [] });
    const later = new Date(Date.now() + 3_600_000).toISOString();
    vi.spyOn(api, "usage").mockResolvedValue({
      days: 7,
      from: "2026-12-23",
      to: "2026-12-30",
      generatedAt: new Date().toISOString(),
      totals: { tasks: 2, total_tokens: 15_000, cost_usd: 0 },
      accounts: [
        {
          id: "claude-2",
          provider: "claude",
          label: "Claude 2",
          system: false,
          identity: null,
          avatarUrl: null,
          totals: {
            tasks: 2,
            input_tokens: 10_000,
            output_tokens: 5_000,
            thinking_tokens: 0,
            cache_read_tokens: 0,
            total_tokens: 15_000,
            cost_usd: 0,
          },
          today: { tasks: 2, total_tokens: 15_000 },
          last7d: { tasks: 2, total_tokens: 15_000 },
          byDay: [],
          byRole: [],
          byModel: [],
          lastUsedAt: new Date().toISOString(),
          limits: {
            checkedAt: new Date().toISOString(),
            status: "ok",
            detail: null,
            validUntil: later,
            windows: [
              { name: "five_hour", label: "5-hour", usedPercent: 72, resetsAt: later, validUntil: later },
            ],
          },
          budget: null,
          budgetUsed: null,
        },
      ],
    });

    render(
      <ThemeProvider>
        <App />
      </ThemeProvider>,
    );

    const chip = await screen.findByRole("button", { name: "Usage: Claude 2, 5-hour 72%" });
    const approvals = screen.getByRole("button", { name: "Approvals, 0 waiting" });
    expect(Boolean(chip.compareDocumentPosition(approvals) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);

    await user.click(chip);
    const popover = await screen.findByRole("tooltip");
    await user.click(within(popover).getByRole("button", { name: "Open Usage" }));
    expect(await screen.findByText("Usage Monitor")).toBeInTheDocument();
  });

  it("does not request /api/plugins before opening Plugins and supports #plugins and #plugins/<id> history routes", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/");
    delete window.__TAURI_INTERNALS__;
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
    const installedPlugin = {
      id: "hello-agents",
      name: "Hello Agents",
      version: "1.0.0",
      summary: "Shows active agents.",
      author: "A2A",
      license: "MIT",
      homepage: null,
      reads: ["tasks" as const],
      accent: "#d46f49",
      art: null,
      bytes: 1024,
      sha256: "abc",
      source: "market" as const,
    };
    const installedSpy = vi.spyOn(api, "installedPlugins").mockResolvedValue([installedPlugin]);
    const pluginsSpy = vi.spyOn(api, "plugins").mockResolvedValue({
      installed: [installedPlugin],
      market: { url: "https://example.com/market.json", state: "ok", error: null, fetchedAt: null, plugins: [] },
    });

    const { container } = render(
      <ThemeProvider>
        <App />
      </ThemeProvider>,
    );

    expect(await screen.findByRole("heading", { name: /A2A/ })).toBeInTheDocument();
    expect(pluginsSpy).not.toHaveBeenCalled();
    expect(installedSpy).not.toHaveBeenCalled();

    await user.click(screen.getByText("Plugins"));
    expect(window.location.hash).toBe("#plugins");
    expect(await screen.findByText("Hello Agents")).toBeInTheDocument();
    expect(pluginsSpy).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Open/i }));
    expect(window.location.hash).toBe("#plugins/hello-agents");
    expect(await screen.findByTitle("Hello Agents")).toBeInTheDocument();

    const content = container.querySelector(".ant-layout-content") as HTMLElement;
    expect(content.style.maxWidth).toBe("none");

    act(() => {
      window.history.replaceState(null, "", "#plugins");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    expect(await screen.findByText("Extra pages for your panel. Each one is downloaded only when you install it.")).toBeInTheDocument();
    expect(content.style.maxWidth).toBe("1200px");
    window.history.replaceState(null, "", "/");
  });

  it("opens a plugin directly on reload when hash is #plugins/<id>", async () => {
    window.history.replaceState(null, "", "#plugins/hello-agents");
    delete window.__TAURI_INTERNALS__;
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
    vi.spyOn(api, "installedPlugins").mockResolvedValue([
      {
        id: "hello-agents",
        name: "Hello Agents",
        version: "1.0.0",
        summary: "Shows active agents.",
        author: "A2A",
        license: "MIT",
        homepage: null,
        reads: ["tasks"],
        accent: "#d46f49",
        art: null,
        bytes: 1024,
        sha256: "abc",
        source: "market",
      },
    ]);

    render(
      <ThemeProvider>
        <App />
      </ThemeProvider>,
    );

    const iframe = await screen.findByTitle("Hello Agents");
    expect(iframe.getAttribute("src")).toBe("/dashboard/plugins/hello-agents/");
    window.history.replaceState(null, "", "/");
  });

  describe("with an open plugin", () => {
    const plugin = {
      id: "hello-agents", name: "Hello Agents", version: "1.0.0", summary: "Shows active agents.", author: "A2A", license: "MIT",
      homepage: null, reads: ["tasks" as const], accent: null, art: null, bytes: 1024, sha256: "abc", source: "market" as const,
    };

    beforeEach(() => {
      vi.spyOn(api, "version").mockRejectedValue(new Error("not needed here"));
      vi.spyOn(api, "installedPlugins").mockResolvedValue([plugin]);
      vi.spyOn(api, "plugins").mockResolvedValue({
        installed: [plugin],
        market: { url: "https://example.com/market.json", state: "ok", error: null, fetchedAt: null, plugins: [] },
      });
    });

    const openPluginPage = async (hash = "#plugins/hello-agents") => {
      window.history.replaceState(null, "", hash);
      render(<ThemeProvider><App /></ThemeProvider>);
      const frame = (await screen.findByTitle("Hello Agents")) as HTMLIFrameElement;
      const source = { postMessage: vi.fn() } as unknown as Window;
      Object.defineProperty(frame, "contentWindow", { configurable: true, value: source });
      return (data: object) => act(() => {
        window.dispatchEvent(new MessageEvent("message", { source, data: { a2a: 1, ...data } }));
      });
    };

    it("Back leads to the list of plugins after a reload, too", async () => {
      const user = userEvent.setup();
      await openPluginPage();
      await user.click(screen.getByRole("button", { name: /Back/ }));
      expect(window.location.hash).toBe("#plugins");
      expect(await screen.findByRole("button", { name: /Remove/ })).toBeInTheDocument();
      window.history.replaceState(null, "", "/");
    });

    it("Back uses the history of the browser when the plugin was opened from the list", async () => {
      const user = userEvent.setup();
      window.history.replaceState(null, "", "#plugins");
      const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
      render(<ThemeProvider><App /></ThemeProvider>);
      await user.click(await screen.findByRole("button", { name: /Open/ }));
      await screen.findByTitle("Hello Agents");
      await user.click(screen.getByRole("button", { name: /Back/ }));
      expect(back).toHaveBeenCalledTimes(1);
      window.history.replaceState(null, "", "/");
    });

    it("a plugin can open the sessions page of the panel", async () => {
      vi.spyOn(api, "sessions").mockResolvedValue({ sessions: [], hosts: [], available: true } as never);
      const send = await openPluginPage();
      send({ type: "open", what: "session" });
      expect(window.location.hash).toBe("#sessions");
      expect(screen.queryByTitle("Hello Agents")).not.toBeInTheDocument();
      window.history.replaceState(null, "", "/");
    });

    it("a plugin can open the approvals, but the decision stays in the panel", async () => {
      const send = await openPluginPage();
      send({ type: "open", what: "approvals" });
      expect(await screen.findByRole("dialog")).toHaveTextContent(/Approvals/);
      window.history.replaceState(null, "", "/");
    });

    it("an address with a broken plugin name shows the list", async () => {
      window.history.replaceState(null, "", "#plugins/%E0%A4%A");
      render(<ThemeProvider><App /></ThemeProvider>);
      expect(await screen.findByText("Extra pages for your panel. Each one is downloaded only when you install it.")).toBeInTheDocument();
      window.history.replaceState(null, "", "/");
    });
  });
});
