import { App as AntApp } from "antd";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { Account } from "../api";
import { DuplicateAccountModal } from "../components/DuplicateAccountModal";

const SIGN_IN_ACCOUNT: Account = {
  id: "agy-2",
  provider: "agy",
  label: "Work Antigravity",
  system: false,
  model: "gemini-2.5-pro",
  createdAt: "2026-12-05T00:00:00.000Z",
  signedInHere: true,
  status: {
    state: "signed-in",
    detail: "Signed in",
    email: "dev@example.com",
    plan: "Pro",
    checkedAt: "2026-12-05T00:00:00.000Z",
    warning: null,
  },
  usage: { tasks: 2, total_tokens: 4000 },
  sharesSignInWith: null,
};

const API_KEY_ACCOUNT: Account = {
  id: "deepseek-1",
  provider: "claude",
  label: "DeepSeek",
  system: false,
  model: "deepseek-chat",
  createdAt: "2026-12-05T00:00:00.000Z",
  signedInHere: true,
  status: {
    state: "signed-in",
    detail: "Key ready",
    email: null,
    plan: null,
    checkedAt: "2026-12-05T00:00:00.000Z",
    warning: null,
  },
  usage: { tasks: 0, total_tokens: 0 },
  apiKey: {
    service: "deepseek",
    serviceName: "DeepSeek",
    baseUrl: "https://api.deepseek.com/anthropic",
    fastModel: null,
    last4: "1234",
  },
  sharesSignInWith: null,
};

describe("DuplicateAccountModal", () => {
  it("sends count and selected model and submits on Enter", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "accountModels").mockResolvedValue({
      account: "agy-2",
      provider: "agy",
      models: [
        { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
        { id: "gemini-2.5-flash", name: "Gemini 2.5 Flash" },
      ],
      source: "cli",
      fetchedAt: "2026-12-05T00:00:00.000Z",
      error: null,
    });
    const createdCopies: Account[] = [
      { ...SIGN_IN_ACCOUNT, id: "agy-2-copy-1", label: "Work Antigravity (copy 1)", model: "gemini-2.5-flash", sharesSignInWith: "agy-2" },
      { ...SIGN_IN_ACCOUNT, id: "agy-2-copy-2", label: "Work Antigravity (copy 2)", model: "gemini-2.5-flash", sharesSignInWith: "agy-2" },
      { ...SIGN_IN_ACCOUNT, id: "agy-2-copy-3", label: "Work Antigravity (copy 3)", model: "gemini-2.5-flash", sharesSignInWith: "agy-2" },
    ];
    const duplicateSpy = vi.spyOn(api, "duplicateAccount").mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(createdCopies), 150)));
    const onDuplicated = vi.fn();

    render(
      <AntApp>
        <DuplicateAccountModal account={SIGN_IN_ACCOUNT} onClose={vi.fn()} onDuplicated={onDuplicated} />
      </AntApp>,
    );

    expect(await screen.findByText("Duplicate Work Antigravity")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Copies use the same sign-in, so you do not sign in again. They also share its usage limit and token budget. Give each copy its own name, model or role in a team.",
      ),
    ).toBeInTheDocument();

    const countInput = screen.getByLabelText("How many copies?");
    expect(countInput).toHaveValue("1");
    await user.clear(countInput);
    await user.type(countInput, "3");

    const modelCombobox = screen.getByRole("combobox");
    fireEvent.mouseDown(modelCombobox);
    const flashOption = await screen.findByText("Gemini 2.5 Flash");
    await user.click(flashOption);

    await user.click(countInput);
    await user.keyboard("{Enter}{Enter}");

    await waitFor(() => {
      expect(duplicateSpy).toHaveBeenCalledWith("agy-2", {
        count: 3,
        model: "gemini-2.5-flash",
      });
    });
    await waitFor(() => expect(onDuplicated).toHaveBeenCalledWith(createdCopies));
    expect(duplicateSpy).toHaveBeenCalledTimes(1);
  });

  it("sends null model when left empty and resets fields and errors when reopened", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "accountModels").mockResolvedValue({
      account: "agy-2",
      provider: "agy",
      models: [{ id: "gemini-2.5-flash", name: "Gemini 2.5 Flash" }],
      source: "cli",
      fetchedAt: "2026-12-05T00:00:00.000Z",
      error: null,
    });
    const duplicateSpy = vi
      .spyOn(api, "duplicateAccount")
      .mockRejectedValueOnce(new Error("Maximum copies reached"))
      .mockResolvedValueOnce([{ ...SIGN_IN_ACCOUNT, id: "agy-2-copy-1", sharesSignInWith: "agy-2" }]);
    const onClose = vi.fn();
    const onDuplicated = vi.fn();

    const { rerender } = render(
      <AntApp>
        <DuplicateAccountModal account={SIGN_IN_ACCOUNT} onClose={onClose} onDuplicated={onDuplicated} />
      </AntApp>,
    );

    const countInput = await screen.findByLabelText("How many copies?");
    await user.clear(countInput);
    await user.type(countInput, "5");

    const modelCombobox = screen.getByRole("combobox");
    fireEvent.mouseDown(modelCombobox);
    await user.click(await screen.findByText("Gemini 2.5 Flash"));

    await user.click(screen.getByRole("button", { name: /^Duplicate$/i }));
    expect(await screen.findByText("Maximum copies reached")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(onDuplicated).not.toHaveBeenCalled();
    expect(screen.getByText("Duplicate Work Antigravity")).toBeInTheDocument();

    rerender(
      <AntApp>
        <DuplicateAccountModal account={null} onClose={onClose} onDuplicated={onDuplicated} />
      </AntApp>,
    );

    rerender(
      <AntApp>
        <DuplicateAccountModal account={SIGN_IN_ACCOUNT} onClose={onClose} onDuplicated={onDuplicated} />
      </AntApp>,
    );

    const reopenedCount = await screen.findByLabelText("How many copies?");
    expect(reopenedCount).toHaveValue("1");
    expect(screen.queryByText("Maximum copies reached")).not.toBeInTheDocument();
    expect(screen.getByText("Same as the original")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Duplicate$/i }));
    await waitFor(() => {
      expect(duplicateSpy).toHaveBeenLastCalledWith("agy-2", { count: 1, model: null });
    });
    expect(onDuplicated).toHaveBeenCalledTimes(1);
  });

  it("shows API key explanation text for API key accounts", async () => {
    vi.spyOn(api, "accountModels").mockResolvedValue({
      account: "deepseek-1",
      provider: "claude",
      models: [],
      source: "api",
      fetchedAt: "2026-12-05T00:00:00.000Z",
      error: null,
    });

    render(
      <AntApp>
        <DuplicateAccountModal account={API_KEY_ACCOUNT} onClose={vi.fn()} onDuplicated={vi.fn()} />
      </AntApp>,
    );

    expect(await screen.findByText("Duplicate DeepSeek")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Each copy gets its own copy of the API key. They share the usage limit of that key. If you change the key later, change it in every copy.",
      ),
    ).toBeInTheDocument();
  });
});
