import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Collapse,
  Drawer,
  Empty,
  Flex,
  Popconfirm,
  Skeleton,
  Tag,
  Tooltip,
  Typography,
  theme,
} from "antd";
import { CheckOutlined, CloseOutlined, FileTextOutlined, TeamOutlined } from "@ant-design/icons";
import { ApiError, api } from "../api";
import type { Approval, ApprovalDecision, ApprovalSource, ApprovalState } from "../api";
import { useServerEvent } from "../events";
import { formatAgo, formatDateTime } from "../format";

const SOURCE_LABELS: Record<ApprovalSource, string> = {
  agent: "Agent",
  "mini-app": "Telegram mini app",
  team: "Team plan",
  telegram: "Telegram",
  panel: "Panel",
};

const STATE_VIEW: Record<ApprovalState, { color: string; label: string }> = {
  pending: { color: "processing", label: "Waiting" },
  executing: { color: "processing", label: "Running" },
  done: { color: "success", label: "Approved" },
  failed: { color: "error", label: "Failed" },
  rejected: { color: "warning", label: "Rejected" },
  expired: { color: "default", label: "Expired" },
  withdrawn: { color: "default", label: "Withdrawn" },
};

function sortNewestFirst(items: Approval[], useDecided = false): Approval[] {
  return [...items].sort((a, b) => {
    const timeA = useDecided ? (a.decidedAt ?? a.createdAt) : a.createdAt;
    const timeB = useDecided ? (b.decidedAt ?? b.createdAt) : b.createdAt;
    return String(timeB ?? "").localeCompare(String(timeA ?? ""));
  });
}

function formatRequester(approval: Approval): string {
  const sourceLabel = SOURCE_LABELS[approval.source] ?? approval.source;
  const who = approval.requestedBy?.trim();
  if (!who || who.toLowerCase() === sourceLabel.toLowerCase()) return sourceLabel;
  return `${sourceLabel} · ${who}`;
}

function remainingSeconds(expiresAt: string, now: number): number {
  const target = new Date(expiresAt).getTime();
  if (Number.isNaN(target)) return 0;
  return Math.max(0, Math.ceil((target - now) / 1000));
}

function formatTimeLeft(seconds: number): string {
  if (seconds <= 0) return "Expired";
  if (seconds < 60) return `${seconds}s left`;
  const minutes = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return secs > 0 ? `${minutes}m ${secs}s left` : `${minutes}m left`;
}

function formatDecidedNotice(approval?: Approval, fallbackMessage?: string): { title: string; description: string; approval?: Approval } {
  if (!approval) {
    return {
      title: "Already decided",
      description: fallbackMessage || "This request was already decided.",
    };
  }
  const stateLabel = STATE_VIEW[approval.state]?.label ?? approval.state;
  const parts: string[] = [`Status: ${stateLabel}.`];
  if (approval.decidedBy) parts.push(`Decided by ${approval.decidedBy}.`);
  if (approval.decidedAt) parts.push(`At ${formatDateTime(approval.decidedAt)}.`);
  if (approval.error) parts.push(approval.error);
  return {
    title: `${approval.title} — already decided`,
    description: parts.join(" "),
    approval,
  };
}

interface DecidedNotice {
  id: string;
  title: string;
  description: string;
  approval?: Approval;
}

export interface ApprovalsDrawerProps {
  open: boolean;
  isMobile: boolean;
  onClose: () => void;
  onPendingChange?: (pending: Approval[]) => void;
  onOpenTask?: (taskId: string) => void;
  onOpenRun?: (runId: string) => void;
}

export function ApprovalsDrawer({
  open,
  isMobile,
  onClose,
  onPendingChange,
  onOpenTask,
  onOpenRun,
}: ApprovalsDrawerProps) {
  const { token } = theme.useToken();
  const { message } = AntApp.useApp();
  const [pending, setPending] = useState<Approval[]>([]);
  const [history, setHistory] = useState<Approval[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [submitting, setSubmitting] = useState<Record<string, ApprovalDecision>>({});
  const [changedNotices, setChangedNotices] = useState<Record<string, string>>({});
  const [decidedNotices, setDecidedNotices] = useState<DecidedNotice[]>([]);
  const pendingRef = useRef<Approval[]>([]);
  pendingRef.current = pending;
  const inFlightRef = useRef<Set<string>>(new Set());
  const onPendingChangeRef = useRef(onPendingChange);
  onPendingChangeRef.current = onPendingChange;

  const setPendingAndNotify = useCallback((next: Approval[]) => {
    const sorted = sortNewestFirst(next);
    pendingRef.current = sorted;
    setPending(sorted);
    onPendingChangeRef.current?.(sorted);
  }, []);

  const loadApprovals = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await api.approvals();
      setPendingAndNotify(data.pending ?? []);
      setHistory(sortNewestFirst(data.history ?? [], true));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load approvals");
    } finally {
      setLoading(false);
    }
  }, [setPendingAndNotify]);

  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    setDecidedNotices([]);
    setChangedNotices({});
    void loadApprovals();
  }, [open, loadApprovals]);

  useServerEvent("approvals", (data: { pending?: Approval[] }) => {
    if (!open || !Array.isArray(data?.pending)) return;
    const sorted = sortNewestFirst(data.pending);
    const waiting = new Set(sorted.map((item) => item.id));
    const decidedElsewhere = pendingRef.current.some((item) => !waiting.has(item.id) && !inFlightRef.current.has(item.id));
    pendingRef.current = sorted;
    setPending(sorted);
    if (decidedElsewhere) {
      api.approvals().then((next) => setHistory(sortNewestFirst(next.history ?? [], true))).catch(() => {});
    }
    setChangedNotices((current) => {
      const next: Record<string, string> = {};
      for (const item of sorted) {
        if (current[item.id]) next[item.id] = current[item.id];
      }
      return next;
    });
  });

  useEffect(() => {
    if (!open || pending.length === 0) return;
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [open, pending.length]);

  const upsertHistory = useCallback((item: Approval) => {
    setHistory((current) => sortNewestFirst([item, ...current.filter((entry) => entry.id !== item.id)], true));
  }, []);

  const decide = async (approval: Approval, decision: ApprovalDecision) => {
    if (inFlightRef.current.has(approval.id)) return;
    inFlightRef.current.add(approval.id);
    setSubmitting((current) => ({ ...current, [approval.id]: decision }));
    try {
      const updated = await api.decideApproval(approval.id, decision, approval.fingerprint);
      setChangedNotices((current) => {
        if (!(approval.id in current)) return current;
        const next = { ...current };
        delete next[approval.id];
        return next;
      });
      if (updated.state === "pending") {
        setPendingAndNotify(pendingRef.current.map((item) => (item.id === updated.id ? updated : item)));
      } else {
        setPendingAndNotify(pendingRef.current.filter((item) => item.id !== approval.id));
        upsertHistory(updated);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        if (err.code === "changed" && err.approval) {
          const replacement = err.approval;
          const exists = pendingRef.current.some((item) => item.id === replacement.id);
          setPendingAndNotify(
            exists
              ? pendingRef.current.map((item) => (item.id === replacement.id ? replacement : item))
              : [replacement, ...pendingRef.current],
          );
          setChangedNotices((current) => ({
            ...current,
            [replacement.id]: "This request changed. Check it again.",
          }));
          return;
        }
        if (err.code === "already-decided") {
          const notice = formatDecidedNotice(err.approval, err.message);
          setDecidedNotices((current) => [
            { id: `${approval.id}-${Date.now()}`, ...notice },
            ...current.filter((item) => item.approval?.id !== approval.id),
          ]);
          setChangedNotices((current) => {
            if (!(approval.id in current)) return current;
            const next = { ...current };
            delete next[approval.id];
            return next;
          });
          setPendingAndNotify(pendingRef.current.filter((item) => item.id !== approval.id));
          if (err.approval) upsertHistory(err.approval);
          return;
        }
      }
      message.error(err instanceof Error ? err.message : "Could not send decision");
    } finally {
      inFlightRef.current.delete(approval.id);
      setSubmitting((current) => {
        const next = { ...current };
        delete next[approval.id];
        return next;
      });
    }
  };

  const renderResultLink = useCallback(
    (approval: Approval) => {
      const taskId = approval.result?.taskId;
      const runId = approval.result?.runId;
      if (!taskId && !runId) return null;
      return (
        <Flex gap={8} wrap>
          {taskId && onOpenTask && (
            <Button
              type="link"
              size="small"
              icon={<FileTextOutlined />}
              style={{ padding: 0 }}
              onClick={() => {
                onClose();
                onOpenTask(taskId);
              }}
            >
              Open task ({taskId})
            </Button>
          )}
          {runId && onOpenRun && (
            <Button
              type="link"
              size="small"
              icon={<TeamOutlined />}
              style={{ padding: 0 }}
              onClick={() => {
                onClose();
                onOpenRun(runId);
              }}
            >
              Open team run ({runId})
            </Button>
          )}
        </Flex>
      );
    },
    [onClose, onOpenRun, onOpenTask],
  );

  const historyItems = useMemo(
    () => [
      {
        key: "history",
        label: `History (${history.length})`,
        children:
          history.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No past approvals yet" />
          ) : (
            <Flex vertical gap={10}>
              {history.map((item) => {
                const stateView = STATE_VIEW[item.state] ?? { color: "default", label: item.state };
                const whenIso = item.decidedAt ?? item.createdAt;
                return (
                  <Card key={item.id} size="small">
                    <Flex vertical gap={6}>
                      <Flex justify="space-between" align="flex-start" gap={8} wrap>
                        <Typography.Text strong style={{ wordBreak: "break-word" }}>
                          {item.title}
                        </Typography.Text>
                        <Tag color={stateView.color} style={{ marginInlineEnd: 0 }}>
                          {stateView.label}
                        </Tag>
                      </Flex>
                      <Flex gap={8} wrap align="center">
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                          Requested by {formatRequester(item)}
                        </Typography.Text>
                        {item.decidedBy && (
                          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                            · Decided by {item.decidedBy}
                          </Typography.Text>
                        )}
                        <Tooltip title={formatDateTime(whenIso)}>
                          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                            · {formatAgo(whenIso)}
                          </Typography.Text>
                        </Tooltip>
                      </Flex>
                      {item.error && (
                        <Typography.Text type="danger" style={{ fontSize: 12, wordBreak: "break-word" }}>
                          {item.error}
                        </Typography.Text>
                      )}
                      {renderResultLink(item)}
                    </Flex>
                  </Card>
                );
              })}
            </Flex>
          ),
      },
    ],
    [history, renderResultLink],
  );

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={isMobile ? "100%" : 620}
      destroyOnHidden
      title={
        <Flex align="center" gap={8} wrap>
          <span>Approvals</span>
          {pending.length > 0 && (
            <Tag color="warning" style={{ marginInlineEnd: 0 }}>
              {pending.length} waiting
            </Tag>
          )}
        </Flex>
      }
    >
      <Flex vertical gap={16}>
        {loadError && <Alert type="error" showIcon title="Could not load approvals" description={loadError} />}

        {decidedNotices.map((notice) => (
          <Alert
            key={notice.id}
            type="info"
            showIcon
            closable
            onClose={() => setDecidedNotices((current) => current.filter((item) => item.id !== notice.id))}
            title={notice.title}
            description={
              <Flex vertical gap={4}>
                <span>{notice.description}</span>
                {notice.approval && renderResultLink(notice.approval)}
              </Flex>
            }
          />
        ))}

        {loading && pending.length === 0 && history.length === 0 ? (
          <Skeleton active paragraph={{ rows: 5 }} />
        ) : pending.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Nothing waiting for approval" />
        ) : (
          <Flex vertical gap={12}>
            {pending.map((approval) => {
              const seconds = remainingSeconds(approval.expiresAt, now);
              const expired = seconds <= 0;
              const activeDecision = submitting[approval.id];
              const busy = Boolean(activeDecision);
              const highRisk = approval.risk === "high";
              const changedText = changedNotices[approval.id];

              const approveButton = (
                <Button
                  type="primary"
                  danger={highRisk}
                  icon={<CheckOutlined />}
                  loading={activeDecision === "approve"}
                  disabled={busy || expired}
                  onClick={highRisk ? undefined : () => void decide(approval, "approve")}
                >
                  Approve
                </Button>
              );

              return (
                <Card
                  key={approval.id}
                  size="small"
                  style={highRisk ? { borderColor: token.colorError } : undefined}
                >
                  <Flex vertical gap={10}>
                    <Flex justify="space-between" align="flex-start" gap={8} wrap>
                      <Typography.Text strong style={{ fontSize: 15, wordBreak: "break-word" }}>
                        {approval.title}
                      </Typography.Text>
                      <Flex gap={6} wrap>
                        <Tag color={highRisk ? "error" : "default"} style={{ marginInlineEnd: 0 }}>
                          {highRisk ? "High risk" : "Normal risk"}
                        </Tag>
                        <Tag color={expired ? "default" : seconds <= 60 ? "warning" : "processing"} style={{ marginInlineEnd: 0 }}>
                          {formatTimeLeft(seconds)}
                        </Tag>
                      </Flex>
                    </Flex>

                    <Flex gap={8} wrap align="center">
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        {formatRequester(approval)}
                      </Typography.Text>
                      <Tooltip title={formatDateTime(approval.createdAt)}>
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                          · {formatAgo(approval.createdAt)}
                        </Typography.Text>
                      </Tooltip>
                    </Flex>

                    {changedText && <Alert type="warning" showIcon title={changedText} />}

                    {approval.facts.length > 0 && (
                      <dl
                        style={{
                          margin: 0,
                          display: "grid",
                          gridTemplateColumns: isMobile ? "minmax(0, 1fr)" : "minmax(110px, auto) minmax(0, 1fr)",
                          gap: isMobile ? "2px 0" : "6px 12px",
                        }}
                      >
                        {approval.facts.map((fact, index) => (
                          <div key={`${fact.label}-${index}`} style={{ display: "contents" }}>
                            <dt
                              style={{
                                color: token.colorTextSecondary,
                                fontSize: 12,
                                fontWeight: 500,
                                marginTop: isMobile && index > 0 ? 6 : 0,
                              }}
                            >
                              {fact.label}
                            </dt>
                            <dd
                              style={{
                                margin: 0,
                                fontSize: 13,
                                wordBreak: "break-word",
                                overflowWrap: "anywhere",
                              }}
                            >
                              {fact.value}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    )}

                    {approval.details !== null && approval.details !== "" && (
                      <pre
                        style={{
                          margin: 0,
                          padding: 10,
                          maxHeight: 220,
                          overflowY: "auto",
                          overflowX: "hidden",
                          whiteSpace: "pre-wrap",
                          wordBreak: "break-word",
                          overflowWrap: "anywhere",
                          background: token.colorBgBase,
                          border: `1px solid ${token.colorBorder}`,
                          borderRadius: token.borderRadius,
                          color: token.colorText,
                          font: "12px/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
                        }}
                      >
                        {approval.details}
                      </pre>
                    )}

                    <Flex justify="flex-end" gap={8} wrap>
                      <Button
                        icon={<CloseOutlined />}
                        loading={activeDecision === "reject"}
                        disabled={busy || expired}
                        onClick={() => void decide(approval, "reject")}
                      >
                        Reject
                      </Button>
                      {highRisk ? (
                        <Popconfirm
                          title="Approve this high-risk request?"
                          description="Check the details above before approving."
                          okText="Yes, approve"
                          cancelText="Cancel"
                          okButtonProps={{ danger: true }}
                          disabled={busy || expired}
                          onConfirm={() => void decide(approval, "approve")}
                        >
                          {approveButton}
                        </Popconfirm>
                      ) : (
                        approveButton
                      )}
                    </Flex>
                  </Flex>
                </Card>
              );
            })}
          </Flex>
        )}

        <Collapse ghost size="small" defaultActiveKey={[]} items={historyItems} />
      </Flex>
    </Drawer>
  );
}
