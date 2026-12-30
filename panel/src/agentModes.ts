import table from "../../src/agent-modes.json";

export type AgentKind = "claude" | "codex" | "agy";
export type SessionAutonomy = "ask" | "edits" | "plan" | "guarded" | "auto";
export type SessionEffort = "low" | "medium" | "high" | "xhigh" | "max";

export interface AgentMode {
  id: SessionAutonomy;
  label: string;
  hint: string;
  onlyRunning?: boolean;
}

const TOOLS = table.tools as Record<AgentKind, { modes: AgentMode[]; efforts: SessionEffort[] }>;

export const modesOf = (kind: AgentKind, running = false): AgentMode[] =>
  TOOLS[kind].modes.filter(({ onlyRunning }) => running || !onlyRunning);

export const effortsOf = (kind: AgentKind): { id: SessionEffort; label: string }[] =>
  TOOLS[kind].efforts.map((id) => ({ id, label: table.efforts[id] }));

export const modeOf = (kind: AgentKind, id: SessionAutonomy | null | undefined, running = false): AgentMode => {
  const offered = modesOf(kind, running);
  return offered.find((mode) => mode.id === id) ?? offered[0];
};

export const effortOf = (
  kind: AgentKind,
  id: SessionEffort | null | undefined,
): SessionEffort | null => (id && TOOLS[kind].efforts.includes(id) ? id : null);

export const effortLabel = (id: SessionEffort | null | undefined): string =>
  id ? table.efforts[id] : "As set in the tool";
