import { useCallback, useEffect, useMemo, useState } from "react";
import type { KeyboardEvent } from "react";
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Empty,
  Flex,
  Input,
  Modal,
  Popconfirm,
  Segmented,
  Skeleton,
  Switch,
  Tag,
  Tooltip,
  Typography,
  theme,
} from "antd";
import {
  AimOutlined,
  ArrowLeftOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  CloudServerOutlined,
  CodeOutlined,
  DeleteOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  FolderOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  StopOutlined,
  SyncOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { accountDisplayName, api } from "../api";
import type { Account, Session, SessionHost, SessionNote, SessionState } from "../api";
import { useServerEvent } from "../events";
import { formatAgo, formatDateTime } from "../format";
import { NewSessionModal } from "./NewSessionModal";
import { ProviderIcon } from "./ProviderIcon";
import { SessionHostsModal } from "./SessionHostsModal";
import { SessionTerminal } from "./SessionTerminal";

export interface SessionsViewProps {
  isMobile: boolean;
  onSessionsChange?: (sessions: Session[]) => void;
  initialSessionId?: string | null;
}

type SessionFilter = "all" | "waiting" | "working" | "stopped";

const STATE_VIEW: Record<SessionState, { label: string; color: string; icon: React.ReactNode }> = {
  starting: { label: "Starting", color: "processing", icon: <SyncOutlined spin /> },
  working: { label: "Working", color: "processing", icon: <SyncOutlined spin /> },
  blocked: { label: "Waiting for you", color: "warning", icon: <ExclamationCircleOutlined /> },
  idle: { label: "Idle", color: "default", icon: <ClockCircleOutlined /> },
  done: { label: "Finished", color: "success", icon: <CheckCircleOutlined /> },
  error: { label: "Failed", color: "error", icon: <CloseCircleOutlined /> },
  stopped: { label: "Stopped", color: "default", icon: <StopOutlined /> },
};

function stateSortRank(state: SessionState): number {
  if (state === "blocked") return 0;
  if (state === "stopped") return 2;
  return 1;
}

export function sortSessions(sessions: Session[]): Session[] {
  return [...sessions].sort((a, b) => {
    const rankDiff = stateSortRank(a.state) - stateSortRank(b.state);
    if (rankDiff !== 0) return rankDiff;
    return String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? ""));
  });
}

function SessionStateTag({ state, estimated }: { state: SessionState; estimated: boolean }) {
  const view = STATE_VIEW[state];
  const tag = (
    <Tag color={view.color} icon={view.icon} style={{ marginInlineEnd: 0 }}>
      {view.label}
    </Tag>
  );
  if (!estimated) return tag;
  return <Tooltip title="Estimated from screen activity">{tag}</Tooltip>;
}

function SessionKindIcon({ kind, size = 18 }: { kind: Session["kind"]; size?: number }) {
  if (kind === "shell") {
    return (
      <span
        aria-hidden="true"
        style={{
          width: size,
          height: size,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
          fontSize: size - 2,
        }}
      >
        <CodeOutlined />
      </span>
    );
  }
  return <ProviderIcon provider={kind} size={size} />;
}

export function SessionsView({ isMobile, onSessionsChange, initialSessionId }: SessionsViewProps) {
  const { token } = theme.useToken();
  const { message } = AntApp.useApp();

  const [supported, setSupported] = useState(true);
  const [unsupportedReason, setUnsupportedReason] = useState<string | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [hosts, setHosts] = useState<SessionHost[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [filter, setFilter] = useState<SessionFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(initialSessionId ?? null);

  useEffect(() => {
    if (initialSessionId) setSelectedId(initialSessionId);
  }, [initialSessionId]);

  const [newModalOpen, setNewModalOpen] = useState(false);
  const [hostsModalOpen, setHostsModalOpen] = useState(false);

  const [renameTarget, setRenameTarget] = useState<Session | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [goalTarget, setGoalTarget] = useState<Session | null>(null);
  const [goalValue, setGoalValue] = useState("");
  const [savingMeta, setSavingMeta] = useState(false);

  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [notes, setNotes] = useState<SessionNote[]>([]);
  const [notesLoading, setNotesLoading] = useState(false);
  const [notesError, setNotesError] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [addingNote, setAddingNote] = useState(false);
  const [deletingNoteId, setDeletingNoteId] = useState<string | null>(null);

  useEffect(() => {
    if (!loading) onSessionsChange?.(sessions);
  }, [loading, sessions, onSessionsChange]);

  useEffect(() => {
    let active = true;
    api
      .sessions()
      .then((res) => {
        if (!active) return;
        setSupported(res.supported);
        setUnsupportedReason(res.reason);
        setHosts(res.hosts);
        setSessions(res.sessions);
        setLoadError(null);
        if (!isMobile && res.sessions.length > 0) {
          const ordered = sortSessions(res.sessions);
          setSelectedId((current) => current ?? ordered[0]?.id ?? null);
        }
      })
      .catch((err) => {
        if (!active) return;
        setLoadError(err instanceof Error ? err.message : "Could not load sessions.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    api
      .accounts()
      .then((res) => {
        if (active) setAccounts(res.accounts);
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, []);

  useServerEvent<{ sessions: Session[] }>("sessions", (data) => {
    if (!Array.isArray(data?.sessions)) return;
    setSessions(data.sessions);
    setLoading(false);
  });

  const sortedSessions = useMemo(() => sortSessions(sessions), [sessions]);

  const counts = useMemo(() => {
    let waiting = 0;
    let working = 0;
    let stopped = 0;
    for (const session of sessions) {
      if (session.state === "blocked") waiting += 1;
      if (session.state === "working" || session.state === "starting") working += 1;
      if (session.state === "stopped") stopped += 1;
    }
    return { all: sessions.length, waiting, working, stopped };
  }, [sessions]);

  const visibleSessions = useMemo(() => {
    return sortedSessions.filter((session) => {
      if (filter === "waiting") return session.state === "blocked";
      if (filter === "working") return session.state === "working" || session.state === "starting";
      if (filter === "stopped") return session.state === "stopped";
      return true;
    });
  }, [sortedSessions, filter]);

  const selectedSession = useMemo(
    () => sessions.find((session) => session.id === selectedId) ?? null,
    [sessions, selectedId],
  );

  const selectedWorkspace = selectedSession?.workspace ?? null;

  useEffect(() => {
    if (!selectedWorkspace) {
      setNotes([]);
      setNotesError(null);
      return;
    }
    let active = true;
    setNotesLoading(true);
    setNotesError(null);
    api
      .sessionNotes(selectedWorkspace)
      .then((list) => {
        if (!active) return;
        setNotes(list);
      })
      .catch((err) => {
        if (!active) return;
        setNotesError(err instanceof Error ? err.message : "Could not load folder notes.");
      })
      .finally(() => {
        if (active) setNotesLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedWorkspace]);

  const upsertSession = useCallback(
    (updated: Session) => {
      setSessions((prev) => {
        const exists = prev.some((item) => item.id === updated.id);
        if (!exists) return [updated, ...prev];
        return prev.map((item) => (item.id === updated.id ? updated : item));
      });
    },
    [],
  );

  const formatAccount = useCallback(
    (accountId: string | null) => {
      if (!accountId) return null;
      const found = accounts.find((account) => account.id === accountId);
      return found ? accountDisplayName(found) : accountId;
    },
    [accounts],
  );

  const handleStop = async (session: Session) => {
    setBusyAction(`stop:${session.id}`);
    try {
      const updated = await api.stopSession(session.id);
      upsertSession(updated);
      message.success("Session stopped.");
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Could not stop the session.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleResume = async (session: Session) => {
    setBusyAction(`resume:${session.id}`);
    try {
      const updated = await api.resumeSession(session.id);
      upsertSession(updated);
      message.success("Session resumed.");
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Could not resume the session.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleDelete = async (session: Session) => {
    setBusyAction(`delete:${session.id}`);
    try {
      await api.deleteSession(session.id);
      setSessions((prev) => prev.filter((item) => item.id !== session.id));
      if (selectedId === session.id) setSelectedId(null);
      message.success("Session deleted.");
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Could not delete the session.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleAgentInput = async (session: Session, checked: boolean) => {
    setBusyAction(`agent-input:${session.id}`);
    try {
      const updated = await api.updateSession(session.id, { allowAgentInput: checked });
      upsertSession(updated);
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Could not update this setting.");
    } finally {
      setBusyAction(null);
    }
  };

  const openRenameModal = (session: Session) => {
    setRenameTarget(session);
    setRenameValue(session.name);
  };

  const saveRename = async () => {
    if (!renameTarget) return;
    const trimmed = renameValue.trim();
    if (!trimmed) {
      message.error("Enter a name for this session.");
      return;
    }
    setSavingMeta(true);
    try {
      const updated = await api.updateSession(renameTarget.id, { name: trimmed });
      upsertSession(updated);
      setRenameTarget(null);
      message.success("Session renamed.");
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Could not rename the session.");
    } finally {
      setSavingMeta(false);
    }
  };

  const openGoalModal = (session: Session) => {
    setGoalTarget(session);
    setGoalValue(session.goal);
  };

  const saveGoal = async () => {
    if (!goalTarget) return;
    setSavingMeta(true);
    try {
      const updated = await api.updateSession(goalTarget.id, { goal: goalValue.trim() });
      upsertSession(updated);
      setGoalTarget(null);
      message.success("Goal updated.");
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Could not update the goal.");
    } finally {
      setSavingMeta(false);
    }
  };

  const handleAddNote = async () => {
    if (!selectedWorkspace) return;
    const trimmed = noteDraft.trim();
    if (!trimmed) return;
    setAddingNote(true);
    try {
      const created = await api.createSessionNote(selectedWorkspace, trimmed);
      setNotes((prev) => [created, ...prev]);
      setNoteDraft("");
      message.success("Note added.");
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Could not add the note.");
    } finally {
      setAddingNote(false);
    }
  };

  const handleDeleteNote = async (noteId: string) => {
    setDeletingNoteId(noteId);
    try {
      await api.deleteSessionNote(noteId);
      setNotes((prev) => prev.filter((item) => item.id !== noteId));
      message.success("Note deleted.");
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Could not delete the note.");
    } finally {
      setDeletingNoteId(null);
    }
  };

  const handleCardKeyDown = (event: KeyboardEvent<HTMLDivElement>, id: string) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      setSelectedId(id);
    }
  };

  const sessionList = (
    <Flex vertical gap={12} style={{ minWidth: 0 }}>
      <div style={{ overflowX: "auto", paddingBottom: 2 }}>
        <Segmented<SessionFilter>
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: `All ${counts.all}` },
            { value: "waiting", label: `Waiting ${counts.waiting}` },
            { value: "working", label: `Working ${counts.working}` },
            { value: "stopped", label: `Stopped ${counts.stopped}` },
          ]}
        />
      </div>

      {loading && <Skeleton active paragraph={{ rows: 5 }} />}

      {!loading && sessions.length === 0 && (
        <Card>
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <Flex vertical gap={4}>
                <Typography.Text strong>No sessions yet.</Typography.Text>
                <Typography.Text type="secondary">
                  Sessions are live terminals where you can run a shell or an AI agent on this computer or over SSH.
                </Typography.Text>
              </Flex>
            }
          >
            <Button
              type="primary"
              icon={<PlusOutlined />}
              disabled={!supported}
              onClick={() => setNewModalOpen(true)}
            >
              New session
            </Button>
          </Empty>
        </Card>
      )}

      {!loading && sessions.length > 0 && visibleSessions.length === 0 && (
        <Card>
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No sessions match this filter." />
        </Card>
      )}

      {visibleSessions.map((session) => {
        const isSelected = session.id === selectedId;
        const accountLabel = formatAccount(session.account);
        return (
          <Card
            key={session.id}
            size="small"
            hoverable
            role="button"
            tabIndex={0}
            aria-pressed={isSelected}
            onClick={() => setSelectedId(session.id)}
            onKeyDown={(event) => handleCardKeyDown(event, session.id)}
            style={isSelected ? { borderColor: token.colorPrimary } : undefined}
            styles={{ body: { padding: 12 } }}
          >
            <Flex vertical gap={6} style={{ minWidth: 0 }}>
              <Flex justify="space-between" align="center" gap={8}>
                <Flex align="center" gap={8} style={{ minWidth: 0 }}>
                  <SessionKindIcon kind={session.kind} size={18} />
                  <Typography.Text strong ellipsis>
                    {session.name}
                  </Typography.Text>
                </Flex>
                <SessionStateTag state={session.state} estimated={session.estimated} />
              </Flex>

              {session.goal && (
                <Typography.Paragraph ellipsis={{ rows: 2 }} style={{ margin: 0, fontSize: 13 }}>
                  {session.goal}
                </Typography.Paragraph>
              )}

              <Flex gap={8} wrap align="center" style={{ fontSize: 12 }}>
                {accountLabel && (
                  <Typography.Text type="secondary">
                    <UserOutlined style={{ marginInlineEnd: 4 }} />
                    {accountLabel}
                  </Typography.Text>
                )}
                {session.host && (
                  <Tag icon={<CloudServerOutlined />} style={{ marginInlineEnd: 0 }}>
                    {session.host}
                  </Tag>
                )}
                <Tooltip title={session.workspace}>
                  <Typography.Text type="secondary" ellipsis style={{ maxWidth: 200 }}>
                    <FolderOutlined style={{ marginInlineEnd: 4 }} />
                    {session.workspace}
                  </Typography.Text>
                </Tooltip>
                <Tooltip title={formatDateTime(session.updatedAt)}>
                  <Typography.Text type="secondary" style={{ marginInlineStart: "auto" }}>
                    {formatAgo(session.updatedAt)}
                  </Typography.Text>
                </Tooltip>
              </Flex>
            </Flex>
          </Card>
        );
      })}
    </Flex>
  );

  const detailPanel = selectedSession ? (
    <Flex vertical gap={16} style={{ minWidth: 0 }}>
      <Card styles={{ body: { padding: isMobile ? 12 : 16 } }}>
        <Flex vertical gap={12} style={{ minWidth: 0 }}>
          <Flex justify="space-between" align={isMobile ? "flex-start" : "center"} vertical={isMobile} gap={10}>
            <Flex align="center" gap={8} wrap style={{ minWidth: 0 }}>
              <SessionKindIcon kind={selectedSession.kind} size={22} />
              <Typography.Title level={5} style={{ margin: 0 }}>
                {selectedSession.name}
              </Typography.Title>
              <SessionStateTag state={selectedSession.state} estimated={selectedSession.estimated} />
            </Flex>
            <Flex gap={8} wrap>
              <Button
                size="small"
                icon={<EditOutlined />}
                aria-label="Rename session"
                onClick={() => openRenameModal(selectedSession)}
              >
                Rename
              </Button>
              <Button
                size="small"
                icon={<AimOutlined />}
                aria-label="Edit goal"
                onClick={() => openGoalModal(selectedSession)}
              >
                Edit goal
              </Button>
              {selectedSession.state !== "stopped" && (
                <Popconfirm
                  title="Stop this session?"
                  description="The running process in this terminal will be stopped."
                  okText="Stop"
                  cancelText="Cancel"
                  okButtonProps={{ danger: true }}
                  onConfirm={() => void handleStop(selectedSession)}
                >
                  <Button
                    size="small"
                    danger
                    aria-label="Stop session"
                    icon={<StopOutlined />}
                    loading={busyAction === `stop:${selectedSession.id}`}
                  >
                    Stop
                  </Button>
                </Popconfirm>
              )}
              {selectedSession.state === "stopped" && selectedSession.resumable && (
                <Button
                  size="small"
                  type="primary"
                  aria-label="Resume session"
                  icon={<PlayCircleOutlined />}
                  loading={busyAction === `resume:${selectedSession.id}`}
                  onClick={() => void handleResume(selectedSession)}
                >
                  Resume
                </Button>
              )}
              {selectedSession.state === "stopped" && (
                <Popconfirm
                  title="Delete this session?"
                  description="This removes the session and its saved history."
                  okText="Delete"
                  cancelText="Cancel"
                  okButtonProps={{ danger: true }}
                  onConfirm={() => void handleDelete(selectedSession)}
                >
                  <Button
                    size="small"
                    danger
                    aria-label="Delete session"
                    icon={<DeleteOutlined />}
                    loading={busyAction === `delete:${selectedSession.id}`}
                  >
                    Delete
                  </Button>
                </Popconfirm>
              )}
            </Flex>
          </Flex>

          <Flex gap={12} wrap align="center" style={{ fontSize: 13 }}>
            {selectedSession.account && (
              <Typography.Text type="secondary">
                <UserOutlined style={{ marginInlineEnd: 4 }} />
                {formatAccount(selectedSession.account)}
              </Typography.Text>
            )}
            {selectedSession.host && (
              <Tag icon={<CloudServerOutlined />} style={{ marginInlineEnd: 0 }}>
                {selectedSession.host}
              </Tag>
            )}
            <Typography.Text type="secondary" style={{ wordBreak: "break-all" }}>
              <FolderOutlined style={{ marginInlineEnd: 4 }} />
              {selectedSession.workspace}
            </Typography.Text>
            <Tooltip title={formatDateTime(selectedSession.updatedAt)}>
              <Typography.Text type="secondary">{formatAgo(selectedSession.updatedAt)}</Typography.Text>
            </Tooltip>
          </Flex>

          {selectedSession.goal && (
            <Typography.Paragraph style={{ margin: 0 }}>{selectedSession.goal}</Typography.Paragraph>
          )}

          {(selectedSession.kind === "shell" || Boolean(selectedSession.host)) && (
            <Flex
              align={isMobile ? "flex-start" : "center"}
              justify="space-between"
              vertical={isMobile}
              gap={8}
              style={{
                padding: "8px 12px",
                borderRadius: token.borderRadius,
                background: token.colorBgElevated,
              }}
            >
              <Flex vertical gap={2}>
                <Typography.Text strong>Let agents type here</Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  Other agent sessions can then run commands in this terminal without asking you.
                </Typography.Text>
              </Flex>
              <Switch
                aria-label="Let agents type here"
                checked={selectedSession.allowAgentInput}
                loading={busyAction === `agent-input:${selectedSession.id}`}
                onChange={(checked) => void handleToggleAgentInput(selectedSession, checked)}
              />
            </Flex>
          )}

          <SessionTerminal
            session={selectedSession}
            isMobile={isMobile}
            onSessionUpdated={upsertSession}
          />
        </Flex>
      </Card>

      <Card
        size="small"
        title="Shared folder notes"
        extra={
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {selectedSession.workspace}
          </Typography.Text>
        }
        styles={{ body: { padding: isMobile ? 12 : 16 } }}
      >
        <Flex vertical gap={12}>
          {notesError && <Alert type="error" showIcon title={notesError} />}
          <Flex gap={8}>
            <Input
              value={noteDraft}
              onChange={(event) => setNoteDraft(event.target.value)}
              onPressEnter={() => void handleAddNote()}
              aria-label="New folder note"
              placeholder="Write a note to share with sessions in this folder."
              disabled={addingNote}
            />
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => void handleAddNote()}
              loading={addingNote}
              disabled={!noteDraft.trim()}
            >
              Add note
            </Button>
          </Flex>

          {notesLoading ? (
            <Skeleton active paragraph={{ rows: 2 }} />
          ) : notes.length === 0 ? (
            <Typography.Text type="secondary">
              No notes for this folder yet. Add one to share context between sessions.
            </Typography.Text>
          ) : (
            <Flex vertical gap={8}>
              {notes.map((note) => (
                <Flex
                  key={note.id}
                  justify="space-between"
                  align="flex-start"
                  gap={8}
                  style={{
                    padding: "8px 10px",
                    borderRadius: token.borderRadius,
                    border: `1px solid ${token.colorBorderSecondary}`,
                  }}
                >
                  <Flex vertical gap={2} style={{ minWidth: 0, flex: 1 }}>
                    <Typography.Text style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                      {note.text}
                    </Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {note.from} · {formatAgo(note.at)}
                    </Typography.Text>
                  </Flex>
                  <Button
                    type="text"
                    danger
                    size="small"
                    icon={<DeleteOutlined />}
                    aria-label="Delete note"
                    loading={deletingNoteId === note.id}
                    onClick={() => void handleDeleteNote(note.id)}
                  />
                </Flex>
              ))}
            </Flex>
          )}
        </Flex>
      </Card>
    </Flex>
  ) : (
    <Card>
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={
          sessions.length > 0
            ? "Choose a session from the list to view its terminal."
            : "Start a session to open a live terminal."
        }
      />
    </Card>
  );

  return (
    <Flex vertical gap={16}>
      <Flex justify="space-between" align={isMobile ? "flex-start" : "center"} vertical={isMobile} gap={12}>
        <div>
          <Typography.Title level={4} style={{ margin: 0 }}>
            Sessions
          </Typography.Title>
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            Live terminal sessions running on this computer or over SSH.
          </Typography.Text>
        </div>
        <Flex gap={8} wrap>
          <Button icon={<CloudServerOutlined />} onClick={() => setHostsModalOpen(true)}>
            SSH computers
          </Button>
          <Button
            type="primary"
            icon={<PlusOutlined />}
            disabled={!supported}
            onClick={() => setNewModalOpen(true)}
          >
            New session
          </Button>
        </Flex>
      </Flex>

      {!supported && (
        <Alert
          type="info"
          showIcon
          title="Sessions are not available."
          description={unsupportedReason ?? "Terminal sessions are not supported in this environment."}
        />
      )}

      {loadError && <Alert type="error" showIcon title={loadError} />}

      {isMobile ? (
        selectedSession ? (
          <Flex vertical gap={12}>
            <Button
              icon={<ArrowLeftOutlined />}
              onClick={() => setSelectedId(null)}
              style={{ alignSelf: "flex-start" }}
            >
              All sessions
            </Button>
            {detailPanel}
          </Flex>
        ) : (
          sessionList
        )
      ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "340px minmax(0, 1fr)",
            gap: 20,
            alignItems: "start",
          }}
        >
          {sessionList}
          {detailPanel}
        </div>
      )}

      <NewSessionModal
        open={newModalOpen}
        isMobile={isMobile}
        hosts={hosts}
        onClose={() => setNewModalOpen(false)}
        onCreated={(created) => {
          setNewModalOpen(false);
          upsertSession(created);
          setSelectedId(created.id);
        }}
      />

      <SessionHostsModal
        open={hostsModalOpen}
        hosts={hosts}
        onClose={() => setHostsModalOpen(false)}
        onChange={setHosts}
      />

      <Modal
        open={renameTarget !== null}
        title="Rename session"
        okText="Save"
        cancelText="Cancel"
        confirmLoading={savingMeta}
        onOk={() => void saveRename()}
        onCancel={() => setRenameTarget(null)}
        destroyOnHidden
      >
        <Input
          value={renameValue}
          onChange={(event) => setRenameValue(event.target.value)}
          onPressEnter={() => void saveRename()}
          aria-label="Session name"
          placeholder="Enter a session name"
        />
      </Modal>

      <Modal
        open={goalTarget !== null}
        title="Edit goal"
        okText="Save"
        cancelText="Cancel"
        confirmLoading={savingMeta}
        onOk={() => void saveGoal()}
        onCancel={() => setGoalTarget(null)}
        destroyOnHidden
      >
        <Input.TextArea
          value={goalValue}
          onChange={(event) => setGoalValue(event.target.value)}
          autoSize={{ minRows: 3, maxRows: 8 }}
          aria-label="Session goal"
          placeholder="Describe the goal for this session."
        />
      </Modal>
    </Flex>
  );
}
