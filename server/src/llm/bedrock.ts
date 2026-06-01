/**
 * AWS Bedrock Provider — three auth modes
 *
 * A. Bedrock API key (bearer token) — modern, simplest:
 *      AWS_BEARER_TOKEN_BEDROCK  (sent as `Authorization: Bearer <token>`)
 *      AWS_REGION                (default us-east-1)
 *      BEDROCK_MODEL             (default below)
 *    NOTE: Bedrock API keys are REGION-SCOPED — AWS_REGION must match the
 *    region where the key was generated. Short-term keys last up to 12h.
 *    See https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html
 *
 * B. Temporary IAM credentials (STS):
 *      AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY + AWS_SESSION_TOKEN
 *
 * C. Long-term IAM credentials:
 *      AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY
 *
 * Region defaults to us-east-1 (AWS_REGION). Model defaults below (BEDROCK_MODEL);
 * the local runner --model flag overrides it via callLLM(params.model).
 *
 * Usage:
 *   AWS_BEARER_TOKEN_BEDROCK="..." AWS_REGION="us-east-1" node dist/cli.js
 *   AWS_ACCESS_KEY_ID="AKIA..." AWS_SECRET_ACCESS_KEY="..." AWS_SESSION_TOKEN="..." npm run dev
 */

import { BedrockRuntimeClient, InvokeModelCommand } from "@aws-sdk/client-bedrock-runtime";
import type {
  CallLLMParams,
  LLMResponse,
  ContentBlock,
  ContentBlockText,
  ContentBlockToolUse,
  Message,
  Tool,
} from "./client.js";
import type { Capabilities } from "./capabilities.js";

/**
 * Bedrock capability flags — Claude 3.5 Sonnet
 */
export const BEDROCK_CAPABILITIES: Capabilities = {
  name: "bedrock",
  toolCalling: true,
  streamingToolCalls: false,
  parallelToolCalls: true,
  vision: "placeholder",
  strictJsonSchema: true,
  promptCacheType: "none",
  computerUse: false,
  reportsUsage: true,
  streamingText: false,
};

const DEFAULT_MODEL = "qwen.qwen3-coder-next";
const DEFAULT_MAX_TOKENS = 8192;
const IMAGE_PLACEHOLDER = "[screenshot omitted]";

export type BedrockAuthMode = "bearer" | "iam" | "none";

/**
 * Determine which Bedrock auth mode is configured.
 * Bearer token takes precedence (it works without IAM env vars).
 */
export function getBedrockAuthMode(): BedrockAuthMode {
  if (process.env.AWS_BEARER_TOKEN_BEDROCK) return "bearer";
  if (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) return "iam";
  return "none";
}

export function isBedrockConfigured(): boolean {
  return getBedrockAuthMode() !== "none";
}

export function getBedrockRegion(): string {
  return process.env.AWS_REGION || "us-east-1";
}

export function getBedrockModel(override?: string): string {
  return override || process.env.BEDROCK_MODEL || DEFAULT_MODEL;
}

/** Build the Bedrock runtime Converse endpoint URL for the bearer-token path. */
export function buildBearerConverseUrl(region: string, model: string): string {
  const r = region || "us-east-1";
  return `https://bedrock-runtime.${r}.amazonaws.com/model/${encodeURIComponent(model)}/converse`;
}

/**
 * Build IAM credentials object for the BedrockRuntimeClient. Includes
 * sessionToken when AWS_SESSION_TOKEN is set (temporary / STS credentials).
 */
export function buildIamCredentials(): { accessKeyId: string; secretAccessKey: string; sessionToken?: string } {
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;
  if (!accessKeyId || !secretAccessKey) {
    throw new Error("AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY not set.");
  }
  const sessionToken = process.env.AWS_SESSION_TOKEN;
  return sessionToken
    ? { accessKeyId, secretAccessKey, sessionToken }
    : { accessKeyId, secretAccessKey };
}

// ─── Format conversion: Anthropic → Bedrock Converse ─────────────────────────

function buildRequestBody(
  system: ContentBlockText[],
  messages: Message[],
  tools: Tool[],
  maxTokens: number
): Record<string, any> {
  const systemText = system.map((s) => s.text).join("\n\n");

  const bedrockMessages = convertMessages(messages);

  const body: Record<string, any> = {
    messages: bedrockMessages,
    inferenceConfig: { maxTokens },
  };

  if (systemText) body.system = [{ text: systemText }];

  if (tools && tools.length > 0) {
    body.toolConfig = {
      tools: tools.map((t) => ({
        toolSpec: {
          name: t.name,
          description: t.description,
          inputSchema: { json: t.input_schema },
        },
      })),
    };
  }

  return body;
}

function convertMessages(messages: Message[]): any[] {
  const out: any[] = [];

  for (const msg of messages) {
    const content: any[] = [];

    if (typeof msg.content === "string") {
      content.push({ text: msg.content });
      out.push({ role: msg.role, content });
      continue;
    }

    if (msg.role === "assistant") {
      for (const block of msg.content) {
        if (block.type === "text") {
          const t = (block as ContentBlockText).text;
          if (t) content.push({ text: t });
        } else if (block.type === "tool_use") {
          const tu = block as ContentBlockToolUse;
          content.push({ toolUse: { toolUseId: tu.id, name: tu.name, input: tu.input ?? {} } });
        }
      }
      if (content.length > 0) out.push({ role: "assistant", content });
      continue;
    }

    // role === "user"
    const textChunks: string[] = [];
    const toolResults: any[] = [];

    for (const block of msg.content) {
      if (block.type === "text") {
        textChunks.push((block as ContentBlockText).text);
      } else if (block.type === "image") {
        textChunks.push(IMAGE_PLACEHOLDER);
      } else if (block.type === "tool_result") {
        const tr = block as any;
        const parts: any[] = [];
        if (typeof tr.content === "string") {
          parts.push({ text: tr.content || "(empty)" });
        } else if (Array.isArray(tr.content)) {
          for (const c of tr.content) {
            if (c.type === "text") parts.push({ text: c.text || "(empty)" });
            else if (c.type === "image") parts.push({ text: IMAGE_PLACEHOLDER });
          }
        }
        if (parts.length === 0) parts.push({ text: "(no output)" });
        toolResults.push({ toolResult: { toolUseId: tr.tool_use_id, content: parts } });
      }
    }

    if (textChunks.length > 0) content.push({ text: textChunks.join("\n") });
    content.push(...toolResults);
    if (content.length > 0) out.push({ role: "user", content });
  }

  return out;
}


// ─── Converse response parsing (shared across auth modes) ────────────────────

/** Parse a Bedrock Converse API response body → internal LLMResponse. */
export function parseConverseResponse(
  data: any,
  model: string,
  onText?: (chunk: string) => void
): LLMResponse {
  const content: ContentBlock[] = [];
  const output = data?.output?.message?.content ?? [];

  for (const block of output) {
    if (block.text) {
      content.push({ type: "text", text: block.text });
      onText?.(block.text);
    } else if (block.toolUse) {
      content.push({
        type: "tool_use",
        id: block.toolUse.toolUseId,
        name: block.toolUse.name,
        input: block.toolUse.input ?? {},
      });
    }
  }

  if (content.length === 0) content.push({ type: "text", text: "" });

  const stopReason =
    data?.stopReason === "tool_use"
      ? "tool_use"
      : data?.stopReason === "max_tokens"
        ? "max_tokens"
        : "end_turn";

  return {
    content,
    stop_reason: stopReason,
    usage: {
      input_tokens: data?.usage?.inputTokens ?? 0,
      output_tokens: data?.usage?.outputTokens ?? 0,
    },
    model,
  };
}

// ─── Bearer-token (Bedrock API key) path ─────────────────────────────────────

type FetchLike = (url: string, init: any) => Promise<{
  ok: boolean;
  status: number;
  statusText?: string;
  text: () => Promise<string>;
  json: () => Promise<any>;
}>;

/**
 * Call Bedrock via the runtime Converse REST endpoint using a Bedrock API key
 * (bearer token). No IAM env vars are required. The token is sent ONLY in the
 * Authorization header and is never logged or included in error messages.
 *
 * `fetchImpl` is injectable for testing; defaults to global fetch.
 */
export async function callBedrockWithBearer(
  params: CallLLMParams,
  token: string,
  fetchImpl?: FetchLike
): Promise<LLMResponse> {
  const doFetch = (fetchImpl ?? (globalThis.fetch as unknown as FetchLike));
  const {
    messages,
    system,
    tools,
    model = getBedrockModel(),
    maxTokens = DEFAULT_MAX_TOKENS,
    signal,
    onText,
  } = params;

  const region = getBedrockRegion();
  const url = buildBearerConverseUrl(region, model);
  const body = buildRequestBody(system, messages, tools, maxTokens);

  try {
    const res = await doFetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
      signal,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Bedrock bearer call failed: HTTP ${res.status} ${res.statusText ?? ""} ${text}`.trim());
    }

    const data = await res.json();
    return parseConverseResponse(data, model, onText);
  } catch (err) {
    // Never leak the bearer token in an error message.
    const raw = err instanceof Error ? err.message : String(err);
    throw new Error(redactToken(raw, token));
  }
}

/** Defensively strip the token from any string before it surfaces in logs/errors. */
function redactToken(s: string, token: string): string {
  if (!token) return s;
  return s.split(token).join("[REDACTED]");
}

// ─── Main entry: route by auth mode ──────────────────────────────────────────

export async function callBedrockLLM(params: CallLLMParams): Promise<LLMResponse> {
  const mode = getBedrockAuthMode();

  // A. Bedrock API key (bearer token).
  if (mode === "bearer") {
    return callBedrockWithBearer(params, process.env.AWS_BEARER_TOKEN_BEDROCK!);
  }

  // B/C. IAM credentials (with optional session token for temporary creds).
  if (mode !== "iam") {
    throw new Error(
      "Bedrock not configured. Set AWS_BEARER_TOKEN_BEDROCK, or AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY."
    );
  }

  const {
    messages,
    system,
    tools,
    model = getBedrockModel(),
    maxTokens = DEFAULT_MAX_TOKENS,
    onText,
  } = params;

  const region = getBedrockRegion();
  const client = new BedrockRuntimeClient({
    region,
    credentials: buildIamCredentials(),
  });

  const body = buildRequestBody(system, messages, tools, maxTokens);

  const command = new InvokeModelCommand({
    modelId: model,
    contentType: "application/json",
    accept: "application/json",
    body: JSON.stringify(body),
  });

  try {
    const response = await client.send(command);
    const data = JSON.parse(
      typeof response.body === "string"
        ? response.body
        : new TextDecoder().decode(response.body)
    ) as any;
    return parseConverseResponse(data, model, onText);
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    throw new Error(`Bedrock call failed: ${errMsg}`);
  }
}
