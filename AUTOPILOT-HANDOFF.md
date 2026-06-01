# Autopilot Navigator — Session Handoff (resume notes)

Branch: `feature/local-runner-webwright-runtime`. **Nothing committed** (commit only when you ask).
Full design plan: `C:\Users\Windows\.claude\plans\this-project-is-stuck-playful-rabin.md`
Memory: `~/.claude/projects/.../memory/autopilot-navigator.md`

## What this is
New `--mode autopilot`: a top-level autonomous navigator (Skyvern-style Planner→Actor→Validator)
layered over the existing recipe/orchestrator Actor. Give it ANY URL (Workday job, Simplify GitHub
repo, JobRight/Simplify.jobs listing) → it classifies each page and delegates: ATS form → recipe/
discover/orchestrator; login/signup → auth-flow (+ Gmail OTP); aggregator → follow apply link;
captcha → pause-for-human; unknown/gateway → bounded LLM step-brain. Stealth on by default for autopilot.

## ⚠️ EXACT STATE WHEN PAUSED
- Just edited `server/src/local-runner/navigator/__tests__/navigator.test.ts` (makeDeps `snapshot`
  now injects `requiredMissing:1` for `ats-form` fixtures lacking field info) to fix 8 test failures
  caused by the ats-form gateway restructure. **NOT yet verified.**
- **NEXT COMMAND TO RUN:**
  `cd server && npx vitest run src/local-runner/navigator`  (expect 46 pass; fix any stragglers)
- Then full regression: `cd server && npx tsc -p tsconfig.json && npx vitest run src/local-runner src/browser-agent`
  (baseline was 487 passing before this last edit).

## Build / run
- Build: `cd server && npx tsc -p tsconfig.json` (emits to `server/dist/`).
- Chrome must be running visible: `& "C:\Program Files\Google\Chrome\Application\chrome.exe" --remote-debugging-port=9222 --user-data-dir="D:\Code\Git\job_apply\chrome-local-agent"`
- Run: `node --env-file=.env server/dist/local-runner/cli.js --mode autopilot --url <URL> --profile profile/profile.json --max-steps 30 --allow-final-submit`
- `.env` has `AWS_BEARER_TOKEN_BEDROCK` + `AWS_REGION=us-east-2`. **Token is short-term — expires (403/400).
  Regenerate from AWS Bedrock console (long-term key) and paste into `.env`.** Models: text `qwen.qwen3-next-80b-a3b`, vision `qwen.qwen3-vl-235b-a22b`.
- Gmail OTP needs `GMAIL_IMAP_USER` / `GMAIL_IMAP_APP_PASSWORD` env (optional).

## Verified working
- **Regression (Guardian Workday):** classifies `ats-form`, delegates — parity with `--mode auto`.
- **Aggregator E2E (Simplify GitHub repo):** ingests `.github/scripts/listings.json` → picks a role
  (matched Veeva SWE) → follows Lever apply link → classifies `ats-form`. ✅
- **Stealth:** `Runtime.enable` skipped; refs still resolve (Runtime.evaluate works without enable). ✅
- Unit tests: page-classifier, navigator, auth-flow/password-store, captcha-gate, aggregators all green
  before the last test edit.

## Workday live status (the hard case, in progress)
Guardian flow = listing → `/apply` "Start Your Application" chooser (Autofill/Apply Manually) → SIGN-IN wall → form.
Iterations this session:
1. ats-form delegated to bare orchestrator → "Save and Continue not found" (stuck on listing).
2. Added `discover` fallback in ats-form handler → got into flow but LLM-non-deterministic (sometimes
   generated UploadFile-first recipe).
3. Added deterministic `startApplication` (workday adapter: navigate /apply + click Apply Manually) as
   its OWN move → re-classify.
4. False-positive "complete": `discover` on the no-fields chooser page returned vacuous complete.
5. **Current fix (just made):** ats-form with NO fillable fields = gateway → never run fill-paths /
   never trust "complete"; try `startApplication` once per fingerprint, else hand to **step-brain**
   (LLM + live read_page/click/navigate). Fill-paths (recipe/discover/orchestrator) run ONLY when the
   page has real fields. **Needs a fresh live run to confirm it reaches sign-in/form.**
   - Re-run the live Workday command above and watch events:
     `runs/local-agent/<latest>/workspace/events.jsonl` — grep `autopilot:` phases.
   - Likely next blocker: the Guardian sign-in page may not classify as `login` (classifier needs a
     password field or "sign in/create account" title/buttons in the snapshot). If it loops on the
     gateway, inspect the actual `/apply` page DOM (buttons/fields) and either improve
     `isAuthGate`/`hasCaptchaSignal`/login detection in `page-classifier.ts`, or rely on step-brain.

## Files added (server/src/local-runner/)
- `navigator/navigator.ts` — planner loop (perceive→classify→delegate→validate; move budget; stuck guard
  `type@fingerprint` 3×; blank-page settle; ats-form gateway-vs-form split; `startApplication` once/fp).
- `navigator/page-classifier.ts` — `classifyPageDom` (pure) + `classifyPage` (vision fallback <0.6);
  exports `hasCaptchaSignal`. Reuses `detectPlatform` + orchestrator `isAuthGate`/`isApplicationComplete`.
- `navigator/step-brain.ts` — wraps legacy `runAgentLoop` (maxSteps 4) for gateway/unknown pages.
- `navigator/auth-flow.ts` — `handleSignIn` (lifted from orchestrator handleAuthGate) + `handleSignUp`
  (name/email/pw/confirm/ToS + Gmail verification via shared `consumeEmailVerification`).
- `navigator/password-store.ts` — per-host generated passwords (`.local-agent/credentials/<host>.json`).
- `navigator/captcha-gate.ts` — pause→poll until `hasCaptchaSignal` clears (timeout→USER_INPUT_REQUIRED).
- `stealth.ts` — `humanDelay`, `moveMouseTo`.
- `aggregators/{types,github-repo,listing,index}.ts` — Simplify `listings.json` ingest (README md table
  fallback), live-DOM apply-link extraction, `resolveAggregatorType`/`ingest`/`pickEntry`.
- `navigator/__tests__/*`, `aggregators/__tests__/*` — unit tests (fakes, no browser).

## Files modified
- `browser-agent/orchestrator.ts` — exported `isAuthGate`/`isApplicationComplete`; extracted
  `consumeEmailVerification` (shared by orchestrator loop + auth-flow signup).
- `browser-agent/types.ts` — added `NAVIGATOR_STUCK` BlockerErrorCode.
- `local-runner/recipe-types.ts` — `autopilot` RunMode; `NavigatorResult`; `ModeDeps.autopilot?()`.
- `local-runner/model-router.ts` — `navigator`/`navigatorVision` roles + env + routing.
- `local-runner/mode-router.ts` — `runAutopilotMode`.
- `local-runner/mode-deps.ts` — wires navigator deps (classify, takeStep, auth handlers,
  followAggregator, handleCaptcha, startApplication, discover, PasswordStore, stealth).
- `local-runner/engine-runner.ts` — `stealth` option + exposes `cdp` on CDP handle.
- `local-runner/browser.ts` — `LocalBrowserOptions.stealth`: skip `Runtime.enable`; mouse-move+delay before coordinate clicks.
- `local-runner/cli.ts` — `--stealth`/`--no-stealth` (default ON for autopilot) + `--mode autopilot` help.
- `local-runner/cdp.ts` — (earlier) `createOrAttachTarget` reuses existing tab on the target URL.
- `local-runner/recipe-executor.ts` — (earlier, pre-plan) nav-click handling, Apply-Manually auto-handle,
  auth-field skip, field-intent leaf matching, CDP coordinate click for nav buttons.
- test files updated for new model defaults (`qwen.qwen3-next-80b-a3b`) + autopilot mode.

## Remaining / deferred
- **Verify the last test edit + re-run live Workday** (top priority on resume).
- Guardian sign-in page classification/handling (may need login-detection tweak or rely on step-brain).
- The deterministic Actor (browser-agent orchestrator) has its own form-fill gaps (Lever →
  LOOP_GUARD_STOPPED; Workday "Save and Continue not found") — separate from the navigator.
- DEFERRED: `batch.ts` bulk aggregator expansion (apply to MANY jobs from one aggregator URL).
- Not committed — ask to commit when ready.
