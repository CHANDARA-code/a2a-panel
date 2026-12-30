import type {
  AccountUsage,
  Approval,
  AuthSession,
  Options,
  RequestPayload,
  SessionScreenResponse,
  State,
  TaskDetail,
} from "../types";
import { MiniAppApiClient } from "./client";

export function generateClientId(): string {
  return crypto.randomUUID();
}

export interface MiniAppApi {
  signIn: (initData?: string) => Promise<AuthSession>;
  signOut: () => Promise<void>;
  fetchState: (after?: string, signal?: AbortSignal) => Promise<State | null>;
  fetchOptions: (signal?: AbortSignal) => Promise<Options>;
  fetchUsage: (signal?: AbortSignal) => Promise<AccountUsage[]>;
  fetchTaskDetail: (id: string, signal?: AbortSignal) => Promise<TaskDetail>;
  fetchSessionScreen: (id: string, signal?: AbortSignal) => Promise<SessionScreenResponse>;
  createRequest: (payload: RequestPayload, clientId?: string) => Promise<Approval>;
  decideApproval: (
    id: string,
    decision: "approve" | "reject",
    fingerprint: string,
  ) => Promise<Approval>;
  sendMessage: (text: string) => Promise<{ delivered: boolean }>;
  unlockTerminals: (code: string) => Promise<{ minutes: number }>;
  lockTerminals: () => Promise<void>;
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
        timeout: 40_000,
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

    async fetchTaskDetail(id: string, signal?: AbortSignal): Promise<TaskDetail> {
      const response = await client.request<{ task: TaskDetail }>({
        method: "GET",
        url: `/api/tasks/${encodeURIComponent(id)}`,
        retryMode: "get",
        signal,
      });
      return response.data.task;
    },

    async fetchSessionScreen(id: string, signal?: AbortSignal): Promise<SessionScreenResponse> {
      const response = await client.request<SessionScreenResponse>({
        method: "GET",
        url: `/api/sessions/${encodeURIComponent(id)}/screen`,
        retryMode: "get",
        signal,
      });
      return response.data;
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

    async sendMessage(text: string): Promise<{ delivered: boolean }> {
      const response = await client.request<{ delivered: boolean }>({
        method: "POST",
        url: "/api/messages",
        data: { text },
        retryMode: "none",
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
