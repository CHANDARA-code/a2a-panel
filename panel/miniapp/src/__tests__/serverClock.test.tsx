import { act, render, screen } from "@testing-library/react";
import { AxiosError, AxiosHeaders, type AxiosAdapter } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MiniAppApi } from "../api/calls";
import { MiniAppApiClient } from "../api/client";
import { ApprovalsScreen } from "../components/ApprovalsScreen";
import { serverNow, syncClock } from "../state/serverClock";
import type { Approval } from "../types";

const SERVER_MS = Date.parse("2026-12-30T11:00:00.000Z");
const MINUTE = 60_000;
const httpDate = (ms: number) => new Date(ms).toUTCString();

const card: Approval = {
  id: "ap-1",
  kind: "agent-question",
  state: "pending",
  risk: "normal",
  title: "Publish it?",
  facts: [],
  details: null,
  source: "agent",
  requestedBy: "Claude Code",
  createdAt: new Date(SERVER_MS).toISOString(),
  expiresAt: new Date(SERVER_MS + 10 * MINUTE).toISOString(),
  decidedBy: null,
  decidedAt: null,
  result: null,
  error: null,
  fingerprint: "fp",
};

const showCard = () =>
  render(<ApprovalsScreen onOpenSession={vi.fn()} approvals={[card]} api={{} as MiniAppApi} onApprovalUpdated={vi.fn()} onOpenTask={vi.fn()} onOpenRun={vi.fn()} />);

const clientAnswering = (status: number, date: string) => {
  const adapter: AxiosAdapter = async (config) => {
    const response = { status, statusText: "", headers: AxiosHeaders.from({ date }), config, data: {} };
    if (status >= 400) throw new AxiosError("failed", undefined, config, undefined, response);
    return response;
  };
  return new MiniAppApiClient({ adapter });
};

describe("a phone with a wrong clock", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.setSystemTime(SERVER_MS);
    syncClock(httpDate(SERVER_MS));
    vi.useRealTimers();
  });

  it.each([
    ["20 minutes ahead", 20 * MINUTE],
    ["2 minutes behind", -2 * MINUTE],
  ])("%s: the card shows the real time left and can be approved", (_name, error) => {
    vi.setSystemTime(SERVER_MS + error);
    syncClock(httpDate(SERVER_MS));
    showCard();
    expect(screen.getByText("10m 0s left")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
    act(() => vi.advanceTimersByTime(3000));
    expect(screen.getByText("9m 57s left")).toBeInTheDocument();
  });

  it("learns the time from every answer, also from a refusal", async () => {
    vi.setSystemTime(SERVER_MS + 5 * MINUTE);
    await clientAnswering(200, httpDate(SERVER_MS)).request({ url: "/api/state" });
    expect(serverNow()).toBe(SERVER_MS);
    await clientAnswering(400, httpDate(SERVER_MS + MINUTE)).request({ url: "/api/state" }).catch(() => {});
    expect(serverNow()).toBe(SERVER_MS + MINUTE);
  });

  it("ignores missing dates and differences below the precision of the header", () => {
    vi.setSystemTime(SERVER_MS);
    syncClock(httpDate(SERVER_MS));
    syncClock(undefined);
    syncClock("not a date");
    syncClock(httpDate(SERVER_MS - 2000));
    expect(serverNow()).toBe(SERVER_MS);
  });
});
