import { useCallback, useEffect, useState } from "react";
import { Alert, App as AntApp, Button, Flex, Input, Modal, Skeleton, Typography } from "antd";
import { CopyOutlined, LinkOutlined } from "@ant-design/icons";
import { api } from "../api";
import type { RemoteLockSetup } from "../api";

export interface RemoteLockModalProps {
  open: boolean;
  replacing: boolean;
  onClose: () => void;
  onConfirmed: () => void;
}

export function formatSecretGroups(secret: string): string {
  return secret.replace(/\s+/g, "").replace(/(.{4})(?=.)/g, "$1 ");
}

export function RemoteLockModal({ open, replacing, onClose, onConfirmed }: RemoteLockModalProps) {
  const { message } = AntApp.useApp();
  const [setupData, setSetupData] = useState<RemoteLockSetup | null>(null);
  const [loading, setLoading] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const clearLocalState = useCallback(() => {
    setSetupData(null);
    setSetupError(null);
    setCode("");
    setConfirmError(null);
    setLoading(false);
    setConfirming(false);
  }, []);

  const loadSetup = useCallback(async (signal: { active: boolean }) => {
    setLoading(true);
    setSetupError(null);
    setSetupData(null);
    try {
      const next = await api.setupRemoteLock();
      if (!signal.active) return;
      setSetupData(next);
    } catch (err) {
      if (!signal.active) return;
      setSetupError(err instanceof Error ? err.message : "Could not create an unlock key.");
    } finally {
      if (signal.active) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      clearLocalState();
      return;
    }
    const signal = { active: true };
    setCode("");
    setConfirmError(null);
    void loadSetup(signal);
    return () => {
      signal.active = false;
      setSetupData(null);
      setCode("");
    };
  }, [open, loadSetup, clearLocalState]);

  const handleClose = () => {
    clearLocalState();
    onClose();
  };

  const handleCopy = async () => {
    if (!setupData) return;
    const raw = setupData.secret.replace(/\s+/g, "");
    try {
      await navigator.clipboard.writeText(raw);
      message.success("Key copied.");
    } catch {
      message.error("Could not copy the key.");
    }
  };

  const handleConfirm = async () => {
    const trimmed = code.trim();
    if (!setupData || !/^\d{6}$/.test(trimmed) || confirming) return;
    setConfirming(true);
    setConfirmError(null);
    try {
      await api.confirmRemoteLock(trimmed);
      clearLocalState();
      message.success("Unlock code is set up.");
      onConfirmed();
    } catch (err) {
      setConfirmError(err instanceof Error ? err.message : "Could not confirm that code.");
    } finally {
      setConfirming(false);
    }
  };

  const safeOtpAuthUrl = setupData && setupData.url.startsWith("otpauth://") ? setupData.url : null;
  const codeValid = /^\d{6}$/.test(code.trim());

  return (
    <Modal
      open={open}
      title={replacing ? "Replace unlock code" : "Set up unlock code"}
      onCancel={handleClose}
      destroyOnHidden
      mask={{ closable: !confirming }}
      footer={
        <Flex justify="end" gap={8}>
          <Button onClick={handleClose} disabled={confirming}>
            Cancel
          </Button>
          <Button
            type="primary"
            onClick={() => void handleConfirm()}
            loading={confirming}
            disabled={!setupData || !codeValid}
          >
            Confirm
          </Button>
        </Flex>
      }
    >
      <Flex vertical gap={16}>
        <Flex vertical gap={4}>
          <Typography.Text strong>1. Open your authenticator app</Typography.Text>
          <Typography.Paragraph style={{ margin: 0 }}>
            You need an authenticator app such as Google Authenticator, 1Password, or Apple Passwords to generate unlock codes. Add the key below to your app, then enter the 6-digit code it shows to finish setup.
          </Typography.Paragraph>
        </Flex>

        <Flex vertical gap={8}>
          <Typography.Text strong>2. Add this key</Typography.Text>
          {loading && <Skeleton active paragraph={{ rows: 2 }} />}
          {setupError && (
            <Alert
              type="error"
              showIcon
              title={setupError}
              action={
                <Button size="small" onClick={() => void loadSetup({ active: true })}>
                  Try again
                </Button>
              }
            />
          )}
          {setupData && (
            <Flex vertical gap={8}>
              <Flex align="center" gap={8} wrap>
                <Typography.Text
                  code
                  style={{ fontSize: 15, letterSpacing: "0.06em", padding: "4px 8px" }}
                >
                  {formatSecretGroups(setupData.secret)}
                </Typography.Text>
                <Button icon={<CopyOutlined />} onClick={() => void handleCopy()}>
                  Copy key
                </Button>
              </Flex>
              {safeOtpAuthUrl && (
                <Typography.Link href={safeOtpAuthUrl}>
                  <LinkOutlined style={{ marginInlineEnd: 6 }} />
                  Open in authenticator app on this device
                </Typography.Link>
              )}
            </Flex>
          )}
        </Flex>

        <Flex vertical gap={8}>
          <Typography.Text strong>3. Enter the 6-digit code</Typography.Text>
          {confirmError && <Alert type="error" showIcon title={confirmError} />}
          <Input
            value={code}
            onChange={(event) => {
              setCode(event.target.value);
              if (confirmError) setConfirmError(null);
            }}
            onPressEnter={() => void handleConfirm()}
            aria-label="6-digit unlock code"
            placeholder="123456"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            disabled={!setupData || confirming}
            style={{ maxWidth: 200 }}
          />
        </Flex>
      </Flex>
    </Modal>
  );
}
