/**
 * Tests for real recipe execution + trust/reuse:
 *   - recipe-runner calls executeRecipe(recipe), not a generic orchestrator run
 *   - recipe-executor replays Recipe.actions in order, resolving fieldIntent at
 *     runtime (live refs, never stale recipe refs)
 *   - recipe-executor blocks final submit by default; allows with permission
 *   - RecipeStore trust metadata: discovery-verified recipe reused at count 1
 *   - recordFailure de-trusts when failures dominate
 *   - repair saves trusted patched recipe metadata
 *   - trusted recipe path does not call the LLM
 *   - recipe failure identifies only the failed field/widget
 *   - recipe actions store no URL/refs
 */
export {};
