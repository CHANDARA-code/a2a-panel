import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { Account, ProviderId } from "./api";
import { useServerEvent } from "./events";

export interface KnownAccounts {
  accounts: Account[];
  installed: ProviderId[];
}

export function usePluginAccounts(enabled: boolean) {
  const [known, setKnown] = useState<KnownAccounts | null | undefined>(undefined);
  const newestRef = useRef(0);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    const own = ++newestRef.current;
    let next: KnownAccounts | null = null;
    try {
      const { accounts, providers } = await api.accounts();
      next = { accounts, installed: providers.filter((provider) => provider.installed).map((provider) => provider.id) };
    } catch {}
    if (own === newestRef.current) setKnown((current) => next ?? current ?? null);
  }, [enabled]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useServerEvent("accounts", () => void refresh());
  useServerEvent("hello", () => void refresh());

  return { known: enabled ? known : undefined, refresh };
}
