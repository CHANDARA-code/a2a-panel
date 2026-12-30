import { useEffect, useLayoutEffect, useRef, useState } from "react";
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
  onOpenSession: (sessionId: string) => void;
}

const SETTLE_MS = 600;

const OUTCOMES: Partial<Record<Approval["state"], string>> = {
  executing: "Approved",
  done: "Approved",
  failed: "Approved, but it failed",
  rejected: "Rejected",
  expired: "Expired",
  withdrawn: "No longer needed",
};

interface CardNotice {
  type: "error" | "changed";
  text: string;
}

interface DecisionFeedback {
  approval: Approval;
  decision: "approve" | "reject";
}

function describeOutcome({ state, title }: Approval, decision: "approve" | "reject"): string {
  const approved = state === "executing" || state === "done" || state === "failed";
  const asWanted = decision === "approve" ? approved : state === "rejected";
  return `${asWanted ? "" : "Already decided. "}${OUTCOMES[state] ?? "Waiting"}: ${title}`;
}

function newestFirst(list: Approval[], when: (item: Approval) => string): Approval[] {
  return [...list].sort((a, b) => Date.parse(when(b)) - Date.parse(when(a)));
}

type ResultLinksProps = Pick<ApprovalsScreenProps, "onOpenTask" | "onOpenRun" | "onOpenSession"> & {
  result: Approval["result"];
};

function ResultLinks({ result, onOpenTask, onOpenRun, onOpenSession }: ResultLinksProps) {
  const links = [
    { id: result?.taskId, label: "Open task", open: onOpenTask },
    { id: result?.runId, label: "Open team run", open: onOpenRun },
    { id: result?.sessionId, label: "Open session", open: onOpenSession },
  ];
  return links.map(({ id, label, open }) =>
    id ? (
      <button key={label} type="button" className="btn-link" onClick={() => open(id)}>
        {label}
      </button>
    ) : null,
  );
}

export function ApprovalsScreen({
  approvals,
  api,
  onApprovalUpdated,
  onOpenTask,
  onOpenRun,
  onOpenSession,
}: ApprovalsScreenProps) {
  const [busyAction, setBusyAction] = useState<Record<string, "approve" | "reject">>({});
  const inFlightRef = useRef<Set<string>>(new Set());
  const [notices, setNotices] = useState<Record<string, CardNotice>>({});
  const [feedback, setFeedback] = useState<DecisionFeedback | null>(null);
  const [confirmApproval, setConfirmApproval] = useState<Approval | null>(null);

  const pending = newestFirst(approvals.filter((a) => a.state === "pending"), (a) => a.createdAt);
  const history = newestFirst(approvals.filter((a) => a.state !== "pending"), (a) => a.decidedAt ?? a.createdAt);

  const nowMs = useServerNow({ running: pending.length > 0 });

  const shown = feedback
    ? (history.find((item) => item.id === feedback.approval.id) ?? feedback.approval)
    : null;

  const cardsRef = useRef<HTMLDivElement>(null);
  const placesRef = useRef<Map<string, { top: number; movedAt: number }> | null>(null);
  const layoutKey = `${shown?.id ?? ""}|${shown?.state ?? ""}|${pending.map(({ id }) => id).join()}`;

  useLayoutEffect(() => {
    const known = placesRef.current;
    const places = new Map<string, { top: number; movedAt: number }>();
    for (const card of cardsRef.current?.querySelectorAll<HTMLElement>("[data-request]") ?? []) {
      const id = card.dataset.request ?? "";
      const before = known?.get(id);
      const top = card.offsetTop;
      const movedAt = known ? Date.now() : 0;
      places.set(id, before && before.top === top ? before : { top, movedAt });
    }
    placesRef.current = places;
  }, [layoutKey]);

  const justMoved = ({ id }: Approval) =>
    Date.now() - (placesRef.current?.get(id)?.movedAt ?? 0) < SETTLE_MS;

  const canDecide = (approval: Approval) => {
    if (inFlightRef.current.has(approval.id)) return false;
    if (!justMoved(approval)) return true;
    setNotices((prev) => ({
      ...prev,
      [approval.id]: { type: "changed", text: "The list just moved. Check this request and tap again." },
    }));
    return false;
  };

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
      setFeedback({ approval: updated, decision });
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
          setFeedback({ approval: err.approval, decision });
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
    if (!canDecide(approval)) return;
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
    if (!canDecide(approval)) return;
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
      {feedback && shown ? (
        <section
          className={`card feedback-card ${shown.state === "failed" ? "feedback-card-failed" : ""}`}
          aria-live="polite"
        >
          <p className="feedback-text">{describeOutcome(shown, feedback.decision)}</p>
          {shown.state === "failed" && shown.error ? (
            <p className="feedback-error">{shown.error}</p>
          ) : null}
          <div className="feedback-actions">
            <ResultLinks result={shown.result} onOpenTask={onOpenTask} onOpenRun={onOpenRun} onOpenSession={onOpenSession} />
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
          <div className="card-stack" ref={cardsRef}>
            {pending.map((approval) => {
              const countdown = formatCountdown(approval.expiresAt, nowMs);
              const activeBusy = busyAction[approval.id];
              const isBusy = Boolean(activeBusy);
              const notice = notices[approval.id];
              return (
                <article
                  key={approval.id}
                  data-request={approval.id}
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

                  {approval.onlyInPanel ? (
                    <p className="hint-text">You can approve this only in the panel on your computer.</p>
                  ) : null}

                  <div className="button-row">
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={isBusy}
                      onClick={() => void handleRejectClick(approval)}
                    >
                      {activeBusy === "reject" ? "Sending..." : "Reject"}
                    </button>
                    {approval.onlyInPanel ? null : (
                      <button
                        type="button"
                        className={approval.risk === "high" ? "btn-danger" : "btn-primary"}
                        disabled={isBusy || countdown.expired}
                        onClick={() => void handleApproveClick(approval)}
                      >
                        {activeBusy === "approve" ? "Sending..." : "Approve"}
                      </button>
                    )}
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
                {item.result?.taskId || item.result?.runId || item.result?.sessionId ? (
                  <div className="history-links">
                    <ResultLinks result={item.result} onOpenTask={onOpenTask} onOpenRun={onOpenRun} onOpenSession={onOpenSession} />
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
