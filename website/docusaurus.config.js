import fs from 'node:fs';
import path from 'node:path';
import { themes } from 'prism-react-renderer';
import { describe } from './docs-meta.mjs';
import paper from './src/prism-paper.js';
import { forWebsite } from './scripts/markdown.mjs';

const repo = 'https://github.com/CHANDARA-code/a2a-panel';
const versions = JSON.parse(fs.readFileSync(new URL('./versions.json', import.meta.url), 'utf8'));
const latest = versions[0] ?? "current";

export default {
  title: 'a2a-panel',
  tagline: 'Ask once. A whole office gets to work.',
  url: 'https://a2apanel.com',
  baseUrl: '/',
  trailingSlash: false,
  favicon: 'img/favicon.svg',
  organizationName: 'CHANDARA-code',
  projectName: 'a2a-panel',
  onBrokenLinks: 'throw',
  onBrokenAnchors: 'throw',
  onDuplicateRoutes: 'throw',
  future: { v4: true, faster: true },
  i18n: { defaultLocale: 'en', locales: ['en'] },
  markdown: {
    format: 'detect',
    hooks: { onBrokenMarkdownLinks: 'throw', onBrokenMarkdownImages: 'throw' },
    preprocessor: ({ filePath, fileContent }) => forWebsite(filePath, fileContent),
    parseFrontMatter: async (params) => {
      const parsed = await params.defaultParseFrontMatter(params);
      return { ...parsed, frontMatter: { ...describe(params.filePath), ...parsed.frontMatter } };
    }
  },
  headTags: [
    { tagName: 'link', attributes: { rel: 'apple-touch-icon', href: '/img/icon-256.png' } },
    { tagName: 'meta', attributes: { name: 'color-scheme', content: 'light dark' } }
  ],
  presets: [
    [
      'classic',
      {
        docs: {
          path: '../docs',
          routeBasePath: 'docs',
          sidebarPath: './sidebars.js',
          exclude: ['design-*.md', 'research-*.md'],
          lastVersion: latest,
          versions: {
            current: { label: 'Next', path: 'next', banner: 'unreleased', noIndex: true },
            [latest]: { label: latest, path: '' }
          },
          editUrl: ({ version, docPath }) =>
            version === 'current'
              ? `${repo}/edit/main/docs/${docPath}`
              : `${repo}/edit/main/website/versioned_docs/version-${version}/${docPath}`
        },
        blog: false,
        theme: { customCss: './src/css/custom.css' },
        sitemap: { ignorePatterns: ['/docs/next/**', '/search'] }
      }
    ]
  ],
  plugins: [path.resolve('./src/market/plugin.js')],
  themes: [
    [
      '@easyops-cn/docusaurus-search-local',
      { hashed: 'filename', indexBlog: false, indexPages: true, docsRouteBasePath: '/docs', docsDir: '../docs', searchBarShortcutHint: false }
    ]
  ],
  themeConfig: {
    image: 'img/social-card.png',
    metadata: [{ name: 'twitter:card', content: 'summary_large_image' }],
    colorMode: { respectPrefersColorScheme: true },
    docs: { sidebar: { autoCollapseCategories: false } },
    navbar: {
      title: 'a2a-panel',
      logo: { alt: '', src: 'img/icon.svg', width: 32, height: 32 },
      items: [
        { type: 'docSidebar', sidebarId: 'docs', label: 'Docs', position: 'left' },
        { to: '/plugins', label: 'Plugins', position: 'left' },
        { to: '/changelog', label: 'Changelog', position: 'left' },
        { type: 'docsVersionDropdown', position: 'right' },
        { href: repo, label: 'GitHub', position: 'right' }
      ]
    },
    footer: {
      links: [
        {
          title: 'Start',
          items: [
            { label: 'What is a2a-panel?', to: '/docs/introduction' },
            { label: 'Install', to: '/docs/install' },
            { label: 'Quick start', to: '/docs/quick-start' },
            { label: 'Prompts you can copy', to: '/docs/prompts' }
          ]
        },
        {
          title: 'Plugins',
          items: [
            { label: 'Market', to: '/plugins' },
            { label: 'Build a plugin', to: '/docs/build-a-plugin' },
            { label: 'Share a plugin', to: '/docs/share-a-plugin' }
          ]
        },
        {
          title: 'Project',
          items: [
            { label: 'GitHub', href: repo },
            { label: 'npm', href: 'https://www.npmjs.com/package/a2a-panel' },
            { label: 'Releases', href: `${repo}/releases` },
            { label: 'News on Telegram', href: 'https://t.me/a2apanel' },
            { label: 'Report a problem', href: `${repo}/issues/new/choose` },
            { label: 'Report a security problem', href: `${repo}/security/policy` }
          ]
        }
      ],
      copyright: 'MIT licensed. Claude Code, Antigravity, Codex and Telegram are products of their owners, who do not endorse this project. This website sets no cookies. Cloudflare, which hosts it, counts visits without them.'
    },
    prism: { theme: paper, darkTheme: themes.dracula, additionalLanguages: ['bash', 'powershell', 'json'] }
  }
};
