import { useEffect, useMemo, useState } from "react";
import { Alert, App as AntApp, AutoComplete, Button, Drawer, Flex, Form, Input, Modal, Radio, Select, Typography } from "antd";
import { CodeOutlined } from "@ant-design/icons";
import { accountDisplayName, api } from "../api";
import type { Account, Session, SessionHost, SessionKind } from "../api";
import { effortLabel, effortOf, effortsOf, modeOf, modesOf } from "../agentModes";
import type { SessionAutonomy, SessionEffort } from "../agentModes";
import { AccountStatusDot } from "./StatusTag";
import { ProviderIcon } from "./ProviderIcon";

export interface NewSessionModalProps {
  open: boolean;
  isMobile: boolean;
  hosts: SessionHost[];
  onClose: () => void;
  onCreated: (session: Session) => void;
}

const LOCAL_HOST = "__local__";

interface FormValues {
  kind: SessionKind;
  account?: string;
  workspace: string;
  host: string;
  name: string;
  goal?: string;
  prompt?: string;
  autonomy: SessionAutonomy;
  effort: SessionEffort | "";
}

const DEFAULT_VALUES: FormValues = {
  kind: "claude",
  workspace: "",
  host: LOCAL_HOST,
  name: "",
  goal: "",
  prompt: "",
  autonomy: "ask",
  effort: "",
};

const SESSION_TYPES: { value: SessionKind; label: string }[] = [
  { value: "shell", label: "Shell" },
  { value: "claude", label: "Claude Code" },
  { value: "codex", label: "Codex" },
  { value: "agy", label: "Antigravity" },
];

export function NewSessionModal({ open, isMobile, hosts, onClose, onCreated }: NewSessionModalProps) {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm<FormValues>();
  const [workspaces, setWorkspaces] = useState<string[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [formKey, setFormKey] = useState(0);

  const kind = Form.useWatch("kind", form) ?? DEFAULT_VALUES.kind;
  const autonomy = Form.useWatch("autonomy", form) ?? DEFAULT_VALUES.autonomy;

  useEffect(() => {
    if (!open) return;
    setSubmitError(null);
    form.resetFields();
    setFormKey((k) => k + 1);
    api.workspaces().then(setWorkspaces).catch(() => {});
    api.accounts().then((res) => setAccounts(res.accounts)).catch(() => {});
  }, [open, form]);

  const matchingAccounts = useMemo(() => {
    if (kind === "shell") return [];
    return accounts.filter((account) => account.provider === kind);
  }, [accounts, kind]);

  useEffect(() => {
    if (!open || kind === "shell") return;
    form.setFieldsValue({
      autonomy: modeOf(kind, form.getFieldValue("autonomy")).id,
      effort: effortOf(kind, form.getFieldValue("effort")) ?? "",
    });
  }, [open, kind, form]);

  useEffect(() => {
    if (!open || kind === "shell") return;
    const current = form.getFieldValue("account");
    const exists = matchingAccounts.some((account) => account.id === current);
    if (!exists) {
      form.setFieldValue("account", matchingAccounts[0]?.id);
    }
  }, [open, kind, matchingAccounts, form]);

  const submit = async () => {
    let values: FormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const created = await api.createSession({
        name: values.name.trim(),
        kind: values.kind,
        account: values.kind === "shell" ? null : values.account || null,
        workspace: values.workspace.trim(),
        host: values.host === LOCAL_HOST ? null : values.host,
        goal: values.goal?.trim() || undefined,
        autonomy: values.kind === "shell" ? "ask" : values.autonomy,
        effort: values.kind === "shell" ? undefined : values.effort || undefined,
        prompt: values.prompt?.trim() || undefined,
      });
      message.success("Session started.");
      onCreated(created);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Could not start the session.");
    } finally {
      setSubmitting(false);
    }
  };

  const computerOptions = useMemo(
    () => [
      { value: LOCAL_HOST, label: "This computer" },
      ...hosts.map((host) => ({
        value: host.label,
        label: `${host.label} (${host.target})`,
      })),
    ],
    [hosts],
  );

  const content = (
    <Form key={formKey} form={form} initialValues={DEFAULT_VALUES} layout="vertical" requiredMark={false} disabled={submitting}>
      {submitError && <Alert type="error" showIcon title={submitError} style={{ marginBottom: 16 }} />}

      <Form.Item name="kind" label="Type" rules={[{ required: true, message: "Choose a session type." }]}>
        <Radio.Group optionType="button" buttonStyle="solid" style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {SESSION_TYPES.map((item) => (
            <Radio.Button key={item.value} value={item.value}>
              <Flex align="center" gap={6} style={{ height: "100%" }}>
                {item.value === "shell" ? <CodeOutlined /> : <ProviderIcon provider={item.value} size={14} />}
                <span>{item.label}</span>
              </Flex>
            </Radio.Button>
          ))}
        </Radio.Group>
      </Form.Item>

      {kind !== "shell" && (
        <Form.Item name="account" label="Account" rules={[{ required: true, message: "Choose an account." }]}>
          <Select
            placeholder="Select an account"
            notFoundContent="No accounts are configured for this agent."
            options={matchingAccounts.map((account) => ({
              value: account.id,
              label: accountDisplayName(account),
              id: account.id,
              state: account.status?.state ?? "unknown",
            }))}
            optionRender={(option) => {
              const item = option.data as unknown as {
                label?: string;
                id?: string;
                state?: Account["status"]["state"];
              };
              return (
                <Flex align="center" justify="space-between" gap={8}>
                  <Flex align="center" gap={6}>
                    {item.state && <AccountStatusDot state={item.state} />}
                    <Typography.Text>{item.label ?? ""}</Typography.Text>
                  </Flex>
                  {item.id && (
                    <Typography.Text type="secondary" code style={{ fontSize: 11 }}>
                      {item.id}
                    </Typography.Text>
                  )}
                </Flex>
              );
            }}
          />
        </Form.Item>
      )}

      <Form.Item
        name="workspace"
        label="Folder"
        rules={[{ required: true, whitespace: true, message: "Enter the folder path." }]}
      >
        <AutoComplete
          options={workspaces.map((value) => ({ value }))}
          filterOption={(input, option) => (option?.value ?? "").toLowerCase().includes(input.toLowerCase())}
          placeholder="/Users/you/project"
        />
      </Form.Item>

      <Form.Item name="host" label="Computer">
        <Select options={computerOptions} />
      </Form.Item>

      <Form.Item
        name="name"
        label="Name"
        rules={[{ required: true, whitespace: true, message: "Enter a name for this session." }]}
      >
        <Input placeholder="Fix checkout bug" />
      </Form.Item>

      <Form.Item name="goal" label="Goal">
        <Input placeholder="Describe what you want to finish in this session." />
      </Form.Item>

      <Form.Item name="prompt" label="First message">
        <Input.TextArea
          autoSize={{ minRows: 3, maxRows: 8 }}
          placeholder="Optional first message to send as soon as the session starts."
        />
      </Form.Item>

      {kind !== "shell" && (
        <>
          <Form.Item name="autonomy" label="Mode">
            <Radio.Group aria-label="Mode" style={{ display: "grid", gap: 8 }}>
              {modesOf(kind).map((mode) => (
                <Radio key={mode.id} value={mode.id}>
                  {mode.label}
                  <Typography.Text type="secondary" style={{ display: "block", fontSize: 13 }}>
                    {mode.hint}
                  </Typography.Text>
                </Radio>
              ))}
            </Radio.Group>
          </Form.Item>
          <Form.Item name="effort" label="Effort">
            <Select
              options={[
                { value: "", label: effortLabel(null) },
                ...effortsOf(kind).map(({ id, label }) => ({ value: id, label })),
              ]}
            />
          </Form.Item>
          {autonomy === "auto" && (
            <Alert
              type="warning"
              showIcon
              title="This agent can edit files and run commands without asking for your approval first."
            />
          )}
        </>
      )}
    </Form>
  );

  const footer = (
    <Flex justify="end" gap={8}>
      <Button onClick={onClose} disabled={submitting}>
        Cancel
      </Button>
      <Button type="primary" onClick={() => void submit()} loading={submitting}>
        Start session
      </Button>
    </Flex>
  );

  if (isMobile) {
    return (
      <Drawer
        open={open}
        onClose={onClose}
        placement="bottom"
        size="92dvh"
        title="New session"
        destroyOnHidden
        footer={footer}
      >
        {content}
      </Drawer>
    );
  }

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title="New session"
      width={620}
      footer={footer}
      destroyOnHidden
      mask={{ closable: !submitting }}
    >
      {content}
    </Modal>
  );
}
