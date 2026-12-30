import { useCallback, useRef, useState } from "react";
import type { MiniAppApi } from "../api/calls";
import { ApiError } from "../api/resilience";
import type { Approval, RequestPayload } from "../types";

export interface UseRequestOptions {
  api: MiniAppApi;
  onCreated: (approval: Approval) => void;
  onLocked: () => void;
}

export function isLockedError(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 423 || err.code === "locked");
}

export function useRequest({ api, onCreated, onLocked }: UseRequestOptions) {
  const [busyKind, setBusyKind] = useState<RequestPayload["kind"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const send = useCallback(
    async (payload: RequestPayload, onSent?: () => void) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setBusyKind(payload.kind);
      setError(null);
      try {
        const approval = await api.createRequest(payload);
        onSent?.();
        onCreated(approval);
      } catch (err: unknown) {
        if (isLockedError(err)) onLocked();
        else setError(err instanceof ApiError ? err.message : "Could not create the request.");
      } finally {
        inFlight.current = false;
        setBusyKind(null);
      }
    },
    [api, onCreated, onLocked],
  );

  return { busyKind, error, send };
}
