import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, computeBackoffMs, sleepWithSignal } from "../api/resilience";
import { useAwake } from "./useAwake";

const PAUSE_MS = 1000;
const MAX_RETRY_MS = 5000;
const AUTOMATIC = "";

interface Watched {
  revision: string;
}

export interface UseWatchedOptions<T extends Watched> {
  load: (after: string | undefined, signal: AbortSignal) => Promise<T | null>;
  keepWatching: (value: T) => boolean;
  enabled?: boolean;
  refreshKey?: string;
}

export interface UseWatchedResult<T extends Watched> {
  value: T | null;
  error: ApiError | null;
  loading: boolean;
  reload: () => void;
}

function toApiError(err: unknown): ApiError {
  return err instanceof ApiError
    ? err
    : new ApiError({ message: "Could not load this.", code: "unknown-error", status: 400 });
}

const isTemporary = ({ status }: ApiError) => status === 0 || status === 429 || status >= 500;

export function useWatched<T extends Watched>({
  load,
  keepWatching,
  enabled = true,
  refreshKey = "",
}: UseWatchedOptions<T>): UseWatchedResult<T> {
  const { active, wakes } = useAwake();
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [reloads, setReloads] = useState(0);
  const askedByPerson = useRef(true);
  const hasValue = useRef(false);
  const keepWatchingRef = useRef(keepWatching);
  keepWatchingRef.current = keepWatching;

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;

    const watch = async () => {
      let after = askedByPerson.current ? undefined : AUTOMATIC;
      let latest: T | null = null;
      let failures = 0;
      while (!signal.aborted) {
        const startedAt = Date.now();
        let pauseMs = 0;
        try {
          const next = await load(after, signal);
          if (signal.aborted) return;
          askedByPerson.current = false;
          failures = 0;
          setError(null);
          setLoading(false);
          if (next) {
            latest = next;
            after = next.revision;
            hasValue.current = true;
            setValue(next);
          }
          if (latest && !keepWatchingRef.current(latest)) return;
          pauseMs = PAUSE_MS - (Date.now() - startedAt);
        } catch (err: unknown) {
          if (signal.aborted) return;
          const problem = toApiError(err);
          if (!hasValue.current || !isTemporary(problem)) setError(problem);
          setLoading(false);
          if (!isTemporary(problem)) return;
          after = AUTOMATIC;
          pauseMs = Math.min(MAX_RETRY_MS, computeBackoffMs(failures++));
        }
        if (pauseMs > 0) await sleepWithSignal(pauseMs, signal).catch(() => {});
      }
    };
    void watch();

    return () => controller.abort();
  }, [active, enabled, load, refreshKey, reloads, wakes]);

  const reload = useCallback(() => {
    askedByPerson.current = true;
    setLoading(true);
    setReloads((count) => count + 1);
  }, []);

  return { value, error, loading, reload };
}
