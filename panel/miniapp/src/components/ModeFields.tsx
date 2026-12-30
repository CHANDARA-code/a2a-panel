import { useState } from "react";
import { effortLabel, effortsOf, modeOf, modesOf } from "../../../src/agentModes";
import type { AgentTool, Autonomy, Effort } from "../types";

export interface ModeFieldsProps {
  id: string;
  kind: AgentTool;
  autonomy: Autonomy;
  effort: Effort | null;
  running?: boolean;
  onAutonomy: (value: Autonomy) => void;
  onEffort: (value: Effort | null) => void;
}

export function ModeFields({
  id,
  kind,
  autonomy,
  effort,
  running = false,
  onAutonomy,
  onEffort,
}: ModeFieldsProps) {
  const [open, setOpen] = useState(false);
  const current = modeOf(kind, autonomy, running);

  return (
    <div className="mode-field">
      <button
        type="button"
        className="mode-current"
        aria-expanded={open}
        aria-controls={open ? `${id}-choices` : undefined}
        onClick={() => setOpen((before) => !before)}
      >
        <span className="mode-text">
          <span className="mode-label">{`Mode: ${current.label}`}</span>
          <span className="hint-text">{current.hint}</span>
          <span className="hint-text">{`Effort: ${effortLabel(effort)}`}</span>
        </span>
        <span className="mode-toggle">{open ? "Close" : "Change"}</span>
      </button>
      {open ? (
        <div id={`${id}-choices`} className="form-stack">
          <fieldset className="mode-list">
            <legend>The agent may</legend>
            {modesOf(kind, running).map((mode) => (
              <label
                key={mode.id}
                className={`mode-option ${mode.id === current.id ? "mode-chosen" : ""}`}
              >
                <input
                  type="radio"
                  name={`${id}-mode`}
                  value={mode.id}
                  checked={mode.id === current.id}
                  onChange={() => onAutonomy(mode.id)}
                />
                <span className="mode-text">
                  <span className="mode-label">{mode.label}</span>
                  <span className="hint-text">{mode.hint}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <div className="field">
            <label htmlFor={`${id}-effort`}>Effort</label>
            <select
              id={`${id}-effort`}
              value={effort ?? ""}
              onChange={(e) => onEffort((e.target.value || null) as Effort | null)}
            >
              <option value="">{effortLabel(null)}</option>
              {effortsOf(kind).map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      ) : null}
    </div>
  );
}
