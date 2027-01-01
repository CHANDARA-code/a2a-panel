import React from 'react';
import Link from '@docusaurus/Link';

export default function NotFoundContent() {
  return (
    <main className="not-found">
      <h1>Nobody works in this room</h1>
      <p>This page does not exist, or it has moved. Use the search at the top, or go on here:</p>
      <ul>
        <li><Link to="/">Start page</Link></li>
        <li><Link to="/docs/introduction">Documentation</Link></li>
        <li><Link to="/plugins">Plugin market</Link></li>
        <li><Link href="https://github.com/CHANDARA-code/a2a-panel/issues/new/choose">Tell us about a broken link</Link></li>
      </ul>
    </main>
  );
}
