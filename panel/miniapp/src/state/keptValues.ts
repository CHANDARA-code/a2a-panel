import { createContext, useCallback, useContext, useRef, useState } from "react";

const DRAFT = "draft:";

export class KeptValues {
  private readonly values = new Map<string, unknown>();
  private readonly listeners = new Set<() => void>();

  read<T>(key: string, fallback: T): T {
    return this.values.has(key) ? (this.values.get(key) as T) : fallback;
  }

  write(key: string, value: unknown): void {
    this.values.set(key, value);
    for (const listener of this.listeners) listener();
  }

  readonly hasUnsentText = (): boolean =>
    [...this.values].some(([key, value]) => key.startsWith(DRAFT) && String(value).trim() !== "");

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
}

export const KeptValuesContext = createContext<KeptValues | null>(null);

export function useKept<T>(
  key: string,
  initial: T,
): [T, (next: T | ((previous: T) => T)) => void] {
  const kept = useContext(KeptValuesContext);
  const [value, setValue] = useState<T>(() => (kept ? kept.read(key, initial) : initial));
  const latest = useRef(value);

  const update = useCallback(
    (next: T | ((previous: T) => T)) => {
      latest.current =
        typeof next === "function" ? (next as (previous: T) => T)(latest.current) : next;
      kept?.write(key, latest.current);
      setValue(latest.current);
    },
    [kept, key],
  );

  return [value, update];
}

export function useDraft(name: string): [string, (next: string) => void] {
  return useKept(`${DRAFT}${name}`, "");
}
