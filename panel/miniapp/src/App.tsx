import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createMiniAppApi, type MiniAppApi } from "./api/calls";
import { MiniAppApiClient } from "./api/client";
import { ApprovalsScreen } from "./components/ApprovalsScreen";
import { ConversationDetailScreen } from "./components/ConversationDetailScreen";
import { NewScreen } from "./components/NewScreen";
import { NewSessionScreen } from "./components/NewSessionScreen";
import { OverviewScreen } from "./components/OverviewScreen";
import { RunDetailScreen } from "./components/RunDetailScreen";
import { SessionDetailScreen } from "./components/SessionDetailScreen";
import { SessionsScreen } from "./components/SessionsScreen";
import { TabBar } from "./components/TabBar";
import { TaskDetailScreen } from "./components/TaskDetailScreen";
import { UsageScreen } from "./components/UsageScreen";
import { KeptValues, KeptValuesContext } from "./state/keptValues";
import { useLiveState } from "./state/useLiveState";
import { useSession } from "./state/useSession";
import {
  getInitData,
  initTelegramApp,
  setClosingConfirmation,
  subscribeBackButton,
} from "./telegram";
import type { Approval, Conversation, DetailView, TabId } from "./types";

export interface AppProps {
  client?: MiniAppApiClient;
  api?: MiniAppApi;
  readInitData?: () => string;
  minPauseMs?: number;
}

export default function App({
  client: providedClient,
  api: providedApi,
  readInitData = getInitData,
  minPauseMs,
}: AppProps = {}) {
  const client = useMemo(
    () => providedClient ?? new MiniAppApiClient({ getInitData: readInitData }),
    [providedClient, readInitData],
  );
  const api = useMemo(() => providedApi ?? createMiniAppApi(client), [providedApi, client]);

  const session = useSession(client, api, readInitData);
  const live = useLiveState(client, api, {
    enabled: session.phase === "ready",
    minPauseMs,
  });

  const [tab, setTab] = useState<TabId>("overview");
  const [detail, setDetail] = useState<DetailView | null>(null);
  const [kept] = useState(() => new KeptValues());
  const hasUnsentText = useSyncExternalStore(kept.subscribe, kept.hasUnsentText);
  const listPositionRef = useRef(0);

  useEffect(() => {
    return initTelegramApp();
  }, []);

  const handleBack = useCallback(() => {
    setDetail(null);
  }, []);

  useEffect(() => {
    return subscribeBackButton(detail !== null, handleBack);
  }, [detail, handleBack]);

  useLayoutEffect(() => {
    if (detail) {
      document.documentElement.scrollTop = 0;
      return;
    }
    document.documentElement.scrollTop = listPositionRef.current;
    listPositionRef.current = 0;
  }, [detail, tab]);

  useEffect(() => {
    setClosingConfirmation(hasUnsentText);
    return () => setClosingConfirmation(false);
  }, [hasUnsentText]);

  const handleApprovalCreated = useCallback(
    (approval: Approval) => {
      live.upsertApproval(approval);
      listPositionRef.current = 0;
      setDetail(null);
      setTab("approvals");
    },
    [live],
  );

  const openDetail = useCallback((view: DetailView) => {
    listPositionRef.current = document.documentElement.scrollTop;
    setDetail(view);
  }, []);

  const handleOpenTask = useCallback((id: string) => openDetail({ type: "task", id }), [openDetail]);
  const handleOpenRun = useCallback((id: string) => openDetail({ type: "run", id }), [openDetail]);
  const handleOpenSession = useCallback(
    (id: string) => openDetail({ type: "session", id }),
    [openDetail],
  );

  const handleOpenConversation = useCallback(
    ({ tool, id }: Conversation) => openDetail({ type: "conversation", tool, id }),
    [openDetail],
  );
  const handleNewSession = useCallback(() => openDetail({ type: "new-session" }), [openDetail]);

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
    <KeptValuesContext.Provider value={kept}>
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
            />
          ) : detail?.type === "conversation" ? (
            <ConversationDetailScreen
              tool={detail.tool}
              id={detail.id}
              permissions={state.permissions}
              api={api}
              onBack={handleBack}
              onApprovalCreated={handleApprovalCreated}
              onStateRefresh={live.forceRefresh}
            />
          ) : detail?.type === "new-session" ? (
            <NewSessionScreen
              permissions={state.permissions}
              api={api}
              onBack={handleBack}
              onApprovalCreated={handleApprovalCreated}
              onStateRefresh={live.forceRefresh}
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
              onOpenSession={handleOpenSession}
            />
          ) : tab === "new" ? (
            <NewScreen
              permissions={state.permissions}
              api={api}
              onApprovalCreated={handleApprovalCreated}
            />
          ) : tab === "sessions" ? (
            <SessionsScreen
              permissions={state.permissions}
              sessions={state.sessions}
              api={api}
              onOpenSession={handleOpenSession}
              onOpenConversation={handleOpenConversation}
              onNewSession={handleNewSession}
              onStateRefresh={live.forceRefresh}
            />
          ) : (
            <UsageScreen api={api} usageStamp={state.usageStamp} />
          )}
        </main>

        {detail === null ? (
          <TabBar active={tab} pendingCount={pendingCount} onSelect={setTab} />
        ) : null}
      </div>
    </KeptValuesContext.Provider>
  );
}
