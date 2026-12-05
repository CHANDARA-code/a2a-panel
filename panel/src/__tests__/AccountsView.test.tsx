import { App as AntApp } from "antd";
import { render, screen } from "@testing-library/react";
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
  });
});
