export function formatDuration(startedAt: string, finishedAt: string | null, nowMs: number): string {
  const startMs = Date.parse(startedAt);
  if (Number.isNaN(startMs)) return "0s";
  const endMs = finishedAt ? Date.parse(finishedAt) : nowMs;
  const totalSeconds = Math.max(0, Math.floor((endMs - startMs) / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return `${minutes}m ${seconds}s`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  if (hours < 24) return `${hours}h ${remMinutes}m`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return `${days}d ${remHours}h`;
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
