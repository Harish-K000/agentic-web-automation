/**
 * Ollama Provider (Qwen3.5-9B and friends).
 *
 * Ollama exposes an OpenAI-compatible Chat Completions API at
 * `${baseUrl}/chat/completions` (baseUrl defaults to http://localhost:11434/v1).
 * The server uses Anthropic's content-block format internally; this module converts
 * to/from the OpenAI shape at the boundary — the same role deepseek.ts/vertex.ts play.
 *
 * Unlike DeepSeek, Qwen3.5-9B is multimodal, so `ContentBlockImage` is converted to
 * an OpenAI `image_url` data-URI (NOT a text placeholder) and `vision` is `native`.
 *
 * Config (model id / base url) comes from llm/config.ts. A bearer token is optional
 * (OLLAMA_API_KEY) for a secured/remote Ollama; local Ollama needs none.
 */

import { ProxyAgent } from "undici";
import type {
  CallLLMParams,
  LLMResponse,
  ContentBlock,
  ContentBlockText,
  ContentBlockToolUse,
  ContentBlockImage,
  Message,
  Tool,
} from "./client.js";
import type { Capabilities } from "./capabilities.js";
import { getModelConfig } from "./config.js";

export const OLLAMA_CAPABILITIES: Capabilities = {
  name: "ollama",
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

const DEFAULT_MAX_TOKENS = 8192;
const MAX_RETRIES = 3;

/** Ollama is selected explicitly via config.provider — this is informational. */
export function isOllamaConfigured(): boolean {
  return getModelConfig().provider === "ollama";
}

function imageUrlPart(img: ContentBlockImage): any {
  return {
    type: "image_url",
    image_url: { url: `data:${img.source.media_type};base64,${img.source.data}` },
  };
}

/**
 * Convert Anthropic-format system blocks + messages into OpenAI chat messages.
 * User turns that carry images become multimodal `content` arrays; text-only turns
 * stay as plain strings.
 */
export function convertMessages(system: ContentBlockText[], messages: Message[]): any[] {
  const out: any[] = [];

  const systemText = system.map((s) => s.text).join("\n\n");
  if (systemText) out.push({ role: "system", content: systemText });

  for (const msg of messages) {
    if (typeof msg.content === "string") {
      out.push({ role: msg.role, content: msg.content });
      continue;
    }

    if (msg.role === "assistant") {
      const textParts: string[] = [];
      const toolCalls: any[] = [];
      for (const block of msg.content) {
        if (block.type === "text") {
          textParts.push((block as ContentBlockText).text);
        } else if (block.type === "tool_use") {
          const tu = block as ContentBlockToolUse;
          toolCalls.push({
            id: tu.id,
            type: "function",
            function: { name: tu.name, arguments: JSON.stringify(tu.input ?? {}) },
          });
        }
      }
      const assistantMsg: any = { role: "assistant", content: textParts.join("") || null };
      if (toolCalls.length > 0) assistantMsg.tool_calls = toolCalls;
      out.push(assistantMsg);
      continue;
    }

    // role === "user": may hold text, images, and/or tool_result blocks.
    const parts: any[] = [];
    let hasImage = false;
    // Screenshots folded into a tool_result (see loop.ts). OpenAI/Ollama `tool`
    // messages are text-only, so we can't keep them there — collect and re-emit
    // them as a follow-up user image message below (live vision each step).
    const toolResultImages: any[] = [];

    for (const block of msg.content) {
      if (block.type === "text") {
        parts.push({ type: "text", text: (block as ContentBlockText).text });
      } else if (block.type === "image") {
        parts.push(imageUrlPart(block as ContentBlockImage));
        hasImage = true;
      } else if (block.type === "tool_result") {
        const tr = block as any;
        const textChunks: string[] = [];
        if (typeof tr.content === "string") {
          textChunks.push(tr.content);
        } else if (Array.isArray(tr.content)) {
          for (const c of tr.content) {
            if (c.type === "text") textChunks.push(c.text);
            else if (c.type === "image") toolResultImages.push(imageUrlPart(c as ContentBlockImage));
          }
        }
        out.push({
          role: "tool",
          tool_call_id: tr.tool_use_id,
          content: textChunks.join("\n") || "(no text output)",
        });
      }
    }

    if (parts.length > 0) {
      // Multimodal content array when images are present; plain string otherwise.
      const content = hasImage ? parts : parts.map((p) => p.text).join("\n");
      out.push({ role: "user", content });
    }

    // Deliver any tool_result screenshot(s) as a trailing user image message so
    // the vision model sees the current page — parity with Bedrock/Anthropic,
    // which can carry the image inside the tool_result itself.
    if (toolResultImages.length > 0) {
      out.push({
        role: "user",
        content: [{ type: "text", text: "Current page screenshot:" }, ...toolResultImages],
      });
    }
  }

  return out;
}

export function convertTools(tools: Tool[]): any[] | undefined {
  if (!tools || tools.length === 0) return undefined;
  return tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.input_schema },
  }));
}

interface ToolCallAccumulator {
  id: string;
  name: string;
  args: string;
}

export async function parseStream(
  response: Response,
  model: string,
  onText?: (chunk: string) => void,
  signal?: AbortSignal,
): Promise<LLMResponse> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  let currentText = "";
  const toolCalls: ToolCallAccumulator[] = [];
  let finishReason: string | null = null;
  const usage = { input_tokens: 0, output_tokens: 0 };

  // Idle timeout: if no chunk arrives for this long, the connection is hung —
  // throw so the caller can retry instead of freezing the whole agent run.
  const IDLE_TIMEOUT_MS = 60000;

  try {
    while (true) {
      if (signal?.aborted) {
        reader.cancel();
        throw new DOMException("Aborted", "AbortError");
      }
      const read = (await Promise.race([
        reader.read(),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("stream idle timeout (no data for 60s)")), IDLE_TIMEOUT_MS),
        ),
      ])) as ReadableStreamReadResult<Uint8Array>;
      const { done, value } = read;
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop()!;

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const data = trimmed.slice(5).trim();
        if (data === "[DONE]") continue;

        let chunk: any;
        try {
          chunk = JSON.parse(data);
        } catch {
          continue;
        }

        const choice = chunk.choices?.[0];
        if (choice) {
          const delta = choice.delta || {};
          if (delta.content) {
            currentText += delta.content;
            onText?.(delta.content);
          }
          if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0;
              if (!toolCalls[idx]) toolCalls[idx] = { id: tc.id || `call_${idx}`, name: "", args: "" };
              if (tc.id) toolCalls[idx].id = tc.id;
              if (tc.function?.name) toolCalls[idx].name = tc.function.name;
              if (tc.function?.arguments) toolCalls[idx].args += tc.function.arguments;
            }
          }
          if (choice.finish_reason) finishReason = choice.finish_reason;
        }
        if (chunk.usage) {
          usage.input_tokens = chunk.usage.prompt_tokens || 0;
          usage.output_tokens = chunk.usage.completion_tokens || 0;
        }
      }
    }
  } finally {
    // On idle-timeout/abort a read is still in flight, so cancel first (settles it)
    // before releasing — releaseLock() throws if there's an outstanding read.
    try { await reader.cancel(); } catch { /* ignore */ }
    try { reader.releaseLock(); } catch { /* ignore */ }
  }

  const content: ContentBlock[] = [];
  if (currentText) content.push({ type: "text", text: currentText });
  for (const tc of toolCalls) {
    if (!tc) continue;
    let input: Record<string, any> = {};
    if (tc.args) {
      try {
        input = JSON.parse(tc.args);
      } catch {
        input = {};
      }
    }
    content.push({ type: "tool_use", id: tc.id, name: tc.name, input });
  }
  if (content.length === 0) content.push({ type: "text", text: "" });

  let stopReason = "end_turn";
  if (toolCalls.some(Boolean)) stopReason = "tool_use";
  else if (finishReason === "length") stopReason = "max_tokens";

  return { content, stop_reason: stopReason, usage, model };
}

/**
 * Call Ollama. Returns an Anthropic-format LLMResponse — a drop-in for callLLM.
 */
export async function callOllamaLLM(params: CallLLMParams): Promise<LLMResponse> {
  const cfg = getModelConfig();
  const baseUrl = cfg.ollama.baseUrl.replace(/\/$/, "");
  const url = `${baseUrl}/chat/completions`;

  const {
    messages,
    system,
    tools,
    model = cfg.ollama.model,
    maxTokens = cfg.maxTokens || DEFAULT_MAX_TOKENS,
    signal,
    onText,
  } = params;

  const convertedTools = convertTools(tools);
  const body = JSON.stringify({
    model,
    max_tokens: maxTokens,
    messages: convertMessages(system, messages),
    ...(convertedTools && { tools: convertedTools }),
    stream: true,
    stream_options: { include_usage: true },
  });

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (process.env.OLLAMA_API_KEY) headers.Authorization = `Bearer ${process.env.OLLAMA_API_KEY}`;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

    const response = await fetch(url, {
      method: "POST",
      headers,
      body,
      signal,
      ...(proxyDispatcher && { dispatcher: proxyDispatcher }),
    } as any);

    if (response.status === 429 && attempt < MAX_RETRIES) {
      const delay = Math.min(1000 * Math.pow(2, attempt), 15000) + Math.random() * 500;
      console.error(`[Ollama] 429 rate limited, retry ${attempt + 1}/${MAX_RETRIES} in ${Math.round(delay)}ms`);
      await new Promise((r) => setTimeout(r, delay));
      continue;
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(`Ollama error ${response.status}: ${errorText.slice(0, 300)}`);
    }

    return parseStream(response, model, onText, signal);
  }

  throw new Error("Ollama: max retries exceeded (429 rate limit)");
}
