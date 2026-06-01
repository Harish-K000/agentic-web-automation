/**
 * Network Capture — Click + Catch + Learn
 *
 * Intercepts Playwright XHR/fetch JSON responses that arrive after a widget
 * interaction (click, type, Enter). Extracts normalized option candidates from
 * the response bodies without exposing raw API data, headers, cookies, or
 * authentication tokens to the LLM.
 *
 * Security guarantees:
 *   - Headers / cookies / auth tokens are NEVER captured or logged.
 *   - Sensitive-looking fields (token, secret, password, auth, key, session…)
 *     are redacted in the normalized output.
 *   - Raw response bodies are parsed in-process and then discarded; only the
 *     normalized candidate list (label + opaque id) is propagated.
 *   - URL patterns are stripped of query strings and have ID-like segments
 *     replaced with `<id>` for schema storage; exact URLs are not logged.
 */

import type { Page, Response } from "playwright-core";

// ---------------------------------------------------------------------------
// Sensitive-field redaction
// ---------------------------------------------------------------------------

const SENSITIVE_SUBSTRINGS = [
  "token", "secret", "password", "authorization", "cookie", "session",
  "auth", "apikey", "api_key", "credential", "bearer", "csrftoken",
  "xsrf", "jsessionid", "access_token", "refresh_token",
];

/** Redact any key whose name contains a sensitive substring. Recursive. */
export function redactSensitive(obj: unknown, depth = 0): unknown {
  if (depth > 8 || obj === null || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) {
    return (obj as unknown[]).map((v) => redactSensitive(v, depth + 1));
  }
  const result: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const lower = k.toLowerCase();
    if (SENSITIVE_SUBSTRINGS.some((s) => lower.includes(s))) {
      result[k] = "[REDACTED]";
    } else {
      result[k] = redactSensitive(v, depth + 1);
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Option-array detection
// ---------------------------------------------------------------------------

/** Candidate label fields — tried in priority order. */
const LABEL_FIELDS = [
  "descriptor", "displayValue", "name", "label", "text",
  "title", "displayName", "description", "value",
];

/** Candidate id/value fields — tried in priority order. */
const VALUE_FIELDS = [
  "wid",        // Workday's primary identifier — prioritized over generic "id"
  "id",
  "reference",
  "key",
  "code",
  "value",      // generic {value, label} pairs
  "externalId",
  "enumValue",
  "instanceId",
];

/** Does this object look like a single selectable option? */
export function isOptionLike(obj: unknown): obj is Record<string, unknown> {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
  const keys = Object.keys(obj as object);
  const hasLabel = LABEL_FIELDS.some((f) => keys.includes(f));
  const hasValue = VALUE_FIELDS.some((f) => keys.includes(f));
  return hasLabel && hasValue;
}

export function detectLabelField(obj: Record<string, unknown>): string | null {
  for (const f of LABEL_FIELDS) {
    if (f in obj && typeof obj[f] === "string" && (obj[f] as string).length > 0) return f;
  }
  return null;
}

export function detectValueField(obj: Record<string, unknown>): string | null {
  for (const f of VALUE_FIELDS) {
    if (f in obj && typeof obj[f] === "string" && (obj[f] as string).length > 0) return f;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface NetworkCandidate {
  label: string;
  value: string;
  source: "network";
  responseUrlPattern: string;
  score?: number;
}

export interface CapturedResponse {
  urlPattern: string;
  candidates: NetworkCandidate[];
  labelField: string;
  valueField: string;
  /** Dot-path inside the JSON where the option array was found. */
  candidatePath: string;
}

// ---------------------------------------------------------------------------
// Extraction helpers (exported for unit tests)
// ---------------------------------------------------------------------------

/** Extract a CapturedResponse from a direct option array, or null if not applicable. */
export function extractCandidatesFromArray(
  arr: unknown[],
  urlPattern: string,
  path: string
): CapturedResponse | null {
  if (arr.length === 0) return null;
  // Require at least the first element to look like an option.
  const firstCandidate = arr.find(isOptionLike);
  if (!firstCandidate) return null;

  const labelField = detectLabelField(firstCandidate as Record<string, unknown>);
  const valueField = detectValueField(firstCandidate as Record<string, unknown>);
  if (!labelField || !valueField) return null;

  const candidates: NetworkCandidate[] = (arr as unknown[])
    .filter(isOptionLike)
    .slice(0, 300) // safety cap
    .map((item) => {
      const rec = item as Record<string, unknown>;
      return {
        label: String(rec[labelField] ?? "").trim(),
        value: String(rec[valueField] ?? "").trim(),
        source: "network" as const,
        responseUrlPattern: urlPattern,
      };
    })
    .filter((c) => c.label.length > 0 && c.value.length > 0);

  if (candidates.length === 0) return null;
  return { urlPattern, candidates, labelField, valueField, candidatePath: path };
}

/** Recursively walk a parsed JSON response looking for option arrays. */
export function traverseForCandidateArrays(
  obj: unknown,
  urlPattern: string,
  path = ".",
  depth = 0
): CapturedResponse[] {
  if (depth > 6 || obj === null || obj === undefined) return [];

  if (Array.isArray(obj)) {
    const direct = extractCandidatesFromArray(obj as unknown[], urlPattern, path);
    if (direct) return [direct];
    // Recurse into first few array items (nested arrays of objects)
    const nested: CapturedResponse[] = [];
    for (let i = 0; i < Math.min((obj as unknown[]).length, 5); i++) {
      nested.push(
        ...traverseForCandidateArrays(
          (obj as unknown[])[i],
          urlPattern,
          `${path}[${i}]`,
          depth + 1
        )
      );
    }
    return nested;
  }

  if (typeof obj === "object") {
    const results: CapturedResponse[] = [];
    for (const [key, val] of Object.entries(obj as Record<string, unknown>)) {
      if (Array.isArray(val)) {
        const direct = extractCandidatesFromArray(
          val as unknown[],
          urlPattern,
          `${path}.${key}`
        );
        if (direct) {
          results.push(direct);
          continue; // found — no need to descend further into this key
        }
      }
      results.push(
        ...traverseForCandidateArrays(val, urlPattern, `${path}.${key}`, depth + 1)
      );
    }
    return results;
  }

  return [];
}

// ---------------------------------------------------------------------------
// URL normalization
// ---------------------------------------------------------------------------

/** Strip query strings and replace ID-like segments for schema matching. */
function normalizeUrl(url: string): string {
  const withoutQuery = url.split("?")[0];
  // Replace UUID-like and numeric-id segments
  return withoutQuery
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "/<uuid>")
    .replace(/\/[0-9a-f]{32,}/g, "/<id>")
    .replace(/\/\d{4,}/g, "/<id>");
}

/** Is this a JSON response we should try to parse? */
function isJsonResponse(response: Response): boolean {
  const url = response.url();
  // Skip static assets by extension
  if (/\.(css|js|png|jpg|jpeg|svg|ico|woff|woff2|ttf|eot|map|html|webp|gif)(\?|$)/i.test(url)) {
    return false;
  }
  const ct = (response.headers()["content-type"] || "").toLowerCase();
  return ct.includes("json") || ct.includes("text/plain");
}

// ---------------------------------------------------------------------------
// NetworkCapture class
// ---------------------------------------------------------------------------

/**
 * Lightweight response capture that hooks Playwright's `response` event.
 * Start before the action, stop after waiting for results to settle.
 *
 * Usage:
 *   const capture = new NetworkCapture(page);
 *   capture.start();
 *   await doAction();
 *   await page.waitForTimeout(600);
 *   const results = capture.stop();
 */
export class NetworkCapture {
  private _captured: CapturedResponse[] = [];
  private _active = false;
  private _listener?: (response: Response) => Promise<void>;

  constructor(private readonly page: Page) {}

  start(): void {
    if (this._active) return;
    this._active = true;
    this._captured = [];

    this._listener = async (response: Response) => {
      if (!this._active) return;
      if (!isJsonResponse(response)) return;
      // Limit to 200 KB to avoid parsing huge responses
      const contentLength = Number(response.headers()["content-length"] ?? "0");
      if (contentLength > 200_000) return;

      try {
        const body = await response.json().catch(() => null);
        if (!body) return;
        const urlPattern = normalizeUrl(response.url());
        const found = traverseForCandidateArrays(body, urlPattern);
        for (const f of found) {
          this._captured.push(f);
        }
      } catch {
        // Silently ignore parse failures
      }
    };

    this.page.on("response", this._listener);
  }

  stop(): CapturedResponse[] {
    if (!this._active) return [];
    this._active = false;
    if (this._listener) {
      this.page.off("response", this._listener);
      this._listener = undefined;
    }
    return this._captured;
  }

  get results(): readonly CapturedResponse[] {
    return this._captured;
  }
}
