/**
 * NVIDIA Provider (NVIDIA-hosted models via build.nvidia.com / integrate.api.nvidia.com).
 *
 * The NVIDIA "integrate" endpoint is OpenAI-compatible Chat Completions at
 * `${baseUrl}/chat/completions` (baseUrl defaults to https://integrate.api.nvidia.com/v1).
 * It speaks the exact same wire format as Ollama/DeepSeek, so this module reuses the
 * Ollama adapter's message/tool converters and SSE stream parser — only the base URL,
 * model id, and auth header differ.
 *
 * Config (base url / model id) comes from llm/config.ts. The API key is a SECRET and is
 * read ONLY from the NVIDIA_API_KEY env var — never from models.properties (mirroring the
 * Bedrock bearer-token rule in config.ts).
 *
 * Vision: qwen/qwen3.5-122b-a10b accepts image input on this endpoint (verified — it
 * reads an image_url data-URI), so `vision` is "native" and the agent loop attaches a
 * set-of-marks screenshot each step. A text-only model would need this set to "placeholder".
 */

import { ProxyAgent } from "undici";
import type { CallLLMParams, LLMResponse } from "./client.js";
import type { Capabilities } from "./capabilities.js";
import { getModelConfig } from "./config.js";
import { convertMessages, convertTools, parseStream } from "./ollama.js";

export const NVIDIA_CAPABILITIES: Capabilities = {
  name: "nvidia",
  toolCalling: true,
  streamingToolCalls: true,
  parallelToolCalls: true,
  vision: "native",
  strictJsonSchema: true,
  promptCacheType: "none",
  computerUse: false,
  reportsUsage: true,
  streamingText: true,
};

const PROXY_URL =
  process.env.https_proxy || process.env.HTTPS_PROXY || process.env.http_proxy || process.env.HTTP_PROXY;
const proxyDispatcher = PROXY_URL ? new ProxyAgent(PROXY_URL) : undefined;

const MAX_RETRIES = 3;
/** Abort if the server hasn't returned response headers within this long. */
const CONNECT_TIMEOUT_MS = 45000;

/** NVIDIA is selected explicitly via config.provider — this is informational. */
export function isNvidiaConfigured(): boolean {
  return getModelConfig().provider === "nvidia";
}

/**
 * Call NVIDIA's OpenAI-compatible endpoint. Returns an Anthropic-format LLMResponse —
 * a drop-in for callLLM.
 */
export async function callNvidiaLLM(params: CallLLMParams): Promise<LLMResponse> {
  const cfg = getModelConfig();
  const baseUrl = cfg.nvidia.baseUrl.replace(/\/$/, "");
  const url = `${baseUrl}/chat/completions`;

  const {
    messages,
    system,
    tools,
    model = cfg.nvidia.model,
    maxTokens, // undefined by default → we send NO max_tokens (no output cap)
    signal,
    onText,
  } = params;

  const apiKey = process.env.NVIDIA_API_KEY;
  if (!apiKey) {
    throw new Error(
      "NVIDIA_API_KEY is not set. Export your NVIDIA API key (nvapi-…) before running, " +
        "e.g. $env:NVIDIA_API_KEY = \"nvapi-…\".",
    );
  }

  const convertedTools = convertTools(tools);
  const body = JSON.stringify({
    model,
    messages: convertMessages(system, messages),
    // No max_tokens by default — let the model use its full output budget (the
    // reasoning trace + tool call can be long). Only sent if a caller explicitly
    // passes maxTokens.
    ...(typeof maxTokens === "number" ? { max_tokens: maxTokens } : {}),
    // NOTE: do NOT send tool_choice here. This NIM build rejects "required"
    // (HTTP 500 "invalid type: unit variant") and returns an empty turn for
    // "auto"; the default (omitted) reliably emits a tool call when an action
    // exists. Forcing a choice was breaking the run.
    ...(convertedTools && { tools: convertedTools }),
    temperature: 0.6,
    top_p: 0.95,
    stream: true,
    stream_options: { include_usage: true },
  });

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    Authorization: `Bearer ${apiKey}`,
  };

  const backoff = async (attempt: number, why: string) => {
    const delay = Math.min(1000 * Math.pow(2, attempt), 15000) + Math.random() * 500;
    console.error(`[NVIDIA] ${why}, retry ${attempt + 1}/${MAX_RETRIES} in ${Math.round(delay)}ms`);
    await new Promise((r) => setTimeout(r, delay));
  };

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

    // Per-attempt connect timeout: abort if the server doesn't respond with
    // headers in time, so a dead connection can't hang the agent. (parseStream
    // adds its own idle timeout for mid-stream hangs.)
    const ac = new AbortController();
    const onParentAbort = () => ac.abort();
    signal?.addEventListener("abort", onParentAbort);
    const timer = setTimeout(() => ac.abort(), CONNECT_TIMEOUT_MS);

    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers,
        body,
        signal: ac.signal,
        ...(proxyDispatcher && { dispatcher: proxyDispatcher }),
      } as any);
    } catch (e: any) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      if (attempt < MAX_RETRIES) { await backoff(attempt, `request error (${e?.name || e})`); continue; }
      throw new Error(`NVIDIA request failed: ${e?.message || e}`);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onParentAbort);
    }

    // Retry 429 (rate limit) AND transient gateway errors. NVIDIA's hosted
    // endpoint intermittently returns a plain-text "404 page not found" or 5xx
    // under load even for a valid model — without a retry, a single blip kills a
    // whole multi-step agent run.
    const transient = response.status === 429 || response.status === 404 || response.status >= 500;
    if (transient && attempt < MAX_RETRIES) {
      await backoff(attempt, `${response.status} transient`);
      continue;
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(`NVIDIA error ${response.status}: ${errorText.slice(0, 300)}`);
    }

    // parseStream throws on a mid-stream idle timeout — retry that too.
    try {
      return await parseStream(response, model, onText, signal);
    } catch (e: any) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      if (attempt < MAX_RETRIES) { await backoff(attempt, `stream error (${e?.message || e})`); continue; }
      throw new Error(`NVIDIA stream failed: ${e?.message || e}`);
    }
  }

  throw new Error("NVIDIA: max retries exceeded");
}
