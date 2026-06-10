/**
 * llm/client.ts — the single LLM entry point for the agent loop.
 *
 * The provider is chosen explicitly via models.properties (bedrock | ollama |
 * nvidia). Each provider adapter converts the Anthropic-shaped message format
 * defined here at its API boundary; the loop itself stays transport-agnostic
 * and branches only on the active provider's Capabilities.
 */

import { callBedrockLLM, BEDROCK_CAPABILITIES } from "./bedrock.js";
import { callOllamaLLM, OLLAMA_CAPABILITIES } from "./ollama.js";
import { callNvidiaLLM, NVIDIA_CAPABILITIES } from "./nvidia.js";
import { getModelConfig } from "./config.js";
import type { Capabilities } from "./capabilities.js";

// ─── Canonical message types (Anthropic-shaped; loop.ts depends on these) ───

export interface ContentBlockText {
  type: "text";
  text: string;
  cache_control?: { type: "ephemeral" };
}

export interface ContentBlockImage {
  type: "image";
  source: {
    type: "base64";
    media_type: string;
    data: string;
  };
}

export interface ContentBlockToolUse {
  type: "tool_use";
  id: string;
  name: string;
  input: Record<string, any>;
}

export interface ContentBlockToolResult {
  type: "tool_result";
  tool_use_id: string;
  content: string | Array<ContentBlockText | ContentBlockImage>;
}

export type ContentBlock =
  | ContentBlockText
  | ContentBlockImage
  | ContentBlockToolUse
  | ContentBlockToolResult;

export interface Message {
  role: "user" | "assistant";
  content: string | ContentBlock[];
}

export interface Tool {
  name: string;
  description: string;
  input_schema: Record<string, any>;
}

export interface LLMResponse {
  content: ContentBlock[];
  stop_reason: string;
  usage: { input_tokens: number; output_tokens: number };
  model?: string;
}

export interface CallLLMParams {
  messages: Message[];
  system: ContentBlockText[];
  tools: Tool[];
  model?: string;
  maxTokens?: number;
  signal?: AbortSignal;
  onText?: (chunk: string) => void;
}

// ─── Provider dispatch ───────────────────────────────────────────────────────

const ACTIVE_PROVIDERS = {
  bedrock: { call: callBedrockLLM, capabilities: BEDROCK_CAPABILITIES },
  ollama: { call: callOllamaLLM, capabilities: OLLAMA_CAPABILITIES },
  nvidia: { call: callNvidiaLLM, capabilities: NVIDIA_CAPABILITIES },
} as const;

/** Return the capabilities of the provider that callLLM() will dispatch to. */
export function getActiveCapabilities(): Capabilities {
  return ACTIVE_PROVIDERS[getModelConfig().provider].capabilities;
}

/** Convenience: the name of the active provider. */
export function getActiveProviderName(): string {
  return getActiveCapabilities().name;
}

export async function callLLM(params: CallLLMParams): Promise<LLMResponse> {
  return ACTIVE_PROVIDERS[getModelConfig().provider].call(params);
}
