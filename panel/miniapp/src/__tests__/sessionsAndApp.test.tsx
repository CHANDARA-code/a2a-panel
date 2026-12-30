import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AxiosError, AxiosHeaders, type AxiosAdapter, type AxiosResponse } from "axios";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { createMiniAppApi, type MiniAppApi } from "../api/calls";
import { MiniAppApiClient } from "../api/client";
import { ApiError } from "../api/resilience";
import { SessionDetailScreen } from "../components/SessionDetailScreen";
import { SessionsScreen } from "../components/SessionsScreen";
import {
  applyTelegramTheme,
  initTelegramApp,
  setClosingConfirmation,
  subscribeBackButton,
  triggerHapticNotification,
} from "../telegram";
import type { Approval, Session, State } from "../types";

function makeResponse<T>(
  config: Parameters<AxiosAdapter>[0],
  status: number,
  data: T,
): AxiosResponse<T> {
  return {
    status,
    statusText: String(status),
    headers: AxiosHeaders.from({}),
    config,
    data,
  };
}

function makeMockApi(overrides: Partial<MiniAppApi> = {}): MiniAppApi {
  return {
    signIn: vi.fn(),
    signOut: vi.fn(),
    fetchState: vi.fn(),
    fetchOptions: vi.fn(),
    fetchUsage: vi.fn(),
    fetchTaskDetail: vi.fn(),
    fetchSessionScreen: vi.fn(),
    renameSession: vi.fn(),
    renameConversation: vi.fn(),
    fetchConversations: vi.fn().mockResolvedValue({ revision: "none", conversations: [] }),
    fetchConversation: vi.fn(),
    createRequest: vi.fn(),
    decideApproval: vi.fn(),
    sendMessage: vi.fn(),
    unlockTerminals: vi.fn(),
    lockTerminals: vi.fn(),
    ...overrides,
  };
}

const sampleSession: Session = {
  id: "sess-1",
  name: "main-shell",
  kind: "shell",
        autonomy: null,
        effort: null,
  host: "macbook",
  state: "idle",
  resumable: false,
  message: "Ready",
  folder: "shop",
};

const sampleApproval: Approval = {
  id: "apr-send",
  kind: "session-send",
  state: "pending",
  risk: "high",
  title: "Send to main-shell",
  facts: [{ label: "Session", value: "main-shell" }],
  details: "npm test",
  source: "mini-app",
  requestedBy: "Alice",
  createdAt: "2026-12-30T10:00:00.000Z",
  expiresAt: "2026-12-30T10:15:00.000Z",
  decidedBy: null,
  decidedAt: null,
  result: null,
  error: null,
  fingerprint: "fp-send",
};

describe("SessionsScreen and SessionDetailScreen", () => {
  it("shows settings explanation when terminals is off", () => {
    render(
      <SessionsScreen onOpenConversation={vi.fn()} onNewSession={vi.fn()}
        permissions={{ startWork: true, startWorkReason: null, terminals: "off" }}
        sessions={[]}
        api={makeMockApi()}
        onOpenSession={vi.fn()}
        onStateRefresh={vi.fn()}
      />,
    );
    expect(screen.getByText(/panel under Settings/i)).toBeInTheDocument();
  });

  it("handles locked terminals, wrong code error, and successful unlock", async () => {
    const unlockTerminals = vi
      .fn()
      .mockRejectedValueOnce(new ApiError({ message: "Wrong code.", code: "not-allowed", status: 403 }))
      .mockResolvedValueOnce({ minutes: 15 });
    const api = makeMockApi({ unlockTerminals });
    const onStateRefresh = vi.fn();

    render(
      <SessionsScreen onOpenConversation={vi.fn()} onNewSession={vi.fn()}
        permissions={{ startWork: true, startWorkReason: null, terminals: "locked" }}
        sessions={[]}
        api={api}
        onOpenSession={vi.fn()}
        onStateRefresh={onStateRefresh}
      />,
    );

    const input = screen.getByLabelText("6-digit code") as HTMLInputElement;
    expect(input.getAttribute("inputmode")).toBe("numeric");
    expect(input.getAttribute("autocomplete")).toBe("one-time-code");

    fireEvent.change(input, { target: { value: "12" } });
    fireEvent.submit(input.closest("form")!);
    expect(screen.getByText("Enter the 6 digits from your authenticator app.")).toBeInTheDocument();

    fireEvent.change(input, { target: { value: "111111" } });
    fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
    await waitFor(() => {
      expect(screen.getByText("Wrong code.")).toBeInTheDocument();
    });

    fireEvent.change(input, { target: { value: "654321" } });
    fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
    await waitFor(() => {
      expect(unlockTerminals).toHaveBeenLastCalledWith("654321");
      expect(onStateRefresh).toHaveBeenCalledTimes(1);
    });
  });

  it("loads the screen again when the session changes, and not when nothing changed", async () => {
    const fetchSessionScreen = vi.fn().mockResolvedValueOnce({ session: sampleSession, text: "$ waiting" }).mockResolvedValue({ session: sampleSession, text: "$ finished" });
    const props = {
      sessionId: "sess-1",
      permissions: { startWork: true, startWorkReason: null, terminals: "unlocked" as const },
      api: makeMockApi({ fetchSessionScreen }),
      onBack: vi.fn(),
      onApprovalCreated: vi.fn(),
      onStateRefresh: vi.fn(),
    };
    const view = render(<SessionDetailScreen {...props} summary={{ ...sampleSession, state: "working" }} />);
    await screen.findByText("$ waiting");
    view.rerender(<SessionDetailScreen {...props} permissions={{ ...props.permissions }} summary={{ ...sampleSession, state: "working" }} />);
    expect(fetchSessionScreen).toHaveBeenCalledTimes(1);
    view.rerender(<SessionDetailScreen {...props} summary={sampleSession} />);
    await screen.findByText("$ finished");
    expect(fetchSessionScreen).toHaveBeenCalledTimes(2);
  });

  it("lists unlocked sessions, supports Lock, views screen, refreshes, handles 423, and creates session-send request", async () => {
    const lockTerminals = vi.fn().mockResolvedValue(undefined);
    const onOpenSession = vi.fn();
    const onStateRefresh = vi.fn();
    const api = makeMockApi({ lockTerminals });

    render(
      <SessionsScreen onOpenConversation={vi.fn()} onNewSession={vi.fn()}
        permissions={{ startWork: true, startWorkReason: null, terminals: "unlocked" }}
        sessions={[sampleSession]}
        api={api}
        onOpenSession={onOpenSession}
        onStateRefresh={onStateRefresh}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /main-shell/ }));
    expect(onOpenSession).toHaveBeenCalledWith("sess-1");

    fireEvent.click(screen.getByRole("button", { name: "Lock" }));
    await waitFor(() => {
      expect(lockTerminals).toHaveBeenCalledTimes(1);
      expect(onStateRefresh).toHaveBeenCalledTimes(1);
    });

    const fetchSessionScreen = vi
      .fn()
      .mockResolvedValueOnce({ session: sampleSession, text: "$ echo hi\nhi" })
      .mockRejectedValueOnce(new ApiError({ message: "Locked", code: "locked", status: 423 }));
    const createRequest = vi.fn().mockResolvedValue(sampleApproval);
    const detailApi = makeMockApi({ fetchSessionScreen, createRequest });
    const onApprovalCreated = vi.fn();

    const detailRender = render(
      <SessionDetailScreen
        sessionId="sess-1"
        summary={sampleSession}
        permissions={{ startWork: true, startWorkReason: null, terminals: "unlocked" }}
        api={detailApi}
        onBack={vi.fn()}
        onApprovalCreated={onApprovalCreated}
        onStateRefresh={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/echo hi/)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText("Send to this session"), {
      target: { value: "npm test" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(createRequest).toHaveBeenCalledWith({
        kind: "session-send",
        params: { sessionId: "sess-1", text: "npm test" },
      });
      expect(onApprovalCreated).toHaveBeenCalledWith(sampleApproval);
    });

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => {
      expect(screen.getByText("Terminals are locked")).toBeInTheDocument();
    });
    detailRender.unmount();

    const unlockApi = makeMockApi({
      fetchSessionScreen: vi
        .fn()
        .mockRejectedValueOnce(new ApiError({ message: "Locked", code: "locked", status: 423 }))
        .mockResolvedValueOnce({ session: sampleSession, text: "$ unlocked" }),
      unlockTerminals: vi.fn().mockResolvedValueOnce({ minutes: 10 }),
      createRequest: vi
        .fn()
        .mockRejectedValueOnce(new ApiError({ message: "Locked", code: "locked", status: 423 })),
    });
    const onRefreshAfterUnlock = vi.fn();
    const unlockRender = render(
      <SessionDetailScreen
        sessionId="sess-1"
        summary={sampleSession}
        permissions={{ startWork: true, startWorkReason: null, terminals: "unlocked" }}
        api={unlockApi}
        onBack={vi.fn()}
        onApprovalCreated={vi.fn()}
        onStateRefresh={onRefreshAfterUnlock}
      />,
    );
    await waitFor(() => {
      expect(screen.getByLabelText("6-digit code")).toBeInTheDocument();
    });
    fireEvent.change(screen.getByLabelText("6-digit code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
    await waitFor(() => {
      expect(screen.getByText("$ unlocked")).toBeInTheDocument();
      expect(onRefreshAfterUnlock).toHaveBeenCalledTimes(1);
    });
    fireEvent.change(screen.getByLabelText("Send to this session"), { target: { value: "ls" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(unlockApi.createRequest).toHaveBeenCalledTimes(1);
    });
    unlockRender.unmount();

    const errApi = makeMockApi({
      fetchSessionScreen: vi
        .fn()
        .mockRejectedValueOnce(new ApiError({ message: "Screen failed", code: "busy", status: 503 })),
      createRequest: vi
        .fn()
        .mockRejectedValueOnce(new ApiError({ message: "Send failed", code: "busy", status: 503 })),
    });
    render(
      <SessionDetailScreen
        sessionId="sess-1"
        summary={sampleSession}
        permissions={{ startWork: true, startWorkReason: null, terminals: "unlocked" }}
        api={errApi}
        onBack={vi.fn()}
        onApprovalCreated={vi.fn()}
        onStateRefresh={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("Screen failed")).toBeInTheDocument();
    });
    const sendInputs = screen.getAllByLabelText("Send to this session");
    fireEvent.change(sendInputs[sendInputs.length - 1], { target: { value: "hi" } });
    const sendButtons = screen.getAllByRole("button", { name: "Send" });
    fireEvent.click(sendButtons[sendButtons.length - 1]);
    await waitFor(() => {
      expect(screen.getByText("Send failed")).toBeInTheDocument();
    });

    render(
      <SessionDetailScreen
        sessionId="sess-1"
        summary={sampleSession}
        permissions={{ startWork: true, startWorkReason: null, terminals: "off" }}
        api={makeMockApi()}
        onBack={vi.fn()}
        onApprovalCreated={vi.fn()}
        onStateRefresh={vi.fn()}
      />,
    );
    expect(screen.getByText(/panel under Settings/i)).toBeInTheDocument();

    const lockFailApi = makeMockApi({
      lockTerminals: vi
        .fn()
        .mockRejectedValueOnce(new ApiError({ message: "Lock failed", code: "busy", status: 503 })),
    });
    render(
      <SessionsScreen onOpenConversation={vi.fn()} onNewSession={vi.fn()}
        permissions={{ startWork: true, startWorkReason: null, terminals: "unlocked" }}
        sessions={[]}
        api={lockFailApi}
        onOpenSession={vi.fn()}
        onStateRefresh={vi.fn()}
      />,
    );
    expect(screen.getByText("No sessions yet. Start one, or continue a conversation from the list below.")).toBeInTheDocument();
    const lockBtns = screen.getAllByRole("button", { name: "Lock" });
    fireEvent.click(lockBtns[lockBtns.length - 1]);
    await waitFor(() => {
      expect(screen.getByText("Lock failed")).toBeInTheDocument();
    });
  });
});

describe("App integration and Telegram wrapper", () => {
  afterEach(() => {
    delete (window as { Telegram?: unknown }).Telegram;
    localStorage.clear();
    sessionStorage.clear();
  });

  it("shows outside-Telegram message and sends zero requests when initData is missing", () => {
    const adapter = vi.fn();
    const client = new MiniAppApiClient({ adapter });
    const api = createMiniAppApi(client);

    render(<App client={client} api={api} readInitData={() => ""} />);
    expect(screen.getByText("Open this page from your Telegram bot")).toBeInTheDocument();
    expect(adapter).not.toHaveBeenCalled();
  });

  it("signs in, keeps token in memory only, switches tabs, handles BackButton, and handles expired session", async () => {
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    const backClicks: (() => void)[] = [];
    const backShow = vi.fn();
    const backHide = vi.fn();
    const readySpy = vi.fn();
    const expandSpy = vi.fn();
    const headerSpy = vi.fn();
    const bgSpy = vi.fn();
    const closeConfirmOn = vi.fn();
    const closeConfirmOff = vi.fn();

    (window as { Telegram?: unknown }).Telegram = {
      WebApp: {
        initData: "signed-init-data",
        colorScheme: "dark",
        themeParams: {
          bg_color: "#111111",
          secondary_bg_color: "#222222",
          text_color: "#ffffff",
        },
        isVersionAtLeast: () => true,
        ready: readySpy,
        expand: expandSpy,
        setHeaderColor: headerSpy,
        setBackgroundColor: bgSpy,
        enableClosingConfirmation: closeConfirmOn,
        disableClosingConfirmation: closeConfirmOff,
        BackButton: {
          show: backShow,
          hide: backHide,
          onClick: (cb: () => void) => backClicks.push(cb),
          offClick: vi.fn(),
        },
        onEvent: vi.fn(),
        offEvent: vi.fn(),
      },
    };

    const initialState: State = {
      revision: "rev-1",
      usageStamp: "u-1",
      server: { version: "1.2.3", startedAt: "2026-12-30T09:00:00.000Z", running: 1, limit: 6 },
      permissions: { startWork: true, startWorkReason: null, terminals: "unlocked" },
      tasks: [
        {
          id: "t-1",
          role: "Engineer",
          account: "Work",
          provider: "claude",
          status: "running",
          startedAt: "2026-12-30T09:50:00.000Z",
          finishedAt: null,
          preview: "Building",
          cancellable: true,
          error: null,
        },
      ],
      runs: [
        {
          id: "run-1",
          teamName: "Core Team",
          goal: "Ship feature",
          status: "running",
          startedAt: "2026-12-30T09:40:00.000Z",
          finishedAt: null,
          error: null,
          tasks: [],
        },
      ],
      sessions: [sampleSession],
      approvals: [sampleApproval],
    };

    let stateCalls = 0;
    const adapter: AxiosAdapter = async (config) => {
      if (config.url === "/api/session") {
        return makeResponse(config, 201, {
          token: "mem-only-token",
          expiresAt: "2026-12-30T12:00:00.000Z",
          user: { id: 1, name: "Alice" },
        });
      }
      if (config.url?.startsWith("/api/state")) {
        stateCalls += 1;
        if (stateCalls === 1) {
          return makeResponse(config, 200, initialState);
        }
        return new Promise((_, reject) => {
          const signal = config.signal as AbortSignal | undefined;
          signal?.addEventListener("abort", () => {
            reject(new AxiosError("canceled", "ERR_CANCELED", config));
          });
        });
      }
      if (config.url === "/api/tasks/t-1") {
        return makeResponse(config, 200, {
          task: {
            ...initialState.tasks[0],
            prompt: "Run build",
            workspace: "/repo",
            log: "ok",
          },
        });
      }
      if (config.url === "/api/sessions/sess-1/screen") {
        return makeResponse(config, 200, {
          session: sampleSession,
          text: "$ ready",
        });
      }
      if (config.url === "/api/options") {
        return makeResponse(config, 200, {
          roles: [{ id: "eng", name: "Engineer" }],
          accounts: [],
          teams: [{ id: "tm1", name: "Core", workspace: "/repo" }],
          workspaces: [{ path: "/repo", name: "repo" }],
          modes: ["accept-edits", "plan"],
          efforts: ["low", "medium", "high"],
        });
      }
      if (config.url === "/api/requests") {
        return makeResponse(config, 201, {
          approval: { ...sampleApproval, id: "apr-created", title: "Created approval" },
        });
      }
      return makeResponse(config, 200, {});
    };

    const client = new MiniAppApiClient({ adapter, getInitData: () => "signed-init-data" });
    const api = createMiniAppApi(client);

    render(<App client={client} api={api} />);

    await waitFor(() => {
      expect(screen.getByText("1 of 6 running")).toBeInTheDocument();
    });
    expect(readySpy).toHaveBeenCalled();
    expect(expandSpy).toHaveBeenCalled();
    expect(headerSpy).toHaveBeenCalledWith("#222222");
    expect(bgSpy).toHaveBeenCalledWith("#111111");
    expect(screen.getByText("live")).toBeInTheDocument();
    expect(screen.getByLabelText("1 pending")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Engineer/ }));
    await waitFor(() => {
      expect(screen.getByText("Run build")).toBeInTheDocument();
    });
    expect(backShow).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => {
      expect(screen.getByText("1 of 6 running")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /Core Team/ }));
    await waitFor(() => {
      expect(screen.getByText("Ship feature")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    fireEvent.click(screen.getByRole("button", { name: /Approvals/ }));
    expect(screen.getByText("Send to main-shell")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Overview" }));
    expect(screen.getByText("1 of 6 running")).toBeInTheDocument();

    const page = document.documentElement;
    page.scrollTop = 400;
    fireEvent.click(screen.getByRole("button", { name: "Sessions" }));
    expect(screen.getByText("main-shell")).toBeInTheDocument();
    expect(page.scrollTop).toBe(0);

    page.scrollTop = 400;
    fireEvent.click(screen.getByRole("button", { name: /main-shell/ }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Refresh" })).toBeInTheDocument();
    });
    expect(page.scrollTop).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    fireEvent.click(screen.getByRole("button", { name: "New" }));
    await waitFor(() => {
      expect(screen.getByLabelText("Prompt")).toBeInTheDocument();
    });
    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "Verify build" } });
    page.scrollTop = 400;
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => {
      expect(screen.getByText("Created approval")).toBeInTheDocument();
    });
    expect(page.scrollTop).toBe(0);

    for (let i = 0; i < 5; i += 1) {
      client.breaker.recordFailure();
    }
    await waitFor(() => {
      expect(screen.getByText(/No connection to your computer/)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "Try now" }));
    await waitFor(() => {
      expect(screen.queryByText(/No connection to your computer/)).not.toBeInTheDocument();
    });

    expect(setItemSpy).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it("shows expired, denied, and retryable error screens on sign-in failure", async () => {
    const expiredAdapter: AxiosAdapter = async (config) => {
      throw new AxiosError(
        "401",
        "ERR_BAD_RESPONSE",
        config,
        undefined,
        makeResponse(config, 401, { error: "Expired", code: "session-expired" }),
      );
    };
    const c1 = new MiniAppApiClient({ adapter: expiredAdapter, getInitData: () => "old" });
    const { unmount } = render(<App client={c1} api={createMiniAppApi(c1)} readInitData={() => "old"} />);
    await waitFor(() => {
      expect(
        screen.getByText("This page was open for too long. Close it and open it again from the bot."),
      ).toBeInTheDocument();
    });
    unmount();

    const deniedAdapter: AxiosAdapter = async (config) => {
      throw new AxiosError(
        "403",
        "ERR_BAD_RESPONSE",
        config,
        undefined,
        makeResponse(config, 403, { error: "Only the owner can open this.", code: "not-allowed" }),
      );
    };
    const c2 = new MiniAppApiClient({ adapter: deniedAdapter, getInitData: () => "init" });
    const { unmount: unmount2 } = render(
      <App client={c2} api={createMiniAppApi(c2)} readInitData={() => "init"} />,
    );
    await waitFor(() => {
      expect(screen.getByText("Only the owner can open this.")).toBeInTheDocument();
    });
    unmount2();

    let netCalls = 0;
    const netAdapter: AxiosAdapter = async (config) => {
      netCalls += 1;
      throw new AxiosError("Network", "ERR_NETWORK", config);
    };
    const c3 = new MiniAppApiClient({ adapter: netAdapter, getInitData: () => "init" });
    render(<App client={c3} api={createMiniAppApi(c3)} readInitData={() => "init"} />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(netCalls).toBe(2);
    });
  });

  it("safely guards Telegram calls when WebApp is missing or version is old", () => {
    delete (window as { Telegram?: unknown }).Telegram;
    expect(() => initTelegramApp()()).not.toThrow();
    expect(() => applyTelegramTheme()).not.toThrow();
    expect(() => subscribeBackButton(true, vi.fn())()).not.toThrow();
    expect(() => triggerHapticNotification("success")).not.toThrow();
    expect(() => setClosingConfirmation(true)).not.toThrow();

    const setHeaderColor = vi.fn();
    const haptic = vi.fn();
    const enableClose = vi.fn();
    (window as { Telegram?: unknown }).Telegram = {
      WebApp: {
        isVersionAtLeast: () => false,
        setHeaderColor,
        enableClosingConfirmation: enableClose,
        HapticFeedback: {
          notificationOccurred: haptic,
          impactOccurred: vi.fn(),
          selectionChanged: vi.fn(),
        },
      },
    };

    applyTelegramTheme();
    triggerHapticNotification("warning");
    setClosingConfirmation(true);
    expect(setHeaderColor).not.toHaveBeenCalled();
    expect(haptic).not.toHaveBeenCalled();
    expect(enableClose).not.toHaveBeenCalled();

    const themeListeners: (() => void)[] = [];
    const hideSpy = vi.fn();
    (window as { Telegram?: unknown }).Telegram = {
      WebApp: {
        colorScheme: "light",
        themeParams: { bg_color: "#ffffff" },
        isVersionAtLeast: () => true,
        ready: vi.fn(),
        expand: vi.fn(),
        setHeaderColor: vi.fn(),
        setBackgroundColor: vi.fn(),
        BackButton: { show: vi.fn(), hide: hideSpy, onClick: vi.fn(), offClick: vi.fn() },
        onEvent: (ev: string, cb: () => void) => {
          if (ev === "themeChanged") themeListeners.push(cb);
        },
        offEvent: vi.fn(),
      },
    };
    const cleanup = initTelegramApp();
    themeListeners.forEach((fn) => fn());
    subscribeBackButton(false, vi.fn())();
    expect(hideSpy).toHaveBeenCalled();
    cleanup();
  });
});
