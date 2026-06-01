/**
 * Recipe Store (Webwright-style reusable scripts)
 *
 * A recipe is a reusable, parameterized sequence of SEMANTIC actions keyed by
 * (platform, flow, stepFingerprint) — NOT by exact URL or DOM refs.  The
 * orchestrator:
 *
 *   1. On entering a page, computes a stepFingerprint from the normalized set
 *      of required-field intents + widget types.
 *   2. Looks up a recipe. If a verified recipe (successCount ≥ 2) exists, it
 *      replays the recipe's semantic actions deterministically.
 *   3. If the recipe fails mid-way, it repairs using fresh perception +
 *      semantic planning, then saves the updated recipe.
 *   4. On a fully-successful fresh run, it saves the action sequence as a new
 *      recipe.
 *
 * Recipes store fieldIntent (e.g. "phoneCountryCode") + value-source, never
 * refs/coordinates/URLs. Good recipes: phone-code selector, education search
 * prompt, start-application modal, save-and-continue. Bad recipes: exact URL
 * scripts, ref scripts, coordinate scripts.
 *
 * Persistence is filesystem-backed (one JSON file per platform) with graceful
 * degradation when no directory is available (in-memory only).
 */

import type { Recipe, RecipeAction, Platform, SemanticAction } from "../types.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";

export class RecipeStore {
  private memory = new Map<string, Recipe>();
  private dir: string | null;

  constructor(dir?: string) {
    this.dir = dir ?? null;
    if (this.dir && !existsSync(this.dir)) {
      try {
        mkdirSync(this.dir, { recursive: true });
      } catch {
        this.dir = null; // degrade to memory-only
      }
    }
    this.load();
  }

  /**
   * Compute a stable step fingerprint from the normalized required-field
   * intents + widget types.  Order-independent so DOM reordering doesn't churn
   * the key.
   */
  static computeStepFingerprint(
    intents: string[],
    widgetTypes: string[]
  ): string {
    const norm = [...intents]
      .map((s) => s.toLowerCase().trim())
      .filter(Boolean)
      .sort();
    const wt = [...widgetTypes]
      .map((s) => s.toLowerCase().trim())
      .filter(Boolean)
      .sort();
    const combined = `${norm.join(",")}|${wt.join(",")}`;
    return djb2(combined);
  }

  getRecipe(platform: Platform, flow: string, stepFingerprint: string): Recipe | null {
    const key = recipeKey(platform, flow, stepFingerprint);
    return this.memory.get(key) ?? null;
  }

  /** All recipes currently known (in-memory + loaded). For the tool catalog. */
  allRecipes(): Recipe[] {
    return [...this.memory.values()];
  }

  /**
   * Returns a recipe trusted for local reuse. A recipe is trusted when EITHER:
   *   - it was explicitly marked trustedForLocalUse by a passing verification
   *     run AND failures have not started to dominate (failCount <= successCount), OR
   *   - it has accumulated successCount >= 2 with successCount > failCount.
   *
   * The explicit-trust branch lets a freshly DISCOVERED + verified recipe be
   * reused on the very next run (successCount 1) instead of re-running discovery.
   */
  getVerifiedRecipe(platform: Platform, flow: string, stepFingerprint: string): Recipe | null {
    const r = this.getRecipe(platform, flow, stepFingerprint);
    if (!r) return null;
    if (r.trustedForLocalUse === true && r.failCount < r.successCount + 1) return r;
    if (r.successCount >= 2 && r.successCount > r.failCount) return r;
    return null;
  }

  /** Save (or update) a recipe after a successful run. */
  saveRecipe(
    platform: Platform,
    flow: string,
    stepFingerprint: string,
    actions: RecipeAction[]
  ): void {
    const key = recipeKey(platform, flow, stepFingerprint);
    const existing = this.memory.get(key);
    const recipe: Recipe = existing
      ? { ...existing, actions, successCount: existing.successCount + 1, lastUsed: Date.now() }
      : {
          id: key,
          platform,
          flow,
          stepFingerprint,
          actions,
          successCount: 1,
          failCount: 0,
          lastUsed: Date.now(),
        };
    this.memory.set(key, recipe);
    this.persist(platform);
  }

  /**
   * Save (or update) a recipe that PASSED a verification run, marking it
   * trusted for local reuse. Verified saves clear the failure count and stamp
   * verification metadata so the next run can replay without an LLM call.
   */
  saveVerifiedRecipe(
    platform: Platform,
    flow: string,
    stepFingerprint: string,
    actions: RecipeAction[],
    meta: {
      verificationSummary?: string;
      confidence?: number;
      model?: string;
      /** True when this is a repair (sets updatedByModel instead of createdByModel). */
      isRepair?: boolean;
    } = {}
  ): Recipe {
    const key = recipeKey(platform, flow, stepFingerprint);
    const existing = this.memory.get(key);
    const now = Date.now();
    const recipe: Recipe = existing
      ? {
          ...existing,
          actions,
          successCount: existing.successCount + 1,
          failCount: 0, // verified → clear accumulated failures
          lastUsed: now,
          trustedForLocalUse: true,
          lastVerifiedAt: now,
          verificationSummary: meta.verificationSummary ?? existing.verificationSummary,
          confidence: meta.confidence ?? existing.confidence,
          updatedByModel: meta.isRepair ? meta.model ?? existing.updatedByModel : existing.updatedByModel,
        }
      : {
          id: key,
          platform,
          flow,
          stepFingerprint,
          actions,
          successCount: 1,
          failCount: 0,
          lastUsed: now,
          trustedForLocalUse: true,
          lastVerifiedAt: now,
          verificationSummary: meta.verificationSummary,
          confidence: meta.confidence,
          createdByModel: meta.isRepair ? undefined : meta.model,
          updatedByModel: meta.isRepair ? meta.model : undefined,
        };
    this.memory.set(key, recipe);
    this.persist(platform);
    return recipe;
  }

  /**
   * Record a recipe failure (de-prioritizes it for future replay). When
   * failures begin to dominate (failCount > successCount), the recipe is
   * de-trusted so getVerifiedRecipe stops returning it and the next run
   * re-discovers/repairs.
   */
  recordFailure(platform: Platform, flow: string, stepFingerprint: string): void {
    const key = recipeKey(platform, flow, stepFingerprint);
    const existing = this.memory.get(key);
    if (existing) {
      existing.failCount += 1;
      if (typeof existing.confidence === "number") {
        existing.confidence = Math.max(0, existing.confidence - 0.2);
      }
      if (existing.failCount > existing.successCount) {
        existing.trustedForLocalUse = false; // de-trust when failures dominate
      }
      this.memory.set(key, existing);
      this.persist(platform);
    }
  }

  /** Convert a sequence of semantic actions into recipe actions (strip refs). */
  static toRecipeActions(
    actions: Array<{ action: SemanticAction; fieldIntent?: string }>
  ): RecipeAction[] {
    return actions.map(({ action, fieldIntent }) => ({
      type: action.type,
      fieldIntent,
      value: fieldIntent ? undefined : action.value, // literal only when not profile-bound
      searchText: action.searchText,
    }));
  }

  // --- persistence ---------------------------------------------------------

  private load(): void {
    if (!this.dir) return;
    for (const platform of ["workday", "greenhouse", "lever", "generic"] as Platform[]) {
      const file = join(this.dir, `${platform}.json`);
      if (!existsSync(file)) continue;
      try {
        const data = JSON.parse(readFileSync(file, "utf8")) as Recipe[];
        for (const r of data) {
          this.memory.set(recipeKey(r.platform, r.flow, r.stepFingerprint), r);
        }
      } catch {
        // skip corrupt file
      }
    }
  }

  private persist(platform: Platform): void {
    if (!this.dir) return;
    const file = join(this.dir, `${platform}.json`);
    const recipes = [...this.memory.values()].filter((r) => r.platform === platform);
    try {
      writeFileSync(file, JSON.stringify(recipes, null, 2));
    } catch {
      // ignore write failures
    }
  }
}

function recipeKey(platform: Platform, flow: string, stepFingerprint: string): string {
  return `${platform}:${flow}:${stepFingerprint}`;
}

function djb2(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(16);
}
