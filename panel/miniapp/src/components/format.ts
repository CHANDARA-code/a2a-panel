import type { SessionKind } from "../types";

function splitSeconds(totalSeconds: number) {
  const minutes = Math.floor(totalSeconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  return {
    seconds: totalSeconds % 60,
    minutes,
    remMinutes: minutes % 60,
    hours,
    remHours: hours % 24,
    days,
  };
}

function formatHoursAndDays(
  parts: ReturnType<typeof splitSeconds>,
  omitZero: boolean,
): string {
  if (parts.hours < 24) {
    return omitZero && parts.remMinutes === 0
      ? `${parts.hours}h`
      : `${parts.hours}h ${parts.remMinutes}m`;
  }
  return omitZero && parts.remHours === 0
    ? `${parts.days}d`
    : `${parts.days}d ${parts.remHours}h`;
}

function formatCompact(value: number, suffix: string): string {
  if (value >= 10) return `${Math.round(value)}${suffix}`;
  return `${value.toFixed(1).replace(/\.0$/, "")}${suffix}`;
}

export function formatTokens(n: number): string {
  const safe = Math.max(0, n);
  if (safe >= 1_000_000) return formatCompact(safe / 1_000_000, "M");
  if (safe >= 1_000) return formatCompact(safe / 1_000, "k");
  return String(Math.round(safe));
}

export function formatDuration(startedAt: string, finishedAt: string | null, nowMs: number): string {
  const startMs = Date.parse(startedAt);
  if (Number.isNaN(startMs)) return "0s";
  const endMs = finishedAt ? Date.parse(finishedAt) : nowMs;
  const totalSeconds = Math.max(0, Math.floor((endMs - startMs) / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const parts = splitSeconds(totalSeconds);
  if (parts.minutes < 60) return `${parts.minutes}m ${parts.seconds}s`;
  return formatHoursAndDays(parts, false);
}

export function formatUntil(iso: string, nowMs: number): string {
  const targetMs = Date.parse(iso);
  if (Number.isNaN(targetMs)) return "";
  const totalSeconds = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  if (totalSeconds < 60) return "under 1m";
  const parts = splitSeconds(totalSeconds);
  if (parts.minutes < 60) return `${parts.minutes}m`;
  return formatHoursAndDays(parts, true);
}

export function formatAge(iso: string, nowMs: number): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const totalSeconds = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (totalSeconds < 60) return "just now";
  const parts = splitSeconds(totalSeconds);
  if (parts.minutes < 60) return `${parts.minutes}m ago`;
  if (parts.hours < 24) return `${parts.hours}h ago`;
  return `${parts.days}d ago`;
}

export function formatCountdown(expiresAt: string, nowMs: number): {
  expired: boolean;
  label: string;
} {
  const targetMs = Date.parse(expiresAt);
  if (Number.isNaN(targetMs)) return { expired: false, label: "" };
  const remainingSec = Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
  if (remainingSec <= 0) {
    return { expired: true, label: "Expired" };
  }
  if (remainingSec < 60) {
    return { expired: false, label: `${remainingSec}s left` };
  }
  const minutes = Math.floor(remainingSec / 60);
  const seconds = remainingSec % 60;
  return { expired: false, label: `${minutes}m ${seconds}s left` };
}

export function formatShortTime(iso: string | null): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const date = new Date(ms);
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

const KIND_LABELS: Record<SessionKind, string> = {
  shell: "Terminal",
  claude: "Claude Code",
  codex: "Codex",
  agy: "Antigravity",
};

export const kindLabel = (kind: SessionKind): string => KIND_LABELS[kind];

export function isActiveRunStatus(status: string): boolean {
  return status === "planning" || status === "planned" || status === "running" || status === "reviewing";
}

export function statusLabel(status: string): string {
  const labels: Record<string, string> = {
    running: "Running",
    completed: "Done",
    failed: "Failed",
    cancelled: "Stopped",
    stale: "Stale",
    planning: "Planning",
    planned: "Ready to build",
    reviewing: "Reviewing",
    starting: "Starting",
    working: "Working",
    blocked: "Waiting",
    idle: "Idle",
    done: "Done",
    error: "Error",
    stopped: "Stopped",
    pending: "Waiting",
    executing: "Running",
    rejected: "Rejected",
    expired: "Expired",
    withdrawn: "Withdrawn",
  };
  return labels[status] ?? status;
}
