'use strict';
// Registry, persistence, legacy migration, and fallback ordering for all AI explanation providers.
const { sha256 } = require('../walkthrough/evidence');

const PROVIDERS_KEY = 'agentReview.aiProviders';
const LEGACY_APPROVAL_KEY = 'agentReview.cliApproved';
const ENDPOINT_KEY = 'agentReview.endpoint';
const MODEL_KEY = 'agentReview.model';
const WORKSPACE_ENDPOINT_KEY = 'agentReview.automaticEndpoint';

const PROVIDER_IDS = ['agy', 'codex', 'claude', 'openai', 'editor'];
const CLI_IDS = ['agy', 'codex', 'claude'];
const DEFAULT_ORDER = ['agy', 'codex', 'claude', 'openai', 'editor'];

const PROVIDER_META = {
  agy: {
    id: 'agy',
    label: 'Antigravity',
    bin: 'agy',
    kind: 'cli',
    defaultModel: '',
    deepModel: '',
    isolation: 'Plan mode + sandbox · temp folder (read tools cannot be fully disabled) · story research: reads this project and the web, no writing or commands',
  },
  codex: {
    id: 'codex',
    label: 'Codex',
    bin: 'codex',
    kind: 'cli',
    defaultModel: '',
    deepModel: '',
    isolation: 'Read-only sandbox · ephemeral · no MCP/config · temp folder (reads not fully disabled) · story research: reads this project and the web, no writing',
  },
  claude: {
    id: 'claude',
    label: 'Claude Code',
    bin: 'claude',
    kind: 'cli',
    defaultModel: 'haiku',
    deepModel: 'sonnet',
    isolation: 'All tools off · no MCP/hooks/sessions · temp folder · story research: reads this project and the web, no writing or commands',
  },
  openai: {
    id: 'openai',
    label: 'OpenAI-compatible',
    kind: 'http',
    defaultModel: '',
    deepModel: '',
    isolation: 'HTTPS or loopback HTTP · no redirects · API key in SecretStorage',
  },
  editor: {
    id: 'editor',
    label: 'Editor model',
    kind: 'editor',
    defaultModel: '',
    deepModel: '',
    isolation: 'Uses VS Code / Cursor built-in language model API',
  },
};

const OPENAI_PRESETS = [
  { id: 'openai', label: 'OpenAI', endpoint: 'https://api.openai.com/v1/chat/completions', model: 'gpt-4o-mini' },
  { id: 'openrouter', label: 'OpenRouter', endpoint: 'https://openrouter.ai/api/v1/chat/completions', model: 'openai/gpt-4o-mini' },
  { id: 'ollama', label: 'Ollama', endpoint: 'http://127.0.0.1:11434/v1/chat/completions', model: 'qwen2.5-coder:7b' },
  { id: 'lmstudio', label: 'LM Studio', endpoint: 'http://127.0.0.1:1234/v1/chat/completions', model: 'local-model' },
];

const isProviderId = id => PROVIDER_IDS.includes(id);
const isCliId = id => CLI_IDS.includes(id);
const cleanText = (v, max = 300) => typeof v === 'string' ? v.trim().slice(0, max) : '';

function normalizeOrder(list) {
  const seen = new Set();
  const out = [];
  if (Array.isArray(list)) {
    for (const id of list) {
      if (isProviderId(id) && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  for (const id of DEFAULT_ORDER) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function endpointScopeFor(endpoint, model, roots) {
  return sha256(JSON.stringify([endpoint, model, [...(roots || [])].sort()]));
}

function defaultProvidersMap() {
  const map = {};
  for (const id of PROVIDER_IDS) {
    const entry = { enabled: false, model: '' };
    if (isCliId(id)) entry.binaryPath = '';
    map[id] = entry;
  }
  return map;
}

function readProviderConfig(globalState, workspaceState, roots = []) {
  const endpoint = cleanText(globalState?.get(ENDPOINT_KEY), 500);
  const model = cleanText(globalState?.get(MODEL_KEY), 128);
  const configured = !!(endpoint && model);
  const scope = endpointScopeFor(endpoint, model, roots);
  const authorized = configured && workspaceState?.get(WORKSPACE_ENDPOINT_KEY) === scope;
  const legacyApproval = globalState?.get(LEGACY_APPROVAL_KEY);
  const saved = globalState?.get(PROVIDERS_KEY);
  const hasSaved = !!(saved && typeof saved === 'object' && !Array.isArray(saved));

  let order = DEFAULT_ORDER.slice();
  let fallback = true;
  const providers = defaultProvidersMap();

  if (hasSaved) {
    order = normalizeOrder(saved.order);
    fallback = saved.fallback !== false;
    const raw = saved.providers && typeof saved.providers === 'object' ? saved.providers : {};
    for (const id of PROVIDER_IDS) {
      const p = raw[id] && typeof raw[id] === 'object' ? raw[id] : {};
      providers[id].enabled = !!p.enabled;
      providers[id].model = id === 'openai' ? model : cleanText(p.model, 128);
      if (isCliId(id)) providers[id].binaryPath = cleanText(p.binaryPath, 500);
    }
  } else {
    // Seamless read-only migration from legacy single-provider settings.
    providers.openai.model = model;
    const promoted = [];
    if (authorized) {
      providers.openai.enabled = true;
      promoted.push('openai');
    }
    if (isCliId(legacyApproval)) {
      providers[legacyApproval].enabled = true;
      promoted.push(legacyApproval);
    }
    order = normalizeOrder(promoted);
  }

  const enabledIds = order.filter(id => providers[id].enabled);
  const chain = fallback ? enabledIds : enabledIds.slice(0, 1);
  const cacheKey = sha256(JSON.stringify({
    hasSaved,
    order,
    fallback,
    providers,
    endpoint,
    model,
    authorized,
    legacyApproval: legacyApproval || '',
  }));

  return {
    endpoint,
    model,
    configured,
    scope,
    authorized,
    approval: legacyApproval,
    hasSaved,
    order,
    fallback,
    providers,
    enabledIds,
    chain,
    cacheKey,
  };
}

function serializeProviderConfig(cfg) {
  const providers = {};
  for (const id of PROVIDER_IDS) {
    const p = cfg.providers?.[id] || {};
    const entry = { enabled: !!p.enabled, model: id === 'openai' ? '' : cleanText(p.model, 128) };
    if (isCliId(id)) entry.binaryPath = cleanText(p.binaryPath, 500);
    providers[id] = entry;
  }
  return {
    order: normalizeOrder(cfg.order),
    fallback: cfg.fallback !== false,
    providers,
  };
}

function activeDefaultLabel(cfg) {
  const id = cfg?.chain?.[0];
  if (!id) return null;
  if (id === 'openai') return cfg.model ? `${cfg.model} (${cfg.endpoint})` : PROVIDER_META.openai.label;
  return PROVIDER_META[id]?.label || id;
}

module.exports = {
  PROVIDERS_KEY,
  LEGACY_APPROVAL_KEY,
  ENDPOINT_KEY,
  MODEL_KEY,
  WORKSPACE_ENDPOINT_KEY,
  PROVIDER_IDS,
  CLI_IDS,
  DEFAULT_ORDER,
  PROVIDER_META,
  OPENAI_PRESETS,
  isProviderId,
  isCliId,
  normalizeOrder,
  endpointScopeFor,
  readProviderConfig,
  serializeProviderConfig,
  activeDefaultLabel,
};
