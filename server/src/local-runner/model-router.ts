/**
 * Local-Runner Model Router
 *
 * Routes each local-runner LLM role to a model, optimized for Qwen on Bedrock:
 *   - Text reasoning (developerBrain / discovery / repair / SoM text) defaults to
 *     Kimi K2 Thinking — cheaper output, stronger reasoning, but TEXT-ONLY.
 *   - SoM VISION repair (screenshots) defaults to Kimi K2.5 — supports image
 *     input on Bedrock; costlier output, used only when a screenshot is sent.
 *
 * Precedence (text roles):
 *   role-specific env > LOCAL_RUNNER_TEXT_MODEL > --model > default role model
 * Precedence (somVision):
 *   LOCAL_RUNNER_SOM_VISION_MODEL > (--model IF it supports vision) > default
 *
 * A text-only --model (e.g. qwen3-coder-next) therefore NEVER breaks screenshot
 * SoM — vision falls back to the configured vision model.
 */

import { getActiveCapabilities } from "../llm/client.js";

export type ModelRole =
  | "developerBrain"
  | "router"
  | "discovery"
  | "repair"
  | "somText"
  | "somVision"
  | "finalVision"
  | "navigator"
  | "navigatorVision";

/** Roles that consume image input (vision specialists). */
const VISION_ROLES = new Set<ModelRole>(["somVision", "finalVision", "navigatorVision"]);

export const ROLE_DEFAULTS: Record<ModelRole, string> = {
  developerBrain: "qwen.qwen3-next-80b-a3b",
  // Known-page tool selection: a cheap text model is sufficient.
  router: "qwen.qwen3-next-80b-a3b",
  discovery: "qwen.qwen3-next-80b-a3b",
  repair: "qwen.qwen3-next-80b-a3b",
  somText: "qwen.qwen3-next-80b-a3b",
  // Autopilot navigator: page classification + bounded reasoning (text).
  navigator: "qwen.qwen3-next-80b-a3b",
  // Visual specialists.
  somVision: "qwen.qwen3-vl-235b-a22b",
  finalVision: "qwen.qwen3-vl-235b-a22b",
  // Navigator vision fallback (screenshot → page classification).
  navigatorVision: "qwen.qwen3-vl-235b-a22b",
};

/** Role-specific env override (developerBrain has no dedicated env — uses TEXT). */
const ROLE_ENV: Partial<Record<ModelRole, string>> = {
  router: "LOCAL_RUNNER_ROUTER_MODEL",
  discovery: "LOCAL_RUNNER_DISCOVERY_MODEL",
  repair: "LOCAL_RUNNER_REPAIR_MODEL",
  somText: "LOCAL_RUNNER_SOM_TEXT_MODEL",
  somVision: "LOCAL_RUNNER_SOM_VISION_MODEL",
  finalVision: "LOCAL_RUNNER_FINAL_VISION_MODEL",
  navigator: "LOCAL_RUNNER_NAVIGATOR_MODEL",
  navigatorVision: "LOCAL_RUNNER_NAVIGATOR_VISION_MODEL",
};

type Env = Record<string, string | undefined>;

/**
 * Does a specific model id support image input (vision)?
 * Known Qwen/Kimi rules take precedence; getActiveCapabilities() is only a
 * provider-level fallback for unrecognized model ids.
 */
export function supportsVisionForModel(modelId: string | undefined): boolean {
  const id = (modelId || "").toLowerCase();
  if (!id) return false;
  // Qwen coder/general text models are text-only.
  if (id.includes("qwen3-coder") || id.includes("qwen.qwen3-next")) return false;
  // Qwen3 VL is the Bedrock Qwen vision family.
  if (id.includes("qwen3-vl") || id.includes("qwen.qwen3-vl")) return true;
  // Kimi K2 Thinking variants are text-only.
  if (id.includes("kimi-k2-thinking")) return false;
  // Kimi K2.5 supports vision on Bedrock ("kimi-k2.5" or "kimi-k2-5").
  if (id.includes("kimi-k2.5") || id.includes("kimi-k2-5")) return true;
  // Unknown model → fall back to the active provider's capability.
  return getActiveCapabilities().vision === "native";
}

/**
 * Resolve the model id for a role.
 * @param role     the local-runner role
 * @param cliModel the global --model override (if any)
 * @param env      env map (defaults to process.env; injectable for tests)
 */
export function resolveModelForRole(role: ModelRole, cliModel?: string, env: Env = process.env): string {
  const roleEnvKey = ROLE_ENV[role];
  const roleEnv = roleEnvKey ? env[roleEnvKey] : undefined;

  if (VISION_ROLES.has(role)) {
    if (roleEnv) return roleEnv;
    // A global --model is used for vision ONLY if it actually supports vision.
    if (cliModel && supportsVisionForModel(cliModel)) return cliModel;
    return ROLE_DEFAULTS[role];
  }

  // Text roles.
  if (roleEnv) return roleEnv;
  const textEnv = env.LOCAL_RUNNER_TEXT_MODEL;
  if (textEnv) return textEnv;
  if (cliModel) return cliModel;
  return ROLE_DEFAULTS[role];
}

export interface ModelRouting {
  textModel: string;
  routerModel: string;
  discoveryModel: string;
  repairModel: string;
  somTextModel: string;
  somVisionModel: string;
  finalVisionModel: string;
  navigatorModel: string;
  navigatorVisionModel: string;
}

/** Resolve all role models at once (for startup logging + live.json). */
export function resolveRouting(cliModel?: string, env: Env = process.env): ModelRouting {
  return {
    textModel: resolveModelForRole("developerBrain", cliModel, env),
    routerModel: resolveModelForRole("router", cliModel, env),
    discoveryModel: resolveModelForRole("discovery", cliModel, env),
    repairModel: resolveModelForRole("repair", cliModel, env),
    somTextModel: resolveModelForRole("somText", cliModel, env),
    somVisionModel: resolveModelForRole("somVision", cliModel, env),
    finalVisionModel: resolveModelForRole("finalVision", cliModel, env),
    navigatorModel: resolveModelForRole("navigator", cliModel, env),
    navigatorVisionModel: resolveModelForRole("navigatorVision", cliModel, env),
  };
}

/** Human-readable startup summary. */
export function formatRouting(r: ModelRouting): string {
  return [
    "[local-runner] Model routing:",
    `  router: ${r.routerModel}`,
    `  discovery: ${r.discoveryModel}`,
    `  repair: ${r.repairModel}`,
    `  SoM text: ${r.somTextModel}`,
    `  SoM vision: ${r.somVisionModel}`,
    `  final vision: ${r.finalVisionModel}`,
    `  navigator: ${r.navigatorModel}`,
    `  navigator vision: ${r.navigatorVisionModel}`,
  ].join("\n");
}
