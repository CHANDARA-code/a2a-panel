import { describe, expect, it } from "vitest";
import type { Account, Approval, Session, Task } from "../api";
import { accountsOf, buildState, folderName, parseMessage } from "../pluginBridge";

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "a2a_1",
    role: "web-engineer",
    workspace: "/Users/secret-user/private/alpha-project",
    startedAt: "2026-12-30T10:00:00.000Z",
    finishedAt: "2026-12-30T10:05:00.000Z",
    updatedAt: "2026-12-30T10:05:00.000Z",
    durationMs: 300000,
    status: "completed",
    exitCode: "0",
    sizeBytes: 400,
    cancellable: false,
    cancelRequested: false,
    error: "SECRET_ERROR_STACK_TRACE",
    preset: "default",
    preferences: ["secret-pref"],
    promptPreview: "SECRET_PREVIEW_TEXT",
    prompt: "SECRET_PROMPT_BODY with sensitive instructions and token_abc123",
    account: "claude-1",
    provider: "claude",
    ...overrides,
  };
}

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    id: "sess_1",
    name: "Deploy review session",
    kind: "claude",
    account: "claude-1",
    workspace: "C:\\Users\\secret-win\\work\\beta-repo\\",
    host: "prod.internal",
    goal: "SECRET_SESSION_GOAL",
    autonomy: "ask",
    effort: "medium",
    model: "claude-sonnet",
    state: "working",
    estimated: false,
    message: "SECRET_SESSION_MESSAGE",
    lastAnswer: "SECRET_LAST_ANSWER",
    allowAgentInput: false,
    queued: 0,
    exitCode: null,
    cols: 120,
    rows: 40,
    createdAt: "2026-12-30T09:00:00.000Z",
    startedAt: "2026-12-30T09:00:01.000Z",
    updatedAt: "2026-12-30T10:00:00.000Z",
    stoppedAt: null,
    resumable: true,
    ...overrides,
  };
}

function makeApproval(overrides: Partial<Approval> = {}): Approval {
  return {
    id: "apr_1",
    kind: "start-task",
    state: "pending",
    risk: "high",
    title: "Run database migration on production cluster",
    facts: [{ label: "Token", value: "SECRET_APPROVAL_FACT" }],
    details: "SECRET_APPROVAL_DETAILS",
    source: "telegram",
    requestedBy: "SECRET_REQUESTER",
    createdAt: "2026-12-30T10:00:00.000Z",
    expiresAt: "2026-12-30T10:15:00.000Z",
    decidedBy: null,
    decidedAt: null,
    result: null,
    error: "SECRET_APPROVAL_ERROR",
    fingerprint: "SECRET_FINGERPRINT",
    ...overrides,
  };
}

describe("pluginBridge", () => {
  it("extracts only the last folder name for POSIX and Windows paths", () => {
    expect(folderName("/Users/alice/code/my-app")).toBe("my-app");
    expect(folderName("/Users/alice/code/my-app///")).toBe("my-app");
    expect(folderName("C:\\Users\\alice\\code\\win-app")).toBe("win-app");
    expect(folderName("C:\\Users\\alice\\code\\win-app\\")).toBe("win-app");
    expect(folderName("standalone")).toBe("standalone");
    expect(folderName("/")).toBe("");
    expect(folderName("C:\\")).toBe("");
    expect(folderName("")).toBe("");
    expect(folderName(null)).toBe("");
  });

  it("includes only lists requested in reads and never leaks paths, prompts, errors, or messages", () => {
    const emptyState = buildState(
      [],
      { tasks: [makeTask()], sessions: [makeSession()], approvals: [makeApproval()] },
      { theme: "dark", reducedMotion: true },
    );

    expect(emptyState).toEqual({
      a2a: 1,
      type: "state",
      theme: "dark",
      reducedMotion: true,
      data: {},
    });

    const titlesOnly = buildState(
      ["titles"],
      { tasks: [makeTask()], sessions: [makeSession()], approvals: [makeApproval()] },
      { theme: "light", reducedMotion: false },
    );
    expect(titlesOnly.data).toEqual({});

    const state = buildState(
      ["tasks", "sessions", "approvals"],
      { tasks: [makeTask()], sessions: [makeSession()], approvals: [makeApproval()] },
      { theme: "dark", reducedMotion: false },
    );

    const json = JSON.stringify(state);
    expect(json).not.toContain("/Users/secret-user");
    expect(json).not.toContain("secret-win");
    expect(json).not.toContain("SECRET_PROMPT_BODY");
    expect(json).not.toContain("SECRET_PREVIEW_TEXT");
    expect(json).not.toContain("SECRET_ERROR_STACK_TRACE");
    expect(json).not.toContain("SECRET_SESSION_GOAL");
    expect(json).not.toContain("SECRET_SESSION_MESSAGE");
    expect(json).not.toContain("SECRET_LAST_ANSWER");
    expect(json).not.toContain("SECRET_APPROVAL_FACT");
    expect(json).not.toContain("SECRET_APPROVAL_DETAILS");
    expect(json).not.toContain("SECRET_APPROVAL_ERROR");
    expect(json).not.toContain("SECRET_FINGERPRINT");
    expect(json).not.toContain("prod.internal");

    expect(Object.keys(state.data.tasks![0]).sort()).toEqual([
      "account",
      "finishedAt",
      "id",
      "project",
      "provider",
      "role",
      "startedAt",
      "status",
      "updatedAt",
    ]);
    expect(state.data.tasks![0].project).toBe("alpha-project");

    expect(Object.keys(state.data.sessions![0]).sort()).toEqual([
      "account",
      "createdAt",
      "id",
      "kind",
      "project",
      "state",
      "updatedAt",
    ]);
    expect(state.data.sessions![0].project).toBe("beta-repo");

    expect(Object.keys(state.data.approvals![0]).sort()).toEqual([
      "createdAt",
      "expiresAt",
      "id",
      "kind",
      "risk",
    ]);
  });

  it("caps tasks at the newest 100 and excludes stopped sessions and non-pending approvals", () => {
    const tasks = Array.from({ length: 120 }, (_, i) =>
      makeTask({
        id: `t_${i}`,
        startedAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
      }),
    );
    const sessions = [
      makeSession({ id: "s_open", state: "working" }),
      makeSession({ id: "s_blocked", state: "blocked" }),
      makeSession({ id: "s_stopped", state: "stopped" }),
    ];
    const approvals = [
      makeApproval({ id: "a_wait", state: "pending" }),
      makeApproval({ id: "a_done", state: "done" }),
      makeApproval({ id: "a_rej", state: "rejected" }),
    ];

    const state = buildState(
      ["tasks", "sessions", "approvals"],
      { tasks, sessions, approvals },
      { theme: "light", reducedMotion: false },
    );

    expect(state.data.tasks).toHaveLength(100);
    expect(state.data.tasks![0].id).toBe("t_119");
    expect(state.data.tasks![99].id).toBe("t_20");
    expect(state.data.sessions?.map((s) => s.id)).toEqual(["s_open", "s_blocked"]);
    expect(state.data.approvals?.map((a) => a.id)).toEqual(["a_wait"]);
  });

  it("adds titles truncated to 80 characters only when titles is in reads", () => {
    const longPrompt = "A".repeat(120);
    const longSessionName = "S".repeat(95);
    const longApprovalTitle = "P".repeat(110);

    const state = buildState(
      ["tasks", "sessions", "approvals", "titles"],
      {
        tasks: [makeTask({ prompt: longPrompt })],
        sessions: [makeSession({ name: longSessionName })],
        approvals: [makeApproval({ title: longApprovalTitle })],
      },
      { theme: "light", reducedMotion: false },
    );

    expect(state.data.tasks![0].title).toBe("A".repeat(80));
    expect(state.data.sessions![0].title).toBe("S".repeat(80));
    expect(state.data.approvals![0].title).toBe("P".repeat(80));
  });

  it("parses valid plugin messages and rejects invalid payloads", () => {
    expect(parseMessage({ a2a: 1, type: "ready", extra: "ignored" })).toEqual({ type: "ready" });
    expect(parseMessage({ a2a: 1, type: "open", what: "task", id: "a2a_42" })).toEqual({
      type: "open",
      what: "task",
      id: "a2a_42",
    });
    expect(parseMessage({ a2a: 1, type: "open", what: "session" })).toEqual({
      type: "open",
      what: "session",
    });
    expect(parseMessage({ a2a: 1, type: "open", what: "session", id: "sess_9" })).toEqual({
      type: "open",
      what: "session",
      id: "sess_9",
    });
    expect(parseMessage({ a2a: 1, type: "open", what: "approvals" })).toEqual({
      type: "open",
      what: "approvals",
    });

    expect(parseMessage(null)).toBeNull();
    expect(parseMessage("ready")).toBeNull();
    expect(parseMessage({ a2a: 2, type: "ready" })).toBeNull();
    expect(parseMessage({ a2a: 1, type: "unknown" })).toBeNull();
    expect(parseMessage({ a2a: 1, type: "open", what: "task" })).toBeNull();
    expect(parseMessage({ a2a: 1, type: "open", what: "task", id: "" })).toBeNull();
    expect(parseMessage({ a2a: 1, type: "open", what: "task", id: "x".repeat(200) })).toBeNull();
    expect(parseMessage({ a2a: 1, type: "open", what: "settings" })).toBeNull();
  });

  it("keeps accounts out until a plugin asks for them and never invents a list", () => {
    const sources = { tasks: [], sessions: [], approvals: [] };
    const options = { theme: "light", reducedMotion: false, services: ["openrouter"] } as const;
    const secret = { id: "or-1", provider: "claude", label: "  Work\n key  ", model: null, status: { state: "signed-out", detail: "SECRET" }, apiKey: { service: "openrouter", last4: "9999", baseUrl: "http://secret" } } as unknown as Account;

    expect(buildState(["tasks"], { ...sources, accounts: [secret] }, options).data).toEqual({ tasks: [] });
    expect(buildState(["accounts"], sources, options).data).toEqual({});
    expect(buildState(["accounts"], { ...sources, accounts: null }, options).data).toEqual({ accounts: null });
    expect(buildState(["accounts"], { ...sources, accounts: [secret] }, { theme: "light", reducedMotion: false }).data).toEqual({ accounts: [] });
    expect(buildState(["accounts"], { ...sources, accounts: [secret] }, options).data).toEqual({
      accounts: [{ id: "or-1", label: "Work key", service: "openrouter", provider: "claude", model: null, state: "signed-out" }],
    });
    expect(accountsOf([{ ...secret, label: "" }], ["openrouter"])[0].label).toBe("or-1");
  });

  it("accepts the account messages only with a usable id", () => {
    const open = (fields: Record<string, unknown>) => parseMessage({ a2a: 1, type: "open", ...fields });
    expect(open({ what: "accounts", id: { evil: true } })).toEqual({ type: "open", what: "accounts" });
    expect(open({ what: "connect", id: "openrouter" })).toEqual({ type: "open", what: "connect", id: "openrouter" });
    expect(open({ what: "new-task", id: "or-1" })).toEqual({ type: "open", what: "new-task", id: "or-1" });
    for (const what of ["connect", "new-task"]) {
      for (const id of [undefined, null, "", 5, {}, ["openrouter"], "x".repeat(129)]) expect(open({ what, id })).toBeNull();
    }
    expect(open({ what: "settings" })).toBeNull();
  });
});
