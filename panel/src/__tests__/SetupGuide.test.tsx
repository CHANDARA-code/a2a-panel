import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp, ConfigProvider } from "antd";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { SettingEntry } from "../api";
import { SettingsView } from "../components/SettingsView";
import { lightAntdTheme, ThemeProvider } from "../theme";

vi.mock("../events", () => ({
  useServerEvent: vi.fn(),
  useServerConnection: () => ({ connected: true, failed: false }),
}));

function makeSettings(): SettingEntry[] {
  return [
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
      value: false,
      source: "default",
    },
  ];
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

describe("SettingsView setup guide card", () => {
  beforeEach(() => {
    vi.spyOn(api, "settings").mockResolvedValue(makeSettings());
    vi.spyOn(api, "telegramStatus").mockResolvedValue({
      state: "off",
      bot: null,
      lastError: null,
      since: null,
      ignored: 0,
      inbox: 0,
      waiting: 0,
    });
    vi.spyOn(api, "miniAppStatus").mockResolvedValue({
      enabled: false,
      gateway: { listening: false, port: 5189, error: null },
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
      access: { who: "nobody", count: 0, reason: null },
      button: { state: "off", error: null },
    });
    vi.spyOn(api, "remoteLock").mockResolvedValue({
      configured: false,
      unlocked: false,
      blockedUntil: null,
    });
  });

  it("places the card before Telegram remote control and copies freshly fetched text", async () => {
    const user = userEvent.setup();
    const guideSpy = vi
      .spyOn(api, "setupGuide")
      .mockResolvedValueOnce({ text: "# Setup Guide v1" })
      .mockResolvedValueOnce({ text: "# Setup Guide v2" });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

    renderSettings();

    const title = await screen.findByText("Set up Telegram and the mini app with an AI");
    const setupCard = title.closest(".ant-card") as HTMLElement;
    const telegramCard = screen.getByText("Telegram remote control", { selector: ".ant-card-head-title" }).closest(".ant-card") as HTMLElement;
    expect(setupCard.compareDocumentPosition(telegramCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(
      within(setupCard).getByText(
        "Copy a setup text and paste it into Claude Code, Codex or Antigravity. It explains every step and says what is already done here. It contains no tokens, ids or addresses.",
      ),
    ).toBeInTheDocument();

    const copyBtn = within(setupCard).getByRole("button", { name: /Copy setup text/i });
    await user.click(copyBtn);

    await waitFor(() => expect(writeText).toHaveBeenCalledWith("# Setup Guide v1"));
    expect(await screen.findByText("Setup text copied. Paste it into your AI.")).toBeInTheDocument();

    await user.click(copyBtn);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("# Setup Guide v2"));
    expect(guideSpy).toHaveBeenCalledTimes(2);
  });

  it("shows the text and an error message when copying to the clipboard fails", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "setupGuide").mockResolvedValue({ text: "# Fallback setup text" });
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

    renderSettings(true);

    const copyBtn = await screen.findByRole("button", { name: /Copy setup text/i });
    await user.click(copyBtn);

    expect(await screen.findByText("Could not copy. Select the text below and copy it yourself.")).toBeInTheDocument();
    const box = screen.getByLabelText("Setup text for an AI");
    expect(box).toHaveValue("# Fallback setup text");
    expect(box).toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: "Hide text" })).toBeInTheDocument();
  });

  it("toggles showing and hiding the setup text", async () => {
    const user = userEvent.setup();
    const guideSpy = vi.spyOn(api, "setupGuide").mockResolvedValue({ text: "# Shown setup text" });

    renderSettings();

    const showBtn = await screen.findByRole("button", { name: "Show text" });
    expect(screen.queryByLabelText("Setup text for an AI")).not.toBeInTheDocument();

    await user.click(showBtn);
    const box = await screen.findByLabelText("Setup text for an AI");
    expect(box).toHaveValue("# Shown setup text");
    expect(box).toHaveAttribute("readonly");
    expect(guideSpy).toHaveBeenCalledTimes(1);

    const hideBtn = await screen.findByRole("button", { name: /Hide text/i });
    await user.click(hideBtn);
    expect(screen.queryByLabelText("Setup text for an AI")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Show text/i })).toBeInTheDocument();
  });
});
