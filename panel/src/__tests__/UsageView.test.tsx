import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp, ConfigProvider } from "antd";
import { UsageView } from "../components/UsageView";
import { api } from "../api";
import type { AccountUsageEntry, AccountUsageReport } from "../api";
import { useServerEvent } from "../events";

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
    const limits = { checkedAt: null, status: "limited", detail: null, windows: [] } as unknown as AccountUsageEntry["limits"];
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
    render(
      <AntApp>
        <UsageView isMobile={false} />
      </AntApp>,
    );
    expect(await screen.findAllByText("Same limits as active-1")).toHaveLength(2);
    expect(screen.getByText("Near plan limit").closest(".ant-statistic")).toHaveTextContent(/Near plan limit1$/);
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
