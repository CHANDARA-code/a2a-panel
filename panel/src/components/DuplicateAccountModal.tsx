import { useEffect, useState } from "react";
import { Alert, Form, InputNumber, Modal, Typography } from "antd";
import { accountDisplayName, api } from "../api";
import type { Account } from "../api";
import { ModelSelect } from "./ModelSelect";

interface DuplicateAccountModalProps {
  account: Account | null;
  onClose: () => void;
  onDuplicated: (accounts: Account[]) => void;
}

interface DuplicateFormValues {
  count: number;
  model?: string | null;
}

export function DuplicateAccountModal({ account, onClose, onDuplicated }: DuplicateAccountModalProps) {
  const [form] = Form.useForm<DuplicateFormValues>();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!account) return;
    setError(null);
    form.resetFields();
    form.setFieldsValue({ count: 1, model: null });
  }, [account, form]);

  const handleSubmit = async () => {
    if (!account || submitting) return;
    let values: DuplicateFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const created = await api.duplicateAccount(account.id, {
        count: Number(values.count),
        model: values.model?.trim() || null,
      });
      onDuplicated(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not duplicate the account");
    } finally {
      setSubmitting(false);
    }
  };

  const explanation = account?.apiKey
    ? "Each copy gets its own copy of the API key. They share the usage limit of that key. If you change the key later, change it in every copy."
    : "Copies use the same sign-in, so you do not sign in again. They also share its usage limit and token budget. Give each copy its own name, model or role in a team.";

  return (
    <Modal
      open={account !== null}
      title={account ? `Duplicate ${accountDisplayName(account)}` : "Duplicate account"}
      okText="Duplicate"
      cancelText="Cancel"
      onOk={handleSubmit}
      confirmLoading={submitting}
      cancelButtonProps={{ disabled: submitting }}
      onCancel={() => {
        if (!submitting) onClose();
      }}
      destroyOnHidden
    >
      <Form
        form={form}
        layout="vertical"
        requiredMark={false}
        disabled={submitting}
        initialValues={{ count: 1, model: null }}
        onFinish={handleSubmit}
      >
        {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }} />}
        <Typography.Paragraph type="secondary" style={{ marginBottom: 16 }}>
          {explanation}
        </Typography.Paragraph>
        <Form.Item
          name="count"
          label="How many copies?"
          rules={[
            { required: true, message: "Enter how many copies to create" },
            { type: "integer", min: 1, max: 10, message: "Enter a whole number from 1 to 10" },
          ]}
        >
          <InputNumber<number>
            min={1}
            max={10}
            step={1}
            precision={0}
            style={{ width: "100%" }}
            onPressEnter={() => form.submit()}
          />
        </Form.Item>
        <Form.Item name="model" label="Model (optional)">
          <ModelSelect accountId={account?.id} placeholder="Same as the original" />
        </Form.Item>
      </Form>
    </Modal>
  );
}
