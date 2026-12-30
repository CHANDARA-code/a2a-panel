import { useEffect, useState } from "react";
import type { MiniAppApi } from "../api/calls";
import { ApiError } from "../api/resilience";
import type { Approval, Run } from "../types";
import { formatDuration, isActiveRunStatus, statusLabel } from "./format";

export interface RunDetailScreenProps {
  run: Run | undefined;
  api: MiniAppApi;
  onBack: () => void;
  onApprovalCreated: (approval: Approval) => void;
}

export function RunDetailScreen({
  run,
  api,
  onBack,
  onApprovalCreated,
}: RunDetailScreenProps) {
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const active = Boolean(run && isActiveRunStatus(run.status));

  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);

  const handleStopRun = async () => {
    if (!run || stopping) return;
    setStopping(true);
    setStopError(null);
    try {
      const approval = await api.createRequest({
        kind: "cancel-run",
        params: { runId: run.id },
      });
      onApprovalCreated(approval);
    } catch (err: unknown) {
      setStopError(err instanceof ApiError ? err.message : "Could not create stop request.");
    } finally {
      setStopping(false);
    }
  };

  return (
    <div className="screen detail-screen">
      <div className="detail-header">
        <button type="button" className="btn-ghost back-btn" onClick={onBack}>
          Back
        </button>
        <h1 className="detail-title">{run ? run.teamName : "Team run"}</h1>
        {run ? <span className={`pill pill-${run.status}`}>{statusLabel(run.status)}</span> : null}
      </div>

      {!run ? (
        <section className="card">
          <p className="hint-text">This team run is no longer in the live list.</p>
        </section>
      ) : (
        <>
          <section className="card">
            <h2 className="section-title">Goal</h2>
            <p className="prompt-text">{run.goal}</p>
            <div className="list-card-meta">
              <span>Status: {statusLabel(run.status)}</span>
              <span>Duration: {formatDuration(run.startedAt, run.finishedAt, nowMs)}</span>
            </div>
          </section>

          {run.error ? (
            <section className="card card-error" role="alert">
              <h2 className="section-title">Error</h2>
              <p className="wrap-anywhere">{run.error}</p>
            </section>
          ) : null}

          <section className="section-group" aria-label="Team tasks">
            <h2 className="section-heading">Tasks ({run.tasks.length})</h2>
            {run.tasks.length === 0 ? (
              <section className="card">
                <p className="hint-text">No tasks in this run yet.</p>
              </section>
            ) : (
              <ul className="item-list">
                {run.tasks.map((task) => (
                  <li key={task.id} className="card task-step-card">
                    <div className="list-card-top">
                      <span className="item-title">{task.title}</span>
                      <span className={`pill pill-${task.status}`}>{statusLabel(task.status)}</span>
                    </div>
                    <div className="list-card-meta">
                      <span>
                        {task.role} · {task.assignee}
                      </span>
                      <span>
                        {task.tries} {task.tries === 1 ? "try" : "tries"}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {stopError ? (
            <div className="banner banner-error" role="alert">
              {stopError}
            </div>
          ) : null}

          {active ? (
            <div className="action-footer">
              <button
                type="button"
                className="btn-danger btn-full"
                disabled={stopping}
                onClick={handleStopRun}
              >
                {stopping ? "Creating request..." : "Stop run"}
              </button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
