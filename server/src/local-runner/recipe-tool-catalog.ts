/**
 * Recipe-Tool Catalog (Webwright "craft mode", adapted)
 *
 * Webwright turns a verified exploration into a reusable, parameterized CLI
 * tool so a small model can invoke it without rediscovering the page. We do the
 * same with VERIFIED recipes: each becomes a compact high-level "tool" the
 * router model can pick from — WITHOUT ever seeing the full DOM.
 *
 * The catalog is the cheap path: when a trusted tool matches the current page
 * fingerprint, recipe replay runs with ZERO LLM. The router only chooses among
 * tools + a compact page summary; it never receives a DOM dump.
 */

import type { Recipe, RecipeAction, Platform } from "../browser-agent/types.js";
import type { RecipeStore } from "../browser-agent/recipes/store.js";

export type CostClass = "zero_llm_replay" | "cheap_router" | "repair_needed";

export interface RecipeTool {
  toolName: string;
  platform: Platform;
  flow: string;
  stepFingerprint: string;
  requiredProfileFields: string[];
  supportedFieldIntents: string[];
  preconditions: string[];
  /** Trust metadata. */
  trusted: boolean;
  confidence: number;
  successCount: number;
  failureCount: number;
  lastVerifiedAt?: number;
  expectedSuccessSignals: string[];
  actionCount: number;
  costClass: CostClass;
}

/** Trust predicate matching RecipeStore.getVerifiedRecipe(). */
export function isRecipeTrusted(r: Recipe): boolean {
  if (r.trustedForLocalUse === true && r.failCount < r.successCount + 1) return true;
  if (r.successCount >= 2 && r.successCount > r.failCount) return true;
  return false;
}

export function classifyCostClass(r: Recipe): CostClass {
  if (isRecipeTrusted(r)) return "zero_llm_replay";
  if (r.failCount > r.successCount) return "repair_needed";
  return "cheap_router";
}

/** Deterministic, human-readable tool name, e.g. apply_workday_application_3f2a. */
export function deriveToolName(r: Recipe): string {
  const verb = r.flow === "application" ? "apply" : r.flow;
  const group = fieldGroupLabel(r.actions);
  const fp = r.stepFingerprint.slice(0, 4);
  return [verb, r.platform, group, fp].filter(Boolean).join("_");
}

/** A coarse group label inferred from the recipe's field intents. */
function fieldGroupLabel(actions: RecipeAction[]): string {
  const intents = actions.map((a) => (a.fieldIntent ?? "").toLowerCase());
  const has = (re: RegExp) => intents.some((i) => re.test(i));
  if (has(/resume|cover/)) return "documents";
  if (has(/school|degree|education|fieldofstudy/)) return "education";
  if (has(/company|jobtitle|experience|workhistory/)) return "experience";
  if (has(/email|otp|verification/)) return "verify";
  if (has(/phone|address|city|state|country|firstname|lastname|name/)) return "contact";
  if (actions.some((a) => a.type === "SelectOptionPath" || a.type === "SelectOption")) return "dropdown";
  return "step";
}

function requiredProfileFields(actions: RecipeAction[]): string[] {
  const out = new Set<string>();
  for (const a of actions) {
    if (a.optional) continue;
    if (a.fieldIntent) out.add(a.fieldIntent);
  }
  return [...out];
}

function supportedFieldIntents(actions: RecipeAction[]): string[] {
  const out = new Set<string>();
  for (const a of actions) if (a.fieldIntent) out.add(a.fieldIntent);
  return [...out];
}

function expectedSuccessSignals(actions: RecipeAction[]): string[] {
  const signals = new Set<string>(["required_fields_filled"]);
  if (actions.some((a) => a.type === "UploadFile")) signals.add("file_uploaded");
  if (actions.some((a) => a.type === "WaitForEmailVerification")) signals.add("email_verified");
  if (actions.some((a) => a.type === "ClickPrimaryAction" || a.type === "SubmitStep")) signals.add("page_advanced");
  return [...signals];
}

/** Convert a single recipe into a catalog tool entry. */
export function recipeToTool(r: Recipe): RecipeTool {
  const required = requiredProfileFields(r.actions);
  return {
    toolName: deriveToolName(r),
    platform: r.platform,
    flow: r.flow,
    stepFingerprint: r.stepFingerprint,
    requiredProfileFields: required,
    supportedFieldIntents: supportedFieldIntents(r.actions),
    preconditions: [
      `platform === "${r.platform}"`,
      `page step fingerprint === "${r.stepFingerprint}"`,
      ...(required.length ? [`profile provides: ${required.join(", ")}`] : []),
    ],
    trusted: isRecipeTrusted(r),
    confidence: r.confidence ?? (isRecipeTrusted(r) ? 0.9 : 0.5),
    successCount: r.successCount,
    failureCount: r.failCount,
    lastVerifiedAt: r.lastVerifiedAt,
    expectedSuccessSignals: expectedSuccessSignals(r.actions),
    actionCount: r.actions.length,
    costClass: classifyCostClass(r),
  };
}

/** Build the full catalog from the recipe store. */
export function buildRecipeToolCatalog(store: RecipeStore): RecipeTool[] {
  return store.allRecipes().map(recipeToTool);
}

/** Trusted, zero-LLM tools only. */
export function trustedTools(catalog: RecipeTool[]): RecipeTool[] {
  return catalog.filter((t) => t.trusted && t.costClass === "zero_llm_replay");
}

/** Find the tool matching a page (platform + flow + fingerprint). */
export function pickToolForPage(
  catalog: RecipeTool[],
  page: { platform: Platform; flow: string; stepFingerprint: string }
): RecipeTool | undefined {
  return catalog.find(
    (t) => t.platform === page.platform && t.flow === page.flow && t.stepFingerprint === page.stepFingerprint
  );
}

/** Compact summary of the live page handed to the router (NEVER the DOM). */
export interface RouterPageSummary {
  url: string;
  platform: Platform;
  flow: string;
  stepFingerprint: string;
  stepTitle?: string;
  requiredMissing: number;
  fieldIntents: string[];
  visibleButtons: string[];
}

/**
 * Build the router context: ONLY the compact tool catalog + page summary.
 * Deliberately omits the DOM, page history, and raw candidates so the cheap
 * router stays cheap.
 */
export function buildRouterContext(
  catalog: RecipeTool[],
  page: RouterPageSummary
): { tools: RecipeTool[]; page: RouterPageSummary } {
  return { tools: catalog, page };
}
