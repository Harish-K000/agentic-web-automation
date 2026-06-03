# DOM-Handling Improvements Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Adapt five DOM/vision techniques from crawl4ai/stagehand/browser-use into the agent, and switch the LLM backend to two property-file-selected providers (Bedrock-Claude, Ollama-Qwen3.5-9B).

**Architecture:** Perception stays AX-tree based. Add occlusion metadata + `invalid` to `SnapshotElement`; add change-markers + size-cap to the text formatter; add a Set-of-Marks screenshot path; replace env-presence provider selection with a property-file config and an Ollama adapter, and upgrade Bedrock to native vision.

**Tech Stack:** TypeScript (ESM, NodeNext), vitest (+ playwright-core as CDP transport for browser tests), CDP over WebSocket.

**Test command:** `cd server && npx vitest run <path>`

---

### Task 1: `selectOption` shadow-safe finder (Change 1)

**Files:**
- Modify: `server/src/action/act.ts` (`selectOption`, lines ~135-198)
- Test: `server/src/action/__tests__/select-option.browser.test.ts`

- [ ] **Step 1:** Write a browser test: ARIA listbox whose `[role=option]` items live in a **closed** shadow root; the page-context `querySelectorAll` cannot see them. Drive `selectOption(cdp, comboId, "Banana")` and assert the hidden input/combobox value becomes "Banana".
- [ ] **Step 2:** Run it, expect FAIL (current code can't pierce shadow).
- [ ] **Step 3:** In `selectOption`, after the ARIA `this.click()` open path, replace the page-context scan: `import { captureSnapshot } from "../perception/snapshot.js"`, recapture, find first element with `role ∈ {option,menuitem,treeitem,radio}` and `label` includes value (case-insensitive), and `clickElement(cdp, match.id)`. Keep the existing `querySelectorAll` scan as the final fallback only.
- [ ] **Step 4:** Run, expect PASS.
- [ ] **Step 5:** Commit `feat(act): pierce shadow DOM when selecting ARIA dropdown options`.

---

### Task 2: `invalid` + `occluded` on `SnapshotElement` (Change 2 data model)

**Files:**
- Modify: `server/src/perception/snapshot.ts` (`SnapshotElement`, `enrichNode`, `EnrichedNode`, element assembly, `hasProp` usage)
- Test: `server/src/perception/__tests__/snapshot-occlusion.browser.test.ts`

- [ ] **Step 1:** Write browser tests against a fixture with: (a) a `role="dialog"` overlay (high z-index, `position:fixed`) covering input `#under-modal`; (b) a `position:sticky` header overlapping the top of input `#under-sticky`; (c) input `#bad` with `aria-invalid="true"`. Assert: `#under-modal` absent from `elements`; `#under-sticky` present with `occluded===true`; `#bad` present with `invalid===true`.
- [ ] **Step 2:** Run, expect FAIL.
- [ ] **Step 3:** Add `invalid: boolean` and `occluded?: boolean` to `SnapshotElement`. Read `invalid` via `hasProp(ax, "invalid")`. Extend `EnrichedNode` with `occluded`/`modalBlocked` and the center-point `elementFromPoint` walk from the spec (shadow-piercing; modal test = `role=dialog` | `aria-modal=true` | `position:fixed && z>=1`). In assembly: skip when `modalBlocked`; set `occluded` otherwise.
- [ ] **Step 4:** Run, expect PASS. Re-run existing `snapshot.browser.test.ts` to confirm no regression.
- [ ] **Step 5:** Commit `feat(perception): add invalid + occlusion metadata, drop modal-blocked elements`.

---

### Task 3: change-markers in `formatSnapshot` (Change 3)

**Files:**
- Modify: `server/src/agent/prompts.ts` (`formatSnapshot`, add `PrevState`), `server/src/agent/loop.ts` (track `prevState`)
- Test: `server/src/agent/__tests__/format-snapshot.test.ts`

- [ ] **Step 1:** Unit test (hand-built `Snapshot`): with `prev` map, a changed `value` → line ends ` (changed)`; an id absent from prev → ` (new)`; unchanged → no marker; element with `occluded:true` → ` (occluded)`.
- [ ] **Step 2:** Run, expect FAIL.
- [ ] **Step 3:** Add `type PrevState = Map<number,{value;disabled;checked?;role;label}>` and optional `prev` param; append markers. In `loop.ts` keep `let prevState`, pass to `formatSnapshot`, rebuild after each snapshot.
- [ ] **Step 4:** Run, expect PASS.
- [ ] **Step 5:** Commit `feat(agent): annotate snapshot diffs with change markers`.

---

### Task 4: size-cap in `formatSnapshot` (Change 4)

**Files:**
- Modify: `server/src/agent/prompts.ts` (`formatSnapshot`)
- Test: `server/src/agent/__tests__/format-snapshot.test.ts` (extend)

- [ ] **Step 1:** Unit tests: 90-element snapshot (mostly filled stable text fields + a few empty/required + 2 buttons) → asserts a `# N filled fields hidden:` summary line (≤10 names), and that empty/required/invalid/changed + buttons all render. 130-element snapshot → asserts trailing `# N more elements hidden (size cap)` and that buttons survive.
- [ ] **Step 2:** Run, expect FAIL.
- [ ] **Step 3:** Add `COLLAPSE_THRESHOLD=80`, `HARD_CAP=120`, `SUMMARY_NAME_LIMIT=10`. Implement collapse of filled-stable-valid fields + priority-drop keep-order (controls → required-empty → invalid → changed → other-empty).
- [ ] **Step 4:** Run, expect PASS.
- [ ] **Step 5:** Commit `feat(agent): cap oversized snapshots with priority rendering`.

---

### Task 5: provider config loader + `models.properties` (Change 6a/6b)

**Files:**
- Create: `server/src/llm/config.ts`, `models.properties.example`
- Modify: `.gitignore` (add `models.properties`)
- Test: `server/src/llm/__tests__/config.test.ts`

- [ ] **Step 1:** Unit test: parse a sample properties string → `{provider:"bedrock", bedrock:{model,region}, ollama:{baseUrl,model}, maxTokens, useVision}`; env var overrides a file value; `provider=foo` throws.
- [ ] **Step 2:** Run, expect FAIL.
- [ ] **Step 3:** Implement `loadModelConfig(text?, env?)` (pure, injectable) + `getModelConfig()` (reads `MODELS_CONFIG` or `./models.properties`, caches). Validate provider ∈ {bedrock,ollama}. Write `models.properties.example`; gitignore the real file.
- [ ] **Step 4:** Run, expect PASS.
- [ ] **Step 5:** Commit `feat(llm): property-file model config loader`.

---

### Task 6: Ollama adapter (Change 6c)

**Files:**
- Create: `server/src/llm/ollama.ts`
- Test: `server/src/llm/__tests__/ollama.test.ts`

- [ ] **Step 1:** Unit test on the message converter: a user message with a `ContentBlockImage` → emits OpenAI `{type:"image_url",image_url:{url:"data:image/png;base64,…"}}` (NOT a placeholder); an assistant `tool_use` → `tool_calls` shape; `OLLAMA_CAPABILITIES.vision==="native"`.
- [ ] **Step 2:** Run, expect FAIL.
- [ ] **Step 3:** Clone `deepseek.ts`; rename to ollama; base url/model from `ModelConfig.ollama`; convert image blocks to `image_url` data-URIs; optional `OLLAMA_API_KEY` bearer; export `OLLAMA_CAPABILITIES` (vision native, promptCache none) + `callOllamaLLM`.
- [ ] **Step 4:** Run, expect PASS.
- [ ] **Step 5:** Commit `feat(llm): add Ollama (Qwen3.5-9B) provider with native vision`.

---

### Task 7: Bedrock native vision (Change 6d)

**Files:**
- Modify: `server/src/llm/bedrock.ts` (`BEDROCK_CAPABILITIES`, `convertMessages`)
- Test: `server/src/llm/__tests__/bedrock-image.test.ts`

- [ ] **Step 1:** Unit test on `convertMessages` (exported or via a thin export): a user image block → Converse `{image:{format:"png",source:{bytes:<base64>}}}` (bearer path); inside `tool_result` likewise; `BEDROCK_CAPABILITIES.vision==="native"`.
- [ ] **Step 2:** Run, expect FAIL.
- [ ] **Step 3:** Flip capability to `native`; replace `IMAGE_PLACEHOLDER` branches with Converse image blocks (base64 string for REST `buildRequestBody`; note SDK path needs `Uint8Array` — encode there). Map media type → format.
- [ ] **Step 4:** Run, expect PASS.
- [ ] **Step 5:** Commit `feat(llm): send screenshots to Claude on Bedrock (native vision)`.

---

### Task 8: explicit provider selection (Change 6e)

**Files:**
- Modify: `server/src/llm/client.ts` (`PROVIDER_REGISTRY`/`callLLM`/`getActiveCapabilities`), `server/src/agent/loop.ts` (`DEFAULT_MODEL`)
- Test: `server/src/llm/__tests__/selection.test.ts`

- [ ] **Step 1:** Unit test: with config `provider:"ollama"`, `getActiveCapabilities().name==="ollama"`; with `provider:"bedrock"`, `"bedrock"`; selection ignores env-presence ordering.
- [ ] **Step 2:** Run, expect FAIL.
- [ ] **Step 3:** Make `callLLM`/`getActiveCapabilities` dispatch on `getModelConfig().provider` (bedrock→bedrock, ollama→ollama). Drop the Anthropic fallback from the active path. In `loop.ts`, model = `opts.model ?? config[provider].model` (remove the hard-coded haiku default).
- [ ] **Step 4:** Run, expect PASS.
- [ ] **Step 5:** Commit `feat(llm): select provider from property file, drop Anthropic default`.

---

### Task 9: screenshot capture (Change 5a)

**Files:**
- Create: `server/src/perception/screenshot.ts`
- Test: `server/src/perception/__tests__/screenshot.browser.test.ts`

- [ ] **Step 1:** Browser test: `captureScreenshot(cdp)` on a simple page → returns `{data,mediaType:"image/png",width>0,height>0}`; data is valid base64.
- [ ] **Step 2:** Run, expect FAIL.
- [ ] **Step 3:** Implement via CDP `Page.captureScreenshot {format:"png",captureBeyondViewport:false}`; return null on error.
- [ ] **Step 4:** Run, expect PASS.
- [ ] **Step 5:** Commit `feat(perception): CDP screenshot capture`.

---

### Task 10: set-of-marks overlay (Change 5b)

**Files:**
- Create: `server/src/perception/set-of-marks.ts`
- Test: `server/src/perception/__tests__/set-of-marks.browser.test.ts`

- [ ] **Step 1:** Browser test: fixture with 3 buttons; build `elements` (from `captureSnapshot`); `withMarks(cdp, elements)` returns non-null PNG; afterwards assert the overlay container id is gone (`document.getElementById(MARK_CONTAINER_ID)===null`).
- [ ] **Step 2:** Run, expect FAIL.
- [ ] **Step 3:** Implement: inject container (fixed, pointer-events none, max z-index) drawing per-element boxes+id labels from passed bounds; `captureScreenshot`; remove container in a `finally`.
- [ ] **Step 4:** Run, expect PASS.
- [ ] **Step 5:** Commit `feat(perception): set-of-marks overlay screenshot`.

---

### Task 11: vision loop wiring (Change 5c/5d)

**Files:**
- Modify: `server/src/agent/loop.ts`, `server/src/agent/types.ts` (`AgentOptions.useVision`), `server/src/agent/prompts.ts` (system prompt note + image-history compaction helper)
- Test: `server/src/agent/__tests__/vision-wiring.test.ts`

- [ ] **Step 1:** Unit tests with stubbed capabilities + `withMarks`: `vision:"placeholder"` → user turn has no image block; `vision:"native"` + `useVision:false` → no image; `native` + default → image block present. Compaction: over 4 built turns, only the last 2 keep image blocks; older carry `# screenshot from step N omitted`.
- [ ] **Step 2:** Run, expect FAIL.
- [ ] **Step 3:** Add `useVision?:boolean` (default true). In the perception step, when active build `content:[{text},{image}]`; add a `compactImages(messages, keep=2)` helper run before each LLM call; add the system-prompt paragraph about numbered boxes.
- [ ] **Step 4:** Run, expect PASS.
- [ ] **Step 5:** Commit `feat(agent): attach set-of-marks vision to perception turns`.

---

## Self-Review notes
- Spec coverage: Change1→T1, Change2→T2, Change3→T3, Change4→T4, Change5→T9/T10/T11, Change6→T5/T6/T7/T8. All covered.
- Build order honored: providers (T5-8) land before vision wiring (T11) so `vision:"native"` is real end-to-end.
- Type consistency: `PrevState`, `ModelConfig`, `Screenshot`, `withMarks`, `MARK_CONTAINER_ID`, `OLLAMA_CAPABILITIES` used consistently across tasks.
