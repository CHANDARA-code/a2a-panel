import { useEffect, useRef, useState } from "react";
import { Alert, Flex, Input, Modal, Typography, theme } from "antd";
import { api } from "../api";

export interface AddMarketModalProps {
  onClose: () => void;
  onAdded: (label: string) => void;
}

export function AddMarketModal({ onClose, onAdded }: AddMarketModalProps) {
  const { token } = theme.useToken();
  const [address, setAddress] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  const cancel = () => {
    request.current?.abort();
    request.current = null;
    onClose();
  };

  const add = async () => {
    const wanted = address.trim();
    if (!wanted || request.current) return;
    const current = new AbortController();
    request.current = current;
    setAdding(true);
    setError(null);
    try {
      const { label } = await api.addPluginMarket(wanted, current.signal);
      if (request.current === current) onAdded(label);
    } catch (err) {
      if (request.current !== current) return;
      request.current = null;
      setAdding(false);
      setError(err instanceof Error ? err.message : "Could not add this market");
    }
  };

  return (
    <Modal
      open
      title="Add a market"
      okText="Add"
      okButtonProps={{ disabled: !address.trim(), loading: adding }}
      onOk={() => void add()}
      onCancel={cancel}
    >
      <Flex vertical gap={12}>
        <Typography.Paragraph style={{ margin: 0, color: token.colorTextSecondary }}>
          Other developers can offer plugins in their own market. a2a-panel does not check those plugins. They run in the same closed frame as all others: no network and no token.
        </Typography.Paragraph>
        <Input
          autoFocus
          aria-label="Market address"
          placeholder="owner/repo"
          value={address}
          maxLength={300}
          status={error ? "error" : undefined}
          onChange={(event) => {
            setAddress(event.target.value);
            setError(null);
          }}
          onPressEnter={() => void add()}
        />
        <Typography.Text style={{ fontSize: 12, color: token.colorTextSecondary }}>
          A GitHub repository as owner/repo, or the https address of a market.json.
        </Typography.Text>
        {error && <Alert type="error" showIcon title={error} />}
      </Flex>
    </Modal>
  );
}
