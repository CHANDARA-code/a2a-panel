import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { VersionInfo } from "../api";
import { VersionLabel } from "../components/VersionLabel";

const base: VersionInfo = {
  name: "a2a-panel",
  current: "0.7.0",
  latest: "0.7.0",
  updateAvailable: false,
  checksEnabled: true,
  checkedAt: new Date(Date.now() - 5 * 60000).toISOString(),
  error: null,
  install: "npm-global",
  canUpdate: false,
  command: null,
  notesUrl: "https://example.test/notes",
  restart: "service",
  update: { state: "idle", version: null, output: "", error: null, startedAt: null, finishedAt: null },
};

async function show(info: Partial<VersionInfo> = {}, isMobile = false) {
  const onChange = vi.fn();
  const onUpdate = vi.fn();
  render(
    <AntApp>
      <VersionLabel info={{ ...base, ...info }} uptime="3h" isMobile={isMobile} onChange={onChange} onUpdate={onUpdate} />
    </AntApp>,
  );
  const label = screen.getByRole("button", { name: /a2a-panel version/ });
  await userEvent.click(label);
  await screen.findByText("Running");
  return { label, onChange, onUpdate };
}

describe("VersionLabel", () => {
  afterEach(() => {
    delete window.__TAURI_INTERNALS__;
    vi.restoreAllMocks();
  });

  it("shows the running version, how it was installed and that it is up to date", async () => {
    const { label } = await show();
    expect(label).toHaveTextContent("v0.7.0");
    expect(screen.getByText("Latest release")).toBeInTheDocument();
    expect(screen.getByText("npm")).toBeInTheDocument();
    expect(screen.getByText("3h")).toBeInTheDocument();
    expect(screen.getByText("Up to date")).toBeInTheDocument();
    expect(screen.getByText("Checked 5m ago")).toBeInTheDocument();
    expect(screen.queryByText("Test version")).not.toBeInTheDocument();
    expect(screen.queryByText("Desktop app")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /What's new/ })).toHaveAttribute("href", "https://example.test/notes");
  });

  it("marks a test version that is newer than the latest release", async () => {
    const { label } = await show({ current: "0.7.0-rc.1", latest: "0.5.2", install: "docker" }, true);
    expect(label).toHaveTextContent("a2a-panel 0.7.0-rc.1");
    expect(screen.getByText("Test version")).toBeInTheDocument();
    expect(screen.getByText("0.5.2")).toBeInTheDocument();
    expect(screen.getByText("Docker")).toBeInTheDocument();
    expect(screen.getByText("Newer than the latest release")).toBeInTheDocument();
  });

  it("offers an available update and opens the update window", async () => {
    const { onUpdate } = await show({ latest: "0.8.0", updateAvailable: true, canUpdate: true });
    expect(screen.getByText("Version 0.8.0 is available")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Check for updates/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Update$/ }));
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });

  it("checks for updates on request and reports a failed check", async () => {
    const { onChange } = await show();
    const next = { ...base, latest: "0.8.0", updateAvailable: true };
    const version = vi.spyOn(api, "version").mockResolvedValueOnce(next).mockRejectedValueOnce(new Error("No connection"));
    await userEvent.click(screen.getByRole("button", { name: /Check for updates/ }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(next));
    expect(version).toHaveBeenCalledWith(true);
    await userEvent.click(screen.getByRole("button", { name: /Check for updates/ }));
    expect(await screen.findByText("No connection")).toBeInTheDocument();
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ checksEnabled: false, latest: null, checkedAt: null }, "Update checks are off in Settings", false],
    [{ error: "The npm registry answered 500", latest: null }, "Could not check for updates: The npm registry answered 500", true],
    [{ latest: null, checkedAt: null, install: null, notesUrl: null }, "Not checked for updates yet", true],
  ])("explains why the newest version is unknown", async (info, text, canCheck) => {
    await show(info);
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByText("Latest release")).not.toBeInTheDocument();
    expect(screen.queryAllByRole("button", { name: /Check for updates/ })).toHaveLength(canCheck ? 1 : 0);
  });

  it("also shows the version of the desktop app", async () => {
    window.__TAURI_INTERNALS__ = { invoke: vi.fn().mockResolvedValue({ version: "0.6.0" }) };
    await show();
    await act(async () => {});
    expect(screen.getByText("Desktop app")).toBeInTheDocument();
    expect(screen.getByText("0.6.0")).toBeInTheDocument();
  });
});
