import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp, ConfigProvider } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "../api";
import type { Approval, MiniAppStatus } from "../api";
import App from "../App";
import { ApprovalsDrawer } from "../components/ApprovalsDrawer";
import { useServerEvent } from "../events";
import { lightAntdTheme, ThemeProvider } from "../theme";

vi.mock("../events", () => ({
  useServerEvent: vi.fn(),
  useServerConnection: () => ({ connected: true, failed: false }),
}));

function makeApproval(overrides: Partial<Approval> = {}): Approval {
  return {
    id: "apr_1",
    kind: "start-task",
    state: "pending",
    risk: "normal",
    title: "Start coding task",
    facts: [
      { label: "Role", value: "web-engineer" },
      { label: "Workspace", value: "/Users/me/projects/very-long-workspace-name-for-wrapping" },
    ],
    details: "Full task prompt with details\nLine 2 of prompt",
    source: "mini-app",
    requestedBy: "Alice",
    createdAt: "2026-12-30T10:00:00.000Z",
    expiresAt: "2026-12-30T10:10:00.000Z",
    decidedBy: null,
    decidedAt: null,
    result: null,
    error: null,
    fingerprint: "fp_original_1",
    ...overrides,
  };
}

function renderDrawer(props: Partial<React.ComponentProps<typeof ApprovalsDrawer>> = {}) {
  return render(
    <ThemeProvider>
      <ConfigProvider theme={lightAntdTheme}>
        <AntApp>
          <ApprovalsDrawer open isMobile={false} onClose={vi.fn()} {...props} />
        </AntApp>
      </ConfigProvider>
    </ThemeProvider>,
  );
}

describe("approvals and miniapp api methods", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("calls approvals, decideApproval, miniAppStatus, reconnectMiniApp and exposes 409 approval card", async () => {
    const approval = makeApproval();
    const updated = makeApproval({ fingerprint: "fp_v2", title: "Updated title" });
    const miniStatus: MiniAppStatus = {
      enabled: true,
      gateway: { listening: true, port: 5189, error: null },
      tunnel: {
        state: "online",
        mode: "temporary",
        url: "https://demo.trycloudflare.com",
        since: "2026-12-30T10:00:00.000Z",
        restarts: 0,
        lastError: null,
        nextTryAt: null,
        version: "2026.1.0",
      },
      access: { who: "allowed-users", count: 2, reason: null },
      button: { state: "set", error: null },
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ pending: [approval], history: [] }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ approval: { ...approval, state: "done" } }) })
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({ error: "Request changed", code: "changed", approval: updated }),
      })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => miniStatus })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => miniStatus });
    vi.stubGlobal("fetch", fetchMock);

    const list = await api.approvals();
    expect(list.pending).toEqual([approval]);
    expect(fetchMock).toHaveBeenNthCalledWith(1, "/api/approvals", expect.objectContaining({ cache: "no-store" }));

    const decided = await api.decideApproval("apr_1", "approve", "fp_original_1");
    expect(decided.state).toBe("done");
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/approvals/apr_1/decision",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ decision: "approve", fingerprint: "fp_original_1" }),
      }),
    );

    let caught: unknown;
    try {
      await api.decideApproval("apr_1", "approve", "fp_stale");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(409);
    expect((caught as ApiError).code).toBe("changed");
    expect((caught as ApiError).approval).toEqual(updated);

    expect(await api.miniAppStatus()).toEqual(miniStatus);
    expect(fetchMock).toHaveBeenNthCalledWith(4, "/api/miniapp", expect.objectContaining({ cache: "no-store" }));

    expect(await api.reconnectMiniApp()).toEqual(miniStatus);
    expect(fetchMock).toHaveBeenNthCalledWith(
      5,
      "/api/miniapp/reconnect",
      expect.objectContaining({ method: "POST" }),
    );
  });
});

describe("Approvals header badge and ApprovalsDrawer", () => {
  const sseHandlers = new Map<string, Set<(data: unknown) => void>>();

  beforeEach(() => {
    sseHandlers.clear();
    vi.mocked(useServerEvent).mockImplementation((name, handler) => {
      let set = sseHandlers.get(name);
      if (!set) {
        set = new Set();
        sseHandlers.set(name, set);
      }
      set.add(handler as (data: unknown) => void);
    });
  });

  function emitSse(name: string, payload: unknown) {
    for (const fn of sseHandlers.get(name) ?? []) {
      fn(payload);
    }
  }

  it("updates header badge from approvals event, hides badge at 0, and opens drawer", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "version").mockResolvedValue({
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
    const approvalsSpy = vi.spyOn(api, "approvals").mockResolvedValue({
      pending: [makeApproval({ id: "apr_live", title: "Live request", expiresAt: new Date(Date.now() + 300_000).toISOString() })],
      history: [
        makeApproval({
          id: "apr_hist_run",
          title: "Approved team build",
          state: "done",
          decidedBy: "You",
          decidedAt: "2026-12-30T10:01:00.000Z",
          result: { taskId: "task_from_apr", runId: "run_from_apr" },
        }),
      ],
    });
    vi.spyOn(api, "teamRun").mockResolvedValue({
      id: "run_from_apr",
      teamId: "team_1",
      teamName: "Ship Team",
      goal: "Verify link navigation",
      workspace: "/tmp/ws",
      mode: "accept-edits",
      status: "completed",
      startedAt: "2026-12-30T10:00:00.000Z",
      finishedAt: "2026-12-30T10:02:00.000Z",
      error: null,
      leader: null,
      summary: null,
      tasks: [
        {
          id: "T1",
          title: "Linked task",
          assignee: "claude-1",
          role: "web-engineer",
          prompt: "Do work",
          acceptance_criteria: [],
          verification_command: null,
          depends_on: [],
          status: "completed",
          taskId: "task_inside_run",
          error: null,
          startedAt: "2026-12-30T10:00:00.000Z",
          finishedAt: "2026-12-30T10:01:00.000Z",
        },
      ],
      review: null,
      usage: { total_tokens: 100 },
    });
    const origEventSource = globalThis.EventSource;
    class StubEventSource {
      static CLOSED = 2;
      readyState = 1;
      onerror: (() => void) | null = null;
      addEventListener() {}
      removeEventListener() {}
      close() {}
    }
    vi.stubGlobal("EventSource", StubEventSource);
    try {
      vi.spyOn(api, "task").mockImplementation(async (id) => ({
        id,
        role: "web-engineer",
        workspace: "/tmp/ws",
        startedAt: "2026-12-30T10:00:00.000Z",
        finishedAt: "2026-12-30T10:01:00.000Z",
        updatedAt: "2026-12-30T10:01:00.000Z",
        durationMs: 60000,
        status: "completed",
        exitCode: "0",
        sizeBytes: 100,
        cancellable: false,
        cancelRequested: false,
        error: null,
      }));

      render(
        <ThemeProvider>
          <App />
        </ThemeProvider>,
      );

      const zeroBtn = await screen.findByRole("button", { name: "Approvals, 0 waiting" });
      expect(zeroBtn).toBeInTheDocument();
      expect(zeroBtn.closest(".ant-badge")?.querySelector(".ant-badge-count")).toBeNull();
      expect(approvalsSpy).not.toHaveBeenCalled();

      act(() => {
        emitSse("approvals", {
          pending: [
            makeApproval({ id: "apr_a" }),
            makeApproval({ id: "apr_b" }),
          ],
        });
      });

      const twoBtn = await screen.findByRole("button", { name: "Approvals, 2 waiting" });
      expect(twoBtn.closest(".ant-badge")?.textContent).toContain("2");

      await user.click(twoBtn);
      await waitFor(() => expect(approvalsSpy).toHaveBeenCalledTimes(1));
      expect(await screen.findByText("Live request")).toBeInTheDocument();

      await user.click(screen.getByText("History (1)"));
      await user.click(await screen.findByRole("button", { name: /Open team run \(run_from_apr\)/i }));
      expect((await screen.findAllByText("Ship Team")).length).toBeGreaterThanOrEqual(1);
      await user.click(screen.getByText("Linked task"));
      expect(await screen.findByText("task_inside_run")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Close" }));

      await user.click(screen.getByRole("button", { name: /Approvals, 1 waiting/i }));
      await user.click(await screen.findByText("History (1)"));
      await user.click(await screen.findByRole("button", { name: /Open task \(task_from_apr\)/i }));
      expect(await screen.findByText("task_from_apr")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Close" }));

      await user.click(screen.getByRole("button", { name: /Approvals, 1 waiting/i }));
      await user.click(await screen.findByText("History (1)"));
      await user.click(await screen.findByRole("button", { name: /Open team run \(run_from_apr\)/i }));
      expect((await screen.findAllByText("Ship Team")).length).toBeGreaterThanOrEqual(1);
      await user.click(screen.getByRole("button", { name: "Close" }));
    } finally {
      if (origEventSource) vi.stubGlobal("EventSource", origEventSource);
      else vi.unstubAllGlobals();
    }
  });

  it("renders newest first, facts, plain-text details, risk, and sends exact fingerprint without double sending", async () => {
    const user = userEvent.setup();
    const older = makeApproval({
      id: "apr_old",
      title: "Older team plan",
      source: "team",
      requestedBy: "Team plan",
      createdAt: "2026-12-30T09:50:00.000Z",
      expiresAt: new Date(Date.now() + 180_000).toISOString(),
      fingerprint: "fp_old",
      details: "<script>alert(1)</script><img src=x onerror=alert(2)>",
    });
    const newer = makeApproval({
      id: "apr_new",
      title: "Newer agent task",
      source: "agent",
      requestedBy: "worker-1",
      createdAt: "2026-12-30T10:05:00.000Z",
      expiresAt: new Date(Date.now() + 180_000).toISOString(),
      fingerprint: "fp_new",
    });
    vi.spyOn(api, "approvals").mockResolvedValue({ pending: [older, newer], history: [] });

    let resolveDecision!: (val: Approval) => void;
    const decideSpy = vi.spyOn(api, "decideApproval").mockImplementation(
      () =>
        new Promise<Approval>((resolve) => {
          resolveDecision = resolve;
        }),
    );

    renderDrawer();

    expect(await screen.findByText("Newer agent task")).toBeInTheDocument();
    const titles = screen.getAllByText(/Newer agent task|Older team plan/);
    expect(titles[0]).toHaveTextContent("Newer agent task");
    expect(titles[1]).toHaveTextContent("Older team plan");

    expect(screen.getByText("Agent · worker-1")).toBeInTheDocument();
    expect(screen.getByText("Team plan")).toBeInTheDocument();
    expect(screen.getAllByText("Normal risk")).toHaveLength(2);
    expect(screen.getAllByText("Role")).toHaveLength(2);
    expect(screen.getAllByText("web-engineer")).toHaveLength(2);
    expect(screen.getByText("<script>alert(1)</script><img src=x onerror=alert(2)>")).toBeInTheDocument();
    expect(document.querySelector("img[src='x']")).toBeNull();

    const firstCard = screen.getByText("Newer agent task").closest(".ant-card") as HTMLElement;
    const approveBtn = within(firstCard).getByRole("button", { name: /Approve/i });
    const rejectBtn = within(firstCard).getByRole("button", { name: /Reject/i });

    fireEvent.click(approveBtn);
    fireEvent.click(approveBtn);

    expect(decideSpy).toHaveBeenCalledTimes(1);
    expect(decideSpy).toHaveBeenCalledWith("apr_new", "approve", "fp_new");
    expect(approveBtn).toBeDisabled();
    expect(rejectBtn).toBeDisabled();

    await act(async () => {
      resolveDecision({ ...newer, state: "done", decidedBy: "You", decidedAt: "2026-12-30T10:06:00.000Z" });
    });

    await waitFor(() => expect(screen.queryByText("Newer agent task")).not.toBeInTheDocument());

    const secondCard = screen.getByText("Older team plan").closest(".ant-card") as HTMLElement;
    decideSpy.mockResolvedValueOnce({ ...older, state: "rejected", decidedBy: "You", decidedAt: "2026-12-30T10:07:00.000Z" });
    await user.click(within(secondCard).getByRole("button", { name: /Reject/i }));
    await waitFor(() => expect(decideSpy).toHaveBeenCalledWith("apr_old", "reject", "fp_old"));
  });

  it("handles 409 changed by showing the new card and sending the new fingerprint on retry", async () => {
    const user = userEvent.setup();
    const initial = makeApproval({
      id: "apr_c1",
      title: "Original command",
      fingerprint: "fp_v1",
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    });
    const changed = makeApproval({
      id: "apr_c1",
      title: "Modified command",
      fingerprint: "fp_v2",
      details: "Updated payload text",
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    });

    vi.spyOn(api, "approvals").mockResolvedValue({ pending: [initial], history: [] });
    const decideSpy = vi
      .spyOn(api, "decideApproval")
      .mockRejectedValueOnce(new ApiError("Changed", 409, { code: "changed", approval: changed }))
      .mockResolvedValueOnce({ ...changed, state: "done", decidedBy: "You", decidedAt: "2026-12-30T10:02:00.000Z" });

    renderDrawer();

    expect(await screen.findByText("Original command")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Approve/i }));

    expect(await screen.findByText("Modified command")).toBeInTheDocument();
    expect(screen.getByText("This request changed. Check it again.")).toBeInTheDocument();
    expect(screen.getByText("Updated payload text")).toBeInTheDocument();
    expect(decideSpy).toHaveBeenNthCalledWith(1, "apr_c1", "approve", "fp_v1");

    await user.click(screen.getByRole("button", { name: /Approve/i }));
    await waitFor(() => expect(decideSpy).toHaveBeenNthCalledWith(2, "apr_c1", "approve", "fp_v2"));
  });

  it("handles 409 already-decided by displaying what was decided and moving to history", async () => {
    const user = userEvent.setup();
    const initial = makeApproval({
      id: "apr_d1",
      title: "Run production deploy",
      fingerprint: "fp_d1",
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    });
    const alreadyDone = makeApproval({
      id: "apr_d1",
      title: "Run production deploy",
      state: "rejected",
      decidedBy: "Bob",
      decidedAt: "2026-12-30T10:01:00.000Z",
      error: "Rejected from Telegram",
      result: { taskId: "task_99" },
      fingerprint: "fp_d1",
    });

    vi.spyOn(api, "approvals").mockResolvedValue({ pending: [initial], history: [] });
    vi.spyOn(api, "decideApproval").mockRejectedValueOnce(
      new ApiError("Already decided", 409, { code: "already-decided", approval: alreadyDone }),
    );
    const onOpenTask = vi.fn();

    renderDrawer({ onOpenTask });

    expect(await screen.findByText("Run production deploy")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Approve/i }));

    expect(await screen.findByText("Run production deploy — already decided")).toBeInTheDocument();
    expect(screen.getByText(/Status: Rejected\./)).toBeInTheDocument();
    expect(screen.getByText(/Decided by Bob\./)).toBeInTheDocument();
    expect(screen.getByText(/Rejected from Telegram/)).toBeInTheDocument();
    expect(screen.getByText("Nothing waiting for approval")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Open task \(task_99\)/i }));
    expect(onOpenTask).toHaveBeenCalledWith("task_99");

    const closeAlertBtn = within(screen.getByRole("alert")).getByRole("button", { name: /close/i });
    await user.click(closeAlertBtn);
  });

  it("requires confirmation popconfirm for high risk approvals", async () => {
    const user = userEvent.setup();
    const highRisk = makeApproval({
      id: "apr_hi",
      title: "Send shell command",
      risk: "high",
      fingerprint: "fp_hi",
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    });
    vi.spyOn(api, "approvals").mockResolvedValue({ pending: [highRisk], history: [] });
    const decideSpy = vi.spyOn(api, "decideApproval").mockResolvedValue({ ...highRisk, state: "done" });

    renderDrawer();

    expect(await screen.findByText("High risk")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Approve/i }));
    expect(decideSpy).not.toHaveBeenCalled();

    const prompt = await screen.findByText("Approve this high-risk request?");
    const popover = prompt.closest(".ant-popover") as HTMLElement;
    await user.click(within(popover).getByRole("button", { name: "Yes, approve" }));

    await waitFor(() => expect(decideSpy).toHaveBeenCalledWith("apr_hi", "approve", "fp_hi"));
  });

  it("counts down locally, disables Approve at zero, and does not poll over 5 minutes", async () => {
    vi.useFakeTimers();
    try {
      const baseTime = new Date("2026-12-30T10:00:00.000Z").getTime();
      vi.setSystemTime(baseTime);

      const expiring = makeApproval({
        id: "apr_exp",
        title: "Expiring approval",
        createdAt: new Date(baseTime).toISOString(),
        expiresAt: new Date(baseTime + 10_000).toISOString(),
        fingerprint: "fp_exp",
      });
      const approvalsSpy = vi.spyOn(api, "approvals").mockResolvedValue({ pending: [expiring], history: [] });

      renderDrawer();

      await act(async () => {
        await Promise.resolve();
      });

      expect(screen.getByText("Expiring approval")).toBeInTheDocument();
      expect(screen.getByText("10s left")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Approve/i })).toBeEnabled();
      expect(approvalsSpy).toHaveBeenCalledTimes(1);

      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(screen.getByText("5s left")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Approve/i })).toBeEnabled();

      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(screen.getByText("Expired")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Approve/i })).toBeDisabled();

      act(() => {
        vi.advanceTimersByTime(300_000);
      });
      expect(approvalsSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows collapsed History with states, errors, and task/run links, and handles live SSE updates", async () => {
    const user = userEvent.setup();
    const historyItems: Approval[] = [
      makeApproval({
        id: "h1",
        title: "Completed task request",
        state: "done",
        source: "panel",
        requestedBy: "You",
        decidedBy: "You",
        decidedAt: "2026-12-30T10:05:00.000Z",
        result: { taskId: "task_123" },
      }),
      makeApproval({
        id: "h2",
        title: "Failed build plan",
        state: "failed",
        source: "telegram",
        requestedBy: "Alice",
        decidedBy: "Alice",
        decidedAt: "2026-12-30T10:04:00.000Z",
        error: "Process exited with code 1",
        result: { runId: "run_456" },
      }),
      makeApproval({
        id: "h3",
        title: "Expired request",
        state: "expired",
        decidedAt: "2026-12-30T10:03:00.000Z",
      }),
      makeApproval({
        id: "h4",
        title: "Withdrawn request",
        state: "withdrawn",
        decidedAt: "2026-12-30T10:02:00.000Z",
      }),
    ];

    vi.spyOn(api, "approvals").mockResolvedValue({ pending: [], history: historyItems });
    const onOpenTask = vi.fn();
    const onOpenRun = vi.fn();
    const onClose = vi.fn();

    renderDrawer({ isMobile: true, onOpenTask, onOpenRun, onClose });

    expect(await screen.findByText("Nothing waiting for approval")).toBeInTheDocument();
    expect(screen.queryByText("Completed task request")).not.toBeInTheDocument();

    await user.click(screen.getByText("History (4)"));
    expect(await screen.findByText("Completed task request")).toBeInTheDocument();
    expect(screen.getByText("Approved")).toBeInTheDocument();
    expect(screen.getByText("Failed")).toBeInTheDocument();
    expect(screen.getByText("Expired")).toBeInTheDocument();
    expect(screen.getByText("Withdrawn")).toBeInTheDocument();
    expect(screen.getByText("Process exited with code 1")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Open task \(task_123\)/i }));
    expect(onOpenTask).toHaveBeenCalledWith("task_123");
    expect(onClose).toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /Open team run \(run_456\)/i }));
    expect(onOpenRun).toHaveBeenCalledWith("run_456");

    act(() => {
      emitSse("approvals", {
        pending: [
          makeApproval({
            id: "apr_stream",
            title: "Arrived via stream",
            expiresAt: new Date(Date.now() + 120_000).toISOString(),
          }),
        ],
      });
    });

    expect(await screen.findByText("Arrived via stream")).toBeInTheDocument();
  });

  it("loads the history again when a request was decided on the phone", async () => {
    let push: (data: unknown) => void = () => {};
    vi.mocked(useServerEvent).mockImplementation((name, handler) => {
      if (name === "approvals") push = handler as (data: unknown) => void;
    });
    const open = makeApproval({ title: "Decide me on the phone" });
    const load = vi.spyOn(api, "approvals")
      .mockResolvedValueOnce({ pending: [open], history: [] })
      .mockResolvedValue({ pending: [], history: [{ ...open, state: "rejected", decidedBy: "Ada" }] });
    renderDrawer();
    await screen.findByText("Decide me on the phone");
    act(() => push({ pending: [open] }));
    expect(load).toHaveBeenCalledTimes(1);
    act(() => push({ pending: [] }));
    expect(await screen.findByText("History (1)")).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("shows load error alert and handles generic decision errors", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "approvals").mockRejectedValueOnce(new Error("Approvals backend down"));

    const { unmount } = renderDrawer();
    expect(await screen.findByText("Approvals backend down")).toBeInTheDocument();
    unmount();

    const item = makeApproval({ id: "apr_err", title: "Will fail", expiresAt: new Date(Date.now() + 120_000).toISOString() });
    vi.spyOn(api, "approvals").mockResolvedValueOnce({ pending: [item], history: [] });
    vi.spyOn(api, "decideApproval").mockRejectedValueOnce(new Error("Server busy"));

    renderDrawer();
    expect(await screen.findByText("Will fail")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Approve/i }));
    expect(await screen.findByText("Server busy")).toBeInTheDocument();
  });
});
