import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { Alert, Button, Flex, Skeleton, Typography, theme } from "antd";
import { ArrowLeftOutlined, FullscreenExitOutlined, FullscreenOutlined, ReloadOutlined } from "@ant-design/icons";
import { api } from "../api";
import type { Approval, Plugin, ProviderId, Session, Task } from "../api";
import { useServerEvent } from "../events";
import { accountsOf, buildState, parseMessage } from "../pluginBridge";
import { useTheme } from "../theme";
import { usePluginAccounts } from "../usePluginAccounts";

const ApiKeyModal = lazy(() => import("./ApiKeyModal").then((m) => ({ default: m.ApiKeyModal })));

export interface PluginFrameProps {
  pluginId: string;
  plugin: Plugin | null;
  isMobile: boolean;
  tasks: Task[];
  sessions: Session[];
  approvals: Approval[];
  onBack: () => void;
  onOpenTask: (id: string) => void;
  onOpenSession: (id?: string) => void;
  onOpenApprovals: () => void;
  onOpenAccounts: () => void;
  onNewTask: (account: string) => void;
}

const READY_TIMEOUT_MS = 8000;
const STATE_THROTTLE_MS = 250;
const OPEN_THROTTLE_MS = 500;
const ALL_ENGINES: ProviderId[] = ["claude", "codex"];
const NO_SERVICES: string[] = [];

function readReducedMotion(): boolean {
  return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

export function PluginFrame({
  pluginId,
  plugin,
  isMobile,
  tasks,
  sessions,
  approvals,
  onBack,
  onOpenTask,
  onOpenSession,
  onOpenApprovals,
  onOpenAccounts,
  onNewTask,
}: PluginFrameProps) {
  const { token } = theme.useToken();
  const { mode } = useTheme();

  const [resolvedPlugin, setResolvedPlugin] = useState<Plugin | null>(plugin?.id === pluginId ? plugin : null);
  const [loadingMeta, setLoadingMeta] = useState(plugin?.id !== pluginId);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [ready, setReady] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(readReducedMotion);
  const [connecting, setConnecting] = useState<string | null>(null);

  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const readyRef = useRef(false);
  const lastSentJsonRef = useRef<string | null>(null);
  const lastSentAtRef = useRef(0);
  const throttleTimerRef = useRef<number | null>(null);
  const lastOpenAtRef = useRef(0);
  const loadsRef = useRef(0);

  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const onOpenTaskRef = useRef(onOpenTask);
  onOpenTaskRef.current = onOpenTask;
  const onOpenSessionRef = useRef(onOpenSession);
  onOpenSessionRef.current = onOpenSession;
  const onOpenApprovalsRef = useRef(onOpenApprovals);
  onOpenApprovalsRef.current = onOpenApprovals;
  const onOpenAccountsRef = useRef(onOpenAccounts);
  onOpenAccountsRef.current = onOpenAccounts;
  const onNewTaskRef = useRef(onNewTask);
  onNewTaskRef.current = onNewTask;

  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!mq) return;
    const onChange = () => setReducedMotion(mq.matches);
    mq.addEventListener?.("change", onChange);
    onChange();
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  const fetchMeta = useCallback(async (silent = false) => {
    if (!silent) setLoadingMeta(true);
    setMetaError(null);
    try {
      const installed = await api.installedPlugins();
      const match = installed.find((item) => item.id === pluginId) ?? null;
      setResolvedPlugin(match);
    } catch (err) {
      if (!silent) setMetaError(err instanceof Error ? err.message : "Could not load plugin");
    } finally {
      if (!silent) setLoadingMeta(false);
    }
  }, [pluginId]);

  useEffect(() => {
    if (plugin && plugin.id === pluginId) {
      setResolvedPlugin(plugin);
      setLoadingMeta(false);
      setMetaError(null);
      return;
    }
    setResolvedPlugin(null);
    void fetchMeta(false);
  }, [plugin, pluginId, fetchMeta]);

  useServerEvent("plugins", () => {
    void fetchMeta(true);
  });

  const activePlugin = resolvedPlugin?.id === pluginId ? resolvedPlugin : null;
  const services = activePlugin?.services ?? NO_SERVICES;
  const { known, refresh: refreshAccounts } = usePluginAccounts(Boolean(activePlugin?.reads.includes("accounts")));
  const accounts = known && known.accounts;
  const servicesRef = useRef(services);
  servicesRef.current = services;
  const connectingRef = useRef(connecting);
  connectingRef.current = connecting;
  const accountsRef = useRef(accounts);
  accountsRef.current = accounts;

  const statePayload = useMemo(() => {
    if (!activePlugin) return null;
    return buildState(activePlugin.reads, { tasks, sessions, approvals, accounts }, { theme: mode, reducedMotion, services });
  }, [activePlugin, tasks, sessions, approvals, accounts, services, mode, reducedMotion]);

  const stateJson = useMemo(() => (statePayload ? JSON.stringify(statePayload) : null), [statePayload]);

  const latestPayloadRef = useRef(statePayload);
  latestPayloadRef.current = statePayload;
  const latestJsonRef = useRef(stateJson);
  latestJsonRef.current = stateJson;

  const clearThrottleTimer = useCallback(() => {
    if (throttleTimerRef.current !== null) {
      window.clearTimeout(throttleTimerRef.current);
      throttleTimerRef.current = null;
    }
  }, []);

  const sendLatestState = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    const payload = latestPayloadRef.current;
    const json = latestJsonRef.current;
    if (!win || !readyRef.current || !payload || !json) return;
    if (json === lastSentJsonRef.current) return;
    lastSentJsonRef.current = json;
    lastSentAtRef.current = Date.now();
    win.postMessage(payload, "*");
  }, []);

  const scheduleStateSend = useCallback(
    (immediate = false) => {
      if (!readyRef.current) return;
      const json = latestJsonRef.current;
      if (!json || json === lastSentJsonRef.current) return;
      const now = Date.now();
      const elapsed = now - lastSentAtRef.current;
      if (immediate || lastSentAtRef.current === 0 || elapsed >= STATE_THROTTLE_MS) {
        clearThrottleTimer();
        sendLatestState();
        return;
      }
      if (throttleTimerRef.current === null) {
        throttleTimerRef.current = window.setTimeout(() => {
          throttleTimerRef.current = null;
          sendLatestState();
        }, STATE_THROTTLE_MS - elapsed);
      }
    },
    [clearThrottleTimer, sendLatestState],
  );

  useEffect(() => {
    if (readyRef.current) {
      scheduleStateSend(false);
    }
  }, [stateJson, scheduleStateSend]);

  useEffect(() => {
    readyRef.current = false;
    lastSentJsonRef.current = null;
    lastSentAtRef.current = 0;
    clearThrottleTimer();
    setReady(false);
    setTimedOut(false);
    setStopped(false);
    setConnecting(null);
    loadsRef.current = 0;

    if (!activePlugin) return;
    const timer = window.setTimeout(() => {
      if (!readyRef.current) {
        setTimedOut(true);
      }
    }, READY_TIMEOUT_MS);

    return () => {
      window.clearTimeout(timer);
      clearThrottleTimer();
    };
  }, [activePlugin?.id, activePlugin?.sha256, reloadKey, clearThrottleTimer]);

  const stopPlugin = useCallback(() => {
    readyRef.current = false;
    clearThrottleTimer();
    setStopped(true);
  }, [clearThrottleTimer]);

  useEffect(() => {
    const onViolation = (event: SecurityPolicyViolationEvent) => {
      if (event.effectiveDirective === "frame-src") stopPlugin();
    };
    document.addEventListener("securitypolicyviolation", onViolation);
    return () => document.removeEventListener("securitypolicyviolation", onViolation);
  }, [stopPlugin]);

  const handleFrameLoad = () => {
    loadsRef.current += 1;
    if (loadsRef.current > 1) stopPlugin();
  };

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const win = iframeRef.current?.contentWindow;
      if (!win || event.source !== win) return;
      const parsed = parseMessage(event.data);
      if (!parsed) return;

      if (parsed.type === "ready") {
        readyRef.current = true;
        lastSentJsonRef.current = null;
        lastSentAtRef.current = 0;
        clearThrottleTimer();
        setReady(true);
        setTimedOut(false);
        scheduleStateSend(true);
        return;
      }

      if (parsed.type === "open") {
        const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
        if (activation && !activation.isActive) return;
        if (connectingRef.current !== null) return;

        const now = Date.now();
        if (now - lastOpenAtRef.current < OPEN_THROTTLE_MS) return;
        const open = (show: () => void) => {
          lastOpenAtRef.current = now;
          if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => {});
          show();
        };

        if (parsed.what === "task") {
          if (tasksRef.current.some((item) => item.id === parsed.id)) open(() => onOpenTaskRef.current(parsed.id));
          return;
        }

        if (parsed.what === "session") {
          const { id } = parsed;
          if (id === undefined || sessionsRef.current.some((item) => item.id === id)) open(() => onOpenSessionRef.current(id));
          return;
        }

        if (parsed.what === "approvals") {
          open(() => onOpenApprovalsRef.current());
          return;
        }

        if (!servicesRef.current.length) return;

        if (parsed.what === "accounts") {
          open(() => onOpenAccountsRef.current());
          return;
        }

        if (parsed.what === "connect") {
          if (servicesRef.current.includes(parsed.id)) open(() => setConnecting(parsed.id));
          return;
        }

        const own = accountsOf(accountsRef.current ?? [], servicesRef.current);
        if (own.some((account) => account.id === parsed.id)) open(() => onNewTaskRef.current(parsed.id));
      }
    };

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [clearThrottleTimer, scheduleStateSend]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setFullscreen(document.fullscreenElement === wrapperRef.current && wrapperRef.current !== null);
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  const handleReload = () => {
    setReloadKey((prev) => prev + 1);
    void fetchMeta(true);
  };

  const handleToggleFullscreen = () => {
    const el = wrapperRef.current;
    if (!el) return;
    if (document.fullscreenElement === el) {
      void document.exitFullscreen?.().catch(() => {});
      return;
    }
    void el.requestFullscreen?.().catch(() => {});
  };

  const wrapStyle: CSSProperties = {
    ["--plugin-surface" as string]: token.colorBgBase,
  };

  const stageStyle: CSSProperties = {
    border: `1px solid ${token.colorBorder}`,
    background: token.colorBgContainer,
  };

  return (
    <div ref={wrapperRef} className="plugin-frame-wrap" style={wrapStyle}>
      <div className="plugin-frame-bar">
        <Flex align="center" gap={10} style={{ minWidth: 0, flex: 1 }}>
          <Button icon={<ArrowLeftOutlined />} onClick={onBack}>
            Back
          </Button>
          <Typography.Title level={5} style={{ margin: 0, minWidth: 0 }} ellipsis>
            {activePlugin?.name ?? pluginId}
          </Typography.Title>
        </Flex>
        {activePlugin && (
          <Flex align="center" gap={8} wrap>
            <Button aria-label="Reload" icon={<ReloadOutlined />} onClick={handleReload}>
              {isMobile ? null : "Reload"}
            </Button>
            <Button
              aria-label={fullscreen ? "Exit full screen" : "Full screen"}
              icon={fullscreen ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
              onClick={handleToggleFullscreen}
            >
              {isMobile ? null : fullscreen ? "Exit full screen" : "Full screen"}
            </Button>
          </Flex>
        )}
      </div>

      {loadingMeta && <Skeleton active paragraph={{ rows: 8 }} />}

      {!loadingMeta && metaError && (
        <Alert
          type="error"
          showIcon
          title="Could not load plugin"
          description={metaError}
          action={
            <Button size="small" onClick={() => void fetchMeta()}>
              Try again
            </Button>
          }
        />
      )}

      {!loadingMeta && !metaError && !activePlugin && (
        <Alert
          type="warning"
          showIcon
          title="Plugin not installed"
          description="Install this plugin from the market to open it."
          action={
            <Button size="small" onClick={onBack}>
              Back to Plugins
            </Button>
          }
        />
      )}

      {activePlugin && (
        <div className="plugin-frame-stage" style={stageStyle}>
          {!stopped && (
            <iframe
              key={`${activePlugin.id}:${activePlugin.sha256}:${reloadKey}`}
              ref={iframeRef}
              src={`/dashboard/plugins/${encodeURIComponent(activePlugin.id)}/`}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              title={activePlugin.name}
              onLoad={handleFrameLoad}
              className={ready ? "plugin-iframe plugin-iframe-ready" : "plugin-iframe"}
            />
          )}
          {stopped && (
            <div className="plugin-frame-overlay" role="alert" style={{ background: token.colorBgContainer }}>
              <Flex vertical align="center" gap={12} style={{ maxWidth: 440, textAlign: "center" }}>
                <Typography.Text strong>This plugin tried to open another page, so the panel stopped it.</Typography.Text>
                <Typography.Text type="secondary">Plugins never need this. If you do not trust it, go back and remove it.</Typography.Text>
                <Flex gap={8}>
                  <Button type="primary" icon={<ArrowLeftOutlined />} onClick={onBack}>
                    Back
                  </Button>
                  <Button icon={<ReloadOutlined />} onClick={handleReload}>
                    Reload
                  </Button>
                </Flex>
              </Flex>
            </div>
          )}
          {timedOut && !ready && !stopped && (
            <div className="plugin-frame-overlay" style={{ background: token.colorBgContainer }}>
              <Flex vertical align="center" gap={12}>
                <Typography.Text strong>This plugin did not start.</Typography.Text>
                <Button type="primary" icon={<ReloadOutlined />} onClick={handleReload}>
                  Reload
                </Button>
              </Flex>
            </div>
          )}
        </div>
      )}

      {activePlugin && connecting !== null && (
        <Suspense fallback={null}>
          <ApiKeyModal
            open
            account={null}
            accounts={accounts ?? []}
            installed={known?.installed ?? ALL_ENGINES}
            isMobile={isMobile}
            initialService={connecting}
            onClose={() => setConnecting(null)}
            onSaved={() => {
              setConnecting(null);
              void refreshAccounts();
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
