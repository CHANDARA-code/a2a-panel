import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp, ConfigProvider } from "antd";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { TeamRun } from "../api";
import { TeamRunDrawer } from "../components/TeamRunDrawer";
import { useServerEvent } from "../events";
import { lightAntdTheme, ThemeProvider } from "../theme";

vi.mock("../events", () => ({
  useServerEvent: vi.fn(),
  useServerConnection: () => ({ connected: true, failed: false }),
}));

function makeRun(overrides: Partial<TeamRun> = {}): TeamRun {
  return {
    id: "run_1",
    teamId: "team_1",
    teamName: "Core Team",
    goal: "Ship feature cleanly",
    workspace: "/Users/dev/project",
    mode: "accept-edits",
    status: "running",
    startedAt: "2026-12-30T10:00:00.000Z",
    finishedAt: null,
    error: null,
    leader: {
      account: "claude-lead",
      taskId: "task_lead",
    },
    summary: "Working on fixes",
    tasks: [],
    review: null,
    usage: { total_tokens: 12000 },
    ...overrides,
  };
}

function renderRunDrawer(props: Partial<React.ComponentProps<typeof TeamRunDrawer>> = {}) {
  return render(
    <ThemeProvider>
      <ConfigProvider theme={lightAntdTheme}>
        <AntApp>
          <TeamRunDrawer
            runId="run_1"
            open
            isMobile={false}
            onClose={vi.fn()}
            onOpenTask={vi.fn()}
            {...props}
          />
        </AntApp>
      </ConfigProvider>
    </ThemeProvider>,
  );
}

describe("TeamRunDrawer retries, fix rounds, reviews, and batch runs", () => {
  beforeEach(() => {
    vi.mocked(useServerEvent).mockImplementation(() => {});
  });

  it("shows tries count when > 1, expands attempts with plain reasons and durations, groups fix rounds, and shows reviews with verdicts", async () => {
    const user = userEvent.setup();
    const run = makeRun({
      status: "completed",
      finishedAt: "2026-12-30T10:15:00.000Z",
      reviewVerdict: "pass",
      tasks: [
        {
          id: "T1",
          title: "Implement endpoint",
          assignee: "codex-1",
          role: "api-engineer",
          prompt: "Build endpoint",
          acceptance_criteria: ["All tests pass"],
          verification_command: "npm test",
          depends_on: [],
          status: "completed",
          taskId: "task_t1_3",
          error: null,
          startedAt: "2026-12-30T10:01:00.000Z",
          finishedAt: "2026-12-30T10:06:00.000Z",
          tries: 3,
          attempts: [
            {
              taskId: "task_t1_1",
              account: "codex-1",
              error: "ECONNRESET <script>bad()</script>",
              reason: "connection",
              startedAt: "2026-12-30T10:01:00.000Z",
              finishedAt: "2026-12-30T10:01:45.000Z",
            },
            {
              taskId: "task_t1_2",
              account: "codex-2",
              error: "Rate limit exceeded",
              reason: "limit",
              startedAt: "2026-12-30T10:02:00.000Z",
              finishedAt: "2026-12-30T10:04:05.000Z",
            },
            {
              taskId: "task_t1_3",
              account: "claude-1",
              error: "Test suite failed on line 42",
              reason: "check",
              startedAt: "2026-12-30T10:04:30.000Z",
              finishedAt: "2026-12-30T10:05:30.000Z",
            },
          ],
        },
        {
          id: "T2",
          title: "Single try task",
          assignee: "agy-1",
          role: "web-engineer",
          prompt: "Build page",
          acceptance_criteria: [],
          verification_command: null,
          depends_on: ["T1"],
          status: "completed",
          taskId: "task_t2",
          error: null,
          startedAt: "2026-12-30T10:06:00.000Z",
          finishedAt: "2026-12-30T10:07:00.000Z",
          tries: 1,
        },
        {
          id: "F1",
          title: "Fix validation edge case",
          assignee: "codex-1",
          role: "api-engineer",
          prompt: "Fix review finding 1",
          acceptance_criteria: [],
          verification_command: null,
          depends_on: [],
          status: "completed",
          taskId: "task_f1",
          error: null,
          startedAt: "2026-12-30T10:08:00.000Z",
          finishedAt: "2026-12-30T10:09:00.000Z",
          round: 1,
        },
        {
          id: "F2",
          title: "Fix remaining typo",
          assignee: "agy-1",
          role: "web-engineer",
          prompt: "Fix review finding 2",
          acceptance_criteria: [],
          verification_command: null,
          depends_on: [],
          status: "completed",
          taskId: "task_f2",
          error: null,
          startedAt: "2026-12-30T10:11:00.000Z",
          finishedAt: "2026-12-30T10:12:00.000Z",
          round: 2,
        },
      ],
      reviews: [
        {
          taskId: "task_rev_1",
          status: "completed",
          output: "Needs validation fix",
          verdict: "needs_fixes",
          round: 1,
        },
        {
          taskId: "task_rev_2",
          status: "completed",
          output: "All issues fixed",
          verdict: "pass",
          round: 2,
        },
        {
          taskId: "task_rev_3",
          status: "completed",
          output: "Manual verification requested",
          verdict: "manual_check",
        },
      ],
    });

    vi.spyOn(api, "teamRun").mockResolvedValue(run);
    const onOpenTask = vi.fn();

    renderRunDrawer({ onOpenTask });

    expect(await screen.findByText("Implement endpoint")).toBeInTheDocument();
    expect(screen.getByText("3 tries")).toBeInTheDocument();
    expect(screen.queryByText("1 tries")).not.toBeInTheDocument();

    expect(screen.getByText("Fix round 1")).toBeInTheDocument();
    expect(screen.getByText("Fix validation edge case")).toBeInTheDocument();
    expect(screen.getByText("Fix round 2")).toBeInTheDocument();
    expect(screen.getByText("Fix remaining typo")).toBeInTheDocument();

    expect(screen.getByText("Review verdict")).toBeInTheDocument();
    expect(screen.getByText("Review (round 1)")).toBeInTheDocument();
    expect(screen.getByText("Review (round 2)")).toBeInTheDocument();
    expect(screen.getByText("Review 3")).toBeInTheDocument();
    expect(screen.getByText("Needs fixes")).toBeInTheDocument();
    expect(screen.getByText("Manual check")).toBeInTheDocument();
    expect(screen.getAllByText("Pass").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("Needs validation fix")).toBeInTheDocument();
    expect(screen.getByText("All issues fixed")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "3 tries" }));

    expect(await screen.findByText("Connection problem")).toBeInTheDocument();
    expect(screen.getByText("Limit reached")).toBeInTheDocument();
    expect(screen.getByText("Check failed")).toBeInTheDocument();
    expect(screen.getByText("45s")).toBeInTheDocument();
    expect(screen.getByText("2m 5s")).toBeInTheDocument();
    expect(screen.getByText("1m 0s")).toBeInTheDocument();
    expect(screen.getByText("ECONNRESET <script>bad()</script>")).toBeInTheDocument();
    expect(screen.getByText("Rate limit exceeded")).toBeInTheDocument();
    expect(screen.getByText("Test suite failed on line 42")).toBeInTheDocument();

    const attemptLogButtons = screen.getAllByRole("button", { name: /Log$/ });
    await user.click(attemptLogButtons[0]);
    expect(onOpenTask).toHaveBeenCalledWith("task_t1_1");

    const reviewLogButtons = screen.getAllByRole("button", { name: /Review log/i });
    await user.click(reviewLogButtons[0]);
    expect(onOpenTask).toHaveBeenCalledWith("task_rev_1");

    await user.click(screen.getByRole("button", { name: /Leader log/i }));
    expect(onOpenTask).toHaveBeenCalledWith("task_lead");

    await user.click(screen.getByText("Single try task"));
    expect(onOpenTask).toHaveBeenCalledWith("task_t2");
  });

  it("shows Next try in N s local countdown while notBefore is in the future without polling", async () => {
    vi.useFakeTimers();
    try {
      const baseTime = new Date("2026-12-30T10:00:00.000Z").getTime();
      vi.setSystemTime(baseTime);

      const run = makeRun({
        tasks: [
          {
            id: "T1",
            title: "Retrying task",
            assignee: "claude-1",
            role: "web-engineer",
            prompt: "Do work",
            acceptance_criteria: [],
            verification_command: null,
            depends_on: [],
            status: "pending",
            taskId: null,
            error: "Temporary error",
            startedAt: null,
            finishedAt: null,
            tries: 2,
            notBefore: new Date(baseTime + 12_000).toISOString(),
          },
        ],
      });
      const teamRunSpy = vi.spyOn(api, "teamRun").mockResolvedValue(run);

      renderRunDrawer();

      await act(async () => {
        await Promise.resolve();
      });

      expect(screen.getByText("Next try in 12 s")).toBeInTheDocument();
      expect(teamRunSpy).toHaveBeenCalledTimes(1);

      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(screen.getByText("Next try in 7 s")).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(7_000);
      });
      expect(screen.queryByText(/Next try in/)).not.toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(300_000);
      });
      expect(teamRunSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders a batch run with Batch label and no leader line on desktop and mobile", async () => {
    const user = userEvent.setup();
    const batchRun = makeRun({
      teamName: "Nightly batch",
      leader: null,
      status: "planned",
      reviewVerdict: "fail",
      review: {
        taskId: "task_rev_only",
        status: "failed",
        output: "Checks failed",
      },
      tasks: [
        {
          id: "B1",
          title: "Batch job 1",
          assignee: "codex-1",
          role: "web-engineer",
          prompt: "Run job 1",
          acceptance_criteria: [],
          verification_command: "npm run lint",
          depends_on: [],
          status: "pending",
          taskId: null,
          error: null,
          startedAt: null,
          finishedAt: null,
          tries: 2,
          attempts: [
            {
              taskId: "task_b1_1",
              account: "codex-1",
              error: "Timed out",
              reason: "connection",
              startedAt: "2026-12-30T10:00:00.000Z",
              finishedAt: "2026-12-30T10:00:30.000Z",
            },
          ],
        },
        {
          id: "B2",
          title: "Batch fix 1",
          assignee: "codex-2",
          role: "web-engineer",
          prompt: "Fix job 1",
          acceptance_criteria: [],
          verification_command: null,
          depends_on: [],
          status: "pending",
          taskId: null,
          error: null,
          startedAt: null,
          finishedAt: null,
          round: 1,
        },
      ],
    });

    vi.spyOn(api, "teamRun").mockResolvedValue(batchRun);

    const { unmount } = renderRunDrawer({ isMobile: false });
    expect((await screen.findAllByText("Nightly batch")).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Batch").length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText("Leader")).not.toBeInTheDocument();
    expect(screen.queryByText("Leader log")).not.toBeInTheDocument();
    expect(screen.getByText(/Check the instructions and check commands before you build/)).toBeInTheDocument();
    expect(screen.getAllByText("Fail").length).toBeGreaterThanOrEqual(2);
    unmount();

    renderRunDrawer({ isMobile: true });
    expect(await screen.findByText("Batch job 1")).toBeInTheDocument();
    expect(screen.getByText("Fix round 1")).toBeInTheDocument();
    expect(screen.getByText("Batch fix 1")).toBeInTheDocument();
    expect(screen.getByText("2 tries")).toBeInTheDocument();
    expect(screen.queryByText("Leader")).not.toBeInTheDocument();

    await user.click(screen.getByText("Tries (1)"));
    await waitFor(() => expect(screen.getByText("Connection problem")).toBeInTheDocument());
    expect(screen.getByText("Timed out")).toBeInTheDocument();
  });
});
