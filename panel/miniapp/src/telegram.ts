export interface TelegramThemeParams {
  bg_color?: string;
  secondary_bg_color?: string;
  section_bg_color?: string;
  text_color?: string;
  hint_color?: string;
  link_color?: string;
  button_color?: string;
  button_text_color?: string;
  destructive_text_color?: string;
  section_separator_color?: string;
  header_bg_color?: string;
}

export interface TelegramBackButton {
  isVisible?: boolean;
  show: () => void;
  hide: () => void;
  onClick: (cb: () => void) => void;
  offClick: (cb: () => void) => void;
}

export interface TelegramHapticFeedback {
  impactOccurred: (style: "light" | "medium" | "heavy" | "rigid" | "soft") => void;
  notificationOccurred: (type: "error" | "success" | "warning") => void;
  selectionChanged: () => void;
}

export interface TelegramWebApp {
  initData?: string;
  version?: string;
  colorScheme?: "light" | "dark";
  themeParams?: TelegramThemeParams;
  isExpanded?: boolean;
  BackButton?: TelegramBackButton;
  HapticFeedback?: TelegramHapticFeedback;
  isVersionAtLeast?: (version: string) => boolean;
  ready?: () => void;
  expand?: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  enableClosingConfirmation?: () => void;
  disableClosingConfirmation?: () => void;
  showConfirm?: (message: string, callback?: (confirmed: boolean) => void) => void;
  onEvent?: (eventType: string, callback: () => void) => void;
  offEvent?: (eventType: string, callback: () => void) => void;
}

interface TelegramWindow extends Window {
  Telegram?: {
    WebApp?: TelegramWebApp;
  };
}

const THEME_VAR_MAP: [keyof TelegramThemeParams, string][] = [
  ["bg_color", "--tg-theme-bg-color"],
  ["secondary_bg_color", "--tg-theme-secondary-bg-color"],
  ["section_bg_color", "--tg-theme-section-bg-color"],
  ["text_color", "--tg-theme-text-color"],
  ["hint_color", "--tg-theme-hint-color"],
  ["link_color", "--tg-theme-link-color"],
  ["button_color", "--tg-theme-button-color"],
  ["button_text_color", "--tg-theme-button-text-color"],
  ["destructive_text_color", "--tg-theme-destructive-text-color"],
  ["section_separator_color", "--tg-theme-section-separator-color"],
];

export function getWebApp(): TelegramWebApp | null {
  if (typeof window === "undefined") return null;
  const tg = (window as TelegramWindow).Telegram;
  return tg?.WebApp ?? null;
}

export function getInitData(): string {
  const wa = getWebApp();
  return typeof wa?.initData === "string" ? wa.initData.trim() : "";
}

export function supportsVersion(version: string): boolean {
  const wa = getWebApp();
  if (!wa || typeof wa.isVersionAtLeast !== "function") return false;
  try {
    return wa.isVersionAtLeast(version);
  } catch {
    return false;
  }
}

export function applyTelegramTheme(): void {
  if (typeof document === "undefined") return;
  const wa = getWebApp();
  if (!wa) return;
  const root = document.documentElement;
  if (wa.colorScheme === "dark" || wa.colorScheme === "light") {
    root.dataset.colorScheme = wa.colorScheme;
  }
  const params = wa.themeParams;
  if (params) {
    for (const [key, cssVar] of THEME_VAR_MAP) {
      const value = params[key];
      if (typeof value === "string" && value.length > 0) {
        root.style.setProperty(cssVar, value);
      }
    }
  }
  if (supportsVersion("6.1")) {
    try {
      const headerColor = params?.secondary_bg_color ?? params?.bg_color;
      if (headerColor && typeof wa.setHeaderColor === "function") {
        wa.setHeaderColor(headerColor);
      }
      if (params?.bg_color && typeof wa.setBackgroundColor === "function") {
        wa.setBackgroundColor(params.bg_color);
      }
    } catch {
      return;
    }
  }
}

export function initTelegramApp(): () => void {
  const wa = getWebApp();
  if (!wa) return () => {};
  try {
    wa.ready?.();
    wa.expand?.();
  } catch {
    return () => {};
  }
  applyTelegramTheme();
  const onThemeChanged = () => applyTelegramTheme();
  if (typeof wa.onEvent === "function") {
    wa.onEvent("themeChanged", onThemeChanged);
  }
  return () => {
    if (typeof wa.offEvent === "function") {
      wa.offEvent("themeChanged", onThemeChanged);
    }
  };
}

export function subscribeBackButton(visible: boolean, onBack: () => void): () => void {
  const wa = getWebApp();
  if (!wa?.BackButton || !supportsVersion("6.1")) return () => {};
  const btn = wa.BackButton;
  if (!visible) {
    try {
      btn.hide();
    } catch {
      return () => {};
    }
    return () => {};
  }
  try {
    btn.onClick(onBack);
    btn.show();
  } catch {
    return () => {};
  }
  return () => {
    try {
      btn.offClick(onBack);
      btn.hide();
    } catch {
      return;
    }
  };
}

export function triggerHapticNotification(type: "success" | "warning" | "error"): void {
  const wa = getWebApp();
  if (!wa?.HapticFeedback || !supportsVersion("6.1")) return;
  try {
    wa.HapticFeedback.notificationOccurred(type);
  } catch {
    return;
  }
}

export function setClosingConfirmation(enabled: boolean): void {
  const wa = getWebApp();
  if (!wa || !supportsVersion("6.2")) return;
  try {
    if (enabled) {
      wa.enableClosingConfirmation?.();
    } else {
      wa.disableClosingConfirmation?.();
    }
  } catch {
    return;
  }
}

export function canUseNativeConfirm(): boolean {
  const wa = getWebApp();
  return Boolean(wa && typeof wa.showConfirm === "function" && supportsVersion("6.2"));
}

export function showNativeConfirm(message: string): Promise<boolean> {
  return new Promise((resolve) => {
    const wa = getWebApp();
    if (!wa || typeof wa.showConfirm !== "function" || !supportsVersion("6.2")) {
      resolve(false);
      return;
    }
    try {
      wa.showConfirm(message, (confirmed: boolean) => {
        resolve(Boolean(confirmed));
      });
    } catch {
      resolve(false);
    }
  });
}

export function subscribeActivityEvents(
  onActivated: () => void,
  onDeactivated: () => void,
): () => void {
  const wa = getWebApp();
  if (!wa || typeof wa.onEvent !== "function") return () => {};
  wa.onEvent("activated", onActivated);
  wa.onEvent("deactivated", onDeactivated);
  return () => {
    if (typeof wa.offEvent === "function") {
      wa.offEvent("activated", onActivated);
      wa.offEvent("deactivated", onDeactivated);
    }
  };
}
