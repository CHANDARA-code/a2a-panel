import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { ThemeProvider } from "../theme";

const listeners = vi.hoisted(() => new Map<string, (data: unknown) => void>());

vi.mock("../events", () => ({
  useServerEvent: (name: string, listener: (data: unknown) => void) => listeners.set(name, listener),
  useServerConnection: () => ({ connected: true, failed: false }),
}));

const task = (id: string) => ({
  id,
  role: `role-${id}`,
  workspace: "/work",
  startedAt: "2026-12-28T01:00:00.000Z",
  finishedAt: "2026-12-28T01:01:00.000Z",
  updatedAt: "2026-12-28T01:01:00.000Z",
  durationMs: 60000,
  status: "completed",
  exitCode: "0",
  sizeBytes: 10,
  cancellable: false,
  cancelRequested: false,
  error: null,
  promptPreview: `prompt ${id}`,
});

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("clearing task history from the Tasks page", () => {
  let history: ReturnType<typeof task>[];
  let sent: { ids: string[]; hasToken: boolean }[];
  let onDelete: (ids: string[]) => Response;

  beforeEach(() => {
    history = [task("a2a_1"), task("a2a_2"), task("a2a_3")];
    sent = [];
    onDelete = (ids) => {
      history = history.filter((item) => !ids.includes(item.id));
      return answer({ removed: ids, running: [], missing: [] });
    };
    vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
      if (path !== "/api/tasks") return answer({ error: "not part of this test" }, 404);
      if (init.method !== "DELETE") return answer({ tasks: history });
      const { ids } = JSON.parse(String(init.body));
      sent.push({ ids, hasToken: new Headers(init.headers).has("X-A2A-Token") });
      return onDelete(ids);
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  async function removeFirstTwo() {
    const user = userEvent.setup();
    render(
      <ThemeProvider>
        <App />
      </ThemeProvider>,
    );
    act(() => listeners.get("tasks")!({ tasks: history, full: true }));
    await user.click(screen.getByRole("checkbox", { name: /Select role-a2a_1 task/ }));
    await user.click(screen.getByRole("checkbox", { name: /Select role-a2a_2 task/ }));
    await user.click(screen.getByRole("button", { name: /Remove selected/ }));
    await user.click(within(await screen.findByRole("tooltip")).getByRole("button", { name: "Remove" }));
  }

  it("sends the ticked ids with the token, then shows the shorter list", async () => {
    await removeFirstTwo();
    expect(await screen.findByText("Removed 2 tasks")).toBeInTheDocument();
    expect(sent).toEqual([{ ids: ["a2a_1", "a2a_2"], hasToken: true }]);
    await waitFor(() => expect(screen.queryByText("prompt a2a_1")).not.toBeInTheDocument());
    expect(screen.getByText("prompt a2a_3")).toBeInTheDocument();
  });

  it("says when a task was kept because it is running again", async () => {
    onDelete = () => answer({ removed: ["a2a_1"], running: ["a2a_2"], missing: [] });
    await removeFirstTwo();
    expect(await screen.findByText("Removed 1 task. Kept 1 still running.")).toBeInTheDocument();
  });

  it("shows the server's reason when removing fails, and keeps the list", async () => {
    onDelete = () => answer({ error: "Could not remove every task: disk is read-only" }, 500);
    await removeFirstTwo();
    expect(await screen.findByText("Could not remove every task: disk is read-only")).toBeInTheDocument();
    expect(screen.getByText("prompt a2a_1")).toBeInTheDocument();
  });
});
