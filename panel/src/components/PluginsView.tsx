import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent } from "react";
import { flushSync } from "react-dom";
import { Alert, App as AntApp, Button, Card, Empty, Flex, Input, Popconfirm, Skeleton, Tag, Typography, theme } from "antd";
import { CodeOutlined, DeleteOutlined, DownloadOutlined, ExportOutlined, FolderOpenOutlined, PlusOutlined, ReloadOutlined, SafetyOutlined } from "@ant-design/icons";
import { api } from "../api";
import type { AddedMarket, MarketPlugin, Plugin, PluginRead, PluginsResponse } from "../api";
import { useServerEvent } from "../events";
import { AddMarketModal } from "./AddMarketModal";

export interface PluginsViewProps {
  isMobile: boolean;
  onOpenPlugin: (plugin: Plugin) => void;
}

type InstallPhase = "installing" | "check";

const NO_MARKET: PluginsResponse["market"] = { url: "", state: "ok", error: null, fetchedAt: null, plugins: [] };

const READ_LABELS: Record<PluginRead, string> = {
  tasks: "your tasks",
  titles: "their titles",
  sessions: "your sessions",
  approvals: "waiting approvals",
  accounts: "your accounts of this service (name, model and state, never the key)",
};

const DOCS_URL = "https://a2apanel.com/docs/build-a-plugin";
const SAFE_COLOR = /^#[0-9a-fA-F]{3,8}$/;
const FALLBACK_ART =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="none"/><circle cx="256" cy="48" r="56" fill="#ffffff" fill-opacity="0.14"/><circle cx="84" cy="144" r="68" fill="#ffffff" fill-opacity="0.10"/><rect x="44" y="48" width="120" height="16" rx="8" fill="#ffffff" fill-opacity="0.24"/><rect x="44" y="76" width="84" height="12" rx="6" fill="#ffffff" fill-opacity="0.18"/></svg>';

function patchOffers(data: PluginsResponse, id: string, fields: Partial<MarketPlugin>): PluginsResponse {
  const patch = (item: MarketPlugin) => (item.id === id ? { ...item, ...fields } : item);
  return {
    ...data,
    market: { ...data.market, plugins: data.market.plugins.map(patch) },
    markets: data.markets?.map((source) => ({ ...source, plugins: source.plugins.map(patch) })),
  };
}

function prefersReducedMotion(): boolean {
  return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

const PRESSES = ["pointerdown", "pointerup", "pointercancel"] as const;
let pressed = false;

function notePress({ type }: Event): void {
  pressed = type === "pointerdown";
}

function runViewTransition(update: () => void): void {
  if (typeof document.startViewTransition === "function" && !pressed && !prefersReducedMotion()) {
    keepClicks(document.startViewTransition(() => {
      flushSync(update);
    }));
    return;
  }
  update();
}

function clickThroughOf(element: EventTarget | null): HTMLElement | null {
  return element instanceof Element ? element.closest<HTMLElement>("[data-click-through]") : null;
}

function keepClicks(animation: ViewTransition): void {
  const clickBelow = (event: MouseEvent) => {
    if (clickThroughOf(event.target)) return;
    void animation.finished.then(() => {
      clickThroughOf(document.elementFromPoint(event.clientX, event.clientY))?.click();
    });
  };
  const endAnimation = (event: Event) => {
    if (clickThroughOf(event.target)) return;
    animation.skipTransition();
    window.addEventListener("click", clickBelow, { capture: true, once: true });
  };
  window.addEventListener("pointerdown", endAnimation, { capture: true, once: true });
  animation.ready.catch(() => {});
  void animation.finished.finally(() => window.removeEventListener("pointerdown", endAnimation, { capture: true }));
}

function safeAccent(accent: string | null, fallback: string): string {
  if (accent && SAFE_COLOR.test(accent.trim())) return accent.trim();
  return fallback;
}

function safeHomepage(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.toString();
  } catch {}
  return null;
}

function svgDataUri(art: string | null): string {
  const source = art && art.trim() ? art : FALLBACK_ART;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`;
}

function formatSizeKb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024) return `${Math.max(0.1, Math.round(bytes / 102.4) / 10)} KB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function formatReads(reads: readonly PluginRead[]): string {
  if (!reads.length) return "nothing";
  const parts = reads.map((item) => READ_LABELS[item]).filter(Boolean);
  return parts.length ? parts.join(", ") : "nothing";
}

function safeTransitionId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "-");
}

function isFinePointer(event: PointerEvent<HTMLDivElement>): boolean {
  if (event.pointerType !== "mouse") return false;
  if (prefersReducedMotion()) return false;
  return Boolean(window.matchMedia?.("(pointer: fine)").matches);
}

export function PluginsView({ isMobile, onOpenPlugin }: PluginsViewProps) {
  const { token } = theme.useToken();
  const { message } = AntApp.useApp();

  const [data, setData] = useState<PluginsResponse | null>(null);
  const [marketLoading, setMarketLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [installPhases, setInstallPhases] = useState<Record<string, InstallPhase>>({});
  const [updatingIds, setUpdatingIds] = useState<Set<string>>(new Set());
  const [removingIds, setRemovingIds] = useState<Set<string>>(new Set());
  const [springOpenIds, setSpringOpenIds] = useState<Set<string>>(new Set());
  const [addingMarket, setAddingMarket] = useState(false);
  const [removingMarket, setRemovingMarket] = useState<string | null>(null);

  const timersRef = useRef<Set<number>>(new Set());
  const mountedRef = useRef(true);
  const busyIdsRef = useRef(new Set<string>());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const id of timersRef.current) {
        window.clearTimeout(id);
      }
      timersRef.current.clear();
    };
  }, []);

  useEffect(() => {
    for (const name of PRESSES) window.addEventListener(name, notePress, { capture: true });
    return () => {
      for (const name of PRESSES) window.removeEventListener(name, notePress, { capture: true });
      pressed = false;
    };
  }, []);

  const scheduleTimer = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timersRef.current.delete(id);
      if (mountedRef.current) fn();
    }, ms);
    timersRef.current.add(id);
  }, []);

  const loadPlugins = useCallback(async (refresh = false) => {
    if (refresh) setRefreshing(true);
    try {
      const res = await api.plugins(refresh);
      if (!mountedRef.current) return;
      setData(res);
      setLoadError(null);
    } catch (err) {
      if (!mountedRef.current) return;
      setLoadError(err instanceof Error ? err.message : "Could not load plugins");
    } finally {
      if (mountedRef.current) {
        setMarketLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    api.installedPlugins().then((installed) => {
      if (mountedRef.current) setData((current) => current ?? { installed, market: NO_MARKET });
    }).catch(() => {});
    void loadPlugins(false);
  }, [loadPlugins]);

  useServerEvent("plugins", () => {
    void loadPlugins(false);
  });

  const loading = !data && marketLoading;
  const installed = data?.installed ?? [];
  const market = data?.market ?? null;
  const marketPlugins = market?.plugins ?? [];
  const addedMarkets = data?.markets ?? [];

  const installedIds = useMemo(() => new Set(installed.map((item) => item.id)), [installed]);
  const offerFor = (plugin: Plugin) => {
    const source = plugin.market ? addedMarkets.find((item) => item.url === plugin.market) : market;
    return source?.plugins.find((item) => item.id === plugin.id);
  };

  const totalUniqueCount = useMemo(() => {
    const ids = new Set<string>();
    for (const item of installed) ids.add(item.id);
    for (const item of marketPlugins) ids.add(item.id);
    for (const source of addedMarkets) for (const item of source.plugins) ids.add(item.id);
    return ids.size;
  }, [installed, marketPlugins, addedMarkets]);

  const showSearch = totalUniqueCount >= 7;
  const needle = query.trim().toLowerCase();

  const matchesQuery = useCallback(
    (plugin: Plugin) => {
      if (!needle) return true;
      return [plugin.name, plugin.id, plugin.summary, plugin.author].some((field) =>
        field.toLowerCase().includes(needle),
      );
    },
    [needle],
  );

  const visibleInstalled = useMemo(() => installed.filter(matchesQuery), [installed, matchesQuery]);
  const available = (plugins: MarketPlugin[]) => plugins.filter((item) => !installedIds.has(item.id) && matchesQuery(item));
  const availableMarket = available(marketPlugins);

  const applyInstalledPlugin = useCallback((installedPlugin: Plugin) => {
    runViewTransition(() => {
      setData((current) => {
        if (!current) return current;
        const nextInstalled = [
          installedPlugin,
          ...current.installed.filter((item) => item.id !== installedPlugin.id),
        ];
        const fields = { installedVersion: installedPlugin.version, updateAvailable: false };
        return { ...patchOffers(current, installedPlugin.id, fields), installed: nextInstalled };
      });
      setSpringOpenIds((prev) => new Set(prev).add(installedPlugin.id));
    });
    scheduleTimer(() => {
      setSpringOpenIds((prev) => {
        const next = new Set(prev);
        next.delete(installedPlugin.id);
        return next;
      });
    }, 500);
  }, [scheduleTimer]);

  const handleInstall = async (plugin: MarketPlugin, from?: AddedMarket) => {
    if (installPhases[plugin.id] || busyIdsRef.current.has(plugin.id)) return;
    busyIdsRef.current.add(plugin.id);
    setInstallPhases((prev) => ({ ...prev, [plugin.id]: "installing" }));
    try {
      const result = await (from ? api.installPlugin(plugin.id, from.url) : api.installPlugin(plugin.id));
      if (!mountedRef.current) return;
      if (prefersReducedMotion()) {
        setInstallPhases((prev) => {
          const next = { ...prev };
          delete next[plugin.id];
          return next;
        });
        applyInstalledPlugin(result);
        return;
      }
      setInstallPhases((prev) => ({ ...prev, [plugin.id]: "check" }));
      scheduleTimer(() => {
        setInstallPhases((prev) => {
          const next = { ...prev };
          delete next[plugin.id];
          return next;
        });
        applyInstalledPlugin(result);
      }, 320);
    } catch (err) {
      if (!mountedRef.current) return;
      setInstallPhases((prev) => {
        const next = { ...prev };
        delete next[plugin.id];
        return next;
      });
      message.error(err instanceof Error ? err.message : `Could not install ${plugin.name}`);
    } finally {
      busyIdsRef.current.delete(plugin.id);
    }
  };

  const handleUpdate = async (plugin: Plugin) => {
    if (busyIdsRef.current.has(plugin.id)) return;
    busyIdsRef.current.add(plugin.id);
    setUpdatingIds((prev) => new Set(prev).add(plugin.id));
    try {
      const updated = await api.installPlugin(plugin.id);
      if (!mountedRef.current) return;
      setData((current) => {
        if (!current) return current;
        const exists = current.installed.some((item) => item.id === updated.id);
        const nextInstalled = exists
          ? current.installed.map((item) => (item.id === updated.id ? updated : item))
          : [updated, ...current.installed];
        return { ...patchOffers(current, updated.id, { installedVersion: updated.version, updateAvailable: false }), installed: nextInstalled };
      });
      message.success(`Updated ${updated.name} to ${updated.version}`);
    } catch (err) {
      if (!mountedRef.current) return;
      message.error(err instanceof Error ? err.message : `Could not update ${plugin.name}`);
    } finally {
      busyIdsRef.current.delete(plugin.id);
      if (mountedRef.current) {
        setUpdatingIds((prev) => {
          const next = new Set(prev);
          next.delete(plugin.id);
          return next;
        });
      }
    }
  };

  const handleRemove = async (plugin: Plugin) => {
    if (busyIdsRef.current.has(plugin.id)) return;
    busyIdsRef.current.add(plugin.id);
    setRemovingIds((prev) => new Set(prev).add(plugin.id));
    try {
      await api.removePlugin(plugin.id);
      if (!mountedRef.current) return;
      runViewTransition(() => {
        setData((current) => {
          if (!current) return current;
          const nextInstalled = current.installed.filter((item) => item.id !== plugin.id);
          return { ...patchOffers(current, plugin.id, { installedVersion: null, updateAvailable: false }), installed: nextInstalled };
        });
      });
      message.success(`Removed ${plugin.name}`);
    } catch (err) {
      if (!mountedRef.current) return;
      message.error(err instanceof Error ? err.message : `Could not remove ${plugin.name}`);
    } finally {
      busyIdsRef.current.delete(plugin.id);
      if (mountedRef.current) {
        setRemovingIds((prev) => {
          const next = new Set(prev);
          next.delete(plugin.id);
          return next;
        });
      }
    }
  };

  const handleRemoveMarket = async (source: AddedMarket) => {
    setRemovingMarket(source.url);
    try {
      await api.removePluginMarket(source.url);
      if (!mountedRef.current) return;
      setData((current) => current && { ...current, markets: current.markets?.filter((item) => item.url !== source.url) });
      message.success(`Removed ${source.label}`);
    } catch (err) {
      if (mountedRef.current) message.error(err instanceof Error ? err.message : `Could not remove ${source.label}`);
    } finally {
      if (mountedRef.current) setRemovingMarket(null);
    }
  };

  const handleArtPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!isFinePointer(event)) return;
    const el = event.currentTarget;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = (event.clientX - rect.left) / rect.width - 0.5;
    const y = (event.clientY - rect.top) / rect.height - 0.5;
    el.style.setProperty("--plugin-rx", `${(-y * 6).toFixed(2)}deg`);
    el.style.setProperty("--plugin-ry", `${(x * 6).toFixed(2)}deg`);
    el.style.setProperty("--plugin-mx", `${(x * 36).toFixed(2)}%`);
    el.style.setProperty("--plugin-my", `${(y * 36).toFixed(2)}%`);
  };

  const handleArtPointerLeave = (event: PointerEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    el.style.setProperty("--plugin-rx", "0deg");
    el.style.setProperty("--plugin-ry", "0deg");
    el.style.setProperty("--plugin-mx", "0%");
    el.style.setProperty("--plugin-my", "0%");
  };

  const renderCard = (plugin: Plugin, index: number, mode: "installed" | "market", from?: AddedMarket) => {
    const marketEntry = mode === "installed" ? offerFor(plugin) : undefined;
    const isInstalled = mode === "installed" || installedIds.has(plugin.id) || Boolean((plugin as MarketPlugin).installedVersion);
    const updateVersion =
      mode === "installed"
        ? marketEntry?.updateAvailable
          ? marketEntry.version
          : null
        : (plugin as MarketPlugin).updateAvailable
          ? plugin.version
          : null;
    const phase = installPhases[plugin.id];
    const updating = updatingIds.has(plugin.id);
    const removing = removingIds.has(plugin.id);
    const springOpen = springOpenIds.has(plugin.id);
    const homepage = safeHomepage(plugin.homepage);
    const accentBg = safeAccent(plugin.accent, token.colorBgElevated);
    const safeId = safeTransitionId(plugin.id);
    const reduced = prefersReducedMotion();

    const cardStyle: CSSProperties = {
      ["--plugin-delay" as string]: `${Math.min(index, 12) * 40}ms`,
      ...(reduced ? {} : ({ viewTransitionName: `plugin-card-${safeId}` } as CSSProperties)),
    };

    const artStyle: CSSProperties = {
      backgroundColor: accentBg,
      ...(reduced ? {} : ({ viewTransitionName: `plugin-art-${safeId}` } as CSSProperties)),
    };

    const installButton = (
      <Button
        type="primary"
        size="small"
        className="plugin-action-btn"
        disabled={Boolean(phase)}
        aria-busy={phase === "installing"}
        aria-label={
          phase === "installing"
            ? `Installing ${plugin.name}`
            : phase === "check"
              ? `Installed ${plugin.name}`
              : undefined
        }
        icon={
          phase === "installing" ? (
            <span aria-hidden="true" className="plugin-ring" />
          ) : phase === "check" ? (
            <svg viewBox="0 0 16 16" aria-hidden="true" className="plugin-check">
              <path className="plugin-check-path" d="M3 8.5 L6.5 12 L13 4.5" />
            </svg>
          ) : (
            <DownloadOutlined />
          )
        }
        onClick={from ? undefined : () => void handleInstall(plugin as MarketPlugin)}
      >
        {phase === "installing" ? "Installing" : phase === "check" ? "Installed" : "Install"}
      </Button>
    );

    return (
      <Card
        key={plugin.id}
        className="plugin-card"
        style={cardStyle}
        cover={
          <div
            className="plugin-art"
            style={artStyle}
            onPointerMove={handleArtPointerMove}
            onPointerLeave={handleArtPointerLeave}
          >
            <img alt="" src={svgDataUri(plugin.art)} className="plugin-art-img" />
            <div aria-hidden="true" className="plugin-art-sheen" />
          </div>
        }
      >
        <Flex vertical gap={8} style={{ flex: 1, minWidth: 0 }}>
          <Flex justify="space-between" align="flex-start" gap={8}>
            <Typography.Text strong style={{ fontSize: 15, wordBreak: "break-word" }}>
              {plugin.name}
            </Typography.Text>
            {plugin.source === "local" && <Tag style={{ marginInlineEnd: 0, flexShrink: 0 }}>Local</Tag>}
            {mode === "installed" && plugin.market && (
              <Tag title={plugin.market} className="plugin-market-tag">
                {plugin.marketLabel ?? plugin.market}
              </Tag>
            )}
          </Flex>

          <Flex gap={8} wrap align="center">
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {plugin.author}
            </Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              v{plugin.version}
            </Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {formatSizeKb(plugin.bytes)}
            </Typography.Text>
            {homepage && (
              <a
                href={homepage}
                target="_blank"
                rel="noreferrer noopener"
                style={{ fontSize: 12, display: "inline-flex", alignItems: "center", gap: 4, color: token.colorPrimary }}
              >
                <span>Homepage</span>
                <ExportOutlined aria-hidden="true" />
              </a>
            )}
          </Flex>

          <Typography.Paragraph style={{ margin: 0, fontSize: 13, flex: 1 }}>
            {plugin.summary}
          </Typography.Paragraph>

          <Typography.Text style={{ fontSize: 12, color: token.colorTextSecondary }}>
            Can see: {formatReads(plugin.reads)}
          </Typography.Text>

          <Flex gap={8} wrap style={{ marginTop: 4 }}>
            {isInstalled ? (
              <>
                <Button
                  type="primary"
                  size="small"
                  icon={<FolderOpenOutlined />}
                  className={springOpen ? "plugin-action-btn plugin-open-spring" : "plugin-action-btn"}
                  data-click-through
                  onClick={() => runViewTransition(() => onOpenPlugin(plugin))}
                >
                  Open
                </Button>
                {updateVersion && (
                  <Button
                    size="small"
                    icon={updating ? <span aria-hidden="true" className="plugin-ring" /> : <DownloadOutlined />}
                    disabled={updating || removing}
                    className="plugin-action-btn"
                    onClick={() => void handleUpdate(plugin)}
                  >
                    Update to {updateVersion}
                  </Button>
                )}
                <Popconfirm
                  title={`Remove ${plugin.name}?`}
                  okText="Remove"
                  cancelText="Cancel"
                  okButtonProps={{ danger: true }}
                  onConfirm={() => void handleRemove(plugin)}
                >
                  <Button
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    loading={removing}
                    disabled={updating}
                    className="plugin-action-btn"
                  >
                    Remove
                  </Button>
                </Popconfirm>
              </>
            ) : from ? (
              <Popconfirm
                title={`Install ${plugin.name} from ${from.label}?`}
                description={
                  <div style={{ maxWidth: 300 }}>
                    a2a-panel did not check this plugin. It can see: {formatReads(plugin.reads)}. It has no network and gets no token.
                  </div>
                }
                okText="Install"
                cancelText="Cancel"
                disabled={Boolean(phase)}
                onConfirm={() => void handleInstall(plugin as MarketPlugin, from)}
              >
                {installButton}
              </Popconfirm>
            ) : (
              installButton
            )}
          </Flex>
        </Flex>
      </Card>
    );
  };

  const makeYourOwnCard = (
    <Card
      key="make-your-own"
      className="plugin-card plugin-invite-card"
      style={{ ["--plugin-delay" as string]: `${Math.min(availableMarket.length, 12) * 40}ms` } as CSSProperties}
    >
      <Flex vertical gap={10} justify="space-between" style={{ flex: 1 }}>
        <Flex vertical gap={8}>
          <Flex align="center" gap={8}>
            <CodeOutlined aria-hidden="true" style={{ fontSize: 18, color: token.colorPrimary }} />
            <Typography.Text strong style={{ fontSize: 15 }}>
              Make your own
            </Typography.Text>
          </Flex>
          <Typography.Paragraph type="secondary" style={{ margin: 0, fontSize: 13 }}>
            One HTML file is enough. Add a local folder or share your plugin in the market.
          </Typography.Paragraph>
        </Flex>
        <div>
          <Button
            size="small"
            href={DOCS_URL}
            target="_blank"
            rel="noreferrer noopener"
            icon={<ExportOutlined />}
            className="plugin-action-btn"
          >
            Read the guide
          </Button>
        </div>
      </Flex>
    </Card>
  );

  return (
    <Flex vertical gap={20}>
      <Flex justify="space-between" align={isMobile ? "flex-start" : "center"} vertical={isMobile} gap={12}>
        <div style={{ minWidth: 0 }}>
          <Typography.Title level={4} style={{ margin: 0 }}>
            Plugins
          </Typography.Title>
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            Extra pages for your panel. Each one is downloaded only when you install it.
          </Typography.Text>
        </div>
        <Flex gap={8} align="center" wrap style={{ width: isMobile ? "100%" : undefined }}>
          {showSearch && (
            <Input.Search
              allowClear
              aria-label="Search plugins"
              placeholder="Search plugins"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              style={{ width: isMobile ? "100%" : 240 }}
            />
          )}
          <Button icon={<ReloadOutlined />} loading={refreshing} onClick={() => void loadPlugins(true)}>
            Refresh
          </Button>
        </Flex>
      </Flex>

      {loadError && (
        <Alert
          type="error"
          showIcon
          title="Could not load plugins"
          description={loadError}
          action={
            <Button size="small" onClick={() => void loadPlugins(true)}>
              Try again
            </Button>
          }
        />
      )}

      {loading && (
        <div className="plugin-grid" aria-busy="true" aria-label="Loading plugins">
          {[0, 1, 2].map((item) => (
            <Card key={item}>
              <Skeleton active paragraph={{ rows: 3 }} />
            </Card>
          ))}
        </div>
      )}

      {!loading && data && (
        <>
          {installed.length > 0 && (
            <section aria-labelledby="plugins-installed-heading">
              <Flex vertical gap={12}>
                <Typography.Title id="plugins-installed-heading" level={5} style={{ margin: 0 }}>
                  Installed
                </Typography.Title>
                {visibleInstalled.length === 0 ? (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No matching installed plugins" />
                ) : (
                  <div className="plugin-grid">
                    {visibleInstalled.map((plugin, index) => renderCard(plugin, index, "installed"))}
                  </div>
                )}
              </Flex>
            </section>
          )}

          <section aria-labelledby="plugins-market-heading">
            <Flex vertical gap={12}>
              <Flex justify="space-between" align="center" gap={12} wrap>
                <Typography.Title id="plugins-market-heading" level={5} style={{ margin: 0 }}>
                  Market
                </Typography.Title>
                <Button size="small" icon={<PlusOutlined />} className="plugin-action-btn" onClick={() => setAddingMarket(true)}>
                  Add a market
                </Button>
              </Flex>

              {market?.state === "error" && (
                <Alert
                  type="warning"
                  showIcon
                  title="Could not load the plugin market"
                  description={market.error ?? "The market list could not be reached."}
                  action={
                    <Button size="small" onClick={() => void loadPlugins(true)}>
                      Try again
                    </Button>
                  }
                />
              )}

              {!marketLoading && market?.state === "ok" && marketPlugins.length === 0 && (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No plugins in the market yet" />
              )}

              {marketPlugins.length > 0 && needle && availableMarket.length === 0 && (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No matching plugins in the market" />
              )}

              <div className="plugin-grid">
                {marketLoading && !marketPlugins.length && (
                  <Card aria-busy="true" aria-label="Loading the market">
                    <Skeleton active paragraph={{ rows: 3 }} />
                  </Card>
                )}
                {availableMarket.map((plugin, index) => renderCard(plugin, index, "market"))}
                {makeYourOwnCard}
              </div>
            </Flex>
          </section>

          {addedMarkets.map((source) => {
            const offers = available(source.plugins);
            return (
              <section key={source.url} aria-label={source.label}>
                <Flex vertical gap={12}>
                  <Flex justify="space-between" align="flex-start" gap={12} wrap>
                    <div style={{ minWidth: 0 }}>
                      <Typography.Title level={5} style={{ margin: 0, wordBreak: "break-word" }} title={source.url}>
                        {source.label}
                      </Typography.Title>
                      <Typography.Text style={{ fontSize: 13, color: token.colorTextSecondary }}>
                        You added this market. a2a-panel does not check its plugins.
                      </Typography.Text>
                    </div>
                    <Popconfirm
                      title={`Remove ${source.label}?`}
                      description="Plugins you installed from it stay, but get no more updates."
                      okText="Remove"
                      cancelText="Cancel"
                      okButtonProps={{ danger: true }}
                      onConfirm={() => void handleRemoveMarket(source)}
                    >
                      <Button size="small" icon={<DeleteOutlined />} loading={removingMarket === source.url} className="plugin-action-btn">
                        Remove market
                      </Button>
                    </Popconfirm>
                  </Flex>
                  {source.state === "error" && (
                    <Alert
                      type="warning"
                      showIcon
                      title={`Could not load ${source.label}`}
                      description={source.error ?? "The market list could not be reached."}
                      action={
                        <Button size="small" onClick={() => void loadPlugins(true)}>
                          Try again
                        </Button>
                      }
                    />
                  )}
                  <div className="plugin-grid">
                    {source.state === "loading" && !source.plugins.length && (
                      <Card aria-busy="true" aria-label={`Loading ${source.label}`}>
                        <Skeleton active paragraph={{ rows: 3 }} />
                      </Card>
                    )}
                    {offers.map((plugin, index) => renderCard(plugin, index, "market", source))}
                  </div>
                  {source.state === "ok" && !offers.length && (
                    <Typography.Text style={{ fontSize: 13, color: token.colorTextSecondary }}>
                      {!source.plugins.length ? "No plugins in this market yet" : needle ? "No matching plugins in this market" : "You have all plugins of this market"}
                    </Typography.Text>
                  )}
                  {source.skipped.length > 0 && (
                    <Typography.Text style={{ fontSize: 13, color: token.colorTextSecondary }}>
                      Left out, because another market has the same id: {source.skipped.join(", ")}
                    </Typography.Text>
                  )}
                </Flex>
              </section>
            );
          })}

          <Flex align="center" gap={6} className="plugin-security-note">
            <SafetyOutlined aria-hidden="true" />
            <Typography.Text style={{ fontSize: 12, color: token.colorTextSecondary }}>
              Plugins run in a closed frame. They get no token and no network, and they cannot approve anything.
            </Typography.Text>
          </Flex>
        </>
      )}

      {addingMarket && (
        <AddMarketModal
          onClose={() => setAddingMarket(false)}
          onAdded={(label) => {
            setAddingMarket(false);
            message.success(`Added ${label}`);
            void loadPlugins(false);
          }}
        />
      )}
    </Flex>
  );
}
