import axios, {
  AxiosHeaders,
  type AxiosAdapter,
  type AxiosInstance,
  type AxiosRequestConfig,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from "axios";
import { syncClock } from "../state/serverClock";
import type { Approval, AuthSession } from "../types";
import {
  ApiError,
  CircuitBreaker,
  ConcurrencyLimiter,
  computeBackoffMs,
  isBreakerFailure,
  isRetriableHttpStatus,
  parseRetryAfterMs,
  sleepWithSignal,
  type BreakerSnapshot,
} from "./resilience";

export type RetryMode = "none" | "get" | "idempotent-post" | "network-only";

export interface ClientRequestOptions extends AxiosRequestConfig {
  retryMode?: RetryMode;
  bypassLimiter?: boolean;
  skipAuth?: boolean;
  skipBreaker?: boolean;
}

interface InternalConfig extends InternalAxiosRequestConfig {
  _skipAuth?: boolean;
  _retriedAuth?: boolean;
  _sentToken?: string | null;
}

export interface ApiClientDeps {
  adapter?: AxiosAdapter;
  getInitData?: () => string;
  random?: () => number;
  now?: () => number;
  maxConcurrent?: number;
  failureThreshold?: number;
  cooldownMs?: number;
}

const SESSION_EXPIRED_MESSAGE =
  "This page was open for too long. Close it and open it again from the bot.";

function isApprovalObject(value: unknown): value is Approval {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return typeof record.id === "string" && typeof record.fingerprint === "string";
}

function defaultMessageForStatus(status: number, code: string): string {
  if (code === "session-expired") return SESSION_EXPIRED_MESSAGE;
  if (status === 401) return SESSION_EXPIRED_MESSAGE;
  if (status === 403) return "You are not allowed to do this.";
  if (status === 404) return "This item was not found.";
  if (status === 409) return "This request already changed.";
  if (status === 423) return "Terminals are locked. Enter the code from your authenticator app.";
  if (status === 429) return "Too many requests. Wait a moment and try again.";
  if (status === 503) return "The server is busy. Try again in a moment.";
  if (status >= 500) return "Your computer had a problem handling this request.";
  return "Something went wrong. Please try again.";
}

function defaultCodeForStatus(status: number): string {
  if (status === 401) return "session-expired";
  if (status === 403) return "not-allowed";
  if (status === 404) return "not-found";
  if (status === 409) return "conflict";
  if (status === 423) return "locked";
  if (status === 429) return "too-many";
  if (status === 503) return "busy";
  if (status >= 500) return "server-error";
  return "request-error";
}

export function normalizeError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (axios.isCancel(error)) {
    return new ApiError({ message: "Request cancelled.", code: "cancelled", status: 0 });
  }
  if (axios.isAxiosError(error)) {
    if (error.code === "ERR_CANCELED") {
      return new ApiError({ message: "Request cancelled.", code: "cancelled", status: 0 });
    }
    const response = error.response;
    if (response) {
      const status = response.status;
      const data =
        response.data && typeof response.data === "object"
          ? (response.data as Record<string, unknown>)
          : null;
      const code =
        typeof data?.code === "string" && data.code.length > 0
          ? data.code
          : defaultCodeForStatus(status);
      const message =
        typeof data?.error === "string" && data.error.trim().length > 0
          ? data.error.trim()
          : defaultMessageForStatus(status, code);
      const approval = isApprovalObject(data?.approval) ? data.approval : undefined;
      return new ApiError({ message, code, status, approval });
    }
    const code = error.code === "ECONNABORTED" ? "timeout" : "network-error";
    return new ApiError({
      message: "Could not reach your computer. Check your connection and try again.",
      code,
      status: 0,
    });
  }
  return new ApiError({
    message: "Something went wrong. Please try again.",
    code: "unknown-error",
    status: 0,
  });
}

function readRetryAfterHeader(error: unknown, nowMs: number): number | null {
  if (!axios.isAxiosError(error) || !error.response?.headers) return null;
  const headers = error.response.headers;
  let raw: string | number | undefined;
  if (headers instanceof AxiosHeaders) {
    const val = headers.get("retry-after");
    if (typeof val === "string" || typeof val === "number") raw = val;
  } else if (typeof headers === "object") {
    const rec = headers as Record<string, unknown>;
    const val = rec["retry-after"] ?? rec["Retry-After"];
    if (typeof val === "string" || typeof val === "number") raw = val;
  }
  return parseRetryAfterMs(raw, nowMs);
}

export class MiniAppApiClient {
  readonly axiosInstance: AxiosInstance;
  readonly limiter: ConcurrencyLimiter;
  readonly breaker: CircuitBreaker;
  private token: string | null = null;
  private sessionUser: AuthSession["user"] | null = null;
  private refreshPromise: Promise<AuthSession> | null = null;
  private readonly getInitData: () => string;
  private readonly random: () => number;
  private readonly now: () => number;
  private readonly expiredListeners = new Set<() => void>();

  constructor(deps?: ApiClientDeps) {
    this.getInitData = deps?.getInitData ?? (() => "");
    this.random = deps?.random ?? Math.random;
    this.now = deps?.now ?? (() => Date.now());
    this.limiter = new ConcurrencyLimiter(deps?.maxConcurrent ?? 4);
    this.breaker = new CircuitBreaker({
      failureThreshold: deps?.failureThreshold ?? 5,
      cooldownMs: deps?.cooldownMs ?? 30_000,
      now: this.now,
    });

    this.axiosInstance = axios.create({
      baseURL: "/",
      timeout: 15_000,
      adapter: deps?.adapter,
    });

    this.axiosInstance.interceptors.request.use((config: InternalAxiosRequestConfig) => {
      const cfg = config as InternalConfig;
      if (!cfg._skipAuth && this.token) {
        cfg._sentToken = this.token;
        cfg.headers = AxiosHeaders.from(cfg.headers);
        cfg.headers.set("Authorization", `Bearer ${this.token}`);
      } else {
        cfg._sentToken = null;
      }
      return cfg;
    });

    this.axiosInstance.interceptors.response.use(
      (response) => {
        syncClock(response.headers.date);
        return response;
      },
      async (error: unknown) => {
        if (!axios.isAxiosError(error) || !error.config || !error.response) {
          throw error;
        }
        syncClock(error.response.headers.date);
        const cfg = error.config as InternalConfig;
        const status = error.response.status;
        const data =
          error.response.data && typeof error.response.data === "object"
            ? (error.response.data as Record<string, unknown>)
            : null;
        const code = typeof data?.code === "string" ? data.code : "";
        const isSessionExpired = status === 401 && (code === "session-expired" || code === "");

        if (!isSessionExpired || cfg._skipAuth) {
          throw error;
        }

        if (cfg._retriedAuth) {
          this.handleSessionExpired();
          throw new ApiError({
            message: SESSION_EXPIRED_MESSAGE,
            code: "session-expired",
            status: 401,
          });
        }

        try {
          if (!this.token || this.token === cfg._sentToken) {
            await this.reSignInShared();
          }
        } catch {
          this.handleSessionExpired();
          throw new ApiError({
            message: SESSION_EXPIRED_MESSAGE,
            code: "session-expired",
            status: 401,
          });
        }

        const retryCfg: InternalConfig = {
          ...cfg,
          _retriedAuth: true,
          headers: AxiosHeaders.from(cfg.headers),
        };
        if (this.token) {
          retryCfg.headers.set("Authorization", `Bearer ${this.token}`);
        }
        return this.axiosInstance.request(retryCfg);
      },
    );
  }

  hasToken(): boolean {
    return this.token !== null;
  }

  getUser(): AuthSession["user"] | null {
    return this.sessionUser;
  }

  setSession(session: AuthSession): void {
    this.token = session.token;
    this.sessionUser = session.user;
  }

  clearSession(): void {
    this.token = null;
    this.sessionUser = null;
  }

  onSessionExpired(listener: () => void): () => void {
    this.expiredListeners.add(listener);
    return () => {
      this.expiredListeners.delete(listener);
    };
  }

  onBreakerChange(listener: (snapshot: BreakerSnapshot) => void): () => void {
    return this.breaker.subscribe(listener);
  }

  tryNow(): void {
    this.breaker.tryNow();
  }

  async signIn(initData?: string): Promise<AuthSession> {
    const raw = (initData ?? this.getInitData()).trim();
    if (!raw) {
      throw new ApiError({
        message: SESSION_EXPIRED_MESSAGE,
        code: "session-expired",
        status: 401,
      });
    }
    const response = await this.request<AuthSession>({
      method: "POST",
      url: "/api/session",
      data: { initData: raw },
      retryMode: "none",
      skipAuth: true,
      bypassLimiter: true,
    });
    this.setSession(response.data);
    return response.data;
  }

  async request<T = unknown>(options: ClientRequestOptions): Promise<AxiosResponse<T>> {
    const retryMode: RetryMode = options.retryMode ?? "none";
    const maxAttempts = retryMode === "none" ? 1 : 4;
    const signal = options.signal as AbortSignal | undefined;

    let attempt = 0;
    while (true) {
      const isProbe = !options.skipBreaker && this.breaker.beforeRequest();

      const execute = async (): Promise<AxiosResponse<T>> => {
        const cfg: InternalConfig = {
          ...(options as InternalConfig),
          _skipAuth: options.skipAuth,
        };
        delete (cfg as ClientRequestOptions).retryMode;
        delete (cfg as ClientRequestOptions).bypassLimiter;
        delete (cfg as ClientRequestOptions).skipAuth;
        delete (cfg as ClientRequestOptions).skipBreaker;
        return this.axiosInstance.request<T>(cfg);
      };

      try {
        const response = options.bypassLimiter
          ? await execute()
          : await this.limiter.run(execute, signal);
        if (!options.skipBreaker) {
          this.breaker.recordSuccess();
        }
        return response;
      } catch (rawError: unknown) {
        const apiError = normalizeError(rawError);
        if (isProbe && apiError.code === "cancelled") this.breaker.releaseProbe();
        const isNetwork = apiError.status === 0 && apiError.code !== "cancelled" && apiError.code !== "circuit-open";

        if (!options.skipBreaker && apiError.code !== "cancelled" && apiError.code !== "circuit-open") {
          if (isBreakerFailure(apiError.status, apiError.code)) {
            this.breaker.recordFailure();
          } else {
            this.breaker.recordSuccess();
          }
        }

        const shouldRetry =
          attempt + 1 < maxAttempts &&
          this.canRetry(retryMode, apiError, isNetwork) &&
          this.breaker.getSnapshot().status !== "open";

        if (!shouldRetry) {
          throw apiError;
        }

        const retryAfterMs = readRetryAfterHeader(rawError, this.now());
        const delayMs =
          retryAfterMs !== null ? retryAfterMs : computeBackoffMs(attempt, this.random);
        attempt += 1;
        await sleepWithSignal(delayMs, signal);
      }
    }
  }

  private canRetry(mode: RetryMode, error: ApiError, isNetwork: boolean): boolean {
    if (error.code === "cancelled" || error.code === "circuit-open") return false;
    if (mode === "none") return false;
    if (mode === "network-only") return isNetwork;
    return isNetwork || isRetriableHttpStatus(error.status);
  }

  private async reSignInShared(): Promise<AuthSession> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }
    const initData = this.getInitData().trim();
    if (!initData) {
      throw new ApiError({
        message: SESSION_EXPIRED_MESSAGE,
        code: "session-expired",
        status: 401,
      });
    }
    this.refreshPromise = this.axiosInstance
      .request<AuthSession>({
        method: "POST",
        url: "/api/session",
        data: { initData },
        _skipAuth: true,
      } as InternalConfig)
      .then((res) => {
        this.setSession(res.data);
        return res.data;
      })
      .finally(() => {
        this.refreshPromise = null;
      });
    return this.refreshPromise;
  }

  private handleSessionExpired(): void {
    this.clearSession();
    for (const listener of this.expiredListeners) {
      listener();
    }
  }
}

export { SESSION_EXPIRED_MESSAGE };
