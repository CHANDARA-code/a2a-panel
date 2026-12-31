import { App as AntApp } from "antd";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { Account, ApiService, Plugin, Provider } from "../api";
import { PluginFrame } from "../components/PluginFrame";
import { useServerEvent } from "../events";
import { ThemeProvider } from "../theme";

vi.mock("../events", () => ({ useServerEvent: vi.fn() }));

const PLUGIN: Plugin = {
  id: "omniroute",
  name: "OmniRoute",
  version: "1.0.0",
  summary: "Runs through OmniRoute.",
  author: "Test",
  license: "MIT",
  homepage: null,
  reads: ["tasks", "accounts"],
  services: ["omniroute", "omniroute-codex", "from-the-future"],
  accent: null,
  art: null,
  bytes: 100,
  sha256: "0".repeat(64),
};

const service = (fields: Partial<ApiService>): ApiService => ({
  id: "omniroute",
  name: "OmniRoute (Claude Code)",
  category: "gateway",
  engine: "claude",
  region: "Local",
  baseUrl: "http://127.0.0.1:20128",
  baseUrlHelp: null,
  baseUrlRequired: false,
  keyHint: "key",
  keyOptional: false,
  defaultKey: null,
  keyPage: null,
  docs: null,
  models: { main: "auto", fast: "auto" },
  needsModel: true,
  checksKey: true,
  probeSupported: true,
  ...fields,
} as ApiService);

const SERVICES = [
  service({}),
  service({ id: "omniroute-codex", name: "OmniRoute (Codex)", engine: "codex", baseUrl: "http://127.0.0.1:20128/v1" }),
  service({ id: "openrouter", name: "OpenRouter", category: "cloud" }),
];

const account = (id: string, serviceId: string | null, fields: Partial<Account> = {}): Account => ({
  id,
  provider: "claude",
  label: `Label ${id}`,
  system: false,
  model: "auto",
  createdAt: null,
  signedInHere: true,
  status: { state: "signed-in", detail: "SECRET_DETAIL", email: "secret@example.com", plan: null, checkedAt: null, warning: null },
  usage: { tasks: 0, total_tokens: 0 },
  apiKey: serviceId && { service: serviceId, serviceName: serviceId, baseUrl: "http://10.9.8.7:1", fastModel: null, last4: "zz99" },
  ...fields,
} as Account);

const providers = (...ids: string[]) => ["agy", "claude", "codex"].map((id) => ({ id, name: id, installed: ids.includes(id) }) as unknown as Provider);
const answer = (accounts: Account[], ...installed: string[]) => ({ accounts, providers: providers(...(installed.length ? installed : ["claude", "codex"])) });

let listeners: Record<string, (data: unknown) => void>;
let plugin: { postMessage: ReturnType<typeof vi.fn> };

function setup(fields: Partial<Parameters<typeof PluginFrame>[0]> = {}) {
  const props: Parameters<typeof PluginFrame>[0] = {
    pluginId: PLUGIN.id,
    plugin: PLUGIN,
    isMobile: false,
    tasks: [],
    sessions: [],
    approvals: [],
    onBack: vi.fn(),
    onOpenTask: vi.fn(),
    onOpenSession: vi.fn(),
    onOpenApprovals: vi.fn(),
    onOpenAccounts: vi.fn(),
    onNewTask: vi.fn(),
    ...fields,
  };
  const wrap = (next: Partial<Parameters<typeof PluginFrame>[0]> = {}) => (
    <ThemeProvider>
      <AntApp>
        <PluginFrame {...props} {...next} />
      </AntApp>
    </ThemeProvider>
  );
  const view = render(wrap());
  plugin = { postMessage: vi.fn() };
  Object.defineProperty(screen.getByTitle(PLUGIN.name), "contentWindow", { configurable: true, value: plugin });
  say({ type: "ready" });
  return { ...view, props, wrap };
}

const say = (message: Record<string, unknown>) => act(() => {
  window.dispatchEvent(new MessageEvent("message", { source: plugin as unknown as Window, data: { a2a: 1, ...message } }));
});
const later = (ms = 600) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
const received = () => plugin.postMessage.mock.calls.at(-1)?.[0].data.accounts;

beforeEach(() => {
  listeners = {};
  vi.mocked(useServerEvent).mockImplementation((name, handler) => {
    listeners[name] = handler as (data: unknown) => void;
  });
  vi.spyOn(api, "apiServices").mockResolvedValue(SERVICES);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("accounts for a gateway plugin", () => {
  it("gives a plugin only the accounts of its own services, without key, address or person", async () => {
    vi.spyOn(api, "accounts").mockResolvedValue(answer([account("omni-1", "omniroute"), account("or-1", "openrouter"), account("private", null)]));
    setup();
    await waitFor(() => expect(received()).toEqual([
      { id: "omni-1", label: "Label omni-1", service: "omniroute", provider: "claude", model: "auto", state: "signed-in" },
    ]));
    expect(JSON.stringify(plugin.postMessage.mock.calls)).not.toMatch(/zz99|10\.9\.8\.7|secret|SECRET|or-1|private/);
  });

  it("does not load accounts for a plugin that never asked for them", async () => {
    const load = vi.spyOn(api, "accounts").mockResolvedValue(answer([account("omni-1", "omniroute")]));
    setup({ plugin: { ...PLUGIN, reads: ["tasks"], services: [] } });
    await later(50);
    act(() => listeners.accounts?.({}));
    expect(load).not.toHaveBeenCalled();
    expect(received()).toBeUndefined();
    expect(plugin.postMessage.mock.calls[0][0].data).toEqual({ tasks: [] });
  });

  it("says null when loading fails, recovers with the next change and keeps the last list after a later failure", async () => {
    const load = vi.spyOn(api, "accounts").mockRejectedValueOnce(new Error("offline"));
    setup();
    await waitFor(() => expect(received()).toBeNull());

    load.mockResolvedValueOnce(answer([account("omni-1", "omniroute")]));
    act(() => listeners.accounts({}));
    await waitFor(() => expect(received()).toHaveLength(1));

    load.mockRejectedValueOnce(new Error("offline again"));
    act(() => listeners.accounts({}));
    await later(300);
    expect(received()).toHaveLength(1);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("never lets a slow old answer replace a newer one", async () => {
    let finishOld!: (value: ReturnType<typeof answer>) => void;
    const load = vi.spyOn(api, "accounts").mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve; }));
    setup();
    load.mockResolvedValueOnce(answer([account("omni-new", "omniroute")]));
    act(() => listeners.accounts({}));
    await waitFor(() => expect(received()?.[0].id).toBe("omni-new"));
    await act(async () => finishOld(answer([account("omni-old", "omniroute")])));
    await later(300);
    expect(received()[0].id).toBe("omni-new");
  });
});

describe("what a gateway plugin may open", () => {
  it("opens the accounts and a new task only for an account of its own services", async () => {
    vi.spyOn(api, "accounts").mockResolvedValue(answer([account("omni-1", "omniroute"), account("or-1", "openrouter")]));
    const { props } = setup();
    await waitFor(() => expect(received()).toHaveLength(1));

    for (const id of ["or-1", "missing", "", null, 7, "x".repeat(200)]) say({ type: "open", what: "new-task", id });
    expect(props.onNewTask).not.toHaveBeenCalled();

    say({ type: "open", what: "new-task", id: "omni-1" });
    say({ type: "open", what: "accounts" });
    expect(props.onNewTask).toHaveBeenCalledExactlyOnceWith("omni-1");
    expect(props.onOpenAccounts).not.toHaveBeenCalled();

    await later();
    say({ type: "open", what: "accounts" });
    expect(props.onOpenAccounts).toHaveBeenCalledTimes(1);
  });

  it("refuses everything about accounts to a plugin without services", async () => {
    const { props } = setup({ plugin: { ...PLUGIN, reads: ["tasks"], services: undefined } });
    say({ type: "open", what: "accounts" });
    say({ type: "open", what: "connect", id: "omniroute" });
    say({ type: "open", what: "new-task", id: "omni-1" });
    await later(50);
    expect(props.onOpenAccounts).not.toHaveBeenCalled();
    expect(props.onNewTask).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens the dialog of the panel with the service filled in, and Cancel leaves everything as it was", async () => {
    const user = userEvent.setup();
    const load = vi.spyOn(api, "accounts").mockResolvedValue(answer([account("omniroute-1", "omniroute")]));
    const create = vi.spyOn(api, "createAccount");
    setup();
    await waitFor(() => expect(received()).toHaveLength(1));

    say({ type: "open", what: "connect", id: "openrouter" });
    await later(50);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    say({ type: "open", what: "connect", id: "omniroute" });
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(within(dialog).getByDisplayValue("omniroute-2")).toBeInTheDocument());
    expect(within(dialog).getByDisplayValue("http://127.0.0.1:20128")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(load).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
  });

  it("explains a missing Claude Code or Codex instead of saving an account that cannot work", async () => {
    vi.spyOn(api, "accounts").mockResolvedValue(answer([], "claude"));
    setup();
    await waitFor(() => expect(received()).toEqual([]));
    say({ type: "open", what: "connect", id: "omniroute-codex" });
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/Codex is not installed on this computer/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /Connect and check/ })).toBeDisabled();
  });

  it("says that the panel is too old for a service it does not know", async () => {
    vi.spyOn(api, "accounts").mockResolvedValue(answer([]));
    setup();
    await waitFor(() => expect(received()).toEqual([]));
    say({ type: "open", what: "connect", id: "from-the-future" });
    expect(await screen.findByText(/does not know "from-the-future" yet. Update a2a-panel/)).toBeInTheDocument();
  });

  it("leaves full screen first, because dialogs of the panel cannot be seen there", async () => {
    vi.spyOn(api, "accounts").mockResolvedValue(answer([account("omni-1", "omniroute")]));
    const { props } = setup();
    await waitFor(() => expect(received()).toHaveLength(1));
    const exit = vi.fn().mockRejectedValue(new Error("already left"));
    Object.defineProperty(document, "fullscreenElement", { configurable: true, value: document.body });
    Object.defineProperty(document, "exitFullscreen", { configurable: true, value: exit });
    try {
      say({ type: "open", what: "new-task", id: "omni-1" });
    } finally {
      delete (document as unknown as Record<string, unknown>).fullscreenElement;
      delete (document as unknown as Record<string, unknown>).exitFullscreen;
    }
    expect(exit).toHaveBeenCalledTimes(1);
    expect(props.onNewTask).toHaveBeenCalledWith("omni-1");
  });

  it("keeps the open form as it is during a flood of requests, and closes it when another plugin takes the place", async () => {
    vi.spyOn(api, "accounts").mockResolvedValue(answer([]));
    vi.spyOn(api, "installedPlugins").mockResolvedValue([]);
    const { rerender, wrap, props } = setup();
    await waitFor(() => expect(received()).toEqual([]));
    for (let n = 0; n < 200; n++) say({ type: "open", what: "connect", id: n % 2 ? "omniroute" : "omniroute-codex" });
    expect(await screen.findAllByRole("dialog")).toHaveLength(1);
    await waitFor(() => expect(screen.getByDisplayValue("omniroute-codex-1")).toBeInTheDocument());
    await later();
    say({ type: "open", what: "connect", id: "omniroute" });
    say({ type: "open", what: "accounts" });
    await later(50);
    expect(screen.getByDisplayValue("omniroute-codex-1")).toBeInTheDocument();
    expect(props.onOpenAccounts).not.toHaveBeenCalled();

    rerender(wrap({ pluginId: "other-one", plugin: null }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});
