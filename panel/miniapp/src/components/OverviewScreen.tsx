import { useEffect, useState } from "react";
import type { Run, ServerInfo, Task } from "../types";
import { formatDuration, isActiveRunStatus, statusLabel } from "./format";

export interface OverviewScreenProps {
  server: ServerInfo;
  tasks: Task[];
  runs: Run[];
  onOpenTask: (taskId: string) => void;
  onOpenRun: (runId: string) => void;
}

export function OverviewScreen({
  server,
  tasks,
  runs,
  onOpenTask,
  onOpenRun,
}: OverviewScreenProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const runningTasks = tasks.filter((t) => t.status === "running");
  const finishedTasks = tasks.filter((t) => t.status !== "running");
  const activeRuns = runs.filter((r) => isActiveRunStatus(r.status));
  const finishedRuns = runs.filter((r) => !isActiveRunStatus(r.status));

  const hasActive = runningTasks.length > 0 || activeRuns.length > 0;
  const hasFinished = finishedTasks.length > 0 || finishedRuns.length > 0;
  const isEmpty = !hasActive && !hasFinished;

  return (
    <div className="screen">
      <section className="card server-line" aria-label="Server status">
        <div className="server-stat">
          <strong>
            {server.running} of {server.limit} running
          </strong>
        </div>
        <div className="server-meta">
          <span>v{server.version}</span>
          <span aria-hidden="true">·</span>
          <span>Up {formatDuration(server.startedAt, null, nowMs)}</span>
        </div>
      </section>

      {isEmpty ? (
        <section className="card empty-state">
          <h2 className="section-title">Nothing running yet</h2>
          <p className="hint-text">
            Open the New tab to start a coding agent or a team run. Pending requests appear in
            Approvals before anything starts.
          </p>
        </section>
      ) : null}

      {hasActive ? (
        <section className="section-group" aria-label="Running now">
          <h2 className="section-heading">Running now</h2>
          <ul className="item-list">
            {activeRuns.map((run) => (
              <li key={`run-${run.id}`}>
                <button
                  type="button"
                  className="list-card"
                  onClick={() => onOpenRun(run.id)}
                >
                  <div className="list-card-top">
                    <span className="item-title">{run.teamName}</span>
                    <span className={`pill pill-${run.status}`}>{statusLabel(run.status)}</span>
                  </div>
                  <p className="item-preview">{run.goal}</p>
                  <div className="list-card-meta">
                    <span>{run.tasks.length} tasks</span>
                    <span>{formatDuration(run.startedAt, null, nowMs)}</span>
                  </div>
                </button>
              </li>
            ))}
            {runningTasks.map((task) => (
              <li key={`task-${task.id}`}>
                <button
                  type="button"
                  className="list-card"
                  onClick={() => onOpenTask(task.id)}
                >
                  <div className="list-card-top">
                    <span className="item-title">{task.role}</span>
                    <span className={`pill pill-${task.status}`}>{statusLabel(task.status)}</span>
                  </div>
                  {task.preview ? <p className="item-preview">{task.preview}</p> : null}
                  <div className="list-card-meta">
                    <span>
                      {task.account} ({task.provider})
                    </span>
                    <span>{formatDuration(task.startedAt, null, nowMs)}</span>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {hasFinished ? (
        <section className="section-group" aria-label="Recent finished">
          <h2 className="section-heading">Finished</h2>
          <ul className="item-list">
            {finishedRuns.map((run) => (
              <li key={`run-${run.id}`}>
                <button
                  type="button"
                  className="list-card"
                  onClick={() => onOpenRun(run.id)}
                >
                  <div className="list-card-top">
                    <span className="item-title">{run.teamName}</span>
                    <span className={`pill pill-${run.status}`}>{statusLabel(run.status)}</span>
                  </div>
                  <p className="item-preview">{run.goal}</p>
                  <div className="list-card-meta">
                    <span>{run.tasks.length} tasks</span>
                    <span>{formatDuration(run.startedAt, run.finishedAt, nowMs)}</span>
                  </div>
                </button>
              </li>
            ))}
            {finishedTasks.map((task) => (
              <li key={`task-${task.id}`}>
                <button
                  type="button"
                  className="list-card"
                  onClick={() => onOpenTask(task.id)}
                >
                  <div className="list-card-top">
                    <span className="item-title">{task.role}</span>
                    <span className={`pill pill-${task.status}`}>{statusLabel(task.status)}</span>
                  </div>
                  {task.preview ? <p className="item-preview">{task.preview}</p> : null}
                  <div className="list-card-meta">
                    <span>
                      {task.account} ({task.provider})
                    </span>
                    <span>{formatDuration(task.startedAt, task.finishedAt, nowMs)}</span>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
