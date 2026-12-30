import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp, ConfigProvider } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as apiModule from "../api";
import type { Account, Session, SessionHost, SessionNote } from "../api";
import App from "../App";
import { SessionsView } from "../components/SessionsView";
import { useServerEvent } from "../events";
import { lightAntdTheme, ThemeProvider } from "../theme";

vi.mock("../events", () => ({
  useServerEvent: vi.fn(),
  useServerConnection: () => ({ connected: true, failed: false }),
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options: Record<string, unknown>;
    cols = 80;
    rows = 24;
    parser = {
      registerCsiHandler: () => ({ dispose: () => {} }),
      registerOscHandler: () => ({ dispose: () => {} }),
    };
    constructor(options: Record<string, unknown> = {}) {
      this.options = options;
    }
    loadAddon() {}
    registerCharacterJoiner(handler: (text: string) => [number, number][]) {
      if (!this.options.allowProposedApi) throw new Error("allowProposedApi is off");
      return handler("").length;
    }
    open() {}
    onData() {
      return { dispose: () => {} };
    }
    reset() {}
    write() {}
    dispose() {}
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
    dispose() {}
  },
}));

vi.mock("@xterm/xterm/css/xterm.css", () => ({}));

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    id: "s-1",
    name: "Default session",
    kind: "claude",
    account: "claude-main",
    workspace: "/Users/dev/app",
    host: null,
    goal: "Fix failing tests",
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
    startedAt: "2026-12-28T10:00:00.000Z",
    updatedAt: "2026-12-28T10:05:00.000Z",
    stoppedAt: null,
    resumable: true,
    ...overrides,
  };
}

const SAMPLE_ACCOUNTS: Account[] = [
  {
    id: "claude-main",
    provider: "claude",
    label: "Work Claude",
    system: false,
    model: null,
    createdAt: null,
    signedInHere: true,
    status: { state: "signed-in", detail: "", email: "dev@example.com", plan: "Pro", checkedAt: null, warning: null },
    usage: { tasks: 1, total_tokens: 100 },
  },
  {
    id: "codex-1",
    provider: "codex",
    label: "Codex Account",
    system: false,
    model: null,
    createdAt: null,
    signedInHere: true,
    status: { state: "signed-in", detail: "", email: "codex@example.com", plan: null, checkedAt: null, warning: null },
    usage: { tasks: 0, total_tokens: 0 },
  },
  {
    id: "agy-1",
    provider: "agy",
    label: "Antigravity Main",
    system: false,
    model: null,
    createdAt: null,
    signedInHere: true,
    status: { state: "signed-in", detail: "", email: null, plan: null, checkedAt: null, warning: null },
    usage: { tasks: 0, total_tokens: 0 },
  },
];

const SAMPLE_HOSTS: SessionHost[] = [{ label: "build-box", target: "dev@build.local" }];

function renderView(isMobile = false, onSessionsChange?: (sessions: Session[]) => void) {
  return render(
    <ThemeProvider>
      <ConfigProvider theme={lightAntdTheme}>
        <AntApp>
          <SessionsView isMobile={isMobile} onSessionsChange={onSessionsChange} />
        </AntApp>
      </ConfigProvider>
    </ThemeProvider>,
  );
}

describe("SessionsView", () => {
  const sseHandlers = new Map<string, (data: unknown) => void>();

  beforeEach(() => {
    sseHandlers.clear();
    vi.mocked(useServerEvent).mockImplementation((name, handler) => {
      sseHandlers.set(name, handler as (data: unknown) => void);
    });
    vi.spyOn(apiModule, "streamSession").mockResolvedValue(undefined);
    vi.spyOn(apiModule.api, "accounts").mockResolvedValue({ accounts: SAMPLE_ACCOUNTS, providers: [] });
    vi.spyOn(apiModule.api, "workspaces").mockResolvedValue(["/Users/dev/app", "/Users/dev/api"]);
    vi.spyOn(apiModule.api, "sessionNotes").mockResolvedValue([]);
    vi.spyOn(apiModule.api, "markSessionSeen").mockResolvedValue(makeSession({ state: "idle" }));
  });

  afterEach(() => {
    window.location.hash = "";
    localStorage.clear();
  });

  it("sorts waiting sessions first, renders all 7 states, filters with counts, and responds to SSE updates", async () => {
    const user = userEvent.setup();
    const sessions: Session[] = [
      makeSession({ id: "s-stopped", name: "Old stopped", state: "stopped", updatedAt: "2026-12-28T10:09:00.000Z" }),
      makeSession({ id: "s-work", name: "Active agent", state: "working", estimated: true, updatedAt: "2026-12-28T10:08:00.000Z" }),
      makeSession({ id: "s-wait", name: "Needs approval", state: "blocked", host: "build-box", updatedAt: "2026-12-28T10:01:00.000Z" }),
      makeSession({ id: "s-start", name: "Booting shell", kind: "shell", account: null, state: "starting", updatedAt: "2026-12-28T10:07:00.000Z" }),
      makeSession({ id: "s-idle", name: "Quiet codex", kind: "codex", account: "codex-1", state: "idle", updatedAt: "2026-12-28T10:06:00.000Z" }),
      makeSession({ id: "s-done", name: "Done agy", kind: "agy", account: "agy-1", state: "done", updatedAt: "2026-12-28T10:05:00.000Z" }),
      makeSession({ id: "s-err", name: "Broken run", state: "error", updatedAt: "2026-12-28T10:04:00.000Z" }),
    ];

    vi.spyOn(apiModule.api, "sessions").mockResolvedValue({
      supported: true,
      reason: null,
      sessions,
      hosts: SAMPLE_HOSTS,
    });

    renderView();

    expect(await screen.findByText("All 7")).toBeInTheDocument();
    expect(screen.getByText("Waiting 1")).toBeInTheDocument();
    expect(screen.getByText("Working 2")).toBeInTheDocument();
    expect(screen.getByText("Stopped 1")).toBeInTheDocument();

    const cards = screen.getAllByRole("button").filter((el) => el.hasAttribute("aria-pressed"));
    expect(cards.map((c) => c.textContent)).toEqual([
      expect.stringContaining("Needs approval"),
      expect.stringContaining("Active agent"),
      expect.stringContaining("Booting shell"),
      expect.stringContaining("Quiet codex"),
      expect.stringContaining("Done agy"),
      expect.stringContaining("Broken run"),
      expect.stringContaining("Old stopped"),
    ]);

    expect(screen.getAllByText("Waiting for you").length).toBeGreaterThan(0);
    expect(screen.getByText("Starting")).toBeInTheDocument();
    expect(screen.getByText("Working")).toBeInTheDocument();
    expect(screen.getByText("Idle")).toBeInTheDocument();
    expect(screen.getByText("Finished")).toBeInTheDocument();
    expect(screen.getByText("Failed")).toBeInTheDocument();
    expect(screen.getByText("Stopped")).toBeInTheDocument();
    expect(screen.getAllByText("build-box").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Work Claude").length).toBeGreaterThan(0);

    await user.hover(screen.getByText("Working"));
    expect(await screen.findByText("Estimated from screen activity")).toBeInTheDocument();

    await user.click(screen.getByText("Waiting 1"));
    expect(screen.queryByText("Old stopped")).not.toBeInTheDocument();
    expect(screen.getAllByText("Needs approval").length).toBeGreaterThan(0);

    await user.click(screen.getByText("Working 2"));
    expect(screen.getByText("Active agent")).toBeInTheDocument();
    expect(screen.getByText("Booting shell")).toBeInTheDocument();
    expect(screen.queryByText("Old stopped")).not.toBeInTheDocument();

    await user.click(screen.getByText("Stopped 1"));
    expect(screen.getByText("Old stopped")).toBeInTheDocument();
    expect(screen.queryByText("Active agent")).not.toBeInTheDocument();

    act(() => {
      sseHandlers.get("sessions")?.({
        sessions: [makeSession({ id: "s-live", name: "Streamed session", state: "working" })],
      });
    });

    await waitFor(() => expect(screen.getByText("No sessions match this filter.")).toBeInTheDocument());
    await user.click(screen.getByText("All 1"));
    expect(screen.getByText("Streamed session")).toBeInTheDocument();
  });

  it("shows empty state, unsupported info alert with disabled New session, and load errors", async () => {
    vi.spyOn(apiModule.api, "sessions").mockResolvedValueOnce({
      supported: false,
      reason: "node-pty is not available on this platform.",
      sessions: [],
      hosts: [],
    });

    const { unmount } = renderView();

    expect(await screen.findByText("Sessions are not available.")).toBeInTheDocument();
    expect(screen.getByText("node-pty is not available on this platform.")).toBeInTheDocument();
    expect(screen.getByText(/Sessions are live terminals/i)).toBeInTheDocument();

    const newButtons = screen.getAllByRole("button", { name: /New session/i });
    expect(newButtons.length).toBe(2);
    for (const button of newButtons) {
      expect(button).toBeDisabled();
    }

    unmount();

    vi.spyOn(apiModule.api, "sessions").mockRejectedValueOnce(new Error("Backend offline"));
    renderView();
    expect(await screen.findByText("Backend offline")).toBeInTheDocument();
  });

  it("supports Stop, Resume, Rename, Edit goal, Delete, and Let agents type here with error handling", async () => {
    const user = userEvent.setup();
    const shellSession = makeSession({
      id: "s-shell",
      name: "Local shell",
      kind: "shell",
      account: null,
      state: "working",
      allowAgentInput: false,
      resumable: true,
    });
    const localAgentSession = makeSession({
      id: "s-local-agent",
      name: "Local Claude",
      kind: "claude",
      host: null,
      state: "working",
    });

    vi.spyOn(apiModule.api, "sessions").mockResolvedValue({
      supported: true,
      reason: null,
      sessions: [shellSession, localAgentSession],
      hosts: SAMPLE_HOSTS,
    });

    const stopSpy = vi
      .spyOn(apiModule.api, "stopSession")
      .mockRejectedValueOnce(new Error("Stop failed"))
      .mockResolvedValueOnce({ ...shellSession, state: "stopped", resumable: true });
    const resumeSpy = vi
      .spyOn(apiModule.api, "resumeSession")
      .mockRejectedValueOnce(new Error("Resume failed"))
      .mockResolvedValueOnce({ ...shellSession, state: "working", startedAt: "2026-12-28T11:00:00.000Z" });
    const updateSpy = vi
      .spyOn(apiModule.api, "updateSession")
      .mockResolvedValueOnce({ ...shellSession, allowAgentInput: true })
      .mockRejectedValueOnce(new Error("Toggle failed"))
      .mockResolvedValueOnce({ ...shellSession, name: "Renamed shell", allowAgentInput: true })
      .mockResolvedValueOnce({ ...shellSession, name: "Renamed shell", goal: "New goal", allowAgentInput: true });
    const deleteSpy = vi
      .spyOn(apiModule.api, "deleteSession")
      .mockRejectedValueOnce(new Error("Delete failed"))
      .mockResolvedValueOnce({ ok: true });

    renderView();

    expect(await screen.findByText("Let agents type here")).toBeInTheDocument();
    expect(screen.getByText("Other agent sessions can then run commands in this terminal without asking you.")).toBeInTheDocument();

    const agentSwitch = screen.getByRole("switch", { name: "Let agents type here" });
    expect(agentSwitch).not.toBeChecked();
    await user.click(agentSwitch);
    await waitFor(() => expect(updateSpy).toHaveBeenCalledWith("s-shell", { allowAgentInput: true }));

    await user.click(agentSwitch);
    expect(await screen.findByText("Toggle failed")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Rename session" }));
    const renameInput = await screen.findByLabelText("Session name");
    await user.clear(renameInput);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Enter a name for this session.")).toBeInTheDocument();
    await user.type(renameInput, "Renamed shell");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(updateSpy).toHaveBeenCalledWith("s-shell", { name: "Renamed shell" }));

    await user.click(screen.getByRole("button", { name: "Edit goal" }));
    const goalInput = await screen.findByLabelText("Session goal");
    await user.clear(goalInput);
    await user.type(goalInput, "New goal");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(updateSpy).toHaveBeenCalledWith("s-shell", { goal: "New goal" }));

    expect(screen.queryByRole("button", { name: "Delete session" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Stop session" }));
    const stopPop = await screen.findByText("Stop this session?");
    const stopPopover = stopPop.closest(".ant-popover") as HTMLElement;
    await user.click(within(stopPopover).getByRole("button", { name: "Stop" }));
    expect(await screen.findByText("Stop failed")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Stop session" }));
    const stopPop2 = await screen.findByText("Stop this session?");
    const stopPopover2 = stopPop2.closest(".ant-popover") as HTMLElement;
    await user.click(within(stopPopover2).getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(stopSpy).toHaveBeenCalledTimes(2));

    expect(await screen.findByRole("button", { name: "Resume session" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Resume session" }));
    expect(await screen.findByText("Resume failed")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Delete session" }));
    const delPop = await screen.findByText("Delete this session?");
    const delPopover = delPop.closest(".ant-popover") as HTMLElement;
    await user.click(within(delPopover).getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("Delete failed")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Resume session" }));
    await waitFor(() => expect(resumeSpy).toHaveBeenCalledTimes(2));

    vi.spyOn(apiModule.api, "stopSession").mockResolvedValueOnce({ ...shellSession, state: "stopped", resumable: false });
    await user.click(screen.getByRole("button", { name: "Stop session" }));
    const stopPop3 = await screen.findByText("Stop this session?");
    await user.click(within(stopPop3.closest(".ant-popover") as HTMLElement).getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Resume session" })).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "Delete session" }));
    const delPop2 = await screen.findByText("Delete this session?");
    await user.click(within(delPop2.closest(".ant-popover") as HTMLElement).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledTimes(2));

    const localCard = screen.getByText("Local Claude").closest('[role="button"]') as HTMLElement;
    fireEvent.keyDown(localCard, { key: "Enter" });
    await waitFor(() => expect(screen.queryByText("Let agents type here")).not.toBeInTheDocument());
  });

  it("creates new agent and shell sessions through the New session dialog", async () => {
    const user = userEvent.setup();
    vi.spyOn(apiModule.api, "sessions").mockResolvedValue({
      supported: true,
      reason: null,
      sessions: [],
      hosts: SAMPLE_HOSTS,
    });
    const createdAgent = makeSession({ id: "s-new-agent", name: "Fix checkout", autonomy: "auto" });
    const createdShell = makeSession({ id: "s-new-shell", name: "Ops shell", kind: "shell", account: null });
    const createSpy = vi
      .spyOn(apiModule.api, "createSession")
      .mockRejectedValueOnce(new Error("Could not spawn PTY"))
      .mockResolvedValueOnce(createdAgent)
      .mockResolvedValueOnce(createdShell);

    renderView();

    const headerNewButton = (await screen.findAllByRole("button", { name: /New session/i }))[0];
    await user.click(headerNewButton);

    const dialog = await screen.findByRole("dialog", { name: "New session" });
    expect(within(dialog).getByLabelText("Account")).toBeInTheDocument();
    const modes = () => within(within(dialog).getByRole("radiogroup", { name: "Mode" })).getAllByRole("radio");
    expect(within(dialog).getByRole("radio", { name: /^Manual/ })).toBeChecked();
    expect(modes()).toHaveLength(5);

    await user.click(within(dialog).getByRole("button", { name: "Start session" }));
    expect(await within(dialog).findByText("Enter the folder path.")).toBeInTheDocument();

    fireEvent.mouseDown(within(dialog).getByLabelText("Account"));
    expect((await screen.findAllByText("claude-main")).length).toBeGreaterThan(0);

    expect(within(dialog).queryByText(/Antigravity edits files without asking/)).not.toBeInTheDocument();
    await user.click(within(dialog).getByText("Antigravity"));
    expect(await within(dialog).findByRole("radio", { name: /^Accept edits/ })).toBeChecked();
    expect(modes()).toHaveLength(4);
    await user.click(within(dialog).getByText("Claude Code"));

    await user.click(await within(dialog).findByRole("radio", { name: /^Everything without asking/ }));
    fireEvent.mouseDown(within(dialog).getByLabelText("Effort"));
    await user.click(await screen.findByTitle("Extra high"));
    expect(
      await within(dialog).findByText("This agent can edit files and run commands without asking for your approval first."),
    ).toBeInTheDocument();

    await user.type(within(dialog).getByLabelText("Folder"), "/Users/dev/app");
    fireEvent.mouseDown(within(dialog).getByLabelText("Computer"));
    await user.click(await screen.findByText("build-box (dev@build.local)"));
    await user.type(within(dialog).getByLabelText("Name"), "Fix checkout");
    await user.type(within(dialog).getByLabelText("Goal"), "Repair payment webhook");
    await user.type(within(dialog).getByLabelText("First message"), "Please inspect webhook.ts");

    await user.click(within(dialog).getByRole("button", { name: "Start session" }));
    expect(await within(dialog).findByText("Could not spawn PTY")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Start session" }));
    await waitFor(() =>
      expect(createSpy).toHaveBeenLastCalledWith({
        name: "Fix checkout",
        kind: "claude",
        account: "claude-main",
        workspace: "/Users/dev/app",
        host: "build-box",
        goal: "Repair payment webhook",
        autonomy: "auto",
        effort: "xhigh",
        prompt: "Please inspect webhook.ts",
      }),
    );

    await user.click(screen.getAllByRole("button", { name: /New session/i })[0]);
    const dialog2 = await screen.findByRole("dialog", { name: "New session" });
    await user.click(within(dialog2).getByText("Shell"));
    expect(within(dialog2).queryByLabelText("Account")).not.toBeInTheDocument();

    await user.type(within(dialog2).getByLabelText("Folder"), "/tmp");
    await user.type(within(dialog2).getByLabelText("Name"), "Ops shell");
    await user.click(within(dialog2).getByRole("button", { name: "Start session" }));

    await waitFor(() =>
      expect(createSpy).toHaveBeenLastCalledWith({
        name: "Ops shell",
        kind: "shell",
        account: null,
        workspace: "/tmp",
        host: null,
        goal: undefined,
        autonomy: "ask",
        prompt: undefined,
      }),
    );
  });

  it("manages shared folder notes and SSH computers", async () => {
    const user = userEvent.setup();
    const initialNote: SessionNote = {
      id: "n-1",
      at: "2026-12-28T10:00:00.000Z",
      from: "claude-main",
      text: "Database runs on port 5433.",
    };
    const addedNote: SessionNote = {
      id: "n-2",
      at: "2026-12-28T10:05:00.000Z",
      from: "user",
      text: "Run migrations first.",
    };

    vi.spyOn(apiModule.api, "sessions").mockResolvedValue({
      supported: true,
      reason: null,
      sessions: [makeSession()],
      hosts: SAMPLE_HOSTS,
    });
    vi.spyOn(apiModule.api, "sessionNotes").mockResolvedValue([initialNote]);
    const addNoteSpy = vi
      .spyOn(apiModule.api, "createSessionNote")
      .mockRejectedValueOnce(new Error("Note save failed"))
      .mockResolvedValueOnce(addedNote);
    const delNoteSpy = vi
      .spyOn(apiModule.api, "deleteSessionNote")
      .mockRejectedValueOnce(new Error("Note delete failed"))
      .mockResolvedValueOnce({ ok: true });
    const hostsSpy = vi
      .spyOn(apiModule.api, "saveSessionHosts")
      .mockRejectedValueOnce(new Error("Host save failed"))
      .mockResolvedValueOnce([...SAMPLE_HOSTS, { label: "gpu-node", target: "gpu-alias" }])
      .mockResolvedValueOnce([{ label: "gpu-node", target: "gpu-alias" }]);

    renderView();

    expect(await screen.findByText("Database runs on port 5433.")).toBeInTheDocument();

    const noteInput = screen.getByLabelText("New folder note");
    await user.type(noteInput, "Run migrations first.");
    await user.click(screen.getByRole("button", { name: /Add note/i }));
    expect(await screen.findByText("Note save failed")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Add note/i }));
    await waitFor(() => expect(addNoteSpy).toHaveBeenCalledWith("/Users/dev/app", "Run migrations first."));
    expect(await screen.findByText("Run migrations first.")).toBeInTheDocument();

    const deleteButtons = screen.getAllByRole("button", { name: "Delete note" });
    await user.click(deleteButtons[0]);
    expect(await screen.findByText("Note delete failed")).toBeInTheDocument();

    await user.click(deleteButtons[0]);
    await waitFor(() => expect(delNoteSpy).toHaveBeenCalledWith("n-2"));
    await waitFor(() => expect(screen.queryByText("Run migrations first.")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: /SSH computers/i }));
    const hostsDialog = await screen.findByRole("dialog", { name: "SSH computers" });
    expect(within(hostsDialog).getByText("Uses your existing SSH keys. Passwords are never stored.")).toBeInTheDocument();
    expect(within(hostsDialog).getByText("build-box")).toBeInTheDocument();

    await user.click(within(hostsDialog).getByRole("button", { name: /Add computer/i }));
    expect(await within(hostsDialog).findByText("Enter a label for this computer.")).toBeInTheDocument();

    await user.type(within(hostsDialog).getByLabelText("Label"), "build box");
    expect(await within(hostsDialog).findByText(/Use only letters, digits, dots, dashes and underscores/)).toBeInTheDocument();
    await user.clear(within(hostsDialog).getByLabelText("Label"));
    await user.type(within(hostsDialog).getByLabelText("Label"), "build-box");
    await user.type(within(hostsDialog).getByLabelText("Target"), "other@build.local");
    await user.click(within(hostsDialog).getByRole("button", { name: /Add computer/i }));
    expect(await within(hostsDialog).findByText("A computer with that label is already saved.")).toBeInTheDocument();

    await user.clear(within(hostsDialog).getByLabelText("Label"));
    await user.clear(within(hostsDialog).getByLabelText("Target"));
    await user.type(within(hostsDialog).getByLabelText("Label"), "gpu-node");
    await user.type(within(hostsDialog).getByLabelText("Target"), "gpu-alias");
    await user.click(within(hostsDialog).getByRole("button", { name: /Add computer/i }));
    expect(await within(hostsDialog).findByText("Host save failed")).toBeInTheDocument();

    await user.click(within(hostsDialog).getByRole("button", { name: /Add computer/i }));
    await waitFor(() =>
      expect(hostsSpy).toHaveBeenCalledWith([
        { label: "build-box", target: "dev@build.local" },
        { label: "gpu-node", target: "gpu-alias" },
      ]),
    );

    await user.click(within(hostsDialog).getByRole("button", { name: "Remove build-box" }));
    await waitFor(() => expect(hostsSpy).toHaveBeenLastCalledWith([{ label: "gpu-node", target: "gpu-alias" }]));
  });

  it("supports mobile navigation between list and terminal and opens mobile New session drawer", async () => {
    const user = userEvent.setup();
    vi.spyOn(apiModule.api, "sessions").mockResolvedValue({
      supported: true,
      reason: null,
      sessions: [makeSession({ id: "s-mob", name: "Mobile session" })],
      hosts: [],
    });

    renderView(true);

    const card = (await screen.findByText("Mobile session")).closest('[role="button"]') as HTMLElement;
    await user.click(card);
    expect(await screen.findByRole("button", { name: /All sessions/i })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /All sessions/i }));
    expect(await screen.findByText("All 1")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /New session/i }));
    expect(await screen.findByText("Start session")).toBeInTheDocument();
  });

  it("wires #sessions navigation right after Tasks in App with a badge counting waiting sessions", async () => {
    const user = userEvent.setup();
    vi.spyOn(apiModule.api, "version").mockResolvedValue({
      name: "a2a-panel",
      current: "0.7.0",
      latest: "0.7.0",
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
    vi.spyOn(apiModule.api, "sessions").mockResolvedValue({
      supported: true,
      reason: null,
      sessions: [
        makeSession({ id: "s-b1", name: "Blocked 1", state: "blocked" }),
        makeSession({ id: "s-b2", name: "Blocked 2", state: "blocked" }),
        makeSession({ id: "s-w1", name: "Working 1", state: "working" }),
      ],
      hosts: [],
    });

    window.location.hash = "#sessions";
    render(
      <ThemeProvider>
        <App />
      </ThemeProvider>,
    );

    expect(await screen.findByText("Blocked 1")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();

    act(() => {
      sseHandlers.get("sessions")?.({
        sessions: [makeSession({ id: "s-b1", name: "Blocked 1", state: "blocked" })],
      });
    });
    expect(await screen.findByText("1")).toBeInTheDocument();

    await user.click(screen.getByText("Tasks"));
    expect(window.location.hash).toBe("");
    await user.click(screen.getByText("Sessions"));
    expect(window.location.hash).toBe("#sessions");
  });
});
