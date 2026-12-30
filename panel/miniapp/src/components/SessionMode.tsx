import { useState } from "react";
import { modeOf } from "../../../src/agentModes";
import type { MiniAppApi } from "../api/calls";
import { useRequest } from "../state/useRequest";
import type { AgentTool, Approval, Autonomy, Effort, Session } from "../types";
import { ModeFields } from "./ModeFields";

export interface SessionModeProps {
  session: Session;
  kind: AgentTool;
  api: MiniAppApi;
  onApprovalCreated: (approval: Approval) => void;
  onLocked: () => void;
}

export function SessionMode({ session, kind, api, onApprovalCreated, onLocked }: SessionModeProps) {
  const { busyKind, error, send } = useRequest({ api, onCreated: onApprovalCreated, onLocked });
  const [chosenMode, setChosenMode] = useState<Autonomy | null>(null);
  const [chosenEffort, setChosenEffort] = useState<Effort | null | undefined>(undefined);

  const now = modeOf(kind, session.autonomy, true).id;
  const autonomy = chosenMode ?? now;
  const effort = chosenEffort === undefined ? session.effort : chosenEffort;
  const newMode = autonomy !== now;
  const newEffort = effort !== session.effort;

  const handleChange = () => {
    void send(
      {
        kind: "session-mode",
        params: { sessionId: session.id, ...(newMode ? { autonomy } : {}), ...(newEffort ? { effort } : {}) },
      },
      () => {
        setChosenMode(null);
        setChosenEffort(undefined);
      },
    );
  };

  return (
    <section className="card form-stack" aria-label="Mode of this session">
      <ModeFields
        id="session-mode"
        kind={kind}
        autonomy={autonomy}
        effort={effort}
        running
        onAutonomy={setChosenMode}
        onEffort={setChosenEffort}
      />
      {error ? (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      ) : null}
      {newMode || newEffort ? (
        <button
          type="button"
          className="btn-primary btn-full"
          disabled={busyKind !== null}
          onClick={handleChange}
        >
          {busyKind ? "Creating request..." : "Change it"}
        </button>
      ) : null}
    </section>
  );
}
