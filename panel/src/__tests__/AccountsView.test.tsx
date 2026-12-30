import { App as AntApp } from "antd";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { AccountsView } from "../components/AccountsView";

vi.mock("../events", () => ({
  useServerEvent: vi.fn(),
  useServerConnection: () => ({ connected: true, failed: false }),
}));

describe("AccountsView gateway entry point", () => {
  it("shows the Open-source router / local proxy card in Add account and opens gateway modal", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "accounts").mockResolvedValue({
      accounts: [
        {
          id: "claude",
          provider: "claude",
          label: "Default Claude Code sign-in",
          system: true,
          model: null,
          createdAt: null,
          signedInHere: true,
          status: {
            state: "signed-in",
            detail: "Signed in",
            email: "dev@example.com",
            plan: "Pro",
            checkedAt: "2026-12-05T00:00:00.000Z",
            warning: null,
          },
          usage: { tasks: 1, total_tokens: 1200 },
        },
      ],
      providers: [
        { id: "agy", name: "Antigravity", installed: true, bin: "agy", loginMethods: ["browser"], canLogout: false },
        { id: "claude", name: "Claude Code", installed: true, bin: "claude", loginMethods: ["browser"], canLogout: true },
        { id: "codex", name: "Codex", installed: true, bin: "codex", loginMethods: ["browser"], canLogout: true },
      ],
    });
    vi.spyOn(api, "apiServices").mockResolvedValue([
      {
        id: "free-claude-code",
        name: "Free Claude Code",
        category: "gateway",
        engine: "claude",
        region: "Local",
        baseUrl: "http://127.0.0.1:8082",
        baseUrlHelp: "Local proxy",
        baseUrlRequired: false,
        keyHint: "freecc",
        keyOptional: true,
        defaultKey: "freecc",
        keyPage: null,
        docs: "https://github.com/Alishahryar1/free-claude-code",
        models: { main: "", fast: "" },
        needsModel: false,
        checksKey: true,
        probeSupported: true,
      },
    ]);

    render(
      <AntApp>
        <AccountsView isMobile={false} />
      </AntApp>,
    );

    const addButton = await screen.findByRole("button", { name: /Add account/i });
    await user.click(addButton);

    const gatewayCard = await screen.findByText("Connect an open-source router or local proxy");
    expect(gatewayCard).toBeInTheDocument();
    expect(screen.getByText(/Free Claude Code, 9Router/i)).toBeInTheDocument();

    await user.click(gatewayCard);
    expect(await screen.findByText("Quick-pick open-source gateway")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /^Free Claude Code$/i })).toBeInTheDocument();
  });

  it("handles 1,000 accounts smoothly via pagination, search, and capped auto-checks", async () => {
    const user = userEvent.setup();
    const manyAccounts = Array.from({ length: 1000 }, (_, i) => ({
      id: `claude-scale-${i}`,
      provider: "claude" as const,
      label: `Scale Claude ${i}`,
      system: false,
      model: null,
      createdAt: "2026-12-05T00:00:00.000Z",
      signedInHere: true,
      status: {
        state: "unknown" as const,
        detail: "Not checked yet",
        email: null,
        plan: null,
        checkedAt: null,
        warning: null,
      },
      usage: { tasks: 0, total_tokens: 0 },
    }));

    vi.spyOn(api, "accounts").mockResolvedValue({
      accounts: manyAccounts,
      providers: [
        { id: "agy", name: "Antigravity", installed: true, bin: "agy", loginMethods: ["browser"], canLogout: false },
        { id: "claude", name: "Claude Code", installed: true, bin: "claude", loginMethods: ["browser"], canLogout: true },
        { id: "codex", name: "Codex", installed: true, bin: "codex", loginMethods: ["browser"], canLogout: true },
      ],
    });
    const checkSpy = vi.spyOn(api, "checkAccount").mockImplementation(async (id) => ({
      ...manyAccounts[0],
      id,
      status: { ...manyAccounts[0].status, state: "signed-in", checkedAt: "2026-12-05T00:00:01.000Z" },
    }));

    render(
      <AntApp>
        <AccountsView isMobile={false} />
      </AntApp>,
    );

    // Only page 1 (24 cards) should render, NOT 1,000 cards in DOM
    expect(await screen.findByText("Scale Claude 0")).toBeInTheDocument();
    expect(screen.getByText("Scale Claude 23")).toBeInTheDocument();
    expect(screen.queryByText("Scale Claude 24")).not.toBeInTheDocument();

    // Auto-check must be capped at 6 (never firing 1,000 concurrent requests!)
    await new Promise((r) => setTimeout(r, 50));
    expect(checkSpy.mock.calls.length).toBeLessThanOrEqual(6);

    // Search filters instantaneously across all 1,000 accounts
    const search = screen.getByPlaceholderText(/Search 1000 accounts/i);
    await user.type(search, "claude-scale-999");
    expect(await screen.findByText("Scale Claude 999")).toBeInTheDocument();
    expect(screen.queryByText("Scale Claude 0")).not.toBeInTheDocument();

    await user.clear(search);
    expect(await screen.findByText("Scale Claude 0")).toBeInTheDocument();
    const page2 = screen.getByRole("listitem", { name: "2" });
    await user.click(page2);
    expect(await screen.findByText("Scale Claude 24")).toBeInTheDocument();
    expect(screen.queryByText("Scale Claude 0")).not.toBeInTheDocument();
  });

  it("opens gateway modal via keyboard and API key modal via click and keyboard", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "accounts").mockResolvedValue({
      accounts: [],
      providers: [
        { id: "agy", name: "Antigravity", installed: true, bin: "agy", loginMethods: ["browser"], canLogout: false },
        { id: "claude", name: "Claude Code", installed: true, bin: "claude", loginMethods: ["browser"], canLogout: true },
        { id: "codex", name: "Codex", installed: true, bin: "codex", loginMethods: ["browser"], canLogout: true },
      ],
    });
    vi.spyOn(api, "apiServices").mockResolvedValue([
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
        baseUrlHelp: "Local proxy",
        baseUrlRequired: false,
        keyHint: "freecc",
        keyOptional: true,
        defaultKey: "freecc",
        keyPage: null,
        docs: "https://github.com/Alishahryar1/free-claude-code",
        models: { main: "", fast: "" },
        needsModel: false,
        checksKey: true,
        probeSupported: true,
      },
    ]);

    render(
      <AntApp>
        <AccountsView isMobile={false} />
      </AntApp>,
    );

    const addButton = await screen.findByRole("button", { name: /Add account/i });
    await user.click(addButton);

    const gatewayBtn = (await screen.findByText("Connect an open-source router or local proxy")).closest("[role='button']") as HTMLElement;
    gatewayBtn.focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByText("Quick-pick open-source gateway")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Cancel/i }));

    await user.click(addButton);
    const apiKeyCard = await screen.findByText("Use an API key");
    await user.click(apiKeyCard);
    expect(await screen.findByText("Add an API key account")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Cancel/i }));

    await user.click(addButton);
    const apiKeyBtn = (await screen.findByText("Use an API key")).closest("[role='button']") as HTMLElement;
    apiKeyBtn.focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByText("Add an API key account")).toBeInTheDocument();
  });
});

describe("AccountsView duplicate and copy accounts", () => {
  const PROVIDERS = [
    { id: "agy" as const, name: "Antigravity", installed: true, bin: "agy", loginMethods: ["browser" as const], canLogout: false },
    { id: "claude" as const, name: "Claude Code", installed: true, bin: "claude", loginMethods: ["browser" as const], canLogout: true },
    { id: "codex" as const, name: "Codex", installed: true, bin: "codex", loginMethods: ["browser" as const], canLogout: true },
  ];

  it("offers Duplicate for default and normal accounts, disables it when signed out, and refreshes after duplicating", async () => {
    const user = userEvent.setup();
    const defaultAccount = {
      id: "claude",
      provider: "claude" as const,
      label: "Default Claude Code sign-in",
      system: true,
      model: null,
      createdAt: null,
      signedInHere: true,
      status: {
        state: "signed-in" as const,
        detail: "Signed in",
        email: "default@example.com",
        plan: "Pro",
        checkedAt: "2026-12-05T00:00:00.000Z",
        warning: null,
      },
      usage: { tasks: 1, total_tokens: 1000 },
      sharesSignInWith: null,
    };
    const normalAccount = {
      id: "claude-2",
      provider: "claude" as const,
      label: "Work Claude",
      system: false,
      model: null,
      createdAt: "2026-12-05T00:00:00.000Z",
      signedInHere: true,
      status: {
        state: "signed-in" as const,
        detail: "Signed in",
        email: "work@example.com",
        plan: "Pro",
        checkedAt: "2026-12-05T00:00:00.000Z",
        warning: null,
      },
      usage: { tasks: 0, total_tokens: 0 },
      sharesSignInWith: null,
    };
    const signedOutAccount = {
      id: "claude-3",
      provider: "claude" as const,
      label: "Offline Claude",
      system: false,
      model: null,
      createdAt: "2026-12-05T00:00:00.000Z",
      signedInHere: false,
      status: {
        state: "signed-out" as const,
        detail: "Not signed in",
        email: null,
        plan: null,
        checkedAt: "2026-12-05T00:00:00.000Z",
        warning: null,
      },
      usage: { tasks: 0, total_tokens: 0 },
      sharesSignInWith: null,
    };

    const accountsSpy = vi.spyOn(api, "accounts").mockResolvedValue({
      accounts: [defaultAccount, normalAccount, signedOutAccount],
      providers: PROVIDERS,
    });
    vi.spyOn(api, "accountModels").mockResolvedValue({
      account: "claude",
      provider: "claude",
      models: [],
      source: "cli",
      fetchedAt: "2026-12-05T00:00:00.000Z",
      error: null,
    });
    const duplicateSpy = vi
      .spyOn(api, "duplicateAccount")
      .mockResolvedValueOnce([
        { ...normalAccount, id: "claude-2-copy-1", label: "Work Claude copy 1", system: false, sharesSignInWith: "claude-2" },
      ])
      .mockResolvedValueOnce([
        { ...defaultAccount, id: "claude-copy-1", label: "Claude copy 1", system: false, sharesSignInWith: "claude" },
        { ...defaultAccount, id: "claude-copy-2", label: "Claude copy 2", system: false, sharesSignInWith: "claude" },
      ]);

    render(
      <AntApp>
        <AccountsView isMobile={false} />
      </AntApp>,
    );

    expect(
      await screen.findByText(/Duplicate an account to use one sign-in for several agents\./i),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "More actions for Offline Claude" }));
    const disabledItem = await screen.findByRole("menuitem", { name: /Duplicate/i });
    expect(disabledItem).toHaveAttribute("aria-disabled", "true");

    await user.click(screen.getByRole("button", { name: "More actions for Work Claude" }));
    const normalItems = await screen.findAllByRole("menuitem", { name: /Duplicate/i });
    const enabledNormalItem = normalItems.find((item) => item.getAttribute("aria-disabled") !== "true");
    expect(enabledNormalItem).toBeDefined();
    await user.click(enabledNormalItem!);
    expect(await screen.findByText("Duplicate Work Claude")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Duplicate$/i }));
    await waitFor(() => {
      expect(duplicateSpy).toHaveBeenCalledWith("claude-2", { count: 1, model: null });
    });
    expect(await screen.findByText("Created 1 copy")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "More actions for default@example.com" }));
    const defaultItems = await screen.findAllByRole("menuitem", { name: /Duplicate/i });
    const defaultDupItem = defaultItems[defaultItems.length - 1];
    expect(defaultDupItem).not.toHaveAttribute("aria-disabled", "true");
    await user.click(defaultDupItem);

    expect(await screen.findByText("Duplicate default@example.com")).toBeInTheDocument();
    const countInput = screen.getByLabelText("How many copies?");
    await user.clear(countInput);
    await user.type(countInput, "2");
    await user.click(screen.getByRole("button", { name: /^Duplicate$/i }));

    await waitFor(() => {
      expect(duplicateSpy).toHaveBeenCalledWith("claude", { count: 2, model: null });
    });
    expect(await screen.findByText("Created 2 copies")).toBeInTheDocument();
    await waitFor(() => {
      expect(accountsSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
  });

  it("renders copy tag, hides Sign out, opens original sign-in, and uses copy delete text", async () => {
    const user = userEvent.setup();
    const originalNormal = {
      id: "claude-2",
      provider: "claude" as const,
      label: "Work Claude",
      system: false,
      model: null,
      createdAt: "2026-12-05T00:00:00.000Z",
      signedInHere: true,
      status: {
        state: "signed-in" as const,
        detail: "Signed in",
        email: "work@example.com",
        plan: "Pro",
        checkedAt: "2026-12-05T00:00:00.000Z",
        warning: null,
      },
      usage: { tasks: 0, total_tokens: 0 },
      sharesSignInWith: null,
    };
    const copyOfNormal = {
      id: "agy-2-copy-10",
      provider: "claude" as const,
      label: "Worker Copy 10",
      system: false,
      model: "claude-sonnet-4-5",
      createdAt: "2026-12-05T00:00:00.000Z",
      signedInHere: true,
      status: {
        state: "signed-in" as const,
        detail: "Signed in",
        email: "work@example.com",
        plan: "Pro",
        checkedAt: "2026-12-05T00:00:00.000Z",
        warning: null,
      },
      usage: { tasks: 0, total_tokens: 0 },
      sharesSignInWith: "claude-2",
    };
    const originalDefault = {
      id: "claude",
      provider: "claude" as const,
      label: "Default Claude Code sign-in",
      system: true,
      model: null,
      createdAt: null,
      signedInHere: false,
      status: {
        state: "signed-out" as const,
        detail: "Signed out",
        email: null,
        plan: null,
        checkedAt: "2026-12-05T00:00:00.000Z",
        warning: null,
      },
      usage: { tasks: 0, total_tokens: 0 },
      sharesSignInWith: null,
    };
    const copyOfDefault = {
      id: "claude-copy-1",
      provider: "claude" as const,
      label: "Default Copy 1",
      system: false,
      model: null,
      createdAt: "2026-12-05T00:00:00.000Z",
      signedInHere: false,
      status: {
        state: "signed-out" as const,
        detail: "Signed out",
        email: null,
        plan: null,
        checkedAt: "2026-12-05T00:00:00.000Z",
        warning: null,
      },
      usage: { tasks: 0, total_tokens: 0 },
      sharesSignInWith: "claude",
    };

    vi.spyOn(api, "accounts").mockResolvedValue({
      accounts: [originalDefault, copyOfDefault, originalNormal, copyOfNormal],
      providers: PROVIDERS,
    });
    const deleteSpy = vi.spyOn(api, "deleteAccount").mockResolvedValue({ deleted: "agy-2-copy-10" });

    render(
      <AntApp>
        <AccountsView isMobile={false} />
      </AntApp>,
    );

    expect(await screen.findByText("Shares sign-in with claude-2")).toBeInTheDocument();
    expect(screen.getByText("Shares sign-in with claude")).toBeInTheDocument();

    const copyCard = screen.getByText("Worker Copy 10").closest(".ant-card") as HTMLElement;
    expect(within(copyCard).queryByRole("button", { name: /Sign out/i })).not.toBeInTheDocument();

    const originalCard = screen.getByText("Work Claude").closest(".ant-card") as HTMLElement;
    expect(within(originalCard).getByRole("button", { name: /Sign out/i })).toBeInTheDocument();

    await user.click(within(copyCard).getByRole("button", { name: "More actions for Worker Copy 10" }));
    expect(screen.queryByRole("menuitem", { name: /Sign out/i })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("menuitem", { name: /Sign in again/i }));
    expect(await screen.findByText("Sign in to Work Claude (claude-2)")).toBeInTheDocument();
    await user.click(screen.getByText("Close"));

    const copyOfDefaultCard = screen.getByText("Default Copy 1").closest(".ant-card") as HTMLElement;
    await user.click(within(copyOfDefaultCard).getByRole("button", { name: /Sign in/i }));
    const confirmTitles = await screen.findAllByText("Sign in to your default Claude Code sign-in?");
    const confirmDialog = confirmTitles[0].closest(".ant-modal") as HTMLElement;
    await user.click(within(confirmDialog).getByRole("button", { name: /^Sign in$/i }));
    expect(await screen.findByText("Sign in to Default Claude Code sign-in (claude)")).toBeInTheDocument();
    await user.click(screen.getByText("Close"));

    await user.click(within(copyCard).getByRole("button", { name: "More actions for Worker Copy 10" }));
    await user.click(await screen.findByRole("menuitem", { name: /Delete account/i }));
    const deleteText = await screen.findByText("Only this copy is removed. The sign-in of claude-2 stays.");
    const deleteDialog = deleteText.closest(".ant-modal") as HTMLElement;
    await user.click(within(deleteDialog).getByRole("button", { name: /^Delete$/i }));
    await waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledWith("agy-2-copy-10");
    });
  });
});
