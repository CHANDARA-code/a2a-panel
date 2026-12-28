import { useState } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Task, TaskStatus } from "../api";
import { TaskList } from "../components/TaskList";

vi.mock("../events", () => ({
  useServerEvent: vi.fn(),
  useServerConnection: () => ({ connected: true, failed: false }),
}));

const task = (id: number, status: TaskStatus = "completed"): Task => ({
  id: `a2a_${id}`,
  role: `role-${id}`,
  workspace: "/work",
  startedAt: "2026-12-28T01:00:00.000Z",
  finishedAt: status === "running" ? null : "2026-12-28T01:01:00.000Z",
  updatedAt: "2026-12-28T01:01:00.000Z",
  durationMs: 60000,
  status,
  exitCode: "0",
  sizeBytes: 10,
  cancellable: status === "running",
  cancelRequested: false,
  error: null,
  promptPreview: `prompt ${id}`,
});

function setup(tasks: Task[], isMobile = false) {
  const onOpen = vi.fn();
  const onRemove = vi.fn();
  function Host() {
    const [current, setCurrent] = useState(tasks);
    const [only, setOnly] = useState("");
    return (
      <>
        <button onClick={() => setOnly("role-2")}>narrow</button>
        <TaskList
          tasks={current.filter((item) => item.role.startsWith(only))}
          loading={false}
          isMobile={isMobile}
          cancelling={new Set()}
          onOpen={onOpen}
          onCancel={vi.fn()}
          onRemove={async (ids) => {
            onRemove(ids);
            setCurrent((list) => list.filter((item) => !ids.includes(item.id)));
          }}
        />
      </>
    );
  }
  render(<Host />);
  const user = userEvent.setup();
  const box = (id: number) => screen.getByRole("checkbox", { name: new RegExp(`Select role-${id} task`) });
  const removeSelected = async () => {
    await user.click(screen.getByRole("button", { name: /Remove selected/ }));
    await user.click(within(await screen.findByRole("tooltip")).getByRole("button", { name: "Remove" }));
  };
  return { user, onOpen, onRemove, box, removeSelected };
}

describe("clearing task history", () => {
  for (const isMobile of [false, true]) {
    it(`removes only the ticked tasks after a confirmation (${isMobile ? "phone" : "desktop"})`, async () => {
      const { user, onOpen, onRemove, box, removeSelected } = setup([task(1), task(2, "failed"), task(3)], isMobile);
      expect(screen.getByRole("button", { name: /Remove selected/ })).toBeDisabled();
      await user.click(box(1));
      await user.click(box(2));
      await user.click(box(2));
      await user.click(box(3));
      expect(screen.getByText("2 of 3 selected")).toBeInTheDocument();
      expect(onOpen).not.toHaveBeenCalled();
      await user.click(screen.getByRole("button", { name: /Remove selected/ }));
      expect(await screen.findByText("Remove 2 tasks from the history?")).toBeInTheDocument();
      expect(onRemove).not.toHaveBeenCalled();
      await user.click(screen.getByRole("button", { name: "Keep" }));
      await removeSelected();
      expect(onRemove).toHaveBeenCalledExactlyOnceWith(["a2a_1", "a2a_3"]);
      await waitFor(() => expect(screen.getByText("Select all 1")).toBeInTheDocument());
    });
  }

  it("does not open a task when the click lands beside its checkbox", async () => {
    const { user, onOpen, box } = setup([task(1)]);
    await user.click(box(1).closest("td")!);
    expect(onOpen).not.toHaveBeenCalled();
    await user.click(screen.getByText("prompt 1"));
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("selects every page at once, but never a running task", async () => {
    const { user, onRemove, removeSelected, box } = setup([task(99, "running"), ...Array.from({ length: 24 }, (_, i) => task(i + 1))]);
    expect(box(99)).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: "Select all 24" }));
    await removeSelected();
    expect(onRemove.mock.calls[0][0]).toHaveLength(24);
    expect(onRemove.mock.calls[0][0]).not.toContain("a2a_99");
    await waitFor(() => expect(screen.queryByRole("button", { name: /Remove selected/ })).not.toBeInTheDocument());
  });

  it("leaves out ticked tasks that the filter now hides", async () => {
    const { user, onRemove, box, removeSelected } = setup([task(1), task(2)]);
    await user.click(box(1));
    await user.click(box(2));
    await user.click(screen.getByText("narrow"));
    expect(screen.getByText("1 of 1 selected")).toBeInTheDocument();
    await removeSelected();
    expect(onRemove).toHaveBeenCalledExactlyOnceWith(["a2a_2"]);
  });
});
