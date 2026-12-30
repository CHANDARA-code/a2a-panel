import { useCallback, useState } from "react";
import type { MiniAppApi } from "../api/calls";
import { ApiError } from "../api/resilience";
import { useServerNow } from "../state/serverClock";
import { useWatched } from "../state/useWatched";
import type { Approval, Task, TaskDetailResponse } from "../types";
import { formatDuration, statusLabel } from "./format";
import { LiveText } from "./LiveText";

export interface TaskDetailScreenProps {
  taskId: string;
  summary: Task | undefined;
  api: MiniAppApi;
  onBack: () => void;
  onApprovalCreated: (approval: Approval) => void;
}

const PROMPT_COLLAPSE_LIMIT = 240;
const isRunning = ({ task }: TaskDetailResponse) => task.status === "running";

export function TaskDetailScreen({
  taskId,
  summary,
  api,
  onBack,
  onApprovalCreated,
}: TaskDetailScreenProps) {
  const [promptExpanded, setPromptExpanded] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);

  const load = useCallback(
    (after: string | undefined, signal: AbortSignal) => api.fetchTaskDetail(taskId, after, signal),
    [api, taskId],
  );
  const { value, error, loading } = useWatched<TaskDetailResponse>({
    load,
    keepWatching: isRunning,
    refreshKey: summary?.status,
  });
  const detail = value?.task ?? null;

  const currentStatus = detail?.status ?? summary?.status ?? "running";

  const nowMs = useServerNow({ running: currentStatus === "running" });

  const handleStopTask = async () => {
    if (stopping) return;
    setStopping(true);
    setStopError(null);
    try {
      const approval = await api.createRequest({
        kind: "cancel-task",
        params: { taskId },
      });
      onApprovalCreated(approval);
    } catch (err: unknown) {
      setStopError(err instanceof ApiError ? err.message : "Could not create stop request.");
    } finally {
      setStopping(false);
    }
  };

  const task = detail ?? summary;
  const promptText = detail?.prompt ?? "";
  const isLongPrompt = promptText.length > PROMPT_COLLAPSE_LIMIT;
  const displayedPrompt =
    isLongPrompt && !promptExpanded ? `${promptText.slice(0, PROMPT_COLLAPSE_LIMIT)}...` : promptText;
  const canStop = Boolean(task && (task.cancellable || task.status === "running"));

  return (
    <div className="screen detail-screen">
      <div className="detail-header">
        <button type="button" className="btn-ghost back-btn" onClick={onBack}>
          Back
        </button>
        <h1 className="detail-title">{task ? task.role : "Task"}</h1>
        {task ? <span className={`pill pill-${task.status}`}>{statusLabel(task.status)}</span> : null}
      </div>

      {loading && !detail ? <p className="hint-text">Loading task...</p> : null}
      {error ? (
        <div className="banner banner-error" role="alert">
          {error.message}
        </div>
      ) : null}

      {task ? (
        <section className="card">
          <dl className="facts-list">
            <div className="fact-row">
              <dt>Status</dt>
              <dd>{statusLabel(task.status)}</dd>
            </div>
            <div className="fact-row">
              <dt>Role</dt>
              <dd>{task.role}</dd>
            </div>
            <div className="fact-row">
              <dt>Account</dt>
              <dd>
                {task.account} ({task.provider})
              </dd>
            </div>
            <div className="fact-row">
              <dt>Duration</dt>
              <dd>{formatDuration(task.startedAt, task.finishedAt, nowMs)}</dd>
            </div>
            {detail?.workspace ? (
              <div className="fact-row">
                <dt>Workspace</dt>
                <dd className="wrap-anywhere">{detail.workspace}</dd>
              </div>
            ) : null}
          </dl>
        </section>
      ) : null}

      {detail?.error || summary?.error ? (
        <section className="card card-error" role="alert">
          <h2 className="section-title">Error</h2>
          <p className="wrap-anywhere">{detail?.error ?? summary?.error}</p>
        </section>
      ) : null}

      {detail ? (
        <section className="card">
          <div className="card-header-row">
            <h2 className="section-title">Prompt</h2>
            {isLongPrompt ? (
              <button
                type="button"
                className="btn-link"
                aria-expanded={promptExpanded}
                onClick={() => setPromptExpanded((v) => !v)}
              >
                {promptExpanded ? "Show less" : "Show full prompt"}
              </button>
            ) : null}
          </div>
          <p className="prompt-text">{displayedPrompt}</p>
        </section>
      ) : null}

      {detail ? (
        <section className="card">
          <h2 className="section-title">Log</h2>
          <LiveText label="Task log" text={detail.log || "No log output yet."} />
        </section>
      ) : null}

      {stopError ? (
        <div className="banner banner-error" role="alert">
          {stopError}
        </div>
      ) : null}

      {canStop ? (
        <div className="action-footer">
          <button
            type="button"
            className="btn-danger btn-full"
            disabled={stopping}
            onClick={handleStopTask}
          >
            {stopping ? "Creating request..." : "Stop task"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
