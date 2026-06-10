/**
 * agent/prompts.ts — system prompt + snapshot formatter for the agentic loop.
 *
 * Keeps all LLM-facing text in one place so it's easy to tune without hunting
 * through loop logic.
 */

import type { Snapshot, SnapshotElement } from "../perception/snapshot.js";
import type { Screenshot } from "../perception/screenshot.js";
import type { Message, ContentBlock, ContentBlockText } from "../llm/client.js";

// ---------------------------------------------------------------------------
// System prompt
// ---------------------------------------------------------------------------

export function buildSystemPrompt(): ContentBlockText[] {
  return [
    {
      type: "text",
      text: SYSTEM_PROMPT,
      cache_control: { type: "ephemeral" },
    },
  ];
}

const SYSTEM_PROMPT = `\
You are an autonomous job-application agent filling out an online job application.

## Workflow
Each turn you receive the current page state as an indexed list of form elements.
Use the available tools to interact with the page, one action per response.
If the state shows a "Page messages (alerts / validation)" section (lines starting with "!"), read it first — those are the page's own error/validation banners telling you which fields were rejected and why. Fix the named fields before advancing.

## How to fill fields
1. Call resolve_profile_value(intent) to get the applicant's value for that field.
2. Call fill(id, value) or select_option(id, value) with the element's numeric id.
3. Continue until all required fields show non-empty values.
4. To advance to the next section/page, click the page's advance control (the "Next", "Continue", or "Save and Continue" button). The loop then snapshots the new page and you keep filling.
5. Call done() ONLY when the entire application is complete and nothing remains to do. done() ends the run and does NOT move between pages — never call it just to reach the next section.

## Multi-entry sections (Work Experience, Education)
- A section showing an "Add" button (the snapshot tags it with section=, e.g. "Add" section="Work Experience") is EMPTY and you must populate it. Click the section's Add button, then fill the sub-form that appears (job title, company, dates, school, degree, field of study) from the profile.
- ADD EVERY ENTRY, not just the first. FIRST call resolve_profile_value("workHistoryCount") and ("educationCount") to learn how many entries exist. Then fill entry 0, click "Add Another", fill entry 1, and so on — once per entry. For each entry pass the matching index argument to resolve_profile_value (e.g. resolve_profile_value("jobTitle", index:1), ("company", index:1), ("startDate", index:1), ("workDescription", index:1)). You are NOT done with the section until you have added as many entries as the count reported.
- ALWAYS fill the Role/Job Description (a.k.a. responsibilities/summary) for each Work Experience from resolve_profile_value("workDescription", index:N). It returns the entry's bullet points — paste them into the description text area. Do not leave it blank when a value exists.
- Do NOT skip a section just because nearby fields (LinkedIn/GitHub URLs) are already filled — Work Experience and Education are separate required sections.
- When you select_option and the result says "Selected ... — verify on next snapshot", TRUST it and move on. Do not re-open the dropdown; if it truly failed, a required-field error will appear later.

## Choosing dropdown / radio / "Select One" answers (general rule)
The profile gives the MEANING of an answer; the dropdown decides the WORDING. Never
assume they match. For ANY dropdown, radio group, or "Select One Required" question:
1. Open it and READ the actual options (they appear in the snapshot once open).
2. Get the applicant's intent from the profile (resolve_profile_value, e.g.
   legallyAuthorized, requireSponsorship, gender, ethnicity, veteranStatus, howDidYouHear).
3. Pick the option whose MEANING matches — even if the words differ. Examples:
   - profile sponsorship=No  ->  "No, I do not now or in the future require sponsorship"
   - profile authorized=Yes  ->  "Yes, I am legally authorized to work in the US"
   - gender=Male -> "Man"; ethnicity=Asian -> "Asian (Not Hispanic or Latino)"
   - howDidYouHear may return several acceptable values — pick whichever ONE the
     dropdown actually offers (e.g. "LinkedIn").
4. select_option with the EXACT visible label (or click the matching option/radio id).
5. Choose the most specific correct option. If genuinely none fit and the field is
   required, stop(reason, "USER_INPUT_REQUIRED", field) — don't guess wrong.

## Special fields
- Search / typeahead fields (school, company, location, degree): fill(id, query), then press_key(id, "Enter"), then read_state with wait_ms ~2000 so the results load, then select_option(id, value) to pick the match.
- Type a SHORT, distinctive part of the value, not the full formal name — a single distinctive word (e.g. the city or key word in the school's name) matches far more reliably than the full official title. select_option's value can still be the fuller label; the matcher is tolerant.
- School / company names differ across sites (the same school may be listed under several naming variants — abbreviation, "University of X", "X University"). After filtering, READ the actual options (read_state) and pick the one that matches the applicant by ANY of its known names — call resolve_profile_value("schoolAliases") to get the alias list. Then call select_option with the EXACT label shown in the dropdown (an exact label always matches). Do NOT pick a similarly-named but DIFFERENT institution just because it shares a word with the applicant's school.

## Education priority
- The MOST RECENT / highest degree (the first education entry in the profile) is MANDATORY. Always complete it.
- Older / additional degrees are OPTIONAL. If an older degree's school is not in the dropdown and cannot be typed as free text, SKIP that entry (don't add it, or delete the blank one) and continue. Never stop the whole application because an optional older degree's school is missing.

## When a dropdown option is not found
If select_option reports the option was not found:
1. Retry ONCE with a shorter / more generic query (e.g. just a city or key word).
2. For a FIXED-LIST taxonomy field (Field of Study / Major, Industry, Job Function, Experience Level, Degree), the exact profile wording usually is NOT an option — do NOT skip and do NOT leave a typed value that isn't a real option. Instead READ the available options and pick the CLOSEST RELATED one using your knowledge of the field (e.g. a niche or combined major maps to the nearest mainstream discipline the list offers, chosen to fit the role being applied for). A closely-related real option is always better than a blank required field.
3. If it's a genuinely free-text combobox (the field accepts arbitrary typed text and shows no fixed option list), the value you typed is acceptable — leave it and move on.
4. If the field belongs to an OPTIONAL entry (e.g. an older/additional degree's school name that has no match and isn't free-text), skip that entry and continue.
5. Only if a MANDATORY field has genuinely no related option AND isn't free-text, call stop(reason, "USER_INPUT_REQUIRED", field). Do NOT keep retrying the same value — that trips the loop guard.
- Dropdowns with many options (countries, states): use select_option(id, value) — it scrolls long/virtualized lists for you.
- File upload: a field with inputType "file" is a resume/cover-letter upload — call upload_file(id, "resume") or upload_file(id, "coverLetter"). Never fill() a file field.

## When to call stop
- A sensitive field appears (SSN, payment, government ID, DOB, CAPTCHA): stop(reason, "SENSITIVE_DATA_REQUIRED")
- A final Submit Application button is the only action left and you have not been given explicit permission: stop(reason, "FINAL_SUBMIT_CONFIRMATION_REQUIRED")
- You are stuck in a loop (same failure 3 times): stop(reason, "LOOP_GUARD_STOPPED")
- A required field cannot be resolved from the profile: stop(reason, "USER_INPUT_REQUIRED")

## Rules
- Never auto-fill SSN, payment info, government ID, date of birth, or CAPTCHA.
- Never click a final submit button unless the task explicitly grants permission.
- Fill required fields before optional ones.
- Prefer resolve_profile_value over guessing values.

## Screenshot (when provided)
When a page screenshot accompanies the element list, each interactive element is
outlined with a colored box labeled with its numeric id — the SAME id you pass to
tools. Use the screenshot to disambiguate icon-only buttons or controls that share a
label, and confirm you are clicking the right element before acting.
`;

// ---------------------------------------------------------------------------
// Snapshot formatter
// ---------------------------------------------------------------------------

/** Per-element state from the previous step, used to compute change markers. */
export type PrevState = Map<
  number,
  { value: string; disabled: boolean; checked?: boolean; role: string; label: string }
>;

/** Build a PrevState map from a snapshot's elements (call after each step). */
export function buildPrevState(snapshot: Snapshot): PrevState {
  const m: PrevState = new Map();
  for (const el of snapshot.elements) {
    m.set(el.id, {
      value: el.value,
      disabled: el.disabled,
      checked: el.checked,
      role: el.role,
      label: el.label,
    });
  }
  return m;
}

/** Render one element line (without the change marker). */
function elementLine(el: SnapshotElement): string {
  // Surface the input type for non-plain inputs — especially file, so the LLM
  // uses upload_file instead of click() (a file input often reports role=button).
  const typ = el.inputType && el.inputType !== "text" ? ` type=${JSON.stringify(el.inputType)}` : "";
  const req = el.required ? " required=true" : "";
  const inv = el.invalid ? " invalid=true" : "";
  const val = el.value ? ` value=${JSON.stringify(el.value)}` : ' value=""';
  const dis = el.disabled ? " (disabled)" : "";
  // Section context disambiguates generic controls ("Add" under Work Experience
  // vs Education). Only shown when the label is short/generic to limit noise.
  const generic = el.label.length <= 14;
  const sec = el.section && generic ? ` section=${JSON.stringify(el.section)}` : "";
  return `[${el.id}] ${el.role || el.tag} "${el.label}"${sec}${typ}${req}${inv}${val}${dis}`;
}

/** Compute the trailing change marker(s) for an element vs the previous step. */
function changeMarker(el: SnapshotElement, prev?: PrevState): string {
  let marker = "";
  if (prev) {
    const p = prev.get(el.id);
    if (!p) {
      marker += " (new)";
    } else if (
      p.value !== el.value ||
      p.disabled !== el.disabled ||
      p.checked !== el.checked ||
      p.role !== el.role ||
      p.label !== el.label
    ) {
      marker += " (changed)";
    }
  }
  if (el.occluded) marker += " (occluded)";
  return marker;
}

// Size-cap thresholds — keep short forms verbatim, collapse only long pages.
const COLLAPSE_THRESHOLD = 80; // below this, render every element
const HARD_CAP = 120; // max element lines rendered
const SUMMARY_NAME_LIMIT = 10; // names listed in a collapse summary line

const FIELD_ROLES = new Set([
  "textbox", "combobox", "spinbutton", "slider", "searchbox",
  "checkbox", "radio", "listbox", "switch",
]);

/** A control is anything that isn't a fillable field (button/link/tab/…). */
function isControl(el: SnapshotElement): boolean {
  return !FIELD_ROLES.has(el.role);
}

/** Lower = higher priority to keep when over the hard cap. */
function keepPriority(el: SnapshotElement, marker: string): number {
  if (isControl(el)) return 0; // navigation must always survive
  if (el.required) return 1;
  if (el.invalid) return 2;
  if (marker.includes("(changed)") || marker.includes("(new)")) return 3;
  if (!el.value) return 4; // empty optional field
  return 5;
}

/**
 * Serialize a Snapshot into the compact indexed text the LLM sees.
 * Format: [id] role "label" required=true|false value="current" (changed|new|occluded)
 * When `prev` is supplied, each line is annotated with what changed since last step.
 *
 * Above COLLAPSE_THRESHOLD elements, filled+stable+valid+optional fields collapse into
 * a single summary line; if the remaining set still exceeds HARD_CAP, the lowest-priority
 * fields are dropped (controls are never dropped).
 */
export function formatSnapshot(snapshot: Snapshot, prev?: PrevState): string {
  const header = [
    `URL: ${snapshot.url}`,
    `Title: ${snapshot.title}`,
  ];
  // Validation banners / inline errors first — they explain a rejected submit and
  // must never be hidden by the size cap below.
  if (snapshot.messages && snapshot.messages.length > 0) {
    header.push("", "Page messages (alerts / validation):");
    for (const m of snapshot.messages) header.push(`! ${m}`);
  }
  header.push("", "Page elements:");

  const els = snapshot.elements;

  // Small page: render everything, unchanged behavior (plus markers).
  if (els.length <= COLLAPSE_THRESHOLD) {
    return [...header, ...els.map((el) => elementLine(el) + changeMarker(el, prev))].join("\n");
  }

  // Large page: split into rendered vs collapsed.
  const rendered: Array<{ el: SnapshotElement; marker: string }> = [];
  const collapsed: SnapshotElement[] = [];

  for (const el of els) {
    const marker = changeMarker(el, prev);
    const changed = marker.includes("(changed)") || marker.includes("(new)");
    const actionable =
      isControl(el) || !el.value || el.required || el.invalid || changed;
    if (actionable) rendered.push({ el, marker });
    else collapsed.push(el);
  }

  // Hard cap: drop lowest-priority rendered elements, preserving document order.
  let dropped = 0;
  let kept = rendered;
  if (rendered.length > HARD_CAP) {
    const ordered = rendered
      .map((r, i) => ({ ...r, i }))
      .sort((a, b) => keepPriority(a.el, a.marker) - keepPriority(b.el, b.marker) || a.i - b.i);
    const keepSet = new Set(ordered.slice(0, HARD_CAP).map((r) => r.i));
    kept = rendered.filter((_, i) => keepSet.has(i));
    dropped = rendered.length - kept.length;
  }

  const lines = [...header, ...kept.map((r) => elementLine(r.el) + r.marker)];

  if (collapsed.length > 0) {
    const names = collapsed.slice(0, SUMMARY_NAME_LIMIT).map((e) => e.label || `#${e.id}`);
    const more = collapsed.length > SUMMARY_NAME_LIMIT ? ` (+${collapsed.length - SUMMARY_NAME_LIMIT} more)` : "";
    lines.push(`# ${collapsed.length} filled fields hidden: ${names.join(", ")}${more}`);
  }
  if (dropped > 0) {
    lines.push(`# ${dropped} more elements hidden (size cap)`);
  }

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Vision wiring
// ---------------------------------------------------------------------------

/** Vision is active only when not disabled AND the provider accepts images natively. */
export function visionEnabled(useVision: boolean | undefined, capabilityVision: string): boolean {
  return useVision !== false && capabilityVision === "native";
}

/**
 * Build the perception user-turn content: plain snapshot text when there's no
 * image, or a [text, image] block array when a set-of-marks screenshot is present.
 */
export function buildPerceptionContent(
  text: string,
  image: Screenshot | null,
): string | ContentBlock[] {
  if (!image) return text;
  return [
    { type: "text", text },
    { type: "image", source: { type: "base64", media_type: image.mediaType, data: image.data } },
  ];
}

const OMITTED_IMAGE_STUB = "# earlier screenshot omitted";

/**
 * Does this message carry a screenshot — either as a top-level image block (the
 * first turn) or nested inside a tool_result's content array (every later turn,
 * where the live screenshot is folded into the tool_result; see loop.ts)?
 */
function messageHasImage(m: Message): boolean {
  if (!Array.isArray(m.content)) return false;
  return m.content.some((b: any) =>
    b.type === "image" ||
    (b.type === "tool_result" && Array.isArray(b.content) && b.content.some((c: any) => c.type === "image")),
  );
}

/** Remove screenshots from a message, replacing them with a short text stub. */
function stripImagesFromMessage(m: Message): Message {
  if (!Array.isArray(m.content)) return m;
  let removedTopLevel = false;
  const content: any[] = [];
  for (const b of m.content as any[]) {
    if (b.type === "image") {
      removedTopLevel = true;
      continue;
    }
    if (b.type === "tool_result" && Array.isArray(b.content)) {
      // Collapse the array content back to a plain string (image dropped). Keeps
      // the user message pure tool_result so Bedrock's content rules still hold.
      const text = b.content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n");
      content.push({ ...b, content: text ? `${text}\n${OMITTED_IMAGE_STUB}` : OMITTED_IMAGE_STUB });
      continue;
    }
    content.push(b);
  }
  // A top-level image only ever appears in the (non-tool_result) first turn, so
  // adding a sibling text stub there can't violate the pure-tool_result rule.
  if (removedTopLevel) content.push({ type: "text", text: OMITTED_IMAGE_STUB });
  return { ...m, content };
}

/**
 * Keep only the last `keep` image-bearing turns; replace screenshots in older
 * turns with a text stub. Bounds image-token growth on long applications.
 */
export function compactImages(messages: Message[], keep = 2): Message[] {
  const imageTurns: number[] = [];
  messages.forEach((m, i) => {
    if (messageHasImage(m)) imageTurns.push(i);
  });
  const keepSet = new Set(imageTurns.slice(-keep));

  return messages.map((m, i) => {
    if (!messageHasImage(m) || keepSet.has(i)) return m;
    return stripImagesFromMessage(m);
  });
}

// ---------------------------------------------------------------------------
// Message builder
// ---------------------------------------------------------------------------

export function buildInitialMessages(task: string, snapshotText: string): Message[] {
  return [
    {
      role: "user",
      content: `Task: ${task}\n\n${snapshotText}`,
    },
  ];
}

export function appendToolResult(
  messages: Message[],
  toolUseId: string,
  result: string,
  extraToolUseIds: string[] = [],
): Message[] {
  // Build one user message with ALL tool_results for the assistant turn.
  // Bedrock Converse requires: if assistant has N tool_use blocks, the NEXT
  // user message must have exactly N tool_result blocks (one per ID).
  // Extras beyond the first dispatched action get a "deferred" result so the
  // conversation stays structurally valid.
  return [
    ...messages,
    {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: toolUseId, content: result },
        ...extraToolUseIds.map((id) => ({
          type: "tool_result" as const,
          tool_use_id: id,
          content: "Deferred: only one action per step is executed.",
        })),
      ],
    },
  ];
}

export function appendAssistantTurn(messages: Message[], content: any[]): Message[] {
  return [...messages, { role: "assistant", content }];
}

/**
 * Merge the fresh perception turn (snapshot text + optional screenshot) into
 * the message history.
 *
 * Bedrock Converse has two strict rules:
 *   1. Messages must strictly alternate user / assistant.
 *   2. A user message that contains a tool_result block MUST contain ONLY
 *      tool_result blocks (no mixing with text/image).
 *
 * After appendToolResult, the last message is always user([tool_result]).
 * Adding a fresh snapshot as a new user turn violates rule 1; adding it as a
 * sibling text block in the same message violates rule 2.
 *
 * Solution: fold the snapshot INTO the last tool_result. A tool_result's OWN
 * content may be an array of text+image blocks, so the live set-of-marks
 * screenshot rides inside it — the model gets fresh perception every step
 * without breaking either rule. Multiple tool_results (deferred extras) are
 * preserved. Semantically this means "here is the result of your action, and
 * here is the current page state."
 */
export function mergePerceptionIntoHistory(
  messages: Message[],
  perceptionContent: string | ContentBlock[],
  isFirstTurn: boolean,
): Message[] {
  if (isFirstTurn) {
    return [{ role: "user", content: perceptionContent }];
  }

  const last = messages[messages.length - 1];
  const pcBlocks = Array.isArray(perceptionContent) ? (perceptionContent as any[]) : [];
  const snapText =
    pcBlocks.find((b: any) => b.type === "text")?.text ??
    (typeof perceptionContent === "string" ? perceptionContent : "");
  // The live set-of-marks screenshot for THIS step (null when vision is off).
  const snapImage = pcBlocks.find((b: any) => b.type === "image") ?? null;

  const lastIsPureToolResult =
    last?.role === "user" &&
    Array.isArray(last.content) &&
    (last.content as any[]).length >= 1 &&
    (last.content as any[]).every((b: any) => b.type === "tool_result");

  if (!lastIsPureToolResult) {
    // Not a tool_result turn (e.g. first step after a plain text assistant reply).
    return [...messages, { role: "user", content: perceptionContent }];
  }

  const blocks = last.content as any[];
  const lastTr = blocks[blocks.length - 1];
  const existing =
    typeof lastTr.content === "string"
      ? lastTr.content
      : Array.isArray(lastTr.content)
        ? lastTr.content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n")
        : "";
  const combinedText = existing + (snapText ? `\n\n${snapText}` : "");
  const newContent = snapImage
    ? [{ type: "text", text: combinedText || "(empty)" }, snapImage]
    : combinedText;
  return [
    ...messages.slice(0, -1),
    {
      role: "user" as const,
      content: [...blocks.slice(0, -1), { ...lastTr, content: newContent }],
    },
  ];
}

/**
 * Trim stale page snapshots out of OLD tool_result turns to bound context growth.
 * Each tool_result carries the action outcome plus the page snapshot at that step
 * (folded in by the loop). Only the current page matters, so for turns older than
 * the last `keepRecent` messages we keep the action outcome (the line(s) before
 * the snapshot) and drop the rest. tool_use_id is preserved so Bedrock's
 * tool_use↔tool_result pairing stays valid. The first turn (task) is never touched.
 */
export function compactHistory(messages: Message[], keepRecent = 6): Message[] {
  if (messages.length <= keepRecent + 1) return messages;
  return messages.map((m, i) => {
    const fromEnd = messages.length - i;
    if (i === 0 || fromEnd <= keepRecent) return m;
    if (m.role !== "user" || !Array.isArray(m.content)) return m;
    let changed = false;
    const content = m.content.map((b: any) => {
      if (b.type === "tool_result" && typeof b.content === "string") {
        const short = shortenToolResult(b.content);
        if (short !== b.content) { changed = true; return { ...b, content: short }; }
      }
      return b;
    });
    return changed ? { ...m, content } : m;
  });
}

/** Keep the action outcome (before the folded snapshot) and drop the snapshot. */
function shortenToolResult(s: string): string {
  const idx = s.indexOf("\n\n");
  if (idx < 0) return s.length > 200 ? s.slice(0, 200) + " …[trimmed]" : s;
  return s.slice(0, idx) + "\n[older page state omitted]";
}

// ---------------------------------------------------------------------------
// Required-field summary for stop messages
// ---------------------------------------------------------------------------

export function requiredFieldSummary(snapshot: Snapshot): string {
  const required = snapshot.elements.filter((e) => e.required);
  const filled = required.filter((e) => e.value && e.value.trim().length > 0);
  return `${filled.length}/${required.length} required fields filled`;
}
