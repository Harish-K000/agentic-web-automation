/**
 * Widget Schema Store — Click + Catch + Learn
 *
 * Persists learned interaction schemas for typeahead/search-prompt widgets.
 * A schema captures the minimum reproducible recipe for a widget class:
 *   - Which URL pattern to wait for (endpoint)
 *   - Which JSON path contains options
 *   - Which field names carry label / id
 *   - Whether Enter must be pressed to trigger the fetch
 *
 * Keys are (platform, normalizedFieldLabel, endpointPattern) — never job
 * URLs, never cookies, headers, tokens, or full response bodies.
 *
 * A schema graduates from "candidate" to "verified" after 2 successful uses.
 * Schemas with repeated failures are deprioritized by reducing their score.
 */

import { join, dirname } from "path";
import { readFile, writeFile, mkdir } from "fs/promises";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface WidgetSchema {
  /** e.g. "workday", "greenhouse" */
  platform: string;
  /** Normalized (lowercase, stripped) field label used as part of the key. */
  fieldLabel: string;
  /** URL with IDs replaced by `<id>` / `<uuid>` — never an exact job URL. */
  endpointPattern: string;
  method: string;
  /** Dot-path inside the JSON where the option array lives. */
  candidatePath: string;
  /** Key in each option object that holds the visible label. */
  labelField: string;
  /** Key in each option object that holds the id/value. */
  valueField: string;
  /** Whether pressing Enter triggers the remote fetch. */
  requiresEnter: boolean;
  /** Number of times this schema led to a successful commit. */
  successCount: number;
  /** Number of times this schema was tried but failed to commit. */
  failCount: number;
  firstSeen: string;
  lastUsed: string;

  // ── Widget engine extensions (all optional for backward compat) ──────────

  /** Classified widget type (e.g. "hierarchical_select"). */
  widgetType?: string;
  /** Which resolver handled this widget (e.g. "hierarchical-select"). */
  resolverType?: string;
  /** Stable selectors for parent/folder signals. */
  parentSignals?: string[];
  /** Stable selectors for leaf signals. */
  leafSignals?: string[];
  /** Whether a search button must be clicked (vs. Enter or auto-search). */
  requiresSearchButton?: boolean;
  /** How the committed value was verified (e.g. "selectedChip", "inputValue"). */
  verificationSignal?: string;
  /** Successful option navigation path (e.g. ["Job Board", "Indeed"]). */
  successfulOptionPath?: string[];
  /** ISO timestamp of last successful verification. */
  lastVerifiedAt?: string;
  /** Semantic intent (e.g. "howDidYouHear") — for signature-based lookup. */
  fieldIntent?: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function normalizeLabel(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

// ---------------------------------------------------------------------------
// WidgetSchemaStore
// ---------------------------------------------------------------------------

export class WidgetSchemaStore {
  private schemas = new Map<string, WidgetSchema>();
  private dirty = false;

  constructor(private readonly storePath: string) {}

  static defaultPath(cwd: string): string {
    return join(cwd, ".local-agent", "widget-schemas.json");
  }

  private static key(
    platform: string,
    fieldLabel: string,
    endpointPattern: string
  ): string {
    return `${platform}::${normalizeLabel(fieldLabel)}::${endpointPattern}`;
  }

  async load(): Promise<void> {
    try {
      const raw = await readFile(this.storePath, "utf8");
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        for (const s of arr as WidgetSchema[]) {
          const k = WidgetSchemaStore.key(s.platform, s.fieldLabel, s.endpointPattern);
          this.schemas.set(k, s);
        }
      }
    } catch {
      // No existing store — start fresh
    }
  }

  async save(): Promise<void> {
    if (!this.dirty) return;
    try {
      const dir = dirname(this.storePath);
      await mkdir(dir, { recursive: true });
      await writeFile(
        this.storePath,
        JSON.stringify([...this.schemas.values()], null, 2),
        "utf8"
      );
      this.dirty = false;
    } catch {
      // Best-effort — never crash the runner over a schema write failure
    }
  }

  /**
   * Find the best-matching schema for a (platform, fieldLabel) pair.
   *
   * Scoring: successCount×2 − failCount.
   * Schemas that have never succeeded and failed ≥2 times are excluded.
   * Returns undefined when no suitable schema exists.
   */
  getSchema(platform: string, fieldLabel: string): WidgetSchema | undefined {
    const normalized = normalizeLabel(fieldLabel);
    let best: WidgetSchema | undefined;
    let bestScore = -Infinity;

    for (const s of this.schemas.values()) {
      if (s.platform !== platform) continue;
      if (normalizeLabel(s.fieldLabel) !== normalized) continue;
      // Exclude schemas that have only failed
      if (s.successCount === 0 && s.failCount >= 2) continue;
      const score = s.successCount * 2 - s.failCount;
      if (score > bestScore) {
        bestScore = score;
        best = s;
      }
    }

    return best;
  }

  /**
   * Find a schema by platform + fieldIntent + widgetType (widget signature).
   * Used for non-network widgets (e.g. hierarchical_select) where there is
   * no endpoint pattern to match. Falls back to getSchema() if not found.
   */
  getSchemaBySignature(
    platform: string,
    fieldIntent: string,
    widgetType?: string
  ): WidgetSchema | undefined {
    let best: WidgetSchema | undefined;
    let bestScore = -Infinity;

    for (const s of this.schemas.values()) {
      if (s.platform !== platform) continue;
      if (s.fieldIntent && s.fieldIntent === fieldIntent) {
        // If widgetType is specified, prefer exact match
        if (widgetType && s.widgetType === widgetType) {
          const score = s.successCount * 3 - s.failCount;
          if (score > bestScore) { bestScore = score; best = s; }
        } else if (!widgetType) {
          const score = s.successCount * 2 - s.failCount;
          if (score > bestScore) { bestScore = score; best = s; }
        }
      }
    }

    return best;
  }

  /** Called after a successful widget resolution + field commit. */
  async recordSuccess(
    partial: Omit<WidgetSchema, "successCount" | "failCount" | "firstSeen" | "lastUsed">
  ): Promise<void> {
    const k = WidgetSchemaStore.key(
      partial.platform,
      partial.fieldLabel,
      partial.endpointPattern
    );
    const now = new Date().toISOString();
    const existing = this.schemas.get(k);
    if (existing) {
      existing.successCount++;
      existing.lastUsed = now;
      existing.candidatePath = partial.candidatePath;
      existing.labelField = partial.labelField;
      existing.valueField = partial.valueField;
      existing.requiresEnter = partial.requiresEnter;
      if (partial.widgetType) existing.widgetType = partial.widgetType;
      if (partial.resolverType) existing.resolverType = partial.resolverType;
      if (partial.parentSignals) existing.parentSignals = partial.parentSignals;
      if (partial.leafSignals) existing.leafSignals = partial.leafSignals;
      if (partial.requiresSearchButton !== undefined) existing.requiresSearchButton = partial.requiresSearchButton;
      if (partial.verificationSignal) existing.verificationSignal = partial.verificationSignal;
      if (partial.successfulOptionPath) existing.successfulOptionPath = partial.successfulOptionPath;
      if (partial.lastVerifiedAt) existing.lastVerifiedAt = partial.lastVerifiedAt;
      if (partial.fieldIntent) existing.fieldIntent = partial.fieldIntent;
    } else {
      this.schemas.set(k, {
        ...partial,
        fieldLabel: normalizeLabel(partial.fieldLabel),
        successCount: 1,
        failCount: 0,
        firstSeen: now,
        lastUsed: now,
      });
    }
    this.dirty = true;
    await this.save();
  }

  /** Called when a previously learned schema led to a commit failure. */
  async recordFailure(
    platform: string,
    fieldLabel: string,
    endpointPattern: string
  ): Promise<void> {
    const k = WidgetSchemaStore.key(platform, fieldLabel, endpointPattern);
    const existing = this.schemas.get(k);
    if (existing) {
      existing.failCount++;
      existing.lastUsed = new Date().toISOString();
      this.dirty = true;
      await this.save();
    }
  }

  /** All stored schemas — for diagnostics only; never sent to LLM. */
  allSchemas(): WidgetSchema[] {
    return [...this.schemas.values()];
  }
}
