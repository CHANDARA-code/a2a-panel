import { useEffect, useState } from "react";
import { budgetLabel, isLimited, isOutdated, levelOf, pressureOf } from "../../../src/limits";
import type { MiniAppApi } from "../api/calls";
import { ApiError } from "../api/resilience";
import type { AccountUsage } from "../types";
import { formatAge, formatTokens, formatUntil } from "./format";

export interface UsageScreenProps {
  api: MiniAppApi;
  usageStamp: string;
}

const PROVIDER_NAMES: Record<AccountUsage["provider"], string> = {
  agy: "Antigravity",
  claude: "Claude Code",
  codex: "Codex",
};

function hasUsage(account: AccountUsage): boolean {
  const own = account.sharesSignInWith === null;
  return (
    (own && (account.limits !== null || account.budget !== null)) ||
    account.today.total_tokens > 0 ||
    account.last7d.total_tokens > 0
  );
}

function compareAccounts(a: AccountUsage, b: AccountUsage, nowMs: number): number {
  const aCopy = a.sharesSignInWith !== null;
  const bCopy = b.sharesSignInWith !== null;
  if (aCopy !== bCopy) return aCopy ? 1 : -1;
  if (!aCopy) {
    const aPressure = pressureOf(a, nowMs)?.percent ?? -1;
    const bPressure = pressureOf(b, nowMs)?.percent ?? -1;
    if (aPressure !== bPressure) return bPressure - aPressure;
  }
  if (a.today.total_tokens !== b.today.total_tokens) {
    return b.today.total_tokens - a.today.total_tokens;
  }
  return b.last7d.total_tokens - a.last7d.total_tokens;
}

function accountPill(
  account: AccountUsage,
  nowMs: number,
): { label: string; className: string } | null {
  if (account.sharesSignInWith !== null) return null;
  if (isLimited(account.limits, nowMs)) {
    return { label: "Limit reached", className: "pill pill-danger" };
  }
  const pressure = pressureOf(account, nowMs);
  if (!pressure) return null;
  const level = levelOf(pressure.percent);
  if (level === "almost-out") {
    return { label: "Almost out", className: "pill pill-danger" };
  }
  if (level === "close") {
    return { label: "Getting close", className: "pill pill-warn" };
  }
  return null;
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value));
}

export function UsageScreen({ api, usageStamp }: UsageScreenProps) {
  const [accounts, setAccounts] = useState<AccountUsage[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    api
      .fetchUsage(controller.signal)
      .then((nextAccounts) => {
        if (controller.signal.aborted) return;
        setAccounts(nextAccounts);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof ApiError && err.code === "cancelled") return;
        setLoading(false);
        setError(err instanceof ApiError ? err.message : "Could not load usage.");
      });

    return () => controller.abort();
  }, [api, usageStamp, retryCount]);

  const errorBanner = error ? (
    <div className="banner banner-error banner-row" role="alert">
      <span>{error}</span>
      <button
        type="button"
        className="btn-secondary banner-btn"
        onClick={() => setRetryCount((n) => n + 1)}
      >
        Try again
      </button>
    </div>
  ) : null;

  if (accounts === null) {
    return (
      <div className="screen">
        {errorBanner}
        {loading ? (
          <section className="card empty-state" aria-live="polite">
            <p className="hint-text">Loading usage...</p>
          </section>
        ) : null}
      </div>
    );
  }

  const totalTokensToday = accounts.reduce((sum, account) => sum + account.today.total_tokens, 0);
  const totalTasksToday = accounts.reduce((sum, account) => sum + account.today.tasks, 0);

  const usedAccounts = accounts
    .filter(hasUsage)
    .sort((a, b) => compareAccounts(a, b, nowMs));
  const unusedAccounts = accounts.filter((account) => !hasUsage(account));

  return (
    <div className="screen">
      {errorBanner}

      {usedAccounts.length > 0 ? (
        <>
          <section className="card server-line" aria-label="Today's usage">
            <div className="server-stat">
              <strong>{formatTokens(totalTokensToday)} tokens today</strong>
            </div>
            <div className="server-meta">
              <span>{totalTasksToday === 1 ? "1 task" : `${totalTasksToday} tasks`}</span>
            </div>
          </section>

          <section className="section-group" aria-label="Accounts">
            <h2 className="section-heading">Accounts</h2>
            <ul className="item-list">
              {usedAccounts.map((account) => {
                const pill = accountPill(account, nowMs);
                const isCopy = account.sharesSignInWith !== null;
                const limits = isCopy ? null : account.limits;
                const limitsOutdated = limits !== null && isOutdated(limits.validUntil, nowMs);
                const budget = isCopy ? null : account.budget;
                const budgetUsed = isCopy ? null : account.budgetUsed;

                return (
                  <li key={account.id}>
                    <article className="card usage-card">
                      <div className="list-card-top">
                        <div className="usage-account-title">
                          <span className="item-title">{account.label}</span>
                          <span className="usage-provider">{PROVIDER_NAMES[account.provider]}</span>
                        </div>
                        {pill ? <span className={pill.className}>{pill.label}</span> : null}
                      </div>

                      <p className="usage-tokens">
                        {formatTokens(account.today.total_tokens)} today ·{" "}
                        {formatTokens(account.last7d.total_tokens)} in 7 days
                      </p>

                      {isCopy ? (
                        <p className="hint-text">Same limits as {account.sharesSignInWith}</p>
                      ) : (
                        <>
                          {limits && limits.status === "limited" && limitsOutdated ? (
                            <p className="hint-text">
                              Limit reached earlier. It is probably available again.
                            </p>
                          ) : null}

                          {limits && limits.resetsAt && !limitsOutdated ? (
                            <p className="hint-text">
                              resets in {formatUntil(limits.resetsAt, nowMs)}
                            </p>
                          ) : null}

                          {(limits && limits.windows.length > 0) || (budget && budgetUsed) ? (
                            <div className="usage-meters">
                              {limits?.windows.map((win) => {
                                const outdated = isOutdated(win.validUntil, nowMs);
                                if (outdated) {
                                  return (
                                    <div key={win.name} className="usage-meter">
                                      <div className="usage-meter-head">
                                        <span>{win.label}</span>
                                      </div>
                                      <p className="hint-text">
                                        {win.usedPercent !== null
                                          ? `Out of date (was ${Math.round(win.usedPercent)}%)`
                                          : "Out of date"}
                                      </p>
                                    </div>
                                  );
                                }
                                if (win.usedPercent === null) {
                                  return (
                                    <div key={win.name} className="usage-meter">
                                      <div className="usage-meter-head">
                                        <span>{win.label}</span>
                                      </div>
                                      {win.resetsAt ? (
                                        <p className="usage-meter-meta">
                                          resets in {formatUntil(win.resetsAt, nowMs)}
                                        </p>
                                      ) : null}
                                    </div>
                                  );
                                }
                                const level = levelOf(win.usedPercent);
                                return (
                                  <div key={win.name} className="usage-meter">
                                    <div className="usage-meter-head">
                                      <span>{win.label}</span>
                                      <span>{Math.round(win.usedPercent)}%</span>
                                    </div>
                                    <progress
                                      className={`usage-progress progress-${level}`}
                                      max={100}
                                      value={clampPercent(win.usedPercent)}
                                      aria-label={`${account.label}, ${win.label}`}
                                    />
                                    {win.resetsAt ? (
                                      <p className="usage-meter-meta">
                                        resets in {formatUntil(win.resetsAt, nowMs)}
                                      </p>
                                    ) : null}
                                  </div>
                                );
                              })}

                              {budget && budgetUsed ? (
                                <div className="usage-meter">
                                  <div className="usage-meter-head">
                                    <span>{budgetLabel(budget.period)}</span>
                                    <span>{Math.round(budgetUsed.percent)}%</span>
                                  </div>
                                  <progress
                                    className={`usage-progress progress-${levelOf(budgetUsed.percent)}`}
                                    max={100}
                                    value={clampPercent(budgetUsed.percent)}
                                    aria-label={`${account.label}, ${budgetLabel(budget.period)}`}
                                  />
                                  <p className="usage-meter-meta">
                                    {formatTokens(budgetUsed.tokens)} of {formatTokens(budget.tokens)}{" "}
                                    tokens
                                  </p>
                                </div>
                              ) : null}
                            </div>
                          ) : null}

                          {limits ? (
                            <p className="hint-text">
                              Checked {formatAge(limits.checkedAt, nowMs)}
                            </p>
                          ) : null}
                        </>
                      )}
                    </article>
                  </li>
                );
              })}
            </ul>
          </section>
        </>
      ) : (
        <section className="card empty-state">
          <h2 className="section-title">No usage yet</h2>
          <p className="hint-text">Tokens and limits appear here after the first task.</p>
        </section>
      )}

      {unusedAccounts.length > 0 ? (
        <details className="card usage-unused">
          <summary className="usage-unused-summary">
            Not used in the last 7 days ({unusedAccounts.length})
          </summary>
          <ul className="usage-unused-list">
            {unusedAccounts.map((account) => (
              <li key={account.id}>{account.label}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
