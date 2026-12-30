import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AxiosError, AxiosHeaders, type AxiosAdapter, type AxiosResponse } from "axios";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { createMiniAppApi, type MiniAppApi } from "../api/calls";
import { MiniAppApiClient } from "../api/client";
import { ApiError } from "../api/resilience";
import { TabBar } from "../components/TabBar";
import { UsageScreen } from "../components/UsageScreen";
import { formatAge, formatTokens, formatUntil } from "../components/format";
import type { AccountUsage, State } from "../types";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function isoFromNow(offsetMs: number, baseMs = Date.now()): string {
  return new Date(baseMs + offsetMs).toISOString();
}

function makeMockApi(overrides: Partial<MiniAppApi> = {}): MiniAppApi {
  return {
    signIn: vi.fn(),
    signOut: vi.fn(),
    fetchState: vi.fn(),
    fetchOptions: vi.fn(),
    fetchUsage: vi.fn().mockResolvedValue([]),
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

function makeAccount(overrides: Partial<AccountUsage> = {}): AccountUsage {
  return {
    id: "acc-1",
    label: "Work Claude",
    provider: "claude",
    sharesSignInWith: null,
    today: { tasks: 0, total_tokens: 0 },
    last7d: { tasks: 0, total_tokens: 0 },
    limits: null,
    budget: null,
    budgetUsed: null,
    ...overrides,
  };
}

function makeResponse<T>(
  config: Parameters<AxiosAdapter>[0],
  status: number,
  data: T,
): AxiosResponse<T> {
  return {
    status,
    statusText: String(status),
    headers: AxiosHeaders.from({}),
    config,
    data,
  };
}

describe("usage formatters", () => {
  it("formats tokens compactly without trailing .0", () => {
    expect(formatTokens(-10)).toBe("0");
    expect(formatTokens(0)).toBe("0");
    expect(formatTokens(999)).toBe("999");
    expect(formatTokens(1_000)).toBe("1k");
    expect(formatTokens(1_200)).toBe("1.2k");
    expect(formatTokens(3_200)).toBe("3.2k");
    expect(formatTokens(5_000)).toBe("5k");
    expect(formatTokens(12_000)).toBe("12k");
    expect(formatTokens(576_000)).toBe("576k");
    expect(formatTokens(1_000_000)).toBe("1M");
    expect(formatTokens(1_200_000)).toBe("1.2M");
    expect(formatTokens(12_400_000)).toBe("12M");
  });

  it("formats future reset durations with formatUntil", () => {
    const now = Date.now();
    expect(formatUntil("not-a-date", now)).toBe("");
    expect(formatUntil(isoFromNow(-10_000, now), now)).toBe("under 1m");
    expect(formatUntil(isoFromNow(45_000, now), now)).toBe("under 1m");
    expect(formatUntil(isoFromNow(4 * MIN, now), now)).toBe("4m");
    expect(formatUntil(isoFromNow(HOUR, now), now)).toBe("1h");
    expect(formatUntil(isoFromNow(2 * HOUR + 5 * MIN, now), now)).toBe("2h 5m");
    expect(formatUntil(isoFromNow(2 * DAY, now), now)).toBe("2d");
    expect(formatUntil(isoFromNow(2 * DAY + 3 * HOUR, now), now)).toBe("2d 3h");
  });

  it("formats past ages with formatAge", () => {
    const now = Date.now();
    expect(formatAge("not-a-date", now)).toBe("");
    expect(formatAge(isoFromNow(10_000, now), now)).toBe("just now");
    expect(formatAge(isoFromNow(-30_000, now), now)).toBe("just now");
    expect(formatAge(isoFromNow(-5 * MIN, now), now)).toBe("5m ago");
    expect(formatAge(isoFromNow(-3 * HOUR, now), now)).toBe("3h ago");
    expect(formatAge(isoFromNow(-50 * DAY, now), now)).toBe("50d ago");
  });
});

describe("UsageScreen", () => {
  afterEach(() => {
    vi.useRealTimers();
    delete (window as { Telegram?: unknown }).Telegram;
  });

  it("orders by current pressure ignoring an outdated 95% window, and breaks ties by tokens", async () => {
    const now = Date.now();
    const accounts: AccountUsage[] = [
      makeAccount({
        id: "outdated-high",
        label: "Stale High",
        provider: "codex",
        today: { tasks: 2, total_tokens: 100_000 },
        last7d: { tasks: 4, total_tokens: 200_000 },
        limits: {
          checkedAt: isoFromNow(-3 * HOUR, now),
          status: "ok",
          detail: null,
          validUntil: isoFromNow(-HOUR, now),
          windows: [
            {
              name: "5h",
              label: "5-hour",
              usedPercent: 95,
              resetsAt: isoFromNow(-30 * MIN, now),
              validUntil: isoFromNow(-HOUR, now),
            },
          ],
        },
      }),
      makeAccount({
        id: "ok-pressure",
        label: "Steady Agy",
        provider: "agy",
        today: { tasks: 1, total_tokens: 50_000 },
        last7d: { tasks: 2, total_tokens: 120_000 },
        limits: {
          checkedAt: isoFromNow(-5 * MIN, now),
          status: "ok",
          detail: null,
          validUntil: isoFromNow(HOUR, now),
          windows: [
            {
              name: "5h",
              label: "5-hour",
              usedPercent: 40,
              resetsAt: isoFromNow(2 * HOUR + 5 * MIN + 30_000, now),
              validUntil: isoFromNow(HOUR, now),
            },
          ],
        },
      }),
      makeAccount({
        id: "almost-out",
        label: "Hot Claude",
        provider: "claude",
        today: { tasks: 5, total_tokens: 576_000 },
        last7d: { tasks: 10, total_tokens: 1_700_000 },
        limits: {
          checkedAt: isoFromNow(-2 * MIN, now),
          status: "ok",
          detail: null,
          validUntil: isoFromNow(HOUR, now),
          windows: [
            {
              name: "5h",
              label: "5-hour",
              usedPercent: 92,
              resetsAt: isoFromNow(HOUR + 10 * MIN, now),
              validUntil: isoFromNow(HOUR, now),
            },
          ],
        },
      }),
      makeAccount({
        id: "getting-close",
        label: "Warm Codex",
        provider: "codex",
        today: { tasks: 3, total_tokens: 200_000 },
        last7d: { tasks: 6, total_tokens: 600_000 },
        limits: {
          checkedAt: isoFromNow(-4 * MIN, now),
          status: "ok",
          detail: null,
          validUntil: isoFromNow(HOUR, now),
          windows: [
            {
              name: "5h",
              label: "5-hour",
              usedPercent: 75,
              resetsAt: null,
              validUntil: isoFromNow(HOUR, now),
            },
          ],
        },
      }),
      makeAccount({
        id: "tie-more-today",
        label: "No Limits Busy",
        provider: "claude",
        today: { tasks: 2, total_tokens: 150_000 },
        last7d: { tasks: 2, total_tokens: 150_000 },
      }),
      makeAccount({
        id: "tie-more-7d",
        label: "No Limits Week",
        provider: "agy",
        today: { tasks: 0, total_tokens: 100_000 },
        last7d: { tasks: 8, total_tokens: 900_000 },
      }),
    ];

    const api = makeMockApi({ fetchUsage: vi.fn().mockResolvedValue(accounts) });
    render(<UsageScreen api={api} usageStamp="s1" />);

    expect(screen.getByText("Loading usage...")).toBeInTheDocument();

    const cards = await screen.findAllByRole("article");
    const titles = cards.map((card) => within(card).getByText(/Hot Claude|Warm Codex|Steady Agy|No Limits Busy|No Limits Week|Stale High/).textContent);
    expect(titles).toEqual([
      "Hot Claude",
      "Warm Codex",
      "Steady Agy",
      "No Limits Busy",
      "No Limits Week",
      "Stale High",
    ]);

    expect(within(cards[0]).getByText("Almost out")).toBeInTheDocument();
    expect(within(cards[0]).getByText("Claude Code")).toBeInTheDocument();
    expect(within(cards[0]).getByText("576k today · 1.7M in 7 days")).toBeInTheDocument();
    expect(within(cards[0]).getByLabelText("Hot Claude, 5-hour")).toHaveClass("progress-almost-out");

    expect(within(cards[1]).getByText("Getting close")).toBeInTheDocument();
    expect(within(cards[1]).getByText("Codex")).toBeInTheDocument();
    expect(within(cards[1]).getByLabelText("Warm Codex, 5-hour")).toHaveClass("progress-close");

    expect(within(cards[2]).getByText("Antigravity")).toBeInTheDocument();
    expect(within(cards[2]).queryByText(/Almost out|Getting close|Limit reached/)).not.toBeInTheDocument();
    expect(within(cards[2]).getByLabelText("Steady Agy, 5-hour")).toHaveClass("progress-ok");
    expect(within(cards[2]).getByText("resets in 2h 5m")).toBeInTheDocument();
    expect(within(cards[2]).getByText("Checked 5m ago")).toBeInTheDocument();
  });

  it("shows Limit reached only for a current limit, handles outdated limits and windows without progress bars", async () => {
    const now = Date.now();
    const accounts: AccountUsage[] = [
      makeAccount({
        id: "current-limited",
        label: "Blocked Claude",
        provider: "claude",
        today: { tasks: 1, total_tokens: 10_000 },
        last7d: { tasks: 1, total_tokens: 10_000 },
        limits: {
          checkedAt: isoFromNow(-2 * MIN, now),
          status: "limited",
          detail: "429",
          resetsAt: isoFromNow(HOUR + 15_000, now),
          validUntil: isoFromNow(HOUR, now),
          windows: [
            {
              name: "unknown-win",
              label: "Daily",
              usedPercent: null,
              resetsAt: isoFromNow(30 * MIN + 30_000, now),
              validUntil: isoFromNow(HOUR, now),
            },
            {
              name: "unknown-no-reset",
              label: "Weekly",
              usedPercent: null,
              resetsAt: null,
              validUntil: isoFromNow(HOUR, now),
            },
          ],
        },
      }),
      makeAccount({
        id: "old-limited",
        label: "Recovered Codex",
        provider: "codex",
        today: { tasks: 0, total_tokens: 0 },
        last7d: { tasks: 1, total_tokens: 5_000 },
        limits: {
          checkedAt: isoFromNow(-2 * HOUR, now),
          status: "limited",
          detail: "429",
          resetsAt: isoFromNow(-HOUR, now),
          validUntil: isoFromNow(-HOUR, now),
          windows: [
            {
              name: "5h",
              label: "5-hour",
              usedPercent: 14,
              resetsAt: isoFromNow(-HOUR, now),
              validUntil: isoFromNow(-HOUR, now),
            },
            {
              name: "week",
              label: "7-day",
              usedPercent: null,
              resetsAt: null,
              validUntil: isoFromNow(-HOUR, now),
            },
          ],
        },
      }),
    ];

    const api = makeMockApi({ fetchUsage: vi.fn().mockResolvedValue(accounts) });
    render(<UsageScreen api={api} usageStamp="s1" />);

    const cards = await screen.findAllByRole("article");
    expect(screen.getByText("10k tokens today")).toBeInTheDocument();
    expect(screen.getByText("1 task")).toBeInTheDocument();

    expect(within(cards[0]).getByText("Limit reached")).toBeInTheDocument();
    expect(within(cards[0]).getByText("resets in 1h")).toBeInTheDocument();
    expect(within(cards[0]).getByText("Daily")).toBeInTheDocument();
    expect(within(cards[0]).getByText("resets in 30m")).toBeInTheDocument();
    expect(within(cards[0]).getByText("Weekly")).toBeInTheDocument();
    expect(within(cards[0]).queryByRole("progressbar")).not.toBeInTheDocument();

    expect(within(cards[1]).queryByText("Limit reached")).not.toBeInTheDocument();
    expect(
      within(cards[1]).getByText("Limit reached earlier. It is probably available again."),
    ).toBeInTheDocument();
    expect(within(cards[1]).getByText("Out of date (was 14%)")).toBeInTheDocument();
    expect(within(cards[1]).getByText("Out of date")).toBeInTheDocument();
    expect(within(cards[1]).queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("renders budget bars, places copies last with their own tokens counted in the top total, and lists unused accounts", async () => {
    const now = Date.now();
    const accounts: AccountUsage[] = [
      makeAccount({
        id: "copy-1",
        label: "Copy Account A",
        provider: "claude",
        sharesSignInWith: "primary-1",
        today: { tasks: 6, total_tokens: 700_000 },
        last7d: { tasks: 12, total_tokens: 900_000 },
        limits: {
          checkedAt: isoFromNow(-MIN, now),
          status: "limited",
          detail: null,
          validUntil: isoFromNow(HOUR, now),
          windows: [],
        },
      }),
      makeAccount({
        id: "copy-2",
        label: "Copy Account B",
        provider: "claude",
        sharesSignInWith: "primary-1",
        today: { tasks: 2, total_tokens: 100_000 },
        last7d: { tasks: 5, total_tokens: 300_000 },
      }),
      makeAccount({
        id: "primary-1",
        label: "Primary Day",
        provider: "claude",
        today: { tasks: 4, total_tokens: 200_000 },
        last7d: { tasks: 8, total_tokens: 500_000 },
        budget: { period: "day", tokens: 5_000, stop: true },
        budgetUsed: { tokens: 3_200, percent: 64, periodStart: isoFromNow(-4 * HOUR, now) },
      }),
      makeAccount({
        id: "primary-week",
        label: "Primary Week",
        provider: "codex",
        today: { tasks: 1, total_tokens: 150_000 },
        last7d: { tasks: 3, total_tokens: 300_000 },
        budget: { period: "week", tokens: 500_000, stop: false },
        budgetUsed: { tokens: 400_000, percent: 80, periodStart: isoFromNow(-2 * DAY, now) },
      }),
      makeAccount({
        id: "primary-month",
        label: "Primary Month",
        provider: "agy",
        today: { tasks: 1, total_tokens: 50_000 },
        last7d: { tasks: 2, total_tokens: 100_000 },
        budget: { period: "month", tokens: 1_000_000, stop: false },
        budgetUsed: { tokens: 950_000, percent: 95, periodStart: isoFromNow(-10 * DAY, now) },
      }),
      makeAccount({
        id: "copy-3",
        label: "Copy Account C",
        provider: "codex",
        sharesSignInWith: "primary-1",
        today: { tasks: 0, total_tokens: 0 },
        last7d: { tasks: 1, total_tokens: 50_000 },
      }),
      makeAccount({
        id: "copy-idle",
        label: "Unused copy",
        sharesSignInWith: "primary-1",
        budget: { period: "day", tokens: 5_000, stop: false },
        budgetUsed: { tokens: 3_200, percent: 64, periodStart: isoFromNow(-HOUR) },
      }),
      makeAccount({ id: "idle-1", label: "Spare One", provider: "agy" }),
      makeAccount({ id: "idle-2", label: "Spare Two", provider: "codex" }),
    ];

    const api = makeMockApi({ fetchUsage: vi.fn().mockResolvedValue(accounts) });
    render(<UsageScreen api={api} usageStamp="s1" />);

    const cards = await screen.findAllByRole("article");
    expect(screen.getByText("1.2M tokens today")).toBeInTheDocument();
    expect(screen.getByText("14 tasks")).toBeInTheDocument();

    const order = cards.map((card) => card.querySelector(".item-title")?.textContent);
    expect(order).toEqual([
      "Primary Month",
      "Primary Week",
      "Primary Day",
      "Copy Account A",
      "Copy Account B",
      "Copy Account C",
    ]);

    expect(within(cards[0]).getByText("Month budget")).toBeInTheDocument();
    expect(within(cards[0]).getByLabelText("Primary Month, Month budget")).toHaveClass("progress-almost-out");

    expect(within(cards[1]).getByText("Week budget")).toBeInTheDocument();
    expect(within(cards[1]).getByLabelText("Primary Week, Week budget")).toHaveClass("progress-close");

    expect(within(cards[2]).getByText("Day budget")).toBeInTheDocument();
    expect(within(cards[2]).getByText("3.2k of 5k tokens")).toBeInTheDocument();
    const dayBar = within(cards[2]).getByLabelText("Primary Day, Day budget") as HTMLProgressElement;
    expect(dayBar.value).toBe(64);
    expect(dayBar.max).toBe(100);
    expect(dayBar).toHaveClass("progress-ok");

    expect(within(cards[3]).getByText("Same limits as primary-1")).toBeInTheDocument();
    expect(within(cards[3]).getByText("700k today · 900k in 7 days")).toBeInTheDocument();
    expect(within(cards[3]).queryByText("Limit reached")).not.toBeInTheDocument();
    expect(within(cards[3]).queryByRole("progressbar")).not.toBeInTheDocument();

    expect(screen.getByText("Not used in the last 7 days (3)")).toBeInTheDocument();
    expect(screen.getByText("Unused copy")).toBeInTheDocument();
    expect(screen.getByText("Spare One")).toBeInTheDocument();
    expect(screen.getByText("Spare Two")).toBeInTheDocument();
  });

  it("renders empty state when no accounts have usage", async () => {
    const api = makeMockApi({
      fetchUsage: vi.fn().mockResolvedValue([makeAccount({ id: "unused", label: "Idle Only" })]),
    });
    render(<UsageScreen api={api} usageStamp="s1" />);

    expect(await screen.findByText("No usage yet")).toBeInTheDocument();
    expect(screen.getByText("Tokens and limits appear here after the first task.")).toBeInTheDocument();
    expect(screen.getByText("Not used in the last 7 days (1)")).toBeInTheDocument();
  });

  it("shows error banner with Try again, keeps earlier data visible on reload error, and ignores cancelled errors", async () => {
    const account = makeAccount({
      id: "acc-1",
      label: "Main Account",
      today: { tasks: 2, total_tokens: 12_000 },
      last7d: { tasks: 2, total_tokens: 12_000 },
    });

    const fetchUsage = vi
      .fn()
      .mockRejectedValueOnce(new Error("boom"))
      .mockRejectedValueOnce(new ApiError({ message: "Server unavailable", code: "busy", status: 503 }))
      .mockResolvedValueOnce([account])
      .mockRejectedValueOnce(new ApiError({ message: "Request cancelled.", code: "cancelled", status: 0 }))
      .mockRejectedValueOnce(new ApiError({ message: "Reload failed", code: "busy", status: 503 }))
      .mockResolvedValueOnce([
        { ...account, today: { tasks: 3, total_tokens: 25_000 }, last7d: { tasks: 3, total_tokens: 25_000 } },
      ]);

    const api = makeMockApi({ fetchUsage });
    const { rerender } = render(<UsageScreen api={api} usageStamp="s1" />);

    expect(await screen.findByText("Could not load usage.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Server unavailable")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Main Account")).toBeInTheDocument();
    expect(screen.getByText("12k tokens today")).toBeInTheDocument();

    rerender(<UsageScreen api={api} usageStamp="s2" />);
    await waitFor(() => {
      expect(fetchUsage).toHaveBeenCalledTimes(4);
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("Main Account")).toBeInTheDocument();

    rerender(<UsageScreen api={api} usageStamp="s3" />);
    expect(await screen.findByText("Reload failed")).toBeInTheDocument();
    expect(screen.getByText("Main Account")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("25k tokens today")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("reloads when usageStamp changes, aborts earlier in-flight request, and does not poll over 5 minutes while updating clock text", async () => {
    vi.useFakeTimers();
    const baseNow = Date.now();
    vi.setSystemTime(baseNow);

    const firstAccount = makeAccount({
      id: "acc-clock",
      label: "Clock Account",
      today: { tasks: 1, total_tokens: 4_000 },
      last7d: { tasks: 1, total_tokens: 4_000 },
      limits: {
        checkedAt: isoFromNow(0, baseNow),
        status: "ok",
        detail: null,
        validUntil: isoFromNow(2 * MIN, baseNow),
        windows: [
          {
            name: "5h",
            label: "5-hour",
            usedPercent: 30,
            resetsAt: isoFromNow(10 * MIN, baseNow),
            validUntil: isoFromNow(2 * MIN, baseNow),
          },
        ],
      },
    });

    const signals: AbortSignal[] = [];
    let resolvePending: ((value: AccountUsage[]) => void) | null = null;
    let rejectPending: ((err: unknown) => void) | null = null;
    const fetchUsage = vi
      .fn()
      .mockImplementationOnce((signal?: AbortSignal) => {
        if (signal) signals.push(signal);
        return Promise.resolve([firstAccount]);
      })
      .mockImplementationOnce((signal?: AbortSignal) => {
        if (signal) signals.push(signal);
        return new Promise<AccountUsage[]>((resolve) => {
          resolvePending = resolve;
        });
      })
      .mockImplementationOnce((signal?: AbortSignal) => {
        if (signal) signals.push(signal);
        return new Promise<AccountUsage[]>((_resolve, reject) => {
          rejectPending = reject;
        });
      })
      .mockImplementationOnce((signal?: AbortSignal) => {
        if (signal) signals.push(signal);
        return Promise.resolve([
          { ...firstAccount, today: { tasks: 2, total_tokens: 9_000 }, last7d: { tasks: 2, total_tokens: 9_000 } },
        ]);
      });

    const api = makeMockApi({ fetchUsage });
    const { rerender } = render(<UsageScreen api={api} usageStamp="stamp-1" />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchUsage).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Checked just now")).toBeInTheDocument();
    expect(screen.getByLabelText("Clock Account, 5-hour")).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * MIN);
    });

    expect(fetchUsage).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Checked 5m ago")).toBeInTheDocument();
    expect(screen.getByText("Out of date (was 30%)")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();

    rerender(<UsageScreen api={api} usageStamp="stamp-2" />);
    expect(fetchUsage).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Clock Account")).toBeInTheDocument();
    expect(signals[1]?.aborted).toBe(false);

    rerender(<UsageScreen api={api} usageStamp="stamp-3" />);
    expect(signals[1]?.aborted).toBe(true);
    expect(fetchUsage).toHaveBeenCalledTimes(3);

    rerender(<UsageScreen api={api} usageStamp="stamp-4" />);
    expect(signals[2]?.aborted).toBe(true);
    expect(fetchUsage).toHaveBeenCalledTimes(4);

    await act(async () => {
      resolvePending?.([]);
      rejectPending?.(new Error("aborted"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByText("9k tokens today")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("opens the Usage screen from the Usage tab in App", async () => {
    const now = Date.now();
    const state: State = {
      revision: "rev-1",
      usageStamp: "u-1",
      server: { version: "1.0.0", startedAt: isoFromNow(-HOUR, now), running: 0, limit: 4 },
      permissions: { startWork: true, startWorkReason: null, terminals: "off" },
      tasks: [],
      runs: [],
      sessions: [],
      approvals: [],
    };
    const usageAccounts: AccountUsage[] = [
      makeAccount({
        id: "app-acc",
        label: "App Claude",
        provider: "claude",
        today: { tasks: 3, total_tokens: 150_000 },
        last7d: { tasks: 7, total_tokens: 450_000 },
      }),
    ];

    let stateCalls = 0;
    const adapter: AxiosAdapter = async (config) => {
      if (config.url === "/api/session") {
        return makeResponse(config, 201, {
          token: "tok-usage",
          expiresAt: isoFromNow(HOUR, now),
          user: { id: 1, name: "Alice" },
        });
      }
      if (config.url?.startsWith("/api/state")) {
        stateCalls += 1;
        if (stateCalls === 1) {
          return makeResponse(config, 200, state);
        }
        return new Promise((_, reject) => {
          const signal = config.signal as AbortSignal | undefined;
          signal?.addEventListener("abort", () => {
            reject(new AxiosError("canceled", "ERR_CANCELED", config));
          });
        });
      }
      if (config.url === "/api/usage") {
        return makeResponse(config, 200, { accounts: usageAccounts });
      }
      return makeResponse(config, 200, {});
    };

    const client = new MiniAppApiClient({ adapter, getInitData: () => "init-data" });
    const api = createMiniAppApi(client);

    render(<App client={client} api={api} readInitData={() => "init-data"} />);

    const usageTab = await screen.findByRole("button", { name: "Usage" });
    fireEvent.click(usageTab);

    expect(await screen.findByText("App Claude")).toBeInTheDocument();
    expect(screen.getByText("150k tokens today")).toBeInTheDocument();
    expect(usageTab).toHaveAttribute("aria-current", "page");
  });
});

describe("TabBar", () => {
  it("marks only the open tab as active, gives every tab an icon and reports the selected one", () => {
    const onSelect = vi.fn();
    const { rerender } = render(<TabBar active="overview" pendingCount={0} onSelect={onSelect} />);
    const tabs = screen.getAllByRole("button");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Overview", "Approvals", "New", "Sessions", "Usage"]);
    for (const tab of tabs) expect(tab.querySelector("svg[aria-hidden='true'] .tab-shape")).not.toBeNull();
    const active = () => screen.getAllByRole("button").filter((tab) => tab.classList.contains("tab-active"));
    expect(active()).toEqual([screen.getByRole("button", { name: "Overview", current: "page" })]);

    fireEvent.click(screen.getByRole("button", { name: "Usage" }));
    expect(onSelect).toHaveBeenCalledWith("usage");
    rerender(<TabBar active="usage" pendingCount={0} onSelect={onSelect} />);
    expect(active()).toEqual([screen.getByRole("button", { name: "Usage", current: "page" })]);
  });

  it("shows how many approvals wait, up to 99+", () => {
    const { rerender } = render(<TabBar active="new" pendingCount={3} onSelect={vi.fn()} />);
    expect(screen.getByLabelText("3 pending")).toHaveTextContent("3");
    rerender(<TabBar active="new" pendingCount={120} onSelect={vi.fn()} />);
    expect(screen.getByLabelText("120 pending")).toHaveTextContent("99+");
    rerender(<TabBar active="new" pendingCount={0} onSelect={vi.fn()} />);
    expect(screen.queryByLabelText(/pending/)).not.toBeInTheDocument();
  });
});
