/**
 * Mode Router — the local-runner state machine.
 *
 * ONE clear state machine, no hidden fallback chains:
 *
 *   orchestrator → run the legacy deterministic path (comparison only)
 *   recipe       → run a trusted recipe; if missing/failed → structured blocker
 *   discover     → LLM writes a recipe, run+verify+save; fail → blocker
 *   repair       → LLM patches a failed recipe, rerun+verify+save; fail → blocker
 *   auto:
 *       trusted recipe exists      → recipe
 *       no trusted recipe          → discover
 *       recipe fails               → repair
 *       repair fails               → blocker
 *       discover fails             → blocker
 *       safety-sensitive decision  → blocker (never auto-repaired)
 *
 * Every transition is emitted as an explicit ModeEvent. The router never falls
 * back to a low-level read_page/computer LLM loop.
 */
import { type RunMode, type ModeDeps, type ModeResult } from "./recipe-types.js";
export declare function runModeRouter(mode: RunMode, deps: ModeDeps): Promise<ModeResult>;
