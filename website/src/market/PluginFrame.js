import React, { useEffect, useRef, useState } from 'react';
import { dataFor, nextDemo, startDemo } from './demo';

const STEP_MS = 4500;

export default function PluginFrame({ plugin, theme, still, decorative, onOpen, onReady, className }) {
  const frame = useRef(null);
  const [ready, setReady] = useState(false);
  const [demo, setDemo] = useState(null);

  useEffect(() => {
    const first = plugin.services?.[0];
    setDemo(startDemo(Date.now(), first));
  }, [plugin]);

  useEffect(() => {
    const listen = (event) => {
      if (event.source !== frame.current?.contentWindow || event.data?.a2a !== 1) return;
      if (event.data.type === 'ready') {
        setReady(true);
        onReady?.();
      }
      if (event.data.type === 'open') onOpen?.(event.data.what, event.data.id);
    };
    addEventListener('message', listen);
    return () => removeEventListener('message', listen);
  }, [onOpen, onReady]);

  useEffect(() => {
    if (!ready || !demo) return;
    frame.current?.contentWindow?.postMessage({ a2a: 1, type: 'state', theme, reducedMotion: still, data: dataFor(plugin, demo) }, '*');
  }, [ready, demo, theme, still, plugin]);

  useEffect(() => {
    if (!ready) return undefined;
    let timer = null;
    let visible = false;
    const update = () => {
      const wanted = visible && !document.hidden;
      if (wanted && !timer) timer = setInterval(() => setDemo((state) => nextDemo(state, Date.now())), STEP_MS);
      if (!wanted && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
    const watcher = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      update();
    });
    watcher.observe(frame.current);
    document.addEventListener('visibilitychange', update);
    return () => {
      watcher.disconnect();
      document.removeEventListener('visibilitychange', update);
      clearInterval(timer);
    };
  }, [ready]);

  return (
    <iframe
      ref={frame}
      className={className}
      src={`/plugin-frames/${plugin.id}`}
      title={`${plugin.name} with made-up data`}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      tabIndex={decorative ? -1 : undefined}
      aria-hidden={decorative || undefined}
      inert={decorative || undefined}
    />
  );
}
