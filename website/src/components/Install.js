import React, { useRef, useState } from 'react';
import Link from '@docusaurus/Link';
import Copy from './Copy';
import styles from './Install.module.css';

const ways = [
  ['npm', 'npm install -g a2a-panel', 'macOS, Linux and Windows, with Node.js 18 or newer'],
  ['Homebrew', 'brew install --cask CHANDARA-code/tap/a2a-panel', 'macOS: the desktop app and the command line'],
  ['Scoop', 'scoop install https://github.com/CHANDARA-code/a2a-panel/releases/latest/download/a2a-panel-scoop.json', 'Windows: the desktop app and the command line'],
  ['Docker', 'curl -fsSLO https://raw.githubusercontent.com/CHANDARA-code/a2a-panel/main/compose.yaml\necho "A2A_PROJECTS=$HOME/projects" > .env\ndocker compose up -d', 'In a new, empty folder. Agents may work in ~/projects only']
];

export default function Install() {
  const [active, setActive] = useState(0);
  const tabs = useRef([]);
  const move = (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? ways.length - 1 : step ? (active + step + ways.length) % ways.length : null;
    if (next === null) return;
    event.preventDefault();
    setActive(next);
    tabs.current[next].focus();
  };
  const [name, command, note] = ways[active];
  return (
    <div className={styles.install}>
      <div role="tablist" aria-label="Ways to install" className={styles.tabs}>
        {ways.map(([label], index) => (
          <button
            key={label}
            ref={(element) => { tabs.current[index] = element; }}
            type="button"
            role="tab"
            id={`install-tab-${index}`}
            aria-controls="install-panel"
            aria-selected={index === active}
            tabIndex={index === active ? 0 : -1}
            className={styles.tab}
            onClick={() => setActive(index)}
            onKeyDown={move}
          >
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="install-panel" aria-labelledby={`install-tab-${active}`}>
        <Copy key={name} text={command} />
        <p className={styles.note}>{note}. <Link to="/docs/install">All ways to install</Link></p>
      </div>
    </div>
  );
}
