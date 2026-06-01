/**
 * Set-of-Mark (SoM) overlay
 *
 * Highlights the VISIBLE interactive elements in the current viewport with
 * numbered boxes (data-ai-mark="N"), takes a screenshot, and returns structured
 * metadata for each mark. Used ONLY by the SoM repair path when deterministic
 * perception/action fails — never on the normal recipe-replay happy path.
 *
 * The browser-side collection + overlay is a stringified script (consistent with
 * overlay-detector). `isMarkable` mirrors the same rule set as a pure, testable
 * helper. Cleanup is idempotent and MUST run even if a screenshot/LLM call fails.
 */
import type { Page } from "playwright-core";
export interface SomMark {
    id: number;
    tag: string;
    role: string;
    text?: string;
    ariaLabel?: string;
    placeholder?: string;
    automationId?: string;
    nearestLabel?: string;
    box: {
        x: number;
        y: number;
        width: number;
        height: number;
    };
    /** Deterministic selector for execution — only the temporary mark attribute. */
    ref: string;
}
export interface SetOfMarks {
    marks: SomMark[];
    screenshotBase64?: string;
}
export interface ElementMeta {
    /** Matched one of the interactive selectors. */
    interactive: boolean;
    visible: boolean;
    disabled: boolean;
    width: number;
    height: number;
    inViewport: boolean;
    covered: boolean;
}
/** Decide whether an element qualifies as a SoM mark. Pure. */
export declare function isMarkable(m: ElementMeta): boolean;
export interface GeneratedMarks {
    marks: SomMark[];
    screenshotBase64?: string;
    /** Idempotent removal of the overlay + all data-ai-mark attributes. */
    cleanup: () => Promise<void>;
}
/**
 * Generate Set-of-Mark overlays on a live Playwright page. Returns marks plus a
 * `cleanup` the caller MUST invoke (best wrapped in try/finally).
 *
 * @param withScreenshot capture a JPEG screenshot (only when a vision model
 *   will consume it).
 */
export declare function generateSetOfMarks(page: Page, opts?: {
    withScreenshot?: boolean;
}): Promise<GeneratedMarks>;
