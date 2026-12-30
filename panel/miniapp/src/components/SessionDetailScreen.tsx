import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { MiniAppApi } from "../api/calls";
import { ApiError } from "../api/resilience";
import type { Approval, Permissions, Session } from "../types";
import { statusLabel } from "./format";
import { UnlockForm } from "./UnlockForm";

export interface SessionDetailScreenProps {
  sessionId: string;
  summary: Session | undefined;
  permissions: Permissions;
  api: MiniAppApi;
  onBack: () => void;
  onApprovalCreated: (approval: Approval) => void;
  onStateRefresh: () => void;
  onDirtyChange: (dirty: boolean) => void;
}

export function SessionDetailScreen({
  sessionId,
  summary,
  permissions,
  api,
  onBack,
  onApprovalCreated,
  onStateRefresh,
  onDirtyChange,
}: SessionDetailScreenProps) {
  const [session, setSession] = useState<Session | undefined>(summary);
  const [screenText, setScreenText] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [locked, setLocked] = useState(permissions.terminals === "locked");
  const [error, setError] = useState<string | null>(null);
  const [inputText, setInputText] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  useEffect(() => {
    onDirtyChange(inputText.trim().length > 0);
    return () => onDirtyChange(false);
  }, [inputText, onDirtyChange]);

  useEffect(() => {
    if (permissions.terminals === "locked") {
      setLocked(true);
    }
  }, [permissions.terminals]);

  const loadScreen = useCallback(
    async (signal?: AbortSignal) => {
      if (permissions.terminals === "off") {
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const res = await api.fetchSessionScreen(sessionId, signal);
        if (signal?.aborted) return;
        setSession(res.session);
        setScreenText(res.text);
        setLocked(false);
        setLoading(false);
      } catch (err: unknown) {
        if (signal?.aborted) return;
        setLoading(false);
        if (err instanceof ApiError && (err.status === 423 || err.code === "locked")) {
          setLocked(true);
          return;
        }
        setError(err instanceof ApiError ? err.message : "Could not load session screen.");
      }
    },
    [api, permissions.terminals, sessionId],
  );

  useEffect(() => {
    if (locked) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    void loadScreen(controller.signal);
    return () => controller.abort();
  }, [loadScreen, locked, summary?.state, summary?.message]);

  const handleSend = async (e: FormEvent) => {
    e.preventDefault();
    if (sending) return;
    const trimmed = inputText.trim();
    if (!trimmed) return;
    setSending(true);
    setSendError(null);
    try {
      const approval = await api.createRequest({
        kind: "session-send",
        params: { sessionId, text: trimmed },
      });
      setInputText("");
      onApprovalCreated(approval);
    } catch (err: unknown) {
      if (err instanceof ApiError && (err.status === 423 || err.code === "locked")) {
        setLocked(true);
      } else {
        setSendError(err instanceof ApiError ? err.message : "Could not create send request.");
      }
    } finally {
      setSending(false);
    }
  };

  const activeSession = session ?? summary;

  return (
    <div className="screen detail-screen">
      <div className="detail-header">
        <button type="button" className="btn-ghost back-btn" onClick={onBack}>
          Back
        </button>
        <h1 className="detail-title">{activeSession ? activeSession.name : "Session"}</h1>
        {activeSession ? (
          <span className={`pill pill-${activeSession.state}`}>
            {statusLabel(activeSession.state)}
          </span>
        ) : null}
      </div>

      {permissions.terminals === "off" ? (
        <section className="card">
          <p className="hint-text">
            Terminal access is turned off. You can turn it on in the panel under Settings.
          </p>
        </section>
      ) : locked ? (
        <UnlockForm
          api={api}
          onUnlocked={() => {
            setLocked(false);
            onStateRefresh();
          }}
        />
      ) : (
        <>
          <section className="card">
            <div className="card-header-row">
              <h2 className="section-title">Screen</h2>
              <button
                type="button"
                className="btn-secondary"
                disabled={loading}
                onClick={() => void loadScreen()}
              >
                {loading ? "Refreshing..." : "Refresh"}
              </button>
            </div>
            {error ? (
              <div className="banner banner-error" role="alert">
                {error}
              </div>
            ) : null}
            <pre className="mono-box" aria-label="Session screen">
              {loading && !screenText ? "Loading screen..." : screenText || "Screen is empty."}
            </pre>
          </section>

          <section className="card">
            <form className="form-stack" onSubmit={(e) => void handleSend(e)}>
              <div className="field">
                <label htmlFor="session-send-input">Send to this session</label>
                <input
                  id="session-send-input"
                  type="text"
                  value={inputText}
                  onChange={(e) => setInputText(e.target.value)}
                  placeholder="Type text to send after approval"
                />
              </div>
              {sendError ? (
                <div className="banner banner-error" role="alert">
                  {sendError}
                </div>
              ) : null}
              <button
                type="submit"
                className="btn-primary btn-full"
                disabled={sending || !inputText.trim()}
              >
                {sending ? "Creating request..." : "Send"}
              </button>
            </form>
          </section>
        </>
      )}
    </div>
  );
}
