import { useState } from "react";
import type { MiniAppApi } from "../api/calls";
import { useRequest } from "../state/useRequest";
import type { Approval, Session, SessionActionKind } from "../types";
import { RenameForm } from "./RenameForm";

export interface SessionActionsProps {
  session: Session;
  api: MiniAppApi;
  onApprovalCreated: (approval: Approval) => void;
  onRenamed: () => void;
  onLocked: () => void;
}

const ACTIONS: { kind: SessionActionKind; label: string; offered: (session: Session) => boolean }[] = [
  { kind: "session-interrupt", label: "Interrupt", offered: ({ state }) => state === "working" || state === "blocked" },
  { kind: "session-stop", label: "Stop", offered: ({ state }) => state !== "stopped" },
  { kind: "session-resume", label: "Start again", offered: ({ state, resumable }) => state === "stopped" && resumable },
  { kind: "session-remove", label: "Delete", offered: ({ state }) => state === "stopped" },
];

export function SessionActions({ session, api, onApprovalCreated, onRenamed, onLocked }: SessionActionsProps) {
  const { busyKind, error, send } = useRequest({ api, onCreated: onApprovalCreated, onLocked });
  const [renaming, setRenaming] = useState(false);

  return (
    <section className="card">
      <div className="action-row" role="group" aria-label="Actions for this session">
        {ACTIONS.filter(({ offered }) => offered(session)).map(({ kind, label }) => (
          <button
            key={kind}
            type="button"
            className="btn-secondary"
            disabled={busyKind !== null}
            onClick={() => void send({ kind, params: { sessionId: session.id } })}
          >
            {label}
          </button>
        ))}
        <button
          type="button"
          className="btn-secondary"
          aria-expanded={renaming}
          onClick={() => setRenaming((before) => !before)}
        >
          Rename
        </button>
      </div>
      {renaming ? (
        <RenameForm
          id="session-new-name"
          current={session.name}
          onSave={(name) => api.renameSession(session.id, name)}
          onSaved={() => {
            setRenaming(false);
            onRenamed();
          }}
          onLocked={onLocked}
        />
      ) : null}
      {error ? (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      ) : null}
    </section>
  );
}
