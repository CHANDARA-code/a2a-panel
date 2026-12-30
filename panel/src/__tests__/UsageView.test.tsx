import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp, ConfigProvider } from "antd";
import { UsageView } from "../components/UsageView";
import { api } from "../api";
import type { AccountUsageEntry, AccountUsageReport } from "../api";
import { useServerEvent } from "../events";
import { formatDateTime } from "../format";

vi.mock("../events", () => ({
  useServerEvent: vi.fn(),
  useServerConnection: () => ({ connected: true, failed: false }),
}));

function makeEntry(i: number, active: boolean): AccountUsageEntry {
  return {
    id: active ? `active-${i}` : `idle-${i}`,
    provider: i % 2 === 0 ? "claude" : "codex",
    label: active ? `Active Account ${i}` : `Idle Account ${i}`,
    system: false,
    identity: null,
    avatarUrl: null,
    totals: {
      tasks: active ? 5 : 0,
      input_tokens: active ? 1000 : 0,
      output_tokens: active ? 500 : 0,
      thinking_tokens: 0,
      cache_read_tokens: 0,
      total_tokens: active ? 1500 : 0,
      cost_usd: active ? 0.05 : 0,
    },
    today: { tasks: active ? 1 : 0, total_tokens: active ? 300 : 0 },
    last7d: { tasks: active ? 5 : 0, total_tokens: active ? 1500 : 0 },
    byDay: [{ date: "2026-12-05", tasks: active ? 1 : 0, total_tokens: active ? 300 : 0 }],
    byRole: active ? [{ role: "web-engineer", tasks: 5, total_tokens: 1500 }] : [],
    byModel: active ? [{ model: "claude-sonnet-4-6", tasks: 5, total_tokens: 1500, cost_usd: 0.05 }] : [],
    lastUsedAt: active ? "2026-12-05T12:00:00.000Z" : null,
    limits: null,
    budget: active && i === 0 ? { period: "month", tokens: 10_000, stop: false } : null,
    budgetUsed: active && i === 0 ? { tokens: 1500, percent: 15, periodStart: "2026-12-01T00:00:00.000Z" } : null,
  };
}

describe("UsageView pagination and zero-usage truncation", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("paginates active accounts to 20 per page, truncates zero-usage list, and supports search", async () => {
    const user = userEvent.setup();
    const activeEntries = Array.from({ length: 28 }, (_, i) => makeEntry(i, true));
    const zeroEntries = Array.from({ length: 30 }, (_, i) => makeEntry(i, false));
    const report: AccountUsageReport = {
      days: 30,
      from: "2026-11-06",
      to: "2026-12-05",
      generatedAt: "2026-12-05T12:00:00.000Z",
      totals: { tasks: 140, total_tokens: 42000, cost_usd: 1.4 },
      accounts: [...activeEntries, ...zeroEntries],
    };

    vi.spyOn(api, "usage").mockResolvedValue(report);
    vi.spyOn(api, "accounts").mockResolvedValue({ accounts: [], providers: [] });

    render(
      <ConfigProvider>
        <AntApp>
          <UsageView isMobile={false} />
        </AntApp>
      </ConfigProvider>
    );

    await waitFor(() => {
      expect(screen.getByText("Active Account 0")).toBeInTheDocument();
    });

    // Page 1 shows 0..19, not 27
    expect(screen.queryByText("Active Account 27")).not.toBeInTheDocument();

    // Zero-usage summary truncates 30 idle accounts beyond 20
    expect(screen.getByText(/and 10 more/i)).toBeInTheDocument();

    // Searching jumps directly to Active Account 27
    const searchInput = screen.getByPlaceholderText(/filter .* active accounts/i);
    await user.type(searchInput, "Active Account 27");
    await waitFor(() => {
      expect(screen.getByText("Active Account 27")).toBeInTheDocument();
    });
  });

  it("counts a sign-in near its plan limit once, however many copies use it", async () => {
    const later = new Date(Date.now() + 3_600_000).toISOString();
    const checkedAt = new Date(Date.now() - 60_000).toISOString();
    const limits: AccountUsageEntry["limits"] = {
      checkedAt,
      status: "limited",
      detail: null,
      validUntil: later,
      windows: [],
    };
    const original = { ...makeEntry(1, true), limits };
    const copies = [2, 3].map((i) => ({ ...makeEntry(i, true), limits, sharesSignInWith: original.id }));
    vi.spyOn(api, "usage").mockResolvedValue({
      days: 30,
      from: "2026-11-06",
      to: "2026-12-05",
      generatedAt: "2026-12-05T12:00:00.000Z",
      totals: { tasks: 15, total_tokens: 4500, cost_usd: 0.15 },
      accounts: [original, ...copies],
    });
    vi.spyOn(api, "accounts").mockResolvedValue({ accounts: [], providers: [] });
    const view = () => (
      <AntApp>
        <UsageView isMobile={false} />
      </AntApp>
    );
    const { rerender } = render(view());
    expect(await screen.findAllByText("Same limits as active-1")).toHaveLength(2);
    expect(screen.getByText("Near plan limit").closest(".ant-statistic")).toHaveTextContent(/Near plan limit1$/);
    expect(screen.getAllByText("Provider rate limit active. Checked 1m ago.")).toHaveLength(3);
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(later) + 1000);
    rerender(view());
    expect(screen.getByText("Near plan limit").closest(".ant-statistic")).toHaveTextContent(/Near plan limit0$/);
    expect(screen.queryByText("Account limited")).not.toBeInTheDocument();
  });

  it("renders outdated windows without a bar and distinguishes current vs outdated limited alerts", async () => {
    const now = Date.now();
    const later = new Date(now + 2 * 3_600_000).toISOString();
    const earlier = new Date(now - 2 * 3_600_000).toISOString();
    const oldCheck = new Date(now - 14 * 86_400_000).toISOString();
    const recentCheck = new Date(now - 5 * 60_000).toISOString();

    const outdatedWindowAcc: AccountUsageEntry = {
      ...makeEntry(1, true),
      label: "Outdated Window Account",
      limits: {
        checkedAt: oldCheck,
        status: "ok",
        detail: null,
        validUntil: earlier,
        windows: [
          {
            name: "five_hour",
            label: "5-hour",
            usedPercent: 14,
            resetsAt: earlier,
            validUntil: earlier,
          },
        ],
      },
    };

    const outdatedLimitedAcc: AccountUsageEntry = {
      ...makeEntry(2, true),
      label: "Outdated Limited Account",
      limits: {
        checkedAt: oldCheck,
        status: "limited",
        detail: "Old rate limit",
        resetsAt: earlier,
        validUntil: earlier,
        windows: [],
      },
    };

    const currentLimitedAcc: AccountUsageEntry = {
      ...makeEntry(3, true),
      label: "Current Limited Account",
      limits: {
        checkedAt: recentCheck,
        status: "limited",
        detail: "Hit plan cap",
        resetsAt: later,
        validUntil: later,
        windows: [
          {
            name: "five_hour",
            label: "5-hour",
            usedPercent: 92,
            resetsAt: later,
            validUntil: later,
          },
        ],
      },
    };

    const currentLimitedPeriodAcc: AccountUsageEntry = {
      ...makeEntry(4, true),
      label: "Period Detail Account",
      limits: {
        checkedAt: recentCheck,
        status: "limited",
        detail: "Quota exhausted.",
        resetsAt: later,
        validUntil: later,
        windows: [],
      },
    };

    vi.spyOn(api, "usage").mockResolvedValue({
      days: 30,
      from: "2026-11-30",
      to: "2026-12-30",
      generatedAt: new Date(now).toISOString(),
      totals: { tasks: 20, total_tokens: 6000, cost_usd: 0.2 },
      accounts: [outdatedWindowAcc, outdatedLimitedAcc, currentLimitedAcc, currentLimitedPeriodAcc],
    });
    vi.spyOn(api, "accounts").mockResolvedValue({ accounts: [], providers: [] });

    render(
      <ConfigProvider>
        <AntApp>
          <UsageView isMobile={false} />
        </AntApp>
      </ConfigProvider>,
    );

    const outdatedCard = (await screen.findByText("Outdated Window Account")).closest(".ant-card") as HTMLElement;
    expect(within(outdatedCard).getByText("Out of date (was 14%)")).toBeInTheDocument();
    expect(outdatedCard.querySelector(".ant-progress")).toBeNull();
    const oldCheckedEl = within(outdatedCard).getByText(/Updates with the next task on this account\./);
    expect(oldCheckedEl).toHaveAttribute("title", formatDateTime(oldCheck));

    const outdatedLimitedCard = screen.getByText("Outdated Limited Account").closest(".ant-card") as HTMLElement;
    expect(within(outdatedLimitedCard).queryByText("Account limited")).not.toBeInTheDocument();
    expect(
      within(outdatedLimitedCard).getByText(
        /^Limit reached \d+[dhms]+ ago\. It is probably available again; the next task will show it\.$/,
      ),
    ).toBeInTheDocument();

    const currentLimitedCard = screen.getByText("Current Limited Account").closest(".ant-card") as HTMLElement;
    expect(within(currentLimitedCard).getByText("Account limited")).toBeInTheDocument();
    expect(within(currentLimitedCard).getByText(/Hit plan cap\. Resets in/)).toBeInTheDocument();
    expect(currentLimitedCard.querySelector(".ant-progress")).not.toBeNull();
    expect(within(currentLimitedCard).getByText(/resets in /)).toBeInTheDocument();

    const periodDetailCard = screen.getByText("Period Detail Account").closest(".ant-card") as HTMLElement;
    expect(within(periodDetailCard).getByText(/Quota exhausted\. Resets in/)).toBeInTheDocument();

    expect(screen.getByText("Near plan limit").closest(".ant-statistic")).toHaveTextContent(
      /Near plan limit2$/,
    );
  });

  it("debounces usage SSE bursts and clears pending refetch timer on unmount", async () => {
    vi.useFakeTimers();
    try {
      const handlers = new Map<string, (data: unknown) => void>();
      vi.mocked(useServerEvent).mockImplementation((name, handler) => {
        handlers.set(name, handler as (data: unknown) => void);
      });

      const report: AccountUsageReport = {
        days: 30,
        from: "2026-11-06",
        to: "2026-12-05",
        generatedAt: "2026-12-05T12:00:00.000Z",
        totals: { tasks: 5, total_tokens: 1500, cost_usd: 0.05 },
        accounts: [makeEntry(0, true)],
      };

      const usageSpy = vi.spyOn(api, "usage").mockResolvedValue(report);
      vi.spyOn(api, "accounts").mockResolvedValue({ accounts: [], providers: [] });

      const { unmount } = render(
        <ConfigProvider>
          <AntApp>
            <UsageView isMobile={false} />
          </AntApp>
        </ConfigProvider>,
      );

      await act(async () => {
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

      act(() => {
        onUsage?.({});
      });
      unmount();

      await act(async () => {
        vi.advanceTimersByTime(2000);
        await Promise.resolve();
      });
      expect(usageSpy).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
