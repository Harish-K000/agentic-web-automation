/**
 * LLM Developer Brain
 *
 * Production implementation of DeveloperBrain backed by callLLM. Builds the
 * structured evidence prompt, calls the model once per page (NOT click-by-
 * click), logs the redacted request/response, and parses the JSON recipe.
 *
 * The prompt carries only profile KEY NAMES and label/score evidence — never
 * profile values, tokens, cookies, or raw API bodies.
 */
import { type CallLLMParams } from "../llm/client.js";
import type { DeveloperBrain } from "./recipe-types.js";
type CallLLMFn = (params: CallLLMParams) => Promise<{
    content: Array<{
        type: string;
        text?: string;
    }>;
    usage: {
        input_tokens: number;
        output_tokens: number;
    };
    model?: string;
}>;
export interface LlmBrainOptions {
    /** Fallback model for both roles when a role-specific model is absent. */
    model?: string;
    /** Model for the discovery role (overrides `model`). */
    discoveryModel?: string;
    /** Model for the repair role (overrides `model`). */
    repairModel?: string;
    /** Injectable for tests; defaults to the real callLLM. */
    callLLMFn?: CallLLMFn;
    /** Redacted payload logging (LLM request/response, usage). */
    onPayload?: (event: Record<string, any>) => void;
    flow?: string;
}
export declare function createLlmDeveloperBrain(opts?: LlmBrainOptions): DeveloperBrain;
export {};
