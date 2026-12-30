import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { MiniAppApi } from "../api/calls";
import { ApiError } from "../api/resilience";
import { useDraft } from "../state/keptValues";
import { useWatched } from "../state/useWatched";
import type { Approval, Permissions, Session, SessionScreenResponse } from "../types";
import { statusLabel } from "./format";
import { LiveText } from "./LiveText";
import { UnlockForm } from "./UnlockForm";

export interface SessionDetailScreenProps {
  sessionId: string;
  summary: Session | undefined;
  permissions: Permissions;
  api: MiniAppApi;
  onBack: () => void;
  onApprovalCreated: (approval: Approval) => void;
  onStateRefresh: () => void;
}

const isOpen = ({ session }: SessionScreenResponse) => session.state !== "stopped";

export function SessionDetailScreen({
  sessionId,
  summary,
  permissions,
  api,
  onBack,
  onApprovalCreated,
  onStateRefresh,
}: SessionDetailScreenProps) {
  const [locked, setLocked] = useState(permissions.terminals === "locked");
  const [inputText, setInputText] = useDraft(`session.${sessionId}`);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const load = useCallback(
    (after: string | undefined, signal: AbortSignal) =>
      api.fetchSessionScreen(sessionId, after, signal),
    [api, sessionId],
  );
  const { value, error, loading, reload } = useWatched<SessionScreenResponse>({
    load,
    keepWatching: isOpen,
    enabled: permissions.terminals !== "off" && !locked,
    refreshKey: summary?.state,
  });
  const screenText = value?.text ?? "";
  const closedByServer = error?.status === 423 || error?.code === "locked";

  useEffect(() => {
    if (permissions.terminals === "locked" || closedByServer) setLocked(true);
  }, [closedByServer, permissions.terminals]);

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

  const activeSession = value?.session ?? summary;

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
                onClick={reload}
              >
                {loading ? "Refreshing..." : "Refresh"}
              </button>
            </div>
            {error ? (
              <div className="banner banner-error" role="alert">
                {error.message}
              </div>
            ) : null}
            <LiveText
              label="Session screen"
              text={loading && !screenText ? "Loading screen..." : screenText || "Screen is empty."}
            />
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
