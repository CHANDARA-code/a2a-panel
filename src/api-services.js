const path = require('path');

const CLAUDE_ENV_FILE = path.join(__dirname, 'claude-env.sh');
const THIRD_PARTY_CLAUDE_ENV = {
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1'
};

// api.x.ai refuses a request when any tool has no "required" list, which several built-in Claude Code tools lack.
const XAI_HOST = 'api.x.ai';
const XAI_CLAUDE_TOOLS = ['Bash', 'Read', 'Edit', 'Write', 'Glob', 'Grep', 'NotebookEdit', 'WebFetch', 'TodoWrite'];

const SERVICES = [
  {
    id: 'anthropic',
    name: 'Anthropic API',
    engine: 'claude',
    region: 'Global',
    baseUrl: null,
    keyVar: 'ANTHROPIC_API_KEY',
    keyHint: 'sk-ant-…',
    keyPage: 'https://console.anthropic.com/settings/keys',
    docs: 'https://code.claude.com/docs/en/authentication',
    models: { main: '', fast: '' },
    check: { url: 'https://api.anthropic.com/v1/models', header: 'x-api-key', listsModels: true }
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    engine: 'claude',
    region: 'Global',
    baseUrl: 'https://api.deepseek.com/anthropic',
    keyVar: 'ANTHROPIC_AUTH_TOKEN',
    keyHint: 'sk-…',
    keyPage: 'https://platform.deepseek.com/api_keys',
    docs: 'https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code',
    models: { main: 'deepseek-flash[1m]', fast: 'deepseek-flash' },
    check: { url: 'https://api.deepseek.com/models', listsModels: true }
  },
  {
    id: 'kimi',
    name: 'Kimi (Moonshot AI)',
    engine: 'claude',
    region: 'International',
    baseUrl: 'https://api.moonshot.ai/anthropic',
    keyVar: 'ANTHROPIC_AUTH_TOKEN',
    keyHint: 'sk-…',
    keyPage: 'https://platform.kimi.ai/console/api-keys',
    docs: 'https://platform.kimi.ai/docs/guide/claude-code-kimi',
    models: { main: 'kimi-k3[1m]', fast: 'kimi-k2.7-code' },
    check: { url: 'https://api.moonshot.ai/v1/models', listsModels: true }
  },
  {
    id: 'kimi-cn',
    name: 'Kimi (Moonshot AI, China)',
    engine: 'claude',
    region: 'China',
    baseUrl: 'https://api.moonshot.cn/anthropic',
    keyVar: 'ANTHROPIC_AUTH_TOKEN',
    keyHint: 'sk-…',
    keyPage: 'https://platform.kimi.com',
    docs: 'https://platform.kimi.com/docs/guide/claude-code-kimi.md',
    models: { main: '', fast: '' },
    check: null
  },
  {
    id: 'zai',
    name: 'Z.ai (GLM)',
    engine: 'claude',
    region: 'International',
    baseUrl: 'https://api.z.ai/api/anthropic',
    keyVar: 'ANTHROPIC_AUTH_TOKEN',
    keyHint: '',
    keyPage: 'https://z.ai/manage-apikey/apikey-list',
    docs: 'https://docs.z.ai/devpack/tool/claude',
    models: { main: 'glm-5.3[1m]', fast: 'glm-5.3-flash[1m]' },
    env: { API_TIMEOUT_MS: '3000000' },
    check: null
  },
  {
    id: 'zhipu',
    name: 'Zhipu GLM (China)',
    engine: 'claude',
    region: 'China',
    baseUrl: 'https://open.bigmodel.cn/api/anthropic',
    keyVar: 'ANTHROPIC_AUTH_TOKEN',
    keyHint: '',
    keyPage: 'https://open.bigmodel.cn/usercenter/apikeys',
    docs: 'https://docs.bigmodel.cn/cn/coding-plan/tool/claude',
    models: { main: 'glm-5.3[1m]', fast: 'glm-5.3-flash[1m]' },
    env: { API_TIMEOUT_MS: '3000000' },
    check: null
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    engine: 'claude',
    region: 'International',
    baseUrl: 'https://api.minimax.io/anthropic',
    keyVar: 'ANTHROPIC_AUTH_TOKEN',
    keyHint: '',
    keyPage: 'https://platform.minimax.io/user-center/basic-information/interface-key',
    docs: 'https://platform.minimax.io/docs/m-plan/claude-code.md',
    models: { main: 'MiniMax-M3.1-Flash[1m]', fast: 'MiniMax-M3.1-Flash[1m]' },
    check: { url: 'https://api.minimax.io/v1/models', listsModels: true }
  },
  {
    id: 'minimax-cn',
    name: 'MiniMax (China)',
    engine: 'claude',
    region: 'China',
    baseUrl: 'https://api.minimax.cn/anthropic',
    keyVar: 'ANTHROPIC_AUTH_TOKEN',
    keyHint: '',
    keyPage: 'https://platform.minimaxi.com',
    docs: 'https://platform.minimaxi.com/docs/m-plan/claude-code.md',
    models: { main: 'MiniMax-M3.1-Flash[1m]', fast: 'MiniMax-M3.1-Flash[1m]' },
    check: null
  },
  {
    id: 'alibaba',
    name: 'Alibaba Cloud Model Studio (Qwen)',
    engine: 'claude',
    region: 'Global',
    baseUrl: 'https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/apps/anthropic',
    baseUrlHelp: 'Replace {WorkspaceId} and the region (ap-southeast-1, cn-beijing or us-east-1) with yours. A Coding Plan key uses https://coding-intl.dashscope.aliyuncs.com/apps/anthropic.',
    keyVar: 'ANTHROPIC_AUTH_TOKEN',
    keyHint: 'sk-…',
    keyPage: 'https://modelstudio.console.alibabacloud.com',
    docs: 'https://www.alibabacloud.com/help/en/model-studio/claude-code',
    models: { main: 'qwen3.7-max', fast: 'qwen3.6-flash' },
    check: null
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    engine: 'claude',
    region: 'Global',
    baseUrl: 'https://openrouter.ai/api',
    keyVar: 'ANTHROPIC_AUTH_TOKEN',
    keyHint: 'sk-or-…',
    keyPage: 'https://openrouter.ai/settings/keys',
    docs: 'https://openrouter.ai/docs/cookbook/coding-agents/claude-code-integration',
    models: { main: '~anthropic/claude-sonnet-latest[1m]', fast: '~anthropic/claude-haiku-latest' },
    env: { ANTHROPIC_API_KEY: '' },
    check: { url: 'https://openrouter.ai/api/v1/key', listsModels: false }
  },
  {
    id: 'xai',
    name: 'xAI (Grok)',
    engine: 'claude',
    region: 'Global',
    baseUrl: 'https://api.x.ai',
    keyVar: 'ANTHROPIC_AUTH_TOKEN',
    keyHint: 'xai-…',
    keyPage: 'https://console.x.ai',
    docs: 'https://docs.x.ai/docs/overview',
    models: { main: 'grok-4.7', fast: 'grok-4.7' },
    check: { url: 'https://api.x.ai/v1/models', listsModels: true }
  },
  {
    id: 'volcengine',
    name: 'Volcengine Ark (Agent Plan)',
    engine: 'claude',
    region: 'China',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/plan',
    keyVar: 'ANTHROPIC_AUTH_TOKEN',
    keyHint: '',
    keyPage: 'https://console.volcengine.com/ark',
    docs: 'https://docs.volcengine.com/docs/82379/2373740',
    models: { main: 'ark-code-latest', fast: '' },
    check: null
  },
  {
    id: 'free-claude-code',
    name: 'Free Claude Code',
    category: 'gateway',
    engine: 'claude',
    region: 'Local',
    baseUrl: 'http://127.0.0.1:8082',
    baseUrlHelp: 'Local proxy from Alishahryar1/free-claude-code (fcc-server). Default: http://127.0.0.1:8082.',
    keyVar: 'ANTHROPIC_AUTH_TOKEN',
    keyOptional: true,
    defaultKey: 'freecc',
    keyHint: 'freecc (optional unless proxy auth is enabled)',
    keyPage: null,
    docs: 'https://github.com/Alishahryar1/free-claude-code',
    models: { main: '', fast: '' },
    needsModel: false,
    env: { CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '1' },
    check: { path: '/v1/models', listsModels: true, dynamicBaseUrl: true }
  },
  {
    id: '9router',
    name: '9Router (Claude Code)',
    category: 'gateway',
    engine: 'claude',
    region: 'Local',
    baseUrl: 'http://localhost:20128',
    baseUrlHelp: 'Local smart router from decolua/9router. Dashboard runs at http://localhost:20128.',
    keyVar: 'ANTHROPIC_AUTH_TOKEN',
    keyOptional: true,
    defaultKey: '9router',
    keyHint: 'The key from the 9Router dashboard',
    keyPage: 'http://localhost:20128',
    docs: 'https://github.com/decolua/9router',
    models: { main: '', fast: '' },
    needsModel: false,
    env: { CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '1' },
    check: { path: '/v1/models', keyPath: '/messages', listsModels: true, dynamicBaseUrl: true }
  },
  {
    id: 'omniroute',
    name: 'OmniRoute (Claude Code)',
    category: 'gateway',
    engine: 'claude',
    region: 'Local',
    baseUrl: 'http://127.0.0.1:20128',
    baseUrlHelp: 'Local gateway from cheaper-inference/OmniRoute. 9Router uses the same port, so change the port when both run on one computer.',
    keyVar: 'ANTHROPIC_AUTH_TOKEN',
    keyHint: 'The key from Dashboard → API Keys',
    keyPage: 'http://127.0.0.1:20128',
    docs: 'https://github.com/cheaper-inference/OmniRoute/blob/main/docs/guides/CLAUDE-CODE-CONFIGURATION.md',
    models: { main: 'auto', fast: 'auto' },
    env: { CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '1' },
    check: { path: '/v1/models', keyPath: '/messages', listsModels: true, dynamicBaseUrl: true }
  },
  {
    id: 'claude-code-router',
    name: 'Claude Code Router',
    category: 'gateway',
    engine: 'claude',
    region: 'Local',
    baseUrl: 'http://127.0.0.1:3456',
    baseUrlHelp: 'Open-source local router (musistudio/claude-code-router). Default: http://127.0.0.1:3456.',
    keyVar: 'ANTHROPIC_AUTH_TOKEN',
    keyOptional: true,
    defaultKey: 'ccr',
    keyHint: 'Router APIKEY (optional if unset in config.json)',
    keyPage: null,
    docs: 'https://github.com/musistudio/claude-code-router',
    models: { main: '', fast: '' },
    needsModel: false,
    env: { CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '1' },
    check: { path: '/v1/models', listsModels: true, dynamicBaseUrl: true }
  },
  {
    id: 'litellm',
    name: 'LiteLLM Proxy',
    category: 'gateway',
    engine: 'claude',
    region: 'Local',
    baseUrl: 'http://127.0.0.1:4000',
    baseUrlHelp: 'Self-hosted LiteLLM gateway speaking the Anthropic Messages API.',
    keyVar: 'ANTHROPIC_AUTH_TOKEN',
    keyOptional: true,
    defaultKey: 'sk-litellm',
    keyHint: 'Virtual/master key (optional if proxy auth is off)',
    keyPage: null,
    docs: 'https://docs.litellm.ai/docs/tutorials/claude_responses_api',
    models: { main: '', fast: '' },
    needsModel: false,
    env: { CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '1' },
    check: { path: '/v1/models', listsModels: true, dynamicBaseUrl: true }
  },
  {
    id: 'ollama',
    name: 'Ollama (Local)',
    category: 'gateway',
    engine: 'claude',
    region: 'Local',
    baseUrl: 'http://127.0.0.1:11434',
    baseUrlHelp: 'Local Ollama server with native Anthropic Messages API compatibility.',
    keyVar: 'ANTHROPIC_AUTH_TOKEN',
    keyOptional: true,
    defaultKey: 'ollama',
    keyHint: 'ollama (local placeholder)',
    keyPage: null,
    docs: 'https://docs.ollama.com/integrations/claude-code',
    models: { main: '', fast: '' },
    needsModel: true,
    env: { CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '1' },
    check: { path: '/v1/models', listsModels: true, dynamicBaseUrl: true }
  },
  {
    id: 'custom-anthropic',
    name: 'Other Anthropic-compatible API',
    category: 'gateway',
    engine: 'claude',
    region: 'Any',
    baseUrl: '',
    baseUrlHelp: 'The endpoint your provider or open-source proxy gives for Claude Code (ANTHROPIC_BASE_URL), for example Free Claude Code, 9Router, LiteLLM or vLLM.',
    keyVar: 'ANTHROPIC_AUTH_TOKEN',
    keyHint: '',
    keyPage: null,
    docs: 'https://code.claude.com/docs/en/llm-gateway',
    models: { main: '', fast: '' },
    probePath: '/v1/models',
    check: null
  },
  {
    id: 'openai',
    name: 'OpenAI API',
    engine: 'codex',
    region: 'Global',
    baseUrl: null,
    keyVar: 'CODEX_API_KEY',
    keyHint: 'sk-…',
    keyPage: 'https://platform.openai.com/api-keys',
    docs: 'https://learn.chatgpt.com/docs/non-interactive-mode',
    models: { main: '', fast: '' },
    check: { url: 'https://api.openai.com/v1/models', listsModels: true }
  },
  {
    id: 'kimi-codex',
    name: 'Kimi (Moonshot AI)',
    engine: 'codex',
    region: 'International',
    baseUrl: 'https://api.moonshot.ai/v1',
    keyVar: 'A2A_PROVIDER_API_KEY',
    keyHint: 'sk-…',
    keyPage: 'https://platform.kimi.ai/console/api-keys',
    docs: 'https://platform.kimi.ai/docs/guide/codex-kimi',
    models: { main: 'kimi-k3.1-pro', fast: '' },
    check: { url: 'https://api.moonshot.ai/v1/models', listsModels: true }
  },
  {
    id: 'minimax-codex',
    name: 'MiniMax',
    engine: 'codex',
    region: 'International',
    baseUrl: 'https://api.minimax.io/v1',
    keyVar: 'A2A_PROVIDER_API_KEY',
    keyHint: '',
    keyPage: 'https://platform.minimax.io/user-center/basic-information/interface-key',
    docs: 'https://platform.minimax.io/docs/m-plan/codex.md',
    models: { main: '', fast: '' },
    check: { url: 'https://api.minimax.io/v1/models', listsModels: true }
  },
  {
    id: 'openrouter-codex',
    name: 'OpenRouter',
    engine: 'codex',
    region: 'Global',
    baseUrl: 'https://openrouter.ai/api/v1',
    keyVar: 'A2A_PROVIDER_API_KEY',
    keyHint: 'sk-or-…',
    keyPage: 'https://openrouter.ai/settings/keys',
    docs: 'https://openrouter.ai/docs/cookbook/coding-agents/codex-cli',
    models: { main: '~openai/gpt-sol-latest', fast: '' },
    check: { url: 'https://openrouter.ai/api/v1/key', listsModels: false }
  },
  {
    id: 'groq',
    name: 'Groq',
    engine: 'codex',
    region: 'Global',
    baseUrl: 'https://api.groq.com/openai/v1',
    keyVar: 'A2A_PROVIDER_API_KEY',
    keyHint: 'gsk_…',
    keyPage: 'https://console.groq.com/keys',
    docs: 'https://console.groq.com/docs/responses-api',
    models: { main: '', fast: '' },
    check: null
  },
  {
    id: '9router-codex',
    name: '9Router (Codex / OpenAI)',
    category: 'gateway',
    engine: 'codex',
    region: 'Local',
    baseUrl: 'http://localhost:20128/v1',
    baseUrlHelp: 'Local smart router from decolua/9router OpenAI-compatible endpoint.',
    keyVar: 'A2A_PROVIDER_API_KEY',
    keyOptional: true,
    defaultKey: '9router',
    keyHint: 'The key from the 9Router dashboard',
    keyPage: 'http://localhost:20128',
    docs: 'https://github.com/decolua/9router',
    models: { main: '', fast: '' },
    needsModel: false,
    check: { path: '/models', keyPath: '/responses', listsModels: true, dynamicBaseUrl: true }
  },
  {
    id: 'omniroute-codex',
    name: 'OmniRoute (Codex)',
    category: 'gateway',
    engine: 'codex',
    region: 'Local',
    baseUrl: 'http://127.0.0.1:20128/v1',
    baseUrlHelp: 'Local gateway from cheaper-inference/OmniRoute. 9Router uses the same port, so change the port when both run on one computer.',
    keyVar: 'A2A_PROVIDER_API_KEY',
    keyHint: 'The key from Dashboard → API Keys',
    keyPage: 'http://127.0.0.1:20128',
    docs: 'https://github.com/cheaper-inference/OmniRoute/blob/main/docs/guides/CODEX-CLI-CONFIGURATION.md',
    models: { main: 'auto', fast: '' },
    check: { path: '/models', keyPath: '/responses', listsModels: true, dynamicBaseUrl: true }
  },
  {
    id: 'custom-openai',
    name: 'Other OpenAI Responses-compatible API',
    category: 'gateway',
    engine: 'codex',
    region: 'Any',
    baseUrl: '',
    baseUrlHelp: 'The base URL that ends before /responses, for example http://localhost:20128/v1 or https://api.example.com/v1. Codex only speaks the Responses API.',
    keyVar: 'A2A_PROVIDER_API_KEY',
    keyHint: '',
    keyPage: null,
    docs: 'https://learn.chatgpt.com/docs/config-file/config-reference',
    models: { main: '', fast: '' },
    probePath: '/models',
    check: null
  }
];

const BY_ID = new Map(SERVICES.map((service) => [service.id, service]));

const getService = (id) => BY_ID.get(id) || null;

const serviceNeedsModel = (service) => (
  service.needsModel !== undefined
    ? Boolean(service.needsModel)
    : (service.engine === 'codex' ? service.id !== 'openai' : service.id !== 'anthropic')
);

function publicService(service) {
  return {
    id: service.id,
    name: service.name,
    category: service.category || 'cloud',
    engine: service.engine,
    region: service.region,
    baseUrl: service.baseUrl,
    baseUrlHelp: service.baseUrlHelp || null,
    baseUrlRequired: service.baseUrl === '' || /\{/.test(service.baseUrl || ''),
    keyHint: service.keyHint || '',
    keyOptional: Boolean(service.keyOptional),
    defaultKey: service.defaultKey || null,
    keyPage: service.keyPage,
    docs: service.docs,
    models: service.models,
    needsModel: serviceNeedsModel(service),
    checksKey: Boolean(service.check),
    probeSupported: Boolean((service.check && service.check.dynamicBaseUrl) || service.probePath)
  };
}

const listServices = () => SERVICES.map(publicService);

const MANAGED_CLAUDE_ENV = [
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_FABLE_MODEL',
  'CLAUDE_CODE_SUBAGENT_MODEL', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY',
  'ANTHROPIC_CUSTOM_HEADERS', 'ANTHROPIC_BETAS'
];
const MANAGED_CODEX_ENV = ['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_ORGANIZATION', 'OPENAI_PROJECT', 'A2A_PROVIDER_API_KEY'];

function taskEnv(account, key, env) {
  const service = getService(account.apiKey.service);
  if (!service) throw new Error(`Unknown API service "${account.apiKey.service}"`);
  const baseUrl = account.apiKey.baseUrl || service.baseUrl;
  const main = account.model || service.models.main;
  const fast = account.apiKey.fastModel || service.models.fast || main;
  if (service.engine === 'claude') {
    for (const name of MANAGED_CLAUDE_ENV) delete env[name];
    if (baseUrl) {
      env.ANTHROPIC_BASE_URL = baseUrl;
      Object.assign(env, THIRD_PARTY_CLAUDE_ENV);
    }
    if (main) {
      env.ANTHROPIC_MODEL = main;
      env.ANTHROPIC_DEFAULT_OPUS_MODEL = main;
      env.ANTHROPIC_DEFAULT_SONNET_MODEL = main;
      env.ANTHROPIC_DEFAULT_FABLE_MODEL = main;
      env.CLAUDE_CODE_SUBAGENT_MODEL = main;
    }
    if (fast) env.ANTHROPIC_DEFAULT_HAIKU_MODEL = fast;
    Object.assign(env, service.env || {});
    env[service.keyVar] = key;
    if (env.CLAUDE_ENV_FILE && env.CLAUDE_ENV_FILE !== CLAUDE_ENV_FILE) env.A2A_OWN_CLAUDE_ENV_FILE = env.CLAUDE_ENV_FILE;
    env.CLAUDE_ENV_FILE = CLAUDE_ENV_FILE;
    return env;
  }
  for (const name of MANAGED_CODEX_ENV) delete env[name];
  env[service.keyVar] = key;
  return env;
}

function claudeTools(account) {
  const service = account.apiKey && getService(account.apiKey.service);
  if (!service || service.engine !== 'claude') return null;
  const baseUrl = account.apiKey.baseUrl || service.baseUrl;
  return baseUrl && new URL(baseUrl).hostname === XAI_HOST ? XAI_CLAUDE_TOOLS : null;
}

function hideKeyArgs(account) {
  const service = account && account.apiKey && getService(account.apiKey.service);
  if (!service || service.engine !== 'codex') return [];
  return ['-c', `shell_environment_policy.exclude=['${service.keyVar}']`, '-c', 'features.shell_snapshot=false'];
}

function knowsPrices(account) {
  const service = account && account.apiKey && getService(account.apiKey.service);
  return !service || !(account.apiKey.baseUrl || service.baseUrl);
}

const tomlString = (value) => JSON.stringify(String(value));

function codexConfig(account) {
  const service = getService(account.apiKey.service);
  if (!service || service.engine !== 'codex' || service.id === 'openai') return null;
  const lines = ['model_provider = "a2a"'];
  const main = account.model || service.models.main;
  if (main) lines.push(`model = ${tomlString(main)}`);
  lines.push(
    '',
    '[model_providers.a2a]',
    `name = ${tomlString(service.name)}`,
    `base_url = ${tomlString(account.apiKey.baseUrl || service.baseUrl)}`,
    `env_key = "${service.keyVar}"`,
    'wire_api = "responses"',
    ''
  );
  return lines.join('\n');
}

const LOCAL_TEST_URL = /^http:\/\/127\.0\.0\.1:\d{1,5}\//;

function resolveModelsUrl(baseUrl, defaultPath = '/v1/models') {
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!cleanBase) return null;
  if (defaultPath === '/v1/models' && /\/v1$/i.test(cleanBase)) return `${cleanBase}/models`;
  return `${cleanBase}${defaultPath}`;
}

function checkUrl(service, baseUrl) {
  if (service.check && service.check.dynamicBaseUrl) {
    return resolveModelsUrl(baseUrl || service.baseUrl, service.check.path || '/v1/models');
  }
  return LOCAL_TEST_URL.test(process.env.A2A_API_CHECK_URL || '') ? process.env.A2A_API_CHECK_URL : service.check.url;
}

function extractListedModels(body) {
  if (!body || typeof body !== 'object') return [];
  const rawList = Array.isArray(body.data)
    ? body.data
    : Array.isArray(body.models)
      ? body.models
      : [];
  return rawList
    .map((model) => {
      if (!model || typeof model !== 'object') return null;
      const id = typeof model.id === 'string' ? model.id : (typeof model.name === 'string' ? model.name : '');
      if (!id) return null;
      return { id, name: model.display_name || model.name || id };
    })
    .filter(Boolean);
}

async function refusesKey(url, headers, timeoutMs) {
  try {
    const { status } = await fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    return status === 401 || status === 403;
  } catch (err) {
    return false;
  }
}

async function probeEndpoint({ service, baseUrl, key, timeoutMs = 8000 }) {
  const effectiveBase = baseUrl || service.baseUrl;
  const targetPath = (service.check && service.check.path) || service.probePath || '/v1/models';
  const url = service.check && service.check.url && !service.check.dynamicBaseUrl
    ? checkUrl(service, effectiveBase)
    : resolveModelsUrl(effectiveBase, targetPath);
  if (!url) return { reachable: false, state: 'error', detail: `${service.name} needs a base URL to test.`, url: null, models: [], body: null };

  const effectiveKey = key || service.defaultKey || '';
  const headers = {};
  if (effectiveKey) {
    if (service.check && service.check.header === 'x-api-key') {
      headers['x-api-key'] = effectiveKey;
      headers['anthropic-version'] = '2023-06-01';
    } else {
      headers.Authorization = `Bearer ${effectiveKey}`;
      if (service.engine === 'claude') {
        headers['x-api-key'] = effectiveKey;
        headers['anthropic-version'] = '2023-06-01';
      }
    }
  }

  const started = Date.now();
  let res;
  try {
    res = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const localHint = service.category === 'gateway' ? ` Make sure ${service.name} is running at ${effectiveBase}.` : '';
    return {
      reachable: false,
      state: 'error',
      detail: `Could not reach ${service.name} at ${effectiveBase}.${localHint}`,
      url,
      models: [],
      body: null,
      latencyMs: Date.now() - started
    };
  }

  const latencyMs = Date.now() - started;
  if (res.status >= 300 && res.status < 400) {
    return {
      reachable: true,
      state: 'error',
      detail: `${service.name} answered with redirect HTTP ${res.status} at ${url}. Redirects are disabled for security.`,
      url,
      models: [],
      body: null,
      latencyMs
    };
  }
  if (res.ok) {
    let body = null;
    try {
      body = await res.json();
    } catch (err) {}
    if (body === null) {
      return {
        reachable: true,
        state: 'error',
        detail: `Something answered at ${url}, but not like ${service.name}. Check the address; another program may use it.`,
        url,
        models: [],
        body: null,
        latencyMs
      };
    }
    const keyPath = service.check && service.check.keyPath;
    if (keyPath && await refusesKey(`${url.slice(0, -'/models'.length)}${keyPath}`, headers, timeoutMs)) {
      const problem = key && key !== service.defaultKey ? 'does not accept this key' : 'wants a key';
      return {
        reachable: true,
        state: 'signed-out',
        detail: `${service.name} is running at ${effectiveBase}, but it ${problem}. Copy the key from its dashboard.`,
        url,
        models: [],
        body: null,
        latencyMs
      };
    }
    const models = extractListedModels(body);
    const countText = models.length ? ` (${models.length} model${models.length === 1 ? '' : 's'} discovered)` : '';
    return {
      reachable: true,
      state: 'signed-in',
      detail: `${service.name} responded at ${effectiveBase}${countText}.`,
      url,
      models,
      body,
      latencyMs
    };
  }
  if (res.status === 401 || res.status === 403) {
    return {
      reachable: true,
      state: 'signed-out',
      detail: `${service.name} rejected the API key at ${effectiveBase} (HTTP ${res.status}).`,
      url,
      models: [],
      body: null,
      latencyMs
    };
  }
  return {
    reachable: true,
    state: 'error',
    detail: `${service.name} answered HTTP ${res.status} at ${url}.`,
    url,
    models: [],
    body: null,
    latencyMs
  };
}

async function checkKey(account, key) {
  const service = getService(account.apiKey.service);
  if (!service) return { state: 'error', detail: `Unknown API service "${account.apiKey.service}"` };
  const ending = `ending in ${account.apiKey.last4}`;
  if (!key) return { state: 'signed-out', detail: 'No API key saved. Add one with Change key.' };
  if (service.check && service.check.dynamicBaseUrl) {
    const effectiveBase = account.apiKey.baseUrl || service.baseUrl;
    const probed = await probeEndpoint({ service, baseUrl: effectiveBase, key, timeoutMs: 10000 });
    return { state: probed.state, detail: probed.detail, body: probed.body };
  }
  if (account.apiKey.baseUrl) return { state: 'signed-in', detail: `${service.name} key ${ending} is saved for ${account.apiKey.baseUrl}. The first task proves it.` };
  if (!service.check) return { state: 'signed-in', detail: `${service.name} key ${ending} is saved. ${service.name} has no free check, so the first task proves it.` };
  const headers = service.check.header === 'x-api-key'
    ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
    : { Authorization: `Bearer ${key}` };
  let res;
  try {
    res = await fetch(checkUrl(service), { headers, redirect: 'manual', signal: AbortSignal.timeout(15000) });
  } catch (err) {
    return { state: 'error', detail: `Could not reach ${service.name} to check the key.` };
  }
  if (res.ok) {
    let body = null;
    try {
      body = await res.json();
    } catch (err) {}
    return { state: 'signed-in', detail: `${service.name} accepted the key ${ending}.`, body };
  }
  if (res.status === 401 || res.status === 403) return { state: 'signed-out', detail: `${service.name} rejected the key ${ending}. Replace it with Change key.` };
  return { state: 'error', detail: `${service.name} answered HTTP ${res.status} while checking the key.` };
}

function modelsFrom(service, body) {
  const suggested = [service.models.main, service.models.fast].filter(Boolean).map((id) => ({ id, name: id, description: `Suggested in the ${service.name} guide` }));
  const listed = (service.check && service.check.listsModels) || service.probePath
    ? extractListedModels(body)
    : [];
  const seen = new Set();
  return [...suggested, ...listed].filter((model) => !seen.has(model.id) && seen.add(model.id));
}

module.exports = { SERVICES, getService, listServices, serviceNeedsModel, taskEnv, claudeTools, hideKeyArgs, knowsPrices, codexConfig, checkKey, probeEndpoint, resolveModelsUrl, modelsFrom };
