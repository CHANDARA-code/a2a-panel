import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, App as AntApp, AutoComplete, Button, Flex, Form, Input, Modal, Select, Space, Tag, Typography } from "antd";
import { ApiOutlined, CheckCircleOutlined, CloseCircleOutlined, RadarChartOutlined } from "@ant-design/icons";
import { api } from "../api";
import type { Account, AccountModel, ApiService, GatewayProbeResult, ProviderId } from "../api";
import { ServiceLogo } from "./ServiceLogo";

export type ApiKeyModalMode = "api-key" | "gateway";

interface ApiKeyModalProps {
  open: boolean;
  account: Account | null;
  accounts: Account[];
  installed: ProviderId[];
  isMobile: boolean;
  mode?: ApiKeyModalMode;
  initialService?: string;
  onClose: () => void;
  onSaved: (account: Account) => void;
}

interface FormValues {
  service: string;
  id: string;
  label?: string;
  key?: string;
  baseUrl?: string;
  model?: string;
  fastModel?: string;
}

const ENGINE_NAMES: Record<"claude" | "codex", string> = { claude: "Claude Code", codex: "Codex" };

function freeId(base: string, taken: Set<string>) {
  for (let n = 1; n < 1000; n++) {
    const id = `${base}-${n}`;
    if (!taken.has(id)) return id;
  }
  return base;
}

export function ApiKeyModal({ open, account, accounts, installed, isMobile, mode = "api-key", initialService, onClose, onSaved }: ApiKeyModalProps) {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm<FormValues>();
  const [services, setServices] = useState<ApiService[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<GatewayProbeResult | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<AccountModel[]>([]);
  const serviceId = Form.useWatch("service", form);
  const editing = account !== null;
  const service = services.find((item) => item.id === (editing ? account.apiKey?.service : serviceId));
  const isGatewayMode = mode === "gateway" || service?.category === "gateway";
  const engineMissing = !editing && service !== undefined && !installed.includes(service.engine);
  const serviceUnknown = !editing && initialService !== undefined && services.length > 0 && !services.some((item) => item.id === initialService);

  useEffect(() => {
    if (!open) return;
    setLoadError(null);
    setProbeResult(null);
    setDiscoveredModels([]);
    api.apiServices().then(setServices).catch((err) => setLoadError(err instanceof Error ? err.message : "Could not load the services"));
  }, [open]);

  const pickService = useCallback(
    (id: string, list: ApiService[] = services) => {
      const next = list.find((item) => item.id === id);
      if (!next) return;
      const taken = new Set(accounts.map((item) => item.id));
      setProbeResult(null);
      setDiscoveredModels([]);
      form.setFieldsValue({
        service: next.id,
        id: freeId(next.id, taken),
        label: next.name,
        baseUrl: next.baseUrl ?? "",
        model: next.models.main,
        fastModel: next.models.fast,
      });
    },
    [accounts, form, services],
  );

  const pickServiceRef = useRef(pickService);
  pickServiceRef.current = pickService;

  useEffect(() => {
    if (!open || !services.length) return;
    form.resetFields();
    setProbeResult(null);
    setDiscoveredModels([]);
    if (editing && account.apiKey) {
      const current = services.find((item) => item.id === account.apiKey?.service);
      form.setFieldsValue({
        service: account.apiKey.service,
        baseUrl: account.apiKey.baseUrl ?? current?.baseUrl ?? "",
        model: account.model ?? "",
        fastModel: account.apiKey.fastModel ?? "",
      });
    } else if (initialService) {
      pickServiceRef.current(initialService);
    }
  }, [open, services, editing, account, initialService, form]);

  const gatewayPresets = useMemo(
    () => services.filter((item) => item.category === "gateway"),
    [services],
  );

  const visibleServices = useMemo(() => {
    if (editing || mode !== "gateway") return services;
    const gateways = services.filter((item) => item.category === "gateway");
    return gateways.length ? gateways : services;
  }, [editing, mode, services]);

  const options = useMemo(
    () =>
      (["claude", "codex"] as const)
        .map((engine) => ({
          label: `Runs with ${ENGINE_NAMES[engine]}${installed.includes(engine) ? "" : " (not installed)"}`,
          options: visibleServices
            .filter((item) => item.engine === engine)
            .map((item) => ({
              value: item.id,
              search: `${item.name} ${item.id} ${item.region} ${item.category ?? ""}`,
              disabled: !installed.includes(engine),
              label: (
                <Flex justify="space-between" align="center" gap={8}>
                  <Flex align="center" gap={10} style={{ minWidth: 0 }}>
                    <ServiceLogo service={item.id} />
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{item.name}</span>
                  </Flex>
                  {item.region !== "Global" && item.region !== "Any" && <Tag style={{ marginInlineEnd: 0 }}>{item.region}</Tag>}
                </Flex>
              ),
            })),
        }))
        .filter((group) => group.options.length > 0),
    [visibleServices, installed],
  );

  const handleProbe = async () => {
    if (!service) return;
    setProbing(true);
    setProbeResult(null);
    try {
      const baseUrl = form.getFieldValue("baseUrl")?.trim() || undefined;
      const key = form.getFieldValue("key")?.trim() || undefined;
      const res = await api.probeApiService({ service: service.id, baseUrl, key });
      setProbeResult(res);
      setDiscoveredModels(res.models);
      if (res.models.length > 0 && !form.getFieldValue("model")) {
        form.setFieldValue("model", res.models[0].id);
      }
    } catch (err) {
      setProbeResult({
        reachable: false,
        state: "error",
        detail: err instanceof Error ? err.message : "Could not reach gateway",
        url: null,
        latencyMs: null,
        models: [],
      });
    } finally {
      setProbing(false);
    }
  };

  const submit = async () => {
    let values: FormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    if (!service) return;
    setSaving(true);
    try {
      const baseUrl = service.baseUrl === null ? undefined : values.baseUrl?.trim() || null;
      const fastModel = service.engine === "claude" ? values.fastModel?.trim() || null : undefined;
      const saved = editing
        ? await api.setApiKey(account.id, { key: values.key?.trim() || undefined, baseUrl, fastModel, model: values.model?.trim() || null })
        : await api.createAccount({
            id: values.id.trim(),
            label: values.label?.trim() || service.name,
            model: values.model?.trim() || null,
            apiKey: { service: service.id, key: values.key?.trim() || undefined, baseUrl, fastModel },
          });
      const ok = saved.status.state === "signed-in";
      if (ok) message.success(saved.status.detail);
      else message.warning(saved.status.detail);
      onSaved(saved);
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Could not save the account");
    } finally {
      setSaving(false);
    }
  };

  const modelSuggestions = useMemo(() => {
    const seen = new Set<string>();
    const items: { value: string; label?: string }[] = [];
    for (const model of discoveredModels) {
      if (!seen.has(model.id)) {
        seen.add(model.id);
        items.push({ value: model.id, label: model.name !== model.id ? `${model.name} (${model.id})` : model.id });
      }
    }
    if (service) {
      for (const value of [service.models.main, service.models.fast]) {
        if (value && !seen.has(value)) {
          seen.add(value);
          items.push({ value });
        }
      }
    }
    return items;
  }, [discoveredModels, service]);

  const keyRequired = !editing && !service?.keyOptional;

  const modalTitle = editing
    ? `Edit connection for ${account.label || account.id}`
    : isGatewayMode
      ? "Connect an open-source router or local proxy"
      : "Add an API key account";

  const okLabel = editing
    ? "Save and check"
    : isGatewayMode
      ? "Connect and check"
      : "Add and check the key";

  return (
    <Modal
      open={open}
      title={modalTitle}
      okText={okLabel}
      onOk={submit}
      okButtonProps={{ disabled: engineMissing }}
      confirmLoading={saving}
      onCancel={onClose}
      destroyOnHidden
      width={isMobile ? "100%" : 640}
    >
      {loadError && <Alert type="error" showIcon title={loadError} />}
      {serviceUnknown && <Alert type="error" showIcon title={`This panel does not know "${initialService}" yet. Update a2a-panel and try again.`} />}
      {engineMissing && <Alert type="warning" showIcon title={`${ENGINE_NAMES[service.engine]} is not installed on this computer. Install it first, then connect the account.`} />}
      <Form form={form} layout="vertical" requiredMark={false} disabled={saving} style={{ marginTop: 12 }}>
        {!editing && (
          <Typography.Paragraph type="secondary">
            {isGatewayMode
              ? "Route Claude Code or Codex tasks through local open-source gateways such as Free Claude Code, 9Router, OmniRoute, Claude Code Router, LiteLLM or Ollama. Models can be discovered automatically from the proxy."
              : "The account runs Claude Code or Codex against the provider you choose, with your key. Tasks, teams, token usage and budgets work like any other account. The key is stored only in this account's folder on your computer, readable only by you."}
          </Typography.Paragraph>
        )}
        {!editing && mode === "gateway" && gatewayPresets.length > 0 && (
          <Form.Item label="Quick-pick open-source gateway" style={{ marginBottom: 14 }}>
            <Space size={[8, 8]} wrap>
              {gatewayPresets.map((preset) => {
                const enabled = installed.includes(preset.engine);
                const selected = serviceId === preset.id;
                return (
                  <Button
                    key={preset.id}
                    size="small"
                    type={selected ? "primary" : "default"}
                    ghost={selected}
                    disabled={!enabled || saving}
                    icon={<ServiceLogo service={preset.id} size={14} />}
                    onClick={() => pickService(preset.id)}
                  >
                    {preset.name}
                  </Button>
                );
              })}
            </Space>
          </Form.Item>
        )}
        <Form.Item name="service" label={isGatewayMode ? "Gateway / proxy" : "Service"} rules={[{ required: true, message: "Choose a service" }]}>
          <Select
            options={options}
            onChange={(val) => pickService(val)}
            disabled={editing || saving}
            placeholder={isGatewayMode ? "Free Claude Code, 9Router, OmniRoute, Claude Code Router, LiteLLM, Ollama…" : "DeepSeek, Kimi, GLM, MiniMax, Qwen, OpenRouter, OpenAI…"}
            showSearch
            optionFilterProp="search"
          />
        </Form.Item>
        {service && (
          <Typography.Paragraph type="secondary" style={{ marginTop: -12 }}>
            Runs with {ENGINE_NAMES[service.engine]}.{" "}
            {service.keyPage && (
              <>
                <Typography.Link href={service.keyPage} target="_blank" rel="noreferrer">
                  {service.category === "gateway" ? "Open dashboard" : "Get a key"}
                </Typography.Link>
                {" · "}
              </>
            )}
            <Typography.Link href={service.docs} target="_blank" rel="noreferrer">Setup guide</Typography.Link>
            {!service.checksKey && ` · ${service.name} has no free key check, so the first task proves the key.`}
          </Typography.Paragraph>
        )}
        {!editing && (
          <Flex gap={12} vertical={isMobile}>
            <Form.Item
              name="id"
              label="Account id"
              style={{ flex: 1 }}
              rules={[
                { required: true, message: "Enter an id" },
                { pattern: /^[a-z0-9][a-z0-9-]{0,47}$/, message: 'Lowercase letters, digits and "-"' },
              ]}
            >
              <Input placeholder={isGatewayMode ? "free-claude-code-1" : "deepseek-1"} />
            </Form.Item>
            <Form.Item name="label" label="Name" style={{ flex: 1 }}>
              <Input placeholder={isGatewayMode ? "Free Claude Code" : "DeepSeek"} />
            </Form.Item>
          </Flex>
        )}
        {service && service.baseUrl !== null && (
          <Form.Item
            label="Base URL"
            extra={service.baseUrlHelp ?? undefined}
          >
            <Space.Compact style={{ width: "100%" }}>
              <Form.Item
                name="baseUrl"
                noStyle
                rules={service.baseUrlRequired ? [{ required: true, message: "Enter the base URL" }, { validator: (_, value: string) => (/\{/.test(value || "") ? Promise.reject(new Error("Replace the {placeholder} with your value")) : Promise.resolve()) }] : []}
              >
                <Input placeholder={isGatewayMode ? "http://127.0.0.1:8082" : "https://…"} />
              </Form.Item>
              {service.probeSupported && (
                <Button
                  icon={<RadarChartOutlined />}
                  loading={probing}
                  onClick={handleProbe}
                >
                  Test &amp; discover
                </Button>
              )}
            </Space.Compact>
          </Form.Item>
        )}
        {probeResult && (
          <Alert
            style={{ marginBottom: 16 }}
            showIcon
            type={probeResult.state === "signed-in" ? "success" : probeResult.state === "signed-out" ? "warning" : "error"}
            icon={probeResult.state === "signed-in" ? <CheckCircleOutlined /> : probeResult.reachable ? <ApiOutlined /> : <CloseCircleOutlined />}
            title={
              <Flex justify="space-between" align="center" gap={8} wrap>
                <span>{probeResult.detail}</span>
                {probeResult.latencyMs !== null && <Tag style={{ marginInlineEnd: 0 }}>{probeResult.latencyMs} ms</Tag>}
              </Flex>
            }
          />
        )}
        <Form.Item
          name="key"
          label={service?.keyOptional ? "API key / auth token (optional)" : "API key"}
          rules={keyRequired ? [{ required: true, message: "Paste the API key" }] : []}
          extra={
            editing && account.apiKey
              ? `The key ending in ${account.apiKey.last4} is saved. Paste a new key only to replace it.`
              : service?.keyOptional && service.defaultKey
                ? `Leave empty to use the default local token "${service.defaultKey}".`
                : undefined
          }
        >
          <Input.Password autoComplete="off" placeholder={service?.keyHint || "Paste the key"} />
        </Form.Item>
        {service && (
          <Flex gap={12} vertical={isMobile}>
            <Form.Item
              name="model"
              label={service.needsModel ? "Model" : "Model (optional)"}
              style={{ flex: 1 }}
              rules={service.needsModel ? [{ required: true, message: `Enter the ${service.name} model` }] : []}
              extra={
                discoveredModels.length > 0
                  ? `${discoveredModels.length} model(s) discovered from the gateway.`
                  : service.models.main
                    ? "Suggested by the provider's guide. Model names change; check the guide if a task says the model is unknown."
                    : service.needsModel
                      ? "The model id from your provider's console."
                      : "Empty lets the router or CLI pick its default model."
              }
            >
              <AutoComplete options={modelSuggestions} placeholder={service.needsModel ? "Model id" : "Auto / router default"} />
            </Form.Item>
            {service.engine === "claude" && (
              <Form.Item name="fastModel" label="Fast model" style={{ flex: 1 }} extra="Used for Claude Code's quick background steps. Empty uses the model.">
                <AutoComplete options={modelSuggestions} placeholder="Same as the model" />
              </Form.Item>
            )}
          </Flex>
        )}
      </Form>
    </Modal>
  );
}
