import { useEffect, useState } from "react";
import type { MiniAppApi } from "../api/calls";
import { ApiError } from "../api/resilience";
import type { Approval, Task, TaskDetail } from "../types";
import { formatDuration, statusLabel } from "./format";

export interface TaskDetailScreenProps {
  taskId: string;
  summary: Task | undefined;
  api: MiniAppApi;
  onBack: () => void;
  onApprovalCreated: (approval: Approval) => void;
}

const PROMPT_COLLAPSE_LIMIT = 240;

export function TaskDetailScreen({
  taskId,
  summary,
  api,
  onBack,
  onApprovalCreated,
}: TaskDetailScreenProps) {
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [promptExpanded, setPromptExpanded] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const summaryKey = summary
    ? `${summary.status}|${summary.finishedAt ?? ""}|${summary.preview}|${summary.error ?? ""}|${summary.cancellable}`
    : "";

  useEffect(() => {
    const controller = new AbortController();
    setLoading((prev) => (detail === null ? true : prev));
    setError(null);

    api
      .fetchTaskDetail(taskId, controller.signal)
      .then((nextDetail) => {
        if (!controller.signal.aborted) {
          setDetail(nextDetail);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLoading(false);
        setError(err instanceof ApiError ? err.message : "Could not load task details.");
      });

    return () => {
      controller.abort();
    };
  }, [api, taskId, summaryKey]);

  const currentStatus = detail?.status ?? summary?.status ?? "running";

  useEffect(() => {
    if (currentStatus !== "running") return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [currentStatus]);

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
          {error}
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
          <pre className="mono-box" aria-label="Task log">
            {detail.log || "No log output yet."}
          </pre>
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
