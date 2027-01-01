import React from 'react';
import Link from '@docusaurus/Link';
import styles from './market.module.css';

export const pictureOf = (plugin) => (plugin.art ? `data:image/svg+xml,${encodeURIComponent(plugin.art)}` : null);

export default function PluginCard({ plugin, heading: Heading = 'h3' }) {
  const picture = pictureOf(plugin);
  return (
    <article className={styles.card}>
      <div className={styles.art} style={{ background: plugin.accent || '#2a2f66' }}>
        {picture && <img src={picture} alt="" width="320" height="180" loading="lazy" />}
      </div>
      <div className={styles.body}>
        <Heading className={styles.name}><Link to={`/plugins/${plugin.id}`}>{plugin.name}</Link></Heading>
        <p>{plugin.summary}</p>
        <small>{plugin.author}, version {plugin.version}</small>
      </div>
    </article>
  );
}
