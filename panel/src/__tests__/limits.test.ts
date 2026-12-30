import { describe, expect, it } from "vitest";
import { isLimited, isOutdated, levelOf, pressureOf } from "../limits";
import type { AccountLimits, LimitSource } from "../limits";

const NOW = Date.parse("2026-12-30T10:00:00.000Z");
const LATER = "2026-12-30T12:00:00.000Z";
const EARLIER = "2026-12-30T08:00:00.000Z";

const limits = (extra: Partial<AccountLimits> = {}): AccountLimits => ({
  checkedAt: "2026-12-30T07:00:00.000Z",
  status: "ok",
  detail: null,
  validUntil: LATER,
  windows: [
    { name: "five_hour", label: "5-hour", usedPercent: 95, resetsAt: EARLIER, validUntil: EARLIER },
    { name: "seven_day", label: "7-day", usedPercent: 40, resetsAt: LATER, validUntil: LATER },
  ],
  ...extra,
});

const source = (extra: Partial<LimitSource> = {}): LimitSource => ({ limits: limits(), budget: null, budgetUsed: null, ...extra });

describe("limits", () => {
  it("knows when a value is out of date", () => {
    expect(isOutdated(EARLIER, NOW)).toBe(true);
    expect(isOutdated(LATER, NOW)).toBe(false);
  });

  it("ignores windows that were reset since the last check", () => {
    expect(pressureOf(source(), NOW)).toEqual({ percent: 40, label: "7-day", resetsAt: LATER });
  });

  it("counts a reached limit as 100% until it is out of date", () => {
    const limited = limits({ status: "limited", windows: [], resetsAt: LATER });
    expect(isLimited(limited, NOW)).toBe(true);
    expect(pressureOf(source({ limits: limited }), NOW)).toEqual({ percent: 100, label: "limit reached", resetsAt: LATER });
    const old = { ...limited, validUntil: EARLIER };
    expect(isLimited(old, NOW)).toBe(false);
    expect(pressureOf(source({ limits: old }), NOW)).toBeNull();
    expect(isLimited(null, NOW)).toBe(false);
  });

  it("compares the budget with the plan windows", () => {
    const budget = { period: "day" as const, tokens: 1000, stop: false };
    const budgetUsed = { tokens: 720, percent: 72, periodStart: EARLIER };
    expect(pressureOf(source({ budget, budgetUsed }), NOW)).toEqual({ percent: 72, label: "day budget", resetsAt: null });
    expect(pressureOf(source({ limits: null }), NOW)).toBeNull();
  });

  it("names the level from 70% and 90%", () => {
    expect([69, 70, 89, 90].map(levelOf)).toEqual(["ok", "close", "close", "almost-out"]);
  });
});
