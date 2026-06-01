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

/**
 * Aliases — each intent maps to an ordered list of profile keys to try.
 * Includes BOTH this project's profile.json schema paths (personal.*,
 * authorization.*, standardAnswers.*, diversity.*, credentials.*, files.*)
 * and generic fallbacks, so the resolver works whether it receives a
 * flattened ("personal.firstName") or differently-shaped profile.
 */
const INTENT_PROFILE_KEYS: Record<WorkdayFieldIntent, string[]> = {
  firstName: ["personal.firstName", "firstName", "first_name", "name.first", "givenName"],
  lastName: ["personal.lastName", "lastName", "last_name", "name.last", "familyName", "surname"],
  middleName: ["personal.middleName", "middleName", "middle_name", "name.middle"],
  preferredName: ["personal.preferredName", "preferredName", "preferred_name", "nickname"],
  email: ["personal.email", "credentials.email", "email", "emailAddress"],
  addressLine1: ["personal.address", "addressLine1", "address1", "address.line1", "streetAddress", "address"],
  addressLine2: ["personal.address2", "addressLine2", "address2", "address.line2"],
  city: ["personal.city", "city", "address.city", "town"],
  state: ["personal.state", "state", "address.state", "province", "region"],
  country: ["personal.country", "country", "address.country"],
  postalCode: ["personal.zip", "postalCode", "zip", "zipCode", "postcode"],
  phoneCountryCode: ["personal.phoneCountryCode", "phone.countryCode", "phoneCountryCode", "phoneCode", "countryPhoneCode"],
  phoneNumber: ["personal.phone", "phone.number", "phoneNumber", "phone", "mobile", "telephone"],
  phoneExtension: ["personal.phoneExtension", "phone.extension", "phoneExtension", "ext"],
  phoneDeviceType: ["personal.phoneType", "phone.deviceType", "phoneDeviceType", "phoneType"],
  howDidYouHear: ["standardAnswers.howDidYouHear", "howDidYouHear", "source", "referralSource"],
  isPreviousWorker: ["standardAnswers.previouslyEmployed", "isPreviousWorker", "previousWorker", "formerEmployee"],
  linkedin: ["personal.linkedin", "linkedin", "linkedIn", "links.linkedin", "linkedinUrl"],
  website: ["personal.github", "personal.website", "website", "portfolio", "links.website"],
  resume: ["files.resume", "resume", "resumePath", "cv", "resumeFile"],
  coverLetter: ["files.coverLetter", "coverLetter", "coverLetterPath", "coverLetterFile"],
  school: ["education.0.school", "school", "university", "education.school", "college", "institution"],
  degree: ["education.0.degree", "degree", "education.degree", "degreeType"],
  fieldOfStudy: ["education.0.field", "fieldOfStudy", "major", "education.fieldOfStudy", "education.major"],
  graduationDate: ["education.0.endDate", "graduationDate", "education.graduationDate", "gradDate"],
  company: ["workHistory.0.company", "company", "employer", "experience.company", "currentCompany"],
  jobTitle: ["workHistory.0.title", "jobTitle", "title", "experience.title", "position", "currentTitle"],
  startDate: ["workHistory.0.startDate", "startDate", "experience.startDate"],
  endDate: ["workHistory.0.endDate", "endDate", "experience.endDate"],
  currentlyWorking: ["workHistory.0.current", "currentlyWorking", "experience.current"],
  workDescription: ["workHistory.0.description", "workDescription", "experience.description", "responsibilities"],
  workAuthStatus: ["authorization.authorizedInUS", "workAuthStatus", "workAuthorization", "authorized"],
  requireSponsorship: ["authorization.requiresSponsorship", "requireSponsorship", "needsSponsorship", "sponsorship"],
  veteranStatus: ["diversity.veteranStatus", "veteranStatus", "veteran", "eeo.veteran"],
  disabilityStatus: ["diversity.disability", "disabilityStatus", "disability", "eeo.disability"],
  gender: ["diversity.gender", "gender", "eeo.gender", "sex"],
  ethnicity: ["diversity.race", "ethnicity", "race", "eeo.ethnicity", "eeo.race"],
  legallyAuthorized: ["authorization.authorizedInUS", "legallyAuthorized", "authorized"],
  visaType: ["authorization.visaType", "visaType", "visa"],
  other: [],
};

export function resolveValue(
  intent: WorkdayFieldIntent,
  profile: Record<string, any>
): string | undefined {
  const keys = INTENT_PROFILE_KEYS[intent] ?? [];
  for (const key of keys) {
    const v = lookup(profile, key);
    if (v != null && String(v).trim() !== "") return String(v);
  }
  return undefined;
}

/** Look up a (possibly dotted) key in a flat or nested profile. */
function lookup(profile: Record<string, any>, key: string): any {
  // Flat key
  if (key in profile) return profile[key];
  // Dotted path
  if (key.includes(".")) {
    let node: any = profile;
    for (const part of key.split(".")) {
      if (node == null || typeof node !== "object") return undefined;
      node = node[part];
    }
    return node;
  }
  return undefined;
}

/**
 * Normalize a yes/no-ish profile value to a radio answer.
 */
export function resolveYesNo(value: string | undefined): "yes" | "no" | undefined {
  if (value == null) return undefined;
  const v = value.toString().trim().toLowerCase();
  if (/^(yes|true|y|1|authorized|i am)/.test(v)) return "yes";
  if (/^(no|false|n|0|not)/.test(v)) return "no";
  return undefined;
}

// ---------------------------------------------------------------------------
// Context parser — extract profile hints from browser_run_task.context text
// ---------------------------------------------------------------------------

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
export function parseContextIntoProfile(
  context: string,
  base: Record<string, any> = {}
): Record<string, any> {
  const profile: Record<string, any> = { ...base };

  if (!context || typeof context !== "string") return profile;

  // Map label patterns → profile keys
  const FIELD_MAP: Array<[RegExp, string]> = [
    [/first\s*name/i,                    "personal.firstName"],
    [/last\s*name/i,                     "personal.lastName"],
    [/full\s*name/i,                     "personal.fullName"],
    [/middle\s*name/i,                   "personal.middleName"],
    [/email/i,                           "personal.email"],
    [/phone[\s-]*(?:number)?/i,          "personal.phone"],
    [/address[\s-]*(?:line\s*1)?/i,      "personal.address"],
    [/city/i,                            "personal.city"],
    [/state/i,                           "personal.state"],
    [/zip(?:\s*code)?|postal/i,          "personal.zip"],
    [/country/i,                         "personal.country"],
    [/linkedin/i,                        "personal.linkedin"],
    [/github/i,                          "personal.github"],
    [/website|portfolio/i,               "personal.website"],
    [/resume(?:\s*(?:file|path))?/i,     "files.resume"],
    [/cover\s*letter/i,                  "files.coverLetter"],
    // Authorization
    [/authorized?\s+to\s+work/i,         "authorization.authorizedInUS"],
    [/visa\s*(?:type|sponsorship|sponsor)/i, "authorization.visaType"],
    [/requires?\s+(?:visa\s*)?sponsor/i, "authorization.requiresSponsorship"],
    [/work\s*auth(?:orization)?/i,       "authorization.authorizedInUS"],
    // Standard answers
    [/how\s+did\s+you\s+hear/i,          "standardAnswers.howDidYouHear"],
    [/willing\s+to\s+relocate/i,         "standardAnswers.willingToRelocate"],
    [/expected\s*salary/i,               "standardAnswers.expectedSalary"],
    [/years\s+of\s+(?:total\s+)?experience/i, "standardAnswers.yearsOfExperience"],
    // Diversity
    [/gender/i,                          "diversity.gender"],
    [/race|ethnicity/i,                  "diversity.race"],
    [/veteran/i,                         "diversity.veteranStatus"],
    [/disability/i,                      "diversity.disability"],
  ];

  // Parse "Key: Value" lines (handles "- Key: Value" and "Key: Value")
  const lines = context.split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^[-*\s]*([^:]+?):\s*(.+)$/);
    if (!m) continue;
    const label = m[1].trim();
    const value = m[2].trim();
    if (!label || !value) continue;

    for (const [pattern, profileKey] of FIELD_MAP) {
      if (pattern.test(label)) {
        setNestedKey(profile, profileKey, value);
        break;
      }
    }
  }

  return profile;
}

/** Set a dotted-path key on an object, creating intermediate objects. */
function setNestedKey(obj: Record<string, any>, key: string, value: any): void {
  const parts = key.split(".");
  let node = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (typeof node[parts[i]] !== "object" || node[parts[i]] === null) {
      node[parts[i]] = {};
    }
    node = node[parts[i]];
  }
  // Only set if not already present (profile.json values take precedence)
  const last = parts[parts.length - 1];
  if (!(last in node) || node[last] == null || node[last] === "") {
    node[last] = value;
  }
}
