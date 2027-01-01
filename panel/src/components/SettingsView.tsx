import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Alert, App as AntApp, Badge, Button, Card, Collapse, Flex, Input, InputNumber, Popconfirm, Radio, Skeleton, Switch, Tag, Tooltip, Typography } from "antd";
import { CopyOutlined, DeleteOutlined, KeyOutlined, LockOutlined, ReloadOutlined, SearchOutlined, SendOutlined, UndoOutlined } from "@ant-design/icons";
import { api } from "../api";
import type { MiniAppStatus, RemoteLockStatus, SettingEntry, SettingValue, TelegramChat, TelegramStatus } from "../api";
import { useServerEvent } from "../events";
import { formatDateTime } from "../format";
import { OwnServerSetup } from "./OwnServerSetup";
import { RemoteLockModal } from "./RemoteLockModal";

interface SettingsViewProps {
  isMobile: boolean;
}

type Group = SettingEntry["group"];
type Draft = Record<string, SettingValue>;

const DISPLAY_UNITS: Record<string, { unit: string; factor: number }> = {
  A2A_TASK_TIMEOUT_MS: { unit: "min", factor: 60000 },
  A2A_IDLE_TIMEOUT_MS: { unit: "min", factor: 60000 },
  A2A_VERIFY_TIMEOUT_MS: { unit: "min", factor: 60000 },
  A2A_KILL_ESCALATION_MS: { unit: "s", factor: 1000 },
  A2A_LOG_RETENTION_DAYS: { unit: "days", factor: 1 },
  A2A_MAX_CONCURRENT: { unit: "agents", factor: 1 },
  A2A_MAX_OUTPUT_CHARS: { unit: "chars", factor: 1 },
};

const PLACEHOLDERS: Record<string, string> = {
  A2A_NPM_BIN: "Empty uses the npm next to Node.js",
  A2A_PLUGIN_MARKETS: "owner/repo, https://example.com/market.json",
  A2A_TELEGRAM_BOT_TOKEN: "123456789:AAH...",
  A2A_TELEGRAM_CHAT_ID: "123456789",
  A2A_TELEGRAM_ALLOWED_USER_IDS: "111111111, 222222222",
  A2A_TELEGRAM_WORKSPACE: "/Users/you/projects/my-app",
  A2A_TUNNEL_HOSTNAME: "panel.example.com",
  A2A_TUNNEL_TOKEN: "eyJhIjoi...",
  A2A_RELAY_HOST: "panel.example.com",
  A2A_CLOUDFLARED_BIN: "Empty looks for cloudflared on this computer",
};

const STATUS_BADGES: Record<TelegramStatus["state"], "success" | "processing" | "warning" | "error" | "default"> = {
  listening: "success",
  starting: "processing",
  retrying: "warning",
  error: "error",
  incomplete: "default",
  off: "default",
};

const TUNNEL_STATUS_BADGES: Record<MiniAppStatus["tunnel"]["state"], "success" | "processing" | "warning" | "error" | "default"> = {
  online: "success",
  starting: "processing",
  reconnecting: "warning",
  error: "error",
  missing: "error",
  off: "default",
};

const CLOUDFLARED_LINUX_URL = "https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/";

type TunnelAddressMode = "temporary" | "own" | "relay";

const TUNNEL_KEYS = ["A2A_TUNNEL_HOSTNAME", "A2A_TUNNEL_TOKEN"];
const RELAY_KEYS = ["A2A_RELAY_HOST", "A2A_RELAY_KEY"];
const REMOVED_BY_MODE: Record<TunnelAddressMode, string[]> = {
  temporary: [...TUNNEL_KEYS, ...RELAY_KEYS],
  own: RELAY_KEYS,
  relay: [],
};
const HIDDEN_BY_MODE: Record<TunnelAddressMode, string[]> = { ...REMOVED_BY_MODE, relay: TUNNEL_KEYS };

const isFilled = (entry?: SettingEntry) => Boolean(entry?.isSet) || Boolean(String(entry?.value ?? "").trim());

function savedTunnelMode(entries: SettingEntry[]): TunnelAddressMode {
  const anyOf = (keys: string[]) => entries.some((entry) => keys.includes(entry.key) && isFilled(entry));
  if (anyOf(RELAY_KEYS)) return "relay";
  return anyOf(TUNNEL_KEYS) ? "own" : "temporary";
}

const unitOf = (entry: SettingEntry) => DISPLAY_UNITS[entry.key] ?? { unit: entry.unit ?? "", factor: 1 };

function describeDefault(entry: SettingEntry) {
  if (entry.type === "bool") return `Default: ${entry.default ? "on" : "off"}.`;
  if (entry.type === "int") {
    const { unit, factor } = unitOf(entry);
    const value = Number(entry.default) / factor;
    const formatted = unit ? `${value.toLocaleString()} ${unit}` : value.toLocaleString();
    return `Default: ${value === 0 ? "0 (off)" : formatted}.`;
  }
  if (typeof entry.default === "string" && entry.default) return `Default: ${entry.default}.`;
  return "";
}

const isDirty = (entry: SettingEntry, value: SettingValue | undefined) =>
  value !== undefined && (entry.type === "secret" ? value !== "" : value !== entry.value);

function draftFrom(entries: SettingEntry[], previous: SettingEntry[], current: Draft): Draft {
  const before = new Map(previous.map((entry) => [entry.key, entry]));
  const next: Draft = {};
  for (const entry of entries) {
    const old = before.get(entry.key);
    next[entry.key] = old && isDirty(old, current[entry.key]) ? current[entry.key] : entry.value;
  }
  return next;
}

function SourceTag({ entry }: { entry: SettingEntry }) {
  if (entry.source === "env") {
    return (
      <Tooltip title={`Set by the environment variable ${entry.key} where the server starts. Change or remove it there.`}>
        <Tag color="gold" style={{ marginInlineEnd: 0 }}>Environment</Tag>
      </Tooltip>
    );
  }
  if (entry.source === "file") return <Tag color="blue" style={{ marginInlineEnd: 0 }}>Changed</Tag>;
  return null;
}

interface FieldProps {
  entry: SettingEntry;
  value: SettingValue;
  onChange: (value: SettingValue) => void;
  onReset: () => void;
  extra?: ReactNode;
  disabled?: boolean;
}

function SettingField({ entry, value, onChange, onReset, extra, disabled }: FieldProps) {
  const locked = entry.source === "env" || Boolean(disabled);
  let input: ReactNode;
  if (entry.type === "bool") {
    input = <Switch checked={Boolean(value)} disabled={locked} onChange={onChange} aria-label={entry.label} />;
  } else if (entry.type === "int") {
    const { unit, factor } = unitOf(entry);
    input = (
      <InputNumber
        value={Math.round((Number(value) / factor) * 100) / 100}
        min={entry.min !== undefined ? entry.min / factor : undefined}
        max={entry.max !== undefined ? entry.max / factor : undefined}
        precision={factor === 1 ? 0 : undefined}
        step={1}
        disabled={locked}
        addonAfter={unit || undefined}
        aria-label={entry.label}
        style={{ width: "100%", maxWidth: 240 }}
        onChange={(next) => {
          if (typeof next === "number") onChange(Math.round(next * factor));
        }}
      />
    );
  } else if (entry.type === "secret") {
    input = (
      <Input.Password
        value={String(value)}
        disabled={locked}
        autoComplete="off"
        aria-label={entry.label}
        placeholder={entry.isSet ? "Saved. Type a new one to replace it" : PLACEHOLDERS[entry.key]}
        onChange={(event) => onChange(event.target.value.trim())}
      />
    );
  } else {
    input = (
      <Input
        value={String(value)}
        disabled={locked}
        aria-label={entry.label}
        placeholder={PLACEHOLDERS[entry.key]}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  }
  return (
    <Flex vertical gap={6}>
      <Flex align="center" gap={8} wrap>
        <Typography.Text strong>{entry.label}</Typography.Text>
        <SourceTag entry={entry} />
        {entry.source === "file" && (
          <Button size="small" type="link" icon={<UndoOutlined />} onClick={onReset} style={{ paddingInline: 0 }}>
            Use default
          </Button>
        )}
      </Flex>
      <Flex align="center" gap={8} wrap>
        {input}
        {extra}
      </Flex>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {entry.help} {describeDefault(entry)}
      </Typography.Text>
    </Flex>
  );
}

function StepTitle({ index, children }: { index: number; children: ReactNode }) {
  return (
    <Typography.Title level={5} style={{ margin: 0 }}>
      {index}. {children}
    </Typography.Title>
  );
}

export function SettingsView({ isMobile }: SettingsViewProps) {
  const { message } = AntApp.useApp();
  const [entries, setEntries] = useState<SettingEntry[] | null>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [saving, setSaving] = useState<Group | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [status, setStatus] = useState<TelegramStatus | null>(null);
  const [chats, setChats] = useState<TelegramChat[] | null>(null);
  const [finding, setFinding] = useState(false);
  const [testing, setTesting] = useState(false);
  const [remoteLock, setRemoteLock] = useState<RemoteLockStatus | null>(null);
  const [remoteLockError, setRemoteLockError] = useState<string | null>(null);
  const [lockModalOpen, setLockModalOpen] = useState(false);
  const [lockActionBusy, setLockActionBusy] = useState<"lock" | "delete" | null>(null);
  const [miniApp, setMiniApp] = useState<MiniAppStatus | null>(null);
  const [reconnectingMiniApp, setReconnectingMiniApp] = useState(false);
  const [tunnelMode, setTunnelMode] = useState<TunnelAddressMode>("temporary");
  const [setupText, setSetupText] = useState<string | null>(null);
  const [showSetupText, setShowSetupText] = useState(false);
  const [setupCopying, setSetupCopying] = useState(false);
  const [setupLoading, setSetupLoading] = useState(false);
  const tunnelModeDirtyRef = useRef(false);
  const entriesRef = useRef<SettingEntry[]>([]);
  const draftRef = useRef<Draft>({});
  draftRef.current = draft;

  const load = useCallback(async () => {
    try {
      const next = await api.settings();
      const merged = draftFrom(next, entriesRef.current, draftRef.current);
      entriesRef.current = next;
      setEntries(next);
      setDraft(merged);
      if (!tunnelModeDirtyRef.current) setTunnelMode(savedTunnelMode(next));
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load settings");
    }
  }, []);

  const loadRemoteLock = useCallback(async () => {
    try {
      const next = await api.remoteLock();
      setRemoteLock(next);
      setRemoteLockError(null);
    } catch (err) {
      setRemoteLockError(err instanceof Error ? err.message : "Could not load unlock code status.");
    }
  }, []);

  useEffect(() => {
    load();
    api.telegramStatus().then(setStatus).catch(() => {});
    api.miniAppStatus().then(setMiniApp).catch(() => {});
    loadRemoteLock();
  }, [load, loadRemoteLock]);

  useServerEvent("settings", () => {
    load();
    loadRemoteLock();
  });
  useServerEvent("telegram", (next: TelegramStatus) => setStatus(next));
  useServerEvent("miniapp", (next: MiniAppStatus) => setMiniApp(next));

  const byKey = useMemo(() => new Map((entries ?? []).map((entry) => [entry.key, entry])), [entries]);

  const change = (key: string, value: SettingValue) => {
    if (key === "A2A_TELEGRAM_TERMINALS" && value === true && !remoteLock?.configured) return;
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const [justSavedRelayKey, setJustSavedRelayKey] = useState("");

  const save = async (group: Group, values: Record<string, SettingValue | null>) => {
    if (!Object.keys(values).length) return;
    setSaving(group);
    try {
      const next = await api.saveSettings(values);
      const merged = draftFrom(next, entriesRef.current, draftRef.current);
      for (const entry of next) if (entry.key in values) merged[entry.key] = entry.value;
      entriesRef.current = next;
      setEntries(next);
      setDraft(merged);
      if ("A2A_RELAY_KEY" in values) setJustSavedRelayKey(String(values.A2A_RELAY_KEY ?? ""));
      if (group === "miniapp") {
        tunnelModeDirtyRef.current = false;
        setTunnelMode(savedTunnelMode(next));
      }
      message.success("Saved");
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(null);
    }
  };

  const discard = (group: Group) => {
    setDraft((current) => {
      const next = { ...current };
      for (const entry of entriesRef.current) if (entry.group === group) next[entry.key] = entry.value;
      return next;
    });
    if (group === "miniapp") {
      tunnelModeDirtyRef.current = false;
      setTunnelMode(savedTunnelMode(entriesRef.current));
    }
  };

  const tunnelHostEntry = byKey.get("A2A_TUNNEL_HOSTNAME");
  const tunnelTokenEntry = byKey.get("A2A_TUNNEL_TOKEN");
  const relayHostEntry = byKey.get("A2A_RELAY_HOST");
  const relayKeyEntry = byKey.get("A2A_RELAY_KEY");
  const tunnelModeLocked = [tunnelHostEntry, tunnelTokenEntry, relayHostEntry, relayKeyEntry].some((entry) => entry?.source === "env");
  const ownHostFilled = Boolean(String(draft.A2A_TUNNEL_HOSTNAME ?? tunnelHostEntry?.value ?? "").trim());
  const ownTokenFilled = Boolean(String(draft.A2A_TUNNEL_TOKEN ?? "").trim()) || Boolean(tunnelTokenEntry?.isSet);
  const relayHostTyped = String(draft.A2A_RELAY_HOST ?? relayHostEntry?.value ?? "").trim();
  const relayKeyTyped = String(draft.A2A_RELAY_KEY ?? "").trim();
  const ownServerIncomplete = tunnelMode === "relay" && (!relayHostTyped || !(relayKeyTyped || relayKeyEntry?.isSet));
  const ownAddressIncomplete = tunnelMode === "own" && (!ownHostFilled || !ownTokenFilled);

  const changedIn = (group: Group) => {
    const values: Record<string, SettingValue | null> = {};
    for (const entry of entries ?? []) {
      if (entry.group !== group || entry.source === "env") continue;
      if (group === "miniapp" && HIDDEN_BY_MODE[tunnelMode].includes(entry.key)) continue;
      if (isDirty(entry, draft[entry.key])) values[entry.key] = draft[entry.key];
    }
    if (group === "miniapp") {
      for (const key of REMOVED_BY_MODE[tunnelMode]) {
        const entry = byKey.get(key);
        if (entry && entry.source !== "env" && (isFilled(entry) || entry.source === "file")) values[key] = null;
      }
    }
    return values;
  };

  const handleTunnelModeChange = (nextMode: TunnelAddressMode) => {
    if (tunnelModeLocked) return;
    tunnelModeDirtyRef.current = nextMode !== savedTunnelMode(entriesRef.current);
    setTunnelMode(nextMode);
    setDraft((current) => {
      const next = { ...current };
      for (const key of REMOVED_BY_MODE[nextMode]) if (byKey.has(key)) next[key] = "";
      return next;
    });
  };

  const handleReconnectMiniApp = async () => {
    setReconnectingMiniApp(true);
    try {
      const next = await api.reconnectMiniApp();
      setMiniApp(next);
      message.success("Reconnecting");
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Could not reconnect");
    } finally {
      setReconnectingMiniApp(false);
    }
  };

  const handleCopyMiniAppUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      message.success("Address copied");
    } catch {
      message.error("Could not copy address");
    }
  };

  const handleCopySetupGuide = async () => {
    setSetupCopying(true);
    try {
      const { text } = await api.setupGuide();
      setSetupText(text);
      try {
        if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
        await navigator.clipboard.writeText(text);
        message.success("Setup text copied. Paste it into your AI.");
      } catch {
        setShowSetupText(true);
        message.error("Could not copy. Select the text below and copy it yourself.");
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Could not load setup text.");
    } finally {
      setSetupCopying(false);
    }
  };

  const handleToggleSetupText = async () => {
    if (showSetupText) {
      setShowSetupText(false);
      return;
    }
    setSetupLoading(true);
    try {
      const { text } = await api.setupGuide();
      setSetupText(text);
      setShowSetupText(true);
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Could not load setup text.");
    } finally {
      setSetupLoading(false);
    }
  };

  const field = (key: string, extra?: ReactNode, disabled?: boolean) => {
    const entry = byKey.get(key);
    if (!entry) return null;
    return (
      <SettingField
        key={key}
        entry={entry}
        value={draft[key] ?? entry.value}
        onChange={(value) => change(key, value)}
        onReset={() => save(entry.group, { [key]: null })}
        extra={extra}
        disabled={disabled}
      />
    );
  };

  const groupFooter = (group: Group, blockSave = false) => {
    const changed = changedIn(group);
    const count = Object.keys(changed).length;
    const canDiscard = count > 0 || (group === "miniapp" && tunnelModeDirtyRef.current);
    return (
      <Flex justify="flex-end" gap={8}>
        <Button disabled={!canDiscard} onClick={() => discard(group)}>
          Discard
        </Button>
        <Button
          type="primary"
          disabled={!count || blockSave}
          loading={saving === group}
          onClick={() => {
            if (blockSave) return;
            void save(group, changed);
          }}
        >
          {count ? `Save ${count} change${count === 1 ? "" : "s"}` : "Saved"}
        </Button>
      </Flex>
    );
  };

  const typedToken = String(draft.A2A_TELEGRAM_BOT_TOKEN ?? "");
  const typedChat = String(draft.A2A_TELEGRAM_CHAT_ID ?? "");

  const findChats = async () => {
    setFinding(true);
    try {
      const found = await api.telegramDiscover(typedToken || undefined);
      setChats(found.chats);
      if (!found.chats.length) message.info(`No messages yet. Send /start to @${found.bot} in Telegram, then look again.`);
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Could not reach Telegram");
    } finally {
      setFinding(false);
    }
  };

  const pickChat = (chat: TelegramChat) => {
    setDraft((current) => ({
      ...current,
      A2A_TELEGRAM_CHAT_ID: chat.id,
      A2A_TELEGRAM_ALLOWED_USER_IDS: String(current.A2A_TELEGRAM_ALLOWED_USER_IDS ?? "") || chat.users.map((user) => user.id).join(","),
    }));
  };

  const sendTest = async () => {
    setTesting(true);
    try {
      const result = await api.telegramTest({ token: typedToken || undefined, chatId: typedChat || undefined });
      message.success(result.sent ? `@${result.bot} sent a test message to your chat` : `The token works for @${result.bot}. Add the chat id to send a message.`);
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Test failed");
    } finally {
      setTesting(false);
    }
  };

  const handleLockNow = async () => {
    setLockActionBusy("lock");
    try {
      const next = await api.lockRemoteLock();
      setRemoteLock(next);
      message.success("Terminal control locked.");
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Could not lock terminal control.");
    } finally {
      setLockActionBusy(null);
    }
  };

  const handleRemoveLock = async () => {
    setLockActionBusy("delete");
    try {
      await api.deleteRemoteLock();
      setRemoteLock({ configured: false, unlocked: false, blockedUntil: null });
      setDraft((current) => ({ ...current, A2A_TELEGRAM_TERMINALS: false }));
      await load();
      message.success("Unlock code removed. Telegram can no longer control terminals.");
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Could not remove the unlock code.");
    } finally {
      setLockActionBusy(null);
    }
  };

  if (loadError && !entries) return <Alert type="error" showIcon message="Could not load settings" description={loadError} />;
  if (!entries) return <Skeleton active />;

  const limitKeys = entries.filter((entry) => entry.group === "limits").map((entry) => entry.key);
  const tokenEntry = byKey.get("A2A_TELEGRAM_BOT_TOKEN");
  const hasToken = Boolean(typedToken || tokenEntry?.isSet);
  const telegramEnabled = Boolean(byKey.get("A2A_TELEGRAM_ENABLED")?.value);
  const telegramNeedsSetup = !telegramEnabled || (status !== null && status.state !== "listening");
  const miniAppPort = Number(draft.A2A_MINIAPP_PORT ?? byKey.get("A2A_MINIAPP_PORT")?.value ?? 5189) || 5189;
  const statusText = (() => {
    if (!status) return "Checking…";
    if (status.state === "listening") return `Connected as @${status.bot}`;
    if (status.state === "starting") return "Connecting…";
    if (status.state === "retrying") return `Reconnecting: ${status.lastError ?? ""}`;
    if (status.state === "error") return status.lastError ?? "Problem";
    if (status.state === "incomplete") return "Needs the bot token and chat id";
    return "Off";
  })();

  const miniAppStatusLine = (() => {
    if (!miniApp) return "Checking…";
    const ownServer = miniApp.tunnel.mode === "relay";
    if (miniApp.tunnel.state === "off") return "Off. Turn the switch on and save to open the mini app.";
    if (miniApp.tunnel.state === "missing") return "cloudflared is not installed.";
    if (miniApp.tunnel.state === "starting") return ownServer ? "Connecting to your server…" : "Starting tunnel…";
    if (miniApp.tunnel.state === "online") return ownServer ? "Online through your own server." : "Online.";
    if (miniApp.tunnel.state === "reconnecting") {
      const parts = ["Reconnecting…"];
      if (miniApp.tunnel.nextTryAt) parts.push(`Next try: ${formatDateTime(miniApp.tunnel.nextTryAt)}.`);
      if (miniApp.tunnel.lastError) parts.push(`Last problem: ${miniApp.tunnel.lastError}`);
      return parts.join(" ");
    }
    if (ownServer) return `Not connected to your server. ${miniApp.tunnel.lastError ?? ""}`.trim();
    return miniApp.tunnel.lastError ? `Tunnel error: ${miniApp.tunnel.lastError}` : "Tunnel error: could not start the tunnel.";
  })();

  const miniAppAccessText = (() => {
    if (!miniApp) return null;
    if (miniApp.access.who === "allowed-users") {
      return `Who can open it: ${miniApp.access.count} allowed ${miniApp.access.count === 1 ? "person" : "people"}.`;
    }
    if (miniApp.access.who === "private-chat") {
      return `Who can open it: your private chat with the bot (${miniApp.access.count} ${miniApp.access.count === 1 ? "person" : "people"}).`;
    }
    return null;
  })();

  const miniAppButtonText = (() => {
    if (!miniApp) return null;
    if (miniApp.button.state === "off") return "Bot menu button: off.";
    if (miniApp.button.state === "set") return "Bot menu button: ready in Telegram.";
    if (miniApp.button.state === "partly") {
      return miniApp.button.error
        ? `Bot menu button: set for some users only (${miniApp.button.error}).`
        : "Bot menu button: set for some users only.";
    }
    return null;
  })();

  const grid = { display: "grid", gridTemplateColumns: isMobile ? "1fr" : "repeat(2, minmax(0, 1fr))", gap: 20 } as const;

  return (
    <Flex vertical gap={16}>
      <div>
        <Typography.Title level={4} style={{ margin: 0 }}>
          Settings
        </Typography.Title>
        <Typography.Text type="secondary" style={{ fontSize: 13 }}>
          Saved in settings.json in your data folder. Changes apply right away, without a restart. A setting given as an environment variable wins and is shown read-only.
        </Typography.Text>
      </div>

      <Card title="Limits">
        <Flex vertical gap={20}>
          <div style={grid}>{limitKeys.map((key) => field(key))}</div>
          {groupFooter("limits")}
        </Flex>
      </Card>

      <Card title="Updates">
        <Flex vertical gap={20}>
          <div style={grid}>
            {field("A2A_UPDATE_CHECK")}
            {field("A2A_NPM_REGISTRY")}
            {field("A2A_PLUGIN_MARKET")}
            {field("A2A_PLUGIN_MARKETS")}
            {field("A2A_NPM_BIN")}
          </div>
          {groupFooter("updates")}
        </Flex>
      </Card>

      <Card title="Set up Telegram and the mini app with an AI">
        <Flex vertical gap={12}>
          <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
            Copy a setup text and paste it into Claude Code, Codex or Antigravity. It explains every step and says what is already done here. It contains no tokens, ids or addresses.
          </Typography.Paragraph>
          <Flex gap={8} wrap>
            <Button
              type="primary"
              icon={<CopyOutlined />}
              loading={setupCopying}
              onClick={() => void handleCopySetupGuide()}
            >
              Copy setup text
            </Button>
            <Button
              loading={setupLoading}
              aria-expanded={showSetupText}
              onClick={() => void handleToggleSetupText()}
            >
              {showSetupText ? "Hide text" : "Show text"}
            </Button>
          </Flex>
          {showSetupText && setupText !== null && (
            <Input.TextArea
              readOnly
              value={setupText}
              aria-label="Setup text for an AI"
              autoSize={{ minRows: 6, maxRows: 18 }}
              style={{
                maxHeight: 360,
                overflowY: "auto",
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere",
                fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                fontSize: 12,
                lineHeight: 1.5,
                width: "100%",
              }}
            />
          )}
        </Flex>
      </Card>

      <Card
        title="Telegram remote control"
        extra={<Badge status={status ? STATUS_BADGES[status.state] : "default"} text={isMobile ? undefined : statusText} />}
      >
        <Flex vertical gap={20}>
          {isMobile && <Badge status={status ? STATUS_BADGES[status.state] : "default"} text={statusText} />}
          {status && (status.state === "error" || status.state === "retrying") && status.lastError && (
            <Alert type={status.state === "error" ? "error" : "warning"} showIcon message={status.lastError} />
          )}
          <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
            Check on your agents, start work and answer your team leader from your phone. The bot only listens to the one chat you pick, and a2a-panel asks Telegram for new messages itself, so no port is opened on your computer.
          </Typography.Paragraph>

          <Flex vertical gap={10}>
            <StepTitle index={1}>Create a bot</StepTitle>
            <Typography.Text>
              In Telegram, open <Typography.Link href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather</Typography.Link>, send <Typography.Text code>/newbot</Typography.Text>, choose a name and a username that ends in <Typography.Text code>bot</Typography.Text>. BotFather answers with a token. Paste it here. Keep it secret: anyone with the token controls the bot.
            </Typography.Text>
            {field("A2A_TELEGRAM_BOT_TOKEN")}
          </Flex>

          <Flex vertical gap={10}>
            <StepTitle index={2}>Find your chat</StepTitle>
            <Typography.Text>
              Open your new bot in Telegram and press Start (or send it any message). For a group, add the bot to the group and send a message there. Then press Find my chat.
            </Typography.Text>
            <Flex gap={8} wrap>
              <Button icon={<SearchOutlined />} onClick={findChats} loading={finding} disabled={!hasToken || status?.state === "listening"}>
                Find my chat
              </Button>
              {status?.state === "listening" && (
                <Typography.Text type="secondary" style={{ alignSelf: "center" }}>
                  Already connected. Turn Telegram off and save to look for another chat.
                </Typography.Text>
              )}
            </Flex>
            {chats && chats.length > 0 && (
              <Flex vertical gap={8}>
                {chats.map((chat) => (
                  <Card key={chat.id} size="small">
                    <Flex justify="space-between" align={isMobile ? "stretch" : "center"} vertical={isMobile} gap={8}>
                      <div>
                        <Typography.Text strong>{chat.title || "Chat"}</Typography.Text>{" "}
                        <Tag style={{ marginInlineStart: 4 }}>{chat.type}</Tag>
                        <div>
                          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                            Chat id {chat.id}
                            {chat.users.length ? ` · from ${chat.users.map((user) => `${user.name || "user"} (${user.id})`).join(", ")}` : ""}
                          </Typography.Text>
                        </div>
                      </div>
                      <Button type={typedChat === chat.id ? "primary" : "default"} onClick={() => pickChat(chat)}>
                        {typedChat === chat.id ? "Selected" : "Use this chat"}
                      </Button>
                    </Flex>
                  </Card>
                ))}
              </Flex>
            )}
            {field("A2A_TELEGRAM_CHAT_ID")}
          </Flex>

          <Flex vertical gap={10}>
            <StepTitle index={3}>Choose who may control it</StepTitle>
            <div style={grid}>
              {field("A2A_TELEGRAM_ALLOWED_USER_IDS")}
              {field("A2A_TELEGRAM_ALLOW_RUN")}
              {field("A2A_TELEGRAM_WORKSPACE")}
            </div>
          </Flex>

          <Flex vertical gap={10}>
            <StepTitle index={4}>Turn it on</StepTitle>
            <div style={grid}>
              {field("A2A_TELEGRAM_ENABLED")}
              {field("A2A_TELEGRAM_NOTIFY_TASKS")}
              {field("A2A_TELEGRAM_NOTIFY_RUNS")}
              {field("A2A_TELEGRAM_NOTIFY_SESSIONS")}
            </div>
          </Flex>

          <Flex vertical gap={12}>
            <StepTitle index={5}>Control terminal sessions</StepTitle>
            {remoteLockError && <Alert type="error" showIcon title={remoteLockError} />}
            <div style={grid}>
              <Flex vertical gap={10}>
                {field(
                  "A2A_TELEGRAM_TERMINALS",
                  !remoteLock?.configured ? (
                    <Button icon={<KeyOutlined />} onClick={() => setLockModalOpen(true)}>
                      Set up unlock code
                    </Button>
                  ) : undefined,
                  !remoteLock?.configured,
                )}
                <Alert
                  type="warning"
                  showIcon
                  title="Whoever has your Telegram account and your unlock code can run any command on this computer and on your saved SSH computers. Terminal text passes through Telegram's servers and is not end-to-end encrypted."
                />
              </Flex>
              {field("A2A_TELEGRAM_UNLOCK_MINUTES")}
            </div>

            {remoteLock?.configured && (
              <Card size="small">
                <Flex vertical gap={12}>
                  <Flex justify="space-between" align={isMobile ? "flex-start" : "center"} vertical={isMobile} gap={8}>
                    <Flex align="center" gap={8} wrap>
                      <Typography.Text strong>Unlock code is set up</Typography.Text>
                      <Tag color={remoteLock.unlocked ? "warning" : "success"} style={{ marginInlineEnd: 0 }}>
                        {remoteLock.unlocked ? "Open" : "Locked"}
                      </Tag>
                      <Typography.Text type="secondary">
                        {remoteLock.unlocked ? "Terminals are open now." : "Terminals are locked now."}
                      </Typography.Text>
                    </Flex>
                    <Flex gap={8} wrap>
                      <Button
                        size="small"
                        icon={<LockOutlined />}
                        loading={lockActionBusy === "lock"}
                        onClick={() => void handleLockNow()}
                      >
                        Lock now
                      </Button>
                      <Button
                        size="small"
                        icon={<KeyOutlined />}
                        disabled={lockActionBusy !== null}
                        onClick={() => setLockModalOpen(true)}
                      >
                        Replace code
                      </Button>
                      <Popconfirm
                        title="Remove unlock code?"
                        description="Telegram can then no longer control terminals until you set up a new unlock code."
                        okText="Remove code"
                        cancelText="Cancel"
                        okButtonProps={{ danger: true }}
                        onConfirm={() => void handleRemoveLock()}
                      >
                        <Button
                          size="small"
                          danger
                          aria-label="Remove unlock code"
                          icon={<DeleteOutlined />}
                          loading={lockActionBusy === "delete"}
                        >
                          Remove code
                        </Button>
                      </Popconfirm>
                    </Flex>
                  </Flex>
                  {remoteLock.blockedUntil && (
                    <Alert
                      type="warning"
                      showIcon
                      title="Unlocking is temporarily blocked."
                      description={`Too many wrong codes were entered. Unlocking is blocked until ${formatDateTime(remoteLock.blockedUntil)}.`}
                    />
                  )}
                </Flex>
              </Card>
            )}
          </Flex>

          <Flex justify="space-between" align={isMobile ? "stretch" : "center"} vertical={isMobile} gap={8}>
            <Button icon={<SendOutlined />} onClick={sendTest} loading={testing} disabled={!hasToken}>
              Send test message
            </Button>
            {groupFooter("telegram")}
          </Flex>

          <Alert
            type="info"
            showIcon
            message="Let your team leader listen"
            description={
              <Flex vertical gap={6}>
                <span>
                  Claude Code (after <Typography.Text code>a2a-panel init</Typography.Text>) and any other MCP client that runs <Typography.Text code>a2a-panel mcp</Typography.Text>, Antigravity included, get three tools:
                  <Typography.Text code>a2a_notify_user</Typography.Text> sends you a message, with answer buttons if it asks a question,{" "}
                  <Typography.Text code>a2a_wait_for_user</Typography.Text> waits for your reply, a <Typography.Text code>/do</Typography.Text> message or a button tap, and{" "}
                  <Typography.Text code>a2a_request_approval</Typography.Text> asks you to approve one risky step.
                </span>
                <span>
                  Tell your leader, for example: "When you finish a step or need a decision, message me with a2a_notify_user and wait for my answer with a2a_wait_for_user."
                </span>
                {status && (
                  <Typography.Text type="secondary">
                    Inbox: {status.inbox} waiting{status.waiting ? " · a leader is listening now" : ""}
                  </Typography.Text>
                )}
              </Flex>
            }
          />
        </Flex>
      </Card>

      <Card title="Telegram mini app">
        <Flex vertical gap={20}>
          <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
            A control page inside Telegram, reached through a Cloudflare tunnel or your own server, with no open port on your computer. Only the people allowed to use your bot can open it, and everything sensitive waits for approval.
          </Typography.Paragraph>

          {telegramNeedsSetup && (
            <Alert
              type="warning"
              showIcon
              title="Connect Telegram remote control first"
              description="Turn on Telegram remote control above and connect your bot. The mini app needs the Telegram bot before it can open."
            />
          )}

          <Flex vertical gap={12}>
            {field("A2A_MINIAPP_ENABLED")}

            <Card size="small">
              <Flex vertical gap={10}>
                <Flex justify="space-between" align={isMobile ? "flex-start" : "center"} vertical={isMobile} gap={8}>
                  <Flex align="baseline" gap={8} style={{ minWidth: 0 }}>
                    <Badge status={miniApp ? TUNNEL_STATUS_BADGES[miniApp.tunnel.state] : "default"} />
                    <Typography.Text style={{ wordBreak: "break-word", overflowWrap: "anywhere" }}>
                      {miniAppStatusLine}
                    </Typography.Text>
                  </Flex>
                  <Button
                    size="small"
                    icon={<ReloadOutlined />}
                    loading={reconnectingMiniApp}
                    disabled={!miniApp || (!miniApp.enabled && miniApp.tunnel.state === "off")}
                    onClick={() => void handleReconnectMiniApp()}
                  >
                    Reconnect
                  </Button>
                </Flex>

                {miniApp?.tunnel.state === "online" && miniApp.tunnel.url && (
                  <Flex align="center" gap={8} wrap>
                    <Typography.Text code style={{ wordBreak: "break-all", overflowWrap: "anywhere" }}>
                      {miniApp.tunnel.url}
                    </Typography.Text>
                    <Button
                      size="small"
                      icon={<CopyOutlined />}
                      onClick={() => void handleCopyMiniAppUrl(miniApp.tunnel.url!)}
                    >
                      Copy address
                    </Button>
                  </Flex>
                )}

                {miniApp?.tunnel.state === "missing" && (
                  <Flex vertical gap={6}>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      Install cloudflared on this computer, then click Reconnect:
                    </Typography.Text>
                    <Flex vertical gap={4}>
                      <Typography.Text style={{ fontSize: 13 }}>
                        macOS: <Typography.Text code copyable>brew install cloudflared</Typography.Text>
                      </Typography.Text>
                      <Typography.Text style={{ fontSize: 13 }}>
                        Windows: <Typography.Text code copyable>winget install Cloudflare.cloudflared</Typography.Text>
                      </Typography.Text>
                      <Typography.Text style={{ fontSize: 13 }}>
                        Linux:{" "}
                        <Typography.Link href={CLOUDFLARED_LINUX_URL} target="_blank" rel="noreferrer">
                          {CLOUDFLARED_LINUX_URL}
                        </Typography.Link>
                      </Typography.Text>
                    </Flex>
                  </Flex>
                )}

                {miniApp?.gateway.error && (
                  <Alert type="error" showIcon title="Mini app gateway error" description={miniApp.gateway.error} />
                )}

                {miniApp?.access.who === "nobody" && (
                  <Alert
                    type="warning"
                    showIcon
                    title="Nobody can open the mini app"
                    description={miniApp.access.reason || "Allow at least one user in Telegram settings."}
                  />
                )}

                {miniAppAccessText && (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {miniAppAccessText}
                  </Typography.Text>
                )}

                {miniApp?.button.state === "failed" ? (
                  <Alert
                    type="warning"
                    showIcon
                    title="Bot menu button could not be set"
                    description={miniApp.button.error || undefined}
                  />
                ) : (
                  miniAppButtonText && (
                    <Typography.Text type="secondary" style={{ fontSize: 12, wordBreak: "break-word" }}>
                      {miniAppButtonText}
                    </Typography.Text>
                  )
                )}
              </Flex>
            </Card>
          </Flex>

          <Flex vertical gap={12}>
            <Typography.Text strong>How your phone reaches this computer</Typography.Text>
            <Radio.Group
              value={tunnelMode}
              disabled={tunnelModeLocked}
              onChange={(event) => handleTunnelModeChange(event.target.value as TunnelAddressMode)}
            >
              <Flex vertical gap={10}>
                <Radio value="temporary">
                  <Flex vertical gap={2}>
                    <Typography.Text strong>Temporary address</Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      Free, changes at each start, fine for trying.
                    </Typography.Text>
                  </Flex>
                </Radio>
                <Radio value="own">
                  <Flex vertical gap={2}>
                    <Typography.Text strong>Your own address</Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      Keep the same hostname every time using your own Cloudflare tunnel.
                    </Typography.Text>
                  </Flex>
                </Radio>
                <Radio value="relay">
                  <Flex vertical gap={2}>
                    <Typography.Text strong>Your own server</Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      Without Cloudflare: a small server of yours with Docker passes everything on.
                    </Typography.Text>
                  </Flex>
                </Radio>
              </Flex>
            </Radio.Group>

            {tunnelMode === "own" && (
              <Card size="small">
                <Flex vertical gap={14}>
                  <ol style={{ margin: 0, paddingInlineStart: 20 }}>
                    <li>
                      <Typography.Text>
                        Create a tunnel in the Cloudflare dashboard under <Typography.Text strong>Networks &gt; Tunnels</Typography.Text>.
                      </Typography.Text>
                    </li>
                    <li>
                      <Typography.Text>
                        Add a public hostname whose service is{" "}
                        <Typography.Text code>{`http://localhost:${miniAppPort}`}</Typography.Text>.
                      </Typography.Text>
                    </li>
                    <li>
                      <Typography.Text>
                        Copy the token (the long text after <Typography.Text code>--token</Typography.Text>).
                      </Typography.Text>
                    </li>
                  </ol>
                  <div style={grid}>
                    {field("A2A_TUNNEL_HOSTNAME")}
                    {field("A2A_TUNNEL_TOKEN")}
                  </div>
                  {ownAddressIncomplete && (
                    <Alert
                      type="warning"
                      showIcon
                      title="Enter both your hostname and tunnel token to use your own address."
                    />
                  )}
                </Flex>
              </Card>
            )}

            {tunnelMode === "relay" && (
              <OwnServerSetup
                host={relayHostTyped}
                newKey={relayKeyTyped || (relayKeyEntry?.isSet ? justSavedRelayKey : "")}
                keySaved={Boolean(relayKeyEntry?.isSet)}
                keyLocked={relayKeyEntry?.source === "env"}
                onCreateKey={(key) => change("A2A_RELAY_KEY", key)}
                fields={
                  <div style={grid}>
                    {field("A2A_RELAY_HOST")}
                    {field("A2A_RELAY_KEY")}
                  </div>
                }
                incomplete={ownServerIncomplete}
              />
            )}
          </Flex>

          {field("A2A_APPROVAL_MINUTES")}

          <Collapse
            ghost
            size="small"
            defaultActiveKey={[]}
            items={[
              {
                key: "advanced",
                label: "Advanced",
                children: (
                  <div style={grid}>
                    {field("A2A_MINIAPP_PORT")}
                    {field("A2A_CLOUDFLARED_BIN")}
                  </div>
                ),
              },
            ]}
          />

          {groupFooter("miniapp", ownAddressIncomplete || ownServerIncomplete)}
        </Flex>
      </Card>

      {lockModalOpen && (
        <RemoteLockModal
          open={lockModalOpen}
          replacing={Boolean(remoteLock?.configured)}
          onClose={() => setLockModalOpen(false)}
          onConfirmed={() => {
            setLockModalOpen(false);
            void loadRemoteLock();
          }}
        />
      )}
    </Flex>
  );
}
