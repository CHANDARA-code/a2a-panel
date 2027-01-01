import type { SessionAutonomy, SessionEffort } from "./agentModes";
import type { AccountBudget, AccountLimits, BudgetUsed } from "./limits";

export type { AccountBudget, AccountLimits, BudgetUsed, WindowLimit } from "./limits";

export type TaskStatus = "running" | "completed" | "failed" | "cancelled" | "stale";

export interface Task {
  id: string;
  role: string;
  workspace: string;
  startedAt: string;
  finishedAt: string | null;
  updatedAt: string;
  durationMs: number | null;
  status: TaskStatus;
  exitCode: string | null;
  sizeBytes: number;
  cancellable: boolean;
  cancelRequested: boolean;
  error: string | null;
  preset?: string | null;
  preferences?: string[];
  promptPreview?: string;
  prompt?: string;
  account?: string | null;
  provider?: string | null;
}

export interface RemovedTasks {
  removed: string[];
  running: string[];
  missing: string[];
}

export interface Role {
  id: string;
  name: string;
  description: string;
  tags: string[];
}

export interface RolesResponse {
  roles: Role[];
  modes: string[];
  efforts: string[];
}

export interface Health {
  status: string;
  uptimeSeconds: number;
  running: number;
  pid: number;
}

export interface DispatchInput {
  role: string;
  workspace: string;
  prompt: string;
  mode: string;
  effort: string;
  preset?: string | null;
  account?: string;
}

export interface PresetFileSummary {
  name: string;
  roles: string[] | null;
}

export interface PresetSummary {
  id: string;
  title: string;
  description: string;
  isDefault: boolean;
  files: PresetFileSummary[];
}

export interface PresetFile {
  name: string;
  content: string;
}

export interface Preset extends Omit<PresetSummary, "files"> {
  files: (PresetFile & { roles: string[] | null })[];
}

export interface PresetsResponse {
  presets: PresetSummary[];
  templates: Omit<PresetSummary, "isDefault">[];
  defaultPreset: string | null;
}

export interface CreatePresetInput {
  id: string;
  title?: string;
  template?: string;
  from?: string;
}

export interface PromptPreview {
  prompt: string;
  preset: string | null;
  files: { name: string; source: "preset" | "workspace" }[];
}

export type ProviderId = "agy" | "claude" | "codex";

export type AccountState = "signed-in" | "signed-out" | "unknown" | "error";

export type AccountAttention = "ending" | "ended";

export interface AccountYearToken {
  savedAt: string;
  endsAt: string;
  last4: string;
}

export interface AccountStatus {
  state: AccountState;
  detail: string;
  email: string | null;
  plan: string | null;
  checkedAt: string | null;
  warning: string | null;
  endsAt?: string | null;
}

export interface AccountUsage {
  tasks: number;
  total_tokens: number;
}

export interface AccountUsageEntry {
  id: string;
  sharesSignInWith?: string | null;
  provider: ProviderId;
  label: string;
  system: boolean;
  identity?: AccountIdentity | null;
  avatarUrl?: string | null;
  totals: {
    tasks: number;
    input_tokens: number;
    output_tokens: number;
    thinking_tokens: number;
    cache_read_tokens: number;
    total_tokens: number;
    cost_usd: number;
  };
  today: {
    tasks: number;
    total_tokens: number;
  };
  last7d: {
    tasks: number;
    total_tokens: number;
  };
  byDay: {
    date: string;
    tasks: number;
    total_tokens: number;
  }[];
  byRole: {
    role: string;
    tasks: number;
    total_tokens: number;
  }[];
  byModel: {
    model: string;
    tasks: number;
    total_tokens: number;
    cost_usd: number;
  }[];
  lastUsedAt: string | null;
  limits: AccountLimits | null;
  budget: AccountBudget | null;
  budgetUsed: BudgetUsed | null;
}

export interface AccountUsageReport {
  days: number;
  from: string;
  to: string;
  generatedAt: string;
  totals: {
    tasks: number;
    total_tokens: number;
    cost_usd: number;
  };
  accounts: AccountUsageEntry[];
}

export interface Account {
  id: string;
  provider: ProviderId;
  label: string;
  system: boolean;
  model: string | null;
  createdAt: string | null;
  signedInHere: boolean;
  status: AccountStatus;
  usage: AccountUsage;
  budget?: AccountBudget | null;
  budgetUsed?: BudgetUsed | null;
  limits?: AccountLimits | null;
  avatarUrl?: string | null;
  identity?: AccountIdentity | null;
  apiKey?: AccountApiKey | null;
  sharesSignInWith?: string | null;
  attention?: AccountAttention | null;
  yearToken?: AccountYearToken | null;
}

export interface AccountApiKey {
  service: string;
  serviceName: string;
  baseUrl: string | null;
  fastModel: string | null;
  last4: string;
}

export interface ApiService {
  id: string;
  name: string;
  category?: "cloud" | "gateway";
  engine: "claude" | "codex";
  region: string;
  baseUrl: string | null;
  baseUrlHelp: string | null;
  baseUrlRequired: boolean;
  keyHint: string;
  keyOptional?: boolean;
  defaultKey?: string | null;
  keyPage: string | null;
  docs: string;
  models: { main: string; fast: string };
  needsModel: boolean;
  checksKey: boolean;
  probeSupported?: boolean;
}

export interface GatewayProbeResult {
  reachable: boolean;
  state: AccountState;
  detail: string;
  url: string | null;
  latencyMs: number | null;
  models: AccountModel[];
}

export interface ApiKeyInput {
  service: string;
  key?: string;
  baseUrl?: string | null;
  fastModel?: string | null;
}

export interface AccountIdentity {
  name: string | null;
  email: string | null;
  plan: string | null;
  source: "codex-token" | "google" | "claude-status";
  fetchedAt: string;
}

const AUTO_LABEL = /^(Antigravity|Claude|Claude Code|Codex) account \d+$/;

type NamedAccount = Pick<Account, "id" | "label"> & {
  system?: boolean;
  identity?: AccountIdentity | null;
  status?: { email?: string | null } | null;
};

export function accountDisplayName(account: NamedAccount): string {
  const custom = !account.system && account.label && account.label !== account.id && !AUTO_LABEL.test(account.label);
  if (custom) return account.label;
  return account.identity?.name || account.identity?.email || account.status?.email || account.label || account.id;
}

export function accountEmail(account: Account): string | null {
  return account.identity?.email || account.status?.email || null;
}

export type LoginMethod = "browser" | "device" | "terminal";

export interface Provider {
  id: ProviderId;
  name: string;
  installed: boolean;
  bin: string;
  loginMethods: LoginMethod[];
  canLogout: boolean;
  iconUrl?: string | null;
}

export type LoginState = "starting" | "waiting" | "succeeded" | "failed" | "cancelled";

export interface LoginSession {
  id: string;
  accountId: string;
  method: LoginMethod;
  state: LoginState;
  url: string | null;
  code: string | null;
  needsCode: boolean;
  verifying?: boolean;
  command: string;
  terminalOpened: boolean;
  output: string;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface TeamLeader {
  account: string;
  model: string | null;
  effort: string;
  instructions: string;
}

export interface TeamMember {
  account: string;
  roles: string[];
  notes: string;
}

export interface Team {
  id: string;
  name: string;
  description: string;
  leader: TeamLeader;
  members: TeamMember[];
  preset: string | null;
  workspace: string | null;
  maxParallel: number;
  review: boolean;
  createdAt: string;
  updatedAt: string;
}

export type TeamRunMode = "plan" | "accept-edits";

export type TeamRunStatus =
  | "planning"
  | "planned"
  | "running"
  | "reviewing"
  | "completed"
  | "failed"
  | "cancelled"
  | "stale";

export type TeamRunTaskStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "skipped"
  | "cancelled";

export type TeamRunTaskAttemptReason = "connection" | "limit" | "check";

export interface TeamRunTaskAttempt {
  taskId: string | null;
  account: string;
  error: string | null;
  reason: TeamRunTaskAttemptReason | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface TeamRunTask {
  id: string;
  title: string;
  assignee: string;
  role: string;
  prompt: string;
  acceptance_criteria: string[];
  verification_command: string | null;
  depends_on: string[];
  status: TeamRunTaskStatus;
  taskId: string | null;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  tries?: number;
  attempts?: TeamRunTaskAttempt[];
  notBefore?: string | null;
  round?: number;
}

export interface TeamRunReview {
  taskId: string | null;
  status: string;
  output: string;
  verdict?: string | null;
  round?: number;
}

export interface TeamRun {
  id: string;
  teamId: string;
  teamName: string;
  goal: string;
  workspace: string;
  mode: TeamRunMode;
  status: TeamRunStatus;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  leader: {
    account: string;
    taskId: string | null;
  } | null;
  summary: string | null;
  tasks: TeamRunTask[];
  review: TeamRunReview | null;
  reviews?: TeamRunReview[];
  reviewVerdict?: string | null;
  usage: {
    total_tokens: number;
  };
}

export type ApprovalKind =
  | "start-task"
  | "start-team"
  | "build-plan"
  | "cancel-task"
  | "cancel-run"
  | "session-send"
  | "agent-question"
  | "config-change";

export type ApprovalState =
  | "pending"
  | "executing"
  | "done"
  | "failed"
  | "rejected"
  | "expired"
  | "withdrawn";

export type ApprovalRisk = "normal" | "high";

export type ApprovalSource = "mini-app" | "panel" | "telegram" | "agent" | "team";

export type ApprovalDecision = "approve" | "reject";

export interface ApprovalFact {
  label: string;
  value: string;
}

export interface Approval {
  id: string;
  kind: ApprovalKind;
  state: ApprovalState;
  risk: ApprovalRisk;
  title: string;
  facts: ApprovalFact[];
  details: string | null;
  source: ApprovalSource;
  requestedBy: string;
  createdAt: string;
  expiresAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  result: { taskId?: string; runId?: string } | null;
  error: string | null;
  fingerprint: string;
}

export interface ApprovalsResponse {
  pending: Approval[];
  history: Approval[];
}

export type PluginRead = "tasks" | "titles" | "sessions" | "approvals" | "accounts";

export interface Plugin {
  id: string;
  name: string;
  version: string;
  summary: string;
  author: string;
  license: string;
  homepage: string | null;
  reads: PluginRead[];
  services?: string[];
  accent: string | null;
  art: string | null;
  bytes: number;
  sha256: string;
  source?: "market" | "local";
  market?: string | null;
  marketLabel?: string | null;
  installedAt?: string;
}

export interface MarketPlugin extends Plugin {
  installedVersion: string | null;
  updateAvailable: boolean;
}

export interface PluginsMarket {
  url: string;
  state: "ok" | "error" | "loading";
  error: string | null;
  fetchedAt: string | null;
  ignored?: number;
  plugins: MarketPlugin[];
}

export interface AddedMarket extends PluginsMarket {
  label: string;
  skipped: string[];
}

export interface PluginsResponse {
  installed: Plugin[];
  market: PluginsMarket;
  markets?: AddedMarket[];
}

export type MiniAppTunnelState = "off" | "missing" | "starting" | "online" | "reconnecting" | "error";

export interface MiniAppStatus {
  enabled: boolean;
  gateway: { listening: boolean; port: number; error: string | null };
  tunnel: {
    state: MiniAppTunnelState;
    mode: "temporary" | "own" | "relay";
    url: string | null;
    since: string | null;
    restarts: number;
    lastError: string | null;
    nextTryAt: string | null;
    version: string | null;
  };
  access: { who: "allowed-users" | "private-chat" | "nobody"; count: number; reason: string | null };
  button: { state: "off" | "set" | "partly" | "failed"; error: string | null };
}

export class ApiError extends Error {
  status: number;
  code?: string;
  approval?: Approval;

  constructor(message: string, status: number, options?: { code?: string; approval?: Approval }) {
    super(message);
    this.status = status;
    this.code = options?.code;
    this.approval = options?.approval;
  }
}

function readToken(): string {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="a2a-token"]')?.content ?? "";
  if (meta && meta !== "__A2A_TOKEN__") return meta;
  return import.meta.env.VITE_A2A_TOKEN ?? "";
}

async function request<T>(path: string, init: RequestInit = {}, parse: "json" | "text" = "json", alwaysAuth = false): Promise<T> {
  const headers = new Headers(init.headers);
  if (alwaysAuth || (init.method && init.method !== "GET")) {
    headers.set("X-A2A-Token", readToken());
    if (init.body) headers.set("Content-Type", "application/json");
  }
  let response: Response;
  try {
    response = await fetch(path, { ...init, headers, cache: "no-store" });
  } catch {
    throw new ApiError("Server unreachable", 0);
  }
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    let code: string | undefined;
    let approval: Approval | undefined;
    try {
      const body = await response.json();
      if (body?.error) message = String(body.error);
      if (typeof body?.code === "string") code = body.code;
      if (body?.approval && typeof body.approval === "object") approval = body.approval as Approval;
    } catch {}
    throw new ApiError(message, response.status, { code, approval });
  }
  return (parse === "text" ? response.text() : response.json()) as Promise<T>;
}

export type UpdateStateName = "idle" | "installing" | "restarting" | "installed" | "failed";

export interface VersionInfo {
  name: string;
  current: string;
  latest: string | null;
  updateAvailable: boolean;
  checksEnabled: boolean;
  checkedAt: string | null;
  error: string | null;
  install: "npm-global" | "homebrew" | "desktop" | "source" | "docker" | "other" | null;
  canUpdate: boolean;
  command: string | null;
  downloadUrl?: string | null;
  notesUrl: string | null;
  restart: "service" | "pid-file" | "manual";
  update: {
    state: UpdateStateName;
    version: string | null;
    output: string;
    error: string | null;
    startedAt: string | null;
    finishedAt: string | null;
  };
}

export interface AccountModel {
  id: string;
  name: string;
  description?: string;
}

export interface AccountModels {
  account: string;
  provider: ProviderId;
  models: AccountModel[];
  source: string;
  fetchedAt: string;
  error: string | null;
}

export type SettingSource = "env" | "file" | "default";
export type SettingValue = number | boolean | string;

export interface SettingEntry {
  key: string;
  group: "limits" | "updates" | "telegram" | "miniapp";
  type: "int" | "bool" | "url" | "path" | "secret" | "chat" | "idlist" | "host" | "markets";
  label: string;
  help: string;
  unit: string | null;
  min?: number;
  max?: number;
  default: SettingValue;
  value: SettingValue;
  isSet?: boolean;
  source: SettingSource;
}

export type TelegramState = "off" | "incomplete" | "starting" | "listening" | "retrying" | "error";

export interface TelegramStatus {
  state: TelegramState;
  bot: string | null;
  lastError: string | null;
  since: string | null;
  ignored: number;
  inbox: number;
  waiting: number;
}

export interface TelegramChat {
  id: string;
  type: string;
  title: string;
  users: { id: string; name: string }[];
}

export interface LogChunk {
  text: string;
  next: number;
  reset: boolean;
}

export interface TeamTemplate {
  id: string;
  title: string;
  description: string;
  leader: { provider: ProviderId; effort: string; instructions: string };
  members: { provider: ProviderId; roles: string[]; notes: string }[];
  maxParallel: number;
  review: boolean;
}

export interface TeamDraft {
  id: string;
  name: string;
  description: string;
  leader: { account: string; model: string | null; effort: string; instructions: string };
  members: TeamMember[];
  maxParallel: number;
  review: boolean;
  template: string;
}

export type SessionKind = "shell" | "claude" | "codex" | "agy";

export type SessionState = "starting" | "working" | "blocked" | "idle" | "done" | "error" | "stopped";

export interface Session {
  id: string;
  name: string;
  kind: SessionKind;
  account: string | null;
  workspace: string;
  host: string | null;
  goal: string;
  autonomy: SessionAutonomy;
  effort?: SessionEffort | null;
  model: string | null;
  state: SessionState;
  estimated: boolean;
  message: string;
  lastAnswer: string;
  allowAgentInput: boolean;
  queued: number;
  exitCode: number | null;
  cols: number;
  rows: number;
  createdAt: string;
  startedAt: string | null;
  updatedAt: string;
  stoppedAt: string | null;
  resumable: boolean;
}

export interface SessionHost {
  label: string;
  target: string;
}

export interface RemoteLockStatus {
  configured: boolean;
  unlocked: boolean;
  blockedUntil: string | null;
}

export interface RemoteLockSetup {
  secret: string;
  url: string;
}

export interface SessionNote {
  id: string;
  at: string;
  from: string;
  text: string;
}

export interface SessionsResponse {
  supported: boolean;
  reason: string | null;
  sessions: Session[];
  hosts: SessionHost[];
}

export interface CreateSessionInput {
  name: string;
  kind: SessionKind;
  account?: string | null;
  workspace: string;
  host?: string | null;
  goal?: string;
  autonomy?: SessionAutonomy;
  effort?: SessionEffort;
  model?: string | null;
  prompt?: string;
}

export interface UpdateSessionInput {
  name?: string;
  goal?: string;
  allowAgentInput?: boolean;
}

export type SessionStreamEvent =
  | { type: "snapshot"; data: string; cols: number; rows: number }
  | { type: "data"; data: string }
  | { type: "resize"; cols: number; rows: number }
  | { type: "end" };

export type SessionStreamStatus = "connecting" | "connected" | "reconnecting" | "ended" | "error";

export interface SessionStreamOptions {
  signal: AbortSignal;
  onEvent: (event: SessionStreamEvent) => void;
  onStatusChange?: (status: SessionStreamStatus, error?: string) => void;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
}

function parseSessionStreamEvent(eventName: string, dataText: string): SessionStreamEvent | null {
  const kind = eventName || "message";
  if (kind === "end") return { type: "end" };
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(dataText) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (kind === "snapshot") {
    return {
      type: "snapshot",
      data: typeof parsed.data === "string" ? parsed.data : "",
      cols: typeof parsed.cols === "number" ? parsed.cols : 0,
      rows: typeof parsed.rows === "number" ? parsed.rows : 0,
    };
  }
  if (kind === "data") {
    return {
      type: "data",
      data: typeof parsed.data === "string" ? parsed.data : "",
    };
  }
  if (kind === "resize") {
    return {
      type: "resize",
      cols: typeof parsed.cols === "number" ? parsed.cols : 0,
      rows: typeof parsed.rows === "number" ? parsed.rows : 0,
    };
  }
  return null;
}

function waitWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function streamSession(id: string, options: SessionStreamOptions): Promise<void> {
  const { signal, onEvent, onStatusChange, initialBackoffMs = 500, maxBackoffMs = 15000 } = options;
  const path = `/api/sessions/${encodeURIComponent(id)}/stream`;
  let attempt = 0;

  while (!signal.aborted) {
    onStatusChange?.(attempt === 0 ? "connecting" : "reconnecting");
    let response: Response;
    try {
      response = await fetch(path, {
        method: "GET",
        headers: {
          "X-A2A-Token": readToken(),
          Accept: "text/event-stream",
        },
        cache: "no-store",
        signal,
      });
    } catch {
      if (signal.aborted) return;
      const delay = Math.min(maxBackoffMs, initialBackoffMs * 2 ** Math.min(attempt, 5));
      attempt += 1;
      onStatusChange?.("reconnecting", "Server unreachable.");
      await waitWithSignal(delay, signal);
      continue;
    }

    if (!response.ok) {
      let message = `Request failed (${response.status})`;
      try {
        const body = await response.json();
        if (body?.error) message = String(body.error);
      } catch {}
      if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
        onStatusChange?.("error", message);
        return;
      }
      const delay = Math.min(maxBackoffMs, initialBackoffMs * 2 ** Math.min(attempt, 5));
      attempt += 1;
      onStatusChange?.("reconnecting", message);
      await waitWithSignal(delay, signal);
      continue;
    }

    const reader = response.body?.getReader();
    if (!reader) {
      const delay = Math.min(maxBackoffMs, initialBackoffMs * 2 ** Math.min(attempt, 5));
      attempt += 1;
      onStatusChange?.("reconnecting", "Stream body was empty.");
      await waitWithSignal(delay, signal);
      continue;
    }

    onStatusChange?.("connected");

    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let eventName = "";
    let dataLines: string[] = [];
    let ended = false;

    const dispatchEvent = () => {
      if (!eventName && dataLines.length === 0) return;
      const parsed = parseSessionStreamEvent(eventName, dataLines.join("\n"));
      eventName = "";
      dataLines = [];
      if (!parsed) return;
      attempt = 0;
      onEvent(parsed);
      if (parsed.type === "end") {
        ended = true;
      }
    };

    const processLine = (line: string) => {
      if (line === "") {
        dispatchEvent();
        return;
      }
      if (line.startsWith(":")) return;
      const colon = line.indexOf(":");
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") eventName = value;
      else if (field === "data") dataLines.push(value);
    };

    const consumeText = (text: string, flush: boolean) => {
      buffer += text;
      let start = 0;
      for (let i = 0; i < buffer.length; i += 1) {
        const ch = buffer[i];
        if (ch === "\n") {
          processLine(buffer.slice(start, i));
          start = i + 1;
        } else if (ch === "\r") {
          if (i + 1 < buffer.length) {
            processLine(buffer.slice(start, i));
            if (buffer[i + 1] === "\n") i += 1;
            start = i + 1;
          } else if (flush) {
            processLine(buffer.slice(start, i));
            start = i + 1;
          } else {
            break;
          }
        }
        if (ended) break;
      }
      buffer = buffer.slice(start);
      if (flush && !ended) {
        if (buffer.length > 0) {
          processLine(buffer);
          buffer = "";
        }
        dispatchEvent();
      }
    };

    const onAbort = () => {
      reader.cancel().catch(() => {});
    };
    signal.addEventListener("abort", onAbort, { once: true });

    try {
      while (!signal.aborted && !ended) {
        const { done, value } = await reader.read();
        if (done) {
          consumeText(decoder.decode(), true);
          break;
        }
        if (value) {
          consumeText(decoder.decode(value, { stream: true }), false);
        }
      }
    } catch {
      if (signal.aborted) return;
    } finally {
      signal.removeEventListener("abort", onAbort);
      reader.cancel().catch(() => {});
    }

    if (signal.aborted) return;
    if (ended) {
      onStatusChange?.("ended");
      return;
    }

    const delay = Math.min(maxBackoffMs, initialBackoffMs * 2 ** Math.min(attempt, 5));
    attempt += 1;
    onStatusChange?.("reconnecting", "Connection closed.");
    await waitWithSignal(delay, signal);
  }
}

export const api = {
  health: () => request<Health>("/api/health"),
  version: (refresh = false) => request<VersionInfo>(`/api/version${refresh ? "?refresh=1" : ""}`),
  startUpdate: () => request<VersionInfo>("/api/update", { method: "POST" }),
  roles: () => request<RolesResponse>("/api/roles"),
  workspaces: () => request<{ workspaces: string[] }>("/api/workspaces").then((r) => r.workspaces),
  tasks: () => request<{ tasks: Task[] }>("/api/tasks").then((r) => r.tasks),
  task: (id: string) => request<{ task: Task }>(`/api/tasks/${id}`).then((r) => r.task),
  log: (id: string) => request<string>(`/api/tasks/${id}/log`, {}, "text"),
  settings: () => request<{ settings: SettingEntry[] }>("/api/settings").then((r) => r.settings),
  saveSettings: (values: Record<string, SettingValue | null>) =>
    request<{ settings: SettingEntry[] }>("/api/settings", { method: "PUT", body: JSON.stringify({ values }) }).then((r) => r.settings),
  telegramStatus: () => request<{ status: TelegramStatus }>("/api/telegram/status").then((r) => r.status),
  telegramTest: (input: { token?: string; chatId?: string }) =>
    request<{ bot: string; sent: boolean }>("/api/telegram/test", { method: "POST", body: JSON.stringify(input) }),
  telegramDiscover: (token?: string) =>
    request<{ bot: string; chats: TelegramChat[] }>("/api/telegram/discover", { method: "POST", body: JSON.stringify({ token }) }),
  dispatch: (input: DispatchInput) =>
    request<{ taskId: string }>("/api/tasks", { method: "POST", body: JSON.stringify(input) }),
  removeTasks: (ids: string[]) => request<RemovedTasks>("/api/tasks", { method: "DELETE", body: JSON.stringify({ ids }) }),
  cancel: (id: string) => request<{ id: string; status: string }>(`/api/tasks/${id}/cancel`, { method: "POST" }),
  presets: () => request<PresetsResponse>("/api/presets"),
  preset: (id: string) => request<{ preset: Preset }>(`/api/presets/${id}`).then((r) => r.preset),
  createPreset: (input: CreatePresetInput) =>
    request<{ preset: Preset }>("/api/presets", { method: "POST", body: JSON.stringify(input) }).then((r) => r.preset),
  savePreset: (id: string, input: { title: string; description: string; files: PresetFile[] }) =>
    request<{ preset: Preset }>(`/api/presets/${id}`, { method: "PUT", body: JSON.stringify(input) }).then((r) => r.preset),
  deletePreset: (id: string) => request<{ deleted: string }>(`/api/presets/${id}`, { method: "DELETE" }),
  setDefaultPreset: (id: string, isDefault: boolean) =>
    request<{ defaultPreset: string | null }>(`/api/presets/${id}/default`, { method: isDefault ? "POST" : "DELETE" }),
  previewPrompt: (input: { role: string; workspace: string; prompt: string; preset: string | null }) =>
    request<PromptPreview>("/api/prompt-preview", { method: "POST", body: JSON.stringify(input) }),
  accounts: () => request<{ accounts: Account[]; providers: Provider[] }>("/api/accounts"),
  accountModels: (id: string, refresh = false) =>
    request<AccountModels>(`/api/accounts/${encodeURIComponent(id)}/models${refresh ? "?refresh=1" : ""}`),
  setAvatar: (id: string, image: string) =>
    request<{ account: Account }>(`/api/accounts/${id}/avatar`, { method: "PUT", body: JSON.stringify({ image }) }).then((r) => r.account),
  deleteAvatar: (id: string) =>
    request<{ account: Account }>(`/api/accounts/${id}/avatar`, { method: "DELETE" }).then((r) => r.account),
  setAccountAvatar: (id: string, image: string) =>
    request<{ account: Account }>(`/api/accounts/${id}/avatar`, { method: "PUT", body: JSON.stringify({ image }) }).then((r) => r.account),
  deleteAccountAvatar: (id: string) =>
    request<{ account: Account }>(`/api/accounts/${id}/avatar`, { method: "DELETE" }).then((r) => r.account),
  apiServices: () => request<{ services: ApiService[] }>("/api/api-services").then((r) => r.services),
  probeApiService: (input: { service: string; baseUrl?: string | null; key?: string }) =>
    request<GatewayProbeResult>("/api/api-services/probe", { method: "POST", body: JSON.stringify(input) }),
  setApiKey: (id: string, input: Omit<ApiKeyInput, "service"> & { model?: string | null }) =>
    request<{ account: Account }>(`/api/accounts/${id}/api-key`, { method: "PUT", body: JSON.stringify(input) }).then((r) => r.account),
  setYearToken: (id: string, token: string) =>
    request<{ account: Account }>(`/api/accounts/${encodeURIComponent(id)}/token`, { method: "PUT", body: JSON.stringify({ token }) }).then((r) => r.account),
  removeYearToken: (id: string) =>
    request<{ account: Account }>(`/api/accounts/${encodeURIComponent(id)}/token`, { method: "DELETE" }).then((r) => r.account),
  createAccount: (input: { id: string; provider?: ProviderId; label?: string; model?: string | null; apiKey?: ApiKeyInput }) =>
    request<{ account: Account }>("/api/accounts", { method: "POST", body: JSON.stringify(input) }).then((r) => r.account),
  updateAccount: (id: string, input: { label?: string; model?: string | null }) =>
    request<{ account: Account }>(`/api/accounts/${id}`, { method: "PUT", body: JSON.stringify(input) }).then((r) => r.account),
  duplicateAccount: (id: string, input: { count: number; model: string | null }) =>
    request<{ accounts: Account[] }>(`/api/accounts/${encodeURIComponent(id)}/duplicate`, { method: "POST", body: JSON.stringify(input) }).then((r) => r.accounts),
  deleteAccount: (id: string) => request<{ deleted: string }>(`/api/accounts/${id}`, { method: "DELETE" }),
  checkAccount: (id: string) =>
    request<{ account: Account }>(`/api/accounts/${id}/check`, { method: "POST" }).then((r) => r.account),
  loginAccount: (id: string, method: LoginMethod) =>
    request<{ login: LoginSession }>(`/api/accounts/${id}/login`, { method: "POST", body: JSON.stringify({ method }) }).then((r) => r.login),
  logoutAccount: (id: string) =>
    request<{ account: Account }>(`/api/accounts/${id}/logout`, { method: "POST" }).then((r) => r.account),
  getLoginSession: (loginId: string) =>
    request<{ login: LoginSession }>(`/api/accounts/logins/${loginId}`).then((r) => r.login),
  submitLoginCode: (loginId: string, code: string) =>
    request<{ login: LoginSession }>(`/api/accounts/logins/${loginId}/code`, { method: "POST", body: JSON.stringify({ code }) }).then((r) => r.login),
  cancelLoginSession: (loginId: string) =>
    request<{ login: LoginSession }>(`/api/accounts/logins/${loginId}/cancel`, { method: "POST" }).then((r) => r.login),
  usage: (days = 30) => request<AccountUsageReport>(`/api/usage/accounts?days=${days}`),
  setBudget: (id: string, budget: AccountBudget) =>
    request<{ account: Account }>(`/api/accounts/${id}/budget`, { method: "PUT", body: JSON.stringify(budget) }).then((r) => r.account),
  deleteBudget: (id: string) =>
    request<{ account: Account }>(`/api/accounts/${id}/budget`, { method: "DELETE" }).then((r) => r.account),
  setAccountBudget: (id: string, budget: AccountBudget) =>
    request<{ account: Account }>(`/api/accounts/${id}/budget`, { method: "PUT", body: JSON.stringify(budget) }).then((r) => r.account),
  deleteAccountBudget: (id: string) =>
    request<{ account: Account }>(`/api/accounts/${id}/budget`, { method: "DELETE" }).then((r) => r.account),
  teams: () => request<{ teams: Team[] }>("/api/teams").then((r) => r.teams),
  teamTemplates: () => request<{ templates: TeamTemplate[] }>("/api/team-templates").then((r) => r.templates),
  teamTemplateDraft: (id: string) => request<{ team: TeamDraft }>(`/api/team-templates/${encodeURIComponent(id)}/draft`).then((r) => r.team),
  team: (id: string) => request<{ team: Team }>(`/api/teams/${id}`).then((r) => r.team),
  createTeam: (input: Omit<Team, "createdAt" | "updatedAt">) =>
    request<{ team: Team }>("/api/teams", { method: "POST", body: JSON.stringify(input) }).then((r) => r.team),
  updateTeam: (id: string, input: Partial<Omit<Team, "id" | "createdAt" | "updatedAt">>) =>
    request<{ team: Team }>(`/api/teams/${id}`, { method: "PUT", body: JSON.stringify(input) }).then((r) => r.team),
  deleteTeam: (id: string) => request<{ deleted: string }>(`/api/teams/${id}`, { method: "DELETE" }),
  runTeam: (id: string, input: { goal: string; workspace: string; mode: TeamRunMode }) =>
    request<{ run: TeamRun }>(`/api/teams/${id}/runs`, { method: "POST", body: JSON.stringify(input) }).then((r) => r.run),
  teamRuns: (teamId?: string) =>
    request<{ runs: TeamRun[] }>(teamId ? `/api/team-runs?team=${encodeURIComponent(teamId)}` : "/api/team-runs").then((r) => r.runs),
  teamRun: (runId: string) => request<{ run: TeamRun }>(`/api/team-runs/${runId}`).then((r) => r.run),
  executeTeamRun: (runId: string) =>
    request<{ run: TeamRun }>(`/api/team-runs/${runId}/execute`, { method: "POST" }).then((r) => r.run),
  cancelTeamRun: (runId: string) =>
    request<{ run: TeamRun }>(`/api/team-runs/${runId}/cancel`, { method: "POST" }).then((r) => r.run),
  sessions: () => request<SessionsResponse>("/api/sessions", {}, "json", true),
  createSession: (input: CreateSessionInput) =>
    request<{ session: Session }>("/api/sessions", { method: "POST", body: JSON.stringify(input) }, "json", true).then((r) => r.session),
  updateSession: (id: string, input: UpdateSessionInput) =>
    request<{ session: Session }>(`/api/sessions/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(input) }, "json", true).then((r) => r.session),
  deleteSession: (id: string) =>
    request<{ ok: true }>(`/api/sessions/${encodeURIComponent(id)}`, { method: "DELETE" }, "json", true),
  sendSessionMessage: (id: string, text: string) =>
    request<{ ok: true }>(`/api/sessions/${encodeURIComponent(id)}/send`, { method: "POST", body: JSON.stringify({ text }) }, "json", true),
  sendSessionInput: (id: string, data: string) =>
    request<{ ok: true }>(`/api/sessions/${encodeURIComponent(id)}/input`, { method: "POST", body: JSON.stringify({ data }) }, "json", true),
  resizeSession: (id: string, cols: number, rows: number) =>
    request<{ ok: true }>(`/api/sessions/${encodeURIComponent(id)}/resize`, { method: "POST", body: JSON.stringify({ cols, rows }) }, "json", true),
  markSessionSeen: (id: string) =>
    request<{ session: Session }>(`/api/sessions/${encodeURIComponent(id)}/seen`, { method: "POST" }, "json", true).then((r) => r.session),
  stopSession: (id: string) =>
    request<{ session: Session }>(`/api/sessions/${encodeURIComponent(id)}/stop`, { method: "POST" }, "json", true).then((r) => r.session),
  resumeSession: (id: string) =>
    request<{ session: Session }>(`/api/sessions/${encodeURIComponent(id)}/resume`, { method: "POST" }, "json", true).then((r) => r.session),
  sessionNotes: (workspace: string) =>
    request<{ notes: SessionNote[] }>(`/api/session-notes?workspace=${encodeURIComponent(workspace)}`, {}, "json", true).then((r) => r.notes),
  createSessionNote: (workspace: string, text: string) =>
    request<{ note: SessionNote }>("/api/session-notes", { method: "POST", body: JSON.stringify({ workspace, text }) }, "json", true).then((r) => r.note),
  deleteSessionNote: (id: string) =>
    request<{ ok: true }>(`/api/session-notes/${encodeURIComponent(id)}`, { method: "DELETE" }, "json", true),
  saveSessionHosts: (hosts: SessionHost[]) =>
    request<{ hosts: SessionHost[] }>("/api/session-hosts", { method: "PUT", body: JSON.stringify({ hosts }) }, "json", true).then((r) => r.hosts),
  remoteLock: () => request<RemoteLockStatus>("/api/remote-lock", {}, "json", true),
  setupRemoteLock: () =>
    request<RemoteLockSetup>("/api/remote-lock/setup", { method: "POST" }, "json", true),
  confirmRemoteLock: (code: string) =>
    request<{ configured: true }>("/api/remote-lock/confirm", { method: "POST", body: JSON.stringify({ code }) }, "json", true),
  lockRemoteLock: () =>
    request<RemoteLockStatus>("/api/remote-lock/lock", { method: "POST" }, "json", true),
  deleteRemoteLock: () =>
    request<{ configured: false }>("/api/remote-lock", { method: "DELETE" }, "json", true),
  approvals: () => request<ApprovalsResponse>("/api/approvals", {}, "json", true),
  decideApproval: (id: string, decision: ApprovalDecision, fingerprint: string) =>
    request<{ approval: Approval }>(
      `/api/approvals/${encodeURIComponent(id)}/decision`,
      { method: "POST", body: JSON.stringify({ decision, fingerprint }) },
      "json",
      true,
    ).then((r) => r.approval),
  miniAppStatus: () => request<MiniAppStatus>("/api/miniapp", {}, "json", true),
  reconnectMiniApp: () => request<MiniAppStatus>("/api/miniapp/reconnect", { method: "POST" }, "json", true),
  setupGuide: () => request<{ text: string }>("/api/setup-guide", {}, "json", true),
  plugins: (refresh = false) =>
    request<PluginsResponse>(`/api/plugins${refresh ? "?refresh=1" : ""}`, {}, "json", true),
  installedPlugins: () =>
    request<{ installed: Plugin[] }>("/api/plugins?installed=1", {}, "json", true).then((r) => r.installed),
  installPlugin: (id: string, market?: string | null) =>
    request<{ plugin: Plugin }>(
      `/api/plugins/${encodeURIComponent(id)}/install${market ? `?market=${encodeURIComponent(market)}` : ""}`,
      { method: "POST" },
      "json",
      true,
    ).then((r) => r.plugin),
  addPluginMarket: (address: string, signal?: AbortSignal) =>
    request<{ url: string; label: string; offered: number; ignored: number }>(
      "/api/plugins/markets",
      { method: "POST", body: JSON.stringify({ address }), signal },
      "json",
      true,
    ),
  removePluginMarket: (address: string) =>
    request<{ url: string; label: string; kept: string[] }>(
      "/api/plugins/markets",
      { method: "DELETE", body: JSON.stringify({ address }) },
      "json",
      true,
    ),
  removePlugin: (id: string) =>
    request<{ removed: true }>(`/api/plugins/${encodeURIComponent(id)}`, { method: "DELETE" }, "json", true),
};
