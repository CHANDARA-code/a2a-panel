import { useState } from "react";
import { modeOf } from "../../../src/agentModes";
import type { MiniAppApi } from "../api/calls";
import { ApiError } from "../api/resilience";
import type { Conversation, Permissions, Session } from "../types";
import { ConversationList } from "./ConversationList";
import { kindLabel, statusLabel } from "./format";
import { UnlockForm } from "./UnlockForm";

export interface SessionsScreenProps {
  permissions: Permissions;
  sessions: Session[];
  api: MiniAppApi;
  onOpenSession: (sessionId: string) => void;
  onOpenConversation: (conversation: Conversation) => void;
  onNewSession: () => void;
  onStateRefresh: () => void;
}

export function SessionsScreen({
  permissions,
  sessions,
  api,
  onOpenSession,
  onOpenConversation,
  onNewSession,
  onStateRefresh,
}: SessionsScreenProps) {
  const [locking, setLocking] = useState(false);
  const [lockError, setLockError] = useState<string | null>(null);

  const handleLock = async () => {
    if (locking) return;
    setLocking(true);
    setLockError(null);
    try {
      await api.lockTerminals();
      onStateRefresh();
    } catch (err: unknown) {
      setLockError(err instanceof ApiError ? err.message : "Could not lock terminals.");
    } finally {
      setLocking(false);
    }
  };

  if (permissions.terminals === "off") {
    return (
      <div className="screen">
        <section className="card empty-state">
          <h2 className="section-title">Terminal sessions are off</h2>
          <p className="hint-text">
            Terminal access is turned off. You can turn it on in the panel under Settings.
          </p>
        </section>
      </div>
    );
  }

  if (permissions.terminals === "locked") {
    return (
      <div className="screen">
        <UnlockForm api={api} onUnlocked={onStateRefresh} />
      </div>
    );
  }

  return (
    <div className="screen">
      <div className="section-bar">
        <h2 className="section-heading">Sessions ({sessions.length})</h2>
        <button
          type="button"
          className="btn-secondary"
          disabled={locking}
          onClick={() => void handleLock()}
        >
          {locking ? "Locking..." : "Lock"}
        </button>
      </div>

      {lockError ? (
        <div className="banner banner-error" role="alert">
          {lockError}
        </div>
      ) : null}

      <button type="button" className="btn-primary btn-full" onClick={onNewSession}>
        New session
      </button>

      {sessions.length === 0 ? (
        <section className="card empty-state">
          <p className="hint-text">No sessions yet. Start one, or continue a conversation from the list below.</p>
        </section>
      ) : (
        <ul className="item-list">
          {sessions.map((session) => (
            <li key={session.id}>
              <button
                type="button"
                className="list-card"
                onClick={() => onOpenSession(session.id)}
              >
                <div className="list-card-top">
                  <span className="item-title">{session.name}</span>
                  <span className={`pill pill-${session.state}`}>{statusLabel(session.state)}</span>
                </div>
                {session.message ? <p className="item-preview">{session.message}</p> : null}
                <div className="list-card-meta">
                  <span>{kindLabel(session.kind)}</span>
                  {session.kind !== "shell" && session.autonomy ? (
                    <span>{modeOf(session.kind, session.autonomy, true).label}</span>
                  ) : null}
                  {session.folder ? <span>{session.folder}</span> : null}
                  {session.host ? <span>{session.host}</span> : null}
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}

      <ConversationList api={api} onOpen={onOpenConversation} />
    </div>
  );
}
