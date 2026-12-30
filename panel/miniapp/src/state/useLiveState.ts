import { useCallback, useEffect, useRef, useState } from "react";
import type { MiniAppApi } from "../api/calls";
import type { MiniAppApiClient } from "../api/client";
import { ApiError, computeBackoffMs, sleepWithSignal } from "../api/resilience";
import { subscribeActivityEvents } from "../telegram";
import type { Approval, ConnectionStatus, State } from "../types";

export interface UseLiveStateOptions {
  enabled: boolean;
  minNoChangeDelayMs?: number;
}

export interface UseLiveStateResult {
  state: State | null;
  connection: ConnectionStatus;
  breakerOpen: boolean;
  retryInSeconds: number;
  lastError: string | null;
  tryNow: () => void;
  upsertApproval: (approval: Approval) => void;
  forceRefresh: () => void;
}

export function useLiveState(
  client: MiniAppApiClient,
  api: MiniAppApi,
  options: UseLiveStateOptions,
): UseLiveStateResult {
  const { enabled, minNoChangeDelayMs = 500 } = options;
  const [state, setState] = useState<State | null>(null);
  const [connection, setConnection] = useState<ConnectionStatus>("reconnecting");
  const [lastError, setLastError] = useState<string | null>(null);
  const [breakerOpen, setBreakerOpen] = useState<boolean>(
    () => client.breaker.getSnapshot().status === "open",
  );
  const [retryInSeconds, setRetryInSeconds] = useState<number>(() =>
    client.breaker.getRemainingSeconds(),
  );
  const [wakeCounter, setWakeCounter] = useState(0);

  const revisionRef = useRef<string | undefined>(undefined);
  const tgActiveRef = useRef<boolean>(true);
  const [active, setActive] = useState<boolean>(() =>
    typeof document === "undefined" ? true : !document.hidden,
  );

  useEffect(() => {
    const syncBreaker = () => {
      const snap = client.breaker.getSnapshot();
      const isOpen = snap.status === "open";
      setBreakerOpen(isOpen);
      setRetryInSeconds(client.breaker.getRemainingSeconds());
      if (isOpen) {
        setConnection("offline");
      }
    };
    syncBreaker();
    return client.onBreakerChange(syncBreaker);
  }, [client]);

  useEffect(() => {
    if (!breakerOpen) {
      setRetryInSeconds(0);
      return;
    }
    const tick = () => {
      const remaining = client.breaker.getRemainingSeconds();
      setRetryInSeconds(remaining);
      if (remaining <= 0) {
        setBreakerOpen(false);
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [breakerOpen, client]);

  useEffect(() => {
    const updateActive = () => {
      const docVisible = typeof document === "undefined" ? true : !document.hidden;
      setActive(docVisible && tgActiveRef.current);
    };

    const onVisibilityChange = () => updateActive();
    const onActivated = () => {
      tgActiveRef.current = true;
      updateActive();
    };
    const onDeactivated = () => {
      tgActiveRef.current = false;
      updateActive();
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    const unsubTg = subscribeActivityEvents(onActivated, onDeactivated);

    return () => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      unsubTg();
    };
  }, []);

  useEffect(() => {
    if (!enabled || !active) {
      return;
    }

    const controller = new AbortController();
    let consecutiveErrors = 0;

    const runLoop = async () => {
      while (!controller.signal.aborted) {
        const startedAt = Date.now();
        try {
          const nextState = await api.fetchState(revisionRef.current, controller.signal);
          if (controller.signal.aborted) break;
          consecutiveErrors = 0;
          setLastError(null);
          setConnection("live");
          if (nextState) {
            const unchanged = revisionRef.current === nextState.revision;
            revisionRef.current = nextState.revision;
            setState(nextState);
            if (unchanged) {
              const elapsed = Date.now() - startedAt;
              if (elapsed < minNoChangeDelayMs) {
                await sleepWithSignal(minNoChangeDelayMs - elapsed, controller.signal);
              }
            }
          } else {
            const elapsed = Date.now() - startedAt;
            if (elapsed < minNoChangeDelayMs) {
              await sleepWithSignal(minNoChangeDelayMs - elapsed, controller.signal);
            }
          }
        } catch (err: unknown) {
          if (controller.signal.aborted) break;
          const apiErr = err instanceof ApiError ? err : null;
          if (apiErr?.code === "cancelled") break;
          if (apiErr?.code === "session-expired" || apiErr?.status === 401) {
            setConnection("offline");
            break;
          }

          if (apiErr?.code === "circuit-open" || client.breaker.getSnapshot().status === "open") {
            setConnection("offline");
            setLastError(apiErr?.message ?? "No connection to your computer.");
            const waitMs = Math.max(500, client.breaker.getRemainingSeconds() * 1000);
            try {
              await sleepWithSignal(waitMs, controller.signal);
            } catch {
              break;
            }
            continue;
          }

          consecutiveErrors += 1;
          setConnection("reconnecting");
          setLastError(apiErr?.message ?? "Reconnecting...");
          const delayMs = computeBackoffMs(consecutiveErrors - 1);
          try {
            await sleepWithSignal(delayMs, controller.signal);
          } catch {
            break;
          }
        }
      }
    };

    void runLoop();

    return () => {
      controller.abort();
    };
  }, [active, api, client, enabled, minNoChangeDelayMs, wakeCounter]);

  const tryNow = useCallback(() => {
    client.tryNow();
    setBreakerOpen(false);
    setRetryInSeconds(0);
    setConnection("reconnecting");
    setWakeCounter((c) => c + 1);
  }, [client]);

  const forceRefresh = useCallback(() => {
    revisionRef.current = undefined;
    setWakeCounter((c) => c + 1);
  }, []);

  const upsertApproval = useCallback((approval: Approval) => {
    setState((prev) => {
      if (!prev) return prev;
      const exists = prev.approvals.some((a) => a.id === approval.id);
      const approvals = exists
        ? prev.approvals.map((a) => (a.id === approval.id ? approval : a))
        : [approval, ...prev.approvals];
      return { ...prev, approvals };
    });
  }, []);

  return {
    state,
    connection,
    breakerOpen,
    retryInSeconds,
    lastError,
    tryNow,
    upsertApproval,
    forceRefresh,
  };
}
