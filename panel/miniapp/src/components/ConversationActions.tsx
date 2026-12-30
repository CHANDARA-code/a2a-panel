import { useState } from "react";
import type { MiniAppApi } from "../api/calls";
import { useRequest } from "../state/useRequest";
import type { Approval, Conversation } from "../types";
import { RenameForm } from "./RenameForm";

export interface ConversationActionsProps {
  talk: Conversation;
  api: MiniAppApi;
  onApprovalCreated: (approval: Approval) => void;
  onRenamed: () => void;
  onLocked: () => void;
}

export function ConversationActions({ talk, api, onApprovalCreated, onRenamed, onLocked }: ConversationActionsProps) {
  const { busyKind, error, send } = useRequest({ api, onCreated: onApprovalCreated, onLocked });
  const [renaming, setRenaming] = useState(false);

  if (talk.tool === "agy") {
    return (
      <section className="card">
        <p className="hint-text">Antigravity conversations can only be renamed or deleted in Antigravity itself.</p>
      </section>
    );
  }

  return (
    <section className="card">
      <div className="action-row" role="group" aria-label="Actions for this conversation">
        <button
          type="button"
          className="btn-secondary"
          aria-expanded={renaming}
          onClick={() => setRenaming((before) => !before)}
        >
          Rename
        </button>
        <button
          type="button"
          className="btn-secondary"
          disabled={Boolean(talk.openIn) || busyKind !== null}
          onClick={() =>
            void send({ kind: "conversation-remove", params: { tool: talk.tool, conversationId: talk.id } })
          }
        >
          Delete
        </button>
      </div>
      {talk.openIn ? <p className="hint-text">{`Close it in ${talk.openIn} before you delete it.`}</p> : null}
      {renaming ? (
        <RenameForm
          id="conversation-new-name"
          current={talk.title}
          onSave={(name) => api.renameConversation(talk.tool, talk.id, name)}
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
