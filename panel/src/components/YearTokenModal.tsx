import { useEffect, useId, useState } from "react";
import { Alert, App as AntApp, Flex, Input, Modal, Typography } from "antd";
import { accountDisplayName, api } from "../api";
import type { Account } from "../api";

interface YearTokenModalProps {
  account: Account | null;
  onClose: () => void;
  onSaved: (account: Account) => void;
}

export function YearTokenModal({ account, onClose, onSaved }: YearTokenModalProps) {
  const { message } = AntApp.useApp();
  const inputId = useId();
  const [tokenValue, setTokenValue] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setTokenValue("");
    setError(null);
  }, [account]);

  const trimmed = tokenValue.trim();

  const handleClose = () => {
    if (submitting) return;
    setTokenValue("");
    setError(null);
    onClose();
  };

  const handleSubmit = async () => {
    if (!account || submitting || !trimmed) return;
    setSubmitting(true);
    setError(null);
    try {
      const saved = await api.setYearToken(account.id, trimmed);
      message.success("One-year token saved");
      setTokenValue("");
      setError(null);
      onSaved(saved);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the one-year token");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={account !== null}
      title={account ? `One-year token for ${accountDisplayName(account)}` : "One-year token"}
      okText="Save"
      cancelText="Cancel"
      onOk={handleSubmit}
      confirmLoading={submitting}
      okButtonProps={{ disabled: trimmed.length === 0 || submitting }}
      cancelButtonProps={{ disabled: submitting }}
      onCancel={handleClose}
      destroyOnHidden
    >
      <Flex vertical gap={14} style={{ marginTop: 12 }}>
        {error && <Alert type="error" showIcon title={error} />}
        <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
          Claude sign-ins have a fixed end date. A one-year token lasts longer and uses the same plan and limits.
        </Typography.Paragraph>
        <Flex vertical gap={4}>
          <Typography.Text>
            1. Run this in a terminal and approve it in the browser with the account you want to use:
          </Typography.Text>
          <Typography.Paragraph copyable code style={{ margin: 0, wordBreak: "break-word" }}>
            claude setup-token
          </Typography.Paragraph>
        </Flex>
        <Flex vertical gap={6}>
          <Typography.Text>
            2. <label htmlFor={inputId}>Paste the token</label>
          </Typography.Text>
          <Input.Password
            id={inputId}
            value={tokenValue}
            onChange={(e) => setTokenValue(e.target.value)}
            onPressEnter={() => {
              if (trimmed.length > 0 && !submitting) handleSubmit();
            }}
            autoComplete="off"
            placeholder="sk-ant-oat01-…"
            visibilityToggle={false}
            disabled={submitting}
          />
        </Flex>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          Stored only on this computer, readable only by you. Remote Control and claude.ai connectors do not work with it.
        </Typography.Text>
      </Flex>
    </Modal>
  );
}
