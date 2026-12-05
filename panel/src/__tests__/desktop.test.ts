import { describe, expect, it, vi } from "vitest";
import { getDesktopInfo, isDesktopApp, openExternalUrl } from "../desktop";

describe("desktop bridge", () => {
  it("returns false and null outside Tauri", async () => {
    delete window.__TAURI_INTERNALS__;
    expect(isDesktopApp()).toBe(false);
    expect(await getDesktopInfo()).toBeNull();
  });

  it("detects Tauri runtime and invokes native commands safely", async () => {
    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === "get_desktop_info") {
        return { platform: "macos", arch: "aarch64", version: "0.5.2", serverPort: 5188, managedServer: true };
      }
      return undefined;
    });
    window.__TAURI_INTERNALS__ = {
      invoke: invoke as <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>,
    };

    expect(isDesktopApp()).toBe(true);
    const info = await getDesktopInfo();
    expect(info).toEqual({
      platform: "macos",
      arch: "aarch64",
      version: "0.5.2",
      serverPort: 5188,
      managedServer: true,
    });

    await openExternalUrl("https://github.com/Alishahryar1/free-claude-code");
    expect(invoke).toHaveBeenCalledWith("open_external_url", {
      url: "https://github.com/Alishahryar1/free-claude-code",
    });

    delete window.__TAURI_INTERNALS__;
  });
});
