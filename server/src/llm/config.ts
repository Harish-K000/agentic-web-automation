/**
 * llm/config.ts — single source of truth for which LLM provider/model drives the
 * agent. Reads a Java-style `models.properties` file (key=value), with env vars
 * taking precedence so CI / secret injection still works.
 *
 * Supported providers: `bedrock` (Claude via bearer token), `ollama` (local
 * OpenAI-compatible) and `nvidia` (NVIDIA-hosted OpenAI-compatible endpoint).
 * Secrets are NEVER read from this file — the Bedrock bearer token stays in
 * AWS_BEARER_TOKEN_BEDROCK and the NVIDIA key stays in NVIDIA_API_KEY.
 */

import fs from "fs";

export type ProviderId = "bedrock" | "ollama" | "nvidia";

export interface ModelConfig {
  provider: ProviderId;
  bedrock: { model: string; region: string };
  ollama: { baseUrl: string; model: string };
  nvidia: { baseUrl: string; model: string };
  maxTokens: number;
  useVision: boolean;
}

const DEFAULTS = {
  bedrockModel: "us.anthropic.claude-sonnet-4-6-v1:0",
  bedrockRegion: "us-east-1",
  ollamaBaseUrl: "http://localhost:11434/v1",
  ollamaModel: "qwen3.5:9b",
  nvidiaBaseUrl: "https://integrate.api.nvidia.com/v1",
  nvidiaModel: "qwen/qwen3.5-122b-a10b",
  maxTokens: 8192,
  useVision: true,
};

type Env = Record<string, string | undefined>;

/** Parse `key=value` lines, ignoring blank lines and `#` comments. */
function parseProperties(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

function boolOf(v: string | undefined, fallback: boolean): boolean {
  if (v === undefined) return fallback;
  return v === "true" || v === "1" || v === "yes";
}

function intOf(v: string | undefined, fallback: number): number {
  const n = v === undefined ? NaN : parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Build a ModelConfig from properties text + an env map. Pure and injectable.
 * Env keys (override file): LLM_PROVIDER, BEDROCK_MODEL, AWS_REGION,
 * OLLAMA_BASE_URL, OLLAMA_MODEL, LLM_MAX_TOKENS, USE_VISION.
 */
export function loadModelConfig(text: string, env: Env = process.env): ModelConfig {
  const p = parseProperties(text);

  const provider = (env.LLM_PROVIDER ?? p["provider"] ?? "bedrock") as ProviderId;
  if (provider !== "bedrock" && provider !== "ollama" && provider !== "nvidia") {
    throw new Error(`Invalid provider "${provider}" — must be "bedrock", "ollama", or "nvidia".`);
  }

  return {
    provider,
    bedrock: {
      model: env.BEDROCK_MODEL ?? p["bedrock.model"] ?? DEFAULTS.bedrockModel,
      region: env.AWS_REGION ?? p["bedrock.region"] ?? DEFAULTS.bedrockRegion,
    },
    ollama: {
      baseUrl: env.OLLAMA_BASE_URL ?? p["ollama.baseUrl"] ?? DEFAULTS.ollamaBaseUrl,
      model: env.OLLAMA_MODEL ?? p["ollama.model"] ?? DEFAULTS.ollamaModel,
    },
    nvidia: {
      baseUrl: env.NVIDIA_BASE_URL ?? p["nvidia.baseUrl"] ?? DEFAULTS.nvidiaBaseUrl,
      model: env.NVIDIA_MODEL ?? p["nvidia.model"] ?? DEFAULTS.nvidiaModel,
    },
    maxTokens: intOf(env.LLM_MAX_TOKENS ?? p["maxTokens"], DEFAULTS.maxTokens),
    useVision: boolOf(env.USE_VISION ?? p["useVision"], DEFAULTS.useVision),
  };
}

let cached: ModelConfig | null = null;

/**
 * Resolve the active config: read `MODELS_CONFIG` (or `./models.properties`) if it
 * exists, else fall back to an empty document (env + defaults). Cached after first call.
 */
export function getModelConfig(): ModelConfig {
  if (cached) return cached;
  const path = process.env.MODELS_CONFIG || "./models.properties";
  let text = "";
  try {
    if (fs.existsSync(path)) text = fs.readFileSync(path, "utf8");
  } catch {
    // unreadable → fall back to env + defaults
  }
  cached = loadModelConfig(text);
  return cached;
}

/** Clear the cache (tests / after a config change). */
export function resetModelConfig(): void {
  cached = null;
}
