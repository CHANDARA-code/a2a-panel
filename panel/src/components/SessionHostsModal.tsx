import { useEffect, useState } from "react";
import { Alert, App as AntApp, Button, Card, Empty, Flex, Form, Input, Modal, Typography } from "antd";
import { DeleteOutlined, PlusOutlined } from "@ant-design/icons";
import { api } from "../api";
import type { SessionHost } from "../api";

export interface SessionHostsModalProps {
  open: boolean;
  hosts: SessionHost[];
  onClose: () => void;
  onChange: (hosts: SessionHost[]) => void;
}

interface AddHostValues {
  label: string;
  target: string;
}

export function SessionHostsModal({ open, hosts, onClose, onChange }: SessionHostsModalProps) {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm<AddHostValues>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setError(null);
      form.resetFields();
    }
  }, [open, form]);

  const persist = async (nextHosts: SessionHost[], successText: string) => {
    setSaving(true);
    setError(null);
    try {
      const saved = await api.saveSessionHosts(nextHosts);
      onChange(saved);
      message.success(successText);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save SSH computers.");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const addHost = async () => {
    let values: AddHostValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    const label = values.label.trim();
    const target = values.target.trim();
    if (hosts.some((host) => host.label === label)) {
      setError("A computer with that label is already saved.");
      return;
    }
    const ok = await persist([...hosts, { label, target }], "SSH computer saved.");
    if (ok) form.resetFields();
  };

  const removeHost = async (label: string) => {
    await persist(
      hosts.filter((host) => host.label !== label),
      "SSH computer removed.",
    );
  };

  return (
    <Modal open={open} onCancel={onClose} title="SSH computers" footer={null} width={540} destroyOnHidden>
      <Flex vertical gap={16}>
        <Alert
          type="info"
          showIcon
          title="Uses your existing SSH keys. Passwords are never stored."
        />
        {error && <Alert type="error" showIcon title={error} />}

        {hosts.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="No SSH computers are saved yet. Add one below to run sessions on another computer."
          />
        ) : (
          <Flex vertical gap={8}>
            {hosts.map((host) => (
              <Card key={host.label} size="small" styles={{ body: { padding: "10px 12px" } }}>
                <Flex justify="space-between" align="center" gap={8}>
                  <Flex vertical style={{ minWidth: 0 }}>
                    <Typography.Text strong ellipsis>
                      {host.label}
                    </Typography.Text>
                    <Typography.Text type="secondary" code ellipsis style={{ fontSize: 12 }}>
                      {host.target}
                    </Typography.Text>
                  </Flex>
                  <Button
                    danger
                    type="text"
                    icon={<DeleteOutlined />}
                    aria-label={`Remove ${host.label}`}
                    disabled={saving}
                    onClick={() => void removeHost(host.label)}
                  />
                </Flex>
              </Card>
            ))}
          </Flex>
        )}

        <Form form={form} layout="vertical" requiredMark={false} disabled={saving}>
          <Form.Item
            name="label"
            label="Label"
            extra="Use letters, digits, dots, dashes and underscores."
            rules={[
              { required: true, whitespace: true, message: "Enter a label for this computer." },
              { pattern: /^\s*[\w.-]+\s*$/, message: "Use only letters, digits, dots, dashes and underscores, for example build-server." },
            ]}
          >
            <Input placeholder="build-server" />
          </Form.Item>
          <Form.Item
            name="target"
            label="Target"
            rules={[{ required: true, whitespace: true, message: "Enter an SSH target." }]}
          >
            <Input placeholder="user@host or an alias from ~/.ssh/config" />
          </Form.Item>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => void addHost()} loading={saving}>
            Add computer
          </Button>
        </Form>
      </Flex>
    </Modal>
  );
}
