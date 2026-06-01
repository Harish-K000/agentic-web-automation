/**
 * Provider Factory.
 *
 * Providers supported: AnthropicProvider (api.anthropic.com), BedrockProvider
 * (bedrock-runtime.{region}.amazonaws.com), DeepSeekProvider (api.deepseek.com), and
 * GeminiProvider (generativelanguage.googleapis.com). Routing is by URL match; default
 * falls back to Anthropic.
 */

import { AnthropicProvider } from './anthropic-provider.js';
import { BedrockProvider } from './bedrock-provider.js';
import { DeepSeekProvider } from './deepseek-provider.js';
import { GeminiProvider } from './gemini-provider.js';

const PROVIDERS = [BedrockProvider, DeepSeekProvider, GeminiProvider, AnthropicProvider];

export function createProvider(baseUrl, config) {
  for (const P of PROVIDERS) {
    if (P.matchesUrl(baseUrl || '')) return new P(config);
  }
  return new AnthropicProvider(config);
}

export function detectProvider(baseUrl) {
  for (const P of PROVIDERS) {
    if (P.matchesUrl(baseUrl || '')) return new P({}).getName();
  }
  return 'anthropic';
}
