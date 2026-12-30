import { useState } from "react";
import type { MiniAppApi } from "../api/calls";
import { useRequest } from "../state/useRequest";
import type { Approval, SessionKey } from "../types";

export interface KeyPadProps {
  sessionId: string;
  api: MiniAppApi;
  onApprovalCreated: (approval: Approval) => void;
  onLocked: () => void;
}

const KEYS: { key: SessionKey; label: string }[] = [
  { key: "up", label: "Up" },
  { key: "down", label: "Down" },
  { key: "left", label: "Left" },
  { key: "right", label: "Right" },
  { key: "tab", label: "Tab" },
  { key: "space", label: "Space" },
  { key: "enter", label: "Enter" },
  { key: "escape", label: "Esc" },
];
const MAX_KEYS = 12;
const labelOf = (key: SessionKey) => KEYS.find((item) => item.key === key)?.label;

export function KeyPad({ sessionId, api, onApprovalCreated, onLocked }: KeyPadProps) {
  const [keys, setKeys] = useState<SessionKey[]>([]);
  const { busyKind, error, send } = useRequest({ api, onCreated: onApprovalCreated, onLocked });

  return (
    <section className="card">
      <h2 className="section-title">Answer with keys</h2>
      <p className="hint-text">
        For a menu on the screen. If its choices have numbers, you can also send the number above.
      </p>
      <div className="key-row" role="group" aria-label="Keys">
        {KEYS.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            className="btn-secondary"
            disabled={keys.length >= MAX_KEYS}
            onClick={() => setKeys((before) => [...before, key])}
          >
            {label}
          </button>
        ))}
      </div>
      {keys.length ? (
        <p className="key-choice" aria-live="polite">
          {keys.map(labelOf).join(", ")}
        </p>
      ) : null}
      {error ? (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      ) : null}
      <div className="action-row">
        <button
          type="button"
          className="btn-primary"
          disabled={!keys.length || busyKind !== null}
          onClick={() => void send({ kind: "session-keys", params: { sessionId, keys } }, () => setKeys([]))}
        >
          {busyKind ? "Creating request..." : "Press these keys"}
        </button>
        <button type="button" className="btn-secondary" disabled={!keys.length} onClick={() => setKeys([])}>
          Clear
        </button>
      </div>
    </section>
  );
}
