import { App as AntApp } from "antd";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { Account, ApiService } from "../api";
import { ApiKeyModal } from "../components/ApiKeyModal";
import { ServiceLogo } from "../components/ServiceLogo";

const MOCK_SERVICES: ApiService[] = [
  {
    id: "deepseek",
    name: "DeepSeek",
    category: "cloud",
    engine: "claude",
    region: "Global",
    baseUrl: "https://api.deepseek.com/anthropic",
    baseUrlHelp: null,
    baseUrlRequired: false,
    keyHint: "sk-…",
    keyOptional: false,
    defaultKey: null,
    keyPage: "https://platform.deepseek.com/api_keys",
    docs: "https://api-docs.deepseek.com",
    models: { main: "deepseek-flash[1m]", fast: "deepseek-flash" },
    needsModel: true,
    checksKey: true,
    probeSupported: false,
  },
  {
    id: "free-claude-code",
    name: "Free Claude Code",
    category: "gateway",
    engine: "claude",
    region: "Local",
    baseUrl: "http://127.0.0.1:8082",
    baseUrlHelp: "Local proxy from Alishahryar1/free-claude-code.",
    baseUrlRequired: false,
    keyHint: "freecc (optional)",
    keyOptional: true,
    defaultKey: "freecc",
    keyPage: null,
    docs: "https://github.com/Alishahryar1/free-claude-code",
    models: { main: "", fast: "" },
    needsModel: false,
    checksKey: true,
    probeSupported: true,
  },
  {
    id: "9router",
    name: "9Router (Claude Code)",
    category: "gateway",
    engine: "claude",
    region: "Local",
    baseUrl: "http://localhost:20128",
    baseUrlHelp: "Local smart router from decolua/9router.",
    baseUrlRequired: false,
    keyHint: "9Router API key",
    keyOptional: true,
    defaultKey: "9router",
    keyPage: "http://localhost:20128",
    docs: "https://github.com/decolua/9router",
    models: { main: "", fast: "" },
    needsModel: false,
    checksKey: true,
    probeSupported: true,
  },
];

const CREATED_ACCOUNT: Account = {
  id: "free-claude-code-1",
  provider: "claude",
  label: "Free Claude Code",
  system: false,
  model: "claude-sonnet-4-5",
  createdAt: "2026-12-05T00:00:00.000Z",
  signedInHere: true,
  status: {
    state: "signed-in",
    detail: "Free Claude Code responded at http://127.0.0.1:8082 (2 models discovered).",
    email: null,
    plan: null,
    checkedAt: "2026-12-05T00:00:00.000Z",
    warning: null,
  },
  usage: { tasks: 0, total_tokens: 0 },
  apiKey: {
    service: "free-claude-code",
    serviceName: "Free Claude Code",
    baseUrl: null,
    fastModel: null,
    last4: "eecc",
  },
};

describe("ApiKeyModal (open-source gateway & API key UI)", () => {
  it("allows quick-picking Free Claude Code, probing live models, and connecting without typing a key", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "apiServices").mockResolvedValue(MOCK_SERVICES);
    const probeSpy = vi.spyOn(api, "probeApiService").mockResolvedValue({
      reachable: true,
      state: "signed-in",
      detail: "Free Claude Code responded at http://127.0.0.1:8082 (2 models discovered).",
      url: "http://127.0.0.1:8082/v1/models",
      latencyMs: 9,
      models: [
        { id: "claude-sonnet-4-5", name: "claude-sonnet-4-5" },
        { id: "nvidia/llama-3.3-70b", name: "nvidia/llama-3.3-70b" },
      ],
    });
    const createSpy = vi.spyOn(api, "createAccount").mockResolvedValue(CREATED_ACCOUNT);
    const onSaved = vi.fn();

    render(
      <AntApp>
        <ApiKeyModal
          open
          account={null}
          accounts={[]}
          installed={["claude", "codex"]}
          isMobile={false}
          mode="gateway"
          onClose={vi.fn()}
          onSaved={onSaved}
        />
      </AntApp>,
    );

    expect(await screen.findByText("Connect an open-source router or local proxy")).toBeInTheDocument();

    // Quick-pick Free Claude Code preset
    const fccBtn = await screen.findByRole("button", { name: /Free Claude Code/i });
    await user.click(fccBtn);

    // Default local URL should be pre-filled
    expect(screen.getByDisplayValue("http://127.0.0.1:8082")).toBeInTheDocument();
    expect(screen.getByDisplayValue("free-claude-code-1")).toBeInTheDocument();

    // Test & discover models against gateway
    const probeBtn = screen.getByRole("button", { name: /Test & discover/i });
    await user.click(probeBtn);

    await waitFor(() => {
      expect(probeSpy).toHaveBeenCalledWith({
        service: "free-claude-code",
        baseUrl: "http://127.0.0.1:8082",
        key: undefined,
      });
    });

    expect(await screen.findByText(/2 models discovered/i)).toBeInTheDocument();
    expect(screen.getByText("9 ms")).toBeInTheDocument();

    // Submit without entering an API key (keyOptional is true)
    await user.click(screen.getByRole("button", { name: /Connect and check/i }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith({
        id: "free-claude-code-1",
        label: "Free Claude Code",
        model: "claude-sonnet-4-5",
        apiKey: {
          service: "free-claude-code",
          key: undefined,
          baseUrl: "http://127.0.0.1:8082",
          fastModel: null,
        },
      });
    });
    expect(onSaved).toHaveBeenCalledWith(CREATED_ACCOUNT);
  });

  it("quick-picks 9Router with default localhost:20128 URL", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "apiServices").mockResolvedValue(MOCK_SERVICES);

    render(
      <AntApp>
        <ApiKeyModal
          open
          account={null}
          accounts={[]}
          installed={["claude", "codex"]}
          isMobile={false}
          mode="gateway"
          onClose={vi.fn()}
          onSaved={vi.fn()}
        />
      </AntApp>,
    );

    const nineRouterBtn = await screen.findByRole("button", { name: /9Router \(Claude Code\)/i });
    await user.click(nineRouterBtn);

    expect(screen.getByDisplayValue("http://localhost:20128")).toBeInTheDocument();
    expect(screen.getByDisplayValue("9router-1")).toBeInTheDocument();
  });

  it("handles probe errors, submit errors, cloud service selection, and placeholder URL validation", async () => {
    const user = userEvent.setup();
    const servicesWithAlibaba: ApiService[] = [
      ...MOCK_SERVICES,
      {
        id: "alibaba",
        name: "Alibaba Cloud",
        category: "cloud",
        engine: "claude",
        region: "China",
        baseUrl: "https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/apps/anthropic",
        baseUrlHelp: "Replace {WorkspaceId}",
        baseUrlRequired: true,
        keyHint: "sk-…",
        keyOptional: false,
        defaultKey: null,
        keyPage: null,
        docs: "https://help.aliyun.com",
        models: { main: "qwen3-coder-plus", fast: "" },
        needsModel: true,
        checksKey: false,
        probeSupported: false,
      },
    ];
    vi.spyOn(api, "apiServices").mockResolvedValue(servicesWithAlibaba);
    vi.spyOn(api, "probeApiService").mockRejectedValue(new Error("Gateway refused connection"));
    const createSpy = vi.spyOn(api, "createAccount").mockRejectedValue(new Error("Account already exists"));
    const onSaved = vi.fn();

    const { rerender } = render(
      <AntApp>
        <ApiKeyModal
          open
          account={null}
          accounts={[]}
          installed={["claude", "codex"]}
          isMobile={false}
          mode="gateway"
          onClose={vi.fn()}
          onSaved={onSaved}
        />
      </AntApp>,
    );

    const fccBtn = await screen.findByRole("button", { name: /Free Claude Code/i });
    await user.click(fccBtn);
    await user.click(screen.getByRole("button", { name: /Test & discover/i }));
    expect(await screen.findByText("Gateway refused connection")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Connect and check/i }));
    await waitFor(() => {
      expect(createSpy).toHaveBeenCalled();
    });
    expect(await screen.findByText("Account already exists")).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();

    rerender(
      <AntApp>
        <ApiKeyModal
          open={false}
          account={null}
          accounts={[]}
          installed={["claude", "codex"]}
          isMobile={false}
          mode="api-key"
          onClose={vi.fn()}
          onSaved={onSaved}
        />
      </AntApp>,
    );

    rerender(
      <AntApp>
        <ApiKeyModal
          open
          account={null}
          accounts={[]}
          installed={["claude", "codex"]}
          isMobile={false}
          mode="api-key"
          onClose={vi.fn()}
          onSaved={onSaved}
        />
      </AntApp>,
    );

    expect(await screen.findByText("Add an API key account")).toBeInTheDocument();
    const serviceCombobox = screen.getByRole("combobox", { name: /Service/i });
    fireEvent.mouseDown(serviceCombobox);
    const deepseekOption = await screen.findByText("DeepSeek");
    await user.click(deepseekOption);
    expect(await screen.findByDisplayValue("https://api.deepseek.com/anthropic")).toBeInTheDocument();
    expect(screen.getByDisplayValue("deepseek-flash[1m]")).toBeInTheDocument();

    fireEvent.mouseDown(serviceCombobox);
    const alibabaOption = await screen.findByText("Alibaba Cloud");
    await user.click(alibabaOption);
    expect(await screen.findByDisplayValue("https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/apps/anthropic")).toBeInTheDocument();

    const keyInput = screen.getByLabelText(/^API key$/i);
    await user.type(keyInput, "sk-valid-key-12345678");
    createSpy.mockClear();
    await user.click(screen.getByRole("button", { name: /Add and check the key/i }));
    expect(await screen.findByText("Replace the {placeholder} with your value")).toBeInTheDocument();
    expect(createSpy).not.toHaveBeenCalled();
  });

  it("renders distinct ServiceLogo icons for gateway providers", () => {
    const { container } = render(
      <div>
        <ServiceLogo service="claude-code-router" size={16} />
        <ServiceLogo service="litellm" size={16} />
        <ServiceLogo service="ollama" size={16} />
      </div>,
    );
    expect(container.querySelector(".anticon-node-index")).toBeInTheDocument();
    expect(container.querySelector(".anticon-rocket")).toBeInTheDocument();
    expect(container.querySelector(".anticon-cloud-server")).toBeInTheDocument();
  });
});
