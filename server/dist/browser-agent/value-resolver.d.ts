/**
 * Value Resolver
 *
 * Maps a field (label + intent) to the value that should be filled, drawing
 * from the flat profile map.  This is deterministic — no LLM call — so the
 * orchestrator never asks a model "should I call read_page?".  It only asks the
 * model (optionally, elsewhere) for genuinely ambiguous free-text answers.
 *
 * The profile is a flat key→value map, e.g.:
 *   { firstName: "Akash", lastName: "Sureshkumar", city: "Buffalo",
 *     "phone.number": "(716) 709-0514", "phone.countryCode": "United States of America (+1)",
 *     state: "New York", postalCode: "14214", addressLine1: "77 Heath St",
 *     "howDidYouHear": "LinkedIn", "workAuth.authorized": "yes", ... }
 */
import type { WorkdayFieldIntent } from "./types.js";
export declare function resolveValue(intent: WorkdayFieldIntent, profile: Record<string, any>): string | undefined;
/**
 * Normalize a yes/no-ish profile value to a radio answer.
 */
export declare function resolveYesNo(value: string | undefined): "yes" | "no" | undefined;
/**
 * Parse a freeform `context` string (from browser_run_task or the applicant
 * profile block) and merge the extracted values into the profile.
 *
 * This is deterministic — no LLM call.  It handles the common patterns emitted
 * by proficiently:apply and the job-auto-apply skill:
 *   - "First Name: Akash"
 *   - "Email: foo@bar.com"
 *   - "Authorized to work in the US: YES — F-1 OPT / STEM OPT"
 *   - "Resume: profile/resume.pdf"
 */
export declare function parseContextIntoProfile(context: string, base?: Record<string, any>): Record<string, any>;
