import { useCallback, useEffect } from "react";
import type { MiniAppApi } from "../api/calls";
import { useKept } from "../state/keptValues";
import { useServerNow } from "../state/serverClock";
import { useWatched } from "../state/useWatched";
import type { Conversation, ConversationListResponse } from "../types";
import { formatAge } from "./format";

const AGE_REFRESH_MS = 30_000;
const always = () => true;

export interface ConversationListProps {
  api: MiniAppApi;
  onOpen: (conversation: Conversation) => void;
}

export function ConversationList({ api, onOpen }: ConversationListProps) {
  const [known, setKnown] = useKept<Conversation[] | null>("conversations", null);
  const load = useCallback(
    (after: string | undefined, signal: AbortSignal) => api.fetchConversations(after, signal),
    [api],
  );
  const { value, error, reload } = useWatched<ConversationListResponse>({ load, keepWatching: always });
  const nowMs = useServerNow({ intervalMs: AGE_REFRESH_MS });

  useEffect(() => {
    if (value) setKnown(value.conversations);
  }, [setKnown, value]);

  const conversations = value?.conversations ?? known;

  return (
    <section className="section-group" aria-label="On this computer">
      <h2 className="section-heading">
        On this computer{conversations ? ` (${conversations.length})` : ""}
      </h2>
      <p className="hint-text">
        Your own Claude Code, Codex and Antigravity conversations from the terminal and VS Code.
      </p>
      {error ? (
        <div className="banner banner-error" role="alert">
          {error.message}
          <button type="button" className="btn-link" onClick={reload}>
            Try again
          </button>
        </div>
      ) : null}
      {!conversations ? (
        error ? null : <p className="hint-text">Looking for conversations...</p>
      ) : conversations.length === 0 ? (
        <section className="card empty-state">
          <p className="hint-text">No conversations on this computer yet.</p>
        </section>
      ) : (
        <ul className="item-list">
          {conversations.map((talk) => (
            <li key={`${talk.tool}-${talk.id}`}>
              <button type="button" className="list-card" onClick={() => onOpen(talk)}>
                <div className="list-card-top">
                  <span className="item-title">{talk.title}</span>
                  {talk.openIn ? (
                    <span className={`pill ${talk.working ? "pill-working" : ""}`}>
                      {talk.working ? "Working" : "Open"}
                    </span>
                  ) : null}
                </div>
                <div className="list-card-meta">
                  <span>{talk.toolName}</span>
                  <span>{talk.folderName}</span>
                  <span>{talk.openIn ? `in ${talk.openIn}` : formatAge(talk.updatedAt, nowMs)}</span>
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
