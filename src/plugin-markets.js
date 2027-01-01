const MARKET_FILE = 'market.json';
const GITHUB_FILES = 'raw.githubusercontent.com';
const MAX_MARKETS = 10;
const MAX_ADDRESS_CHARS = 300;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const REPO_PATTERN = /^([a-z0-9][a-z0-9-]{0,38})\/(?!\.{1,2}(?:\.git)?\/?$)([a-z0-9._-]{1,100}?)(?:\.git)?\/?$/i;
const REPO_FILE_PATTERN = /^([a-z0-9][a-z0-9-]{0,38}\/[a-z0-9._-]{1,100})\/(?:blob|raw)\/([^?#]+)$/i;
const HOW = 'Write owner/repo for a GitHub repository, or the https address of a market.json';

const isLocal = (url) => LOOPBACK_HOSTS.has(url.hostname.toLowerCase());

function fromGitHubPage(url) {
  if (!['github.com', 'www.github.com'].includes(url.hostname) || url.protocol !== 'https:') return url;
  const page = url.pathname.slice(1);
  const repo = page.match(REPO_PATTERN);
  if (repo) return new URL(`https://${GITHUB_FILES}/${repo[1]}/${repo[2]}/HEAD/${MARKET_FILE}`);
  const file = page.match(REPO_FILE_PATTERN);
  if (file) return new URL(`https://${GITHUB_FILES}/${file[1]}/${file[2]}`);
  return url;
}

function marketAddress(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) throw new Error(HOW);
  if (text.length > MAX_ADDRESS_CHARS) throw new Error(`A market address can have up to ${MAX_ADDRESS_CHARS} characters`);
  if (/[\s,\x00-\x1f\x7f]/.test(text)) throw new Error(HOW);
  let url;
  try {
    url = fromGitHubPage(new URL(REPO_PATTERN.test(text) ? `https://github.com/${text}` : text));
  } catch (err) {
    throw new Error(HOW);
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal(url))) throw new Error(HOW);
  if (url.username || url.password) throw new Error('A market address must not contain a name or password');
  url.hash = '';
  if (url.hostname === GITHUB_FILES) url.pathname = url.pathname.replace(/^\/[^/]+\/[^/]+/, (repo) => repo.toLowerCase());
  const address = url.toString();
  if (address.includes(',')) throw new Error('A market address must not contain a comma');
  return address;
}

function marketAddresses(raw) {
  const list = [...new Set(String(raw ?? '').split(/[\s,]+/).filter(Boolean).map(marketAddress))];
  if (list.length > MAX_MARKETS) throw new Error(`You can add up to ${MAX_MARKETS} markets`);
  return list;
}

function marketLabel(address) {
  let url;
  try {
    url = new URL(address);
  } catch (err) {
    return String(address).slice(0, 80);
  }
  const [, owner, repo, ...rest] = url.pathname.split('/');
  if (url.hostname === GITHUB_FILES && rest.join('/') === `HEAD/${MARKET_FILE}`) return `${owner}/${repo}`;
  return `${url.host}${url.pathname.replace(/\/(?:market\.json)?$/, '')}${url.search}`;
}

module.exports = { MARKET_FILE, MAX_MARKETS, marketAddress, marketAddresses, marketLabel };
