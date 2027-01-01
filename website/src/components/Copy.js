import React, { useEffect, useRef, useState } from 'react';
import styles from './Copy.module.css';

export default function Copy({ text, label = 'Copy' }) {
  const [state, setState] = useState('idle');
  const timer = useRef(0);
  const code = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(text);
      setState('done');
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code.current);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      setState('failed');
    }
    timer.current = setTimeout(() => setState('idle'), 4000);
  };

  return (
    <div className={styles.line}>
      <pre className={styles.code} tabIndex={0}><code ref={code}>{text}</code></pre>
      <button type="button" className={styles.button} onClick={copy}>{state === 'done' ? 'Copied' : label}</button>
      <span className={styles.status} role="status">{state === 'failed' ? 'Your browser did not allow copying. The command is selected: copy it with your keyboard.' : state === 'done' ? <span className={styles.hidden}>Copied</span> : ''}</span>
    </div>
  );
}
