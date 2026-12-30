import type {
  AccountUsage,
  AgentTool,
  Approval,
  AuthSession,
  Conversation,
  ConversationListResponse,
  ConversationResponse,
  Options,
  RequestPayload,
  Session,
  SessionScreenResponse,
  State,
  TaskDetailResponse,
} from "../types";
import { MiniAppApiClient } from "./client";

const HOLD_TIMEOUT_MS = 40_000;

export function generateClientId(): string {
  return crypto.randomUUID();
}

export interface MiniAppApi {
  signIn: (initData?: string) => Promise<AuthSession>;
  signOut: () => Promise<void>;
  fetchState: (after?: string, signal?: AbortSignal) => Promise<State | null>;
  fetchOptions: (signal?: AbortSignal) => Promise<Options>;
  fetchUsage: (signal?: AbortSignal) => Promise<AccountUsage[]>;
  fetchTaskDetail: (id: string, after?: string, signal?: AbortSignal) => Promise<TaskDetailResponse | null>;
  fetchSessionScreen: (id: string, after?: string, signal?: AbortSignal) => Promise<SessionScreenResponse | null>;
  renameSession: (id: string, name: string) => Promise<Session>;
  renameConversation: (tool: AgentTool, id: string, name: string) => Promise<Conversation>;
  fetchConversations: (after?: string, signal?: AbortSignal) => Promise<ConversationListResponse | null>;
  fetchConversation: (
    tool: AgentTool,
    id: string,
    after?: string,
    signal?: AbortSignal,
  ) => Promise<ConversationResponse | null>;
  createRequest: (payload: RequestPayload, clientId?: string) => Promise<Approval>;
  decideApproval: (
    id: string,
    decision: "approve" | "reject",
    fingerprint: string,
  ) => Promise<Approval>;
  sendMessage: (text: string, clientId?: string) => Promise<{ delivered: boolean }>;
  unlockTerminals: (code: string) => Promise<{ minutes: number }>;
  lockTerminals: () => Promise<void>;
}

async function fetchWhenNew<T>(
  client: MiniAppApiClient,
  path: string,
  after?: string,
  signal?: AbortSignal,
): Promise<T | null> {
  const response = await client.request<T>({
    method: "GET",
    url: after === undefined ? path : `${path}?after=${encodeURIComponent(after)}`,
    timeout: HOLD_TIMEOUT_MS,
    bypassLimiter: true,
    skipBreaker: true,
    retryMode: "none",
    signal,
  });
  return response.status === 204 || !response.data ? null : response.data;
}

export function createMiniAppApi(client: MiniAppApiClient): MiniAppApi {
  return {
    signIn(initData?: string): Promise<AuthSession> {
      return client.signIn(initData);
    },

    async signOut(): Promise<void> {
      try {
        await client.request({
          method: "DELETE",
          url: "/api/session",
          retryMode: "none",
        });
      } finally {
        client.clearSession();
      }
    },

    async fetchState(after?: string, signal?: AbortSignal): Promise<State | null> {
      const mayWait = client.breaker.getSnapshot().status === "closed";
      const url = after && mayWait ? `/api/state?after=${encodeURIComponent(after)}` : "/api/state";
      const response = await client.request<State>({
        method: "GET",
        url,
        timeout: HOLD_TIMEOUT_MS,
        bypassLimiter: true,
        retryMode: "none",
        signal,
      });
      if (response.status === 204 || !response.data) {
        return null;
      }
      return response.data;
    },

    async fetchOptions(signal?: AbortSignal): Promise<Options> {
      const response = await client.request<Options>({
        method: "GET",
        url: "/api/options",
        retryMode: "get",
        signal,
      });
      return response.data;
    },

    async fetchUsage(signal?: AbortSignal): Promise<AccountUsage[]> {
      const response = await client.request<{ accounts: AccountUsage[] }>({
        method: "GET",
        url: "/api/usage",
        retryMode: "get",
        signal,
      });
      return response.data.accounts;
    },

    fetchTaskDetail(id: string, after?: string, signal?: AbortSignal) {
      return fetchWhenNew<TaskDetailResponse>(client, `/api/tasks/${encodeURIComponent(id)}`, after, signal);
    },

    fetchSessionScreen(id: string, after?: string, signal?: AbortSignal) {
      return fetchWhenNew<SessionScreenResponse>(client, `/api/sessions/${encodeURIComponent(id)}/screen`, after, signal);
    },

    async renameSession(id: string, name: string): Promise<Session> {
      const response = await client.request<{ session: Session }>({
        method: "PATCH",
        url: `/api/sessions/${encodeURIComponent(id)}`,
        data: { name },
        retryMode: "network-only",
      });
      return response.data.session;
    },

    fetchConversations(after?: string, signal?: AbortSignal) {
      return fetchWhenNew<ConversationListResponse>(client, "/api/conversations", after, signal);
    },

    fetchConversation(tool: AgentTool, id: string, after?: string, signal?: AbortSignal) {
      return fetchWhenNew<ConversationResponse>(
        client,
        `/api/conversations/${tool}/${encodeURIComponent(id)}`,
        after,
        signal,
      );
    },

    async renameConversation(tool: AgentTool, id: string, name: string): Promise<Conversation> {
      const response = await client.request<{ conversation: Conversation }>({
        method: "PATCH",
        url: `/api/conversations/${tool}/${encodeURIComponent(id)}`,
        data: { name },
        retryMode: "network-only",
      });
      return response.data.conversation;
    },

    async createRequest(payload: RequestPayload, clientId?: string): Promise<Approval> {
      const id = clientId ?? generateClientId();
      const response = await client.request<{ approval: Approval }>({
        method: "POST",
        url: "/api/requests",
        data: {
          clientId: id,
          kind: payload.kind,
          params: payload.params,
        },
        retryMode: "idempotent-post",
      });
      return response.data.approval;
    },

    async decideApproval(
      id: string,
      decision: "approve" | "reject",
      fingerprint: string,
    ): Promise<Approval> {
      const response = await client.request<{ approval: Approval }>({
        method: "POST",
        url: `/api/approvals/${encodeURIComponent(id)}/decision`,
        data: {
          decision,
          fingerprint,
        },
        retryMode: "network-only",
      });
      return response.data.approval;
    },

    async sendMessage(text: string, clientId?: string): Promise<{ delivered: boolean }> {
      const response = await client.request<{ delivered: boolean }>({
        method: "POST",
        url: "/api/messages",
        data: { text, clientId: clientId ?? generateClientId() },
        retryMode: "network-only",
      });
      return response.data;
    },

    async unlockTerminals(code: string): Promise<{ minutes: number }> {
      const response = await client.request<{ minutes: number }>({
        method: "POST",
        url: "/api/unlock",
        data: { code },
        retryMode: "none",
      });
      return response.data;
    },

    async lockTerminals(): Promise<void> {
      await client.request({
        method: "POST",
        url: "/api/lock",
        retryMode: "none",
      });
    },
  };
}
