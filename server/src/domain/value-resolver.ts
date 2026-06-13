/**
 * domain/value-resolver.ts — deterministic profile → field value lookup.
 *
 * Ported from browser-agent/value-resolver.ts. No LLM, no I/O.
 * The profile is a flat or nested key→value map loaded from profile/profile.json.
 */

export type FieldIntent =
  | "firstName" | "lastName" | "middleName" | "preferredName"
  | "email" | "addressLine1" | "addressLine2" | "city" | "state"
  | "country" | "postalCode"
  | "phoneCountryCode" | "phoneNumber" | "phoneExtension" | "phoneDeviceType"
  | "howDidYouHear" | "isPreviousWorker"
  | "password"
  | "linkedin" | "website" | "resume" | "coverLetter"
  | "school" | "schoolAliases" | "degree" | "fieldOfStudy" | "graduationDate"
  | "company" | "jobTitle" | "startDate" | "endDate"
  | "currentlyWorking" | "workDescription"
  | "workHistoryCount" | "educationCount"
  | "workAuthStatus" | "requireSponsorship" | "legallyAuthorized" | "visaType"
  | "veteranStatus" | "disabilityStatus" | "gender" | "ethnicity"
  | "other";

const INTENT_KEYS: Record<FieldIntent, string[]> = {
  firstName: ["personal.firstName", "firstName", "first_name", "name.first", "givenName"],
  lastName: ["personal.lastName", "lastName", "last_name", "name.last", "familyName"],
  middleName: ["personal.middleName", "middleName", "middle_name"],
  preferredName: ["personal.preferredName", "preferredName", "nickname"],
  email: ["personal.email", "credentials.email", "email", "emailAddress"],
  password: ["credentials.password", "password"],
  addressLine1: ["personal.address", "addressLine1", "address1", "streetAddress"],
  addressLine2: ["personal.address2", "addressLine2", "address2"],
  city: ["personal.city", "city", "address.city"],
  state: ["personal.state", "state", "address.state", "province"],
  country: ["personal.country", "country", "address.country"],
  postalCode: ["personal.zip", "postalCode", "zip", "zipCode", "postcode"],
  phoneCountryCode: ["dropdownKeywords.Country Phone Code", "dropdownKeywords.Phone Country Code", "personal.phoneCountryCode", "phone.countryCode", "phoneCountryCode"],
  phoneNumber: ["personal.phone", "phone.number", "phoneNumber", "phone", "mobile"],
  phoneExtension: ["personal.phoneExtension", "phone.extension", "phoneExtension"],
  phoneDeviceType: ["personal.phoneType", "phone.deviceType", "phoneDeviceType"],
  howDidYouHear: ["standardAnswers.howDidYouHear", "howDidYouHear", "source"],
  isPreviousWorker: ["standardAnswers.previouslyEmployedHere", "standardAnswers.previouslyEmployed", "isPreviousWorker", "formerEmployee"],
  linkedin: ["personal.linkedin", "linkedin", "linkedinUrl"],
  website: ["personal.github", "personal.website", "website", "portfolio"],
  resume: ["files.resume", "resume", "resumePath"],
  coverLetter: ["files.coverLetter", "coverLetter", "coverLetterPath"],
  school: ["education.0.school", "school", "university", "college"],
  schoolAliases: ["education.0.aliases", "schoolAliases"],
  degree: ["education.0.degree", "degree", "degreeType"],
  fieldOfStudy: ["education.0.field", "fieldOfStudy", "major"],
  graduationDate: ["education.0.endDate", "graduationDate", "gradDate"],
  company: ["workHistory.0.company", "company", "employer"],
  jobTitle: ["workHistory.0.title", "jobTitle", "title", "position"],
  startDate: ["workHistory.0.startDate", "startDate"],
  endDate: ["workHistory.0.endDate", "endDate"],
  currentlyWorking: ["workHistory.0.current", "currentlyWorking"],
  // Descriptions live under different keys across profiles — bullets is the
  // common one. Joined into a paragraph by resolveValue (newline-separated).
  workDescription: ["workHistory.0.description", "workHistory.0.summary", "workHistory.0.bullets", "workHistory.0.responsibilities", "workDescription"],
  workAuthStatus: ["authorization.authorizedInUS", "workAuthStatus", "authorized"],
  requireSponsorship: ["authorization.requiresSponsorship", "requireSponsorship"],
  legallyAuthorized: ["authorization.authorizedInUS", "legallyAuthorized"],
  visaType: ["authorization.visaType", "visaType"],
  veteranStatus: ["diversity.veteranStatus", "veteranStatus"],
  disabilityStatus: ["diversity.disability", "disabilityStatus"],
  gender: ["diversity.gender", "gender"],
  ethnicity: ["diversity.race", "ethnicity", "race"],
  // Handled specially in resolveValue (array length, not a key lookup).
  workHistoryCount: [],
  educationCount: [],
  other: [],
};

export function resolveValue(
  intent: FieldIntent | string,
  profile: Record<string, unknown>,
  index = 0,
): string | undefined {
  // Count intents: how many entries a list-backed section has, so the agent
  // knows how many "Add Another" rounds to perform.
  if (intent === "workHistoryCount") return arrayLength(profile, "workHistory");
  if (intent === "educationCount") return arrayLength(profile, "education");

  let keys = INTENT_KEYS[intent as FieldIntent] ?? [];
  if (index > 0) {
    // Re-target list-backed intents (Work Experience / Education) at the Nth
    // entry. Flat fallbacks like "company" are dropped — they'd wrongly return
    // the first entry's value for every index.
    keys = keys
      .filter((k) => /^(workHistory|education)\.0\./.test(k))
      .map((k) => k.replace(/^(workHistory|education)\.0\./, `$1.${index}.`));
  }
  for (const key of keys) {
    const v = lookup(profile, key);
    if (Array.isArray(v)) {
      // Bullets read best as a multi-line description; other lists stay comma-joined.
      const sep = /\.bullets$/.test(key) ? "\n" : ", ";
      const joined = v.map((x) => String(x).trim()).filter(Boolean).join(sep);
      if (joined !== "") return joined;
      continue;
    }
    if (v != null && String(v).trim() !== "") return String(v);
  }
  return undefined;
}

/** Length of a top-level profile array as a string ("0" when absent). */
function arrayLength(profile: Record<string, unknown>, key: string): string {
  const v = lookup(profile, key);
  return Array.isArray(v) ? String(v.length) : "0";
}

export function resolveYesNo(value: string | undefined): "yes" | "no" | undefined {
  if (value == null) return undefined;
  const v = value.toString().trim().toLowerCase();
  if (/^(yes|true|y|1|authorized|i am)/.test(v)) return "yes";
  if (/^(no|false|n|0|not)/.test(v)) return "no";
  return undefined;
}

/** All valid FieldIntent keys (for the LLM tool schema). */
export const ALL_INTENTS: FieldIntent[] = Object.keys(INTENT_KEYS) as FieldIntent[];

function lookup(profile: Record<string, unknown>, key: string): unknown {
  if (key in profile) return profile[key];
  if (key.includes(".")) {
    let node: unknown = profile;
    for (const part of key.split(".")) {
      if (node == null || typeof node !== "object") return undefined;
      node = (node as Record<string, unknown>)[part];
    }
    return node;
  }
  return undefined;
}

/** Parse a context string (e.g. "First Name: Alice\nEmail: alice@example.com") into profile. */
export function parseContextIntoProfile(
  context: string,
  base: Record<string, unknown> = {},
): Record<string, unknown> {
  const profile: Record<string, unknown> = { ...base };
  if (!context) return profile;
  const FIELD_MAP: Array<[RegExp, string]> = [
    [/first\s*name/i, "personal.firstName"],
    [/last\s*name/i, "personal.lastName"],
    [/email/i, "personal.email"],
    [/phone/i, "personal.phone"],
    [/city/i, "personal.city"],
    [/state/i, "personal.state"],
    [/zip|postal/i, "personal.zip"],
    [/country/i, "personal.country"],
    [/address/i, "personal.address"],
    [/linkedin/i, "personal.linkedin"],
    [/resume/i, "files.resume"],
    [/authorized?\s+to\s+work/i, "authorization.authorizedInUS"],
    [/requires?\s+sponsor/i, "authorization.requiresSponsorship"],
  ];
  for (const line of context.split(/\r?\n/)) {
    const m = line.match(/^[-*\s]*([^:]+?):\s*(.+)$/);
    if (!m) continue;
    for (const [pattern, profileKey] of FIELD_MAP) {
      if (pattern.test(m[1].trim())) {
        setNested(profile, profileKey, m[2].trim());
        break;
      }
    }
  }
  return profile;
}

function setNested(obj: Record<string, unknown>, key: string, value: unknown): void {
  const parts = key.split(".");
  let node = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (typeof node[parts[i]!] !== "object" || node[parts[i]!] === null) {
      node[parts[i]!] = {};
    }
    node = node[parts[i]!] as Record<string, unknown>;
  }
  const last = parts[parts.length - 1]!;
  if (!(last in node) || node[last] == null) node[last] = value;
}
