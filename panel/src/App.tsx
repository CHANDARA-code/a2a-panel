import { Component, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ErrorInfo, ReactNode } from "react";
import {
  Alert,
  App as AntApp,
  Badge,
  Button,
  Card,
  ConfigProvider,
  Flex,
  Grid,
  Input,
  Layout,
  Segmented,
  Skeleton,
  Statistic,
  Tag,
  Typography,
  theme,
} from "antd";
import { BellOutlined, CloudDownloadOutlined, DesktopOutlined, MoonOutlined, PlusOutlined, ReloadOutlined, SettingOutlined, SunOutlined } from "@ant-design/icons";
import { api } from "./api";
import type { Approval, DispatchInput, Plugin, Session, Task, VersionInfo } from "./api";
import { isDesktopApp } from "./desktop";
import { formatUptime } from "./format";
import { useServerConnection, useServerEvent } from "./events";
import { darkAntdTheme, lightAntdTheme, useTheme } from "./theme";
import { ApprovalsDrawer } from "./components/ApprovalsDrawer";
import { NewTaskModal } from "./components/NewTaskModal";
import { TaskDrawer } from "./components/TaskDrawer";
import { TaskList } from "./components/TaskList";
import { TeamRunDrawer } from "./components/TeamRunDrawer";
import { UpdateModal } from "./components/UpdateModal";
import { UsageChip } from "./components/UsageChip";
import { VersionLabel } from "./components/VersionLabel";

const VISUALLY_HIDDEN = { position: "absolute", width: 1, height: 1, margin: 0, overflow: "hidden", clipPath: "inset(50%)" } as const;

type Filter = "all" | "running" | "completed" | "failed" | "cancelled" | "stale";
type View = "tasks" | "sessions" | "teams" | "accounts" | "usage" | "presets" | "plugins" | "settings";

const SessionsView = lazy(() => import("./components/SessionsView").then((m) => ({ default: m.SessionsView })));
const PresetsView = lazy(() => import("./components/PresetsView").then((m) => ({ default: m.PresetsView })));
const AccountsView = lazy(() => import("./components/AccountsView").then((m) => ({ default: m.AccountsView })));
const TeamsView = lazy(() => import("./components/TeamsView").then((m) => ({ default: m.TeamsView })));
const UsageView = lazy(() => import("./components/UsageView").then((m) => ({ default: m.UsageView })));
const SettingsView = lazy(() => import("./components/SettingsView").then((m) => ({ default: m.SettingsView })));
const PluginsView = lazy(() => import("./components/PluginsView").then((m) => ({ default: m.PluginsView })));
const PluginFrame = lazy(() => import("./components/PluginFrame").then((m) => ({ default: m.PluginFrame })));

const routeFromHash = (): { view: View; pluginId: string | null } => {
  const hash = window.location.hash;
  if (hash === "#sessions") return { view: "sessions", pluginId: null };
  if (hash === "#teams") return { view: "teams", pluginId: null };
  if (hash === "#accounts") return { view: "accounts", pluginId: null };
  if (hash === "#usage") return { view: "usage", pluginId: null };
  if (hash === "#presets") return { view: "presets", pluginId: null };
  if (hash === "#settings") return { view: "settings", pluginId: null };
  if (hash === "#plugins") return { view: "plugins", pluginId: null };
  if (hash.startsWith("#plugins/")) {
    try {
      const id = decodeURIComponent(hash.slice(9));
      if (id) return { view: "plugins", pluginId: id };
    } catch {}
    return { view: "plugins", pluginId: null };
  }
  return { view: "tasks", pluginId: null };
};

const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "running", label: "Running" },
  { value: "completed", label: "Completed" },
  { value: "failed", label: "Failed" },
  { value: "cancelled", label: "Cancelled" },
  { value: "stale", label: "Stale" },
];

function Panel() {
  const { token } = theme.useToken();
  const { mode, toggleTheme } = useTheme();
  const { message } = AntApp.useApp();
  const screens = Grid.useBreakpoint();
  const isMobile = !screens.md;
  const menuInHeader = Boolean(screens.xl);

  const { failed } = useServerConnection();
  const offline = failed;

  const [rawTasks, setRawTasks] = useState<Task[] | null>(null);
  const [tasksLoading, setTasksLoading] = useState(true);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<Approval[]>([]);
  const [approvalsOpen, setApprovalsOpen] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [serverStartedAtMs, setServerStartedAtMs] = useState<number | null>(null);
  const [uptimeNow, setUptimeNow] = useState(() => Date.now());

  const [versionInfo, setVersionInfo] = useState<VersionInfo | null>(null);
  const [updateOpen, setUpdateOpen] = useState(false);
  const loadedVersionRef = useRef<string | null>(null);

  useEffect(() => {
    api.version().then(setVersionInfo).catch(() => {});
  }, []);

  useServerEvent("version", (data: VersionInfo) => setVersionInfo(data));

  useServerEvent("hello", (data: { uptimeSeconds: number; pid: number; version?: string }) => {
    if (typeof data?.uptimeSeconds === "number") {
      setServerStartedAtMs(Date.now() - data.uptimeSeconds * 1000);
    }
    if (!data?.version) return;
    if (loadedVersionRef.current === null) loadedVersionRef.current = data.version;
    else if (loadedVersionRef.current !== data.version) window.location.reload();
  });

  const updating = versionInfo?.update.state === "installing" || versionInfo?.update.state === "restarting";
  const showUpdate = Boolean(versionInfo && (versionInfo.updateAvailable || updating || versionInfo.update.state === "installed"));

  useServerEvent("sessions", (data: { sessions: Session[] }) => {
    if (!Array.isArray(data?.sessions)) return;
    setSessions(data.sessions);
  });

  useServerEvent("approvals", (data: { pending?: Approval[] }) => {
    if (!Array.isArray(data?.pending)) return;
    setPendingApprovals(data.pending);
  });

  useServerEvent("tasks", (data: { tasks: Task[]; removed?: string[]; full?: boolean }) => {
    if (!Array.isArray(data?.tasks)) return;
    if (data.full !== false) {
      setRawTasks(data.tasks);
    } else {
      const changed = new Map(data.tasks.map((task) => [task.id, task]));
      const removed = new Set(data.removed ?? []);
      setRawTasks((current) => {
        const kept = (current ?? []).filter((task) => !removed.has(task.id) && !changed.has(task.id));
        return [...data.tasks, ...kept]
          .sort((a, b) => String(b.startedAt ?? "").localeCompare(String(a.startedAt ?? "")))
          .slice(0, 200);
      });
    }
    setTasksLoading(false);
  });

  const refreshTasks = useCallback(async () => {
    try {
      const res = await api.tasks();
      setRawTasks(res);
      setTasksLoading(false);
    } catch {}
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      setUptimeNow(Date.now());
    }, 30000);
    return () => clearInterval(timer);
  }, []);

  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerInitial, setComposerInitial] = useState<Partial<DispatchInput> | undefined>(undefined);
  const [cancelling, setCancelling] = useState<Set<string>>(new Set());
  const [route, setRoute] = useState(routeFromHash);
  const [openPlugin, setOpenPlugin] = useState<Plugin | null>(null);
  const [targetSessionId, setTargetSessionId] = useState<string | null>(null);
  const view = route.view;
  const activePluginId = route.pluginId;
  const pluginPageOpen = view === "plugins" && activePluginId !== null;

  useEffect(() => {
    const syncRoute = () => setRoute(routeFromHash());
    window.addEventListener("hashchange", syncRoute);
    window.addEventListener("popstate", syncRoute);
    return () => {
      window.removeEventListener("hashchange", syncRoute);
      window.removeEventListener("popstate", syncRoute);
    };
  }, []);

  const changeView = (next: View) => {
    setOpenPlugin(null);
    if (next !== "sessions") setTargetSessionId(null);
    setRoute({ view: next, pluginId: null });
    const targetHash = next === "tasks" ? "" : `#${next}`;
    window.history.replaceState(null, "", targetHash || window.location.pathname + window.location.search);
  };

  const handleOpenPlugin = (plugin: Plugin) => {
    setOpenPlugin(plugin);
    setRoute({ view: "plugins", pluginId: plugin.id });
    window.history.pushState({ fromPlugins: true }, "", `#plugins/${encodeURIComponent(plugin.id)}`);
  };

  const handleClosePlugin = () => {
    if (window.history.state?.fromPlugins) {
      window.history.back();
      return;
    }
    setOpenPlugin(null);
    setRoute({ view: "plugins", pluginId: null });
    window.history.replaceState(null, "", "#plugins");
  };

  const handleOpenSession = (sessionId?: string) => {
    setTargetSessionId(sessionId ?? null);
    setOpenPlugin(null);
    setRoute({ view: "sessions", pluginId: null });
    window.history.replaceState(null, "", "#sessions");
  };

  const waitingSessionsCount = useMemo(
    () => sessions.filter((session) => session.state === "blocked").length,
    [sessions],
  );

  useEffect(() => {
    document.querySelector(".view-switch .ant-segmented-item-selected")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [view, isMobile]);

  const viewSwitch = (
    <Segmented<View>
      className="view-switch"
      value={view}
      onChange={changeView}
      options={[
        { value: "tasks", label: "Tasks" },
        {
          value: "sessions",
          label: (
            <Flex align="center" gap={6}>
              <span>Sessions</span>
              {waitingSessionsCount > 0 && <Badge count={waitingSessionsCount} size="small" />}
            </Flex>
          ),
        },
        { value: "teams", label: "Teams" },
        { value: "accounts", label: "Accounts" },
        { value: "usage", label: "Usage" },
        { value: "presets", label: "Presets" },
        { value: "plugins", label: "Plugins" },
      ]}
    />
  );

  const all = useMemo(() => rawTasks ?? [], [rawTasks]);

  const counts = useMemo(() => {
    const result = { running: 0, completed: 0, failed: 0, cancelled: 0, stale: 0 };
    for (const task of all) result[task.status] += 1;
    return result;
  }, [all]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return all.filter((task) => {
      if (filter !== "all" && task.status !== filter) return false;
      if (!needle) return true;
      return [task.id, task.role, task.workspace, task.promptPreview ?? "", task.account ?? "agy"].some((field) =>
        field.toLowerCase().includes(needle)
      );
    });
  }, [all, filter, query]);

  const cancelTask = async (task: Task) => {
    setCancelling((prev) => new Set(prev).add(task.id));
    try {
      await api.cancel(task.id);
      message.success("Cancel requested");
      await refreshTasks();
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Cancel failed");
    } finally {
      setCancelling((prev) => {
        const next = new Set(prev);
        next.delete(task.id);
        return next;
      });
    }
  };

  const removeTasks = async (ids: string[]) => {
    try {
      const { removed, running } = await api.removeTasks(ids);
      const done = `Removed ${removed.length} ${removed.length === 1 ? "task" : "tasks"}`;
      if (running.length) message.warning(`${done}. Kept ${running.length} still running.`);
      else message.success(done);
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Remove failed");
    }
    await refreshTasks();
  };

  const openComposer = (initial?: Partial<DispatchInput>) => {
    setComposerInitial(initial);
    setComposerOpen(true);
  };

  const rerun = (task: Task) => {
    setSelectedId(null);
    openComposer({
      role: task.role,
      workspace: task.workspace,
      prompt: task.prompt ?? task.promptPreview ?? "",
      preset: task.preset ?? null,
      account: task.account ?? "agy",
    });
  };

  const created = (taskId: string) => {
    setComposerOpen(false);
    setSelectedId(taskId);
    refreshTasks();
  };

  const stats = [
    { key: "running" as const, title: "Running", value: counts.running, color: token.colorPrimary },
    { key: "completed" as const, title: "Completed", value: counts.completed, color: token.colorSuccess },
    { key: "failed" as const, title: "Failed", value: counts.failed, color: token.colorError },
    { key: "all" as const, title: "Total", value: all.length, color: token.colorText },
  ];

  const uptimeText = serverStartedAtMs !== null ? formatUptime(Math.max(0, Math.floor((uptimeNow - serverStartedAtMs) / 1000))) : "";

  const versionLabel = versionInfo && (
    <VersionLabel info={versionInfo} uptime={uptimeText} isMobile={isMobile} onChange={setVersionInfo} onUpdate={() => setUpdateOpen(true)} />
  );

  return (
    <Layout style={{ minHeight: "100dvh" }}>
      <Layout.Header
        style={{
          position: "sticky",
          top: 0,
          zIndex: 10,
          borderBottom: `1px solid ${token.colorBorder}`,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <Flex align="center" gap={10} style={{ minWidth: 0 }}>
          <svg aria-hidden="true" viewBox="0 0 512 512" width="28" height="28" style={{ flexShrink: 0, display: "block" }}>
            <defs>
              <linearGradient id="a2a-hdr-bg" x1="256" y1="0" x2="256" y2="512" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#D46F49" />
                <stop offset="100%" stopColor="#983E20" />
              </linearGradient>
              <mask id="a2a-hdr-cut">
                <rect width="512" height="512" fill="#FFFFFF" />
                <circle cx="185" cy="284" r="46" fill="#000000" />
                <circle cx="327" cy="284" r="46" fill="#000000" />
              </mask>
            </defs>
            <rect width="512" height="512" rx="118" fill="url(#a2a-hdr-bg)" />
            <path d="M225 116 H287 L406 398 H347 L256 182 L165 398 H106 Z" fill="#FAF9F5" mask="url(#a2a-hdr-cut)" />
            <rect x="185" y="271" width="142" height="26" rx="13" fill="#FAF9F5" />
            <circle cx="185" cy="284" r="35" fill="#FAF9F5" />
            <circle cx="327" cy="284" r="35" fill="#FAF9F5" />
          </svg>
          <Typography.Title level={4} style={screens.sm ? { margin: 0, whiteSpace: "nowrap" } : VISUALLY_HIDDEN}>
            {isMobile ? "A2A" : "A2A Task Panel"}
          </Typography.Title>
          {!isMobile && versionLabel}
          {!isMobile && (
            <Tag color={offline ? "error" : "success"} style={{ marginInlineStart: 4 }}>
              {offline ? "Offline" : `Online${uptimeText ? ` · up ${uptimeText}` : ""}`}
            </Tag>
          )}
          {!isMobile && isDesktopApp() && (
            <Tag icon={<DesktopOutlined />} color="processing" style={{ marginInlineStart: 0 }}>
              Desktop
            </Tag>
          )}
          {menuInHeader && <div style={{ marginInlineStart: 12, minWidth: 0, overflowX: "auto" }}>{viewSwitch}</div>}
        </Flex>
        <Flex align="center" gap={8}>
          {isMobile && screens.sm && <Tag color={offline ? "error" : "success"} style={{ marginInlineEnd: 0 }}>{offline ? "Offline" : "Online"}</Tag>}
          {showUpdate && versionInfo && (
            <Button
              type="primary"
              ghost
              icon={<CloudDownloadOutlined />}
              loading={updating}
              onClick={() => setUpdateOpen(true)}
              aria-label={`Update to ${versionInfo.update.version ?? versionInfo.latest}`}
            >
              {isMobile ? null : updating ? "Updating…" : `Update to ${versionInfo.update.version ?? versionInfo.latest}`}
            </Button>
          )}
          <UsageChip isMobile={isMobile} compact={menuInHeader ? !screens.xxl : !screens.lg} onOpenUsage={() => changeView("usage")} />
          <Badge count={pendingApprovals.length} size="small">
            <Button
              aria-label={`Approvals, ${pendingApprovals.length} waiting`}
              title="Approvals"
              type={approvalsOpen ? "primary" : "default"}
              ghost={approvalsOpen}
              icon={<BellOutlined />}
              onClick={() => setApprovalsOpen(true)}
            />
          </Badge>
          <Button
            aria-label="Settings"
            title="Settings"
            type={view === "settings" ? "primary" : "default"}
            ghost={view === "settings"}
            icon={<SettingOutlined />}
            onClick={() => changeView("settings")}
          />
          <Button
            aria-label={mode === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            icon={mode === "dark" ? <SunOutlined /> : <MoonOutlined />}
            onClick={toggleTheme}
          />
          <Button type="primary" icon={<PlusOutlined />} onClick={() => openComposer()} aria-label="New task">
            {isMobile ? null : "New task"}
          </Button>
        </Flex>
      </Layout.Header>

      <Layout.Content
        style={{
          width: "100%",
          maxWidth: pluginPageOpen ? "none" : 1200,
          margin: "0 auto",
          padding: isMobile ? 12 : pluginPageOpen ? "12px 16px" : 24,
        }}
      >
        <Flex vertical gap={isMobile ? 12 : 16}>
          {offline && (
            <Alert
              type="error"
              showIcon
              message="Cannot reach the A2A server"
              description="Reconnecting…"
            />
          )}

          {!menuInHeader && <div style={{ overflowX: "auto", paddingBottom: 2 }}>{viewSwitch}</div>}

          {view === "sessions" && (
            <Suspense fallback={<Skeleton active />}>
              <SessionsView isMobile={isMobile} onSessionsChange={setSessions} initialSessionId={targetSessionId} />
            </Suspense>
          )}

          {view === "plugins" && !pluginPageOpen && (
            <Suspense fallback={<Skeleton active />}>
              <PluginsView isMobile={isMobile} onOpenPlugin={handleOpenPlugin} />
            </Suspense>
          )}

          {pluginPageOpen && (
            <div className="plugin-page" style={{ viewTransitionName: `plugin-art-${activePluginId.replace(/[^a-zA-Z0-9_-]/g, "-")}` }}>
              <Suspense fallback={<Skeleton active />}>
                <PluginFrame
                  pluginId={activePluginId}
                  plugin={openPlugin?.id === activePluginId ? openPlugin : null}
                  isMobile={isMobile}
                  tasks={all}
                  sessions={sessions}
                  approvals={pendingApprovals}
                  onBack={handleClosePlugin}
                  onOpenTask={(taskId) => setSelectedId(taskId)}
                  onOpenSession={handleOpenSession}
                  onOpenApprovals={() => setApprovalsOpen(true)}
                  onOpenAccounts={() => changeView("accounts")}
                  onNewTask={(account) => openComposer({ account })}
                />
              </Suspense>
            </div>
          )}

          {view === "presets" && (
            <Suspense fallback={<Skeleton active />}>
              <PresetsView isMobile={isMobile} />
            </Suspense>
          )}

          {view === "accounts" && (
            <Suspense fallback={<Skeleton active />}>
              <AccountsView isMobile={isMobile} />
            </Suspense>
          )}

          {view === "settings" && (
            <Suspense fallback={<Skeleton active />}>
              <SettingsView isMobile={isMobile} />
            </Suspense>
          )}

          {view === "usage" && (
            <Suspense fallback={<Skeleton active />}>
              <UsageView isMobile={isMobile} />
            </Suspense>
          )}

          {view === "teams" && (
            <Suspense fallback={<Skeleton active />}>
              <TeamsView isMobile={isMobile} onOpenTask={(taskId) => setSelectedId(taskId)} />
            </Suspense>
          )}

          {view === "tasks" && (
            <>
              <Flex gap={isMobile ? 8 : 16} wrap={false} style={{ display: "grid", gridTemplateColumns: isMobile ? "repeat(2, minmax(0, 1fr))" : "repeat(4, minmax(0, 1fr))" }}>
                {stats.map((stat) => (
                  <Card
                    key={stat.key}
                    size="small"
                    hoverable
                    onClick={() => setFilter(stat.key)}
                    styles={{ body: { padding: isMobile ? 12 : 16 } }}
                    style={filter === stat.key ? { borderColor: token.colorPrimary } : undefined}
                  >
                    <Statistic title={stat.title} value={stat.value} valueStyle={{ color: stat.color, fontWeight: 600 }} loading={tasksLoading} />
                  </Card>
                ))}
              </Flex>

              <Flex vertical={isMobile} gap={12} justify="space-between" align={isMobile ? "stretch" : "center"}>
                <div style={{ overflowX: "auto", paddingBottom: 2 }}>
                  <Segmented<Filter>
                    value={filter}
                    onChange={setFilter}
                    options={FILTERS.map((item) => ({
                      value: item.value,
                      label: item.value === "all" ? item.label : `${item.label} ${counts[item.value]}`,
                    }))}
                  />
                </div>
                <Flex gap={8} style={{ flex: isMobile ? undefined : "0 1 360px" }}>
                  <Input.Search allowClear placeholder="Search role, prompt, workspace, id" value={query} onChange={(event) => setQuery(event.target.value)} />
                  <Button aria-label="Refresh" icon={<ReloadOutlined />} onClick={() => refreshTasks()} />
                </Flex>
              </Flex>

              <TaskList
                tasks={visible}
                loading={tasksLoading}
                isMobile={isMobile}
                cancelling={cancelling}
                onOpen={(task) => setSelectedId(task.id)}
                onCancel={cancelTask}
                onRemove={removeTasks}
              />
            </>
          )}

          {isMobile && versionLabel && <Flex justify="center">{versionLabel}</Flex>}
        </Flex>
      </Layout.Content>

      <TaskDrawer
        taskId={selectedId}
        summary={all.find((task) => task.id === selectedId)}
        isMobile={isMobile}
        cancelling={selectedId !== null && cancelling.has(selectedId)}
        onClose={() => setSelectedId(null)}
        onCancel={cancelTask}
        onRerun={rerun}
      />

      {approvalsOpen && (
        <ApprovalsDrawer
          open
          isMobile={isMobile}
          onClose={() => setApprovalsOpen(false)}
          onPendingChange={setPendingApprovals}
          onOpenTask={(taskId) => setSelectedId(taskId)}
          onOpenRun={(runId) => setSelectedRunId(runId)}
        />
      )}

      {selectedRunId !== null && (
        <TeamRunDrawer
          runId={selectedRunId}
          open
          isMobile={isMobile}
          onClose={() => setSelectedRunId(null)}
          onOpenTask={(taskId) => {
            setSelectedRunId(null);
            setSelectedId(taskId);
          }}
        />
      )}

      {versionInfo && (
        <UpdateModal open={updateOpen} info={versionInfo} onClose={() => setUpdateOpen(false)} onChange={setVersionInfo} />
      )}

      <NewTaskModal
        open={composerOpen}
        isMobile={isMobile}
        initial={composerInitial}
        onClose={() => setComposerOpen(false)}
        onCreated={created}
      />
    </Layout>
  );
}

class PanelErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean; message: string }> {
  state = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || "Unexpected rendering error" };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[A2A Panel] UI error boundary caught:", error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <Flex vertical align="center" justify="center" gap={12} style={{ minHeight: "100dvh", padding: 24 }}>
          <Alert
            type="error"
            showIcon
            message="A2A Panel recovered from a display error"
            description={this.state.message}
            style={{ maxWidth: 480, width: "100%" }}
          />
          <Flex gap={8}>
            <Button type="primary" onClick={() => this.setState({ hasError: false, message: "" })}>
              Try again
            </Button>
            <Button onClick={() => window.location.reload()}>Reload panel</Button>
          </Flex>
        </Flex>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const { mode } = useTheme();
  return (
    <ConfigProvider theme={mode === "dark" ? darkAntdTheme : lightAntdTheme}>
      <AntApp>
        <PanelErrorBoundary>
          <Panel />
        </PanelErrorBoundary>
      </AntApp>
    </ConfigProvider>
  );
}
