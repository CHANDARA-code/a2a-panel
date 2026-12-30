import { useEffect, useState } from "react";

const HEADER_PRECISION_MS = 2000;

let offsetMs = 0;

export function syncClock(dateHeader: unknown): void {
  const serverMs = typeof dateHeader === "string" ? Date.parse(dateHeader) : Number.NaN;
  if (Number.isNaN(serverMs)) return;
  const measured = serverMs - Date.now();
  if (Math.abs(measured - offsetMs) > HEADER_PRECISION_MS) offsetMs = measured;
}

export function serverNow(): number {
  return Date.now() + offsetMs;
}

export function useServerNow({ intervalMs = 1000, running = true } = {}): number {
  const [nowMs, setNowMs] = useState(serverNow);

  useEffect(() => {
    if (!running) return;
    const tick = () => setNowMs(serverNow());
    tick();
    const timer = setInterval(tick, intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs, running]);

  return nowMs;
}
