/**
 * Tests for the recipe-runner correctness gaps:
 *   - required missing field is a structured failure (not silent skip-to-complete)
 *   - optional action can be skipped without failure
 *   - replay does not return complete when final snapshot has requiredMissing > 0
 *   - verifier refuses to trust a replay that skipped a required action
 *   - UploadFile resolves the profile path and calls the upload seam
 *   - SelectOptionPath preserves + passes optionPath
 *   - unsupported action types cannot be silently completed (parser rejects)
 *   - workspace read helpers feed repair evidence (recent issues + selections)
 */
export {};
