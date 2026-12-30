import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MiniAppApi } from "../api/calls";
import { ApiError } from "../api/resilience";
import { ApprovalsScreen } from "../components/ApprovalsScreen";
import { LiveText } from "../components/LiveText";
import { NewScreen } from "../components/NewScreen";
import { SessionDetailScreen } from "../components/SessionDetailScreen";
import { UsageScreen } from "../components/UsageScreen";
import { KeptValues, KeptValuesContext, useKept } from "../state/keptValues";
import { useWatched } from "../state/useWatched";
import type { Approval, Options, Session } from "../types";

const lost = () => new ApiError({ message: "Could not reach your computer.", code: "network-error", status: 0 });
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

const request = (id: string, more: Partial<Approval> = {}): Approval => ({
  id,
  kind: "agent-question",
  state: "pending",
  risk: "normal",
  title: `Question ${id}`,
  facts: [],
  details: null,
  source: "agent",
  requestedBy: "Claude",
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
  decidedBy: null,
  decidedAt: null,
  result: null,
  error: null,
  fingerprint: `fp-${id}`,
  ...more,
});

const offered = (roles: string[]): Options => ({
  roles: roles.map((id) => ({ id, name: id })),
  accounts: [],
  teams: [],
  workspaces: [{ path: "/shop", name: "shop" }],
  modes: [],
  efforts: [],
});

afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
});

describe("useWatched", () => {
  type Value = { revision: string; done: boolean };
  const never = (signal: AbortSignal) =>
    new Promise<null>((_, reject) => signal.addEventListener("abort", () => reject(lost())));

  const watch = (load: (after: string | undefined, signal: AbortSignal) => Promise<Value | null>) =>
    renderHook(() => useWatched<Value>({ load, keepWatching: ({ done }) => !done }));

  it("asks for the next version, waits between answers and stops when the work is done", async () => {
    vi.useFakeTimers();
    const load = vi
      .fn()
      .mockResolvedValueOnce({ revision: "a", done: false })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ revision: "b", done: true });
    const { result } = watch(load);
    expect(result.current.loading).toBe(true);
    await settle(900);
    expect(load).toHaveBeenCalledTimes(1);
    await settle(5000);
    expect(load.mock.calls.map(([after]) => after)).toEqual([undefined, "a", "a"]);
    expect(result.current).toMatchObject({ value: { revision: "b" }, loading: false, error: null });
  });

  it("keeps what it shows during a broken connection and marks automatic tries", async () => {
    vi.useFakeTimers();
    const load = vi
      .fn()
      .mockResolvedValueOnce({ revision: "a", done: false })
      .mockRejectedValueOnce(lost())
      .mockRejectedValueOnce(lost())
      .mockResolvedValue({ revision: "b", done: true });
    const { result } = watch(load);
    await settle(1100);
    expect(result.current).toMatchObject({ value: { revision: "a" }, error: null });
    await settle(10_000);
    expect(load.mock.calls.map(([after]) => after)).toEqual([undefined, "a", "", ""]);
    expect(result.current.value?.revision).toBe("b");
  });

  it("shows an error that will not go away and stops asking, until the person asks again", async () => {
    vi.useFakeTimers();
    const load = vi
      .fn()
      .mockRejectedValueOnce(new ApiError({ message: "Gone.", code: "unknown", status: 404 }))
      .mockRejectedValueOnce("odd")
      .mockResolvedValue({ revision: "a", done: true });
    const { result } = watch(load);
    await settle(20_000);
    expect(load).toHaveBeenCalledTimes(1);
    expect(result.current.error?.message).toBe("Gone.");
    act(() => result.current.reload());
    await settle(20_000);
    expect(result.current.error?.message).toBe("Could not load this.");
    act(() => result.current.reload());
    await settle();
    expect(load.mock.calls.map(([after]) => after)).toEqual([undefined, undefined, undefined]);
    expect(result.current).toMatchObject({ value: { revision: "a" }, error: null });
  });

  it("rests while the page is hidden and tries at once when the phone is online again", async () => {
    vi.useFakeTimers();
    const load = vi.fn().mockRejectedValue(lost());
    const { result } = watch(load);
    await settle();
    expect(result.current.error?.message).toBe("Could not reach your computer.");
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await settle(60_000);
    expect(load).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    load.mockImplementation((_after: string | undefined, signal: AbortSignal) => never(signal));
    act(() => void window.dispatchEvent(new Event("online")));
    await settle();
    expect(load).toHaveBeenCalledTimes(3);
    await settle(60_000);
    expect(load).toHaveBeenCalledTimes(3);
  });
});

describe("text that is not sent yet", () => {
  const New = ({ kept, api }: { kept: KeptValues; api: Partial<MiniAppApi> }) => (
    <KeptValuesContext.Provider value={kept}>
      <NewScreen
        permissions={{ startWork: true, startWorkReason: null, terminals: "off" }}
        api={api as MiniAppApi}
        onApprovalCreated={vi.fn()}
      />
    </KeptValuesContext.Provider>
  );

  it("comes back with the choices, asks before closing, and is gone after sending", async () => {
    const kept = new KeptValues();
    const api = {
      fetchOptions: vi.fn().mockResolvedValueOnce(offered(["writer", "tester"])).mockResolvedValue(offered(["writer"])),
      createRequest: vi.fn().mockResolvedValue(request("x")),
    };
    const first = render(<New kept={kept} api={api} />);
    expect(screen.getAllByText("Loading...")).toHaveLength(2);
    expect(screen.getByLabelText("Role")).toBeDisabled();
    await waitFor(() => expect(screen.getByLabelText("Role")).toBeEnabled());
    fireEvent.change(screen.getByLabelText("Role"), { target: { value: "tester" } });
    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "Test it" } });
    expect(kept.hasUnsentText()).toBe(true);
    first.unmount();

    render(<New kept={kept} api={api} />);
    expect(screen.getByLabelText("Prompt")).toHaveValue("Test it");
    expect(screen.getByLabelText("Role")).toHaveValue("tester");
    expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("Role")).toHaveValue("writer"));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(kept.hasUnsentText()).toBe(false));
    expect(screen.getByLabelText("Prompt")).toHaveValue("");
  });

  it("can be typed before the choices arrive, and survives when they do not", async () => {
    const api = { fetchOptions: vi.fn().mockRejectedValueOnce(lost()).mockResolvedValue(offered(["writer"])) };
    render(<New kept={new KeptValues()} api={api} />);
    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "Early" } });
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled());
    expect(screen.getByLabelText("Prompt")).toHaveValue("Early");
    expect(screen.getByLabelText("Role")).toHaveValue("writer");
    expect(screen.queryByText("Could not reach your computer.")).not.toBeInTheDocument();
  });

  it("keeps one id for a message until it is delivered", async () => {
    const sendMessage = vi.fn().mockRejectedValueOnce(lost()).mockResolvedValue({ delivered: true });
    render(<New kept={new KeptValues()} api={{ fetchOptions: vi.fn().mockResolvedValue(offered(["writer"])), sendMessage }} />);
    const send = () => fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Same" } });
    send();
    await screen.findByText("Could not reach your computer.");
    send();
    await screen.findByText("Message sent to your team leader.");
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Same" } });
    send();
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(3));
    const ids = sendMessage.mock.calls.map(([, id]) => id);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[2]).not.toBe(ids[1]);
  });

  it("belongs to its own terminal session", async () => {
    const kept = new KeptValues();
    const session = (id: string): Session => ({ id, name: id, kind: "shell", autonomy: null, effort: null, host: null, state: "idle", resumable: true, message: null, folder: null });
    const open = (id: string) =>
      render(
        <KeptValuesContext.Provider value={kept}>
          <SessionDetailScreen
            sessionId={id}
            summary={session(id)}
            permissions={{ startWork: true, startWorkReason: null, terminals: "unlocked" }}
            api={{ fetchSessionScreen: vi.fn().mockResolvedValue({ revision: "1", session: session(id), text: "$" }) } as Partial<MiniAppApi> as MiniAppApi}
            onBack={vi.fn()}
            onApprovalCreated={vi.fn()}
            onStateRefresh={vi.fn()}
          />
        </KeptValuesContext.Provider>,
      );
    const field = () => screen.findByLabelText("Send to this session");
    const one = open("one");
    fireEvent.change(await field(), { target: { value: "npm test" } });
    one.unmount();
    const two = open("two");
    expect(await field()).toHaveValue("");
    two.unmount();
    open("one");
    expect(await field()).toHaveValue("npm test");
  });

  it("works without a store too", () => {
    const { result } = renderHook(() => useKept("count", 1));
    act(() => result.current[1]((count) => count + 1));
    expect(result.current[0]).toBe(2);
  });
});

it("Usage shows the known numbers while it loads new ones", async () => {
  const kept = new KeptValues();
  const today = { tasks: 0, total_tokens: 0 };
  const account = { id: "a", label: "Main", provider: "claude", sharesSignInWith: null, today, last7d: today, limits: null, budget: null, budgetUsed: null };
  const usage = (api: Partial<MiniAppApi>) => (
    <KeptValuesContext.Provider value={kept}>
      <UsageScreen api={api as MiniAppApi} usageStamp="1" />
    </KeptValuesContext.Provider>
  );
  const first = render(usage({ fetchUsage: vi.fn().mockResolvedValue([account]) }));
  expect(screen.getByText("Loading usage...")).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText("Loading usage...")).not.toBeInTheDocument());
  first.unmount();
  render(usage({ fetchUsage: vi.fn().mockReturnValue(new Promise(() => {})) }));
  expect(screen.queryByText("Loading usage...")).not.toBeInTheDocument();
});

describe("requests on the Approvals page", () => {
  const page = (approvals: Approval[], api: Partial<MiniAppApi>) => (
    <ApprovalsScreen onOpenSession={vi.fn()} approvals={approvals} api={api as MiniAppApi} onApprovalUpdated={vi.fn()} onOpenTask={vi.fn()} onOpenRun={vi.fn()} />
  );
  const button = (name: string, id: string) =>
    [...screen.getByRole("article", { name: `Question ${id}` }).querySelectorAll("button")].find((item) => item.textContent === name)!;

  it.each(["Approve", "Reject"])("a card that just appeared does not take a tap on %s", async (name) => {
    vi.useFakeTimers();
    const old = request("old");
    const fresh = request("new");
    const decideApproval = vi.fn().mockResolvedValue({ ...fresh, state: "done" });
    const view = render(page([old], { decideApproval }));
    view.rerender(page([fresh, old], { decideApproval }));
    fireEvent.click(button(name, "new"));
    expect(within(screen.getByRole("article", { name: "Question new" })).getByText(/just moved. Check this request and tap again/)).toBeInTheDocument();
    await settle(500);
    fireEvent.click(button(name, "new"));
    expect(decideApproval).not.toHaveBeenCalled();
    fireEvent.click(button(name, "old"));
    expect(decideApproval).toHaveBeenCalledTimes(1);
    await settle(200);
    vi.setSystemTime(Date.now() + 700);
    fireEvent.click(button(name, "new"));
    expect(decideApproval).toHaveBeenLastCalledWith("new", name.toLowerCase(), "fp-new");
    expect(screen.queryByText(/just moved/)).not.toBeInTheDocument();
  });

  it("the history starts with the newest decision", () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 11, 30, 10, minute)).toISOString();
    render(page([
      request("newer", { state: "rejected", createdAt: at(5), decidedAt: at(6) }),
      request("older", { state: "done", createdAt: at(1), decidedAt: at(9) }),
      request("gone", { state: "expired", createdAt: at(7) }),
    ], {}));
    expect(screen.getAllByText(/^Question /).map((item) => item.textContent)).toEqual(["Question older", "Question gone", "Question newer"]);
  });

  it("says what became of a request that was decided somewhere else, and follows it to the end", async () => {
    const item = request("a");
    const conflict = (state: Approval["state"]) =>
      new ApiError({ message: "Decided.", code: "already-decided", status: 409, approval: { ...item, state } });
    const decideApproval = vi.fn().mockRejectedValueOnce(conflict("executing")).mockRejectedValueOnce(conflict("expired"));
    const view = render(page([item], { decideApproval }));
    fireEvent.click(button("Approve", "a"));
    await screen.findByText("Approved: Question a");
    view.rerender(page([{ ...item, state: "failed", error: "No free place." }], { decideApproval }));
    expect(screen.getByText("Approved, but it failed: Question a")).toBeInTheDocument();

    view.unmount();
    render(page([item], { decideApproval }));
    fireEvent.click(button("Approve", "a"));
    await screen.findByText("Already decided. Expired: Question a");
  });
});

it("LiveText follows the end, but not while the person reads further up", () => {
  const view = render(<LiveText label="Log" text="one" />);
  const box = screen.getByLabelText("Log");
  Object.defineProperties(box, { scrollHeight: { configurable: true, value: 1000 }, clientHeight: { configurable: true, value: 200 } });
  view.rerender(<LiveText label="Log" text="one two" />);
  expect(box.scrollTop).toBe(1000);
  box.scrollTop = 100;
  fireEvent.scroll(box);
  view.rerender(<LiveText label="Log" text="one two three" />);
  expect(box.scrollTop).toBe(100);
  box.scrollTop = 790;
  fireEvent.scroll(box);
  view.rerender(<LiveText label="Log" text="one two three four" />);
  expect(box.scrollTop).toBe(1000);
});
