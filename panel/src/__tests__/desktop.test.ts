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

  it("falls back safely when Tauri invoke rejects or outside Tauri", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    try {
      delete window.__TAURI_INTERNALS__;
      await openExternalUrl("https://example.com/docs");
      expect(openSpy).toHaveBeenCalledWith("https://example.com/docs", "_blank", "noopener,noreferrer");

      const failingInvoke = vi.fn(async () => {
        throw new Error("bridge unavailable");
      });
      window.__TAURI_INTERNALS__ = {
        invoke: failingInvoke as <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>,
      };
      expect(await getDesktopInfo()).toBeNull();
      openSpy.mockClear();
      await openExternalUrl("https://example.com/fallback");
      expect(openSpy).toHaveBeenCalledWith("https://example.com/fallback", "_blank", "noopener,noreferrer");
    } finally {
      delete window.__TAURI_INTERNALS__;
      openSpy.mockRestore();
    }
  });
});
