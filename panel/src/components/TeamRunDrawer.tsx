import { useCallback, useEffect, useMemo, useState } from "react";
import type { Key } from "react";
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Collapse,
  Descriptions,
  Drawer,
  Empty,
  Flex,
  List,
  Popconfirm,
  Skeleton,
  Table,
  Tag,
  Typography,
} from "antd";
import type { DescriptionsProps, TableColumnsType } from "antd";
import { CheckOutlined, FileTextOutlined, StopOutlined } from "@ant-design/icons";
import { api } from "../api";
import type { TeamRun, TeamRunReview, TeamRunTask, TeamRunTaskAttempt, TeamRunTaskAttemptReason } from "../api";
import { formatDateTime, formatDuration } from "../format";
import { useServerEvent } from "../events";
import { TeamRunStatusTag, TeamTaskStatusTag } from "./StatusTag";
import { AccountAvatar, AccountName } from "./AccountAvatar";

const RETRY_REASON_VIEW: Record<TeamRunTaskAttemptReason, { label: string; color: string }> = {
  connection: { label: "Connection problem", color: "warning" },
  limit: { label: "Limit reached", color: "gold" },
  check: { label: "Check failed", color: "error" },
};

function formatVerdictLabel(verdict: string): string {
  const cleaned = verdict.trim().replace(/[_-]+/g, " ");
  if (!cleaned) return verdict;
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function verdictView(verdict: string): { color: string; label: string } {
  const normalized = verdict.trim().toLowerCase();
  if (["pass", "passed", "ok", "approve", "approved", "clean"].includes(normalized)) {
    return { color: "success", label: formatVerdictLabel(verdict) };
  }
  if (["changes_requested", "changes-requested", "needs_fixes", "needs-fixes", "fix", "fixes", "retry"].includes(normalized)) {
    return { color: "warning", label: formatVerdictLabel(verdict) };
  }
  if (["fail", "failed", "reject", "rejected", "blocked"].includes(normalized)) {
    return { color: "error", label: formatVerdictLabel(verdict) };
  }
  return { color: "default", label: formatVerdictLabel(verdict) };
}

function VerdictTag({ verdict }: { verdict: string }) {
  const view = verdictView(verdict);
  return (
    <Tag color={view.color} style={{ marginInlineEnd: 0 }}>
      {view.label}
    </Tag>
  );
}

function attemptDurationMs(attempt: TeamRunTaskAttempt): number | null {
  if (!attempt.startedAt || !attempt.finishedAt) return null;
  const start = new Date(attempt.startedAt).getTime();
  const end = new Date(attempt.finishedAt).getTime();
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  return Math.max(0, end - start);
}

function nextTrySeconds(notBefore: string | null | undefined, now: number): number {
  if (!notBefore) return 0;
  const target = new Date(notBefore).getTime();
  if (Number.isNaN(target)) return 0;
  return Math.max(0, Math.ceil((target - now) / 1000));
}

function TaskAttemptsList({
  attempts,
  onOpenTask,
}: {
  attempts: TeamRunTaskAttempt[];
  onOpenTask: (taskId: string) => void;
}) {
  return (
    <Flex vertical gap={8}>
      {attempts.map((attempt, index) => {
        const reasonView = attempt.reason ? RETRY_REASON_VIEW[attempt.reason] : null;
        const duration = attemptDurationMs(attempt);
        return (
          <Card key={`${attempt.taskId ?? index}-${index}`} size="small">
            <Flex vertical gap={4}>
              <Flex justify="space-between" align="center" gap={8} wrap>
                <Flex align="center" gap={6} wrap>
                  <Typography.Text strong>Try {index + 1}</Typography.Text>
                  <AccountAvatar accountId={attempt.account} size={18} />
                  <Tag style={{ marginInlineEnd: 0 }} title={attempt.account}>
                    <AccountName accountId={attempt.account} />
                  </Tag>
                  {reasonView && (
                    <Tag color={reasonView.color} style={{ marginInlineEnd: 0 }}>
                      {reasonView.label}
                    </Tag>
                  )}
                </Flex>
                <Flex align="center" gap={8} wrap>
                  {duration !== null && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {formatDuration(duration)}
                    </Typography.Text>
                  )}
                  {attempt.taskId && (
                    <Button
                      type="link"
                      size="small"
                      icon={<FileTextOutlined />}
                      style={{ padding: 0 }}
                      onClick={(event) => {
                        event.stopPropagation();
                        onOpenTask(attempt.taskId!);
                      }}
                    >
                      Log
                    </Button>
                  )}
                </Flex>
              </Flex>
              {attempt.error && (
                <Typography.Text type="danger" style={{ fontSize: 12, wordBreak: "break-word", overflowWrap: "anywhere" }}>
                  {attempt.error}
                </Typography.Text>
              )}
            </Flex>
          </Card>
        );
      })}
    </Flex>
  );
}

function TaskPlanDetails({
  task,
  onOpenTask,
}: {
  task: TeamRunTask;
  onOpenTask: (taskId: string) => void;
}) {
  const attempts = task.attempts ?? [];
  return (
    <Flex vertical gap={10}>
      {attempts.length > 0 && (
        <Flex vertical gap={6}>
          <Typography.Text strong>Tries ({attempts.length})</Typography.Text>
          <TaskAttemptsList attempts={attempts} onOpenTask={onOpenTask} />
        </Flex>
      )}
      <div>
        <Typography.Text type="secondary">Instructions for {task.assignee}</Typography.Text>
        <Typography.Paragraph style={{ whiteSpace: "pre-wrap", margin: 0, wordBreak: "break-word" }} ellipsis={{ rows: 6, expandable: "collapsible" }}>
          {task.prompt}
        </Typography.Paragraph>
      </div>
      {task.acceptance_criteria?.length > 0 && (
        <div>
          <Typography.Text type="secondary">Acceptance criteria</Typography.Text>
          <ul style={{ margin: "4px 0 0", paddingInlineStart: 20 }}>
            {task.acceptance_criteria.map((criterion, index) => (
              <li key={index}>
                <Typography.Text style={{ wordBreak: "break-word" }}>{criterion}</Typography.Text>
              </li>
            ))}
          </ul>
        </div>
      )}
      {task.verification_command && (
        <Flex vertical gap={4}>
          <Typography.Text type="secondary">Check command (a2a-panel runs it on this computer after the task)</Typography.Text>
          <Typography.Text code copyable style={{ wordBreak: "break-all" }}>
            {task.verification_command}
          </Typography.Text>
        </Flex>
      )}
    </Flex>
  );
}

interface TeamRunDrawerProps {
  runId: string | null;
  open: boolean;
  isMobile: boolean;
  onClose: () => void;
  onOpenTask: (taskId: string) => void;
}

export function TeamRunDrawer({ runId, open, isMobile, onClose, onOpenTask }: TeamRunDrawerProps) {
  const { message } = AntApp.useApp();
  const [executing, setExecuting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [expandedKeys, setExpandedKeys] = useState<readonly Key[] | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setExpandedKeys(null);
  }, [runId]);

  const [run, setRun] = useState<TeamRun | null>(null);

  const fetchRun = useCallback(async () => {
    if (!open || !runId) return;
    try {
      const data = await api.teamRun(runId);
      setRun(data);
    } catch {}
  }, [open, runId]);

  useEffect(() => {
    if (!open || !runId) {
      setRun(null);
      return;
    }
    setNow(Date.now());
    fetchRun();
  }, [open, runId, fetchRun]);

  useServerEvent("teams", () => {
    if (open && runId) fetchRun();
  });

  useServerEvent("tasks", () => {
    if (open && runId) fetchRun();
  });

  const hasFutureRetry = useMemo(
    () => open && (run?.tasks ?? []).some((task) => nextTrySeconds(task.notBefore, now) > 0),
    [open, run, now],
  );

  useEffect(() => {
    if (!hasFutureRetry) return;
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasFutureRetry]);

  const isActive =
    run !== null &&
    (run.status === "planning" ||
      run.status === "planned" ||
      run.status === "running" ||
      run.status === "reviewing");

  const handleExecute = async () => {
    if (!run) return;
    setExecuting(true);
    try {
      await api.executeTeamRun(run.id);
      message.success("Plan execution started");
      fetchRun();
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Failed to execute plan");
    } finally {
      setExecuting(false);
    }
  };

  const handleCancel = async () => {
    if (!run) return;
    setCancelling(true);
    try {
      await api.cancelTeamRun(run.id);
      message.success("Run cancelled");
      fetchRun();
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Failed to cancel run");
    } finally {
      setCancelling(false);
    }
  };

  const resolvedExpandedKeys = useMemo(() => {
    if (expandedKeys !== null) return expandedKeys;
    return run?.status === "planned" ? (run.tasks ?? []).map((task) => task.id) : [];
  }, [expandedKeys, run]);

  const toggleExpandedTask = useCallback(
    (taskId: string) => {
      setExpandedKeys((current) => {
        const base = current ?? (run?.status === "planned" ? (run.tasks ?? []).map((task) => task.id) : []);
        return base.includes(taskId) ? base.filter((key) => key !== taskId) : [...base, taskId];
      });
    },
    [run],
  );

  const columns: TableColumnsType<TeamRunTask> = [
    {
      title: "ID",
      dataIndex: "id",
      width: 64,
      render: (id: string) => <Typography.Text code>{id}</Typography.Text>,
    },
    {
      title: "Title",
      dataIndex: "title",
      width: 240,
      render: (title: string, task: TeamRunTask) => {
        const triesCount = task.tries ?? task.attempts?.length ?? 0;
        const retryIn = nextTrySeconds(task.notBefore, now);
        return (
          <Flex vertical gap={2}>
            <Typography.Text strong={Boolean(task.taskId)} style={{ wordBreak: "break-word" }}>
              {title}
            </Typography.Text>
            <Flex align="center" gap={6} wrap>
              {task.taskId && (
                <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                  Log: {task.taskId}
                </Typography.Text>
              )}
              {triesCount > 1 && (
                <Button
                  type="link"
                  size="small"
                  style={{ padding: 0, height: "auto", fontSize: 12 }}
                  onClick={(event) => {
                    event.stopPropagation();
                    toggleExpandedTask(task.id);
                  }}
                >
                  {triesCount} tries
                </Button>
              )}
              {retryIn > 0 && (
                <Tag color="processing" style={{ marginInlineEnd: 0 }}>
                  Next try in {retryIn} s
                </Tag>
              )}
            </Flex>
          </Flex>
        );
      },
    },
    {
      title: "Assignee",
      dataIndex: "assignee",
      width: 140,
      render: (assignee: string) => (
        <Flex align="center" gap={6}>
          <AccountAvatar accountId={assignee} size={20} />
          <Tag style={{ marginInlineEnd: 0 }} title={assignee}>
            <AccountName accountId={assignee} />
          </Tag>
        </Flex>
      ),
    },
    {
      title: "Role",
      dataIndex: "role",
      width: 130,
    },
    {
      title: "Depends on",
      dataIndex: "depends_on",
      width: 100,
      render: (deps: string[]) => (deps && deps.length ? deps.join(", ") : "-"),
    },
    {
      title: "Status",
      dataIndex: "status",
      width: 120,
      render: (status) => <TeamTaskStatusTag status={status} />,
    },
    {
      title: "Error",
      dataIndex: "error",
      width: 140,
      render: (err: string | null) =>
        err ? (
          <Typography.Text type="danger" ellipsis>
            {err}
          </Typography.Text>
        ) : (
          "-"
        ),
    },
  ];

  const taskGroups = useMemo(() => {
    const tasks = run?.tasks ?? [];
    const mainTasks: TeamRunTask[] = [];
    const fixByRound = new Map<number, TeamRunTask[]>();
    for (const task of tasks) {
      if (typeof task.round === "number" && task.round >= 1) {
        const list = fixByRound.get(task.round) ?? [];
        list.push(task);
        fixByRound.set(task.round, list);
      } else {
        mainTasks.push(task);
      }
    }
    const groups: { key: string; title: string | null; tasks: TeamRunTask[] }[] = [];
    if (mainTasks.length > 0 || fixByRound.size === 0) {
      groups.push({ key: "main", title: null, tasks: mainTasks });
    }
    const sortedRounds = [...fixByRound.keys()].sort((a, b) => a - b);
    for (const round of sortedRounds) {
      groups.push({ key: `fix-${round}`, title: `Fix round ${round}`, tasks: fixByRound.get(round) ?? [] });
    }
    return groups;
  }, [run]);

  const reviewList: TeamRunReview[] = useMemo(() => {
    if (!run) return [];
    if (run.reviews && run.reviews.length > 0) return run.reviews;
    if (run.review) return [run.review];
    return [];
  }, [run]);

  const isBatch = run !== null && run.leader === null;

  const descriptionItems: DescriptionsProps["items"] = useMemo(() => {
    if (!run) return [];
    const items: NonNullable<DescriptionsProps["items"]> = [
      {
        key: "team",
        label: "Team",
        children: run.teamName,
      },
      {
        key: "mode",
        label: "Mode",
        children: (
          <Tag style={{ marginInlineEnd: 0 }}>
            {run.leader === null ? "Batch" : run.mode === "plan" ? "Plan first" : "Plan and build"}
          </Tag>
        ),
      },
      {
        key: "workspace",
        label: "Workspace",
        span: { xs: 1, md: 2 },
        children: (
          <Typography.Text copyable style={{ wordBreak: "break-all" }}>
            {run.workspace}
          </Typography.Text>
        ),
      },
    ];

    if (run.leader) {
      const leader = run.leader;
      items.push({
        key: "leader",
        label: "Leader",
        span: { xs: 1, md: 2 },
        children: (
          <Flex align="center" gap={8} wrap>
            <Flex align="center" gap={6}>
              <AccountAvatar accountId={leader.account} size={20} />
              <Tag style={{ marginInlineEnd: 0 }} title={leader.account}>
                <AccountName accountId={leader.account} />
              </Tag>
            </Flex>
            {leader.taskId ? (
              <Button
                type="link"
                size="small"
                icon={<FileTextOutlined />}
                onClick={() => leader.taskId && onOpenTask(leader.taskId)}
                style={{ padding: 0 }}
              >
                Leader log
              </Button>
            ) : (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                (No log yet)
              </Typography.Text>
            )}
          </Flex>
        ),
      });
    }

    items.push(
      {
        key: "started",
        label: "Started",
        children: formatDateTime(run.startedAt),
      },
      {
        key: "finished",
        label: "Finished",
        children: formatDateTime(run.finishedAt),
      },
      {
        key: "tokens",
        label: "Total tokens",
        span: { xs: 1, md: run.reviewVerdict ? 1 : 2 },
        children: (run.usage?.total_tokens ?? 0).toLocaleString(),
      },
    );

    if (run.reviewVerdict) {
      items.push({
        key: "reviewVerdict",
        label: "Review verdict",
        children: <VerdictTag verdict={run.reviewVerdict} />,
      });
    }

    return items;
  }, [run, onOpenTask]);

  const renderTaskGroup = (tasks: TeamRunTask[]) => {
    if (isMobile) {
      return (
        <List
          dataSource={tasks}
          locale={{ emptyText: <Empty description="No tasks planned yet" /> }}
          renderItem={(task) => {
            const triesCount = task.tries ?? task.attempts?.length ?? 0;
            const retryIn = nextTrySeconds(task.notBefore, now);
            const collapseItems = [
              ...(task.attempts && task.attempts.length > 0
                ? [
                    {
                      key: "attempts",
                      label: `Tries (${task.attempts.length})`,
                      children: <TaskAttemptsList attempts={task.attempts} onOpenTask={onOpenTask} />,
                    },
                  ]
                : []),
              {
                key: "details",
                label: "What this task will do",
                children: <TaskPlanDetails task={{ ...task, attempts: undefined }} onOpenTask={onOpenTask} />,
              },
            ];
            return (
              <Card
                key={task.id}
                size="small"
                hoverable={Boolean(task.taskId)}
                onClick={() => task.taskId && onOpenTask(task.taskId)}
                style={{ marginBottom: 8 }}
              >
                <Flex justify="space-between" align="center" gap={8} wrap>
                  <Flex align="center" gap={6} wrap>
                    <Typography.Text code>{task.id}</Typography.Text>
                    {triesCount > 1 && (
                      <Tag color="orange" style={{ marginInlineEnd: 0 }}>
                        {triesCount} tries
                      </Tag>
                    )}
                    {retryIn > 0 && (
                      <Tag color="processing" style={{ marginInlineEnd: 0 }}>
                        Next try in {retryIn} s
                      </Tag>
                    )}
                  </Flex>
                  <TeamTaskStatusTag status={task.status} />
                </Flex>
                <Typography.Text strong style={{ display: "block", marginTop: 4, wordBreak: "break-word" }}>
                  {task.title}
                </Typography.Text>
                <Flex gap={6} wrap align="center" style={{ marginTop: 6 }}>
                  <Flex align="center" gap={4}>
                    <AccountAvatar accountId={task.assignee} size={20} />
                    <Tag style={{ marginInlineEnd: 0 }} title={task.assignee}>
                      <AccountName accountId={task.assignee} />
                    </Tag>
                  </Flex>
                  <Tag style={{ marginInlineEnd: 0 }}>{task.role}</Tag>
                  {task.depends_on?.length > 0 && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      Depends on: {task.depends_on.join(", ")}
                    </Typography.Text>
                  )}
                </Flex>
                {task.error && (
                  <Typography.Text type="danger" style={{ display: "block", fontSize: 12, marginTop: 4, wordBreak: "break-word" }}>
                    {task.error}
                  </Typography.Text>
                )}
                <div onClick={(event) => event.stopPropagation()} style={{ marginTop: 6 }}>
                  <Collapse
                    size="small"
                    ghost
                    defaultActiveKey={run?.status === "planned" ? ["details"] : []}
                    items={collapseItems}
                  />
                </div>
                {task.taskId && (
                  <Typography.Text type="secondary" style={{ display: "block", fontSize: 11, marginTop: 4 }}>
                    Tap to open log ({task.taskId})
                  </Typography.Text>
                )}
              </Card>
            );
          }}
        />
      );
    }

    return (
      <Table<TeamRunTask>
        rowKey="id"
        size="small"
        columns={columns}
        dataSource={tasks}
        pagination={false}
        scroll={{ x: "max-content" }}
        expandable={{
          expandedRowRender: (task) => <TaskPlanDetails task={task} onOpenTask={onOpenTask} />,
          expandedRowKeys: resolvedExpandedKeys,
          onExpandedRowsChange: (keys) => setExpandedKeys(keys),
        }}
        rowClassName={(task) => (task.taskId ? "task-row" : "")}
        onRow={(task) => ({
          onClick: () => {
            if (task.taskId) onOpenTask(task.taskId);
          },
        })}
        locale={{ emptyText: <Empty description="No tasks planned yet" /> }}
      />
    );
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={isMobile ? "100%" : 980}
      destroyOnHidden
      title={
        run ? (
          <Flex align="center" gap={10} wrap>
            <Typography.Text strong>{run.teamName}</Typography.Text>
            {isBatch && <Tag style={{ marginInlineEnd: 0 }}>Batch</Tag>}
            <TeamRunStatusTag status={run.status} />
          </Flex>
        ) : (
          "Team Run"
        )
      }
      extra={
        run && (
          <Flex gap={8}>
            {run.status === "planned" && (
              <Button type="primary" icon={<CheckOutlined />} onClick={handleExecute} loading={executing}>
                Build this plan
              </Button>
            )}
            {isActive && (
              <Popconfirm
                title="Cancel this team run?"
                okText="Cancel run"
                cancelText="Keep running"
                okButtonProps={{ danger: true }}
                onConfirm={handleCancel}
              >
                <Button danger icon={<StopOutlined />} loading={cancelling}>
                  Cancel
                </Button>
              </Popconfirm>
            )}
          </Flex>
        )
      }
    >
      {!run ? (
        <Skeleton active paragraph={{ rows: 8 }} />
      ) : (
        <Flex vertical gap={16}>
          {run.error && <Alert type="error" showIcon title="Run reported a problem" description={run.error} />}

          <Descriptions bordered size="small" column={{ xs: 1, md: 2 }} items={descriptionItems} />

          <div>
            <Typography.Title level={5} style={{ marginTop: 0 }}>
              Goal
            </Typography.Title>
            <Typography.Paragraph
              ellipsis={{ rows: 4, expandable: "collapsible" }}
              style={{ whiteSpace: "pre-wrap", marginBottom: 0, wordBreak: "break-word" }}
            >
              {run.goal}
            </Typography.Paragraph>
          </div>

          {run.summary && (
            <div>
              <Typography.Title level={5} style={{ marginTop: 0 }}>
                Summary
              </Typography.Title>
              <Typography.Paragraph style={{ whiteSpace: "pre-wrap", marginBottom: 0, wordBreak: "break-word" }}>
                {run.summary}
              </Typography.Paragraph>
            </div>
          )}

          <Flex vertical gap={12}>
            <Typography.Title level={5} style={{ margin: 0 }}>
              Tasks ({run.tasks?.length ?? 0})
            </Typography.Title>

            {run.status === "planned" && (run.tasks ?? []).some((task) => task.verification_command) && (
              <Alert
                type="warning"
                showIcon
                title="Review each task before you build"
                description={
                  isBatch
                    ? "Check the instructions and check commands before you build. Check commands run on this computer with your permissions."
                    : "The leader wrote these instructions and check commands. Check commands run on this computer with your permissions."
                }
              />
            )}

            {taskGroups.map((group) => (
              <Flex key={group.key} vertical gap={8}>
                {group.title && (
                  <Typography.Title level={5} style={{ margin: 0 }}>
                    {group.title}
                  </Typography.Title>
                )}
                {renderTaskGroup(group.tasks)}
              </Flex>
            ))}
          </Flex>

          {reviewList.length > 0 && (
            <Flex vertical gap={12}>
              {reviewList.map((review, index) => {
                const verdict = review.verdict ?? (reviewList.length === 1 ? run.reviewVerdict : null);
                const title =
                  reviewList.length === 1
                    ? "Review"
                    : typeof review.round === "number" && review.round > 0
                      ? `Review (round ${review.round})`
                      : `Review ${index + 1}`;
                return (
                  <Card
                    key={`${review.taskId ?? index}-${index}`}
                    size="small"
                    title={
                      <Flex align="center" gap={8} wrap>
                        <span>{title}</span>
                        {verdict && <VerdictTag verdict={verdict} />}
                      </Flex>
                    }
                  >
                    <Flex vertical gap={8}>
                      <Flex align="center" justify="space-between" wrap gap={8}>
                        <Typography.Text strong>Status: {review.status}</Typography.Text>
                        {review.taskId && (
                          <Button
                            type="link"
                            size="small"
                            icon={<FileTextOutlined />}
                            onClick={() => review.taskId && onOpenTask(review.taskId)}
                          >
                            Review log
                          </Button>
                        )}
                      </Flex>
                      <pre
                        className="log-view"
                        style={{
                          maxHeight: 240,
                          margin: 0,
                          overflow: "auto",
                        }}
                      >
                        {review.output}
                      </pre>
                    </Flex>
                  </Card>
                );
              })}
            </Flex>
          )}
        </Flex>
      )}
    </Drawer>
  );
}
