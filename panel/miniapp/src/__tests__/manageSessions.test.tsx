import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MiniAppApi } from "../api/calls";
import { createMiniAppApi } from "../api/calls";
import { MiniAppApiClient } from "../api/client";
import { ApiError } from "../api/resilience";
import { ConversationDetailScreen } from "../components/ConversationDetailScreen";
import { NewSessionScreen } from "../components/NewSessionScreen";
import { SessionDetailScreen } from "../components/SessionDetailScreen";
import { SessionsScreen } from "../components/SessionsScreen";
import { KeptValues, KeptValuesContext } from "../state/keptValues";
import type { Approval, Conversation, Options, Permissions, Session } from "../types";

const unlocked: Permissions = { startWork: true, startWorkReason: null, terminals: "unlocked" };
const lockedError = () => new ApiError({ message: "Locked.", code: "locked", status: 423 });
const approval = { id: "ap_1", kind: "session-start", state: "pending" } as Approval;
const never = () => new Promise<never>(() => {});

const session = (more: Partial<Session> = {}): Session => ({
  id: "s_1",
  name: "shop",
  kind: "claude",
  host: null,
  state: "working",
  resumable: false,
  message: null,
  folder: "shop",
  autonomy: "ask",
  effort: null,
  ...more,
});

const talk = (more: Partial<Conversation> = {}): Conversation => ({
  tool: "claude",
  id: "11111111-2222-3333-4444-555555555555",
  account: "claude",
  title: "Fix the checkout",
  toolName: "Claude Code",
  folder: "/code/shop",
  folderName: "shop",
  updatedAt: new Date(Date.now() - 3 * 60_000).toISOString(),
  openIn: null,
  working: false,
  movable: false,
  autonomy: null,
  effort: null,
  ...more,
});

const options: Options = {
  roles: [],
  accounts: [
    { id: "claude-2", label: "Second", provider: "claude", ready: true },
    { id: "codex", label: "Codex main", provider: "codex", ready: true },
  ],
  teams: [],
  workspaces: [{ path: "/code/blog", name: "blog" }],
  modes: [],
  efforts: [],
};

afterEach(() => vi.useRealTimers());

describe("actions of a session", () => {
  const open = (item: Session, api: Partial<MiniAppApi> = {}) => {
    const spies = { onApprovalCreated: vi.fn(), onStateRefresh: vi.fn() };
    render(
      <SessionDetailScreen
        sessionId={item.id}
        summary={item}
        permissions={unlocked}
        api={{ fetchSessionScreen: vi.fn().mockResolvedValue({ revision: "1", session: item, text: "$" }), ...api } as MiniAppApi}
        onBack={vi.fn()}
        {...spies}
      />,
    );
    return spies;
  };
  const actions = () =>
    within(screen.getByRole("group", { name: "Actions for this session" }))
      .getAllByRole("button")
      .map((button) => button.textContent);

  it("offers what is possible in the state it is in", async () => {
    open(session());
    expect(actions()).toEqual(["Interrupt", "Stop", "Rename"]);
    expect(screen.getByLabelText("Send to this session")).toBeInTheDocument();
    await screen.findByText("$");
  });

  it("a stopped session can be started again or deleted, and takes no text", async () => {
    open(session({ state: "stopped", resumable: true }));
    expect(actions()).toEqual(["Start again", "Delete", "Rename"]);
    expect(screen.queryByLabelText("Send to this session")).not.toBeInTheDocument();
    await screen.findByText("$");
  });

  it.each([
    ["Interrupt", "session-interrupt", session()],
    ["Stop", "session-stop", session({ state: "idle" })],
    ["Start again", "session-resume", session({ state: "stopped", resumable: true })],
    ["Delete", "session-remove", session({ state: "stopped" })],
  ])("%s creates a request, and a double tap only one", async (label, kind, item) => {
    const createRequest = vi.fn().mockResolvedValue(approval);
    const { onApprovalCreated } = open(item, { createRequest });
    const button = screen.getByRole("button", { name: label });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(onApprovalCreated).toHaveBeenCalledTimes(1));
    expect(createRequest).toHaveBeenCalledTimes(1);
    expect(createRequest).toHaveBeenCalledWith({ kind, params: { sessionId: "s_1" } });
  });

  it("shows its mode and effort, and changes both with one request", async () => {
    const createRequest = vi.fn().mockRejectedValueOnce(new ApiError({ message: "It is busy.", code: "invalid", status: 409 })).mockResolvedValue(approval);
    const { onApprovalCreated } = open(session({ autonomy: "guarded", effort: "xhigh" }), { createRequest });
    const current = screen.getByRole("button", { name: /^Mode: Auto.*Effort: Extra high/ });
    expect(current).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    fireEvent.click(current);
    expect(screen.getByRole("radio", { name: /^Auto/ })).toBeChecked();
    expect(screen.queryByRole("button", { name: "Change it" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: /^Plan/ }));
    fireEvent.click(screen.getByRole("button", { name: "Change it" }));
    await screen.findByText("It is busy.");
    expect(createRequest).toHaveBeenLastCalledWith({ kind: "session-mode", params: { sessionId: "s_1", autonomy: "plan" } });
    fireEvent.change(screen.getByLabelText("Effort"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Change it" }));
    await waitFor(() => expect(onApprovalCreated).toHaveBeenCalledWith(approval));
    expect(createRequest).toHaveBeenLastCalledWith({ kind: "session-mode", params: { sessionId: "s_1", autonomy: "plan", effort: null } });
    expect(screen.getByRole("radio", { name: /^Auto/ })).toBeChecked();
  });

  it("shows the manual mode of Antigravity while it runs, and no mode for a terminal", async () => {
    open(session({ kind: "agy", autonomy: "ask" }));
    fireEvent.click(screen.getByRole("button", { name: /^Mode: Manual/ }));
    expect(screen.getByRole("radio", { name: /^Manual/ })).toBeChecked();
    await screen.findByText("$");
    cleanup();
    open(session({ kind: "shell", autonomy: null }));
    expect(screen.queryByRole("button", { name: /^Mode:/ })).not.toBeInTheDocument();
    await screen.findByText("$");
  });

  it("asks for the code when changing the mode finds the terminals locked", async () => {
    open(session(), { createRequest: vi.fn().mockRejectedValue(lockedError()) });
    fireEvent.click(screen.getByRole("button", { name: /^Mode: Manual/ }));
    fireEvent.click(screen.getByRole("radio", { name: /^Accept edits/ }));
    fireEvent.click(screen.getByRole("button", { name: "Change it" }));
    expect(await screen.findByLabelText(/6-digit|code/i)).toBeInTheDocument();
  });

  it("answers a menu with keys, as one request", async () => {
    const createRequest = vi.fn().mockRejectedValueOnce(new ApiError({ message: "Too late.", code: "invalid", status: 400 })).mockResolvedValue(approval);
    const { onApprovalCreated } = open(session({ state: "blocked" }), { createRequest });
    const press = screen.getByRole("button", { name: "Press these keys" });
    expect(press).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Up" }));
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    for (const name of ["Down", "Down", "Enter"]) fireEvent.click(screen.getByRole("button", { name }));
    expect(screen.getByText("Down, Down, Enter")).toBeInTheDocument();
    fireEvent.click(press);
    await screen.findByText("Too late.");
    fireEvent.click(press);
    await waitFor(() => expect(onApprovalCreated).toHaveBeenCalled());
    expect(createRequest).toHaveBeenLastCalledWith({ kind: "session-keys", params: { sessionId: "s_1", keys: ["down", "down", "enter"] } });
    expect(screen.queryByText("Down, Down, Enter")).not.toBeInTheDocument();
    for (let i = 0; i < 13; i++) fireEvent.click(screen.getByRole("button", { name: "Tab" }));
    expect(screen.getByText(Array(12).fill("Tab").join(", "))).toBeInTheDocument();
  });

  it("says that a session is gone, and offers nothing for it", async () => {
    const fetchSessionScreen = vi.fn().mockRejectedValue(new ApiError({ message: "This session does not exist anymore.", code: "invalid", status: 404 }));
    render(<SessionDetailScreen sessionId="s_9" summary={undefined} permissions={unlocked} api={{ fetchSessionScreen } as Partial<MiniAppApi> as MiniAppApi} onBack={vi.fn()} onApprovalCreated={vi.fn()} onStateRefresh={vi.fn()} />);
    expect(await screen.findByText("This session does not exist anymore.")).toBeInTheDocument();
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["Back"]);
  });

  it("offers keys only while a session waits for an answer", async () => {
    open(session());
    await screen.findByText("$");
    expect(screen.queryByRole("group", { name: "Keys" })).not.toBeInTheDocument();
  });

  it("renames without an approval, and shows why it did not work", async () => {
    const renameSession = vi.fn().mockRejectedValueOnce(new ApiError({ message: "No such session.", code: "invalid", status: 404 })).mockResolvedValue(session({ name: "web" }));
    const { onStateRefresh } = open(session(), { renameSession });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    fireEvent.change(screen.getByLabelText("New name"), { target: { value: "  web " } });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    await screen.findByText("No such session.");
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    await waitFor(() => expect(onStateRefresh).toHaveBeenCalled());
    expect(renameSession).toHaveBeenLastCalledWith("s_1", "web");
    expect(screen.queryByLabelText("New name")).not.toBeInTheDocument();
  });

  it.each(["createRequest", "renameSession"])("asks for the code when the terminals were locked in the meantime (%s)", async (call) => {
    open(session(), { [call]: vi.fn().mockRejectedValue(lockedError()) });
    if (call === "createRequest") fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    else {
      fireEvent.click(screen.getByRole("button", { name: "Rename" }));
      fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    }
    expect(await screen.findByLabelText(/6-digit|code/i)).toBeInTheDocument();
  });
});

describe("a new session", () => {
  const open = (api: Partial<MiniAppApi>, kept = new KeptValues()) => {
    const onApprovalCreated = vi.fn();
    const view = render(
      <KeptValuesContext.Provider value={kept}>
        <NewSessionScreen permissions={unlocked} api={{ fetchOptions: vi.fn().mockResolvedValue(options), ...api } as MiniAppApi} onBack={vi.fn()} onApprovalCreated={onApprovalCreated} onStateRefresh={vi.fn()} />
      </KeptValuesContext.Provider>,
    );
    return { ...view, onApprovalCreated, kept };
  };
  const choose = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

  it("starts an agent with folder, account, permissions and first message", async () => {
    const createRequest = vi.fn().mockResolvedValue(approval);
    const kept = new KeptValues();
    kept.write("conversations", [talk()]);
    const { onApprovalCreated } = open({ createRequest }, kept);
    await screen.findByRole("option", { name: "blog" });
    expect(screen.getByRole("option", { name: "shop" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Codex main" })).not.toBeInTheDocument();
    choose("Folder", "/code/shop");
    choose("Account", "claude-2");
    fireEvent.click(screen.getByRole("button", { name: /^Mode: Manual/ }));
    fireEvent.click(screen.getByRole("radio", { name: /^Everything without asking/ }));
    expect(screen.getByRole("button", { name: /^Mode: Everything without asking.*without a question/ })).toBeInTheDocument();
    choose("Effort", "xhigh");
    choose("Name (optional)", "checkout");
    choose("First message (optional)", "Fix the tests");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(onApprovalCreated).toHaveBeenCalledWith(approval));
    expect(createRequest).toHaveBeenCalledWith({
      kind: "session-start",
      params: { kind: "claude", workspace: "/code/shop", name: "checkout", prompt: "Fix the tests", autonomy: "auto", effort: "xhigh", account: "claude-2" },
    });
    expect(kept.hasUnsentText()).toBe(false);
  });

  it("offers the modes that a tool really has, and never sends another one", async () => {
    const createRequest = vi.fn().mockResolvedValue(approval);
    open({ createRequest });
    await screen.findByRole("option", { name: "blog" });
    fireEvent.click(screen.getByRole("button", { name: /^Mode: Manual/ }));
    const names = () => screen.getAllByRole("radio").map((radio) => radio.closest("label")?.querySelector(".mode-label")?.textContent);
    expect(names()).toEqual(["Manual", "Accept edits", "Plan", "Auto", "Everything without asking"]);
    fireEvent.click(screen.getByRole("radio", { name: /^Auto/ }));
    choose("Effort", "max");
    fireEvent.click(screen.getByRole("button", { name: "Codex" }));
    expect(names()).toEqual(["Work in this folder", "Read only", "Everything without asking"]);
    expect(within(screen.getByLabelText("Effort")).queryByRole("option", { name: "Max" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(createRequest).toHaveBeenLastCalledWith({ kind: "session-start", params: { kind: "codex", workspace: "/code/blog", autonomy: "ask" } }));
    fireEvent.click(screen.getByRole("button", { name: "Antigravity" }));
    expect(names()).toEqual(["Accept edits", "Plan", "Auto", "Everything without asking"]);
    expect(screen.getByRole("radio", { name: /^Auto/ })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
    expect(screen.queryByRole("button", { name: /^Mode:/ })).not.toBeInTheDocument();
  });

  it("starts a plain terminal in any folder for every other tool", async () => {
    const createRequest = vi.fn().mockRejectedValueOnce(new ApiError({ message: "This folder does not exist.", code: "invalid", status: 400 })).mockResolvedValue(approval);
    const { onApprovalCreated } = open({ createRequest });
    await screen.findByRole("option", { name: "blog" });
    fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
    expect(screen.queryByLabelText("Account")).not.toBeInTheDocument();
    choose("Folder", "other");
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    choose("Full path of the folder", "~/api");
    choose("First command (optional)", "aider");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByText("This folder does not exist.");
    expect(screen.getByLabelText("First command (optional)")).toHaveValue("aider");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(onApprovalCreated).toHaveBeenCalled());
    expect(createRequest).toHaveBeenLastCalledWith({ kind: "session-start", params: { kind: "shell", workspace: "~/api", prompt: "aider" } });
  });

  it("works without the list of choices, and asks for the code when locked", async () => {
    open({ fetchOptions: vi.fn().mockRejectedValue("odd"), createRequest: vi.fn().mockRejectedValue(lockedError()) });
    await screen.findByText("Could not load the choices.");
    choose("Full path of the folder", "/code");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByLabelText(/6-digit|code/i)).toBeInTheDocument();
  });
});

describe("conversations of this computer", () => {
  const list = (api: Partial<MiniAppApi>, kept = new KeptValues()) => {
    const spies = { onOpenConversation: vi.fn(), onNewSession: vi.fn() };
    const view = render(
      <KeptValuesContext.Provider value={kept}>
        <SessionsScreen permissions={unlocked} sessions={[session()]} api={api as MiniAppApi} onOpenSession={vi.fn()} onStateRefresh={vi.fn()} {...spies} />
      </KeptValuesContext.Provider>,
    );
    return { ...view, ...spies, kept };
  };

  it("are listed with where they are open, and stay visible on the next visit", async () => {
    const talks = [talk({ openIn: "VS Code", working: true }), talk({ id: "2", title: "Write docs", tool: "codex", toolName: "Codex" })];
    const first = list({ fetchConversations: vi.fn().mockResolvedValueOnce({ revision: "1", conversations: talks }).mockImplementation(never) });
    expect(screen.getByText("Looking for conversations...")).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: /Fix the checkout.*Working.*in VS Code/ }));
    expect(first.onOpenConversation).toHaveBeenCalledWith(talks[0]);
    expect(screen.getByRole("button", { name: /Write docs.*Codex.*3m ago/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    expect(first.onNewSession).toHaveBeenCalled();
    first.unmount();
    list({ fetchConversations: vi.fn().mockImplementation(never) }, first.kept);
    expect(screen.getByText("Write docs")).toBeInTheDocument();
  });

  it("say so when there are none, or when they cannot be read", async () => {
    const empty = list({ fetchConversations: vi.fn().mockResolvedValueOnce({ revision: "1", conversations: [] }).mockImplementation(never) });
    await screen.findByText("No conversations on this computer yet.");
    empty.unmount();
    const fetchConversations = vi.fn().mockRejectedValueOnce(new ApiError({ message: "Not possible.", code: "invalid", status: 400 })).mockResolvedValueOnce({ revision: "1", conversations: [talk()] }).mockImplementation(never);
    list({ fetchConversations });
    await screen.findByText("Not possible.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Fix the checkout");
  });

  const detail = (item: Conversation, api: Partial<MiniAppApi>, note: string | null = null, permissions = unlocked) => {
    const spies = { onApprovalCreated: vi.fn(), onStateRefresh: vi.fn() };
    render(
      <ConversationDetailScreen
        tool={item.tool}
        id={item.id}
        permissions={permissions}
        api={{ fetchConversation: vi.fn().mockResolvedValueOnce({ revision: "1", conversation: item, note, text: "You:\nHello" }).mockImplementation(never), ...api } as MiniAppApi}
        onBack={vi.fn()}
        {...spies}
      />,
    );
    return spies;
  };

  it("can be read and continued with the next message", async () => {
    const createRequest = vi.fn().mockResolvedValue(approval);
    const { onApprovalCreated } = detail(talk(), { createRequest }, "Only your messages.");
    expect(screen.getByText("Loading conversation...")).toBeInTheDocument();
    await screen.findByText(/Hello/);
    expect(screen.getByText("Only your messages.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Next message (optional)"), { target: { value: "Go on" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(onApprovalCreated).toHaveBeenCalled());
    expect(createRequest).toHaveBeenCalledWith({ kind: "session-continue", params: { tool: "claude", conversationId: talk().id, copy: false, autonomy: "ask", prompt: "Go on" } });
  });

  it("go on with the mode and effort they have, or with the ones you choose", async () => {
    const createRequest = vi.fn().mockResolvedValue(approval);
    detail(talk({ autonomy: "guarded", effort: "xhigh" }), { createRequest });
    fireEvent.click(await screen.findByRole("button", { name: /^Mode: Auto.*Effort: Extra high/ }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const asked = { tool: "claude", conversationId: talk().id, copy: false };
    await waitFor(() => expect(createRequest).toHaveBeenLastCalledWith({ kind: "session-continue", params: { ...asked, autonomy: "guarded", effort: "xhigh" } }));
    fireEvent.click(screen.getByRole("radio", { name: /^Plan/ }));
    fireEvent.change(screen.getByLabelText("Effort"), { target: { value: "" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(createRequest).toHaveBeenLastCalledWith({ kind: "session-continue", params: { ...asked, autonomy: "plan" } }));
  });

  it("are continued as a copy while another window has them open", async () => {
    detail(talk({ openIn: "VS Code", working: true }), { createRequest: vi.fn().mockRejectedValue("odd") });
    expect(await screen.findByText(/A copy knows everything up to now/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Continue a copy" }));
    await screen.findByText("Could not create the request.");
  });

  it("move here from the window that has them open, or are copied when you choose that", async () => {
    const createRequest = vi.fn().mockResolvedValue(approval);
    detail(talk({ openIn: "VS Code", movable: true }), { createRequest });
    await screen.findByRole("heading", { name: "Move it here" });
    expect(screen.getByText(/stop it here first and then write in the same tab/)).toBeInTheDocument();
    expect(screen.queryByText(/that step stops/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Move here and continue" }));
    await waitFor(() => expect(createRequest).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole("button", { name: "Leave it there and continue a copy" }));
    await waitFor(() => expect(createRequest).toHaveBeenCalledTimes(2));
    expect(createRequest.mock.calls.map(([{ params }]) => params.copy)).toEqual([false, true]);
  });

  it.each([
    [{ openIn: "a terminal", movable: true, working: true }, /that step stops.*claude --resume/],
    [{ openIn: "the Claude app" }, /A copy knows everything up to now/],
    [{ tool: "codex", toolName: "Codex" } as const, /close it there first/],
  ])("say how it goes on: %o", async (more, text) => {
    detail(talk(more), {});
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it("can be renamed and deleted, but not deleted while they are open", async () => {
    const renameConversation = vi.fn().mockResolvedValue(talk({ title: "Pay" }));
    const createRequest = vi.fn().mockResolvedValue(approval);
    const renamed = talk({ title: "Pay", openIn: "VS Code", movable: true });
    const fetchConversation = vi.fn((_tool, _id, after) => (after === undefined ? Promise.resolve({ revision: "1", conversation: renameConversation.mock.calls.length ? renamed : talk(), note: null, text: "a" }) : never()));
    detail(talk(), { renameConversation, createRequest, fetchConversation });
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(createRequest).toHaveBeenCalledWith({ kind: "conversation-remove", params: { tool: "claude", conversationId: talk().id } }));
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    fireEvent.change(screen.getByLabelText("New name"), { target: { value: "Pay" } });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    await screen.findByRole("heading", { name: "Pay" });
    expect(renameConversation).toHaveBeenCalledWith("claude", talk().id, "Pay");
    expect(screen.queryByLabelText("New name")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
    expect(screen.getByText("Close it in VS Code before you delete it.")).toBeInTheDocument();
  });

  it.each(["Delete", "Rename"])("ask for the code when the terminals were locked in the meantime (%s)", async (what) => {
    detail(talk(), { createRequest: vi.fn().mockRejectedValue(lockedError()), renameConversation: vi.fn().mockRejectedValue(lockedError()) });
    await screen.findByText(/Hello/);
    fireEvent.click(screen.getByRole("button", { name: what }));
    if (what === "Rename") fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    expect(await screen.findByLabelText(/6-digit|code/i)).toBeInTheDocument();
  });

  it("show why a request or a new name failed", async () => {
    detail(talk(), { createRequest: vi.fn().mockRejectedValue(new ApiError({ message: "It is open.", code: "invalid", status: 400 })), renameConversation: vi.fn().mockRejectedValue("odd") });
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await screen.findByText("It is open.");
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    await screen.findByText("Could not change the name.");
  });

  it("of Antigravity have no rename and delete", async () => {
    detail(talk({ tool: "agy" }), {});
    await screen.findByText(/only be renamed or deleted in Antigravity/);
    expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
  });

  it("need the code, and show an error with a way out", async () => {
    detail(talk(), {}, null, { ...unlocked, terminals: "locked" });
    expect(screen.getByLabelText(/6-digit|code/i)).toBeInTheDocument();
    expect(screen.queryByText(/Hello/)).not.toBeInTheDocument();
  });

  it("show an error with a way out", async () => {
    const fetchConversation = vi.fn().mockRejectedValueOnce(new ApiError({ message: "Gone.", code: "unknown", status: 404 })).mockResolvedValueOnce({ revision: "1", conversation: talk(), note: null, text: "" }).mockImplementation(never);
    detail(talk(), { fetchConversation });
    await screen.findByText("Gone.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Nothing to show yet.");
  });
});

it("uses the right addresses", async () => {
  const seen: string[] = [];
  const client = new MiniAppApiClient({
    adapter: async (config) => {
      seen.push(`${config.method?.toUpperCase()} ${config.url} ${config.data ?? ""}`.trim());
      return { data: { session: session(), revision: "1", conversations: [] }, status: 200, statusText: "", headers: {}, config };
    },
  });
  const api = createMiniAppApi(client);
  await act(async () => {
    await api.renameSession("s_1", "web");
    await api.fetchConversations("r1");
    await api.fetchConversation("agy", "abc-12345");
    await api.renameConversation("codex", "abc-12345", "docs");
  });
  expect(seen).toEqual(['PATCH /api/sessions/s_1 {"name":"web"}', "GET /api/conversations?after=r1", "GET /api/conversations/agy/abc-12345", 'PATCH /api/conversations/codex/abc-12345 {"name":"docs"}']);
});
