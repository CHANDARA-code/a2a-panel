import { App as AntApp } from "antd";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { Account } from "../api";
import { formatDateTime, formatShortDate } from "../format";
import { AccountsView } from "../components/AccountsView";
import { useServerEvent } from "../events";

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

describe("AccountsView sign-in ending, banner, and one-year tokens", () => {
  const DAY_MS = 86_400_000;
  const HOUR_MS = 3_600_000;
  const PROVIDERS = [
    { id: "agy" as const, name: "Antigravity", installed: true, bin: "agy", loginMethods: ["browser" as const], canLogout: false },
    { id: "claude" as const, name: "Claude Code", installed: true, bin: "claude", loginMethods: ["browser" as const], canLogout: true },
    { id: "codex" as const, name: "Codex", installed: true, bin: "codex", loginMethods: ["browser" as const], canLogout: true },
  ];

  const makeAccount = (overrides: Partial<Account> & { id: string }): Account => ({
    provider: "claude",
    label: overrides.id,
    system: false,
    model: null,
    createdAt: new Date(Date.now() - 30 * DAY_MS).toISOString(),
    signedInHere: true,
    status: {
      state: "signed-in",
      detail: "Signed in",
      email: `${overrides.id}@example.com`,
      plan: "Pro",
      checkedAt: new Date(Date.now() - HOUR_MS).toISOString(),
      warning: null,
    },
    usage: { tasks: 0, total_tokens: 0 },
    sharesSignInWith: null,
    ...overrides,
  });

  const findCard = async (name: string) => {
    const matches = await screen.findAllByText(name);
    const match = matches.find((node) => node.closest(".ant-card"));
    expect(match).toBeDefined();
    return match!.closest(".ant-card") as HTMLElement;
  };

  const getCard = (name: string) => {
    const matches = screen.getAllByText(name);
    const match = matches.find((node) => node.closest(".ant-card"));
    expect(match).toBeDefined();
    return match!.closest(".ant-card") as HTMLElement;
  };

  it("shows ending tags for plural, singular, and today with tooltip, end date text, year-token tag, copy tags, and handles missing fields", async () => {
    const user = userEvent.setup();
    const now = Date.now();
    const in5Days = new Date(now + 5 * DAY_MS + 2 * HOUR_MS).toISOString();
    const in1Day = new Date(now + 1 * DAY_MS + 2 * HOUR_MS).toISOString();
    const in6Hours = new Date(now + 6 * HOUR_MS).toISOString();
    const farFuture = new Date(now + 180 * DAY_MS).toISOString();

    const pluralAcc = makeAccount({
      id: "claude-plural",
      label: "Plural Claude",
      attention: "ending",
      status: {
        state: "signed-in",
        detail: "Signed in",
        email: "plural@example.com",
        plan: "Pro",
        checkedAt: new Date(now - HOUR_MS).toISOString(),
        warning: null,
        endsAt: in5Days,
      },
    });
    const singularAcc = makeAccount({
      id: "claude-singular",
      label: "Singular Claude",
      attention: "ending",
      status: {
        state: "signed-in",
        detail: "Signed in",
        email: "singular@example.com",
        plan: "Pro",
        checkedAt: new Date(now - HOUR_MS).toISOString(),
        warning: null,
        endsAt: in1Day,
      },
    });
    const todayAcc = makeAccount({
      id: "claude-today",
      label: "Today Claude",
      attention: "ending",
      status: {
        state: "signed-in",
        detail: "Signed in",
        email: "today@example.com",
        plan: "Pro",
        checkedAt: new Date(now - HOUR_MS).toISOString(),
        warning: null,
        endsAt: in6Hours,
      },
    });
    const longLivedYearTokenAcc = makeAccount({
      id: "claude-year",
      label: "Year Token Claude",
      attention: null,
      status: {
        state: "signed-in",
        detail: "Signed in",
        email: "year@example.com",
        plan: "Max",
        checkedAt: new Date(now - HOUR_MS).toISOString(),
        warning: null,
        endsAt: farFuture,
      },
      yearToken: {
        savedAt: new Date(now - DAY_MS).toISOString(),
        endsAt: farFuture,
        last4: "7890",
      },
    });
    const copyOfEndingAcc = makeAccount({
      id: "claude-plural-copy-1",
      label: "Ending Copy",
      sharesSignInWith: "claude-plural",
      attention: "ending",
      status: {
        state: "signed-in",
        detail: "Signed in",
        email: "plural@example.com",
        plan: "Pro",
        checkedAt: new Date(now - HOUR_MS).toISOString(),
        warning: null,
        endsAt: in5Days,
      },
    });
    const legacyAcc = makeAccount({
      id: "claude-legacy",
      label: "Legacy Server Claude",
    });

    vi.spyOn(api, "accounts").mockResolvedValue({
      accounts: [pluralAcc, singularAcc, todayAcc, longLivedYearTokenAcc, copyOfEndingAcc, legacyAcc],
      providers: PROVIDERS,
    });

    render(
      <AntApp>
        <AccountsView isMobile={false} />
      </AntApp>,
    );

    const pluralCard = await findCard("Plural Claude");
    const pluralTag = within(pluralCard).getByText("Ends in 5 days");
    expect(pluralTag).toBeInTheDocument();
    expect(within(pluralCard).queryByText(/Sign-in ends by/i)).not.toBeInTheDocument();

    await user.hover(pluralTag);
    expect(await screen.findByText(formatDateTime(in5Days))).toBeInTheDocument();

    const singularCard = getCard("Singular Claude");
    expect(within(singularCard).getByText("Ends in 1 day")).toBeInTheDocument();

    const todayCard = getCard("Today Claude");
    expect(within(todayCard).getByText("Ends today")).toBeInTheDocument();

    const yearCard = getCard("Year Token Claude");
    expect(within(yearCard).getByText(`Sign-in ends by ${formatShortDate(farFuture)}`)).toBeInTheDocument();
    expect(within(yearCard).getByText("One-year token · …7890")).toBeInTheDocument();
    expect(within(yearCard).queryByText(/Ends in|Ends today/i)).not.toBeInTheDocument();

    const copyCard = getCard("Ending Copy");
    expect(within(copyCard).getByText("Ends in 5 days")).toBeInTheDocument();
    expect(within(copyCard).queryByRole("button", { name: /Sign in again/i })).not.toBeInTheDocument();

    const legacyCard = getCard("Legacy Server Claude");
    expect(within(legacyCard).queryByText(/Ends in|Ends today|Sign-in ends by|One-year token/i)).not.toBeInTheDocument();
  });

  it("omits banner when only copies or no accounts need attention", async () => {
    const now = Date.now();
    const copyEnding = makeAccount({
      id: "claude-copy-ending",
      label: "Copy Ending",
      sharesSignInWith: "claude-main",
      attention: "ending",
      status: {
        state: "signed-in",
        detail: "Signed in",
        email: "main@example.com",
        plan: "Pro",
        checkedAt: new Date(now - HOUR_MS).toISOString(),
        warning: null,
        endsAt: new Date(now + 2 * DAY_MS).toISOString(),
      },
    });
    const healthyAcc = makeAccount({
      id: "claude-main",
      label: "Healthy Claude",
    });

    vi.spyOn(api, "accounts").mockResolvedValue({
      accounts: [healthyAcc, copyEnding],
      providers: PROVIDERS,
    });

    render(
      <AntApp>
        <AccountsView isMobile={false} />
      </AntApp>,
    );

    expect(await screen.findByText("Healthy Claude")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("renders top banner for ended and ending accounts, caps at 5 per group, skips copies, and links to the right modal", async () => {
    const user = userEvent.setup();
    const now = Date.now();
    const endedList = [
      makeAccount({
        id: "claude-end-1",
        label: "Ended Normal",
        attention: "ended",
        status: {
          state: "signed-out",
          detail: "Expired",
          email: null,
          plan: null,
          checkedAt: new Date(now - HOUR_MS).toISOString(),
          warning: null,
          endsAt: null,
        },
      }),
      makeAccount({
        id: "claude-end-2",
        label: "Ended Token",
        attention: "ended",
        status: {
          state: "signed-out",
          detail: "Expired",
          email: null,
          plan: null,
          checkedAt: new Date(now - HOUR_MS).toISOString(),
          warning: null,
          endsAt: null,
        },
        yearToken: {
          savedAt: new Date(now - 370 * DAY_MS).toISOString(),
          endsAt: new Date(now - DAY_MS).toISOString(),
          last4: "4321",
        },
      }),
      makeAccount({
        id: "claude-end-3",
        label: "Ended ApiKey",
        attention: "ended",
        status: {
          state: "signed-out",
          detail: "Key failed",
          email: null,
          plan: null,
          checkedAt: new Date(now - HOUR_MS).toISOString(),
          warning: null,
          endsAt: null,
        },
        apiKey: {
          service: "deepseek",
          serviceName: "DeepSeek",
          baseUrl: "https://api.deepseek.com/anthropic",
          fastModel: null,
          last4: "5678",
        },
      }),
      makeAccount({ id: "claude-end-4", label: "Ended Four", attention: "ended" }),
      makeAccount({ id: "claude-end-5", label: "Ended Five", attention: "ended" }),
      makeAccount({ id: "claude-end-6", label: "Ended Six", attention: "ended" }),
      makeAccount({ id: "claude-end-7", label: "Ended Seven", attention: "ended" }),
    ];

    const endingList = [
      makeAccount({
        id: "claude-soon-1",
        label: "Soon One",
        attention: "ending",
        status: {
          state: "signed-in",
          detail: "Signed in",
          email: "s1@example.com",
          plan: "Pro",
          checkedAt: new Date(now - HOUR_MS).toISOString(),
          warning: null,
          endsAt: new Date(now + 3 * DAY_MS).toISOString(),
        },
      }),
      makeAccount({
        id: "claude-soon-2",
        label: "Soon Two",
        attention: "ending",
        status: {
          state: "signed-in",
          detail: "Signed in",
          email: "s2@example.com",
          plan: "Pro",
          checkedAt: new Date(now - HOUR_MS).toISOString(),
          warning: null,
          endsAt: new Date(now + 4 * DAY_MS).toISOString(),
        },
      }),
      makeAccount({ id: "claude-soon-3", label: "Soon Three", attention: "ending" }),
      makeAccount({ id: "claude-soon-4", label: "Soon Four", attention: "ending" }),
      makeAccount({ id: "claude-soon-5", label: "Soon Five", attention: "ending" }),
      makeAccount({ id: "claude-soon-6", label: "Soon Six", attention: "ending" }),
    ];

    const endedCopy = makeAccount({
      id: "claude-end-1-copy-1",
      label: "Hidden Ended Copy",
      sharesSignInWith: "claude-end-1",
      attention: "ended",
    });

    vi.spyOn(api, "accounts").mockResolvedValue({
      accounts: [...endedList, ...endingList, endedCopy],
      providers: PROVIDERS,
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
        keyPage: null,
        docs: "https://api-docs.deepseek.com",
        models: { main: "deepseek-chat", fast: "deepseek-chat" },
        needsModel: true,
        checksKey: true,
      },
    ]);

    render(
      <AntApp>
        <AccountsView isMobile={false} />
      </AntApp>,
    );

    const alert = await screen.findByRole("alert");
    expect(alert.className).toContain("ant-alert-error");
    expect(within(alert).getByText(/Sign in again:/)).toBeInTheDocument();
    expect(within(alert).getByText(/Ending soon:/)).toBeInTheDocument();
    expect(within(alert).getByText(/and 2 more/)).toBeInTheDocument();
    expect(within(alert).getByText(/and 1 more/)).toBeInTheDocument();
    expect(within(alert).queryByRole("button", { name: /Ended Six/ })).not.toBeInTheDocument();
    expect(within(alert).queryByRole("button", { name: /Soon Six/ })).not.toBeInTheDocument();
    expect(within(alert).queryByRole("button", { name: /Hidden Ended Copy/ })).not.toBeInTheDocument();

    await user.click(within(alert).getByRole("button", { name: "Ended Normal (claude-end-1)" }));
    expect(await screen.findByText("Sign in to Ended Normal (claude-end-1)")).toBeInTheDocument();
    await user.click(screen.getByText("Close"));

    await user.click(within(alert).getByRole("button", { name: "Ended Token (claude-end-2)" }));
    expect(await screen.findByText("One-year token for Ended Token")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Cancel$/i }));

    await user.click(within(alert).getByRole("button", { name: "Ended ApiKey (claude-end-3)" }));
    expect(await screen.findByText("Edit connection for Ended ApiKey")).toBeInTheDocument();
  });

  it("shows warning banner when only ending accounts exist", async () => {
    const now = Date.now();
    vi.spyOn(api, "accounts").mockResolvedValue({
      accounts: [
        makeAccount({
          id: "claude-soon",
          label: "Ending Only",
          attention: "ending",
          status: {
            state: "signed-in",
            detail: "Signed in",
            email: "soon@example.com",
            plan: "Pro",
            checkedAt: new Date(now - HOUR_MS).toISOString(),
            warning: null,
            endsAt: new Date(now + 2 * DAY_MS).toISOString(),
          },
        }),
      ],
      providers: PROVIDERS,
    });

    render(
      <AntApp>
        <AccountsView isMobile={false} />
      </AntApp>,
    );

    const alert = await screen.findByRole("alert");
    expect(alert.className).toContain("ant-alert-warning");
    expect(within(alert).getByText(/Ending soon:/)).toBeInTheDocument();
    expect(within(alert).queryByText(/Sign in again:/)).not.toBeInTheDocument();
  });

  it("switches visible actions for ending and year-token accounts and scopes menu entries correctly", async () => {
    const user = userEvent.setup();
    const now = Date.now();
    const endingNormal = makeAccount({
      id: "claude-ending",
      label: "Ending Normal",
      attention: "ending",
      status: {
        state: "signed-in",
        detail: "Signed in",
        email: "ending@example.com",
        plan: "Pro",
        checkedAt: new Date(now - HOUR_MS).toISOString(),
        warning: null,
        endsAt: new Date(now + 3 * DAY_MS).toISOString(),
      },
    });
    const endingYearToken = makeAccount({
      id: "claude-token-ending",
      label: "Ending Token",
      attention: "ending",
      status: {
        state: "signed-in",
        detail: "Signed in",
        email: "te@example.com",
        plan: "Max",
        checkedAt: new Date(now - HOUR_MS).toISOString(),
        warning: null,
        endsAt: new Date(now + 2 * DAY_MS).toISOString(),
      },
      yearToken: {
        savedAt: new Date(now - 360 * DAY_MS).toISOString(),
        endsAt: new Date(now + 2 * DAY_MS).toISOString(),
        last4: "1111",
      },
    });
    const signedOutYearToken = makeAccount({
      id: "claude-token-out",
      label: "Signed Out Token",
      attention: "ended",
      status: {
        state: "signed-out",
        detail: "Expired",
        email: null,
        plan: null,
        checkedAt: new Date(now - HOUR_MS).toISOString(),
        warning: null,
      },
      yearToken: {
        savedAt: new Date(now - 370 * DAY_MS).toISOString(),
        endsAt: new Date(now - DAY_MS).toISOString(),
        last4: "2222",
      },
    });
    const healthyYearToken = makeAccount({
      id: "claude-token-ok",
      label: "Healthy Token",
      attention: null,
      status: {
        state: "signed-in",
        detail: "Signed in",
        email: "ok@example.com",
        plan: "Max",
        checkedAt: new Date(now - HOUR_MS).toISOString(),
        warning: null,
        endsAt: new Date(now + 200 * DAY_MS).toISOString(),
      },
      yearToken: {
        savedAt: new Date(now - DAY_MS).toISOString(),
        endsAt: new Date(now + 200 * DAY_MS).toISOString(),
        last4: "3333",
      },
    });
    const systemClaude = makeAccount({
      id: "claude",
      label: "Default Claude",
      system: true,
    });
    const apiKeyClaude = makeAccount({
      id: "deepseek-1",
      label: "DeepSeek Ending",
      attention: "ending",
      apiKey: {
        service: "deepseek",
        serviceName: "DeepSeek",
        baseUrl: "https://api.deepseek.com/anthropic",
        fastModel: null,
        last4: "9999",
      },
    });
    const copyClaude = makeAccount({
      id: "claude-ending-copy",
      label: "Copy Claude",
      sharesSignInWith: "claude-ending",
    });
    const codexAcc = makeAccount({
      id: "codex-2",
      provider: "codex",
      label: "Work Codex",
    });

    vi.spyOn(api, "accounts").mockResolvedValue({
      accounts: [
        endingNormal,
        endingYearToken,
        signedOutYearToken,
        healthyYearToken,
        systemClaude,
        apiKeyClaude,
        copyClaude,
        codexAcc,
      ],
      providers: PROVIDERS,
    });

    render(
      <AntApp>
        <AccountsView isMobile={false} />
      </AntApp>,
    );

    const getOpenMenu = async () => {
      let openMenu: HTMLElement | undefined;
      await waitFor(() => {
        const visible = Array.from(document.querySelectorAll(".ant-dropdown")).filter(
          (el) => !el.classList.contains("ant-dropdown-hidden"),
        );
        expect(visible.length).toBeGreaterThan(0);
        openMenu = visible[visible.length - 1] as HTMLElement;
      });
      return openMenu!;
    };

    const endingNormalCard = await findCard("Ending Normal");
    expect(within(endingNormalCard).getByRole("button", { name: /Sign in again/i })).toBeInTheDocument();
    expect(within(endingNormalCard).queryByRole("button", { name: /Sign out/i })).not.toBeInTheDocument();

    const endingNormalMore = within(endingNormalCard).getByRole("button", { name: "More actions for Ending Normal" });
    await user.click(endingNormalMore);
    const endingNormalMenu = await getOpenMenu();
    expect(within(endingNormalMenu).getByRole("menuitem", { name: /Sign out/i })).toBeInTheDocument();
    expect(within(endingNormalMenu).getByRole("menuitem", { name: /Use a one-year token…/i })).toBeInTheDocument();
    expect(within(endingNormalMenu).queryByRole("menuitem", { name: /Remove one-year token/i })).not.toBeInTheDocument();
    await user.click(endingNormalMore);

    const apiKeyCard = getCard("DeepSeek Ending");
    expect(within(apiKeyCard).getByRole("button", { name: /Change key/i })).toBeInTheDocument();
    expect(within(apiKeyCard).queryByRole("button", { name: /Sign in again/i })).not.toBeInTheDocument();
    const apiKeyMore = within(apiKeyCard).getByRole("button", { name: "More actions for DeepSeek Ending" });
    await user.click(apiKeyMore);
    const apiKeyMenu = await getOpenMenu();
    expect(within(apiKeyMenu).getByRole("menuitem", { name: /Change picture/i })).toBeInTheDocument();
    expect(within(apiKeyMenu).queryByRole("menuitem", { name: /one-year token/i })).not.toBeInTheDocument();
    await user.click(apiKeyMore);

    const endingTokenCard = getCard("Ending Token");
    const newTokenBtn = within(endingTokenCard).getByRole("button", { name: /New token/i });
    expect(newTokenBtn).toBeInTheDocument();
    expect(within(endingTokenCard).queryByRole("button", { name: /Sign out|Sign in again/i })).not.toBeInTheDocument();
    await user.click(newTokenBtn);
    expect(await screen.findByText("One-year token for Ending Token")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Cancel$/i }));

    const signedOutTokenCard = getCard("Signed Out Token");
    expect(within(signedOutTokenCard).getByRole("button", { name: /New token/i })).toBeInTheDocument();
    expect(within(signedOutTokenCard).queryByRole("button", { name: /Sign in/i })).not.toBeInTheDocument();

    const healthyTokenCard = getCard("Healthy Token");
    expect(within(healthyTokenCard).queryByRole("button", { name: /Sign out|Sign in|New token/i })).not.toBeInTheDocument();
    const healthyTokenMore = within(healthyTokenCard).getByRole("button", { name: "More actions for Healthy Token" });
    await user.click(healthyTokenMore);
    const healthyTokenMenu = await getOpenMenu();
    expect(within(healthyTokenMenu).getByRole("menuitem", { name: /Replace one-year token…/i })).toBeInTheDocument();
    expect(within(healthyTokenMenu).getByRole("menuitem", { name: /Remove one-year token/i })).toBeInTheDocument();
    expect(within(healthyTokenMenu).queryByRole("menuitem", { name: /Sign in again/i })).not.toBeInTheDocument();
    expect(within(healthyTokenMenu).queryByRole("menuitem", { name: /Sign out/i })).not.toBeInTheDocument();
    await user.click(healthyTokenMore);

    const systemCard = getCard("claude@example.com");
    const systemMore = within(systemCard).getByRole("button", { name: "More actions for claude@example.com" });
    await user.click(systemMore);
    const systemMenu = await getOpenMenu();
    expect(within(systemMenu).getByRole("menuitem", { name: /Change picture/i })).toBeInTheDocument();
    expect(within(systemMenu).queryByRole("menuitem", { name: /one-year token/i })).not.toBeInTheDocument();
    await user.click(systemMore);

    const copyCard = getCard("Copy Claude");
    const copyMore = within(copyCard).getByRole("button", { name: "More actions for Copy Claude" });
    await user.click(copyMore);
    const copyMenu = await getOpenMenu();
    expect(within(copyMenu).getByRole("menuitem", { name: /Change picture/i })).toBeInTheDocument();
    expect(within(copyMenu).queryByRole("menuitem", { name: /one-year token/i })).not.toBeInTheDocument();
    await user.click(copyMore);

    const codexCard = getCard("Work Codex");
    const codexMore = within(codexCard).getByRole("button", { name: "More actions for Work Codex" });
    await user.click(codexMore);
    const codexMenu = await getOpenMenu();
    expect(within(codexMenu).getByRole("menuitem", { name: /Change picture/i })).toBeInTheDocument();
    expect(within(codexMenu).queryByRole("menuitem", { name: /one-year token/i })).not.toBeInTheDocument();
  });

  it("removes one-year token after confirmation and refreshes accounts", async () => {
    const user = userEvent.setup();
    const now = Date.now();
    const tokenAcc = makeAccount({
      id: "claude-remove",
      label: "Token Claude",
      yearToken: {
        savedAt: new Date(now - DAY_MS).toISOString(),
        endsAt: new Date(now + 200 * DAY_MS).toISOString(),
        last4: "8888",
      },
    });
    const accountsSpy = vi.spyOn(api, "accounts").mockResolvedValue({
      accounts: [tokenAcc],
      providers: PROVIDERS,
    });
    const removeSpy = vi.spyOn(api, "removeYearToken").mockResolvedValue({
      ...tokenAcc,
      yearToken: null,
    });

    render(
      <AntApp>
        <AccountsView isMobile={false} />
      </AntApp>,
    );

    const card = await findCard("Token Claude");
    await user.click(within(card).getByRole("button", { name: "More actions for Token Claude" }));
    await user.click(await screen.findByRole("menuitem", { name: /Remove one-year token/i }));

    const confirmText = await screen.findByText(/normal sign-in/i);
    const confirmDialog = confirmText.closest(".ant-modal") as HTMLElement;
    await user.click(within(confirmDialog).getByRole("button", { name: /^Remove$/i }));

    await waitFor(() => {
      expect(removeSpy).toHaveBeenCalledWith("claude-remove");
    });
    await waitFor(() => {
      expect(accountsSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
  });

  it("opens YearTokenModal from menu, saves token, and refreshes accounts", async () => {
    const user = userEvent.setup();
    const acc = makeAccount({
      id: "claude-add-token",
      label: "Standard Claude",
    });
    const accountsSpy = vi.spyOn(api, "accounts").mockResolvedValue({
      accounts: [acc],
      providers: PROVIDERS,
    });
    const setSpy = vi.spyOn(api, "setYearToken").mockResolvedValue({
      ...acc,
      yearToken: {
        savedAt: new Date(Date.now()).toISOString(),
        endsAt: new Date(Date.now() + 365 * DAY_MS).toISOString(),
        last4: "6543",
      },
    });

    render(
      <AntApp>
        <AccountsView isMobile={false} />
      </AntApp>,
    );

    const card = await findCard("Standard Claude");
    await user.click(within(card).getByRole("button", { name: "More actions for Standard Claude" }));
    await user.click(await screen.findByRole("menuitem", { name: /Use a one-year token…/i }));

    expect(await screen.findByText("One-year token for Standard Claude")).toBeInTheDocument();
    const input = screen.getByLabelText("Paste the token");
    await user.type(input, "sk-ant-oat01-my-secret-6543");
    await user.click(screen.getByRole("button", { name: /Save$/i }));

    await waitFor(() => {
      expect(setSpy).toHaveBeenCalledWith("claude-add-token", "sk-ant-oat01-my-secret-6543");
    });
    await waitFor(() => {
      expect(accountsSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
  });

  it("shows current pressure wording, Limits out of date for outdated limits, and budget fallback", async () => {
    const now = Date.now();
    const later = new Date(now + 2 * HOUR_MS).toISOString();
    const earlier = new Date(now - 2 * HOUR_MS).toISOString();

    const okAcc = makeAccount({
      id: "claude-ok",
      label: "OK Claude",
      limits: {
        checkedAt: new Date(now - 60_000).toISOString(),
        status: "ok",
        detail: null,
        validUntil: later,
        windows: [
          { name: "five_hour", label: "5-hour", usedPercent: 30, resetsAt: later, validUntil: later },
        ],
      },
    });
    const closeAcc = makeAccount({
      id: "claude-close",
      label: "Close Claude",
      limits: {
        checkedAt: new Date(now - 60_000).toISOString(),
        status: "ok",
        detail: null,
        validUntil: later,
        windows: [
          { name: "five_hour", label: "5-hour", usedPercent: 72, resetsAt: later, validUntil: later },
        ],
      },
    });
    const almostOutAcc = makeAccount({
      id: "claude-high",
      label: "Almost Out Claude",
      limits: {
        checkedAt: new Date(now - 60_000).toISOString(),
        status: "ok",
        detail: null,
        validUntil: later,
        windows: [
          { name: "seven_day", label: "7-day", usedPercent: 92, resetsAt: later, validUntil: later },
        ],
      },
    });
    const outdatedAcc = makeAccount({
      id: "claude-old",
      label: "Outdated Claude",
      limits: {
        checkedAt: new Date(now - 10 * DAY_MS).toISOString(),
        status: "ok",
        detail: null,
        validUntil: earlier,
        windows: [
          { name: "five_hour", label: "5-hour", usedPercent: 95, resetsAt: earlier, validUntil: earlier },
        ],
      },
    });
    const outdatedWindowOnlyAcc = makeAccount({
      id: "claude-old-win",
      label: "Outdated Window Only",
      limits: {
        checkedAt: new Date(now - 10 * DAY_MS).toISOString(),
        status: "ok",
        detail: null,
        validUntil: later,
        windows: [
          { name: "five_hour", label: "5-hour", usedPercent: 80, resetsAt: earlier, validUntil: earlier },
        ],
      },
    });
    const budgetAcc = makeAccount({
      id: "claude-budget",
      label: "Budget Claude",
      limits: null,
      budget: { period: "day", tokens: 50_000, stop: false },
    });
    const usedBudgetAcc = makeAccount({
      id: "claude-used-budget",
      label: "Used Budget Claude",
      limits: okAcc.limits,
      budget: { period: "day", tokens: 50_000, stop: false },
      budgetUsed: { tokens: 47_000, percent: 94, periodStart: earlier },
    });

    vi.spyOn(api, "accounts").mockResolvedValue({
      accounts: [okAcc, closeAcc, almostOutAcc, outdatedAcc, outdatedWindowOnlyAcc, budgetAcc, usedBudgetAcc],
      providers: PROVIDERS,
    });

    render(
      <AntApp>
        <AccountsView isMobile={false} />
      </AntApp>,
    );

    const okCard = await findCard("OK Claude");
    expect(within(okCard).getByText("5-hour: 30% (OK)")).toBeInTheDocument();

    const closeCard = getCard("Close Claude");
    expect(within(closeCard).getByText("5-hour: 72% (Getting close)")).toBeInTheDocument();

    const almostOutCard = getCard("Almost Out Claude");
    expect(within(almostOutCard).getByText("7-day: 92% (Almost out)")).toBeInTheDocument();

    const outdatedCard = getCard("Outdated Claude");
    expect(within(outdatedCard).getByText("Limits out of date")).toBeInTheDocument();

    const outdatedWinCard = getCard("Outdated Window Only");
    expect(within(outdatedWinCard).getByText("Limits out of date")).toBeInTheDocument();

    const budgetCard = getCard("Budget Claude");
    expect(within(budgetCard).getByText("Budget: 50,000 / day")).toBeInTheDocument();
    expect(within(getCard("Used Budget Claude")).getByText("Day budget: 94% (Almost out)")).toBeInTheDocument();
  });
});

describe("AccountsView first checks", () => {
  it("finishes every first check and stops every spinner when the list changes meanwhile", async () => {
    const accounts = ["one", "two", "three", "four"].map((id) => ({
      id,
      provider: "claude",
      label: `Account ${id}`,
      system: false,
      model: null,
      createdAt: null,
      signedInHere: true,
      status: { state: "unknown", detail: "", email: null, plan: null, checkedAt: null, warning: null },
      usage: { tasks: 0, total_tokens: 0 },
    })) as Account[];
    const providers = [{ id: "claude", name: "Claude Code", installed: true, bin: "claude", loginMethods: [], canLogout: true }] as Awaited<ReturnType<typeof api.accounts>>["providers"];
    vi.spyOn(api, "accounts").mockImplementation(async () => ({ accounts: accounts.map((account) => ({ ...account })), providers }));
    let changed: (data: unknown) => void = () => {};
    vi.mocked(useServerEvent).mockImplementation((name, handler) => {
      if (name === "accounts") changed = handler as typeof changed;
    });
    const finish: (() => void)[] = [];
    const check = vi.spyOn(api, "checkAccount").mockImplementation((id) => new Promise((resolve) => {
      finish.push(() => resolve(accounts.find((account) => account.id === id)!));
    }));

    const { container, unmount } = render(
      <AntApp>
        <AccountsView isMobile={false} />
      </AntApp>,
    );
    await waitFor(() => expect(finish.length).toBeGreaterThan(0));
    for (let done = 0; done < accounts.length; done++) {
      await waitFor(() => expect(finish.length).toBeGreaterThan(done));
      await act(async () => {
        finish[done]();
        changed({});
      });
    }
    await waitFor(() => expect(container.querySelectorAll(".ant-btn-loading")).toHaveLength(0));
    expect(check.mock.calls.map(([id]) => id).sort()).toEqual(["four", "one", "three", "two"]);
    unmount();
    vi.mocked(useServerEvent).mockReset();
  });
});
