import { useEffect, useRef, useState } from "react";
import type { MiniAppApi } from "../api/calls";
import { ApiError } from "../api/resilience";
import {
  canUseNativeConfirm,
  showNativeConfirm,
  triggerHapticNotification,
} from "../telegram";
import { useServerNow } from "../state/serverClock";
import type { Approval } from "../types";
import { formatCountdown, formatShortTime, statusLabel } from "./format";

export interface ApprovalsScreenProps {
  approvals: Approval[];
  api: MiniAppApi;
  onApprovalUpdated: (approval: Approval) => void;
  onOpenTask: (taskId: string) => void;
  onOpenRun: (runId: string) => void;
}

interface CardNotice {
  type: "info" | "error" | "changed";
  text: string;
}

interface DecisionFeedback {
  approval: Approval;
  text: string;
}

function sortNewestFirst(list: Approval[]): Approval[] {
  return [...list].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export function ApprovalsScreen({
  approvals,
  api,
  onApprovalUpdated,
  onOpenTask,
  onOpenRun,
}: ApprovalsScreenProps) {
  const [busyAction, setBusyAction] = useState<Record<string, "approve" | "reject">>({});
  const inFlightRef = useRef<Set<string>>(new Set());
  const [notices, setNotices] = useState<Record<string, CardNotice>>({});
  const [feedback, setFeedback] = useState<DecisionFeedback | null>(null);
  const [confirmApproval, setConfirmApproval] = useState<Approval | null>(null);

  const pending = sortNewestFirst(approvals.filter((a) => a.state === "pending"));
  const history = sortNewestFirst(approvals.filter((a) => a.state !== "pending"));

  const nowMs = useServerNow({ running: pending.length > 0 });

  const sendDecision = async (approval: Approval, decision: "approve" | "reject") => {
    if (inFlightRef.current.has(approval.id)) return;
    inFlightRef.current.add(approval.id);
    setBusyAction((prev) => ({ ...prev, [approval.id]: decision }));
    setNotices((prev) => {
      const next = { ...prev };
      delete next[approval.id];
      return next;
    });

    try {
      const updated = await api.decideApproval(approval.id, decision, approval.fingerprint);
      onApprovalUpdated(updated);
      const failed = updated.state === "failed";
      triggerHapticNotification(failed ? "error" : decision === "approve" ? "success" : "warning");
      const outcome = failed ? "Approved, but it failed" : decision === "approve" ? "Approved" : "Rejected";
      setFeedback({ approval: updated, text: `${outcome}: ${updated.title}` });
    } catch (err: unknown) {
      triggerHapticNotification("error");
      if (err instanceof ApiError && err.status === 409 && err.approval) {
        onApprovalUpdated(err.approval);
        if (err.code === "changed") {
          setNotices((prev) => ({
            ...prev,
            [err.approval!.id]: {
              type: "changed",
              text: "This request changed. Check it again.",
            },
          }));
        } else {
          setNotices((prev) => ({
            ...prev,
            [err.approval!.id]: {
              type: "info",
              text: "This request was already decided.",
            },
          }));
        }
      } else {
        setNotices((prev) => ({
          ...prev,
          [approval.id]: {
            type: "error",
            text: err instanceof ApiError ? err.message : "Could not send your decision.",
          },
        }));
      }
    } finally {
      inFlightRef.current.delete(approval.id);
      setBusyAction((prev) => {
        const next = { ...prev };
        delete next[approval.id];
        return next;
      });
    }
  };

  useEffect(() => {
    if (!confirmApproval) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setConfirmApproval(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmApproval]);

  const handleApproveClick = async (approval: Approval) => {
    if (inFlightRef.current.has(approval.id)) return;
    if (approval.risk === "high") {
      if (canUseNativeConfirm()) {
        inFlightRef.current.add(approval.id);
        setBusyAction((prev) => ({ ...prev, [approval.id]: "approve" }));
        const confirmed = await showNativeConfirm(
          `High risk request: "${approval.title}". Approve this action?`,
        );
        inFlightRef.current.delete(approval.id);
        setBusyAction((prev) => {
          const next = { ...prev };
          delete next[approval.id];
          return next;
        });
        if (!confirmed) return;
        await sendDecision(approval, "approve");
        return;
      }
      setConfirmApproval(approval);
      return;
    }
    await sendDecision(approval, "approve");
  };

  const handleRejectClick = async (approval: Approval) => {
    if (inFlightRef.current.has(approval.id)) return;
    await sendDecision(approval, "reject");
  };

  const handleConfirmDialogApprove = async () => {
    const target = confirmApproval;
    setConfirmApproval(null);
    if (!target) return;
    await sendDecision(target, "approve");
  };

  return (
    <div className="screen">
      {feedback ? (
        <section
          className={`card feedback-card ${feedback.approval.state === "failed" ? "feedback-card-failed" : ""}`}
          aria-live="polite"
        >
          <p className="feedback-text">{feedback.text}</p>
          {feedback.approval.state === "failed" && feedback.approval.error ? (
            <p className="feedback-error">{feedback.approval.error}</p>
          ) : null}
          <div className="feedback-actions">
            {feedback.approval.result?.taskId ? (
              <button
                type="button"
                className="btn-link"
                onClick={() => onOpenTask(feedback.approval.result!.taskId!)}
              >
                Open task
              </button>
            ) : null}
            {feedback.approval.result?.runId ? (
              <button
                type="button"
                className="btn-link"
                onClick={() => onOpenRun(feedback.approval.result!.runId!)}
              >
                Open team run
              </button>
            ) : null}
            <button
              type="button"
              className="btn-ghost"
              onClick={() => setFeedback(null)}
            >
              Dismiss
            </button>
          </div>
        </section>
      ) : null}

      <section className="section-group" aria-label="Pending approvals">
        <h2 className="section-heading">Pending ({pending.length})</h2>
        {pending.length === 0 ? (
          <section className="card empty-state">
            <p className="hint-text">No requests waiting for approval.</p>
          </section>
        ) : (
          <div className="card-stack">
            {pending.map((approval) => {
              const countdown = formatCountdown(approval.expiresAt, nowMs);
              const activeBusy = busyAction[approval.id];
              const isBusy = Boolean(activeBusy);
              const notice = notices[approval.id];
              return (
                <article
                  key={approval.id}
                  className={`card approval-card ${approval.risk === "high" ? "approval-high-risk" : ""}`}
                  aria-label={approval.title}
                >
                  <div className="list-card-top">
                    <h3 className="approval-title">{approval.title}</h3>
                    <span
                      className={`risk-badge ${approval.risk === "high" ? "risk-high" : "risk-normal"}`}
                    >
                      {approval.risk === "high" ? "High risk" : "Normal risk"}
                    </span>
                  </div>

                  {notice ? (
                    <div
                      className={`banner ${notice.type === "error" ? "banner-error" : "banner-warn"}`}
                      role="alert"
                    >
                      {notice.text}
                    </div>
                  ) : null}

                  {approval.facts.length > 0 ? (
                    <dl className="facts-list">
                      {approval.facts.map((fact, idx) => (
                        <div className="fact-row" key={`${approval.id}-fact-${idx}`}>
                          <dt>{fact.label}</dt>
                          <dd className="wrap-anywhere">{fact.value}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : null}

                  {approval.details ? (
                    <div className="approval-details-wrap">
                      <div className="details-label">Details</div>
                      <pre className="details-box">{approval.details}</pre>
                    </div>
                  ) : null}

                  <div className="approval-meta">
                    <span>
                      Asked by {approval.requestedBy} at {formatShortTime(approval.createdAt)}
                    </span>
                    <span className={countdown.expired ? "text-danger" : "hint-text"}>
                      {countdown.label}
                    </span>
                  </div>

                  <div className="button-row">
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={isBusy}
                      onClick={() => void handleRejectClick(approval)}
                    >
                      {activeBusy === "reject" ? "Sending..." : "Reject"}
                    </button>
                    <button
                      type="button"
                      className={approval.risk === "high" ? "btn-danger" : "btn-primary"}
                      disabled={isBusy || countdown.expired}
                      onClick={() => void handleApproveClick(approval)}
                    >
                      {activeBusy === "approve" ? "Sending..." : "Approve"}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="section-group" aria-label="Approval history">
        <h2 className="section-heading">History</h2>
        {history.length === 0 ? (
          <section className="card empty-state">
            <p className="hint-text">No decided requests yet.</p>
          </section>
        ) : (
          <ul className="item-list">
            {history.map((item) => (
              <li key={item.id} className="card history-card">
                <div className="list-card-top">
                  <span className="item-title">{item.title}</span>
                  <span className={`pill pill-${item.state}`}>{statusLabel(item.state)}</span>
                </div>
                <div className="list-card-meta">
                  <span>
                    {item.decidedBy
                      ? `Decided by ${item.decidedBy}`
                      : `Asked by ${item.requestedBy}`}
                  </span>
                  <span>{formatShortTime(item.decidedAt ?? item.createdAt)}</span>
                </div>
                {item.error ? <p className="text-danger wrap-anywhere">{item.error}</p> : null}
                {item.result?.taskId || item.result?.runId ? (
                  <div className="history-links">
                    {item.result.taskId ? (
                      <button
                        type="button"
                        className="btn-link"
                        onClick={() => onOpenTask(item.result!.taskId!)}
                      >
                        Open task
                      </button>
                    ) : null}
                    {item.result.runId ? (
                      <button
                        type="button"
                        className="btn-link"
                        onClick={() => onOpenRun(item.result!.runId!)}
                      >
                        Open team run
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {confirmApproval ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={() => setConfirmApproval(null)}
        >
          <div
            className="modal-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="high-risk-confirm-title"
            aria-describedby="high-risk-confirm-desc"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="high-risk-confirm-title" className="section-title">
              Confirm high risk action
            </h2>
            <p id="high-risk-confirm-desc" className="wrap-anywhere">
              Are you sure you want to approve "{confirmApproval.title}"?
            </p>
            <div className="button-row">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setConfirmApproval(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-danger"
                onClick={() => void handleConfirmDialogApprove()}
              >
                Approve anyway
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
