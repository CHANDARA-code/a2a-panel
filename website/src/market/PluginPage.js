import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from '@docusaurus/Link';
import { useColorMode } from '@docusaurus/theme-common';
import Layout from '@theme/Layout';
import Copy from '../components/Copy';
import PluginFrame from './PluginFrame';
import { pictureOf } from './PluginCard';
import styles from './market.module.css';

const readNames = {
  tasks: 'Tasks: role, account, project folder name, status and times',
  titles: 'Titles: the start of your prompts, and names of sessions and approvals',
  sessions: 'Terminal sessions: type, project and state',
  approvals: 'Approvals: type, risk and times',
  accounts: 'Accounts of its services: name, model and state, never the key'
};
const opened = {
  task: 'the page of this task',
  session: 'your terminal sessions',
  approvals: 'the approvals that wait for you',
  accounts: 'your accounts',
  connect: 'the window that adds an account',
  'new-task': 'the window that starts a task'
};

function Preview({ plugin }) {
  const { colorMode } = useColorMode();
  const [on, setOn] = useState(false);
  const [still, setStill] = useState(false);
  const [message, setMessage] = useState('');
  const timer = useRef(0);
  useEffect(() => {
    const calm = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setStill(calm.matches);
    update();
    calm.addEventListener('change', update);
    return () => {
      calm.removeEventListener('change', update);
      clearTimeout(timer.current);
    };
  }, []);
  const open = useCallback((what) => {
    if (!Object.hasOwn(opened, what)) return;
    clearTimeout(timer.current);
    setMessage(`In your panel, this opens ${opened[what]}.`);
    timer.current = setTimeout(() => setMessage(''), 5000);
  }, []);
  const picture = pictureOf(plugin);
  return (
    <div className={styles.preview}>
      {on ? <PluginFrame plugin={plugin} theme={colorMode} still={still} onOpen={open} className={styles.frame} /> : (
        <button type="button" className={styles.start} onClick={() => setOn(true)} style={{ background: plugin.accent || '#2a2f66' }}>
          {picture && <img src={picture} alt="" width="320" height="180" />}
          <span>Try it here</span>
        </button>
      )}
      <p role="status" className={styles.message}>{message}</p>
    </div>
  );
}

export default function PluginPage({ plugin }) {
  const source = `https://github.com/CHANDARA-code/a2a-panel/tree/main/plugins/${plugin.id}`;
  return (
    <Layout title={`${plugin.name} plugin`} description={plugin.summary}>
      <main className={styles.page}>
        <nav aria-label="Breadcrumb"><Link to="/plugins">All plugins</Link></nav>
        <h1>{plugin.name}</h1>
        <p className={styles.intro}>{plugin.summary}</p>
        <Copy text={`a2a-panel plugin install ${plugin.id}`} />
        <Preview plugin={plugin} />
        <p className={styles.hint}>The preview runs in your browser with made-up data. It is not connected to a panel.</p>
        <div className={styles.facts}>
          <section>
            <h2>What it reads</h2>
            {plugin.reads.length ? <ul>{plugin.reads.map((read) => <li key={read}>{readNames[read]}</li>)}</ul> : <p>Nothing from your panel.</p>}
            <p>It has no network access and cannot start or approve anything. <Link to="/docs/plugins#what-a-plugin-can-and-cannot-do">What plugins can and cannot do</Link></p>
          </section>
          <section>
            <h2>Details</h2>
            <dl>
              <dt>Author</dt><dd>{plugin.author}</dd>
              <dt>Version</dt><dd>{plugin.version}</dd>
              <dt>License</dt><dd>{plugin.license}</dd>
              <dt>Size</dt><dd>{Math.max(1, Math.round(plugin.bytes / 1024))} KB</dd>
              <dt>Checksum</dt><dd><code>{plugin.sha256}</code></dd>
            </dl>
            <p><Link href={source}>Source code</Link>{plugin.homepage && <>, <Link href={plugin.homepage}>homepage</Link></>}</p>
          </section>
        </div>
      </main>
    </Layout>
  );
}
