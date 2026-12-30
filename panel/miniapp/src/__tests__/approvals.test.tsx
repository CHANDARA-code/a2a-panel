import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MiniAppApi } from "../api/calls";
import { ApiError } from "../api/resilience";
import { ApprovalsScreen } from "../components/ApprovalsScreen";
import type { Approval } from "../types";

function makeApproval(overrides: Partial<Approval> = {}): Approval {
  return {
    id: "apr-1",
    kind: "start-task",
    state: "pending",
    risk: "normal",
    title: "Run engineer agent",
    facts: [
      { label: "Role", value: "Engineer" },
      { label: "Workspace", value: "/repo/a2a-panel" },
    ],
    details: "Fix the failing unit tests in panel.",
    source: "mini-app",
    requestedBy: "Alice",
    createdAt: "2026-12-30T10:00:00.000Z",
    expiresAt: new Date(Date.now() + 120_000).toISOString(),
    decidedBy: null,
    decidedAt: null,
    result: null,
    error: null,
    fingerprint: "fp-original",
    ...overrides,
  };
}

function makeMockApi(overrides: Partial<MiniAppApi> = {}): MiniAppApi {
  return {
    signIn: vi.fn(),
    signOut: vi.fn(),
    fetchState: vi.fn(),
    fetchOptions: vi.fn(),
    fetchUsage: vi.fn(),
    fetchTaskDetail: vi.fn(),
    fetchSessionScreen: vi.fn(),
    renameSession: vi.fn(),
    renameConversation: vi.fn(),
    fetchConversations: vi.fn().mockResolvedValue({ revision: "none", conversations: [] }),
    fetchConversation: vi.fn(),
    createRequest: vi.fn(),
    decideApproval: vi.fn(),
    sendMessage: vi.fn(),
    unlockTerminals: vi.fn(),
    lockTerminals: vi.fn(),
    ...overrides,
  };
}

describe("ApprovalsScreen", () => {
  afterEach(() => {
    vi.useRealTimers();
    delete (window as { Telegram?: unknown }).Telegram;
  });

  it("offers only Reject for a request that has to be approved on the computer", async () => {
    const card = makeApproval({ kind: "config-change", title: "Change the setup of a2a-panel: 1 change", onlyInPanel: true });
    const decideApproval = vi.fn().mockResolvedValue({ ...card, state: "rejected" });
    render(
      <ApprovalsScreen
        approvals={[card]}
        api={makeMockApi({ decideApproval })}
        onApprovalUpdated={vi.fn()}
        onOpenTask={vi.fn()}
        onOpenRun={vi.fn()}
        onOpenSession={vi.fn()}
      />,
    );
    expect(screen.getByText("You can approve this only in the panel on your computer.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(decideApproval).toHaveBeenCalledWith(card.id, "reject", card.fingerprint));
  });

  it("sends exact fingerprint, blocks double tap, and links to started task", async () => {
    let resolveDecision: ((a: Approval) => void) | null = null;
    const decideApproval = vi.fn(
      () =>
        new Promise<Approval>((resolve) => {
          resolveDecision = resolve;
        }),
    );
    const api = makeMockApi({ decideApproval });
    const onApprovalUpdated = vi.fn();
    const onOpenTask = vi.fn();
    const card = makeApproval({ fingerprint: "fp-exact-123" });

    render(
      <ApprovalsScreen onOpenSession={vi.fn()}
        approvals={[card]}
        api={api}
        onApprovalUpdated={onApprovalUpdated}
        onOpenTask={onOpenTask}
        onOpenRun={vi.fn()}
      />,
    );

    const approveBtn = screen.getByRole("button", { name: "Approve" });
    fireEvent.click(approveBtn);
    fireEvent.click(approveBtn);

    expect(decideApproval).toHaveBeenCalledTimes(1);
    expect(decideApproval).toHaveBeenCalledWith("apr-1", "approve", "fp-exact-123");
    expect(screen.getByRole("button", { name: "Sending..." })).toBeDisabled();

    await act(async () => {
      resolveDecision?.({
        ...card,
        state: "done",
        decidedBy: "Alice",
        decidedAt: "2026-12-30T10:01:00.000Z",
        result: { taskId: "task-99" },
      });
    });

    await waitFor(() => {
      expect(screen.getByText(/Approved: Run engineer agent/)).toBeInTheDocument();
    });
    expect(onApprovalUpdated).toHaveBeenCalledWith(expect.objectContaining({ state: "done" }));

    fireEvent.click(screen.getByRole("button", { name: "Open task" }));
    expect(onOpenTask).toHaveBeenCalledWith("task-99");
  });

  it("replaces card on 409 changed and shows check again note", async () => {
    const updatedCard = makeApproval({
      title: "Run engineer agent (updated)",
      fingerprint: "fp-updated-456",
    });
    const decideApproval = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiError({
          message: "Changed",
          code: "changed",
          status: 409,
          approval: updatedCard,
        }),
      )
      .mockResolvedValueOnce({ ...updatedCard, state: "done" });

    const api = makeMockApi({ decideApproval });
    const onApprovalUpdated = vi.fn();
    const { rerender } = render(
      <ApprovalsScreen onOpenSession={vi.fn()}
        approvals={[makeApproval({ fingerprint: "fp-old" })]}
        api={api}
        onApprovalUpdated={onApprovalUpdated}
        onOpenTask={vi.fn()}
        onOpenRun={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    await waitFor(() => {
      expect(screen.getByText("This request changed. Check it again.")).toBeInTheDocument();
    });
    expect(onApprovalUpdated).toHaveBeenCalledWith(updatedCard);

    rerender(
      <ApprovalsScreen onOpenSession={vi.fn()}
        approvals={[updatedCard]}
        api={api}
        onApprovalUpdated={onApprovalUpdated}
        onOpenTask={vi.fn()}
        onOpenRun={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => {
      expect(decideApproval).toHaveBeenLastCalledWith("apr-1", "approve", "fp-updated-456");
    });
  });

  it("asks confirmation for high risk via Telegram showConfirm and via in-page dialog without Telegram", async () => {
    const decideApproval = vi.fn().mockResolvedValue(
      makeApproval({ state: "done", risk: "high", result: { runId: "run-7" } }),
    );
    const hapticSpy = vi.fn();
    const showConfirmSpy = vi.fn((_msg: string, cb?: (ok: boolean) => void) => cb?.(false));

    (window as { Telegram?: unknown }).Telegram = {
      WebApp: {
        isVersionAtLeast: () => true,
        showConfirm: showConfirmSpy,
        HapticFeedback: {
          notificationOccurred: hapticSpy,
          impactOccurred: vi.fn(),
          selectionChanged: vi.fn(),
        },
      },
    };

    const api = makeMockApi({ decideApproval });
    const highRisk = makeApproval({ risk: "high", title: "Delete temporary files" });
    const onOpenRun = vi.fn();

    const { rerender } = render(
      <ApprovalsScreen onOpenSession={vi.fn()}
        approvals={[highRisk]}
        api={api}
        onApprovalUpdated={vi.fn()}
        onOpenTask={vi.fn()}
        onOpenRun={onOpenRun}
      />,
    );

    expect(screen.getByText("High risk")).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
      await Promise.resolve();
    });
    expect(showConfirmSpy).toHaveBeenCalledTimes(1);
    expect(decideApproval).not.toHaveBeenCalled();

    showConfirmSpy.mockImplementationOnce((_msg: string, cb?: (ok: boolean) => void) => cb?.(true));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(decideApproval).toHaveBeenCalledTimes(1);
    });
    expect(hapticSpy).toHaveBeenCalledWith("success");
    fireEvent.click(screen.getByRole("button", { name: "Open team run" }));
    expect(onOpenRun).toHaveBeenCalledWith("run-7");

    delete (window as { Telegram?: unknown }).Telegram;
    decideApproval.mockClear();
    rerender(
      <ApprovalsScreen onOpenSession={vi.fn()}
        approvals={[highRisk]}
        api={api}
        onApprovalUpdated={vi.fn()}
        onOpenTask={vi.fn()}
        onOpenRun={onOpenRun}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    fireEvent.click(screen.getByRole("button", { name: "Approve anyway" }));
    await waitFor(() => {
      expect(decideApproval).toHaveBeenCalledWith("apr-1", "approve", "fp-original");
    });
  });

  it("disables Approve when countdown reaches zero and supports Reject and history", async () => {
    vi.useFakeTimers();
    const baseNow = Date.parse("2026-12-30T10:00:00.000Z");
    vi.setSystemTime(baseNow);

    const expiringCard = makeApproval({
      id: "apr-exp",
      createdAt: "2026-12-30T09:59:00.000Z",
      expiresAt: "2026-12-30T10:00:03.000Z",
      fingerprint: "fp-exp",
    });
    const historyCard = makeApproval({
      id: "apr-hist",
      state: "rejected",
      title: "Old rejected request",
      decidedBy: "Bob",
      decidedAt: "2026-12-30T09:30:00.000Z",
      error: "Rejected by user",
    });

    const decideApproval = vi.fn().mockResolvedValue({ ...expiringCard, state: "rejected" });
    const api = makeMockApi({ decideApproval });

    render(
      <ApprovalsScreen onOpenSession={vi.fn()}
        approvals={[expiringCard, historyCard]}
        api={api}
        onApprovalUpdated={vi.fn()}
        onOpenTask={vi.fn()}
        onOpenRun={vi.fn()}
      />,
    );

    expect(screen.getByText("3s left")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).not.toBeDisabled();
    expect(screen.getByText("Old rejected request")).toBeInTheDocument();
    expect(screen.getByText("Decided by Bob")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(4000);
    });

    expect(screen.getByText("Expired")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(decideApproval).toHaveBeenCalledWith("apr-exp", "reject", "fp-exp");
  });

  it("handles 409 already-decided, generic decision error, failed approval, feedback dismiss, and history links", async () => {
    const card = makeApproval({ id: "apr-err", fingerprint: "fp-err" });
    const historyDone = makeApproval({
      id: "apr-done",
      state: "done",
      title: "Completed run",
      decidedBy: "Alice",
      decidedAt: "2026-12-30T09:55:00.000Z",
      result: { taskId: "t-5", runId: "r-5" },
    });
    const decideApproval = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiError({
          message: "Already decided",
          code: "already-decided",
          status: 409,
          approval: { ...card, state: "rejected" },
        }),
      )
      .mockRejectedValueOnce(new ApiError({ message: "Network down", code: "network-error", status: 0 }))
      .mockResolvedValueOnce({ ...card, state: "failed", error: "Runner crashed" });

    const api = makeMockApi({ decideApproval });
    const onOpenTask = vi.fn();
    const onOpenRun = vi.fn();

    render(
      <ApprovalsScreen onOpenSession={vi.fn()}
        approvals={[card, historyDone]}
        api={api}
        onApprovalUpdated={vi.fn()}
        onOpenTask={onOpenTask}
        onOpenRun={onOpenRun}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open task" }));
    expect(onOpenTask).toHaveBeenCalledWith("t-5");
    fireEvent.click(screen.getByRole("button", { name: "Open team run" }));
    expect(onOpenRun).toHaveBeenCalledWith("r-5");

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => {
      expect(screen.getByText("Already decided. Rejected: Run engineer agent")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => {
      expect(screen.getByText("Network down")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => {
      expect(screen.getByText("Runner crashed")).toBeInTheDocument();
    });
    const failure = screen.getByText("Approved, but it failed: Run engineer agent").closest("section");
    expect(failure).toHaveClass("feedback-card-failed");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Runner crashed")).not.toBeInTheDocument();
  });
});
