import { App as AntApp } from "antd";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { Account } from "../api";
import { YearTokenModal } from "../components/YearTokenModal";

const CLAUDE_ACCOUNT: Account = {
  id: "claude-2",
  provider: "claude",
  label: "Work Claude",
  system: false,
  model: null,
  createdAt: "2026-12-05T00:00:00.000Z",
  signedInHere: true,
  status: {
    state: "signed-in",
    detail: "Signed in",
    email: "work@example.com",
    plan: "Max",
    checkedAt: "2026-12-05T00:00:00.000Z",
    warning: null,
  },
  usage: { tasks: 1, total_tokens: 2000 },
  sharesSignInWith: null,
};

describe("YearTokenModal", () => {
  it("disables Save when empty or whitespace, sends trimmed token, never shows plain text, and notifies on success", async () => {
    const user = userEvent.setup();
    const secretToken = "sk-ant-oat01-supersecret9999";
    const savedAccount: Account = {
      ...CLAUDE_ACCOUNT,
      yearToken: {
        savedAt: new Date(Date.now()).toISOString(),
        endsAt: new Date(Date.now() + 365 * 86_400_000).toISOString(),
        last4: "9999",
      },
    };
    const setSpy = vi
      .spyOn(api, "setYearToken")
      .mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(savedAccount), 100)));
    const onClose = vi.fn();
    const onSaved = vi.fn();

    render(
      <AntApp>
        <YearTokenModal account={CLAUDE_ACCOUNT} onClose={onClose} onSaved={onSaved} />
      </AntApp>,
    );

    expect(await screen.findByText("One-year token for Work Claude")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Claude sign-ins have a fixed end date. A one-year token lasts longer and uses the same plan and limits.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Run this in a terminal and approve it in the browser with the account you want to use:/),
    ).toBeInTheDocument();
    expect(screen.getByText("claude setup-token")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Stored only on this computer, readable only by you. Remote Control and claude.ai connectors do not work with it.",
      ),
    ).toBeInTheDocument();

    const saveButton = screen.getByRole("button", { name: /^Save$/i });
    expect(saveButton).toBeDisabled();

    const input = screen.getByLabelText("Paste the token") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(input).toHaveAttribute("autocomplete", "off");
    expect(input).toHaveAttribute("placeholder", "sk-ant-oat01-…");

    await user.type(input, "   ");
    expect(saveButton).toBeDisabled();

    await user.clear(input);
    await user.type(input, `  ${secretToken}  `);
    expect(saveButton).toBeEnabled();
    expect(document.body.textContent).not.toContain(secretToken);

    await user.click(saveButton);
    await user.click(saveButton);

    await waitFor(() => {
      expect(setSpy).toHaveBeenCalledWith("claude-2", secretToken);
    });
    expect(setSpy).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(savedAccount));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("One-year token saved")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(secretToken);
  });

  it("shows server error, keeps input on failure, and clears state when closed", async () => {
    const user = userEvent.setup();
    const secretToken = "sk-ant-oat01-badtoken1234";
    vi.spyOn(api, "setYearToken").mockRejectedValueOnce(new Error("Token was rejected by Claude"));
    const onClose = vi.fn();
    const onSaved = vi.fn();

    const { rerender } = render(
      <AntApp>
        <YearTokenModal account={CLAUDE_ACCOUNT} onClose={onClose} onSaved={onSaved} />
      </AntApp>,
    );

    const input = (await screen.findByLabelText("Paste the token")) as HTMLInputElement;
    await user.type(input, secretToken);
    await user.click(screen.getByRole("button", { name: /^Save$/i }));

    expect(await screen.findByText("Token was rejected by Claude")).toBeInTheDocument();
    expect(input.value).toBe(secretToken);
    expect(onClose).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain(secretToken);

    rerender(
      <AntApp>
        <YearTokenModal account={null} onClose={onClose} onSaved={onSaved} />
      </AntApp>,
    );

    rerender(
      <AntApp>
        <YearTokenModal account={CLAUDE_ACCOUNT} onClose={onClose} onSaved={onSaved} />
      </AntApp>,
    );

    const reopenedInput = (await screen.findByLabelText("Paste the token")) as HTMLInputElement;
    expect(reopenedInput.value).toBe("");
    expect(screen.queryByText("Token was rejected by Claude")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Save$/i })).toBeDisabled();
  });
});
