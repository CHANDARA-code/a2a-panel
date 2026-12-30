import { useCallback, useEffect, useMemo, useState } from "react";
import { createMiniAppApi, type MiniAppApi } from "./api/calls";
import { MiniAppApiClient } from "./api/client";
import { ApprovalsScreen } from "./components/ApprovalsScreen";
import { NewScreen } from "./components/NewScreen";
import { OverviewScreen } from "./components/OverviewScreen";
import { RunDetailScreen } from "./components/RunDetailScreen";
import { SessionDetailScreen } from "./components/SessionDetailScreen";
import { SessionsScreen } from "./components/SessionsScreen";
import { TaskDetailScreen } from "./components/TaskDetailScreen";
import { UsageScreen } from "./components/UsageScreen";
import { useLiveState } from "./state/useLiveState";
import { useSession } from "./state/useSession";
import {
  getInitData,
  initTelegramApp,
  setClosingConfirmation,
  subscribeBackButton,
} from "./telegram";
import type { Approval, DetailView, TabId } from "./types";

export interface AppProps {
  client?: MiniAppApiClient;
  api?: MiniAppApi;
  readInitData?: () => string;
  minNoChangeDelayMs?: number;
}

export default function App({
  client: providedClient,
  api: providedApi,
  readInitData = getInitData,
  minNoChangeDelayMs,
}: AppProps = {}) {
  const client = useMemo(
    () => providedClient ?? new MiniAppApiClient({ getInitData: readInitData }),
    [providedClient, readInitData],
  );
  const api = useMemo(() => providedApi ?? createMiniAppApi(client), [providedApi, client]);

  const session = useSession(client, api, readInitData);
  const live = useLiveState(client, api, {
    enabled: session.phase === "ready",
    minNoChangeDelayMs,
  });

  const [tab, setTab] = useState<TabId>("overview");
  const [detail, setDetail] = useState<DetailView | null>(null);
  const [hasUnsentText, setHasUnsentText] = useState(false);

  useEffect(() => {
    return initTelegramApp();
  }, []);

  const handleBack = useCallback(() => {
    setDetail(null);
  }, []);

  useEffect(() => {
    return subscribeBackButton(detail !== null, handleBack);
  }, [detail, handleBack]);

  useEffect(() => {
    setClosingConfirmation(hasUnsentText);
    return () => setClosingConfirmation(false);
  }, [hasUnsentText]);

  const handleApprovalCreated = useCallback(
    (approval: Approval) => {
      live.upsertApproval(approval);
      setDetail(null);
      setTab("approvals");
    },
    [live],
  );

  const handleOpenTask = useCallback((taskId: string) => {
    setDetail({ type: "task", id: taskId });
  }, []);

  const handleOpenRun = useCallback((runId: string) => {
    setDetail({ type: "run", id: runId });
  }, []);

  const handleOpenSession = useCallback((sessionId: string) => {
    setDetail({ type: "session", id: sessionId });
  }, []);

  if (session.phase === "outside-telegram") {
    return (
      <main className="app-shell centered-page">
        <section className="card centered-card">
          <h1 className="page-title">A2A Panel</h1>
          <p>Open this page from your Telegram bot</p>
        </section>
      </main>
    );
  }

  if (session.phase === "expired") {
    return (
      <main className="app-shell centered-page">
        <section className="card centered-card" role="alert">
          <h1 className="page-title">Session expired</h1>
          <p>This page was open for too long. Close it and open it again from the bot.</p>
        </section>
      </main>
    );
  }

  if (session.phase === "denied") {
    return (
      <main className="app-shell centered-page">
        <section className="card centered-card" role="alert">
          <h1 className="page-title">Access denied</h1>
          <p>{session.errorMessage || "You are not allowed to open this page."}</p>
        </section>
      </main>
    );
  }

  if (session.phase === "error") {
    return (
      <main className="app-shell centered-page">
        <section className="card centered-card" role="alert">
          <h1 className="page-title">Could not connect</h1>
          <p>{session.errorMessage || "Could not sign in. Please try again."}</p>
          <button type="button" className="btn-primary btn-full" onClick={session.retry}>
            Try again
          </button>
        </section>
      </main>
    );
  }

  if (session.phase === "loading") {
    return (
      <main className="app-shell centered-page">
        <section className="card centered-card" aria-live="polite">
          <h1 className="page-title">A2A Panel</h1>
          <p className="hint-text">Signing in...</p>
        </section>
      </main>
    );
  }

  const state = live.state;
  const pendingCount = state
    ? state.approvals.filter((a) => a.state === "pending").length
    : 0;

  return (
    <div className="app-shell">
      <header className="top-bar">
        <span className="brand-title">A2A Panel</span>
        <span
          className={`conn-indicator conn-${live.connection}`}
          role="status"
          aria-live="polite"
        >
          <span className="conn-dot" aria-hidden="true" />
          {live.connection}
        </span>
      </header>

      {live.breakerOpen ? (
        <div className="breaker-banner" role="alert" aria-live="polite">
          <span>No connection to your computer. Trying again in {live.retryInSeconds} s.</span>
          <button type="button" className="btn-secondary breaker-btn" onClick={live.tryNow}>
            Try now
          </button>
        </div>
      ) : null}

      <main className="app-main">
        {!state ? (
          <section className="card empty-state" aria-live="polite">
            <p className="hint-text">Loading current state...</p>
          </section>
        ) : detail?.type === "task" ? (
          <TaskDetailScreen
            taskId={detail.id}
            summary={state.tasks.find((t) => t.id === detail.id)}
            api={api}
            onBack={handleBack}
            onApprovalCreated={handleApprovalCreated}
          />
        ) : detail?.type === "run" ? (
          <RunDetailScreen
            run={state.runs.find((r) => r.id === detail.id)}
            api={api}
            onBack={handleBack}
            onApprovalCreated={handleApprovalCreated}
          />
        ) : detail?.type === "session" ? (
          <SessionDetailScreen
            sessionId={detail.id}
            summary={state.sessions.find((s) => s.id === detail.id)}
            permissions={state.permissions}
            api={api}
            onBack={handleBack}
            onApprovalCreated={handleApprovalCreated}
            onStateRefresh={live.forceRefresh}
            onDirtyChange={setHasUnsentText}
          />
        ) : tab === "overview" ? (
          <OverviewScreen
            server={state.server}
            tasks={state.tasks}
            runs={state.runs}
            onOpenTask={handleOpenTask}
            onOpenRun={handleOpenRun}
          />
        ) : tab === "approvals" ? (
          <ApprovalsScreen
            approvals={state.approvals}
            api={api}
            onApprovalUpdated={live.upsertApproval}
            onOpenTask={handleOpenTask}
            onOpenRun={handleOpenRun}
          />
        ) : tab === "new" ? (
          <NewScreen
            permissions={state.permissions}
            api={api}
            onApprovalCreated={handleApprovalCreated}
            onDirtyChange={setHasUnsentText}
          />
        ) : tab === "sessions" ? (
          <SessionsScreen
            permissions={state.permissions}
            sessions={state.sessions}
            api={api}
            onOpenSession={handleOpenSession}
            onStateRefresh={live.forceRefresh}
          />
        ) : (
          <UsageScreen api={api} usageStamp={state.usageStamp} />
        )}
      </main>

      {detail === null ? (
        <nav className="tab-bar" aria-label="Main navigation">
          <button
            type="button"
            className={`tab-btn ${tab === "overview" ? "tab-active" : ""}`}
            aria-current={tab === "overview" ? "page" : undefined}
            onClick={() => setTab("overview")}
          >
            <span>Overview</span>
          </button>
          <button
            type="button"
            className={`tab-btn ${tab === "approvals" ? "tab-active" : ""}`}
            aria-current={tab === "approvals" ? "page" : undefined}
            onClick={() => setTab("approvals")}
          >
            <span>Approvals</span>
            {pendingCount > 0 ? (
              <span className="tab-badge" aria-label={`${pendingCount} pending`}>
                {pendingCount}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            className={`tab-btn ${tab === "new" ? "tab-active" : ""}`}
            aria-current={tab === "new" ? "page" : undefined}
            onClick={() => setTab("new")}
          >
            <span>New</span>
          </button>
          <button
            type="button"
            className={`tab-btn ${tab === "sessions" ? "tab-active" : ""}`}
            aria-current={tab === "sessions" ? "page" : undefined}
            onClick={() => setTab("sessions")}
          >
            <span>Sessions</span>
          </button>
          <button
            type="button"
            className={`tab-btn ${tab === "usage" ? "tab-active" : ""}`}
            aria-current={tab === "usage" ? "page" : undefined}
            onClick={() => setTab("usage")}
          >
            <span>Usage</span>
          </button>
        </nav>
      ) : null}
    </div>
  );
}
