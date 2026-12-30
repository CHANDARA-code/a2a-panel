import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConfigProvider } from "antd";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { AccountUsageEntry, AccountUsageReport } from "../api";
import { UsageChip } from "../components/UsageChip";
import { useServerEvent } from "../events";
import { formatDateTime } from "../format";

vi.mock("../events", () => ({
  useServerEvent: vi.fn(),
  useServerConnection: () => ({ connected: true, failed: false }),
}));

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const futureIso = (ms = 2 * HOUR_MS) => new Date(Date.now() + ms).toISOString();
const pastIso = (ms = 2 * HOUR_MS) => new Date(Date.now() - ms).toISOString();

function makeEntry(overrides: Partial<AccountUsageEntry> & { id: string }): AccountUsageEntry {
  return {
    provider: "claude",
    label: overrides.id,
    system: false,
    identity: null,
    avatarUrl: null,
    sharesSignInWith: null,
    totals: {
      tasks: 5,
      input_tokens: 1000,
      output_tokens: 500,
      thinking_tokens: 0,
      cache_read_tokens: 0,
      total_tokens: 1500,
      cost_usd: 0,
    },
    today: { tasks: 2, total_tokens: 12_000 },
    last7d: { tasks: 5, total_tokens: 1500 },
    byDay: [],
    byRole: [],
    byModel: [],
    lastUsedAt: pastIso(HOUR_MS),
    limits: null,
    budget: null,
    budgetUsed: null,
    ...overrides,
  };
}

function makeReport(accounts: AccountUsageEntry[]): AccountUsageReport {
  return {
    days: 7,
    from: "2026-12-23",
    to: "2026-12-30",
    generatedAt: new Date().toISOString(),
    totals: {
      tasks: accounts.reduce((sum, a) => sum + a.totals.tasks, 0),
      total_tokens: accounts.reduce((sum, a) => sum + a.totals.total_tokens, 0),
      cost_usd: 0,
    },
    accounts,
  };
}

describe("UsageChip", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(useServerEvent).mockImplementation(() => {});
  });

  it("renders nothing before the first report and shows the highest current pressure while ignoring outdated windows", async () => {
    let resolveUsage!: (report: AccountUsageReport) => void;
    vi.spyOn(api, "usage").mockImplementation(
      () => new Promise<AccountUsageReport>((resolve) => {
        resolveUsage = resolve;
      }),
    );
    vi.spyOn(api, "accounts").mockResolvedValue({ accounts: [], providers: [] });

    const { container } = render(
      <ConfigProvider>
        <UsageChip isMobile={false} compact={false} onOpenUsage={vi.fn()} />
      </ConfigProvider>,
    );

    expect(container).toBeEmptyDOMElement();

    const outdatedHigh = makeEntry({
      id: "claude-1",
      label: "Claude 1",
      limits: {
        checkedAt: pastIso(5 * DAY_MS),
        status: "ok",
        detail: null,
        validUntil: pastIso(4 * DAY_MS),
        windows: [
          {
            name: "five_hour",
            label: "5-hour",
            usedPercent: 95,
            resetsAt: pastIso(4 * DAY_MS),
            validUntil: pastIso(4 * DAY_MS),
          },
        ],
      },
    });
    const currentClose = makeEntry({
      id: "claude-2",
      label: "Claude 2",
      limits: {
        checkedAt: pastIso(300_000),
        status: "ok",
        detail: null,
        validUntil: futureIso(),
        windows: [
          {
            name: "five_hour",
            label: "5-hour",
            usedPercent: 72,
            resetsAt: futureIso(),
            validUntil: futureIso(),
          },
        ],
      },
    });
    const currentOk = makeEntry({
      id: "claude-3",
      label: "Claude 3",
      limits: {
        checkedAt: pastIso(300_000),
        status: "ok",
        detail: null,
        validUntil: futureIso(),
        windows: [
          {
            name: "five_hour",
            label: "5-hour",
            usedPercent: 35,
            resetsAt: futureIso(),
            validUntil: futureIso(),
          },
        ],
      },
    });

    act(() => {
      resolveUsage(makeReport([outdatedHigh, currentClose, currentOk]));
    });

    const button = await screen.findByRole("button", { name: "Usage: Claude 2, 5-hour 72%" });
    expect(button).toHaveAttribute("title", "Usage: Claude 2, 5-hour 72%");
    expect(button).toHaveTextContent("Claude 2");
    expect(button).toHaveTextContent("72%");
    expect(button.style.borderColor).not.toBe("");
    expect(api.usage).toHaveBeenCalledWith(7);
  });

  it("applies default styling for ok level and error styling for almost-out level", async () => {
    vi.spyOn(api, "accounts").mockResolvedValue({ accounts: [], providers: [] });
    const okEntry = makeEntry({
      id: "claude-ok",
      label: "Claude OK",
      limits: {
        checkedAt: pastIso(60_000),
        status: "ok",
        detail: null,
        validUntil: futureIso(),
        windows: [
          {
            name: "five_hour",
            label: "5-hour",
            usedPercent: 40,
            resetsAt: futureIso(),
            validUntil: futureIso(),
          },
        ],
      },
    });
    vi.spyOn(api, "usage").mockResolvedValueOnce(makeReport([okEntry]));

    const { unmount } = render(
      <ConfigProvider>
        <UsageChip isMobile={false} compact={false} onOpenUsage={vi.fn()} />
      </ConfigProvider>,
    );

    const okBtn = await screen.findByRole("button", { name: "Usage: Claude OK, 5-hour 40%" });
    expect(okBtn.style.borderColor).toBe("");
    unmount();

    const highEntry = makeEntry({
      id: "claude-high",
      label: "Claude High",
      limits: {
        checkedAt: pastIso(60_000),
        status: "ok",
        detail: null,
        validUntil: futureIso(),
        windows: [
          {
            name: "five_hour",
            label: "5-hour",
            usedPercent: 93,
            resetsAt: futureIso(),
            validUntil: futureIso(),
          },
        ],
      },
    });
    vi.spyOn(api, "usage").mockResolvedValueOnce(makeReport([highEntry]));

    render(
      <ConfigProvider>
        <UsageChip isMobile={false} compact={false} onOpenUsage={vi.fn()} />
      </ConfigProvider>,
    );

    const highBtn = await screen.findByRole("button", { name: "Usage: Claude High, 5-hour 93%" });
    expect(highBtn.style.borderColor).not.toBe("");
  });

  it("drops a limit when its reset time passes, without new data", async () => {
    const until = futureIso(HOUR_MS);
    const usage = vi.spyOn(api, "usage").mockResolvedValue(makeReport([makeEntry({
      id: "claude-1",
      limits: {
        checkedAt: pastIso(),
        status: "ok",
        detail: null,
        validUntil: until,
        windows: [
          { name: "five_hour", label: "5-hour", usedPercent: 95, resetsAt: until, validUntil: until },
          { name: "seven_day", label: "7-day", usedPercent: 40, resetsAt: futureIso(DAY_MS), validUntil: futureIso(DAY_MS) },
        ],
      },
    })]));
    vi.spyOn(api, "accounts").mockResolvedValue({ accounts: [], providers: [] });
    const chip = () => <UsageChip isMobile={false} compact={false} onOpenUsage={vi.fn()} />;
    const { rerender } = render(chip());
    expect(await screen.findByRole("button", { name: "Usage: claude-1, 5-hour 95%" })).toBeInTheDocument();
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(until) + 1000);
    rerender(chip());
    expect(screen.getByRole("button", { name: "Usage: claude-1, 7-day 40%" })).toBeInTheDocument();
    expect(usage).toHaveBeenCalledTimes(1);
  });

  it("ignores copies that share a sign-in", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "accounts").mockResolvedValue({ accounts: [], providers: [] });
    const copy = makeEntry({
      id: "claude-copy-1",
      label: "Copy High",
      sharesSignInWith: "claude-1",
      limits: {
        checkedAt: pastIso(60_000),
        status: "limited",
        detail: "Limited",
        validUntil: futureIso(),
        windows: [],
      },
    });
    const original = makeEntry({
      id: "claude-1",
      label: "Original One",
      limits: {
        checkedAt: pastIso(60_000),
        status: "ok",
        detail: null,
        validUntil: futureIso(),
        windows: [
          {
            name: "five_hour",
            label: "5-hour",
            usedPercent: 50,
            resetsAt: futureIso(),
            validUntil: futureIso(),
          },
        ],
      },
    });
    vi.spyOn(api, "usage").mockResolvedValue(makeReport([copy, original]));

    render(
      <ConfigProvider>
        <UsageChip isMobile={false} compact={false} onOpenUsage={vi.fn()} />
      </ConfigProvider>,
    );

    const button = await screen.findByRole("button", { name: "Usage: Original One, 5-hour 50%" });
    await user.click(button);

    const popover = await screen.findByRole("tooltip");
    expect(within(popover).getByText("Original One")).toBeInTheDocument();
    expect(within(popover).queryByText("Copy High")).not.toBeInTheDocument();
  });

  it("shows today's tokens when no current pressure is known and handles empty state", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "accounts").mockResolvedValue({ accounts: [], providers: [] });
    const acc1 = makeEntry({
      id: "agy-1",
      label: "Agy 1",
      today: { tasks: 1, total_tokens: 1_200_000 },
      limits: null,
    });
    vi.spyOn(api, "usage").mockResolvedValueOnce(makeReport([acc1]));

    const { unmount } = render(
      <ConfigProvider>
        <UsageChip isMobile={false} compact={false} onOpenUsage={vi.fn()} />
      </ConfigProvider>,
    );

    const btn = await screen.findByRole("button", { name: "Usage: today 1.2M tokens" });
    expect(btn).toHaveAttribute("title", "Usage: today 1.2M tokens");
    expect(btn).toHaveTextContent("Today 1.2M tokens");
    await user.click(btn);
    expect(await screen.findByText("Today: 1.2M tokens in 1 task")).toBeInTheDocument();
    unmount();

    vi.spyOn(api, "usage").mockResolvedValueOnce(makeReport([]));
    render(
      <ConfigProvider>
        <UsageChip isMobile={true} compact={false} onOpenUsage={vi.fn()} />
      </ConfigProvider>,
    );

    const mobileBtn = await screen.findByRole("button", { name: "Usage: today 0 tokens" });
    expect(mobileBtn).not.toHaveTextContent("Today");
    await user.click(mobileBtn);
    expect(await screen.findByText("No usage today yet.")).toBeInTheDocument();
  });

  it("hides the account name in compact and mobile variants", async () => {
    vi.spyOn(api, "accounts").mockResolvedValue({ accounts: [], providers: [] });
    const entry = makeEntry({
      id: "claude-2",
      label: "Claude Two",
      limits: {
        checkedAt: pastIso(60_000),
        status: "ok",
        detail: null,
        validUntil: futureIso(),
        windows: [
          {
            name: "five_hour",
            label: "5-hour",
            usedPercent: 72,
            resetsAt: futureIso(),
            validUntil: futureIso(),
          },
        ],
      },
    });
    vi.spyOn(api, "usage").mockResolvedValue(makeReport([entry]));

    const { rerender } = render(
      <ConfigProvider>
        <UsageChip isMobile={false} compact={true} onOpenUsage={vi.fn()} />
      </ConfigProvider>,
    );

    const compactBtn = await screen.findByRole("button", { name: "Usage: Claude Two, 5-hour 72%" });
    expect(compactBtn).toHaveTextContent("72%");
    expect(compactBtn).not.toHaveTextContent("Claude Two");

    rerender(
      <ConfigProvider>
        <UsageChip isMobile={true} compact={false} onOpenUsage={vi.fn()} />
      </ConfigProvider>,
    );

    const mobileBtn = screen.getByRole("button", { name: "Usage: Claude Two, 5-hour 72%" });
    expect(mobileBtn).toHaveTextContent("72%");
    expect(mobileBtn).not.toHaveTextContent("Claude Two");
  });

  it("renders popover content in sorted order with limits, outdated windows, limited badge, budgets, and Open Usage", async () => {
    const user = userEvent.setup();
    const onOpenUsage = vi.fn();
    vi.spyOn(api, "accounts").mockResolvedValue({ accounts: [], providers: [] });

    const checkedRecent = pastIso(5 * 60_000);
    const checkedOld = pastIso(14 * DAY_MS);

    const limitedAcc = makeEntry({
      id: "claude-lim",
      label: "Limited Claude",
      today: { tasks: 4, total_tokens: 400_000 },
      limits: {
        checkedAt: checkedRecent,
        status: "limited",
        detail: "Rate limit hit",
        resetsAt: futureIso(),
        validUntil: futureIso(),
        windows: [
          {
            name: "five_hour",
            label: "5-hour",
            usedPercent: 100,
            resetsAt: futureIso(),
            validUntil: futureIso(),
          },
        ],
      },
    });
    const budgetAcc = makeEntry({
      id: "codex-bud",
      label: "Budget Codex",
      today: { tasks: 6, total_tokens: 600_000 },
      limits: {
        checkedAt: checkedOld,
        status: "ok",
        detail: null,
        validUntil: pastIso(10 * DAY_MS),
        windows: [
          {
            name: "five_hour",
            label: "5-hour",
            usedPercent: 14,
            resetsAt: pastIso(10 * DAY_MS),
            validUntil: pastIso(10 * DAY_MS),
          },
          {
            name: "seven_day",
            label: "7-day",
            usedPercent: null,
            resetsAt: null,
            validUntil: pastIso(10 * DAY_MS),
          },
        ],
      },
      budget: { period: "day", tokens: 1_000_000, stop: false },
      budgetUsed: { tokens: 750_000, percent: 75, periodStart: pastIso(HOUR_MS) },
    });
    const budgetZeroAcc = makeEntry({
      id: "agy-zero-bud",
      label: "Fresh Budget",
      today: { tasks: 0, total_tokens: 0 },
      limits: {
        checkedAt: checkedRecent,
        status: "ok",
        detail: null,
        validUntil: futureIso(),
        windows: [
          {
            name: "five_hour",
            label: "5-hour",
            usedPercent: null,
            resetsAt: null,
            validUntil: futureIso(),
          },
        ],
      },
      budget: { period: "week", tokens: 500_000, stop: false },
      budgetUsed: null,
    });
    const tokensOnlyAcc = makeEntry({
      id: "agy-tok",
      label: "Tokens Only",
      today: { tasks: 4, total_tokens: 200_000 },
      limits: null,
    });
    const emptyLimitsAcc = makeEntry({
      id: "agy-empty-lim",
      label: "Empty Limits Idle",
      today: { tasks: 0, total_tokens: 0 },
      limits: {
        checkedAt: checkedOld,
        status: "limited",
        detail: null,
        validUntil: pastIso(10 * DAY_MS),
        windows: [],
      },
    });

    vi.spyOn(api, "usage").mockResolvedValue(
      makeReport([tokensOnlyAcc, emptyLimitsAcc, budgetZeroAcc, budgetAcc, limitedAcc]),
    );

    render(
      <ConfigProvider>
        <UsageChip isMobile={false} compact={false} onOpenUsage={onOpenUsage} />
      </ConfigProvider>,
    );

    const trigger = await screen.findByRole("button", {
      name: "Usage: Limited Claude, limit reached 100%",
    });
    await user.click(trigger);

    const popover = await screen.findByRole("tooltip");
    expect(within(popover).getByText("Today: 1.2M tokens in 14 tasks")).toBeInTheDocument();
    expect(within(popover).getByText("Limit reached")).toBeInTheDocument();
    expect(within(popover).getByText("400k today")).toBeInTheDocument();
    expect(within(popover).getByText("600k today")).toBeInTheDocument();
    expect(within(popover).getByText("200k today")).toBeInTheDocument();
    expect(within(popover).getByText("Out of date (was 14%)")).toBeInTheDocument();
    expect(within(popover).getByText("Out of date")).toBeInTheDocument();
    expect(within(popover).getByText("(N/A)")).toBeInTheDocument();
    expect(
      within(popover).getByText(/Updates with the next task on this account\./),
    ).toHaveAttribute("title", formatDateTime(checkedOld));
    expect(within(popover).getByText("Day budget")).toBeInTheDocument();
    expect(within(popover).getByText("Week budget")).toBeInTheDocument();

    const textOrder = popover.textContent ?? "";
    expect(textOrder.indexOf("Limited Claude")).toBeLessThan(textOrder.indexOf("Budget Codex"));
    expect(textOrder.indexOf("Budget Codex")).toBeLessThan(textOrder.indexOf("Tokens Only"));

    await user.click(within(popover).getByRole("button", { name: "Open Usage" }));
    expect(onOpenUsage).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      const popoverRoot = document.querySelector(".ant-popover");
      expect(popoverRoot?.className).toMatch(/ant-popover-hidden|ant-zoom-big-leave/);
    });
  });

  it("reloads on usage server events with debounce, not repeatedly without one, and once on local day change", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 30, 23, 55, 0));
    try {
      const handlers = new Map<string, (data: unknown) => void>();
      vi.mocked(useServerEvent).mockImplementation((name, handler) => {
        handlers.set(name, handler as (data: unknown) => void);
      });
      vi.spyOn(api, "accounts").mockResolvedValue({ accounts: [], providers: [] });

      const usageSpy = vi.spyOn(api, "usage").mockResolvedValue(
        makeReport([
          makeEntry({
            id: "claude-1",
            label: "Claude 1",
            today: { tasks: 1, total_tokens: 5000 },
          }),
        ]),
      );

      const { rerender, unmount } = render(
        <ConfigProvider>
          <UsageChip isMobile={false} compact={false} onOpenUsage={vi.fn()} />
        </ConfigProvider>,
      );

      await act(async () => {
        await Promise.resolve();
      });
      expect(usageSpy).toHaveBeenCalledTimes(1);

      await act(async () => {
        vi.advanceTimersByTime(60_000);
        await Promise.resolve();
      });
      expect(usageSpy).toHaveBeenCalledTimes(1);

      const onUsage = handlers.get("usage");
      expect(onUsage).toBeTypeOf("function");

      act(() => {
        onUsage?.({});
        onUsage?.({});
      });
      expect(usageSpy).toHaveBeenCalledTimes(1);

      await act(async () => {
        vi.advanceTimersByTime(1500);
        await Promise.resolve();
      });
      expect(usageSpy).toHaveBeenCalledTimes(2);

      vi.setSystemTime(new Date(2026, 11, 31, 0, 1, 0));
      rerender(
        <ConfigProvider>
          <UsageChip isMobile={false} compact={false} onOpenUsage={vi.fn()} />
        </ConfigProvider>,
      );
      await act(async () => {
        await Promise.resolve();
      });
      expect(usageSpy).toHaveBeenCalledTimes(3);

      act(() => {
        onUsage?.({});
      });
      unmount();
      await act(async () => {
        vi.advanceTimersByTime(2000);
        await Promise.resolve();
      });
      expect(usageSpy).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the last report when a reload fails and stays hidden if initial load fails", async () => {
    vi.useFakeTimers();
    try {
      const handlers = new Map<string, (data: unknown) => void>();
      vi.mocked(useServerEvent).mockImplementation((name, handler) => {
        handlers.set(name, handler as (data: unknown) => void);
      });
      vi.spyOn(api, "accounts").mockResolvedValue({ accounts: [], providers: [] });

      const initialReport = makeReport([
        makeEntry({
          id: "claude-2",
          label: "Claude 2",
          today: { tasks: 2, total_tokens: 15_000 },
        }),
      ]);
      const usageSpy = vi
        .spyOn(api, "usage")
        .mockResolvedValueOnce(initialReport)
        .mockRejectedValueOnce(new Error("Network error"));

      render(
        <ConfigProvider>
          <UsageChip isMobile={false} compact={false} onOpenUsage={vi.fn()} />
        </ConfigProvider>,
      );

      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.getByRole("button", { name: "Usage: today 15k tokens" })).toBeInTheDocument();

      act(() => {
        handlers.get("usage")?.({});
      });
      await act(async () => {
        vi.advanceTimersByTime(1500);
        await Promise.resolve();
      });

      expect(usageSpy).toHaveBeenCalledTimes(2);
      expect(screen.getByRole("button", { name: "Usage: today 15k tokens" })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }

    vi.spyOn(api, "usage").mockRejectedValueOnce(new Error("Initial failure"));
    const { container } = render(
      <ConfigProvider>
        <UsageChip isMobile={false} compact={false} onOpenUsage={vi.fn()} />
      </ConfigProvider>,
    );
    await waitFor(() => {
      expect(container).toBeEmptyDOMElement();
    });
  });
});
