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

import { callLLM, type CallLLMParams, type Message } from "../llm/client.js";
import type { Platform } from "../browser-agent/types.js";
import { RecipeStore } from "../browser-agent/recipes/store.js";
import { classifyFieldIntent } from "../browser-agent/adapters/workday.js";
import type {
  DeveloperBrain,
  DiscoveryEvidence,
  RepairEvidence,
  DiscoveryOutput,
  RepairOutput,
} from "./recipe-types.js";
import {
  buildDiscoverySystemPrompt,
  buildDiscoveryUserMessage,
  buildRepairSystemPrompt,
  buildRepairUserMessage,
  parseDiscoveryResponse,
  parseRepairResponse,
} from "./discovery-prompts.js";

type CallLLMFn = (params: CallLLMParams) => Promise<{
  content: Array<{ type: string; text?: string }>;
  usage: { input_tokens: number; output_tokens: number };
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

function toPlatform(guess: string): Platform {
  const g = (guess || "").toLowerCase();
  if (g.includes("workday")) return "workday";
  if (g.includes("greenhouse")) return "greenhouse";
  if (g.includes("lever")) return "lever";
  return "generic";
}

function firstText(content: Array<{ type: string; text?: string }>): string {
  return content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n").trim();
}

export function createLlmDeveloperBrain(opts: LlmBrainOptions = {}): DeveloperBrain {
  const call: CallLLMFn = opts.callLLMFn ?? (callLLM as unknown as CallLLMFn);
  const flow = opts.flow ?? "application";
  const discoveryModel = opts.discoveryModel ?? opts.model;
  const repairModel = opts.repairModel ?? opts.model;

  return {
    async discover(evidence: DiscoveryEvidence): Promise<DiscoveryOutput> {
      const system = buildDiscoverySystemPrompt();
      const user = buildDiscoveryUserMessage(evidence);
      const messages: Message[] = [{ role: "user", content: user }];

      opts.onPayload?.({ type: "discovery_llm_request", system: system.slice(0, 400), evidenceBytes: user.length, model: discoveryModel, selectedRole: "discovery" });

      const resp = await call({
        messages,
        system: [{ type: "text", text: system }],
        tools: [],
        model: discoveryModel,
        maxTokens: 4096,
      });

      const text = firstText(resp.content);
      opts.onPayload?.({
        type: "discovery_llm_response",
        model: resp.model ?? discoveryModel,
        usage: resp.usage,
        responsePreview: text.slice(0, 800),
      });

      const platform = toPlatform(evidence.platformGuess);
      const intents = evidence.visibleFields.map((f) => classifyFieldIntent(f.label));
      const widgetTypes = evidence.visibleFields.map((f) => f.type);
      const stepFingerprint = RecipeStore.computeStepFingerprint(intents, widgetTypes);

      return parseDiscoveryResponse(text, {
        platform,
        flow,
        stepFingerprint,
        model: resp.model ?? discoveryModel ?? "unknown",
      });
    },

    async repair(evidence: RepairEvidence): Promise<RepairOutput> {
      const system = buildRepairSystemPrompt();
      const user = buildRepairUserMessage(evidence);
      const messages: Message[] = [{ role: "user", content: user }];

      opts.onPayload?.({ type: "repair_llm_request", system: system.slice(0, 400), field: evidence.failure.fieldLabel, model: repairModel, selectedRole: "repair" });

      const resp = await call({
        messages,
        system: [{ type: "text", text: system }],
        tools: [],
        model: repairModel,
        maxTokens: 4096,
      });

      const text = firstText(resp.content);
      opts.onPayload?.({
        type: "repair_llm_response",
        model: resp.model ?? repairModel,
        usage: resp.usage,
        responsePreview: text.slice(0, 800),
      });

      return parseRepairResponse(text, evidence.failedRecipe);
    },
  };
}
