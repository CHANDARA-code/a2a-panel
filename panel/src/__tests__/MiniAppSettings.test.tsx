import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp, ConfigProvider } from "antd";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { MiniAppStatus, SettingEntry, TelegramStatus } from "../api";
import { SettingsView } from "../components/SettingsView";
import { useServerEvent } from "../events";
import { lightAntdTheme, ThemeProvider } from "../theme";

vi.mock("../events", () => ({
  useServerEvent: vi.fn(),
  useServerConnection: () => ({ connected: true, failed: false }),
}));

function makeFullSettings(overrides: Partial<Record<string, Partial<SettingEntry>>> = {}): SettingEntry[] {
  const base: SettingEntry[] = [
    {
      key: "A2A_TASK_MAX_MEMORY_MB",
      group: "limits",
      type: "int",
      label: "Memory limit per task",
      help: "Stops a task above this memory.",
      unit: "MB",
      min: 0,
      max: 1048576,
      default: 8192,
      value: 8192,
      source: "default",
    },
    {
      key: "A2A_TASK_MAX_CPU_PERCENT",
      group: "limits",
      type: "int",
      label: "Processor limit per task",
      help: "Slows a task down above this.",
      unit: "%",
      min: 0,
      max: 6400,
      default: 0,
      value: 0,
      source: "default",
    },
    {
      key: "A2A_TASK_LOW_PRIORITY",
      group: "limits",
      type: "bool",
      label: "Let other programs go first",
      help: "Runs agents with a lower processor priority.",
      unit: null,
      default: true,
      value: true,
      source: "default",
    },
    {
      key: "A2A_TEAM_ATTEMPTS",
      group: "limits",
      type: "int",
      label: "Tries per team task",
      help: "How often a team tries a task that failed.",
      unit: null,
      min: 1,
      max: 5,
      default: 3,
      value: 3,
      source: "default",
    },
    {
      key: "A2A_TEAM_FIX_ROUNDS",
      group: "limits",
      type: "int",
      label: "Fix rounds after a review",
      help: "How often a team fixes review findings.",
      unit: null,
      min: 0,
      max: 3,
      default: 2,
      value: 2,
      source: "default",
    },
    {
      key: "A2A_UPDATE_CHECK",
      group: "updates",
      type: "bool",
      label: "Check for updates",
      help: "Check for new versions.",
      unit: null,
      default: true,
      value: true,
      source: "default",
    },
    {
      key: "A2A_TELEGRAM_ENABLED",
      group: "telegram",
      type: "bool",
      label: "Telegram remote control",
      help: "Turn the Telegram bot on.",
      unit: null,
      default: false,
      value: true,
      source: "file",
    },
    {
      key: "A2A_MINIAPP_ENABLED",
      group: "miniapp",
      type: "bool",
      label: "Telegram mini app",
      help: "Opens a small control page inside Telegram.",
      unit: null,
      default: false,
      value: false,
      source: "default",
    },
    {
      key: "A2A_TUNNEL_HOSTNAME",
      group: "miniapp",
      type: "host",
      label: "Your own address",
      help: "Hostname of your Cloudflare tunnel.",
      unit: null,
      default: "",
      value: "",
      source: "default",
    },
    {
      key: "A2A_TUNNEL_TOKEN",
      group: "miniapp",
      type: "secret",
      label: "Tunnel token",
      help: "Token of your Cloudflare tunnel.",
      unit: null,
      default: "",
      value: "",
      isSet: false,
      source: "default",
    },
    {
      key: "A2A_MINIAPP_PORT",
      group: "miniapp",
      type: "int",
      label: "Local port of the mini app",
      help: "Local port for the mini app gateway.",
      unit: null,
      min: 1024,
      max: 65535,
      default: 5189,
      value: 5189,
      source: "default",
    },
    {
      key: "A2A_APPROVAL_MINUTES",
      group: "miniapp",
      type: "int",
      label: "Approvals expire after (minutes)",
      help: "A request nobody approved in this time is closed.",
      unit: null,
      min: 1,
      max: 1440,
      default: 10,
      value: 10,
      source: "default",
    },
    {
      key: "A2A_CLOUDFLARED_BIN",
      group: "miniapp",
      type: "path",
      label: "cloudflared command",
      help: "Program that opens the tunnel.",
      unit: null,
      default: "",
      value: "",
      source: "default",
    },
  ];
  return base.map((entry) => ({ ...entry, ...(overrides[entry.key] ?? {}) }));
}

function makeMiniAppStatus(overrides: Partial<MiniAppStatus> = {}): MiniAppStatus {
  return {
    enabled: true,
    gateway: { listening: true, port: 5189, error: null },
    tunnel: {
      state: "off",
      mode: "temporary",
      url: null,
      since: null,
      restarts: 0,
      lastError: null,
      nextTryAt: null,
      version: null,
    },
    access: { who: "allowed-users", count: 2, reason: null },
    button: { state: "set", error: null },
    ...overrides,
  };
}

function renderSettings(isMobile = false) {
  return render(
    <ThemeProvider>
      <ConfigProvider theme={lightAntdTheme}>
        <AntApp>
          <SettingsView isMobile={isMobile} />
        </AntApp>
      </ConfigProvider>
    </ThemeProvider>,
  );
}

describe("SettingsView Telegram mini app and limits", () => {
  const sseHandlers = new Map<string, (data: unknown) => void>();

  beforeEach(() => {
    sseHandlers.clear();
    vi.mocked(useServerEvent).mockImplementation((name, handler) => {
      sseHandlers.set(name, handler as (data: unknown) => void);
    });
    vi.spyOn(api, "remoteLock").mockResolvedValue({ configured: false, unlocked: false, blockedUntil: null });
    vi.spyOn(api, "telegramStatus").mockResolvedValue({
      state: "listening",
      bot: "my_bot",
      lastError: null,
      since: null,
      ignored: 0,
      inbox: 0,
      waiting: 0,
    });
  });

  it("renders every tunnel state, access state, button state, and reconnect button cleanly", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "settings").mockResolvedValue(makeFullSettings());
    vi.spyOn(api, "miniAppStatus").mockResolvedValue(
      makeMiniAppStatus({
        enabled: false,
        tunnel: {
          state: "off",
          mode: "temporary",
          url: null,
          since: null,
          restarts: 0,
          lastError: null,
          nextTryAt: null,
          version: null,
        },
        access: { who: "allowed-users", count: 2, reason: null },
        button: { state: "off", error: null },
      }),
    );
    const reconnectSpy = vi
      .spyOn(api, "reconnectMiniApp")
      .mockResolvedValueOnce(
        makeMiniAppStatus({
          enabled: true,
          tunnel: {
            state: "starting",
            mode: "temporary",
            url: null,
            since: null,
            restarts: 1,
            lastError: null,
            nextTryAt: null,
            version: "2026.1.0",
          },
        }),
      )
      .mockRejectedValueOnce(new Error("Reconnect failed"));

    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

    renderSettings();

    expect(await screen.findByText("Off. Turn the switch on and save to open the mini app.")).toBeInTheDocument();
    expect(screen.getByText("Who can open it: 2 allowed people.")).toBeInTheDocument();
    expect(screen.getByText("Bot menu button: off.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Reconnect/i })).toBeDisabled();

    expect(screen.getByText("MB")).toBeInTheDocument();
    expect(screen.getByText("%")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Let other programs go first" })).toBeChecked();
    expect(screen.getByText(/Default: 8,192 MB\./)).toBeInTheDocument();
    expect(screen.getByText(/Default: 3\./)).toBeInTheDocument();
    expect(screen.getByText(/Default: 2\./)).toBeInTheDocument();

    act(() => {
      sseHandlers.get("miniapp")?.(
        makeMiniAppStatus({
          enabled: true,
          tunnel: {
            state: "missing",
            mode: "temporary",
            url: null,
            since: null,
            restarts: 0,
            lastError: null,
            nextTryAt: null,
            version: null,
          },
          access: { who: "nobody", count: 0, reason: "Add allowed user ids for a group chat." },
          button: { state: "failed", error: "Telegram rejected setChatMenuButton" },
        }),
      );
    });

    expect(await screen.findByText("cloudflared is not installed.")).toBeInTheDocument();
    expect(screen.getByText("brew install cloudflared")).toBeInTheDocument();
    expect(screen.getByText("winget install Cloudflare.cloudflared")).toBeInTheDocument();
    expect(
      screen.getByRole("link", {
        name: "https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/",
      }),
    ).toHaveAttribute(
      "href",
      "https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/",
    );
    expect(screen.getByText("Nobody can open the mini app")).toBeInTheDocument();
    expect(screen.getByText("Add allowed user ids for a group chat.")).toBeInTheDocument();
    expect(screen.getByText("Bot menu button could not be set")).toBeInTheDocument();
    expect(screen.getByText("Telegram rejected setChatMenuButton")).toBeInTheDocument();

    act(() => {
      sseHandlers.get("miniapp")?.(
        makeMiniAppStatus({
          enabled: true,
          tunnel: {
            state: "starting",
            mode: "temporary",
            url: null,
            since: null,
            restarts: 0,
            lastError: null,
            nextTryAt: null,
            version: null,
          },
          access: { who: "private-chat", count: 1, reason: null },
          button: { state: "partly", error: "One chat failed" },
        }),
      );
    });

    expect(await screen.findByText("Starting tunnel…")).toBeInTheDocument();
    expect(screen.getByText("Who can open it: your private chat with the bot (1 person).")).toBeInTheDocument();
    expect(screen.getByText("Bot menu button: set for some users only (One chat failed).")).toBeInTheDocument();

    act(() => {
      sseHandlers.get("miniapp")?.(
        makeMiniAppStatus({
          enabled: true,
          tunnel: {
            state: "online",
            mode: "temporary",
            url: "https://panel-try.trycloudflare.com",
            since: "2026-12-30T10:00:00.000Z",
            restarts: 0,
            lastError: null,
            nextTryAt: null,
            version: "2026.1.0",
          },
          button: { state: "set", error: null },
        }),
      );
    });

    expect(await screen.findByText("Online.")).toBeInTheDocument();
    expect(screen.getByText("https://panel-try.trycloudflare.com")).toBeInTheDocument();
    expect(screen.getByText("Bot menu button: ready in Telegram.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Copy address/i }));
    expect(writeText).toHaveBeenCalledWith("https://panel-try.trycloudflare.com");
    await user.click(screen.getByRole("button", { name: /Copy address/i }));
    expect(await screen.findByText("Could not copy address")).toBeInTheDocument();

    act(() => {
      sseHandlers.get("miniapp")?.(
        makeMiniAppStatus({
          enabled: true,
          tunnel: {
            state: "reconnecting",
            mode: "temporary",
            url: null,
            since: null,
            restarts: 3,
            lastError: "edge timeout",
            nextTryAt: "2026-12-30T10:05:00.000Z",
            version: "2026.1.0",
          },
        }),
      );
    });

    expect(await screen.findByText(/Reconnecting….*Next try:.*Last problem: edge timeout/)).toBeInTheDocument();

    act(() => {
      sseHandlers.get("miniapp")?.(
        makeMiniAppStatus({
          enabled: true,
          gateway: { listening: false, port: 5189, error: "Port 5189 already in use" },
          tunnel: {
            state: "error",
            mode: "temporary",
            url: null,
            since: null,
            restarts: 5,
            lastError: "Invalid tunnel token",
            nextTryAt: null,
            version: "2026.1.0",
          },
        }),
      );
    });

    expect(await screen.findByText("Tunnel error: Invalid tunnel token")).toBeInTheDocument();
    expect(screen.getByText("Port 5189 already in use")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Reconnect/i }));
    await waitFor(() => expect(reconnectSpy).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Starting tunnel…")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Reconnect/i }));
    expect(await screen.findByText("Reconnect failed")).toBeInTheDocument();
  });

  it("requires both fields for own address, uses real port in steps, and clears both when switching back to temporary", async () => {
    const user = userEvent.setup();
    let current = makeFullSettings({
      A2A_MINIAPP_PORT: { value: 5290, source: "file" },
    });
    vi.spyOn(api, "settings").mockImplementation(async () => current);
    vi.spyOn(api, "miniAppStatus").mockResolvedValue(makeMiniAppStatus());
    const saveSpy = vi.spyOn(api, "saveSettings").mockImplementation(async (values) => {
      current = current.map((entry) => {
        if (!(entry.key in values)) return entry;
        const nextVal = values[entry.key];
        if (nextVal === null) {
          return {
            ...entry,
            value: entry.default,
            isSet: entry.type === "secret" ? false : entry.isSet,
            source: "default",
          };
        }
        return {
          ...entry,
          value: entry.type === "secret" ? "" : nextVal,
          isSet: entry.type === "secret" ? Boolean(nextVal) : entry.isSet,
          source: "file",
        };
      });
      return current;
    });

    renderSettings();

    const miniCard = (await screen.findByText("How your phone reaches this computer")).closest(".ant-card") as HTMLElement;
    expect(within(miniCard).getByLabelText("Approvals expire after (minutes)")).toBeInTheDocument();
    expect(within(miniCard).queryByLabelText("Local port of the mini app")).not.toBeInTheDocument();
    expect(within(miniCard).queryByLabelText("cloudflared command")).not.toBeInTheDocument();

    await user.click(within(miniCard).getByText("Advanced"));
    expect(await within(miniCard).findByLabelText("Local port of the mini app")).toBeInTheDocument();
    expect(within(miniCard).getByLabelText("cloudflared command")).toBeInTheDocument();

    await user.click(within(miniCard).getByRole("radio", { name: /Your own address/i }));
    expect(await within(miniCard).findByText("http://localhost:5290")).toBeInTheDocument();
    expect(within(miniCard).getByText(/Networks > Tunnels/)).toBeInTheDocument();
    expect(within(miniCard).getByText(/--token/)).toBeInTheDocument();

    const hostInput = within(miniCard).getByLabelText("Your own address");
    const tokenInput = within(miniCard).getByLabelText("Tunnel token");

    await user.click(hostInput);
    await user.paste("panel.example.com");
    expect(
      within(miniCard).getByText("Enter both your hostname and tunnel token to use your own address."),
    ).toBeInTheDocument();
    const incompleteSave = within(miniCard).getByRole("button", { name: "Save 1 change" });
    expect(incompleteSave).toBeDisabled();

    await user.click(tokenInput);
    await user.paste("eyJhIjoiMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MCJ9");
    expect(
      within(miniCard).queryByText("Enter both your hostname and tunnel token to use your own address."),
    ).not.toBeInTheDocument();
    const saveOwnBtn = within(miniCard).getByRole("button", { name: "Save 2 changes" });
    expect(saveOwnBtn).toBeEnabled();

    await user.click(saveOwnBtn);
    await waitFor(() =>
      expect(saveSpy).toHaveBeenCalledWith({
        A2A_TUNNEL_HOSTNAME: "panel.example.com",
        A2A_TUNNEL_TOKEN: "eyJhIjoiMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MCJ9",
      }),
    );
    await waitFor(() => expect(within(miniCard).getByRole("button", { name: "Discard" })).toBeDisabled());

    await user.click(within(miniCard).getByRole("radio", { name: /Temporary address/i }));
    const saveTempBtn = await within(miniCard).findByRole("button", { name: /Save 2 changes/ });
    expect(saveTempBtn).toBeEnabled();
    await user.click(within(miniCard).getByRole("button", { name: "Discard" }));
    expect(within(miniCard).getByRole("radio", { name: /Your own address/i })).toBeChecked();

    await user.click(within(miniCard).getByRole("radio", { name: /Temporary address/i }));
    const saveTempBtnAgain = await within(miniCard).findByRole("button", { name: /Save 2 changes/ });
    await user.click(saveTempBtnAgain);

    await waitFor(() =>
      expect(saveSpy).toHaveBeenLastCalledWith({
        A2A_TUNNEL_HOSTNAME: null,
        A2A_TUNNEL_TOKEN: null,
      }),
    );
  });

  it("locks environment-set settings and warns when Telegram is off or not connected", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "settings").mockResolvedValue(
      makeFullSettings({
        A2A_TELEGRAM_ENABLED: { value: false, source: "default" },
        A2A_MINIAPP_ENABLED: { value: true, source: "env" },
        A2A_TUNNEL_HOSTNAME: { value: "env.example.com", source: "env" },
        A2A_TUNNEL_TOKEN: { value: "", isSet: true, source: "env" },
        A2A_APPROVAL_MINUTES: { value: 15, source: "env" },
      }),
    );
    const telegramSpy = vi.spyOn(api, "telegramStatus").mockResolvedValue({
      state: "off",
      bot: null,
      lastError: null,
      since: null,
      ignored: 0,
      inbox: 0,
      waiting: 0,
    } as TelegramStatus);
    vi.spyOn(api, "miniAppStatus").mockResolvedValue(makeMiniAppStatus());

    renderSettings(true);

    expect(await screen.findByText("Connect Telegram remote control first")).toBeInTheDocument();
    expect(telegramSpy).toHaveBeenCalledTimes(1);

    const miniCard = screen.getByText("How your phone reaches this computer").closest(".ant-card") as HTMLElement;
    expect(within(miniCard).getByRole("switch", { name: "Telegram mini app" })).toBeDisabled();
    expect(within(miniCard).getByRole("radio", { name: /Temporary address/i })).toBeDisabled();
    expect(within(miniCard).getByRole("radio", { name: /Your own address/i })).toBeDisabled();
    expect(within(miniCard).getByLabelText("Your own address")).toBeDisabled();
    expect(within(miniCard).getByLabelText("Tunnel token")).toBeDisabled();
    expect(within(miniCard).getByLabelText("Approvals expire after (minutes)")).toBeDisabled();
    expect(within(miniCard).getAllByText("Environment").length).toBeGreaterThanOrEqual(4);

    await user.click(within(miniCard).getByText("Advanced"));
    expect(await within(miniCard).findByLabelText("Local port of the mini app")).toBeEnabled();
  });

  it("does not poll miniAppStatus on a fixed timer over 5 minutes", async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(api, "settings").mockResolvedValue(makeFullSettings());
      const miniSpy = vi.spyOn(api, "miniAppStatus").mockResolvedValue(makeMiniAppStatus());

      renderSettings();

      await act(async () => {
        await Promise.resolve();
      });

      expect(miniSpy).toHaveBeenCalledTimes(1);
      act(() => {
        vi.advanceTimersByTime(300_000);
      });
      expect(miniSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
