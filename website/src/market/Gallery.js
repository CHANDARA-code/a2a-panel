import React, { useState } from 'react';
import Link from '@docusaurus/Link';
import Layout from '@theme/Layout';
import PluginCard from './PluginCard';
import styles from './market.module.css';

export default function Gallery({ plugins }) {
  const [query, setQuery] = useState('');
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const found = plugins.filter((plugin) => {
    const text = [plugin.id, plugin.name, plugin.summary, plugin.author].join(' ').toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return (
    <Layout title="Plugin market" description="Extra pages for a2a-panel. Try them with made-up data, see what each one reads, and install the ones you like.">
      <main className={styles.page}>
        <h1>Plugin market</h1>
        <p className={styles.intro}>Extra pages for your panel. Open one to try it here with made-up data. Every plugin in this list was read by a person before it was added.</p>
        <div className={styles.tools}>
          <label>
            <span>Search plugins</span>
            <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Name, author or what it does" autoComplete="off" />
          </label>
          <Link className="button button--primary" to="/docs/share-a-plugin">Add your plugin</Link>
        </div>
        <p role="status" className={styles.count}>{words.length ? `${found.length} of ${plugins.length} plugins` : `${plugins.length} plugins`}</p>
        {found.length ? (
          <ul className={styles.grid}>
            {found.map((plugin) => <li key={plugin.id}><PluginCard plugin={plugin} heading="h2" /></li>)}
          </ul>
        ) : (
          <div className={styles.none}>
            <p>No plugin matches “{query.trim()}”.</p>
            <p><button type="button" className="button button--secondary" onClick={() => setQuery('')}>Show all</button> or <Link to="/docs/build-a-plugin">build it yourself</Link>.</p>
          </div>
        )}
      </main>
    </Layout>
  );
}
