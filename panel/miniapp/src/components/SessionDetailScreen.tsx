import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { MiniAppApi } from "../api/calls";
import { useDraft } from "../state/keptValues";
import { useRequest } from "../state/useRequest";
import { useWatched } from "../state/useWatched";
import type { Approval, Permissions, Session, SessionScreenResponse } from "../types";
import { statusLabel } from "./format";
import { KeyPad } from "./KeyPad";
import { LiveText } from "./LiveText";
import { SessionActions } from "./SessionActions";
import { SessionMode } from "./SessionMode";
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
  const { busyKind, error: sendError, send } = useRequest({
    api,
    onCreated: onApprovalCreated,
    onLocked: () => setLocked(true),
  });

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

  const handleSend = (e: FormEvent) => {
    e.preventDefault();
    const text = inputText.trim();
    if (!text) return;
    void send({ kind: "session-send", params: { sessionId, text } }, () => setInputText(""));
  };

  const activeSession = summary ?? value?.session;
  const gone = !summary && error?.status === 404;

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
          {gone ? (
            <section className="card empty-state">
              <p className="hint-text">{error.message}</p>
            </section>
          ) : (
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
          )}

          {gone || activeSession?.state === "stopped" ? null : (
            <section className="card">
              <form className="form-stack" onSubmit={handleSend}>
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
                  disabled={busyKind !== null || !inputText.trim()}
                >
                  {busyKind ? "Creating request..." : "Send"}
                </button>
              </form>
            </section>
          )}

          {activeSession?.state === "blocked" ? (
            <KeyPad
              sessionId={sessionId}
              api={api}
              onApprovalCreated={onApprovalCreated}
              onLocked={() => setLocked(true)}
            />
          ) : null}

          {activeSession && activeSession.kind !== "shell" ? (
            <SessionMode
              session={activeSession}
              kind={activeSession.kind}
              api={api}
              onApprovalCreated={onApprovalCreated}
              onLocked={() => setLocked(true)}
            />
          ) : null}

          {activeSession ? (
            <SessionActions
              session={activeSession}
              api={api}
              onApprovalCreated={onApprovalCreated}
              onRenamed={onStateRefresh}
              onLocked={() => setLocked(true)}
            />
          ) : null}
        </>
      )}
    </div>
  );
}
