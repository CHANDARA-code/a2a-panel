import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { VersionInfo } from "../api";
import { UpdateModal } from "../components/UpdateModal";

const base: VersionInfo = {
  name: "a2a-panel",
  current: "0.7.0",
  latest: "0.8.0",
  updateAvailable: true,
  checksEnabled: true,
  checkedAt: null,
  error: null,
  install: "npm-global",
  canUpdate: true,
  command: "npm install -g a2a-panel@0.8.0",
  downloadUrl: null,
  notesUrl: "https://example.test/notes",
  restart: "service",
  update: { state: "idle", version: null, output: "", error: null, startedAt: null, finishedAt: null },
};

function show(info: Partial<VersionInfo> = {}) {
  const onChange = vi.fn();
  render(
    <AntApp>
      <UpdateModal open info={{ ...base, ...info }} onClose={vi.fn()} onChange={onChange} />
    </AntApp>,
  );
  return onChange;
}

const updateNow = () => screen.queryByRole("button", { name: /Update now/ });

describe("UpdateModal", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("installs the update for a copy from npm and shows why it was refused", async () => {
    const onChange = show();
    const installing = { ...base, update: { ...base.update, state: "installing" as const } };
    vi.spyOn(api, "startUpdate").mockRejectedValueOnce(new Error("Wait until running work finishes")).mockResolvedValueOnce(installing);
    await userEvent.click(updateNow()!);
    expect((await screen.findAllByText("Wait until running work finishes")).length).toBeGreaterThan(0);
    expect(onChange).not.toHaveBeenCalled();
    await userEvent.click(updateNow()!);
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(installing));
  });

  it.each([
    ["homebrew", "brew update && brew upgrade --cask a2a-panel", "To update, run:", "Then quit A2A Panel and open it again."],
    ["docker", "docker compose pull && docker compose up -d", /on the computer with Docker/, "This also restarts the panel. Your data stays."],
    ["source", "git pull && npm run build:panel", /runs from a git clone/, "Then restart the server: a2a-panel server restart"],
  ] as const)("shows the command for a copy from %s", (install, command, before, afterwards) => {
    show({ install, command, canUpdate: false });
    expect(screen.getByText(command)).toBeInTheDocument();
    expect(screen.getByText(before)).toBeInTheDocument();
    expect(screen.getByText(afterwards)).toBeInTheDocument();
    expect(updateNow()).not.toBeInTheDocument();
  });

  it("links to the installers for the desktop app", () => {
    show({ install: "desktop", command: null, canUpdate: false, downloadUrl: "https://example.test/releases/latest" });
    expect(screen.getByRole("link", { name: /Download version 0\.8\.0/ })).toHaveAttribute("href", "https://example.test/releases/latest");
    expect(screen.getByText(/Your data stays/)).toBeInTheDocument();
    expect(updateNow()).not.toBeInTheDocument();
  });

  it("explains what to do when it does not know how the copy was installed", () => {
    show({ install: "other", command: null, canUpdate: false });
    expect(screen.getByText(/Update it with the tool you installed it with/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Download/ })).not.toBeInTheDocument();
    expect(updateNow()).not.toBeInTheDocument();
  });
});
