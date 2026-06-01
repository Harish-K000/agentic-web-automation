/**
 * LLM API communication module (Refactored with Provider Pattern)
 * Handles API calls, streaming responses, and configuration.
 */

import { filterClaudeOnlyTools, getToolsForUrl } from '../../tools/definitions.js';
import { buildSystemPrompt } from './system-prompt.js';
import { DOMAIN_SKILLS } from './domain-skills.js';
import { createProvider } from './providers/provider-factory.js';
import { getAccessToken, refreshAccessToken } from './oauth-manager.js';
import { proxyApiCall, isRelayConnected } from './relay-client.js';

// Configuration (loaded from storage)
// Default: Claude via Claude Code CLI OAuth credentials (reads ~/.claude/.credentials.json).
// The relay proxy (ws://localhost:7862) injects the impersonation headers that browsers
// cannot set due to CORS (Authorization: Bearer, user-agent: claude-code/..., x-app: cli).
// To override, change these values in the extension settings UI.
let config = {
  apiBaseUrl: 'https://api.anthropic.com/v1/messages',
  apiKey: '',           // empty — OAuth supplies the token
  model: 'claude-haiku-4-5-20251001',
  provider: 'anthropic',
  authMethod: 'oauth',  // use Claude Code CLI credentials from ~/.claude/.credentials.json
  maxTokens: 8192,
  maxSteps: 0,
  agentDefaultConfig: null,
};

// Abort controller for cancellation
let abortController = null;

// API call counter for debugging
let apiCallCounter = 0;

// Haiku 4.5 pricing (USD per token). Used for per-call cost logging.
function calcApiCostUsd(usage) {
  if (!usage) return '0.000000';
  return (
    (usage.input_tokens || 0) * 0.80 / 1_000_000 +
    (usage.output_tokens || 0) * 4.00 / 1_000_000 +
    (usage.cache_creation_input_tokens || 0) * 1.00 / 1_000_000 +
    (usage.cache_read_input_tokens || 0) * 0.08 / 1_000_000
  ).toFixed(6);
}

// Native host port for OAuth proxy (reused across API calls)
let nativeHostPort = null;

/**
 * Load configuration from storage
 */
export async function loadConfig() {
  const stored = await chrome.storage.local.get([
    'apiBaseUrl', 'apiKey', 'model', 'maxSteps', 'maxTokens',
    'providerKeys', 'customModels', 'currentModelIndex', 'userSkills', 'authMethod',
    'provider', 'agentDefaultConfig'
  ]);
  config = { ...config, ...stored };

  // Include built-in skills for UI display
  config.builtInSkills = DOMAIN_SKILLS.map(s => ({ domain: s.domain, skill: s.skill }));
  config.userSkills = stored.userSkills || [];

  return config;
}

/**
 * Get current config
 */
export function getConfig() {
  return config;
}

/**
 * Update config
 */
export function setConfig(newConfig) {
  config = { ...config, ...newConfig };
}

function getProviderName(callConfig) {
  return createProvider(callConfig.apiBaseUrl || '', callConfig).getName();
}

function getToolsForProvider(currentUrl, provider, disableTools = false) {
  if (disableTools) return [];
  const tools = getToolsForUrl(currentUrl);
  return provider.isClaudeModel() ? tools : filterClaudeOnlyTools(tools);
}

function resolveConfigWithTier(baseConfig, modelTier) {
  if (!modelTier) return baseConfig;
  if (MODEL_TIER_MAP[modelTier]) return { ...baseConfig, model: MODEL_TIER_MAP[modelTier] };
  return baseConfig;
}

export function resolveAgentDefaultConfig(baseConfig = config) {
  if (baseConfig?.agentDefaultConfig?.model && baseConfig?.agentDefaultConfig?.apiBaseUrl) {
    return { ...baseConfig.agentDefaultConfig };
  }
  return {
    provider: 'anthropic',
    model: MODEL_TIER_MAP.fast,
    apiBaseUrl: baseConfig.apiBaseUrl,
    apiKey: baseConfig.apiKey,
    authMethod: baseConfig.authMethod,
    name: 'haiku 4.5',
  };
}

/**
 * Get API headers based on the provider endpoint and auth method
 * Supports both OAuth tokens and API keys
 */
async function getApiHeadersForConfig(callConfig) {
  // Create provider to get base headers (Anthropic-specific headers, etc.)
  const provider = createProvider(callConfig.apiBaseUrl || '', callConfig);
  const providerHeaders = await provider.getHeaders();

  // OAuth only applies to Anthropic - don't add OAuth headers to other providers
  const isAnthropic = provider.getName() === 'anthropic';

  // Check if using OAuth authentication (only for Anthropic)
  if (isAnthropic && callConfig.authMethod === 'oauth') {
    const accessToken = await getAccessToken();

    if (accessToken) {
      // Use OAuth Bearer token instead of x-api-key
      // Remove x-api-key if present and add Authorization header
      const { 'x-api-key': _, ...headersWithoutApiKey } = providerHeaders;

      return {
        ...headersWithoutApiKey,
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      };
    }

    // OAuth configured but no token - fall back to API key
    console.warn('OAuth configured but no token available, falling back to API key');
  }

  // Use API key (provider-based)
  return providerHeaders;
}

export async function getApiHeaders() {
  return getApiHeadersForConfig(config);
}

/**
 * Create a new abort controller for task cancellation
 */
export function createAbortController() {
  abortController = new AbortController();
  return abortController;
}

/**
 * Get current abort controller
 */
export function getAbortController() {
  return abortController;
}

/**
 * Abort current request
 */
export function abortRequest() {
  if (abortController) {
    abortController.abort();
    abortController = null;
  }
}

/**
 * Reset API call counter (called at start of each task)
 */
export function resetApiCallCounter() {
  apiCallCounter = 0;
}

/**
 * Get current API call count
 */
export function getApiCallCount() {
  return apiCallCounter;
}

/**
 * Check if the current provider is Claude (Anthropic)
 * Used to conditionally enable Claude-specific features like update_plan
 */
export function isClaudeProvider() {
  const provider = createProvider(config.apiBaseUrl || '', config);
  return provider.isClaudeModel();
}

/**
 * Model tier mapping - maps tier names to specific model IDs
 * This allows agents to request "smart" or "fast" without knowing exact model names
 */
const MODEL_TIER_MAP = {
  fast: 'claude-haiku-4-5-20251001',      // Quick, cheap - good for browser execution
  smart: 'claude-sonnet-4-20250514',      // Balanced - good for planning, analysis
  powerful: 'claude-opus-4-5-20251101',   // Best quality - good for complex reasoning
};

function buildEffectiveConfig(overrides = {}) {
  return { ...config, ...overrides };
}

/**
 * Build the exact provider request payload without sending it.
 *
 * This is a dry-run test hook for inspecting what the LLM would receive:
 * system prompt, message history, available tool schemas, provider-specific
 * message/tool conversion, model, URL, and streaming flag.
 *
 * It intentionally does not call loadConfig(), fetch(), relay, or native host.
 * Pass configOverride when running outside the extension storage context.
 */
export function buildLLMRequestPayloadPreview({
  messages = [],
  currentUrl = null,
  useStreaming = false,
  configOverride = {},
  modelOverride = null,
  disableTools = false,
  includeToolNames = null,
  excludeToolNames = null,
} = {}) {
  const effectiveConfig = buildEffectiveConfig({
    ...configOverride,
    ...(modelOverride ? { model: modelOverride } : {}),
  });
  effectiveConfig.disableTools = disableTools === true;

  const provider = createProvider(effectiveConfig.apiBaseUrl || '', effectiveConfig);
  const isClaudeModel = provider.isClaudeModel();
  const systemPrompt = buildSystemPrompt({ isClaudeModel });
  let tools = getToolsForProvider(currentUrl, provider, effectiveConfig.disableTools);
  if (Array.isArray(includeToolNames) && includeToolNames.length > 0) {
    const include = new Set(includeToolNames);
    tools = tools.filter(tool => include.has(tool.name));
  }
  if (Array.isArray(excludeToolNames) && excludeToolNames.length > 0) {
    const exclude = new Set(excludeToolNames);
    tools = tools.filter(tool => !exclude.has(tool.name));
  }
  const requestBody = provider.buildRequestBody(messages, systemPrompt, tools, useStreaming);
  const apiUrl = provider.buildUrl(useStreaming);

  return {
    provider: provider.getName(),
    isClaudeModel,
    model: effectiveConfig.model,
    apiUrl,
    useStreaming,
    currentUrl,
    toolCount: tools.length,
    toolNames: tools.map(tool => tool.name),
    systemPrompt,
    tools,
    messages,
    requestBody,
  };
}

/**
 * Simple LLM API call (for quick tasks like summarization, find tool, etc.)
 * Routes through native host to use keychain credentials (same as streaming API).
 *
 * Supports two call signatures:
 * 1. callLLMSimple(prompt) - simple string prompt
 * 2. callLLMSimple({ messages, modelTier, system, configOverride }) - full messages array with options
 *
 * modelTier: "fast" (Haiku), "smart" (Sonnet), "powerful" (Opus)
 * If modelTier not specified, uses user's configured default model.
 *
 * Returns the full API response when using messages array, or just text when using string prompt.
 */
export async function callLLMSimple(promptOrOptions) {
  await loadConfig();

  // Support both call signatures
  let messages;
  let modelTier;
  let returnFullResponse = false;
  let configOverride;

  let system;

  if (typeof promptOrOptions === 'object' && promptOrOptions.messages) {
    // New signature: { messages, maxTokens, modelTier, system }
    messages = promptOrOptions.messages;
    modelTier = promptOrOptions.modelTier;
    system = promptOrOptions.system;
    configOverride = promptOrOptions.configOverride;
    returnFullResponse = true;
  } else {
    // Legacy signature: (prompt, maxTokens)
    messages = [{ role: 'user', content: promptOrOptions }];
  }

  let effectiveConfig = buildEffectiveConfig(configOverride || {});
  effectiveConfig = resolveConfigWithTier(effectiveConfig, modelTier);
  const provider = createProvider(effectiveConfig.apiBaseUrl || '', effectiveConfig);
  const useAnthropicOAuth = effectiveConfig.authMethod === 'oauth';

  if (modelTier) {
    console.log(`[API] callLLMSimple: Using model tier "${modelTier}" → ${effectiveConfig.model}`);
  }

  const systemPrompt = system || 'You are a helpful assistant. Be concise and direct in your responses.';

  if (useAnthropicOAuth) {
    const requestBody = provider.buildRequestBody(messages, systemPrompt, [], true);
    const apiUrl = provider.buildUrl(true);

    let result;
    if (isRelayConnected()) {
      try {
        console.log('[API] callLLMSimple: Routing through relay proxy');
        result = await callLLMSimpleViaRelayProxy(apiUrl, requestBody);
      } catch (relayErr) {
        console.log('[API] callLLMSimple: Relay failed, trying native host:', relayErr.message);
        result = await callLLMSimpleViaProxy(apiUrl, requestBody);
      }
    } else {
      console.log('[API] callLLMSimple: Routing through native host');
      result = await callLLMSimpleViaProxy(apiUrl, requestBody);
    }

    if (returnFullResponse) {
      return result;
    }
    return result.content?.find(b => b.type === 'text')?.text || '';
  }

  const requestBody = provider.buildRequestBody(messages, systemPrompt, [], false);
  const apiUrl = provider.buildUrl(false);
  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: await getApiHeadersForConfig(effectiveConfig),
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    throw new Error(parseErrorResponse(await response.text(), response.status));
  }

  const result = provider.normalizeResponse(await response.json());
  if (returnFullResponse) {
    return result;
  }
  return result.content?.find(b => b.type === 'text')?.text || '';
}

/**
 * Make API call through native host proxy
 * Handles both streaming and non-streaming responses.
 * Uses keychain credentials (same as browser agent).
 * @private
 */
async function callLLMSimpleViaProxy(apiUrl, requestBody) {
  const TIMEOUT_MS = 90000; // 90 second timeout

  return new Promise((resolve, reject) => {
    const port = getNativeHostPort();
    let settled = false;

    // Streaming state (for stream: true requests)
    let streamResult = { content: [], stop_reason: null, usage: null };
    let currentTextBlock = null;

    const timeoutId = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('LLM request timed out after 90 seconds'));
      }
    }, TIMEOUT_MS);

    const messageListener = (message) => {
      if (settled) return;

      if (message.type === 'stream_chunk') {
        // Streaming response — accumulate text
        const event = message.data;

        if (event.type === 'content_block_start' && event.content_block?.type === 'text') {
          currentTextBlock = { type: 'text', text: '' };
        } else if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta' && currentTextBlock) {
          currentTextBlock.text += event.delta.text;
        } else if (event.type === 'content_block_stop' && currentTextBlock) {
          streamResult.content.push(currentTextBlock);
          currentTextBlock = null;
        } else if (event.type === 'message_delta') {
          streamResult.stop_reason = event.delta?.stop_reason;
          streamResult.usage = event.usage;
        }
      } else if (message.type === 'stream_end') {
        // Streaming complete
        settled = true;
        clearTimeout(timeoutId);
        port.onMessage.removeListener(messageListener);
        resolve(streamResult);
      } else if (message.type === 'api_response') {
        // Non-streaming response
        settled = true;
        clearTimeout(timeoutId);
        port.onMessage.removeListener(messageListener);

        if (message.status !== 200) {
          reject(new Error(`API error: ${message.status} - ${message.body?.substring(0, 200)}`));
          return;
        }

        try {
          const parsed = JSON.parse(message.body);
          resolve(parsed);
        } catch (e) {
          reject(new Error(`Failed to parse API response: ${e.message}`));
        }
      } else if (message.type === 'api_error') {
        settled = true;
        clearTimeout(timeoutId);
        port.onMessage.removeListener(messageListener);
        reject(new Error(message.error || 'API call failed'));
      } else if (message.type === 'tokens_refreshed') {
        // Token refreshed, native host will retry — just wait
        console.log('[API] callLLMSimpleViaProxy: Tokens refreshed, waiting for retry');
      }
    };

    port.onMessage.addListener(messageListener);

    // Send request to native host
    port.postMessage({
      type: 'proxy_api_call',
      data: {
        url: apiUrl,
        method: 'POST',
        headers: {},
        body: JSON.stringify(requestBody)
      }
    });
  });
}

/**
 * Get or create persistent native host connection for OAuth proxy
 * @private
 */
function getNativeHostPort() {
  if (!nativeHostPort || !nativeHostPort.name) {
    console.log('[API] Creating new native host connection for OAuth proxy');
    nativeHostPort = chrome.runtime.connectNative('com.hanzi_browse.oauth_host');

    // Listen for token refresh events
    nativeHostPort.onMessage.addListener(async (message) => {
      if (message.type === 'tokens_refreshed') {
        console.log('[API] OAuth tokens were refreshed by native host');
        // Update extension storage with new tokens
        await chrome.storage.local.set({
          oauthAccessToken: message.credentials.accessToken,
          oauthRefreshToken: message.credentials.refreshToken,
          oauthExpiresAt: message.credentials.expiresAt
        });
        console.log('[API] Extension storage updated with refreshed tokens');
      }
    });

    nativeHostPort.onDisconnect.addListener(() => {
      console.log('[API] Native host disconnected');
      nativeHostPort = null;
    });
  }

  return nativeHostPort;
}

/**
 * Make streaming API call through WebSocket relay proxy.
 * The relay adds Claude Code impersonation headers that browsers can't set.
 * Used for the main agent loop (callLLM) with OAuth credentials.
 * @private
 */
async function callLLMThroughRelayProxy(messages, onTextChunk = null, log = () => {}, currentUrl = null, callConfig = config) {
  const provider = createProvider(callConfig.apiBaseUrl || '', callConfig);
  const isClaudeModel = provider.isClaudeModel();
  const systemPrompt = buildSystemPrompt({ isClaudeModel });
  const tools = getToolsForProvider(currentUrl, provider, callConfig.disableTools);

  // Always stream for OAuth (required by Claude Code credentials)
  const requestBody = provider.buildRequestBody(messages, systemPrompt, tools, true);
  const apiUrl = provider.buildUrl(true);
  const requestBodyStr = JSON.stringify(requestBody);

  apiCallCounter++;
  const callNumber = apiCallCounter;
  const startTime = Date.now();

  // Accumulate streaming response
  let streamResult = { content: [], stop_reason: null, usage: null };
  let currentTextBlock = null;
  let currentToolUse = null;

  const onChunk = (event) => {
    if (event.type === 'content_block_start') {
      if (event.content_block?.type === 'text') {
        currentTextBlock = { type: 'text', text: '' };
      } else if (event.content_block?.type === 'tool_use') {
        currentToolUse = {
          type: 'tool_use',
          id: event.content_block.id,
          name: event.content_block.name,
          input: {}
        };
      }
    } else if (event.type === 'content_block_delta') {
      if (event.delta?.type === 'text_delta' && currentTextBlock) {
        currentTextBlock.text += event.delta.text;
        if (onTextChunk) onTextChunk(event.delta.text);
      } else if (event.delta?.type === 'input_json_delta' && currentToolUse) {
        currentToolUse._inputJson = (currentToolUse._inputJson || '') + event.delta.partial_json;
      }
    } else if (event.type === 'content_block_stop') {
      if (currentTextBlock) {
        streamResult.content.push(currentTextBlock);
        currentTextBlock = null;
      } else if (currentToolUse) {
        try {
          currentToolUse.input = JSON.parse(currentToolUse._inputJson || '{}');
        } catch (e) {
          currentToolUse.input = {};
        }
        delete currentToolUse._inputJson;
        streamResult.content.push(currentToolUse);
        currentToolUse = null;
      }
    } else if (event.type === 'message_delta') {
      streamResult.stop_reason = event.delta?.stop_reason;
      streamResult.usage = event.usage;
    }
  };

  await proxyApiCall(apiUrl, requestBodyStr, onChunk);

  const duration = Date.now() - startTime;
  await log('API', `#${callNumber} ${callConfig.model} → ${streamResult.stop_reason} (relay)`, {
    model: callConfig.model,
    messages: messages.length,
    stopReason: streamResult.stop_reason,
    tokens: streamResult.usage,
    costUsd: calcApiCostUsd(streamResult.usage),
    duration: `${duration}ms`,
  });

  return streamResult;
}

/**
 * Simple LLM call through relay proxy (no tools, for callLLMSimple).
 * Always streams since Claude Code OAuth requires it.
 * @private
 */
async function callLLMSimpleViaRelayProxy(apiUrl, requestBody) {
  // Always stream for OAuth
  const body = { ...requestBody, stream: true };

  let streamResult = { content: [], stop_reason: null, usage: null };
  let currentTextBlock = null;

  const onChunk = (event) => {
    if (event.type === 'content_block_start' && event.content_block?.type === 'text') {
      currentTextBlock = { type: 'text', text: '' };
    } else if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta' && currentTextBlock) {
      currentTextBlock.text += event.delta.text;
    } else if (event.type === 'content_block_stop' && currentTextBlock) {
      streamResult.content.push(currentTextBlock);
      currentTextBlock = null;
    } else if (event.type === 'message_delta') {
      streamResult.stop_reason = event.delta?.stop_reason;
      streamResult.usage = event.usage;
    }
  };

  await proxyApiCall(apiUrl, JSON.stringify(body), onChunk, 90000);
  return streamResult;
}

/**
 * Make API call through native messaging proxy (for OAuth)
 * Includes automatic retry on stream stalls
 * @private
 */
async function callLLMThroughProxy(messages, onTextChunk = null, log = () => {}, currentUrl = null, callConfig = config) {
  const MAX_RETRIES = 2;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await callLLMThroughProxyOnce(messages, onTextChunk, log, currentUrl, callConfig);
    } catch (err) {
      const isRetryable = err.message.includes('Stream stalled') ||
                          err.message.includes('timed out') ||
                          err.message.includes('no data received');

      if (isRetryable && attempt < MAX_RETRIES) {
        console.log(`[API] Attempt ${attempt} failed: ${err.message}. Retrying...`);
        await log('RETRY', `API retry ${attempt}/${MAX_RETRIES}`, { error: err.message });
        continue;
      }
      throw err;
    }
  }
}

/**
 * Single attempt at making API call through proxy
 * @private
 */
async function callLLMThroughProxyOnce(messages, onTextChunk = null, log = () => {}, currentUrl = null, callConfig = config) {
  const provider = createProvider(callConfig.apiBaseUrl || '', callConfig);
  const isClaudeModel = provider.isClaudeModel();
  const systemPrompt = buildSystemPrompt({ isClaudeModel });
  const useStreaming = onTextChunk !== null;

  // Filter tools based on current URL (hides domain-specific tools on non-matching sites)
  // Always use getToolsForUrl to ensure _domains property is stripped (API rejects unknown properties)
  const tools = getToolsForProvider(currentUrl, provider, callConfig.disableTools);

  const requestBody = provider.buildRequestBody(messages, systemPrompt, tools, useStreaming);
  const apiUrl = provider.buildUrl(useStreaming);
  const requestBodyStr = JSON.stringify(requestBody);

  apiCallCounter++;
  const callNumber = apiCallCounter;
  const startTime = Date.now();

  // Extension-side timeout as safety net (native host has its own timeout too)
  const PROXY_TIMEOUT_MS = 150000; // 2.5 minutes

  const apiPromise = new Promise((resolve, reject) => {
    const port = getNativeHostPort();

    // Accumulate streaming response
    let streamResult = {
      content: [],
      stop_reason: null,
      usage: null
    };
    let currentTextBlock = null;
    let currentToolUse = null;

    const messageListener = async (message) => {
      if (message.type === 'stream_chunk') {
        const event = message.data;

        // Handle different SSE event types
        if (event.type === 'content_block_start') {
          if (event.content_block?.type === 'text') {
            currentTextBlock = { type: 'text', text: '' };
          } else if (event.content_block?.type === 'tool_use') {
            currentToolUse = {
              type: 'tool_use',
              id: event.content_block.id,
              name: event.content_block.name,
              input: {}
            };
          }
        } else if (event.type === 'content_block_delta') {
          if (event.delta?.type === 'text_delta' && currentTextBlock) {
            currentTextBlock.text += event.delta.text;
            if (onTextChunk) onTextChunk(event.delta.text);
          } else if (event.delta?.type === 'input_json_delta' && currentToolUse) {
            // Accumulate JSON string for tool input
            currentToolUse._inputJson = (currentToolUse._inputJson || '') + event.delta.partial_json;
          }
        } else if (event.type === 'content_block_stop') {
          if (currentTextBlock) {
            streamResult.content.push(currentTextBlock);
            currentTextBlock = null;
          } else if (currentToolUse) {
            try {
              currentToolUse.input = JSON.parse(currentToolUse._inputJson || '{}');
            } catch (e) {
              currentToolUse.input = {};
            }
            delete currentToolUse._inputJson;
            streamResult.content.push(currentToolUse);
            currentToolUse = null;
          }
        } else if (event.type === 'message_delta') {
          streamResult.stop_reason = event.delta?.stop_reason;
          streamResult.usage = event.usage;
        }
      } else if (message.type === 'stream_end') {
        port.onMessage.removeListener(messageListener);
        const duration = Date.now() - startTime;

        await log('API', `#${callNumber} ${callConfig.model} → ${streamResult.stop_reason}`, {
          model: callConfig.model,
          messages: messages.length,
          stopReason: streamResult.stop_reason,
          tokens: streamResult.usage,
          costUsd: calcApiCostUsd(streamResult.usage),
          duration: `${duration}ms`,
        });

        resolve(streamResult);
      } else if (message.type === 'api_response') {
        port.onMessage.removeListener(messageListener);

        if (message.status !== 200) {
          const errorMessage = parseErrorResponse(message.body, message.status);
          reject(new Error(errorMessage));
          return;
        }

        try {
          const result = JSON.parse(message.body);
          const duration = Date.now() - startTime;

          await log('API', `#${callNumber} ${callConfig.model} → ${result.stop_reason}`, {
            model: callConfig.model,
            messages: messages.length,
            stopReason: result.stop_reason,
            tokens: result.usage,
            costUsd: calcApiCostUsd(result.usage),
            duration: `${duration}ms`,
          });

          resolve(result);
        } catch (err) {
          reject(new Error(`Failed to parse API response: ${err.message}`));
        }
      } else if (message.type === 'api_error') {
        port.onMessage.removeListener(messageListener);
        reject(new Error(message.error));
      }
    };

    port.onMessage.addListener(messageListener);

    // Send request to native host
    port.postMessage({
      type: 'proxy_api_call',
      data: {
        url: apiUrl,
        method: 'POST',
        headers: {},
        body: requestBodyStr
      }
    });
  });

  // Wrap with timeout
  const timeoutPromise = new Promise((_, reject) => {
    setTimeout(() => {
      reject(new Error(`Proxy request timed out after ${PROXY_TIMEOUT_MS / 1000} seconds`));
    }, PROXY_TIMEOUT_MS);
  });

  return Promise.race([apiPromise, timeoutPromise]);
}

/**
 * Simple LLM call through proxy WITHOUT tools
 * Used by MCP for Planning Agent, Explorer Agent, etc.
 * Routes through native host which uses keychain credentials.
 *
 * @param {Array} messages - Conversation messages
 * @param {number} maxTokens - Maximum tokens in response
 * @returns {Promise<Object>} Full API response
 */
export async function callLLMSimpleViaProxyNoTools(messages, maxTokens = 2000) {
  await loadConfig();

  const PROXY_TIMEOUT_MS = 60000; // 60 seconds for simple requests

  // Build simple request body without tools
  const requestBody = {
    model: config.model,
    max_tokens: maxTokens,
    messages: messages,
    stream: false,  // Non-streaming for simple requests
  };

  const apiUrl = 'https://api.anthropic.com/v1/messages';
  const requestBodyStr = JSON.stringify(requestBody);

  console.log('[API] callLLMSimpleViaProxyNoTools: Sending request without tools');

  const apiPromise = new Promise((resolve, reject) => {
    const port = getNativeHostPort();
    let settled = false;

    const messageListener = (message) => {
      if (settled) return;

      if (message.type === 'api_response') {
        settled = true;
        port.onMessage.removeListener(messageListener);

        if (message.status !== 200) {
          reject(new Error(`API error: ${message.status} - ${message.body?.substring(0, 200)}`));
          return;
        }

        try {
          const result = JSON.parse(message.body);
          console.log('[API] callLLMSimpleViaProxyNoTools: Got response', {
            stopReason: result.stop_reason,
            contentBlocks: result.content?.length,
            usage: result.usage
          });
          resolve(result);
        } catch (err) {
          reject(new Error(`Failed to parse API response: ${err.message}`));
        }
      } else if (message.type === 'api_error') {
        settled = true;
        port.onMessage.removeListener(messageListener);
        reject(new Error(message.error || 'API call failed'));
      } else if (message.type === 'tokens_refreshed') {
        // Token was refreshed, native host will retry - just wait
        console.log('[API] callLLMSimpleViaProxyNoTools: Tokens refreshed, waiting for retry');
      }
    };

    port.onMessage.addListener(messageListener);

    // Send request to native host
    port.postMessage({
      type: 'proxy_api_call',
      data: {
        url: apiUrl,
        method: 'POST',
        headers: {},
        body: requestBodyStr
      }
    });
  });

  // Wrap with timeout
  const timeoutPromise = new Promise((_, reject) => {
    setTimeout(() => {
      reject(new Error(`Simple LLM request timed out after ${PROXY_TIMEOUT_MS / 1000} seconds`));
    }, PROXY_TIMEOUT_MS);
  });

  return Promise.race([apiPromise, timeoutPromise]);
}

/**
 * Main LLM API call with tools and streaming support
 * @param {Array} messages - Conversation messages
 * @param {Function|null} onTextChunk - Callback for streaming text chunks
 * @param {Function} log - Logging function
 * @param {string|null} currentUrl - Current tab URL (used to filter domain-specific tools)
 * @param {AbortSignal|null} externalSignal - Optional abort signal (e.g., per-session abort for MCP tasks)
 */
export async function callLLM(messages, onTextChunk = null, log = () => {}, currentUrl = null, externalSignal = null, options = {}) {
  await loadConfig();

  const effectiveConfig = buildEffectiveConfig({
    ...(options.configOverride || {}),
    ...(options.modelOverride ? { model: options.modelOverride } : {}),
  });

  // When disableTools is set (e.g. conversation compaction), the model must return a plain
  // text summary — not call tools. Passing the tool schema makes the model invoke tools
  // instead, which yields empty text and breaks compaction. Carry the flag on the config so
  // the relay/proxy/direct paths all see it.
  effectiveConfig.disableTools = options.disableTools === true;

  console.log('[API] Config loaded:', {
    apiBaseUrl: effectiveConfig.apiBaseUrl,
    model: effectiveConfig.model,
    hasApiKey: !!effectiveConfig.apiKey,
    apiKeyPrefix: effectiveConfig.apiKey ? effectiveConfig.apiKey.substring(0, 10) + '...' : 'none',
  });
  await log('API_CONFIG', 'Resolved LLM config', {
    apiBaseUrl: effectiveConfig.apiBaseUrl,
    model: effectiveConfig.model,
    hasApiKey: !!effectiveConfig.apiKey,
    apiKeyPrefix: effectiveConfig.apiKey ? effectiveConfig.apiKey.substring(0, 10) + '...' : 'none',
  });

  const provider = createProvider(effectiveConfig.apiBaseUrl || '', effectiveConfig);
  const useStreaming = onTextChunk !== null;
  const signal = externalSignal || abortController?.signal;

  // OAuth calls require Claude Code impersonation headers (user-agent, x-app: cli) that browsers
  // can't set due to CORS. Route through relay proxy first, fall back to native host on failure.
  if (effectiveConfig.authMethod === 'oauth') {
    try {
      return await callLLMThroughRelayProxy(messages, onTextChunk, log, currentUrl, effectiveConfig);
    } catch (relayErr) {
      console.log('[API] Relay proxy failed, trying native host:', relayErr.message);
      return await callLLMThroughProxy(messages, onTextChunk, log, currentUrl, effectiveConfig);
    }
  }

  // Direct path: API key auth via fetch (Anthropic, Bedrock Claude/Kimi, or DeepSeek).
  // The provider decides whether it's a Claude model (Kimi-on-Bedrock and DeepSeek are not).
  const activeProvider = provider;
  const activeSystemPrompt = buildSystemPrompt({ isClaudeModel: activeProvider.isClaudeModel() });
  const activeTools = getToolsForProvider(currentUrl, activeProvider, effectiveConfig.disableTools);
  const activeRequestBody = activeProvider.buildRequestBody(messages, activeSystemPrompt, activeTools, useStreaming);
  const activeApiUrl = activeProvider.buildUrl(useStreaming);

  const timeoutMs = 120000;
  const timeoutController = new AbortController();
  const timeoutId = setTimeout(() => timeoutController.abort(), timeoutMs);

  // Combine user abort signal with timeout — both should cancel the request
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutController.signal])
    : timeoutController.signal;
  const requestBodyStr = JSON.stringify(activeRequestBody);

  const makeRequest = async (headers) => {
    return await fetch(activeApiUrl, {
      method: 'POST',
      headers: headers,
      body: requestBodyStr,
      signal: combinedSignal,
    });
  };

  try {
    apiCallCounter++;
    const callNumber = apiCallCounter;
    const startTime = Date.now();

    let headers = await getApiHeadersForConfig(effectiveConfig);
    let response = await makeRequest(headers);

    // Handle 401 - try refreshing OAuth token and retry once
    if (response.status === 401 && effectiveConfig.authMethod === 'oauth') {
      console.log('[API] callLLM got 401, attempting token refresh...');
      let refreshFailed = false;
      let refreshErrorMsg = null;

      try {
        const tokens = await refreshAccessToken();
        if (tokens) {
          await chrome.storage.local.set({
            oauthAccessToken: tokens.accessToken,
            oauthRefreshToken: tokens.refreshToken,
            oauthExpiresAt: Date.now() + (tokens.expiresIn * 1000)
          });
          headers = await getApiHeadersForConfig(effectiveConfig);
          response = await makeRequest(headers);
          console.log('[API] Token refresh successful, retried request');
        } else {
          refreshFailed = true;
          refreshErrorMsg = 'Token refresh returned null';
        }
      } catch (refreshError) {
        refreshFailed = true;
        refreshErrorMsg = refreshError.message || 'Unknown refresh error';
        console.error('[API] Token refresh failed:', refreshError);
      }

      // If refresh failed and response is still 401, throw descriptive error
      if (refreshFailed && !response.ok) {
        clearTimeout(timeoutId);
        throw new Error(`Authentication failed: OAuth token expired and refresh failed (${refreshErrorMsg}). Please re-authenticate.`);
      }
    }

    clearTimeout(timeoutId);

    if (!response.ok) {
      const errorText = await response.text();
      const errorMessage = parseErrorResponse(errorText, response.status);
      throw new Error(errorMessage);
    }

    // Handle response based on streaming mode
    let result;
    if (useStreaming) {
      result = await activeProvider.handleStreaming(response, onTextChunk, log);
    } else {
      const jsonResponse = await response.json();
      result = activeProvider.normalizeResponse(jsonResponse);
    }

    const duration = Date.now() - startTime;
    await log('API', `#${callNumber} ${effectiveConfig.model} → ${result.stop_reason}`, {
      model: effectiveConfig.model,
      messages: messages.length,
      stopReason: result.stop_reason,
      tokens: result.usage,
      costUsd: calcApiCostUsd(result.usage),
      duration: `${duration}ms`,
    });

    return result;
  } catch (error) {
    clearTimeout(timeoutId);

    // Distinguish user-initiated abort from timeout
    if (error.name === 'AbortError') {
      if (signal?.aborted) {
        // User/session abort — preserve AbortError identity so callers can detect it
        throw error;
      }
      throw new Error(`API request timed out after ${timeoutMs / 1000} seconds. The model may be overloaded or unavailable.`);
    }

    throw error;
  }
}

/**
 * Parse error response from API
 * @private
 */
function parseErrorResponse(errorText, status) {
  let errorMessage = `API error: ${status}`;

  try {
    const errorJson = JSON.parse(errorText);
    console.error('[API] Error response:', errorJson);

    // OpenAI/OpenRouter format
    if (errorJson.error?.message) {
      errorMessage += ` - ${errorJson.error.message}`;
      if (errorJson.error.code) {
        errorMessage += ` (${errorJson.error.code})`;
      }
      // Include metadata if available (OpenRouter specific)
      if (errorJson.error?.metadata) {
        errorMessage += ` [${JSON.stringify(errorJson.error.metadata)}]`;
      }
    }
    // Anthropic format
    else if (errorJson.error?.type) {
      errorMessage += ` - ${errorJson.error.type}: ${errorJson.error.message || 'Unknown error'}`;
    }
    // Google format or any other error object
    else if (errorJson.error) {
      errorMessage += ` - ${JSON.stringify(errorJson.error)}`;
    }
    // Direct message at top level (some providers)
    else if (errorJson.message) {
      errorMessage += ` - ${errorJson.message}`;
    }
    // Fallback: dump entire response
    else {
      errorMessage += ` - ${errorText.substring(0, 500)}`;
    }
  } catch {
    errorMessage += ` - ${errorText.substring(0, 500)}`;
  }

  return errorMessage;
}
