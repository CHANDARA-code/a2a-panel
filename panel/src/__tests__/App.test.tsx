import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { api } from "../api";
import App from "../App";
import { useServerEvent } from "../events";
import { ThemeProvider } from "../theme";

vi.mock("../events", () => ({
  useServerEvent: vi.fn(),
  useServerConnection: () => ({ connected: true, failed: false }),
}));

describe("App shell (Web + Desktop)", () => {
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

    expect(await screen.findByText(/A2A/i)).toBeInTheDocument();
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
      expect(await screen.findByText(/A2A/i)).toBeInTheDocument();
      expect(screen.queryByText("A2A Panel recovered from a display error")).not.toBeInTheDocument();
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
      vi.mocked(useServerEvent).mockImplementation(() => {});
      errorSpy.mockRestore();
    }
  });
});
