import path from 'node:path';

const pages = {
  introduction: ['What is a2a-panel?', 'Let Claude Code lead a team of Antigravity, Claude Code and Codex agents, and control them from a web panel or your phone.'],
  install: ['Install', 'Install a2a-panel with npm, Homebrew, Scoop or Docker, or download the desktop app for macOS, Windows and Linux.'],
  'quick-start': ['Quick start', 'From nothing to a finished task: install a2a-panel, connect Claude Code and hand out the first task.'],
  prompts: ['Prompts', '19 prompts to hand work to a team of coding agents: features, bugs, reviews, tests, releases and long lists of tasks.'],
  panel: ['Web panel', 'Start, watch, cancel and repeat agent tasks in the a2a-panel web panel, with live logs.'],
  'claude-code-and-cli': ['Claude Code and command line', 'All MCP tools and every command of a2a-panel.'],
  accounts: ['Accounts', 'Use several Antigravity, Claude Code and Codex sign-ins and API keys side by side, each with its own quota and budget.'],
  teams: ['Teams', 'One account plans and reviews, the others build. Templates, plan-first runs, batches and repairs.'],
  presets: ['Presets', 'Write your coding style and tools once and send them along with every task.'],
  sessions: ['Terminal sessions', 'Shells and agents in terminals that keep running, on this computer or over SSH, and work together.'],
  telegram: ['Telegram bot', 'Check on agents, start work, approve plans and use your terminals from Telegram.'],
  'mini-app': ['Telegram mini app', 'A control page on your phone with live status, logs and approvals, without an open port on your computer.'],
  'own-server': ['Your own server', 'Reach the mini app through a small Docker relay on your own server instead of Cloudflare.'],
  plugins: ['Use plugins', 'Extra pages for the panel: what is in the market, how to install them and what they can and cannot do.'],
  'build-a-plugin': ['Build a plugin', 'Make an a2a-panel plugin with two files, from an empty folder to a page in your panel.'],
  'plugin-reference': ['Plugin reference', 'Every field, message and limit of an a2a-panel plugin.'],
  'share-a-plugin': ['Share a plugin', 'Get your a2a-panel plugin to other people.'],
  desktop: ['Desktop app', 'The small native a2a-panel app for macOS, Windows and Linux.'],
  docker: ['Docker', 'Run a2a-panel and its agents in a container.'],
  gateways: ['Gateways and local models', 'Use Claude Code and Codex with OmniRoute, 9Router, LiteLLM, Ollama and other gateways.'],
  'limits-and-safety': ['Security and limits', 'The security model of a2a-panel, all settings and limits, and how results are verified.'],
  api: ['HTTP API', 'The HTTP and JSON-RPC endpoints of a2a-panel and its event stream.'],
  faq: ['FAQ', 'Answers to common questions about a2a-panel.'],
  uninstall: ['Uninstall', 'Remove a2a-panel, its server, its registration in Claude Code and its data.']
};

export const pageIds = Object.keys(pages);

export function describe(filePath) {
  const page = filePath.includes('docs') ? pages[path.basename(filePath, '.md')] : null;
  return page ? { sidebar_label: page[0], description: page[1] } : {};
}
