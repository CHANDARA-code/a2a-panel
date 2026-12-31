import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp, ConfigProvider } from "antd";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { MiniAppStatus, SettingEntry, SettingValue } from "../api";
import { createServerKey, serverCommands } from "../components/OwnServerSetup";
import { SettingsView } from "../components/SettingsView";
import { useServerEvent } from "../events";
import { lightAntdTheme, ThemeProvider } from "../theme";

vi.mock("../events", () => ({
  useServerEvent: vi.fn(),
  useServerConnection: () => ({ connected: true, failed: false }),
}));

const KEY = "k".repeat(64);
const HEADING = "How your phone reaches this computer";
const INCOMPLETE = "Enter both the address of your server and the key to use your own server.";

type Overrides = Partial<Record<string, Partial<SettingEntry>>>;

function entry(key: string, type: SettingEntry["type"], label: string): SettingEntry {
  const empty = type === "bool" ? false : "";
  return { key, group: "miniapp", type, label, help: `Help for ${label}.`, unit: null, default: empty, value: empty, source: "default", ...(type === "secret" ? { isSet: false } : {}) };
}

function makeSettings(overrides: Overrides = {}): SettingEntry[] {
  return [
    { ...entry("A2A_TELEGRAM_ENABLED", "bool", "Telegram remote control"), group: "telegram" as const, value: true },
    { ...entry("A2A_MINIAPP_ENABLED", "bool", "Telegram mini app"), value: true, source: "file" as const },
    entry("A2A_TUNNEL_HOSTNAME", "host", "Your own address"),
    entry("A2A_TUNNEL_TOKEN", "secret", "Tunnel token"),
    entry("A2A_RELAY_HOST", "host", "Address of your server"),
    entry("A2A_RELAY_KEY", "secret", "Server key"),
  ].map((item) => ({ ...item, ...(overrides[item.key] ?? {}) }));
}

function makeStatus(tunnel: Partial<MiniAppStatus["tunnel"]> = {}): MiniAppStatus {
  return {
    enabled: true,
    gateway: { listening: true, port: 5189, error: null },
    tunnel: { state: "starting", mode: "relay", url: null, since: null, restarts: 0, lastError: null, nextTryAt: null, version: null, ...tunnel },
    access: { who: "allowed-users", count: 1, reason: null },
    button: { state: "off", error: null },
  };
}

describe("own server for the mini app", () => {
  const events = new Map<string, (data: unknown) => void>();
  let current: SettingEntry[];

  beforeEach(() => {
    events.clear();
    current = makeSettings();
    vi.mocked(useServerEvent).mockImplementation((name, handler) => {
      events.set(name, handler as (data: unknown) => void);
    });
    vi.spyOn(api, "remoteLock").mockResolvedValue({ configured: false, unlocked: false, blockedUntil: null });
    vi.spyOn(api, "telegramStatus").mockResolvedValue({ state: "listening", bot: "my_bot", lastError: null, since: null, ignored: 0, inbox: 0, waiting: 0 });
    vi.spyOn(api, "miniAppStatus").mockResolvedValue(makeStatus());
    vi.spyOn(api, "settings").mockImplementation(async () => current);
  });

  const mockSave = () =>
    vi.spyOn(api, "saveSettings").mockImplementation(async (values: Record<string, SettingValue | null>) => {
      current = current.map((item) => {
        if (!(item.key in values)) return item;
        const value = values[item.key];
        const secret = item.type === "secret" ? { value: "", isSet: Boolean(value) } : { value: value ?? item.default };
        return { ...item, ...secret, source: value === null ? ("default" as const) : ("file" as const) };
      });
      return current;
    });

  async function open() {
    render(
      <ThemeProvider>
        <ConfigProvider theme={lightAntdTheme}>
          <AntApp>
            <SettingsView isMobile={false} />
          </AntApp>
        </ConfigProvider>
      </ThemeProvider>,
    );
    const card = within((await screen.findByText(HEADING)).closest(".ant-card") as HTMLElement);
    const choose = (name: RegExp) => userEvent.click(card.getByRole("radio", { name }));
    const commands = () => card.getByLabelText("Commands for your server").textContent ?? "";
    return { card, choose, commands };
  }

  it("creates a key, shows the finished commands, and saves only the two values", async () => {
    const user = userEvent.setup();
    const save = mockSave();
    const { card, choose, commands } = await open();
    await choose(/Your own server/);
    expect(commands()).toContain("A2A_RELAY_HOST=panel.example.com");
    expect(commands()).toContain("A2A_RELAY_KEY=PASTE_THE_KEY_HERE");
    expect(card.getByText(INCOMPLETE)).toBeInTheDocument();

    await user.click(card.getByLabelText("Address of your server"));
    await user.paste("Agents.Example.org ");
    expect(card.getByRole("button", { name: "Save 1 change" })).toBeDisabled();

    await user.click(card.getByRole("button", { name: /Create key/ }));
    const key = /A2A_RELAY_KEY=([a-f0-9]{64})\n/.exec(commands())?.[1];
    expect(key).toBeDefined();
    expect(commands()).toContain("A2A_RELAY_HOST=agents.example.org\n");
    expect(card.getByText(/These commands contain your key/)).toBeInTheDocument();
    expect(card.queryByText(INCOMPLETE)).not.toBeInTheDocument();

    const clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await user.click(card.getByRole("button", { name: /Copy commands/ }));
    expect(clipboard).toHaveBeenCalledWith(commands());
    expect(await screen.findByText("Commands copied")).toBeInTheDocument();

    await user.click(card.getByRole("button", { name: "Save 2 changes" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ A2A_RELAY_HOST: "Agents.Example.org ", A2A_RELAY_KEY: key }));
    await waitFor(() => expect(card.getByRole("button", { name: "Discard" })).toBeDisabled());
    expect(commands()).toContain(`A2A_RELAY_KEY=${key}\n`);

    cleanup();
    const again = await open();
    await waitFor(() => expect(again.card.getByRole("radio", { name: /Your own server/ })).toBeChecked());
    expect(again.card.getByText(/The saved key is not shown again/)).toBeInTheDocument();
    expect(again.commands()).toContain("PASTE_THE_KEY_HERE");
    expect(document.body.textContent).not.toContain(key);
  });

  it("shows a key that was just saved no longer after the server was removed", async () => {
    const user = userEvent.setup();
    mockSave();
    const { card, choose, commands } = await open();
    await choose(/Your own server/);
    await user.click(card.getByLabelText("Address of your server"));
    await user.paste("agents.example.org");
    await user.click(card.getByRole("button", { name: /Create key/ }));
    await user.click(card.getByRole("button", { name: "Save 2 changes" }));
    await waitFor(() => expect(card.getByRole("button", { name: "Discard" })).toBeDisabled());
    expect(commands()).not.toContain("PASTE_THE_KEY_HERE");
    await choose(/Temporary address/);
    await user.click(await card.findByRole("button", { name: /Save 2 changes/ }));
    await waitFor(() => expect(card.getByRole("button", { name: "Discard" })).toBeDisabled());
    await choose(/Your own server/);
    expect(commands()).toContain("PASTE_THE_KEY_HERE");
  });

  it("creates a different key every time and never puts unchecked text into the commands", () => {
    const keys = new Set(Array.from({ length: 50 }, createServerKey));
    expect(keys.size).toBe(50);
    for (const key of keys) expect(key).toMatch(/^[a-f0-9]{64}$/);
    for (const host of ["", "localhost", "a b.com", "x.com; rm -rf ~", "$(id).example.com", "x.com\nEND\nrm -rf ~", "`id`.com", "-x.com", "https://x.com", "x.com/path", "203.0.113.7"]) {
      const text = serverCommands(host, `${KEY}\nrm -rf ~`);
      expect(text).toContain("A2A_RELAY_HOST=panel.example.com\nA2A_RELAY_KEY=PASTE_THE_KEY_HERE\nEND\n");
      expect(text).not.toContain("rm -rf");
    }
    expect(serverCommands("203-0-113-7.sslip.io", KEY)).toContain(`A2A_RELAY_HOST=203-0-113-7.sslip.io\nA2A_RELAY_KEY=${KEY}\n`);
  });

  it("says when the commands could not be copied or the values could not be saved, and keeps what was typed", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "saveSettings").mockRejectedValue(new Error("Address of your server must be a hostname like panel.example.com"));
    const { card, choose, commands } = await open();
    await choose(/Your own server/);
    await user.click(card.getByLabelText("Address of your server"));
    await user.paste("not a host");
    await user.click(card.getByRole("button", { name: /Create key/ }));
    const typed = commands();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
    await user.click(card.getByRole("button", { name: /Copy commands/ }));
    expect(await screen.findByText(/Could not copy the commands/)).toBeInTheDocument();
    await user.click(card.getByRole("button", { name: "Save 2 changes" }));
    expect(await screen.findByText(/must be a hostname like/)).toBeInTheDocument();
    expect(card.getByLabelText("Address of your server")).toHaveValue("not a host");
    expect(commands()).toBe(typed);
    expect(card.getByRole("radio", { name: /Your own server/ })).toBeChecked();
  });

  it("forgets a created key when the user changes their mind", async () => {
    const user = userEvent.setup();
    const save = mockSave();
    const { card, choose, commands } = await open();
    await choose(/Your own server/);
    await user.click(card.getByRole("button", { name: /Create key/ }));
    expect(commands()).not.toContain("PASTE_THE_KEY_HERE");
    await user.click(card.getByRole("button", { name: "Discard" }));
    expect(card.getByRole("radio", { name: /Temporary address/ })).toBeChecked();
    expect(card.queryByLabelText("Commands for your server")).not.toBeInTheDocument();
    await choose(/Your own server/);
    expect(commands()).toContain("PASTE_THE_KEY_HERE");
    await user.click(card.getByRole("button", { name: /Create key/ }));
    await choose(/Your own address/);
    await choose(/Your own server/);
    expect(commands()).toContain("PASTE_THE_KEY_HERE");
    expect(save).not.toHaveBeenCalled();
  });

  it("removes the server when another way is chosen, and keeps a Cloudflare address while the server is used", async () => {
    const user = userEvent.setup();
    current = makeSettings({
      A2A_RELAY_HOST: { value: "agents.example.org", source: "file" },
      A2A_RELAY_KEY: { isSet: true, source: "file" },
      A2A_TUNNEL_HOSTNAME: { value: "cf.example.org", source: "file" },
      A2A_TUNNEL_TOKEN: { isSet: true, source: "file" },
    });
    const save = mockSave();
    const { card, choose } = await open();
    await waitFor(() => expect(card.getByRole("radio", { name: /Your own server/ })).toBeChecked());
    expect(card.getByRole("button", { name: "Saved" })).toBeDisabled();
    expect(card.queryByText(INCOMPLETE)).not.toBeInTheDocument();

    await choose(/Your own address/);
    expect(card.getByLabelText("Your own address")).toHaveValue("cf.example.org");
    await user.click(await card.findByRole("button", { name: /Save 2 changes/ }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ A2A_RELAY_HOST: null, A2A_RELAY_KEY: null }));
    await waitFor(() => expect(card.getByRole("button", { name: "Discard" })).toBeDisabled());

    await choose(/Temporary address/);
    await user.click(await card.findByRole("button", { name: /Save 2 changes/ }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ A2A_TUNNEL_HOSTNAME: null, A2A_TUNNEL_TOKEN: null }));
  });

  it("cannot be changed when the values come from the environment", async () => {
    current = makeSettings({ A2A_RELAY_HOST: { value: "agents.example.org", source: "env" }, A2A_RELAY_KEY: { isSet: true, source: "env" } });
    const { card } = await open();
    await waitFor(() => expect(card.getByRole("radio", { name: /Your own server/ })).toBeChecked());
    for (const radio of card.getAllByRole("radio")) expect(radio).toBeDisabled();
    expect(card.getByRole("button", { name: /Create key/ })).toBeDisabled();
    expect(card.getByLabelText("Server key")).toBeDisabled();
  });

  it("shows every state of the connection in words", async () => {
    const { card } = await open();
    const show = (tunnel: Partial<MiniAppStatus["tunnel"]>) => act(() => events.get("miniapp")?.(makeStatus(tunnel)));
    expect(await card.findByText("Connecting to your server…")).toBeInTheDocument();
    show({ state: "error", lastError: "Your server does not accept the key." });
    expect(card.getByText("Not connected to your server. Your server does not accept the key.")).toBeInTheDocument();
    show({ state: "error", lastError: null });
    expect(card.getByText("Not connected to your server.")).toBeInTheDocument();
    show({ state: "reconnecting", lastError: "The connection to your server was lost." });
    expect(card.getByText(/Reconnecting….*The connection to your server was lost\./)).toBeInTheDocument();
    show({ state: "online", url: "https://agents.example.org" });
    expect(card.getByText("Online through your own server.")).toBeInTheDocument();
    expect(card.getByText("https://agents.example.org")).toBeInTheDocument();
    expect(card.queryByText(/cloudflared/)).not.toBeInTheDocument();
  });
});
