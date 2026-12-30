import { useEffect, useRef, useState } from "react";
import { subscribeActivityEvents } from "../telegram";

export interface Awake {
  active: boolean;
  wakes: number;
}

export function useAwake(): Awake {
  const openInTelegram = useRef(true);
  const [active, setActive] = useState(() => !document.hidden);
  const [wakes, setWakes] = useState(0);

  useEffect(() => {
    const update = () => setActive(!document.hidden && openInTelegram.current);
    const setOpen = (open: boolean) => () => {
      openInTelegram.current = open;
      update();
    };
    const wake = () => setWakes((count) => count + 1);
    document.addEventListener("visibilitychange", update);
    window.addEventListener("online", wake);
    const unsubscribe = subscribeActivityEvents(setOpen(true), setOpen(false));
    return () => {
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("online", wake);
      unsubscribe();
    };
  }, []);

  return { active, wakes };
}
