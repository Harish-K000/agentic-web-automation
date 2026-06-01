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
export type ModelRole = "developerBrain" | "router" | "discovery" | "repair" | "somText" | "somVision" | "finalVision" | "navigator" | "navigatorVision";
export declare const ROLE_DEFAULTS: Record<ModelRole, string>;
type Env = Record<string, string | undefined>;
/**
 * Does a specific model id support image input (vision)?
 * Known Qwen/Kimi rules take precedence; getActiveCapabilities() is only a
 * provider-level fallback for unrecognized model ids.
 */
export declare function supportsVisionForModel(modelId: string | undefined): boolean;
/**
 * Resolve the model id for a role.
 * @param role     the local-runner role
 * @param cliModel the global --model override (if any)
 * @param env      env map (defaults to process.env; injectable for tests)
 */
export declare function resolveModelForRole(role: ModelRole, cliModel?: string, env?: Env): string;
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
export declare function resolveRouting(cliModel?: string, env?: Env): ModelRouting;
/** Human-readable startup summary. */
export declare function formatRouting(r: ModelRouting): string;
export {};
