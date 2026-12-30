export interface WindowLimit {
  name: string;
  label: string;
  usedPercent: number | null;
  resetsAt: string | null;
  validUntil: string;
}

export interface AccountLimits {
  checkedAt: string;
  status: "ok" | "limited" | "unknown";
  detail: string | null;
  resetsAt?: string | null;
  windows: WindowLimit[];
  validUntil: string;
}

export interface AccountBudget {
  period: "day" | "week" | "month";
  tokens: number;
  stop: boolean;
}

export interface BudgetUsed {
  tokens: number;
  percent: number;
  periodStart: string;
}

export interface LimitSource {
  limits: AccountLimits | null;
  budget: AccountBudget | null;
  budgetUsed: BudgetUsed | null;
}

export interface Pressure {
  percent: number;
  label: string;
  resetsAt: string | null;
}

export type PressureLevel = "ok" | "close" | "almost-out";

export function isOutdated(validUntil: string, nowMs = Date.now()): boolean {
  return Date.parse(validUntil) <= nowMs;
}

export function isLimited(limits: AccountLimits | null, nowMs = Date.now()): boolean {
  return limits?.status === "limited" && !isOutdated(limits.validUntil, nowMs);
}

export function levelOf(percent: number): PressureLevel {
  return percent >= 90 ? "almost-out" : percent >= 70 ? "close" : "ok";
}

export function budgetLabel(period: AccountBudget["period"]): string {
  return `${period[0].toUpperCase()}${period.slice(1)} budget`;
}

export function pressureOf({ limits, budget, budgetUsed }: LimitSource, nowMs = Date.now()): Pressure | null {
  const found: Pressure[] = [];
  if (limits && isLimited(limits, nowMs)) found.push({ percent: 100, label: "limit reached", resetsAt: limits.resetsAt ?? null });
  for (const { usedPercent, label, resetsAt, validUntil } of limits?.windows ?? []) {
    if (usedPercent !== null && !isOutdated(validUntil, nowMs)) found.push({ percent: usedPercent, label, resetsAt });
  }
  if (budget && budgetUsed) found.push({ percent: budgetUsed.percent, label: budgetLabel(budget.period), resetsAt: null });
  return found.sort((a, b) => b.percent - a.percent)[0] ?? null;
}
