import { useState } from "react";
import { Button, Card, Checkbox, Empty, Flex, Popconfirm, Table, Tag, Tooltip, Typography } from "antd";
import type { TableColumnsType } from "antd";
import { DeleteOutlined, StopOutlined } from "@ant-design/icons";
import type { Task } from "../api";
import { formatAgo, formatDateTime } from "../format";
import { LiveDuration } from "./LiveDuration";
import { StatusTag } from "./StatusTag";
import { AccountAvatar } from "./AccountAvatar";

interface TaskListProps {
  tasks: Task[];
  loading: boolean;
  isMobile: boolean;
  cancelling: Set<string>;
  onOpen: (task: Task) => void;
  onCancel: (task: Task) => void;
  onRemove: (ids: string[]) => Promise<void>;
}

function CancelButton({ task, busy, onCancel, compact }: { task: Task; busy: boolean; onCancel: (task: Task) => void; compact?: boolean }) {
  if (!task.cancellable || task.cancelRequested) return null;
  return (
    <Popconfirm
      title="Cancel this task?"
      description="The agent process will be stopped."
      okText="Cancel task"
      cancelText="Keep running"
      okButtonProps={{ danger: true }}
      onConfirm={() => onCancel(task)}
    >
      <Button
        danger
        size={compact ? "middle" : "small"}
        icon={<StopOutlined />}
        loading={busy}
        onClick={(event) => event.stopPropagation()}
        style={compact ? undefined : { height: 28 }}
      >
        Cancel
      </Button>
    </Popconfirm>
  );
}

interface SelectionBarProps {
  selected: string[];
  selectable: string[];
  onSelect: (ids: string[]) => void;
  onRemove: (ids: string[]) => Promise<void>;
}

function SelectionBar({ selected, selectable, onSelect, onRemove }: SelectionBarProps) {
  const [removing, setRemoving] = useState(false);
  const count = selected.length;

  const remove = async () => {
    setRemoving(true);
    await onRemove(selected);
    setRemoving(false);
  };

  return (
    <Flex justify="space-between" align="center" gap={12} style={{ minHeight: 40, marginBottom: 8 }}>
      <Checkbox
        checked={count === selectable.length}
        indeterminate={count > 0 && count < selectable.length}
        onChange={(event) => onSelect(event.target.checked ? selectable : [])}
        style={{ paddingBlock: 9 }}
      >
        {count ? `${count} of ${selectable.length} selected` : `Select all ${selectable.length}`}
      </Checkbox>
      <Popconfirm
        title={`Remove ${count} ${count === 1 ? "task" : "tasks"} from the history?`}
        description="Their logs are deleted for good. Token usage totals stay."
        okText="Remove"
        cancelText="Keep"
        placement="topRight"
        okButtonProps={{ danger: true }}
        disabled={!count}
        onConfirm={() => void remove()}
      >
        <Button danger icon={<DeleteOutlined />} disabled={!count} loading={removing}>
          Remove selected
        </Button>
      </Popconfirm>
    </Flex>
  );
}

const MOBILE_PAGE_SIZE = 20;
const isSelectable = (task: Task) => task.status !== "running";
const selectLabel = (task: Task) => `Select ${task.role} task, ${formatDateTime(task.startedAt)}`;

export function TaskList({ tasks, loading, isMobile, cancelling, onOpen, onCancel, onRemove }: TaskListProps) {
  const [shown, setShown] = useState(MOBILE_PAGE_SIZE);
  const [ticked, setTicked] = useState<string[]>([]);
  const selectable = tasks.filter(isSelectable).map((task) => task.id);
  const selected = selectable.filter((id) => ticked.includes(id));
  const selectionBar = selectable.length > 0 && (
    <SelectionBar selected={selected} selectable={selectable} onSelect={setTicked} onRemove={onRemove} />
  );

  if (isMobile) {
    if (!loading && tasks.length === 0) return <Empty description="No tasks match" />;
    return (
      <Flex vertical gap={10}>
        {selectionBar}
        {tasks.slice(0, shown).map((task) => (
          <Card key={task.id} size="small" hoverable onClick={() => onOpen(task)} styles={{ body: { padding: 14 } }}>
            <Flex justify="space-between" align="center" gap={8}>
              <Flex align="center" gap={10}>
                {isSelectable(task) && (
                  <Checkbox
                    aria-label={selectLabel(task)}
                    checked={selected.includes(task.id)}
                    onClick={(event) => event.stopPropagation()}
                    onChange={(event) => setTicked(event.target.checked ? [...selected, task.id] : selected.filter((id) => id !== task.id))}
                    style={{ padding: 14, margin: -14 }}
                  />
                )}
                <StatusTag task={task} />
              </Flex>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {formatAgo(task.startedAt)} · <LiveDuration task={task} />
              </Typography.Text>
            </Flex>
            <Flex align="center" gap={6} wrap style={{ marginTop: 8 }}>
              <Typography.Text strong>{task.role}</Typography.Text>
              <Tag style={{ marginInlineEnd: 0, display: "inline-flex", alignItems: "center", gap: 6, paddingInline: 6 }}>
                <AccountAvatar accountId={task.account ?? "agy"} size={20} />
                <span>{task.account ?? "agy"}</span>
              </Tag>
              {task.preset && <Tag style={{ marginInlineEnd: 0 }}>{task.preset}</Tag>}
            </Flex>
            <Typography.Paragraph ellipsis={{ rows: 2 }} style={{ margin: "4px 0 0" }}>
              {task.promptPreview || "-"}
            </Typography.Paragraph>
            <Typography.Text type="secondary" ellipsis style={{ display: "block", fontSize: 12, marginTop: 4 }}>
              {task.workspace}
            </Typography.Text>
            {task.cancellable && !task.cancelRequested && (
              <div style={{ marginTop: 10 }}>
                <CancelButton task={task} busy={cancelling.has(task.id)} onCancel={onCancel} compact />
              </div>
            )}
          </Card>
        ))}
        {tasks.length > shown && (
          <Button block onClick={() => setShown((count) => count + MOBILE_PAGE_SIZE)}>
            Show more ({tasks.length - shown} remaining)
          </Button>
        )}
      </Flex>
    );
  }

  const columns: TableColumnsType<Task> = [
    { title: "Status", dataIndex: "status", width: 130, render: (_, task) => <StatusTag task={task} /> },
    {
      title: "Role",
      dataIndex: "role",
      width: 190,
      render: (_, task) => (
        <>
          <Typography.Text ellipsis style={{ display: "block" }}>{task.role}</Typography.Text>
          <Flex gap={4} wrap align="center" style={{ marginTop: 4 }}>
            <Tag style={{ marginInlineEnd: 0, display: "inline-flex", alignItems: "center", gap: 6, paddingInline: 6 }}>
              <AccountAvatar accountId={task.account ?? "agy"} size={20} />
              <span>{task.account ?? "agy"}</span>
            </Tag>
            {task.preset && (
              <Tooltip title={`Preset: ${task.preset}`}>
                <Tag style={{ marginInlineEnd: 0, maxWidth: 100, overflow: "hidden", textOverflow: "ellipsis" }}>{task.preset}</Tag>
              </Tooltip>
            )}
          </Flex>
        </>
      ),
    },
    {
      title: "Task",
      dataIndex: "promptPreview",
      render: (_, task) => (
        <>
          <Typography.Paragraph ellipsis={{ rows: 2 }} style={{ margin: 0 }}>
            {task.promptPreview || "-"}
          </Typography.Paragraph>
          <Typography.Text type="secondary" ellipsis style={{ display: "block", fontSize: 12, maxWidth: 420 }}>
            {task.workspace}
          </Typography.Text>
        </>
      ),
    },
    {
      title: "Started",
      dataIndex: "startedAt",
      width: 120,
      render: (value: string) => (
        <Tooltip title={formatDateTime(value)}>
          <span>{formatAgo(value)}</span>
        </Tooltip>
      ),
    },
    { title: "Duration", dataIndex: "durationMs", width: 100, render: (_: number | null, task: Task) => <LiveDuration task={task} /> },
    {
      title: "",
      key: "actions",
      width: 110,
      render: (_, task) => <CancelButton task={task} busy={cancelling.has(task.id)} onCancel={onCancel} />,
    },
  ];

  return (
    <div>
      {selectionBar}
      <Table<Task>
        rowKey="id"
        size="middle"
        columns={columns}
        dataSource={tasks}
        loading={loading}
        pagination={{ pageSize: 10, hideOnSinglePage: true, showSizeChanger: false }}
        rowSelection={{
          selectedRowKeys: selected,
          onChange: (keys) => setTicked(keys.map(String)),
          preserveSelectedRowKeys: true,
          hideSelectAll: true,
          columnWidth: 48,
          getCheckboxProps: (task) => ({
            disabled: !isSelectable(task),
            title: isSelectable(task) ? undefined : "Still running. Cancel it first.",
            "aria-label": selectLabel(task),
          }),
          onCell: () => ({ onClick: (event) => event.stopPropagation() }),
        }}
        rowClassName="task-row"
        onRow={(task) => ({ onClick: () => onOpen(task) })}
        locale={{ emptyText: <Empty description="No tasks match" /> }}
      />
    </div>
  );
}
