import React, { useCallback, useEffect, useState } from 'react';
import Head from '@docusaurus/Head';
import Link from '@docusaurus/Link';
import Layout from '@theme/Layout';
import CodeBlock from '@theme/CodeBlock';
import ThemedImage from '@theme/ThemedImage';
import { useColorMode } from '@docusaurus/theme-common';
import { usePluginData } from '@docusaurus/useGlobalData';
import Install from '../components/Install';
import PluginCard from '../market/PluginCard';
import PluginFrame from '../market/PluginFrame';
import styles from './index.module.css';

const heroOffice = { id: 'hero', name: 'Agent Office', reads: ['tasks', 'titles', 'sessions', 'approvals'], services: [] };

const steps = [
  ['You ask once', 'Tell Claude Code what you want, in your own words, in your own project.'],
  ['Claude plans', 'It splits the work into small tasks, each with its own files and its own check.'],
  ['The agents build', 'Antigravity, Claude Code and Codex work side by side, each on its own account and quota.'],
  ['Claude checks', 'It reads a short result instead of every file, runs the tests and sends back what is wrong.']
];

const rooms = [
  ['Accounts', 'Every agent has its own quota', 'Add several Antigravity, Claude Code and Codex sign-ins, or API keys of other services. In a team, another member takes over when one reaches its limit.', '/docs/accounts', 'rose'],
  ['Teams', 'One leads, the others build', 'Look at the plan before anyone starts. After its review, the leader can order fixes.', '/docs/teams', 'sky'],
  ['Telegram', 'Your office on your phone', 'Live status, logs and new tasks, through a tunnel or your own server. No open port on your computer.', '/docs/mini-app', 'lilac'],
  ['Sessions', 'Terminals that keep running', 'Shells and agents on this computer or over SSH. They hand each other tasks and share notes.', '/docs/sessions', 'sand'],
  ['Presets', 'Your style, written once', 'Describe how you write code. Each specialist gets the part that matters for its task.', '/docs/presets', 'sky'],
  ['Limits', 'It stays on your computer', 'The panel listens on 127.0.0.1. You limit time, memory and budget, and cancel stops everything a task started.', '/docs/limits-and-safety', 'rose']
];

const firstPlugin = `<!doctype html>
<h1 id="count">…</h1>
<script>
  const count = document.getElementById("count");
  addEventListener("message", ({ source, data }) => {
    if (source !== parent || data?.type !== "state") return;
    const { tasks } = data.data;
    const busy = tasks.filter((t) => t.status === "running");
    count.textContent = busy.length + " working";
  });
  parent.postMessage({ a2a: 1, type: "ready" }, "*");
</script>`;

const scene = 'A pixel art office building. Small people sit at their desks in four project rooms, each with a role such as web engineer or bug triager. One raises a hand. Outside it is';

function Office() {
  const { colorMode } = useColorMode();
  const [live, setLive] = useState(false);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const calm = matchMedia('(prefers-reduced-motion: reduce)');
    const wide = matchMedia('(min-width: 997px)');
    if (calm.matches || !wide.matches) return undefined;
    const start = () => setLive(true);
    const idle = window.requestIdleCallback ? requestIdleCallback(start, { timeout: 2500 }) : setTimeout(start, 600);
    return () => (window.cancelIdleCallback ? cancelIdleCallback(idle) : clearTimeout(idle));
  }, []);
  const ready = useCallback(() => setTimeout(() => setShown(true), 700), []);
  return (
    <div className={styles.office}>
      {['morning', 'evening'].map((time) => (
        <picture key={time} className={styles[time]}>
          <source media="(max-width: 996px)" srcSet={`/img/office-${time}-small.webp`} width="900" height="640" />
          <img src={`/img/office-${time}.webp`} alt={`${scene} ${time}.`} width="2200" height="900" fetchPriority="high" />
        </picture>
      ))}
      {live && <PluginFrame plugin={heroOffice} theme={colorMode} still={false} decorative onReady={ready} className={shown ? styles.live : styles.waiting} />}
    </div>
  );
}

export default function Home() {
  const { plugins } = usePluginData('a2a-market');
  return (
    <Layout title="Let Claude Code lead a team of coding agents" description="a2a-panel lets Claude Code plan and review while Antigravity, Claude Code and Codex agents build, each on its own quota. Watch, approve and stop them from your browser or Telegram.">
      <Head>
        <html data-page="home" />
        <script type="application/ld+json">{JSON.stringify({
          '@context': 'https://schema.org',
          '@type': 'SoftwareApplication',
          name: 'a2a-panel',
          applicationCategory: 'DeveloperApplication',
          operatingSystem: 'macOS, Linux, Windows',
          url: 'https://a2apanel.com',
          license: 'https://opensource.org/license/mit',
          offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }
        })}</script>
      </Head>
      <main>
        <section className={styles.hero}>
          <div className={styles.heroText}>
            <h1>Ask once.<br />A whole office gets to work.</h1>
            <p>Claude Code plans and reviews. Antigravity, Claude Code and Codex agents build, each on its own quota. You watch, approve and stop them from your browser or your phone.</p>
            <Install />
          </div>
          <Office />
        </section>
        <p className={styles.caption}>This is <Link to="/plugins/agent-office">Agent Office</Link>, a plugin for the panel, with made-up tasks. Every person is one agent.</p>

        <section className={styles.section}>
          <h2>What happens when you ask</h2>
          <ol className={styles.steps}>
            {steps.map(([title, text]) => <li key={title}><h3>{title}</h3><p>{text}</p></li>)}
          </ol>
          <div className={styles.shot}>
            <ThemedImage sources={{ light: '/img/panel-light.webp', dark: '/img/panel-dark.webp' }} alt="The Tasks page of the panel: four running and four finished agent tasks, each with its role, account, project folder and duration." width="1400" height="900" loading="lazy" />
          </div>
        </section>

        <section className={styles.building} aria-labelledby="rooms">
          <div className={styles.inner}>
            <h2 id="rooms">Look around the building</h2>
            <ul className={styles.rooms}>
              {rooms.map(([label, title, text, to, wall]) => (
                <li key={label} className={styles.room} data-wall={wall}>
                  <span className={styles.label}>{label}</span>
                  <h3><Link to={to}>{title}</Link></h3>
                  <p>{text}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className={`${styles.section} ${styles.ask}`}>
          <div>
            <h2>When an agent needs you, it asks</h2>
            <p>An agent can stop before a risky step and ask. The card reaches you in the panel and in Telegram, so you can decide from the sofa. It expires after 10 minutes, and no answer means no. Work that you start from your phone needs your approval too.</p>
            <p><Link to="/docs/mini-app#approvals">How approvals work</Link></p>
          </div>
          <div className={styles.card} role="img" aria-label="Example: the API engineer in the project coffee-shop asks: May I update the orders database? The buttons are Reject and Approve.">
            <span>API engineer in coffee-shop</span>
            <strong>May I update the orders database?</strong>
            <div><i>Reject</i><i data-main="">Approve</i></div>
          </div>
        </section>

        <section className={styles.section}>
          <h2>Add a page of your own</h2>
          <p className={styles.lead}>Plugins are extra pages for the panel. They run in a closed frame without network access, and you see what each one reads before you install it.</p>
          <ul className={styles.plugins}>
            {plugins.map((plugin) => <li key={plugin.id}><PluginCard plugin={plugin} /></li>)}
          </ul>
          <div className={styles.make}>
            <div>
              <h3>A plugin is two files</h3>
              <p>A short description and one HTML page. This is the whole page of a plugin that counts the agents at work.</p>
              <p><Link className="button button--primary button--lg" to="/docs/build-a-plugin">Build a plugin</Link></p>
            </div>
            <CodeBlock language="html" title="index.html">{firstPlugin}</CodeBlock>
          </div>
        </section>

        <section className={`${styles.section} ${styles.newsSection}`} aria-labelledby="news">
          <div className={styles.news}>
            <div>
              <h2 id="news">New features, as a message</h2>
              <p>The Telegram channel A2A-Panel tells you when there is a new version and what it can do. You can also read it in your browser, without an account.</p>
              <p><Link className={styles.open} href="https://t.me/a2apanel">Open the channel</Link> <Link to="/changelog">Read the changelog</Link></p>
              <p className={styles.small}>It is the same news for everyone. Messages about your own agents come from <Link to="/docs/telegram">your own bot</Link>.</p>
            </div>
            <figure className={styles.scan}>
              <img src="/img/telegram-channel.svg" alt="QR code for t.me/a2apanel" width="168" height="168" loading="lazy" />
              <figcaption>Scan it with your phone</figcaption>
            </figure>
          </div>
        </section>

        <section className={styles.end}>
          <div className={styles.inner}>
            <h2>Give your first task away today</h2>
            <p>Free and open source, MIT licensed. For macOS, Linux and Windows.</p>
            <p><Link className={styles.primary} to="/docs/quick-start">Start in six steps</Link> <Link className={styles.secondary} to="/docs/prompts">See prompts you can copy</Link></p>
          </div>
        </section>
      </main>
    </Layout>
  );
}
