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
import { z } from "zod";
import type { Platform, Recipe } from "../browser-agent/types.js";
import { RecipeStore } from "../browser-agent/recipes/store.js";
import type { DiscoveryEvidence, RepairEvidence, DiscoveryOutput, RepairOutput } from "./recipe-types.js";
export declare function buildDiscoverySystemPrompt(): string;
export declare function buildRepairSystemPrompt(): string;
export declare function buildDiscoveryUserMessage(evidence: DiscoveryEvidence): string;
export declare function buildRepairUserMessage(evidence: RepairEvidence): string;
/**
 * Normalize a model/recipe fieldIntent to a canonical WorkdayFieldIntent.
 * Handles common generated variants so old/generated recipes still resolve:
 *   files.resume / profile.resume / resumePath          → resume
 *   files.coverLetter / profile.coverLetter / coverLetterPath → coverLetter
 * Other intents are returned unchanged.
 */
export declare function normalizeFieldIntent(raw: string | undefined): string | undefined;
export declare const RecipeOutputSchema: z.ZodObject<{
    confidence: z.ZodDefault<z.ZodNumber>;
    actions: z.ZodArray<z.ZodObject<{
        type: z.ZodEnum<["StartApplication", "FillField", "SelectOption", "SelectOptionPath", "SearchPromptAndSelect", "UploadFile", "ClickPrimaryAction", "DismissOverlay", "SubmitStep"]>;
        fieldIntent: z.ZodOptional<z.ZodString>;
        value: z.ZodOptional<z.ZodString>;
        searchText: z.ZodOptional<z.ZodString>;
        optionPath: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        filePath: z.ZodOptional<z.ZodString>;
        optional: z.ZodDefault<z.ZodBoolean>;
    }, "strip", z.ZodTypeAny, {
        type: "StartApplication" | "FillField" | "SelectOption" | "SelectOptionPath" | "SearchPromptAndSelect" | "UploadFile" | "ClickPrimaryAction" | "DismissOverlay" | "SubmitStep";
        optional: boolean;
        value?: string | undefined;
        filePath?: string | undefined;
        fieldIntent?: string | undefined;
        searchText?: string | undefined;
        optionPath?: string[] | undefined;
    }, {
        type: "StartApplication" | "FillField" | "SelectOption" | "SelectOptionPath" | "SearchPromptAndSelect" | "UploadFile" | "ClickPrimaryAction" | "DismissOverlay" | "SubmitStep";
        value?: string | undefined;
        filePath?: string | undefined;
        fieldIntent?: string | undefined;
        searchText?: string | undefined;
        optionPath?: string[] | undefined;
        optional?: boolean | undefined;
    }>, "many">;
    classification: z.ZodOptional<z.ZodString>;
    stepTitle: z.ZodOptional<z.ZodString>;
    fieldIntents: z.ZodOptional<z.ZodArray<z.ZodAny, "many">>;
    verificationRules: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
    blockerRules: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
    notes: z.ZodOptional<z.ZodString>;
}, "strip", z.ZodTypeAny, {
    actions: {
        type: "StartApplication" | "FillField" | "SelectOption" | "SelectOptionPath" | "SearchPromptAndSelect" | "UploadFile" | "ClickPrimaryAction" | "DismissOverlay" | "SubmitStep";
        optional: boolean;
        value?: string | undefined;
        filePath?: string | undefined;
        fieldIntent?: string | undefined;
        searchText?: string | undefined;
        optionPath?: string[] | undefined;
    }[];
    confidence: number;
    stepTitle?: string | undefined;
    notes?: string | undefined;
    classification?: string | undefined;
    fieldIntents?: any[] | undefined;
    verificationRules?: string[] | undefined;
    blockerRules?: string[] | undefined;
}, {
    actions: {
        type: "StartApplication" | "FillField" | "SelectOption" | "SelectOptionPath" | "SearchPromptAndSelect" | "UploadFile" | "ClickPrimaryAction" | "DismissOverlay" | "SubmitStep";
        value?: string | undefined;
        filePath?: string | undefined;
        fieldIntent?: string | undefined;
        searchText?: string | undefined;
        optionPath?: string[] | undefined;
        optional?: boolean | undefined;
    }[];
    stepTitle?: string | undefined;
    confidence?: number | undefined;
    notes?: string | undefined;
    classification?: string | undefined;
    fieldIntents?: any[] | undefined;
    verificationRules?: string[] | undefined;
    blockerRules?: string[] | undefined;
}>;
export type RecipeOutput = z.infer<typeof RecipeOutputSchema>;
/**
 * Parse a discovery LLM response into a DiscoveryOutput with a concrete Recipe.
 * Throws if no usable actions can be parsed.
 */
export declare function parseDiscoveryResponse(text: string, ctx: {
    platform: Platform;
    flow: string;
    stepFingerprint: string;
    model: string;
}): DiscoveryOutput;
/**
 * Parse a repair LLM response into a RepairOutput. Patches the failed recipe's
 * actions; only the changed widget should differ.
 */
export declare function parseRepairResponse(text: string, failedRecipe: Recipe): RepairOutput;
/** Re-export for callers that need the fingerprint helper. */
export declare const computeStepFingerprint: typeof RecipeStore.computeStepFingerprint;
