import { useCallback, useEffect, useState } from "react";
import type { MiniAppApi } from "../api/calls";
import type { MiniAppApiClient } from "../api/client";
import { SESSION_EXPIRED_MESSAGE } from "../api/client";
import { ApiError } from "../api/resilience";
import { getInitData } from "../telegram";
import type { MiniAppUser } from "../types";

export type SessionPhase =
  | "outside-telegram"
  | "loading"
  | "ready"
  | "expired"
  | "denied"
  | "error";

export interface UseSessionResult {
  phase: SessionPhase;
  user: MiniAppUser | null;
  errorMessage: string | null;
  retry: () => void;
}

export function useSession(
  client: MiniAppApiClient,
  api: MiniAppApi,
  readInitData: () => string = getInitData,
): UseSessionResult {
  const [phase, setPhase] = useState<SessionPhase>(() =>
    readInitData() ? "loading" : "outside-telegram",
  );
  const [user, setUser] = useState<MiniAppUser | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    return client.onSessionExpired(() => {
      setPhase("expired");
      setErrorMessage(SESSION_EXPIRED_MESSAGE);
    });
  }, [client]);

  useEffect(() => {
    const initData = readInitData();
    if (!initData) {
      setPhase("outside-telegram");
      return;
    }

    let cancelled = false;
    setPhase("loading");
    setErrorMessage(null);

    api
      .signIn(initData)
      .then((session) => {
        if (cancelled) return;
        setUser(session.user);
        setPhase("ready");
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError) {
          if (err.status === 401 || err.code === "session-expired") {
            setPhase("expired");
            setErrorMessage(SESSION_EXPIRED_MESSAGE);
            return;
          }
          if (err.status === 403 || err.code === "not-allowed") {
            setPhase("denied");
            setErrorMessage(err.message);
            return;
          }
          setPhase("error");
          setErrorMessage(err.message);
          return;
        }
        setPhase("error");
        setErrorMessage("Could not sign in. Please try again.");
      });

    return () => {
      cancelled = true;
    };
  }, [api, attempt, readInitData]);

  const retry = useCallback(() => {
    client.tryNow();
    setAttempt((n) => n + 1);
  }, [client]);

  return { phase, user, errorMessage, retry };
}
