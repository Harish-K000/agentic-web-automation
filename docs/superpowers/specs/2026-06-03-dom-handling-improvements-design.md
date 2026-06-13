# DOM-Handling Improvements (adapted from crawl4ai / stagehand / browser-use)

**Date:** 2026-06-03
**Status:** Design — awaiting implementation plan
**Scope:** `server/src/perception/snapshot.ts`, `server/src/perception/screenshot.ts` (new), `server/src/perception/set-of-marks.ts` (new), `server/src/agent/prompts.ts`, `server/src/agent/loop.ts`, `server/src/agent/types.ts`, `server/src/action/act.ts`, `server/src/llm/ollama.ts` (new), `server/src/llm/config.ts` (new), `server/src/llm/bedrock.ts`, `server/src/llm/client.ts`, `models.properties` (new)

## Motivation

The perception→LLM pipeline (AX tree → `formatSnapshot` text → LLM tool call) is solid
on shadow DOM but has six gaps relative to the reference agents we studied:

1. `selectOption`'s ARIA-dropdown fallback uses page-context `document.querySelectorAll`,
   which cannot see options inside shadow roots (common in Workday/modern ATS).
2. No occlusion handling — elements covered by a modal/overlay still appear as valid
   targets, so the LLM can act on something it cannot reach.
3. Every step ships the full element list with no signal about what changed, so the
   model re-reads the whole page each turn with no "what just happened" hint.
4. No size guard — a long questionnaire page (80+ fields) sends every element every
   step, including already-filled ones, burning tokens.
5. No vision — the LLM works from text alone, so icon-only buttons (no accessible name)
   and duplicate-labeled controls are guesswork. Adding a Set-of-Marks screenshot lets
   the LLM see which control is which before clicking.
6. Provider/model selection is env-var-scattered and falls back to direct Anthropic. The
   target setup is exactly two providers — Bedrock (Claude, bearer token) and Ollama
   (Qwen3.5-9B) — chosen from a single property file, both vision-capable.

Changes 1–4 are independent and add no new CDP domain or per-step round-trip. Change 5
(vision) adds one `Page.captureScreenshot` per step, gated behind a capability check and
a `useVision` flag. Change 6 (providers) is a separate seam — it swaps the LLM backend and
is what makes Change 5's vision reach the model on both providers.

## Non-goals

- Out-of-process iframe (OOPIF) support — separate effort.
- Full browser-use paint-order/DOMSnapshot pipeline — explicitly rejected in favor of
  the lightweight center-point check below.
- Delta-only history (sending only changed elements) — rejected; we keep full state
  every step to avoid the model acting on stale ids.

---

## Change 1 — `selectOption` shadow-safe option finder

**File:** `server/src/action/act.ts` (`selectOption`)

**Current behavior:** for an ARIA combobox/listbox, after `this.click()` opens the
dropdown, the fallback runs `document.querySelectorAll('[role="option"], [role="menuitem"]')`
in page context and clicks the first text match. This misses options rendered inside a
shadow root.

**New behavior:**
1. Native `<select>` path is unchanged (already correct).
2. For ARIA widgets, after opening the dropdown, **recapture the AX tree** via the same
   `captureSnapshot` mechanism (which crosses shadow boundaries natively).
3. Find the first element whose role is one of `option`, `menuitem`, `treeitem`, `radio`
   and whose `label` matches the target value (case-insensitive `includes`).
4. Click it by `backendNodeId` through the existing `clickElement` path.
5. Only if the AX recapture yields no match, fall back to the existing
   `document.querySelectorAll` scan (last resort).

**Why:** reuses the one mechanism we already trust for shadow DOM instead of a
page-context selector that cannot pierce it. Adds `treeitem`/`radio` because some ATSs
render option lists as tree or radio groups.

**Dependency note:** `selectOption` currently takes a `CdpLike`. The recapture needs
`captureSnapshot(cdp)`; import it in `act.ts` (no circular dependency — `snapshot.ts`
does not import `act.ts`).

---

## Change 2 — Lightweight occlusion metadata + modal-only drop

**File:** `server/src/perception/snapshot.ts` (`enrichNode`, element assembly)

**Approach:** fold a shadow-piercing `elementFromPoint` probe into the single
`Runtime.callFunctionOn` already run per element in `enrichNode`. **Zero new CDP calls.**

Inside the enrich function, at the element's center `(cx, cy)`:

```js
let top = document.elementFromPoint(cx, cy);
while (top && top.shadowRoot) {
  const deeper = top.shadowRoot.elementFromPoint(cx, cy);
  if (!deeper || deeper === top) break;
  top = deeper;
}
// related = the element itself, an ancestor, or a descendant
const related = top && (top === el || el.contains(top) || top.contains(el));
const occluded = !!(top && !related);
// modalBlocked: the covering element lives inside a modal/overlay context
let modalBlocked = false;
if (occluded) {
  let p = top;
  while (p) {
    const role = p.getAttribute && p.getAttribute('role');
    const ariaModal = p.getAttribute && p.getAttribute('aria-modal');
    let pos = '';
    try { pos = getComputedStyle(p).position; } catch (e) {}
    const z = parseInt((p.style && p.style.zIndex) || '0', 10) || 0;
    if (role === 'dialog' || ariaModal === 'true' || (pos === 'fixed' && z >= 1)) {
      modalBlocked = true; break;
    }
    p = p.parentElement || (p.getRootNode && p.getRootNode().host) || null;
  }
}
```

`enrichNode` returns two new booleans: `occluded` and `modalBlocked`.

**Element assembly rule:**
- `modalBlocked === true` → **drop** the element from `snapshot.elements` (same as the
  existing `visible` gate). It is genuinely unreachable behind a modal/overlay.
- `occluded === true` but not modal-blocked → **keep** the element, set
  `SnapshotElement.occluded = true`. This covers sticky headers, banners, and tooltips
  that incidentally overlap an element's center without truly blocking it.

**New field:** `SnapshotElement.occluded?: boolean`. The formatter (Change 3/4) may
annotate it; the LLM still sees the element.

**Why modal-only drop:** dropping every center-occluded element would wrongly hide a
field under a sticky header. The modal/overlay test isolates the genuinely-unreachable
case.

---

## Change 3 — Full snapshot + change markers

**Files:** `server/src/agent/prompts.ts` (`formatSnapshot`), `server/src/agent/loop.ts`

The full element list is still rendered every step. We add a per-element change marker
derived from the previous step's state.

**Tracked state per element id:** `value`, `disabled`, `checked`, `role`, `label`.

**`formatSnapshot` signature:**
```ts
type PrevState = Map<number, { value: string; disabled: boolean; checked?: boolean; role: string; label: string }>;
export function formatSnapshot(snapshot: Snapshot, prev?: PrevState): string
```

**Marker rules (appended after the existing line content):**
- id absent from `prev` → ` (new)`
- any tracked field differs from `prev` → ` (changed)`
- otherwise → no marker
- if Change 2 marked it → also append ` (occluded)`

**Loop wiring (`loop.ts`):** keep a `prevState: PrevState` across iterations. Each step:
1. `formatSnapshot(snap, prevState)` for the user turn.
2. Rebuild `prevState` from the fresh `snap.elements`.

First step has no `prev`, so nothing is marked — correct.

**Why track 5 fields, not just value:** a field flipping `disabled→enabled` or a radio
flipping `checked` is a meaningful page change the model should notice; all five are
already present on `SnapshotElement`, so tracking them is free.

---

## Change 4 — Size cap with priority rendering

**File:** `server/src/agent/prompts.ts` (`formatSnapshot`)

Applies **after** occlusion filtering, combined with change markers.

**Constants:**
- `COLLAPSE_THRESHOLD = 80` — below this, render every element (current behavior).
- `HARD_CAP = 120` — max element lines rendered.
- `SUMMARY_NAME_LIMIT = 10` — field names listed in a collapse summary line.

**When `elements.length > COLLAPSE_THRESHOLD`:**

1. **Always render fully:** every control (button/link/non-field role), and every field
   that is empty, required, `(changed)`, or invalid.
2. **Collapse:** filled + stable + valid fields (not required-empty, not changed, not
   invalid) into one summary line:
   `# 8 filled fields hidden: First Name, Last Name, Email, Phone, … (+3 more)`
   listing at most `SUMMARY_NAME_LIMIT` names.

**Hard cap (`> HARD_CAP` rendered lines after collapse):** drop lowest-priority first
until ≤ `HARD_CAP`, in this keep-order:
1. controls (buttons / links) — navigation must always survive, or the agent strands
2. required + empty
3. invalid
4. changed
5. other empty fields

Controls sit at the top because a >120 count is driven by excess form fields, never by
buttons; protecting them costs nothing and guarantees the Continue/Submit action is
never dropped. Only excess optional/empty fields are truncated.

Append a trailing line: `# N more elements hidden (size cap)`.

**`invalid` source:** read from the AX tree `invalid` property in `snapshot.ts`
(same `hasProp` path as `required`/`disabled`); add `SnapshotElement.invalid: boolean`.

**Why 80 / 120:** a typical Workday EEO/questionnaire page runs 60–100 interactive
nodes; 80 leaves short forms untouched while collapsing the long ones, and 120 caps
worst-case token blow-up while still rendering all actionable fields.

---

## Change 5 — Set-of-Marks vision (always-on, browser-use style)

**Files:** `server/src/perception/screenshot.ts` (new), `server/src/perception/set-of-marks.ts`
(new), `server/src/agent/loop.ts`, `server/src/agent/prompts.ts`, `server/src/agent/types.ts`

**Goal:** every perception turn carries a screenshot with each interactive element drawn
as a numbered box matching its `backendNodeId`, so the LLM picks/confirms the element —
especially icon-only buttons — by the same id it already uses in tool calls.

### Why the plumbing is cheap
- The LLM layer already supports images: `ContentBlockImage` exists in `llm/types.ts`
  and `llm/client.ts`; `Message.content` accepts `ContentBlock[]`; request messages pass
  through to the Anthropic SDK natively (the block shape equals `ImageBlockParam`).
- `getActiveCapabilities().vision` already encodes `native | placeholder | none`;
  Anthropic = `native`. Non-vision providers strip images to a text placeholder per the
  documented portability contract in `llm/types.ts`. **No client changes needed.**
- Element `bounds` (viewport-relative) are already computed in `enrichNode`.

### 5a. Screenshot capture — `perception/screenshot.ts`
```ts
export interface Screenshot { data: string; mediaType: string; width: number; height: number; }
export async function captureScreenshot(cdp: CdpLike): Promise<Screenshot | null>
```
- CDP `Page.captureScreenshot` (`format: "png"`, `captureBeyondViewport: false` — viewport
  only, matching the viewport-relative box coordinates).
- PNG (not JPEG) so the small id labels stay crisp.
- Token cost is driven by pixel dimensions, not file size; Anthropic downscales anything
  over ~1568px on the long edge, so no explicit resize is required. Returns `null` on
  failure (vision is best-effort — never blocks the loop).

### 5b. Set-of-Marks overlay — `perception/set-of-marks.ts`
```ts
export async function withMarks(
  cdp: CdpLike,
  elements: SnapshotElement[],
): Promise<Screenshot | null>
```
Flow (transient, self-cleaning):
1. One `Runtime.evaluate` injects a single `position:fixed; pointer-events:none;
   z-index:2147483647` container (unique id). For each element with non-null `bounds`,
   it draws an absolutely-positioned box at the element's rect plus a small corner label
   showing the element id. Box color is keyed by role (button=red, textbox=teal,
   link=green, checkbox/radio=amber, other=grey) — the browser-use palette.
2. The overlay is drawn from the **snapshot's own bounds**, passed in as data — no
   per-element `resolveNode` round-trips. Capture happens back-to-back with the snapshot,
   before any action, so coordinates stay aligned.
3. `captureScreenshot(cdp)`.
4. A second `Runtime.evaluate` removes the container by id (always runs, even on capture
   failure).

Because the marks are part of the page render, screenshot pixels and CSS coordinates
share the same device-pixel-ratio automatically — no PIL-style DPR math (the gap that
makes browser-use's post-draw approach fiddly).

### 5c. Loop wiring — `agent/loop.ts`
- New `AgentOptions.useVision?: boolean` (default `true`). Vision is active only when
  `useVision !== false` **and** `getActiveCapabilities().vision === "native"`.
- When active, each step builds the perception user turn as a `ContentBlock[]`:
  the `formatSnapshot` text block **plus** the set-of-marks image block.
- **History compression (stagehand/browse-use pattern):** keep only the **2 most recent**
  image blocks in `messages`; older perception turns have their image block replaced with
  a text stub `# screenshot from step N omitted`. Prevents unbounded image-token growth
  on long applications.

### 5d. System prompt — `agent/prompts.ts`
Add a short section: the page screenshot has each interactive element outlined with a
numbered box; the number is the element id used in tool calls; prefer the screenshot to
disambiguate icon-only or duplicate-labeled controls before clicking.

### Non-goal for this change
No separate "confirmation" LLM round-trip per click — the image rides the existing
per-step decision turn, so click choice is vision-grounded without extra calls.

---

## Change 6 — Two-provider setup + property-file model selection

**Files:** `server/src/llm/ollama.ts` (new), `server/src/llm/bedrock.ts`,
`server/src/llm/config.ts` (new), `server/src/llm/client.ts`, `models.properties` (new,
git-ignored example committed as `models.properties.example`)

**Goal:** drop the direct-Anthropic path. The agent runs on exactly one of two providers,
chosen in a property file:
- **Bedrock** → Claude, via the existing **bearer-token** Converse path.
- **Ollama** → Qwen3.5-9B, local.

Both must support the Change 5 set-of-marks vision, so both end up `vision: "native"`.

### 6a. Property file — `models.properties`
Java-style `key=value` (the existing code is env-driven; this file is the new single
source of truth for *non-secret* model selection). Default path `./models.properties`,
overridable via `MODELS_CONFIG`. Env vars still override file values (CI/secrets path).

```properties
# Active provider that drives the whole agent: bedrock | ollama
provider=bedrock

# --- Bedrock (Claude via bearer token) ---
bedrock.model=us.anthropic.claude-sonnet-4-6-v1:0
bedrock.region=us-east-1
# SECRET stays in env, never in this file: AWS_BEARER_TOKEN_BEDROCK

# --- Ollama (Qwen3.5-9B) ---
ollama.baseUrl=http://localhost:11434/v1
ollama.model=qwen3.5:9b

# --- shared ---
maxTokens=8192
useVision=true
```

**Security:** the file holds only model ids / endpoints / region — **never** the Bedrock
bearer token. That stays in `AWS_BEARER_TOKEN_BEDROCK` (matching the existing redaction
care in `bedrock.ts`). `models.properties` is git-ignored; an `.example` is committed.

### 6b. Config loader — `llm/config.ts`
- Parse `models.properties` (strip `#` comments / blank lines), env overrides win.
- Expose a typed `ModelConfig { provider, bedrock:{model,region}, ollama:{baseUrl,model},
  maxTokens, useVision }`.
- Validate `provider ∈ {bedrock, ollama}` — throw a clear error otherwise (no silent
  fallback to Anthropic).

### 6c. Ollama adapter — `llm/ollama.ts`
Clone the **DeepSeek adapter** (`deepseek.ts`) — Ollama exposes the same OpenAI-compatible
`/v1/chat/completions` with `tools`/`tool_calls` and SSE. Differences:
- `vision: "native"` (Qwen3.5-9B takes images). Convert `ContentBlockImage` →
  OpenAI multimodal `{ type:"image_url", image_url:{ url:"data:image/png;base64,…" } }`
  **instead of** the DeepSeek text placeholder.
- Base URL + model from `ModelConfig.ollama`; no API key required (local). Auth header
  optional (`OLLAMA_API_KEY` if a remote/secured Ollama is used).
- Capabilities: `{ name:"ollama", toolCalling:true, vision:"native",
  promptCacheType:"none", streamingToolCalls:true, reportsUsage:true }`.

### 6d. Bedrock vision upgrade — `bedrock.ts`
- Flip `BEDROCK_CAPABILITIES.vision` → `"native"`.
- In `convertMessages`, replace the `IMAGE_PLACEHOLDER` branch with a Converse image
  block. Encoding differs per transport:
  - **Bearer REST path:** `{ image: { format, source: { bytes: <base64 string> } } }`.
  - **SDK `ConverseCommand` path:** `source: { bytes: <Uint8Array> }` (decode the base64).
  - `format` from media type: `image/png→"png"`, `image/jpeg→"jpeg"`.
- This applies to images both as top-level user content and inside `tool_result` content.

### 6e. Registry / selection — `client.ts`
- `callLLM` selects the provider from `ModelConfig.provider` **explicitly** (not env-presence
  ordering): `bedrock → callBedrockLLM`, `ollama → callOllamaLLM`.
- `getActiveCapabilities()` returns the selected provider's capabilities.
- Remove the direct-Anthropic fallback from the active path (the SDK Anthropic code can
  stay in the file but is no longer reachable via selection).
- `loop.ts`: drop the hard-coded `DEFAULT_MODEL = claude-haiku…`; model resolution is
  `opts.model ?? config.<provider>.model`, and `--model` still overrides.

**Interaction with Change 5:** vision gating stays `capabilities.vision === "native"`.
After 6c/6d both providers report `native`, so set-of-marks is active on whichever one is
selected — no per-provider branching in the loop.

---

## Data-model changes (`SnapshotElement`)

```ts
interface SnapshotElement {
  // … existing fields …
  invalid: boolean;       // NEW — from AX `invalid` property
  occluded?: boolean;     // NEW — center covered but not modal-blocked
}
```

`enrichNode`'s `EnrichedNode` gains `occluded: boolean` and `modalBlocked: boolean`
(internal only; `modalBlocked` is consumed at assembly time and not stored on the element).

---

## Testing

Follows the existing `__tests__` vitest pattern. Browser-backed tests use
`playwright-core` chromium purely as a CDP transport (as in
`snapshot.browser.test.ts`); formatter tests are pure unit tests with hand-built
`Snapshot` objects.

1. **selectOption (browser):** fixture with an ARIA listbox whose options live in a
   closed shadow root. Assert the target option is selected via backendNodeId, and that
   no page-context `querySelectorAll` match was needed.
2. **occlusion (browser):** fixture with (a) a `role="dialog"` overlay covering a field
   → asserts the field is dropped; (b) a `position:sticky` header overlapping a field's
   top → asserts the field is kept with `occluded = true`.
3. **invalid (browser):** fixture field with `aria-invalid="true"` → asserts
   `SnapshotElement.invalid === true`.
4. **diffing (unit):** `formatSnapshot(snap, prev)` with a changed value, a flipped
   `disabled`, and a new id → asserts `(changed)` / `(new)` markers; unchanged element →
   no marker.
5. **size cap (unit):** 90-element snapshot → asserts filled-stable fields collapse into
   the summary line, all required/empty/changed/invalid render, summary lists ≤ 10 names.
   130-element snapshot → asserts hard-cap trailing line and priority-drop order.
6. **set-of-marks (browser):** fixture with three buttons → `withMarks` returns a non-null
   PNG; assert the overlay container is removed afterward (no leftover node in the DOM).
7. **vision gating (unit):** with a stubbed `getActiveCapabilities` returning
   `vision:"placeholder"` → loop attaches no image; with `vision:"native"` and
   `useVision:false` → no image; with `native` + default → image attached.
8. **image history compression (unit):** drive the loop builder over 4 steps → assert only
   the 2 most recent turns retain image blocks and older ones carry the text stub.
9. **config loader (unit):** parse a sample `models.properties` → asserts provider/model
   fields; env var overrides a file value; invalid `provider` throws.
10. **ollama adapter (unit):** convert a message with an image block → asserts an
    OpenAI `image_url` data-URI part is emitted (not a placeholder); a `tool_use` block →
    asserts `tool_calls` shape.
11. **bedrock image conversion (unit):** convert a message with an image block →
    asserts a Converse `{image:{format,source:{bytes}}}` block (base64 on the bearer path),
    replacing the old placeholder.

---

## Rollout

Independent commits, each with its own test, landing in this order (lowest risk first):

1. `selectOption` shadow-safe finder (isolated bugfix).
2. `invalid` + `occluded` fields on `SnapshotElement` (data model, no behavior change).
3. Occlusion modal-drop + marker (uses the new fields).
4. Change markers + size cap in `formatSnapshot` + loop wiring.
5. Vision: `screenshot.ts` + `set-of-marks.ts` (pure capture, no loop change yet).
6. Vision loop wiring: attach image to perception turn, capability/flag gating, image
   history compression, system-prompt note.
7. Providers (Change 6): config loader + `models.properties`, Ollama adapter, Bedrock
   vision upgrade, explicit provider selection in `client.ts`, drop the Anthropic default
   in `loop.ts`.

The set-of-marks capture (Change 5) depends only on Change 2's `bounds`/role data (already
present today). The provider work (Change 6) is independent of Changes 1–4 but **must land
before vision is useful end-to-end**, since vision only fires when the active provider
reports `vision:"native"` — which Bedrock does only after step 6d. Suggested real order:
**Change 6 → Change 5 → vision loop wiring**, with Changes 1–4 in parallel.
