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
import type { Recipe, Platform } from "../browser-agent/types.js";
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
export declare function isRecipeTrusted(r: Recipe): boolean;
export declare function classifyCostClass(r: Recipe): CostClass;
/** Deterministic, human-readable tool name, e.g. apply_workday_application_3f2a. */
export declare function deriveToolName(r: Recipe): string;
/** Convert a single recipe into a catalog tool entry. */
export declare function recipeToTool(r: Recipe): RecipeTool;
/** Build the full catalog from the recipe store. */
export declare function buildRecipeToolCatalog(store: RecipeStore): RecipeTool[];
/** Trusted, zero-LLM tools only. */
export declare function trustedTools(catalog: RecipeTool[]): RecipeTool[];
/** Find the tool matching a page (platform + flow + fingerprint). */
export declare function pickToolForPage(catalog: RecipeTool[], page: {
    platform: Platform;
    flow: string;
    stepFingerprint: string;
}): RecipeTool | undefined;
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
export declare function buildRouterContext(catalog: RecipeTool[], page: RouterPageSummary): {
    tools: RecipeTool[];
    page: RouterPageSummary;
};
