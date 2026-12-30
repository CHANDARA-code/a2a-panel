import { useLayoutEffect, useRef } from "react";

const NEAR_END_PX = 24;

export function LiveText({ label, text }: { label: string; text: string }) {
  const boxRef = useRef<HTMLPreElement>(null);
  const atEndRef = useRef(true);

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (box && atEndRef.current) box.scrollTop = box.scrollHeight;
  }, [text]);

  return (
    <pre
      ref={boxRef}
      className="mono-box"
      aria-label={label}
      onScroll={({ currentTarget: box }) => {
        atEndRef.current = box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_END_PX;
      }}
    >
      {text}
    </pre>
  );
}
