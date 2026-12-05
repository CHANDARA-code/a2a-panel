export interface DesktopInfo {
  platform: string;
  arch: string;
  version: string;
  serverPort: number;
  managedServer: boolean;
}

interface TauriInternals {
  invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

export function isDesktopApp(): boolean {
  return typeof window !== "undefined" && typeof window.__TAURI_INTERNALS__?.invoke === "function";
}

export async function getDesktopInfo(): Promise<DesktopInfo | null> {
  if (!isDesktopApp()) return null;
  try {
    return await window.__TAURI_INTERNALS__!.invoke<DesktopInfo>("get_desktop_info");
  } catch {
    return null;
  }
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isDesktopApp()) {
    try {
      await window.__TAURI_INTERNALS__!.invoke("open_external_url", { url });
      return;
    } catch {}
  }
  window.open(url, "_blank", "noopener,noreferrer");
}
