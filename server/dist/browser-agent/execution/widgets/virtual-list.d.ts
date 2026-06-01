/**
 * Virtual List Scanner
 *
 * Handles ReactVirtualized (and similar) option lists where only a window of
 * rows is mounted in the DOM at any time.  The scanner:
 *
 * 1. Detects the virtualized list container.
 * 2. Reads total size from aria-setsize on any visible option row.
 * 3. Calculates row height from the bounding box of a visible row.
 * 4. Scrolls by index — `listEl.scrollTop = (pos - 1) * rowHeight` — instead
 *    of using wheel events which mount/unmount rows unpredictably.
 * 5. For each scroll window, collects {pos, total, label} from visible rows
 *    and ranks them against the target.
 * 6. When the best candidate is found (score ≥ threshold) or all rows are
 *    scanned, scrolls back to the best-candidate position, waits for it to
 *    mount, and clicks it.
 *
 * The LLM never receives the partial window contents — the scanner returns
 * either a selected-value confirmation or a structured failure.
 *
 * Detection signals:
 *   - .ReactVirtualized__List
 *   - [role="listbox"] with aria-setsize > visible-rows
 *   - inner container with unusually large height vs. scrollable parent
 *   - data-automation-id="activeListContainer" (Workday)
 */
import type { ExecuteToolFn, BlockerInfo } from "../../types.js";
export interface VirtualListSelectResult {
    ok: boolean;
    selectedText?: string;
    blocker?: BlockerInfo;
}
/**
 * Select an option from a ReactVirtualized (or any aria-setsize) list.
 *
 * @param executeTool    Low-level execution bridge
 * @param listSelector   CSS selector for the virtualized list container (or
 *                       null to auto-detect inside an open Workday popup)
 * @param target         The desired option label
 * @param tabId
 * @param ownerSelector  Optional CSS selector that identifies the field that
 *                       owns this list — used to scope value-commit verification
 *                       so we don't accidentally confirm the wrong field.
 */
export declare function selectFromVirtualList(executeTool: ExecuteToolFn, listSelector: string | null, target: string, tabId?: number, ownerSelector?: string): Promise<VirtualListSelectResult>;
