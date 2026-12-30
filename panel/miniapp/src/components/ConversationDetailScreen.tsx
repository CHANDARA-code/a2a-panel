import { useCallback, useState, type FormEvent } from "react";
import { effortOf, modeOf } from "../../../src/agentModes";
import type { MiniAppApi } from "../api/calls";
import { useDraft, useKept } from "../state/keptValues";
import { useRequest } from "../state/useRequest";
import { useWatched } from "../state/useWatched";
import type {
  AgentTool,
  Approval,
  Autonomy,
  Conversation,
  ConversationResponse,
  Effort,
  Permissions,
} from "../types";
import { ConversationActions } from "./ConversationActions";
import { LiveText } from "./LiveText";
import { ModeFields } from "./ModeFields";
import { UnlockForm } from "./UnlockForm";

export interface ConversationDetailScreenProps {
  tool: AgentTool;
  id: string;
  permissions: Permissions;
  api: MiniAppApi;
  onBack: () => void;
  onApprovalCreated: (approval: Approval) => void;
  onStateRefresh: () => void;
}

const always = () => true;

const WAY_BACK: Record<string, string> = {
  "VS Code": "Back at the computer, stop it here first and then write in the same tab.",
  "a terminal": 'Back at the computer, stop it here first and then run "claude --resume" in the same folder.',
};

const howItGoesOn = ({ tool, openIn, movable, working }: Conversation): string => {
  if (!openIn) {
    return tool === "claude"
      ? "The same conversation goes on as a session that you control from this page."
      : "The same conversation goes on here. If it is still open on your computer, close it there first.";
  }
  if (!movable) return `It is open in ${openIn}. A copy knows everything up to now and works in the same folder.`;
  const stops = working ? " Claude Code is working there right now, and that step stops." : "";
  return `It is open in ${openIn}. The same conversation moves here with everything it knows, and Claude Code ends there.${stops} ${WAY_BACK[openIn] ?? ""}`;
};

export function ConversationDetailScreen({
  tool,
  id,
  permissions,
  api,
  onBack,
  onApprovalCreated,
  onStateRefresh,
}: ConversationDetailScreenProps) {
  const unlocked = permissions.terminals === "unlocked";
  const [message, setMessage] = useDraft(`conversation.${id}`);
  const [chosenMode, setChosenMode] = useKept<Autonomy | null>(`conversation.mode.${id}`, null);
  const [chosenEffort, setChosenEffort] = useKept<Effort | null | undefined>(`conversation.effort.${id}`, undefined);
  const [locked, setLocked] = useState(false);
  const load = useCallback(
    (after: string | undefined, signal: AbortSignal) => api.fetchConversation(tool, id, after, signal),
    [api, id, tool],
  );
  const { value, error, loading, reload } = useWatched<ConversationResponse>({
    load,
    keepWatching: always,
    enabled: unlocked && !locked,
  });
  const { busyKind, error: sendError, send } = useRequest({
    api,
    onCreated: onApprovalCreated,
    onLocked: () => setLocked(true),
  });

  const talk = value?.conversation;
  const autonomy = modeOf(tool, chosenMode ?? talk?.autonomy).id;
  const effort = effortOf(tool, chosenEffort === undefined ? talk?.effort : chosenEffort);

  const continueHere = (copy: boolean) => {
    const prompt = message.trim();
    void send(
      {
        kind: "session-continue",
        params: { tool, conversationId: id, copy, autonomy, ...(effort ? { effort } : {}), ...(prompt ? { prompt } : {}) },
      },
      () => setMessage(""),
    );
  };

  const onlyCopy = Boolean(talk?.openIn && !talk.movable);
  const handleContinue = (e: FormEvent) => {
    e.preventDefault();
    continueHere(onlyCopy);
  };

  return (
    <div className="screen detail-screen">
      <div className="detail-header">
        <button type="button" className="btn-ghost back-btn" onClick={onBack}>
          Back
        </button>
        <h1 className="detail-title">{talk?.title ?? "Conversation"}</h1>
      </div>

      {!unlocked || locked ? (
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
            {talk ? (
              <div className="list-card-meta">
                <span>{talk.toolName}</span>
                <span>{talk.folderName}</span>
                {talk.openIn ? <span>{`open in ${talk.openIn}`}</span> : null}
                {talk.working ? <span>working now</span> : null}
              </div>
            ) : null}
            {error ? (
              <div className="banner banner-error" role="alert">
                {error.message}
                <button type="button" className="btn-link" onClick={reload}>
                  Try again
                </button>
              </div>
            ) : null}
            {value?.note ? <p className="hint-text">{value.note}</p> : null}
            <LiveText
              label="Conversation"
              text={loading && !value ? "Loading conversation..." : value?.text || "Nothing to show yet."}
            />
          </section>

          <section className="card">
            <h2 className="section-title">
              {onlyCopy ? "Continue a copy here" : talk?.openIn ? "Move it here" : "Continue here"}
            </h2>
            {talk ? <p className="hint-text">{howItGoesOn(talk)}</p> : null}
            <form className="form-stack" onSubmit={handleContinue}>
              <div className="field">
                <label htmlFor="conversation-message">Next message (optional)</label>
                <textarea
                  id="conversation-message"
                  rows={3}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="What should happen next?"
                />
              </div>
              <ModeFields
                id="conversation-mode"
                kind={tool}
                autonomy={autonomy}
                effort={effort}
                onAutonomy={setChosenMode}
                onEffort={setChosenEffort}
              />
              {sendError ? (
                <div className="banner banner-error" role="alert">
                  {sendError}
                </div>
              ) : null}
              <button type="submit" className="btn-primary btn-full" disabled={!talk || busyKind !== null}>
                {busyKind
                  ? "Creating request..."
                  : onlyCopy
                    ? "Continue a copy"
                    : talk?.openIn
                      ? "Move here and continue"
                      : "Continue"}
              </button>
              {talk?.openIn && talk.movable ? (
                <button
                  type="button"
                  className="btn-link"
                  disabled={busyKind !== null}
                  onClick={() => continueHere(true)}
                >
                  Leave it there and continue a copy
                </button>
              ) : null}
            </form>
          </section>

          {talk ? (
            <ConversationActions
              talk={talk}
              api={api}
              onApprovalCreated={onApprovalCreated}
              onRenamed={reload}
              onLocked={() => setLocked(true)}
            />
          ) : null}
        </>
      )}
    </div>
  );
}
