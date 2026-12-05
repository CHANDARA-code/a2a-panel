import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { api } from "../api";
import App from "../App";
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
});
