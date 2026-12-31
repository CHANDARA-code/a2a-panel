import type { Account, AccountState, Approval, ApprovalKind, ApprovalRisk, PluginRead, ProviderId, Session, SessionKind, SessionState, Task, TaskStatus } from "./api";

export interface PluginTask {
  id: string;
  role: string;
  account: string | null;
  provider: string | null;
  project: string;
  status: TaskStatus;
  startedAt: string;
  finishedAt: string | null;
  updatedAt: string;
  title?: string;
}

export interface PluginSession {
  id: string;
  kind: SessionKind;
  account: string | null;
  project: string;
  state: SessionState;
  createdAt: string;
  updatedAt: string;
  title?: string;
}

export interface PluginApproval {
  id: string;
  kind: ApprovalKind;
  risk: ApprovalRisk;
  createdAt: string;
  expiresAt: string;
  title?: string;
}

export interface PluginAccount {
  id: string;
  label: string;
  service: string;
  provider: ProviderId;
  model: string | null;
  state: AccountState;
}

export interface PluginStateData {
  tasks?: PluginTask[];
  sessions?: PluginSession[];
  approvals?: PluginApproval[];
  accounts?: PluginAccount[] | null;
}

export interface PluginStateMessage {
  a2a: 1;
  type: "state";
  theme: "light" | "dark";
  reducedMotion: boolean;
  data: PluginStateData;
}

export type PluginIncomingMessage =
  | { type: "ready" }
  | { type: "open"; what: "task"; id: string }
  | { type: "open"; what: "session"; id?: string }
  | { type: "open"; what: "approvals" }
  | { type: "open"; what: "accounts" }
  | { type: "open"; what: "connect"; id: string }
  | { type: "open"; what: "new-task"; id: string };

export interface PluginStateSources {
  tasks: readonly Task[];
  sessions: readonly Session[];
  approvals: readonly Approval[];
  accounts?: readonly Account[] | null;
}

export interface PluginStateOptions {
  theme: "light" | "dark";
  reducedMotion: boolean;
  services?: readonly string[];
}

const MAX_TASKS = 100;
const MAX_TITLE_LENGTH = 80;
const MAX_ID_LENGTH = 128;

export function folderName(workspace: string | null | undefined): string {
  if (!workspace) return "";
  const trimmed = workspace.trim().replace(/[\\/]+$/, "");
  if (!trimmed || /^[a-zA-Z]:$/.test(trimmed)) return "";
  const parts = trimmed.split(/[\\/]+/).filter(Boolean);
  const last = parts[parts.length - 1] ?? "";
  if (/^[a-zA-Z]:$/.test(last)) return "";
  return last;
}

function clipTitle(value: string | null | undefined): string {
  if (!value) return "";
  return value.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_LENGTH);
}

export function accountsOf(accounts: readonly Account[], services: readonly string[]): PluginAccount[] {
  return accounts.flatMap((account) => {
    const service = account.apiKey?.service;
    if (!service || !services.includes(service)) return [];
    return [{
      id: account.id,
      label: clipTitle(account.label) || account.id,
      service,
      provider: account.provider,
      model: account.model ?? null,
      state: account.status.state,
    }];
  });
}

const isId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= MAX_ID_LENGTH;

export function buildState(
  reads: readonly PluginRead[],
  sources: PluginStateSources,
  options: PluginStateOptions,
): PluginStateMessage {
  const allowed = new Set(reads);
  const includeTitles = allowed.has("titles");
  const data: PluginStateData = {};

  if (allowed.has("tasks")) {
    const newest = [...sources.tasks]
      .sort((a, b) => {
        const started = String(b.startedAt ?? "").localeCompare(String(a.startedAt ?? ""));
        if (started !== 0) return started;
        return String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? ""));
      })
      .slice(0, MAX_TASKS);

    data.tasks = newest.map((task) => {
      const entry: PluginTask = {
        id: task.id,
        role: task.role,
        account: task.account ?? null,
        provider: task.provider ?? null,
        project: folderName(task.workspace),
        status: task.status,
        startedAt: task.startedAt,
        finishedAt: task.finishedAt ?? null,
        updatedAt: task.updatedAt,
      };
      if (includeTitles) {
        entry.title = clipTitle(task.prompt ?? task.promptPreview);
      }
      return entry;
    });
  }

  if (allowed.has("sessions")) {
    data.sessions = sources.sessions
      .filter((session) => session.state !== "stopped")
      .map((session) => {
        const entry: PluginSession = {
          id: session.id,
          kind: session.kind,
          account: session.account ?? null,
          project: folderName(session.workspace),
          state: session.state,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
        };
        if (includeTitles) {
          entry.title = clipTitle(session.name);
        }
        return entry;
      });
  }

  if (allowed.has("approvals")) {
    data.approvals = sources.approvals
      .filter((approval) => approval.state === "pending")
      .map((approval) => {
        const entry: PluginApproval = {
          id: approval.id,
          kind: approval.kind,
          risk: approval.risk,
          createdAt: approval.createdAt,
          expiresAt: approval.expiresAt,
        };
        if (includeTitles) {
          entry.title = clipTitle(approval.title);
        }
        return entry;
      });
  }

  if (allowed.has("accounts") && sources.accounts !== undefined) {
    data.accounts = sources.accounts && accountsOf(sources.accounts, options.services ?? []);
  }

  return {
    a2a: 1,
    type: "state",
    theme: options.theme,
    reducedMotion: Boolean(options.reducedMotion),
    data,
  };
}

export function parseMessage(data: unknown): PluginIncomingMessage | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  if (record.a2a !== 1) return null;

  if (record.type === "ready") {
    return { type: "ready" };
  }

  if (record.type === "open") {
    if (record.what === "task") {
      return isId(record.id) ? { type: "open", what: "task", id: record.id } : null;
    }

    if (record.what === "session") {
      if (record.id === undefined || record.id === null || record.id === "") {
        return { type: "open", what: "session" };
      }
      if (typeof record.id === "string" && record.id.length <= MAX_ID_LENGTH) {
        return { type: "open", what: "session", id: record.id };
      }
      return null;
    }

    if (record.what === "approvals" || record.what === "accounts") {
      return { type: "open", what: record.what };
    }

    if (record.what === "connect" || record.what === "new-task") {
      return isId(record.id) ? { type: "open", what: record.what, id: record.id } : null;
    }
  }

  return null;
}
