import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp, ConfigProvider } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { RemoteLockStatus, SettingEntry } from "../api";
import { SettingsView } from "../components/SettingsView";
import { useServerEvent } from "../events";
import { lightAntdTheme, ThemeProvider } from "../theme";

vi.mock("../events", () => ({
  useServerEvent: vi.fn(),
  useServerConnection: () => ({ connected: true, failed: false }),
}));

function makeSettings(overrides: Partial<Record<string, Partial<SettingEntry>>> = {}): SettingEntry[] {
  const base: SettingEntry[] = [
    {
      key: "A2A_MAX_CONCURRENT",
      group: "limits",
      type: "int",
      label: "Max concurrent agents",
      help: "How many agents may run at once.",
      unit: "agents",
      min: 1,
      max: 16,
      default: 4,
      value: 4,
      source: "default",
    },
    {
      key: "A2A_MAX_SESSIONS",
      group: "limits",
      type: "int",
      label: "Max terminal sessions",
      help: "How many live sessions may run at once.",
      unit: "sessions",
      min: 1,
      max: 32,
      default: 6,
      value: 6,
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
      label: "Enable Telegram",
      help: "Turn the Telegram bot on.",
      unit: null,
      default: false,
      value: true,
      source: "file",
    },
    {
      key: "A2A_TELEGRAM_NOTIFY_TASKS",
      group: "telegram",
      type: "bool",
      label: "Notify on tasks",
      help: "Send task updates.",
      unit: null,
      default: true,
      value: true,
      source: "default",
    },
    {
      key: "A2A_TELEGRAM_NOTIFY_RUNS",
      group: "telegram",
      type: "bool",
      label: "Notify on team runs",
      help: "Send team run updates.",
      unit: null,
      default: true,
      value: true,
      source: "default",
    },
    {
      key: "A2A_TELEGRAM_NOTIFY_SESSIONS",
      group: "telegram",
      type: "bool",
      label: "Notify on sessions",
      help: "Send alerts when a session waits for you.",
      unit: null,
      default: true,
      value: false,
      source: "default",
    },
    {
      key: "A2A_TELEGRAM_TERMINALS",
      group: "telegram",
      type: "bool",
      label: "Allow terminal control",
      help: "Control live terminals from Telegram.",
      unit: null,
      default: false,
      value: false,
      source: "default",
    },
    {
      key: "A2A_TELEGRAM_UNLOCK_MINUTES",
      group: "telegram",
      type: "int",
      label: "Unlock duration",
      help: "How long terminals stay unlocked after entering a code.",
      unit: "min",
      min: 1,
      max: 120,
      default: 15,
      value: 15,
      source: "default",
    },
  ];
  return base.map((entry) => ({ ...entry, ...(overrides[entry.key] ?? {}) }));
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

describe("SettingsView Telegram unlock code and session settings", () => {
  const sseHandlers = new Map<string, (data: unknown) => void>();

  beforeEach(() => {
    sseHandlers.clear();
    vi.mocked(useServerEvent).mockImplementation((name, handler) => {
      sseHandlers.set(name, handler as (data: unknown) => void);
    });
    vi.spyOn(api, "telegramStatus").mockResolvedValue({
      state: "listening",
      bot: "my_a2a_bot",
      lastError: null,
      since: null,
      ignored: 0,
      inbox: 0,
      waiting: 0,
    });
  });

  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it("renders all four new settings, blocks turning on terminals without a code, and saves changes", async () => {
    const user = userEvent.setup();
    let currentSettings = makeSettings();
    let lockState: RemoteLockStatus = { configured: false, unlocked: false, blockedUntil: null };

    vi.spyOn(api, "settings").mockImplementation(async () => currentSettings);
    vi.spyOn(api, "remoteLock").mockImplementation(async () => lockState);
    const saveSpy = vi.spyOn(api, "saveSettings").mockImplementation(async (values) => {
      currentSettings = currentSettings.map((entry) =>
        entry.key in values ? { ...entry, value: values[entry.key] ?? entry.default, source: "file" } : entry,
      );
      return currentSettings;
    });
    const setupSpy = vi.spyOn(api, "setupRemoteLock").mockResolvedValue({
      secret: "JBSWY3DPEHPK3PXP",
      url: "otpauth://totp/a2a-panel:user?secret=JBSWY3DPEHPK3PXP&issuer=a2a-panel",
    });
    const confirmSpy = vi
      .spyOn(api, "confirmRemoteLock")
      .mockRejectedValueOnce(new Error("That code is not right. Check the current 6-digit code in your app."))
      .mockImplementationOnce(async () => {
        lockState = { configured: true, unlocked: false, blockedUntil: null };
        return { configured: true };
      });

    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    renderSettings();

    const maxSessionsInput = await screen.findByLabelText("Max terminal sessions");
    expect(screen.getByLabelText("Notify on sessions")).toBeInTheDocument();
    expect(screen.getByLabelText("Unlock duration")).toBeInTheDocument();
    const terminalSwitch = screen.getByRole("switch", { name: "Allow terminal control" });
    expect(terminalSwitch).toBeDisabled();
    expect(
      screen.getByText(
        "Whoever has your Telegram account and your unlock code can run any command on this computer and on your saved SSH computers. Terminal text passes through Telegram's servers and is not end-to-end encrypted.",
      ),
    ).toBeInTheDocument();

    await user.clear(maxSessionsInput);
    await user.type(maxSessionsInput, "10");
    await user.click(screen.getByRole("button", { name: "Save 1 change" }));
    await waitFor(() => expect(saveSpy).toHaveBeenCalledWith({ A2A_MAX_SESSIONS: 10 }));

    await user.click(screen.getByRole("button", { name: /Set up unlock code/i }));
    const dialog = await screen.findByRole("dialog", { name: "Set up unlock code" });
    expect(setupSpy).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByText(/Google Authenticator, 1Password, or Apple Passwords/i)).toBeInTheDocument();
    expect(await within(dialog).findByText("JBSW Y3DP EHPK 3PXP")).toBeInTheDocument();

    const otpLink = within(dialog).getByRole("link", { name: /Open in authenticator app/i });
    expect(otpLink).toHaveAttribute(
      "href",
      "otpauth://totp/a2a-panel:user?secret=JBSWY3DPEHPK3PXP&issuer=a2a-panel",
    );

    await user.click(within(dialog).getByRole("button", { name: /Copy key/i }));
    expect(writeText).toHaveBeenCalledWith("JBSWY3DPEHPK3PXP");
    await user.click(within(dialog).getByRole("button", { name: /Copy key/i }));
    expect(await screen.findByText("Could not copy the key.")).toBeInTheDocument();

    const codeInput = within(dialog).getByLabelText("6-digit unlock code");
    const confirmButton = within(dialog).getByRole("button", { name: "Confirm" });
    expect(confirmButton).toBeDisabled();

    await user.type(codeInput, "000000");
    expect(confirmButton).toBeEnabled();
    await user.click(confirmButton);
    expect(
      await within(dialog).findByText("That code is not right. Check the current 6-digit code in your app."),
    ).toBeInTheDocument();
    expect(confirmSpy).toHaveBeenCalledWith("000000");

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Set up unlock code" })).not.toBeInTheDocument());
    expect(screen.queryByText("JBSW Y3DP EHPK 3PXP")).not.toBeInTheDocument();
    expect(JSON.stringify(localStorage)).not.toContain("JBSWY3DPEHPK3PXP");
    expect(sessionStorage.length).toBe(0);
    expect(screen.getByRole("switch", { name: "Allow terminal control" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: /Set up unlock code/i }));
    const dialog2 = await screen.findByRole("dialog", { name: "Set up unlock code" });
    expect(setupSpy).toHaveBeenCalledTimes(2);
    const codeInput2 = await within(dialog2).findByLabelText("6-digit unlock code");
    await user.type(codeInput2, "654321");
    await user.click(within(dialog2).getByRole("button", { name: "Confirm" }));

    await waitFor(() => expect(confirmSpy).toHaveBeenCalledWith("654321"));
    expect(await screen.findByText("Unlock code is set up")).toBeInTheDocument();
    expect(screen.getByText("Terminals are locked now.")).toBeInTheDocument();
    expect(screen.queryByText("JBSW Y3DP EHPK 3PXP")).not.toBeInTheDocument();

    const enabledTerminalSwitch = screen.getByRole("switch", { name: "Allow terminal control" });
    expect(enabledTerminalSwitch).toBeEnabled();
    await user.click(enabledTerminalSwitch);
    await user.click(screen.getByRole("switch", { name: "Notify on sessions" }));
    const unlockMinutes = screen.getByLabelText("Unlock duration");
    await user.clear(unlockMinutes);
    await user.type(unlockMinutes, "30");

    await user.click(screen.getByRole("button", { name: "Save 3 changes" }));
    await waitFor(() =>
      expect(saveSpy).toHaveBeenCalledWith({
        A2A_TELEGRAM_TERMINALS: true,
        A2A_TELEGRAM_NOTIFY_SESSIONS: true,
        A2A_TELEGRAM_UNLOCK_MINUTES: 30,
      }),
    );
  });

  it("shows open status, blockedUntil warning, Lock now, Replace code, and Remove code with confirmation", async () => {
    const user = userEvent.setup();
    let currentSettings = makeSettings({
      A2A_TELEGRAM_TERMINALS: { value: true, source: "file" },
    });
    const blockedIso = "2026-12-28T18:30:00.000Z";
    vi.spyOn(api, "settings").mockImplementation(async () => currentSettings);
    const remoteLockSpy = vi.spyOn(api, "remoteLock").mockResolvedValue({
      configured: true,
      unlocked: true,
      blockedUntil: blockedIso,
    });
    const lockNowSpy = vi
      .spyOn(api, "lockRemoteLock")
      .mockRejectedValueOnce(new Error("Lock request failed"))
      .mockResolvedValueOnce({ configured: true, unlocked: false, blockedUntil: null });
    const deleteSpy = vi
      .spyOn(api, "deleteRemoteLock")
      .mockRejectedValueOnce(new Error("Remove request failed"))
      .mockImplementationOnce(async () => {
        currentSettings = makeSettings({ A2A_TELEGRAM_TERMINALS: { value: false, source: "file" } });
        return { configured: false };
      });
    const setupSpy = vi
      .spyOn(api, "setupRemoteLock")
      .mockRejectedValueOnce(new Error("Setup unavailable"))
      .mockResolvedValueOnce({
        secret: "ABCDEFGH12345678",
        url: "otpauth://totp/a2a-panel:user?secret=ABCDEFGH12345678",
      });

    renderSettings(true);

    expect(await screen.findByText("Unlock code is set up")).toBeInTheDocument();
    expect(screen.getByText("Terminals are open now.")).toBeInTheDocument();
    expect(screen.getByText("Unlocking is temporarily blocked.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Lock now/i }));
    expect(await screen.findByText("Lock request failed")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Lock now/i }));
    await waitFor(() => expect(lockNowSpy).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Terminals are locked now.")).toBeInTheDocument();
    expect(screen.queryByText("Unlocking is temporarily blocked.")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Replace code/i }));
    const replaceDialog = await screen.findByRole("dialog", { name: "Replace unlock code" });
    expect(await within(replaceDialog).findByText("Setup unavailable")).toBeInTheDocument();
    await user.click(within(replaceDialog).getByRole("button", { name: "Try again" }));
    expect(await within(replaceDialog).findByText("ABCD EFGH 1234 5678")).toBeInTheDocument();
    expect(setupSpy).toHaveBeenCalledTimes(2);
    await user.click(within(replaceDialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Replace unlock code" })).not.toBeInTheDocument());
    expect(screen.getByText("Unlock code is set up")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Remove unlock code" }));
    const pop = await screen.findByText("Remove unlock code?");
    expect(
      screen.getByText("Telegram can then no longer control terminals until you set up a new unlock code."),
    ).toBeInTheDocument();
    await user.click(within(pop.closest(".ant-popover") as HTMLElement).getByRole("button", { name: "Remove code" }));
    expect(await screen.findByText("Remove request failed")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Remove unlock code" }));
    const pop2 = await screen.findByText("Remove unlock code?");
    await user.click(within(pop2.closest(".ant-popover") as HTMLElement).getByRole("button", { name: "Remove code" }));
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("button", { name: /Set up unlock code/i })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Allow terminal control" })).toBeDisabled();
    expect(screen.getByRole("switch", { name: "Allow terminal control" })).not.toBeChecked();

    act(() => {
      sseHandlers.get("settings")?.({});
    });
    await waitFor(() => expect(remoteLockSpy).toHaveBeenCalledTimes(2));
  });

  it("shows error alert and keeps terminal switch disabled when remote-lock status fails to load", async () => {
    vi.spyOn(api, "settings").mockResolvedValue(makeSettings());
    vi.spyOn(api, "remoteLock").mockRejectedValue(new Error("Remote lock endpoint unreachable"));

    renderSettings();

    expect(await screen.findByText("Remote lock endpoint unreachable")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Allow terminal control" })).toBeDisabled();
  });
});
