/**
 * Discovery / Repair Prompts
 *
 * Builds the structured evidence prompt for the LLM developer brain and parses
 * its JSON response. The LLM is asked to GENERATE or PATCH reusable recipe
 * logic — never "what click next?".
 *
 * Pure functions only — no LLM call here (that lives in the brain). This makes
 * prompt construction and response parsing unit-testable.
 */
import { jsonrepair } from "jsonrepair";
import { z } from "zod";
import { RecipeStore } from "../browser-agent/recipes/store.js";
// ---------------------------------------------------------------------------
// System prompt (the "developer brain" framing)
// ---------------------------------------------------------------------------
export function buildDiscoverySystemPrompt() {
    return [
        "You are a WEB-AUTOMATION RECIPE DEVELOPER, not a click-by-click operator.",
        "Given structured evidence about ONE application page, output a reusable RECIPE",
        "as JSON. The deterministic runtime executes and verifies your recipe; you are",
        "never asked 'what to click next'.",
        "",
        "RULES:",
        "- Map each required field to a semantic intent and a widget strategy.",
        "- Recipes describe HOW TO OPERATE widgets, never hardcoded option labels,",
        "  indices, scroll positions, or framework CSS classes.",
        "- Dropdown values are matched at runtime by policy — do NOT hardcode them.",
        "- Respect the safety policy. Never generate a step that submits the final",
        "  application or fills SSN/payment/government-ID/CAPTCHA.",
        "",
        "OUTPUT FORMAT — return ONLY a JSON object:",
        "{",
        '  "classification": "workday|greenhouse|lever|generic",',
        '  "stepTitle": "string",',
        '  "fieldIntents": [{"label","intent","widgetType"}],',
        '  "actions": [{"type","fieldIntent","value","searchText"}],',
        '  "verificationRules": ["string"],',
        '  "blockerRules": ["string"],',
        '  "confidence": 0.0,',
        '  "notes": "string"',
        "}",
        "Valid action types: FillField, SelectOption, SearchPromptAndSelect,",
        "UploadFile, ClickPrimaryAction, DismissOverlay. Use fieldIntent for",
        "profile-bound values; never inline personal data.",
    ].join("\n");
}
export function buildRepairSystemPrompt() {
    return [
        "You are a WEB-AUTOMATION RECIPE DEVELOPER performing a TARGETED REPAIR.",
        "A recipe failed on ONE widget/field. Patch ONLY that widget's strategy.",
        "You receive a delta-only evidence packet: the failed field, its blocker,",
        "nearby before/after field summaries, relevant widget schemas, recent issues,",
        "and already-verified fields. Do not ask for the whole DOM.",
        "Do not touch fields that are already verified or already filled correctly.",
        "Do NOT rewrite the whole page recipe. Dropdown option-label changes are",
        "handled by the matching policy — they are NOT a reason to rewrite.",
        "Only change widget operation behavior (open/search/Enter/candidate-source/",
        "selection/verification).",
        "",
        "OUTPUT FORMAT — return ONLY a JSON object:",
        "{",
        '  "actions": [{"type","fieldIntent","value","searchText"}],',
        '  "patchedField": "string",',
        '  "explanation": "string",',
        '  "confidence": 0.0',
        "}",
    ].join("\n");
}
// ---------------------------------------------------------------------------
// User messages (evidence)
// ---------------------------------------------------------------------------
export function buildDiscoveryUserMessage(evidence) {
    // Profile schema is KEY NAMES ONLY — never values.
    return JSON.stringify({
        task: evidence.task,
        platformGuess: evidence.platformGuess,
        url: evidence.url,
        stepTitle: evidence.stepTitle,
        profileSchema: evidence.profileSchema,
        visibleFields: evidence.visibleFields,
        visibleButtons: evidence.visibleButtons,
        overlayState: evidence.overlayState,
        ariaSnapshot: evidence.ariaSnapshot?.slice(0, 4000),
        widgetSchemas: evidence.widgetSchemas,
        networkCandidates: evidence.networkCandidates,
        negativeMemory: evidence.negativeMemory,
        safetyPolicy: evidence.safetyPolicy,
    }, null, 2);
}
export function buildRepairUserMessage(evidence) {
    const failedLabel = evidence.failure.fieldLabel;
    const failedIntent = evidence.failure.fieldIntent;
    const relatedVisibleFields = filterRelatedFields(evidence.visibleFields, failedLabel, failedIntent);
    const relatedWidgetSchemas = filterRelatedWidgets(evidence.widgetSchemas, failedLabel, failedIntent);
    const relatedNetworkCandidates = filterRelatedNetworkCandidates(evidence.networkCandidates, failedLabel, failedIntent);
    return JSON.stringify({
        task: evidence.task,
        platformGuess: evidence.platformGuess,
        failedField: evidence.failure.fieldLabel,
        failedIntent: evidence.failure.fieldIntent,
        failedStrategy: evidence.failure.failedStrategy,
        failureBlocker: evidence.failure.blocker,
        relatedVisibleFields,
        visibleButtons: evidence.visibleButtons,
        overlayState: evidence.overlayState,
        failedRecipeActions: evidence.failedRecipe.actions,
        beforeSnapshot: compactSnapshotAroundFailure(evidence.beforeSnapshot, evidence.failure),
        afterSnapshot: compactSnapshotAroundFailure(evidence.afterSnapshot, evidence.failure),
        recentIssues: evidence.recentIssues?.slice(0, 10),
        recentSelections: evidence.recentSelections?.slice(0, 10),
        negativeMemory: evidence.negativeMemory,
        widgetSchemas: relatedWidgetSchemas,
        networkCandidates: relatedNetworkCandidates,
        alreadyVerifiedFields: inferVerifiedFields(evidence.afterSnapshot, evidence.failure),
        safetyPolicy: evidence.safetyPolicy,
    }, null, 2);
}
function norm(s) {
    return (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}
function fieldLooksRelated(label, failedLabel, failedIntent) {
    const labelNorm = norm(label);
    const failedLabelNorm = norm(failedLabel);
    const failedIntentNorm = norm(failedIntent);
    if (!labelNorm)
        return false;
    if (failedLabelNorm && (labelNorm.includes(failedLabelNorm) || failedLabelNorm.includes(labelNorm)))
        return true;
    if (failedIntentNorm && (labelNorm.includes(failedIntentNorm) || failedIntentNorm.includes(labelNorm)))
        return true;
    return false;
}
function filterRelatedFields(fields, failedLabel, failedIntent) {
    if (!Array.isArray(fields))
        return [];
    const related = fields.filter((f) => fieldLooksRelated(f.label, failedLabel, failedIntent));
    if (related.length > 0)
        return related.slice(0, 6);
    return fields.filter((f) => f.required).slice(0, 6);
}
function filterRelatedWidgets(widgets, failedLabel, failedIntent) {
    if (!Array.isArray(widgets))
        return undefined;
    const related = widgets.filter((w) => fieldLooksRelated(w.fieldLabel, failedLabel, failedIntent));
    return related.length > 0 ? related.slice(0, 4) : undefined;
}
function filterRelatedNetworkCandidates(candidates, failedLabel, failedIntent) {
    if (!Array.isArray(candidates))
        return undefined;
    const related = candidates.filter((c) => fieldLooksRelated(c.field, failedLabel, failedIntent));
    return related.length > 0 ? related.slice(0, 4) : undefined;
}
function compactSnapshotAroundFailure(snapshot, failure) {
    if (!snapshot)
        return undefined;
    const fields = Array.isArray(snapshot.fields)
        ? filterRelatedFields(snapshot.fields, failure.fieldLabel, failure.fieldIntent)
        : undefined;
    return {
        url: snapshot.url,
        stepTitle: snapshot.stepTitle,
        requiredMissing: Array.isArray(snapshot.requiredMissing) ? snapshot.requiredMissing : undefined,
        fields,
        buttons: Array.isArray(snapshot.buttons) ? snapshot.buttons.slice(0, 12) : undefined,
    };
}
function inferVerifiedFields(snapshot, failure) {
    if (!snapshot || !Array.isArray(snapshot.fields))
        return [];
    return snapshot.fields
        .filter((f) => f?.filled === true && !fieldLooksRelated(f.label, failure.fieldLabel, failure.fieldIntent))
        .map((f) => String(f.label ?? ""))
        .filter(Boolean)
        .slice(0, 20);
}
// ---------------------------------------------------------------------------
// Response parsing
// ---------------------------------------------------------------------------
const VALID_ACTION_TYPES = new Set([
    "StartApplication",
    "FillField",
    "SelectOption",
    "SelectOptionPath",
    "SearchPromptAndSelect",
    "UploadFile",
    "ClickPrimaryAction",
    "DismissOverlay",
    "SubmitStep",
]);
function extractJson(text) {
    // Strip code fences, find the outermost {...}, repair, parse.
    const fenced = text.replace(/```(?:json)?/gi, "").trim();
    const start = fenced.indexOf("{");
    const end = fenced.lastIndexOf("}");
    const candidate = start >= 0 && end > start ? fenced.slice(start, end + 1) : fenced;
    return JSON.parse(jsonrepair(candidate));
}
/**
 * Normalize a model/recipe fieldIntent to a canonical WorkdayFieldIntent.
 * Handles common generated variants so old/generated recipes still resolve:
 *   files.resume / profile.resume / resumePath          → resume
 *   files.coverLetter / profile.coverLetter / coverLetterPath → coverLetter
 * Other intents are returned unchanged.
 */
export function normalizeFieldIntent(raw) {
    if (!raw)
        return raw;
    const v = raw.toLowerCase().replace(/[\s_]+/g, "");
    // Strip a leading "files." / "profile." namespace.
    const stripped = v.replace(/^(files|profile)\./, "");
    if (/coverletter/.test(stripped))
        return "coverLetter";
    if (/resume|^cv$/.test(stripped))
        return "resume";
    return raw;
}
function toRecipeActions(raw) {
    if (!Array.isArray(raw))
        return [];
    const out = [];
    for (const a of raw) {
        if (!a || typeof a !== "object")
            continue;
        const type = a.type;
        // Only executable action types are accepted; anything else is dropped so
        // the executor never receives an action it cannot perform (no silent complete).
        if (!VALID_ACTION_TYPES.has(type))
            continue;
        // Never accept a final-submit step from the model.
        if (type === "SubmitStep")
            continue;
        const rawIntent = typeof a.fieldIntent === "string" ? a.fieldIntent : undefined;
        const fieldIntent = normalizeFieldIntent(rawIntent);
        const action = {
            type,
            fieldIntent,
            // Drop inline personal values when an intent is present (profile-bound).
            value: fieldIntent ? undefined : typeof a.value === "string" ? a.value : undefined,
            searchText: typeof a.searchText === "string" ? a.searchText : undefined,
        };
        // Preserve the nested-menu path for SelectOptionPath.
        if (Array.isArray(a.optionPath)) {
            action.optionPath = a.optionPath.filter((s) => typeof s === "string");
        }
        // For UploadFile, carry a literal filePath ONLY when there is no fieldIntent;
        // when fieldIntent is present the path is resolved from the profile at runtime
        // (never inline a personal file path).
        if (type === "UploadFile" && !fieldIntent && typeof a.filePath === "string") {
            action.filePath = a.filePath;
        }
        if (a.optional === true)
            action.optional = true;
        out.push(action);
    }
    return out;
}
// ---------------------------------------------------------------------------
// Zod schema for discovery LLM output (Improvement 5: structured output)
// Ported from stagehand packages/core/lib/v3/agent/tools/extract.ts pattern.
// Throws on schema violation rather than silently accepting malformed output.
// ---------------------------------------------------------------------------
export const RecipeOutputSchema = z.object({
    confidence: z.number().min(0).max(1).default(0.5),
    actions: z.array(z.object({
        type: z.enum([
            "StartApplication", "FillField", "SelectOption", "SelectOptionPath",
            "SearchPromptAndSelect", "UploadFile", "ClickPrimaryAction", "DismissOverlay", "SubmitStep",
        ]),
        fieldIntent: z.string().optional(),
        value: z.string().optional(),
        searchText: z.string().optional(),
        optionPath: z.array(z.string()).optional(),
        filePath: z.string().optional(),
        optional: z.boolean().default(false),
    })).min(1, "at least one action required"),
    classification: z.string().optional(),
    stepTitle: z.string().optional(),
    fieldIntents: z.array(z.any()).optional(),
    verificationRules: z.array(z.string()).optional(),
    blockerRules: z.array(z.string()).optional(),
    notes: z.string().optional(),
});
/**
 * Parse a discovery LLM response into a DiscoveryOutput with a concrete Recipe.
 * Throws if no usable actions can be parsed.
 */
export function parseDiscoveryResponse(text, ctx) {
    // extractJson repairs JSON; RecipeOutputSchema.parse throws on invalid shape
    const obj = RecipeOutputSchema.parse(extractJson(text));
    const actions = toRecipeActions(obj.actions);
    if (actions.length === 0) {
        throw new Error("Discovery response contained no valid recipe actions");
    }
    const recipe = {
        id: `${ctx.platform}:${ctx.flow}:${ctx.stepFingerprint}`,
        platform: ctx.platform,
        flow: ctx.flow,
        stepFingerprint: ctx.stepFingerprint,
        actions,
        successCount: 0,
        failCount: 0,
        lastUsed: Date.now(),
    };
    return {
        recipe,
        fieldIntents: obj.fieldIntents,
        verificationRules: obj.verificationRules,
        blockerRules: obj.blockerRules,
        confidence: obj.confidence,
        notes: obj.notes,
    };
}
/**
 * Parse a repair LLM response into a RepairOutput. Patches the failed recipe's
 * actions; only the changed widget should differ.
 */
export function parseRepairResponse(text, failedRecipe) {
    const obj = extractJson(text);
    const patchedActions = toRecipeActions(obj.actions ?? []);
    const actions = patchedActions.length > 0 ? patchedActions : failedRecipe.actions;
    const recipe = {
        ...failedRecipe,
        actions,
        lastUsed: Date.now(),
    };
    return {
        recipe,
        patchedField: typeof obj.patchedField === "string" ? obj.patchedField : undefined,
        explanation: typeof obj.explanation === "string" ? obj.explanation : "Patched widget strategy.",
        confidence: typeof obj.confidence === "number" ? obj.confidence : 0.5,
    };
}
/** Re-export for callers that need the fingerprint helper. */
export const computeStepFingerprint = RecipeStore.computeStepFingerprint;
