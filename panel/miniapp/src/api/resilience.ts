import type { Approval } from "../types";

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly approval?: Approval;

  constructor(options: { message: string; code: string; status: number; approval?: Approval }) {
    super(options.message);
    this.name = "ApiError";
    this.code = options.code;
    this.status = options.status;
    this.approval = options.approval;
  }
}

export function computeBackoffMs(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(30_000, 1_000 * 2 ** Math.max(0, attempt));
  const jitter = Math.floor(base * 0.25 * Math.min(1, Math.max(0, random())));
  return base + jitter;
}

export function parseRetryAfterMs(
  headerValue: string | number | null | undefined,
  nowMs: number = Date.now(),
): number | null {
  if (headerValue === null || headerValue === undefined) return null;
  if (typeof headerValue === "number") {
    return Number.isFinite(headerValue) && headerValue >= 0 ? Math.round(headerValue * 1000) : null;
  }
  const trimmed = String(headerValue).trim();
  if (!trimmed) return null;
  const asSeconds = Number(trimmed);
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return Math.round(asSeconds * 1000);
  }
  const asDate = Date.parse(trimmed);
  if (!Number.isNaN(asDate)) {
    return Math.max(0, asDate - nowMs);
  }
  return null;
}

export function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(
      new ApiError({ message: "Request cancelled.", code: "cancelled", status: 0 }),
    );
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ApiError({ message: "Request cancelled.", code: "cancelled", status: 0 }));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

interface QueueEntry {
  resolve: () => void;
  reject: (err: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

export class ConcurrencyLimiter {
  private readonly maxConcurrent: number;
  private active = 0;
  private readonly queue: QueueEntry[] = [];

  constructor(maxConcurrent = 4) {
    this.maxConcurrent = maxConcurrent;
  }

  get activeCount(): number {
    return this.active;
  }

  get waitingCount(): number {
    return this.queue.length;
  }

  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.acquire(signal);
    try {
      return await task();
    } finally {
      this.release();
    }
  }

  private acquire(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      return Promise.reject(
        new ApiError({ message: "Request cancelled.", code: "cancelled", status: 0 }),
      );
    }
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const entry: QueueEntry = { resolve, reject, signal };
      if (signal) {
        const onAbort = () => {
          const idx = this.queue.indexOf(entry);
          if (idx >= 0) {
            this.queue.splice(idx, 1);
            reject(new ApiError({ message: "Request cancelled.", code: "cancelled", status: 0 }));
          }
        };
        entry.onAbort = onAbort;
        signal.addEventListener("abort", onAbort, { once: true });
      }
      this.queue.push(entry);
    });
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    while (this.active < this.maxConcurrent && this.queue.length > 0) {
      const next = this.queue.shift();
      if (!next) break;
      if (next.signal && next.onAbort) {
        next.signal.removeEventListener("abort", next.onAbort);
      }
      if (next.signal?.aborted) {
        next.reject(new ApiError({ message: "Request cancelled.", code: "cancelled", status: 0 }));
        continue;
      }
      this.active += 1;
      next.resolve();
      return;
    }
  }
}

export type BreakerStatus = "closed" | "open" | "half-open";

export interface BreakerSnapshot {
  status: BreakerStatus;
  consecutiveFailures: number;
  openUntil: number | null;
}

export class CircuitBreaker {
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private status: BreakerStatus = "closed";
  private consecutiveFailures = 0;
  private openUntil: number | null = null;
  private probeInFlight = false;
  private readonly listeners = new Set<(snapshot: BreakerSnapshot) => void>();

  constructor(options?: { failureThreshold?: number; cooldownMs?: number; now?: () => number }) {
    this.failureThreshold = options?.failureThreshold ?? 5;
    this.cooldownMs = options?.cooldownMs ?? 30_000;
    this.now = options?.now ?? (() => Date.now());
  }

  getSnapshot(): BreakerSnapshot {
    return {
      status: this.status,
      consecutiveFailures: this.consecutiveFailures,
      openUntil: this.openUntil,
    };
  }

  getRemainingSeconds(): number {
    if (this.status !== "open" || this.openUntil === null) return 0;
    return Math.max(0, Math.ceil((this.openUntil - this.now()) / 1000));
  }

  subscribe(listener: (snapshot: BreakerSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  beforeRequest(): boolean {
    if (this.status === "closed") return false;
    if (this.status === "open") {
      if (this.openUntil !== null && this.now() >= this.openUntil) {
        this.status = "half-open";
        this.probeInFlight = true;
        this.openUntil = null;
        this.emit();
        return true;
      }
      const remaining = this.getRemainingSeconds();
      throw new ApiError({
        message: `No connection to your computer. Trying again in ${remaining} s.`,
        code: "circuit-open",
        status: 0,
      });
    }
    if (this.probeInFlight) {
      throw new ApiError({
        message: "No connection to your computer. Checking connection now.",
        code: "circuit-open",
        status: 0,
      });
    }
    this.probeInFlight = true;
    return true;
  }

  recordSuccess(): void {
    const changed =
      this.status !== "closed" || this.consecutiveFailures !== 0 || this.openUntil !== null;
    this.status = "closed";
    this.consecutiveFailures = 0;
    this.openUntil = null;
    this.probeInFlight = false;
    if (changed) this.emit();
  }

  recordFailure(): void {
    if (this.status === "half-open") {
      this.status = "open";
      this.probeInFlight = false;
      this.openUntil = this.now() + this.cooldownMs;
      this.emit();
      return;
    }
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.status = "open";
      this.openUntil = this.now() + this.cooldownMs;
      this.emit();
    }
  }

  releaseProbe(): void {
    this.probeInFlight = false;
  }

  tryNow(): void {
    this.status = "half-open";
    this.probeInFlight = false;
    this.openUntil = null;
    this.emit();
  }

  reset(): void {
    const changed =
      this.status !== "closed" || this.consecutiveFailures !== 0 || this.openUntil !== null;
    this.status = "closed";
    this.consecutiveFailures = 0;
    this.openUntil = null;
    this.probeInFlight = false;
    if (changed) this.emit();
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }
}

export function isBreakerFailure(status: number, code: string): boolean {
  if (code === "cancelled" || code === "circuit-open") return false;
  if (status === 0) return true;
  return status >= 500 && status <= 599;
}

export function isRetriableHttpStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}
