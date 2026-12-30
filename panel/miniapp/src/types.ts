import type { SessionAutonomy, SessionEffort } from "../../src/agentModes";
import type { LimitSource } from "../../src/limits";

export interface ServerInfo {
  version: string;
  startedAt: string;
  running: number;
  limit: number;
}

export interface Permissions {
  startWork: boolean;
  startWorkReason: string | null;
  terminals: "off" | "locked" | "unlocked";
}

export type TaskStatus = "running" | "completed" | "failed" | "cancelled" | "stale";

export interface Task {
  id: string;
  role: string;
  account: string;
  provider: "agy" | "claude" | "codex";
  status: TaskStatus;
  startedAt: string;
  finishedAt: string | null;
  preview: string;
  cancellable: boolean;
  error: string | null;
}

export interface TaskDetail extends Task {
  prompt: string;
  workspace: string;
  log: string;
}

export type RunStatus =
  | "planning"
  | "planned"
  | "running"
  | "reviewing"
  | "completed"
  | "failed"
  | "cancelled"
  | "stale";

export interface RunTask {
  id: string;
  title: string;
  role: string;
  assignee: string;
  status: string;
  tries: number;
}

export interface Run {
  id: string;
  teamName: string;
  goal: string;
  status: RunStatus;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  tasks: RunTask[];
}

export type SessionState =
  | "starting"
  | "working"
  | "blocked"
  | "idle"
  | "done"
  | "error"
  | "stopped";

export interface Session {
  id: string;
  name: string;
  kind: SessionKind;
  host: string | null;
  state: SessionState;
  resumable: boolean;
  autonomy: Autonomy | null;
  effort: Effort | null;
  message: string | null;
  folder: string | null;
}

export type AgentTool = "claude" | "codex" | "agy";
export type SessionKind = "shell" | AgentTool;
export type Autonomy = SessionAutonomy;
export type Effort = SessionEffort;

export interface Conversation {
  tool: AgentTool;
  id: string;
  account: string;
  title: string;
  toolName: string;
  folder: string;
  folderName: string;
  updatedAt: string;
  openIn: string | null;
  working: boolean;
  movable: boolean;
  autonomy: Autonomy | null;
  effort: Effort | null;
}

export interface ConversationListResponse {
  revision: string;
  conversations: Conversation[];
}

export interface ConversationResponse {
  revision: string;
  conversation: Conversation;
  note: string | null;
  text: string;
}

export type ApprovalKind =
  | "start-task"
  | "start-team"
  | "build-plan"
  | "cancel-task"
  | "cancel-run"
  | "session-send"
  | "session-start"
  | "session-continue"
  | "session-mode"
  | "session-keys"
  | "conversation-remove"
  | SessionActionKind
  | "agent-question"
  | "config-change";

export type SessionActionKind =
  | "session-interrupt"
  | "session-stop"
  | "session-resume"
  | "session-remove";

export type SessionKey = "up" | "down" | "left" | "right" | "tab" | "space" | "enter" | "escape";

export type ApprovalState =
  | "pending"
  | "executing"
  | "done"
  | "failed"
  | "rejected"
  | "expired"
  | "withdrawn";

export interface ApprovalFact {
  label: string;
  value: string;
}

export interface Approval {
  id: string;
  kind: ApprovalKind;
  state: ApprovalState;
  risk: "normal" | "high";
  title: string;
  facts: ApprovalFact[];
  details: string | null;
  onlyInPanel?: boolean;
  source: "mini-app" | "panel" | "telegram" | "agent" | "team";
  requestedBy: string;
  createdAt: string;
  expiresAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  result: { taskId?: string; runId?: string; sessionId?: string } | null;
  error: string | null;
  fingerprint: string;
}

export interface AccountUsage extends LimitSource {
  id: string;
  label: string;
  provider: "agy" | "claude" | "codex";
  sharesSignInWith: string | null;
  today: { tasks: number; total_tokens: number };
  last7d: { tasks: number; total_tokens: number };
}

export interface State {
  revision: string;
  usageStamp: string;
  server: ServerInfo;
  permissions: Permissions;
  tasks: Task[];
  runs: Run[];
  sessions: Session[];
  approvals: Approval[];
}

export interface Options {
  roles: { id: string; name: string }[];
  accounts: { id: string; label: string; provider: string; ready: boolean }[];
  teams: { id: string; name: string; workspace: string | null }[];
  workspaces: { path: string; name: string }[];
  modes: ("accept-edits" | "plan")[];
  efforts: ("low" | "medium" | "high")[];
}

export interface MiniAppUser {
  id: string | number;
  name: string;
}

export interface AuthSession {
  token: string;
  expiresAt: string;
  user: MiniAppUser;
}

export interface StartTaskParams {
  role: string;
  prompt: string;
  workspace: string;
  account?: string;
  mode?: "accept-edits" | "plan";
  effort?: "low" | "medium" | "high";
}

export interface StartTeamParams {
  teamId: string;
  goal: string;
  workspace?: string;
}

export interface CancelTaskParams {
  taskId: string;
}

export interface CancelRunParams {
  runId: string;
}

export interface SessionSendParams {
  sessionId: string;
  text: string;
}

export interface SessionStartParams {
  kind: SessionKind;
  workspace: string;
  name?: string;
  account?: string;
  autonomy?: Autonomy;
  effort?: Effort;
  prompt?: string;
}

export interface SessionContinueParams {
  tool: AgentTool;
  conversationId: string;
  copy?: boolean;
  autonomy?: Autonomy;
  effort?: Effort;
  prompt?: string;
}

export type RequestPayload =
  | { kind: "start-task"; params: StartTaskParams }
  | { kind: "start-team"; params: StartTeamParams }
  | { kind: "cancel-task"; params: CancelTaskParams }
  | { kind: "cancel-run"; params: CancelRunParams }
  | { kind: "session-send"; params: SessionSendParams }
  | { kind: "session-start"; params: SessionStartParams }
  | { kind: "session-continue"; params: SessionContinueParams }
  | { kind: "session-mode"; params: { sessionId: string; autonomy?: Autonomy; effort?: Effort | null } }
  | { kind: "session-keys"; params: { sessionId: string; keys: SessionKey[] } }
  | { kind: "conversation-remove"; params: { tool: AgentTool; conversationId: string } }
  | { kind: SessionActionKind; params: { sessionId: string } };

export interface TaskDetailResponse {
  revision: string;
  task: TaskDetail;
}

export interface SessionScreenResponse {
  revision: string;
  session: Session;
  text: string;
}

export type ConnectionStatus = "live" | "reconnecting" | "offline";

export type TabId = "overview" | "approvals" | "new" | "sessions" | "usage";

export type DetailView =
  | { type: "task"; id: string }
  | { type: "run"; id: string }
  | { type: "session"; id: string }
  | { type: "conversation"; tool: AgentTool; id: string }
  | { type: "new-session" };
