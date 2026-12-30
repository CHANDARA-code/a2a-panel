import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MiniAppApi } from "../api/calls";
import { ApiError } from "../api/resilience";
import { NewScreen } from "../components/NewScreen";
import { OverviewScreen } from "../components/OverviewScreen";
import { RunDetailScreen } from "../components/RunDetailScreen";
import { TaskDetailScreen } from "../components/TaskDetailScreen";
import { formatCountdown, formatDuration, formatShortTime, statusLabel } from "../components/format";
import type { Approval, Options, Run, Task, TaskDetail } from "../types";

const sampleOptions: Options = {
  roles: [
    { id: "engineer", name: "Engineer" },
    { id: "reviewer", name: "Reviewer" },
  ],
  accounts: [{ id: "acc-1", label: "Work Claude", provider: "claude", ready: true }],
  teams: [{ id: "team-1", name: "Core Team", workspace: "/repo" }],
  workspaces: [{ path: "/repo", name: "a2a-panel" }],
  modes: ["accept-edits", "plan"],
  efforts: ["low", "medium", "high"],
};

const sampleApproval: Approval = {
  id: "apr-new",
  kind: "start-task",
  state: "pending",
  risk: "normal",
  title: "Start task",
  facts: [],
  details: "Write tests",
  source: "mini-app",
  requestedBy: "Alice",
  createdAt: "2026-12-30T10:00:00.000Z",
  expiresAt: "2026-12-30T10:15:00.000Z",
  decidedBy: null,
  decidedAt: null,
  result: null,
  error: null,
  fingerprint: "fp-new",
};

function makeMockApi(overrides: Partial<MiniAppApi> = {}): MiniAppApi {
  return {
    signIn: vi.fn(),
    signOut: vi.fn(),
    fetchState: vi.fn(),
    fetchOptions: vi.fn().mockResolvedValue(sampleOptions),
    fetchUsage: vi.fn(),
    fetchTaskDetail: vi.fn(),
    fetchSessionScreen: vi.fn(),
    renameSession: vi.fn(),
    renameConversation: vi.fn(),
    fetchConversations: vi.fn().mockResolvedValue({ revision: "none", conversations: [] }),
    fetchConversation: vi.fn(),
    createRequest: vi.fn().mockResolvedValue(sampleApproval),
    decideApproval: vi.fn(),
    sendMessage: vi.fn().mockResolvedValue({ delivered: true }),
    unlockTerminals: vi.fn(),
    lockTerminals: vi.fn(),
    ...overrides,
  };
}

describe("NewScreen", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("hides start-work form when startWork is false and shows startWorkReason", () => {
    const api = makeMockApi();
    render(
      <NewScreen
        permissions={{
          startWork: false,
          startWorkReason: "Paused while away from desk.",
          terminals: "off",
        }}
        api={api}
        onApprovalCreated={vi.fn()}
      />,
    );

    expect(screen.getByText("Paused while away from desk.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "One agent" })).not.toBeInTheDocument();
    expect(api.fetchOptions).not.toHaveBeenCalled();
  });

  it("creates start-task and start-team requests without starting directly, and sends leader messages", async () => {
    const api = makeMockApi();
    const onApprovalCreated = vi.fn();

    render(
      <NewScreen
        permissions={{ startWork: true, startWorkReason: null, terminals: "unlocked" }}
        api={api}
        onApprovalCreated={onApprovalCreated}
      />,
    );

    await waitFor(() => {
      expect(screen.getByLabelText("Role")).toBeInTheDocument();
    });

    expect((screen.getByLabelText("Account") as HTMLSelectElement).value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.change(screen.getByLabelText("Mode"), { target: { value: "plan" } });
    fireEvent.change(screen.getByLabelText("Effort"), { target: { value: "high" } });
    fireEvent.change(screen.getByLabelText("Prompt"), {
      target: { value: "Check build output" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    await waitFor(() => {
      expect(api.createRequest).toHaveBeenCalledWith({
        kind: "start-task",
        params: {
          role: "engineer",
          workspace: "/repo",
          prompt: "Check build output",
          mode: "plan",
          effort: "high",
        },
      });
    });
    expect(api.decideApproval).not.toHaveBeenCalled();
    expect(onApprovalCreated).toHaveBeenCalledWith(sampleApproval);

    fireEvent.click(screen.getByRole("button", { name: "Team" }));
    fireEvent.change(screen.getByLabelText("Goal"), { target: { value: "Ship release" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    await waitFor(() => {
      expect(api.createRequest).toHaveBeenCalledWith({
        kind: "start-team",
        params: {
          teamId: "team-1",
          goal: "Ship release",
        },
      });
    });

    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Please pause soon" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => {
      expect(api.sendMessage).toHaveBeenCalledWith("Please pause soon", expect.any(String));
      expect(screen.getByText("Message sent to your team leader.")).toBeInTheDocument();
    });
  });

  it("keeps the confirmation of a sent message in view while the phone keyboard closes", async () => {
    const viewport = new EventTarget();
    const revealed: string[] = [];
    vi.stubGlobal("visualViewport", viewport);
    Element.prototype.scrollIntoView = function () {
      revealed.push(this.textContent ?? "");
    };
    try {
      render(
        <NewScreen
          permissions={{ startWork: true, startWorkReason: null, terminals: "off" }}
          api={makeMockApi()}
          onApprovalCreated={vi.fn()}
        />,
      );
      fireEvent.change(await screen.findByLabelText("Message"), { target: { value: "Check the footer" } });
      expect(revealed).toEqual([]);
      fireEvent.click(screen.getByRole("button", { name: "Send message" }));
      await screen.findByText("Message sent to your team leader.");
      await waitFor(() => expect(revealed).toEqual(["Message sent to your team leader."]));
      viewport.dispatchEvent(new Event("resize"));
      expect(revealed).toHaveLength(2);
      cleanup();
      viewport.dispatchEvent(new Event("resize"));
      expect(revealed).toHaveLength(2);
    } finally {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
      vi.unstubAllGlobals();
    }
  });
});

describe("Overview, TaskDetail, and RunDetail screens", () => {
  it("renders empty state and active/finished lists in OverviewScreen", () => {
    const onOpenTask = vi.fn();
    const onOpenRun = vi.fn();
    const server = {
      version: "2.1.0",
      startedAt: new Date(Date.now() - 125_000).toISOString(),
      running: 1,
      limit: 6,
    };

    const { rerender } = render(
      <OverviewScreen
        server={server}
        tasks={[]}
        runs={[]}
        onOpenTask={onOpenTask}
        onOpenRun={onOpenRun}
      />,
    );
    expect(screen.getByText("1 of 6 running")).toBeInTheDocument();
    expect(screen.getByText("v2.1.0")).toBeInTheDocument();
    expect(screen.getByText("Nothing running yet")).toBeInTheDocument();

    const runningTask: Task = {
      id: "t-run",
      role: "Engineer",
      account: "Work",
      provider: "claude",
      status: "running",
      startedAt: new Date(Date.now() - 30_000).toISOString(),
      finishedAt: null,
      preview: "Running tests",
      cancellable: true,
      error: null,
    };
    const doneTask: Task = {
      ...runningTask,
      id: "t-done",
      role: "Reviewer",
      status: "completed",
      finishedAt: new Date().toISOString(),
      cancellable: false,
    };
    const activeRun: Run = {
      id: "r-act",
      teamName: "Core Team",
      goal: "Build mini app",
      status: "running",
      startedAt: new Date(Date.now() - 45_000).toISOString(),
      finishedAt: null,
      error: null,
      tasks: [{ id: "rt1", title: "API", role: "eng", assignee: "a1", status: "running", tries: 1 }],
    };

    rerender(
      <OverviewScreen
        server={server}
        tasks={[doneTask, runningTask]}
        runs={[activeRun]}
        onOpenTask={onOpenTask}
        onOpenRun={onOpenRun}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Engineer/ }));
    expect(onOpenTask).toHaveBeenCalledWith("t-run");
    fireEvent.click(screen.getByRole("button", { name: /Core Team/ }));
    expect(onOpenRun).toHaveBeenCalledWith("r-act");
  });

  it("loads TaskDetail, collapses long prompt, loads again when the status changes, and requests cancel-task", async () => {
    const longPrompt = "A".repeat(300);
    const detail: TaskDetail = {
      id: "t-1",
      role: "Engineer",
      account: "Work",
      provider: "codex",
      status: "running",
      startedAt: "2026-12-30T10:00:00.000Z",
      finishedAt: null,
      preview: "Step 1",
      cancellable: true,
      error: null,
      prompt: longPrompt,
      workspace: "/repo/a2a-panel",
      log: "line 1\nline 2",
    };

    const fetchTaskDetail = vi.fn().mockResolvedValueOnce({ revision: "r1", task: detail }).mockResolvedValue({ revision: "r2", task: { ...detail, status: "completed", log: "line 3" } });
    const createRequest = vi.fn().mockResolvedValue({ ...sampleApproval, kind: "cancel-task" });
    const api = makeMockApi({ fetchTaskDetail, createRequest });
    const onApprovalCreated = vi.fn();

    const { rerender } = render(
      <TaskDetailScreen
        taskId="t-1"
        summary={detail}
        api={api}
        onBack={vi.fn()}
        onApprovalCreated={onApprovalCreated}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/line 1/)).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "Show full prompt" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show full prompt" }));
    expect(screen.getByText(longPrompt)).toBeInTheDocument();

    rerender(
      <TaskDetailScreen
        taskId="t-1"
        summary={{ ...detail, preview: "Step 2" }}
        api={api}
        onBack={vi.fn()}
        onApprovalCreated={onApprovalCreated}
      />,
    );
    await waitFor(() => {
      expect(fetchTaskDetail).toHaveBeenCalledTimes(2);
    });

    fireEvent.click(screen.getByRole("button", { name: "Stop task" }));
    await waitFor(() => {
      expect(createRequest).toHaveBeenCalledWith({
        kind: "cancel-task",
        params: { taskId: "t-1" },
      });
      expect(onApprovalCreated).toHaveBeenCalled();
    });
  });

  it("renders RunDetailScreen tasks with tries and creates cancel-run request", async () => {
    const createRequest = vi.fn().mockResolvedValue({ ...sampleApproval, kind: "cancel-run" });
    const api = makeMockApi({ createRequest });
    const onApprovalCreated = vi.fn();
    const run: Run = {
      id: "run-1",
      teamName: "Release Team",
      goal: "Verify release candidate",
      status: "running",
      startedAt: "2026-12-30T10:00:00.000Z",
      finishedAt: null,
      error: "Minor warning",
      tasks: [
        { id: "st-1", title: "Run tests", role: "qa", assignee: "claude-1", status: "done", tries: 2 },
      ],
    };

    render(
      <RunDetailScreen
        run={run}
        api={api}
        onBack={vi.fn()}
        onApprovalCreated={onApprovalCreated}
      />,
    );

    expect(screen.getByText("Verify release candidate")).toBeInTheDocument();
    expect(screen.getByText("2 tries")).toBeInTheDocument();
    expect(screen.getByText("Minor warning")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Stop run" }));
    await waitFor(() => {
      expect(createRequest).toHaveBeenCalledWith({
        kind: "cancel-run",
        params: { runId: "run-1" },
      });
      expect(onApprovalCreated).toHaveBeenCalled();
    });

    createRequest.mockRejectedValueOnce(
      new ApiError({ message: "Server busy", code: "busy", status: 503 }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Stop run" }));
    await waitFor(() => {
      expect(screen.getByText("Server busy")).toBeInTheDocument();
    });
  });

  it("handles NewScreen error states, TaskDetail error states, finished overview taps, and format edge cases", async () => {
    const api = makeMockApi({
      fetchOptions: vi.fn().mockRejectedValueOnce(new ApiError({ message: "Load failed", code: "busy", status: 503 })),
      sendMessage: vi
        .fn()
        .mockResolvedValueOnce({ delivered: false })
        .mockRejectedValueOnce(new ApiError({ message: "No leader", code: "not-found", status: 404 })),
    });
    const { unmount } = render(
      <NewScreen
        permissions={{ startWork: true, startWorkReason: null, terminals: "off" }}
        api={api}
        onApprovalCreated={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("Load failed")).toBeInTheDocument();
    });
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Note 1" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => {
      expect(screen.getByText("Message saved for your team leader.")).toBeInTheDocument();
    });
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Note 2" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => {
      expect(screen.getByText("No leader")).toBeInTheDocument();
    });
    unmount();

    const failApi = makeMockApi({
      createRequest: vi
        .fn()
        .mockRejectedValueOnce(new ApiError({ message: "Agent req failed", code: "busy", status: 503 }))
        .mockRejectedValueOnce(new ApiError({ message: "Team req failed", code: "busy", status: 503 })),
    });
    render(
      <NewScreen
        permissions={{ startWork: true, startWorkReason: null, terminals: "off" }}
        api={failApi}
        onApprovalCreated={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(screen.getByLabelText("Account")).toBeInTheDocument();
    });
    fireEvent.change(screen.getByLabelText("Account"), { target: { value: "acc-1" } });
    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "Do work" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => {
      expect(screen.getByText("Agent req failed")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "Team" }));
    fireEvent.change(screen.getByLabelText("Workspace"), { target: { value: "/repo" } });
    fireEvent.change(screen.getByLabelText("Goal"), { target: { value: "Do team" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => {
      expect(screen.getByText("Team req failed")).toBeInTheDocument();
    });

    const taskErrApi = makeMockApi({
      fetchTaskDetail: vi
        .fn()
        .mockRejectedValueOnce(new ApiError({ message: "Task load err", code: "not-found", status: 404 })),
      createRequest: vi
        .fn()
        .mockRejectedValueOnce(new ApiError({ message: "Stop err", code: "busy", status: 503 })),
    });
    render(
      <TaskDetailScreen
        taskId="t-err"
        summary={{
          id: "t-err",
          role: "Engineer",
          account: "Work",
          provider: "agy",
          status: "running",
          startedAt: "2026-12-30T10:00:00.000Z",
          finishedAt: null,
          preview: "Oops",
          cancellable: true,
          error: "Task failed msg",
        }}
        api={taskErrApi}
        onBack={vi.fn()}
        onApprovalCreated={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("Task load err")).toBeInTheDocument();
      expect(screen.getByText("Task failed msg")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "Stop task" }));
    await waitFor(() => {
      expect(screen.getByText("Stop err")).toBeInTheDocument();
    });

    const onOpenRun = vi.fn();
    const onOpenTask = vi.fn();
    render(
      <OverviewScreen
        server={{ version: "1.0", startedAt: "2026-12-30T00:00:00.000Z", running: 0, limit: 6 }}
        tasks={[
          {
            id: "t-fin",
            role: "QA",
            account: "A",
            provider: "claude",
            status: "completed",
            startedAt: "2026-12-30T01:00:00.000Z",
            finishedAt: "2026-12-30T03:05:00.000Z",
            preview: "All good",
            cancellable: false,
            error: null,
          },
        ]}
        runs={[
          {
            id: "r-fin",
            teamName: "Done Team",
            goal: "Shipped",
            status: "completed",
            startedAt: "2026-12-28T01:00:00.000Z",
            finishedAt: "2026-12-30T03:00:00.000Z",
            error: null,
            tasks: [],
          },
        ]}
        onOpenTask={onOpenTask}
        onOpenRun={onOpenRun}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Done Team/ }));
    expect(onOpenRun).toHaveBeenCalledWith("r-fin");
    fireEvent.click(screen.getByRole("button", { name: /QA/ }));
    expect(onOpenTask).toHaveBeenCalledWith("t-fin");

    expect(formatDuration("bad", null, Date.now())).toBe("0s");
    expect(formatDuration("2026-12-30T00:00:00.000Z", "2026-12-30T02:05:00.000Z", 0)).toBe("2h 5m");
    expect(formatDuration("2026-12-28T00:00:00.000Z", "2026-12-30T03:00:00.000Z", 0)).toBe("2d 3h");
    expect(formatCountdown("bad", 0)).toEqual({ expired: false, label: "" });
    expect(formatShortTime(null)).toBe("");
    expect(formatShortTime("bad")).toBe("bad");
    expect(statusLabel("custom-status")).toBe("custom-status");
  });
});
