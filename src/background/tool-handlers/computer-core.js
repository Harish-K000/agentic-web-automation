/**
 * Computer tool handler
 * Handles screenshot, click, type, scroll, mouse movement, and keyboard actions
 *
 * Anti-Bot Support:
 * When the current tab's URL matches a domain with antiBot: true,
 * actions will simulate human-like behavior (delays, Bezier curves, etc.)
 */

import { cdpHelper } from '../modules/cdp-helper.js';
import { screenshotContextManager, scaleCoordinates, scaleCoordinatesLive } from '../modules/screenshot-context.js';
import { ensureDebugger, sendDebuggerCommand } from '../managers/debugger-manager.js';
import { isAntiBotEnabled } from '../modules/domain-skills.js';
import { createElementResolver, _peekRefMeta } from '../dom-service/element-resolver.js';
import {
  checkScreenshotBudget,
  recordScreenshotCapture,
  getLastFingerprintForTab,
} from './read-page-core.js';

// CDP-based element resolver (stable backendNodeId refs, no WeakRef GC issues)
const elementResolver = createElementResolver(sendDebuggerCommand);

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

/**
 * Generate unique screenshot ID
 */
let screenshotCounter = 0;
function generateScreenshotId() {
  return `screenshot_${++screenshotCounter}`;
}

/**
 * Security check - verify domain hasn't changed during action
 * @param {number} tabId - Tab ID to check
 * @param {string} originalUrl - Original URL before action
 * @param {string} actionName - Name of action for error message
 * @returns {Promise<{error: string}|null>} Error object or null if OK
 */
async function securityCheck(tabId, originalUrl, actionName) {
  if (!originalUrl) {
    return null;
  }
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url) {
    return { error: "Unable to verify current URL for security check" };
  }
  const extractDomain = (url) => {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return url;
    }
  };
  const originalDomain = extractDomain(originalUrl);
  const currentDomain = extractDomain(tab.url);
  return originalDomain !== currentDomain
    ? {
        error: `Security check failed: Domain changed from ${originalDomain} to ${currentDomain} during ${actionName}`,
      }
    : null;
}

/**
 * Resolves element reference to screen coordinates for clicking.
 *
 * Supports two ref formats:
 * - Numeric backendNodeId (from CDP read_page): "857" or 857 → resolved via CDP
 * - Legacy ref_N (from content script find): "ref_42" → resolved via WeakRef
 *
 * @param {number} tabId - Tab ID
 * @param {string|number} ref - Element reference
 * @returns {Promise<{success: boolean, coordinates?: [number, number], directClicked?: boolean, error?: string}>}
 */
async function getElementFromRef(tabId, ref) {
  // Try CDP path first (numeric backendNodeId)
  const backendNodeId = elementResolver.parseRef(ref);
  if (backendNodeId) {
    try {
      await ensureDebugger(tabId);
      const coords = await elementResolver.getCoordinates(tabId, backendNodeId);
      if (coords.directClicked) {
        return { success: true, coordinates: [coords.x, coords.y], directClicked: true };
      }
      return { success: true, coordinates: [coords.x, coords.y] };
    } catch (err) {
      return {
        success: false,
        error: `Element ${backendNodeId}: ${err instanceof Error ? err.message : 'Unknown error'}`,
      };
    }
  }

  // Legacy path: ref_N format via content script WeakRef
  try {
    const result = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'ISOLATED',
      func: (refId) => {
        try {
          let element = null;
          if (window.__elementRefMap && window.__elementRefMap[refId]) {
            element = window.__elementRefMap[refId].deref() || null;
            if (!element || !document.contains(element)) {
              delete window.__elementRefMap[refId];
              element = null;
            }
          }
          if (!element) {
            return { success: false, error: `No element found with reference: "${refId}". The element may have been removed from the page.` };
          }
          element.scrollIntoView({ behavior: "instant", block: "center", inline: "center" });
          if (element instanceof HTMLElement) element.offsetHeight;
          const rect = element.getBoundingClientRect();
          return { success: true, coordinates: [rect.left + rect.width / 2, rect.top + rect.height / 2] };
        } catch (err) {
          return { success: false, error: `Error getting element coordinates: ${err instanceof Error ? err.message : "Unknown error"}` };
        }
      },
      args: [ref],
    });
    return result?.[0]?.result || { success: false, error: "Failed to execute script to get element coordinates" };
  } catch (err) {
    return { success: false, error: `Failed to get element coordinates from ref: ${err instanceof Error ? err.message : "Unknown error"}` };
  }
}

async function verifyOrRepairCheckableClick(tabId, ref) {
  if (!ref) return null;
  try {
    const result = await elementResolver.callFunction(tabId, ref, `async (el) => {
      const visible = (node) => !!node && (node.offsetParent !== null || node.getClientRects().length > 0);
      const candidate = el.matches?.('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]')
        ? el
        : el.closest?.('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]')
          || el.querySelector?.('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]');
      if (!candidate) return null;

      const input = candidate instanceof HTMLInputElement ? candidate : candidate.querySelector?.('input[type="radio"], input[type="checkbox"]');
      const roleNode = candidate.getAttribute?.('role') ? candidate : candidate.closest?.('[role="radio"], [role="checkbox"]');
      const role = (input?.type || roleNode?.getAttribute('role') || '').toLowerCase();
      const checked = () => input ? input.checked : roleNode?.getAttribute('aria-checked') === 'true';
      const label = input?.id && window.CSS && CSS.escape
        ? document.querySelector('label[for="' + CSS.escape(input.id) + '"]')
        : null;
      const wrapper = candidate.closest?.('label, [role="radio"], [role="checkbox"], [data-automation-id*="adio"], [data-automation-id*="heckbox"]');
      const targets = [candidate, input, label, wrapper, el].filter((node, idx, arr) => node && arr.indexOf(node) === idx);

      for (const target of targets) {
        if (checked()) break;
        if (!visible(target) && target !== input) continue;
        target.click?.();
        target.dispatchEvent?.(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        target.dispatchEvent?.(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
        target.dispatchEvent?.(new MouseEvent('click', { bubbles: true, cancelable: true }));
        await new Promise(r => setTimeout(r, 120));
      }
      if (!checked()) {
        const focusTarget = input || roleNode || candidate;
        focusTarget.focus?.();
        focusTarget.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
        focusTarget.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true }));
        await new Promise(r => setTimeout(r, 120));
      }
      return {
        checkable: true,
        checked: checked(),
        role,
        label: (label?.textContent || wrapper?.textContent || roleNode?.textContent || input?.ariaLabel || '').replace(/\\s+/g, ' ').trim(),
      };
    }`);
    if (!result?.checkable) return null;
    if (result.checked) return { output: `${result.role || 'checkable'} is now checked${result.label ? ` ("${result.label}")` : ''}` };
    return { error: `Click did not check ${result.role || 'the control'}${result.label ? ` "${result.label}"` : ''}. The element may be covered, stale, or not the visible label/container.` };
  } catch (_) {
    return null;
  }
}

/**
 * Get current scroll position
 *
 * @param {number} tabId - Tab ID
 * @returns {Promise<{x: number, y: number}>}
 */
async function getScrollPosition(tabId) {
  const result = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => ({
      x: window.pageXOffset || document.documentElement.scrollLeft,
      y: window.pageYOffset || document.documentElement.scrollTop,
    }),
  });
  if (!result || !result[0]?.result) {
    throw new Error("Failed to get scroll position");
  }
  return result[0].result;
}

/**
 * Scroll via JavaScript (fallback when CDP scroll doesn't work)
 *
 * @param {number} tabId - Tab ID
 * @param {number} x - X coordinate
 * @param {number} y - Y coordinate
 * @param {number} deltaX - Horizontal scroll amount
 * @param {number} deltaY - Vertical scroll amount
 */
async function scrollViaJavaScript(tabId, x, y, deltaX, deltaY) {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: (dx, dy, posX, posY) => {
      const elementAtPoint = document.elementFromPoint(posX, posY);
      if (elementAtPoint && elementAtPoint !== document.body && elementAtPoint !== document.documentElement) {
        const isScrollable = (el) => {
          const style = window.getComputedStyle(el);
          const overflowY = style.overflowY;
          const overflowX = style.overflowX;
          return (
            (overflowY === "auto" ||
              overflowY === "scroll" ||
              overflowX === "auto" ||
              overflowX === "scroll") &&
            (el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth)
          );
        };
        let scrollableParent = elementAtPoint;

        while (scrollableParent && !isScrollable(scrollableParent)) {
          scrollableParent = scrollableParent.parentElement;
        }

        if (scrollableParent && isScrollable(scrollableParent)) {
          return void scrollableParent.scrollBy({ left: dx, top: dy, behavior: "instant" });
        }
      }
      window.scrollBy({ left: dx, top: dy, behavior: "instant" });
    },
    args: [deltaX, deltaY, x, y],
  });
}

/**
 * Handle click action
 * Performs mouse click at specified coordinates with human-like movement
 *
 * @param {number} tabId - Tab ID
 * @param {Object} input - Tool input with coordinate/ref, action, modifiers
 * @param {number} clickCount - 1 for single, 2 for double, 3 for triple
 * @param {string} originalUrl - URL for security check
 * @param {boolean} antiBot - If true, use human-like mouse movement
 * @returns {Promise<{output?: string, error?: string}>}
 */
async function handleClick(tabId, input, clickCount = 1, originalUrl, antiBot = false) {
  // Ensure tab is active before clicking - required for proper focus
  await chrome.tabs.update(tabId, { active: true });

  // Phase 7.3 — refuse clicks on file inputs and Upload-like buttons. Clicking a
  // raw <input type=file> pops the OS native file picker, which the agent cannot
  // interact with — runs that get here stall until manual intervention. Workday's
  // "Upload" / "Choose File" buttons usually delegate to a hidden file input the
  // same way, so we block those too and direct the agent to file_upload.
  if (input.ref) {
    const meta = _peekRefMeta(tabId, input.ref);
    if (meta) {
      const isFileInput = (meta.tag === 'input' && (meta.type || '').toLowerCase() === 'file');
      const labelLc = String(meta.label || '').toLowerCase();
      const looksLikeUploadButton =
        (meta.tag === 'button' || meta.role === 'button')
        && /\b(upload|choose file|select file|attach|browse|add resume|add cover|add file|add document)\b/.test(labelLc);
      if (isFileInput || looksLikeUploadButton) {
        const what = isFileInput ? '<input type=file>' : `upload button "${meta.label || meta.role || 'button'}"`;
        return {
          error: `Click on ${what} (ref ${input.ref}) is blocked — clicking it would open the OS file picker, which the agent cannot drive. Use the file_upload tool with { ref: "${input.ref}", filePath: "<absolute or profile/ path>" } instead. file_upload will locate the hidden input[type=file] (even inside shadow DOM/iframes) and attach the file via CDP without ever showing the native picker.`,
        };
      }

      // Phase 7.8 — final-submit click guard. A "Submit Application" / "Send
      // Application" / "Confirm Submission" click is irreversible on most ATS:
      // the application is filed, the candidate's profile is locked, and the
      // employer is notified. Require the LLM to acknowledge intent with
      // confirm_submit: true. The expected flow is: call read_page mode=form_summary
      // to confirm everything required is filled, then call computer with both
      // ref + confirm_submit:true.
      const looksLikeFinalSubmit =
        (meta.tag === 'button' || meta.role === 'button' || meta.tag === 'input' || meta.role === 'link')
        && /\b(submit (application|my application|now|button)|send (application|my application)|confirm (and )?submit|final submit|submit & ?finish|finish (and )?submit|complete application|apply now)\b/.test(labelLc);
      if (looksLikeFinalSubmit && input.confirm_submit !== true) {
        return {
          error: `BLOCKED (policy): "${meta.label}" (ref ${input.ref}) looks like a FINAL submit — this action is typically irreversible. Confirm all required fields are filled (zero missing, zero errors), then re-issue this call with confirm_submit: true to acknowledge intent. If this is not a final submit (e.g. "Save and Continue"), pass confirm_submit: true to override.`,
        };
      }

      // Playwright actionability — refuse clicks on disabled elements. Without
      // this the 4-step CDP/JS click chain "succeeds" silently (no exception)
      // and the page does nothing; the agent then burns 3-5 LLM calls retrying
      // before the loop guard kicks in. ATS "Save and Continue" buttons are
      // routinely disabled until all required fields are filled — that's the
      // exact state we want to fail fast on with a clear path forward.
      if (meta.disabled) {
        return {
          error: `Click on "${meta.label || meta.role || meta.tag}" (ref ${input.ref}) is blocked — element is DISABLED. Most "Save and Continue" / "Submit" buttons are disabled until all required fields are filled. The runtime needs a fresh active snapshot to identify missing fields before retrying this click.`,
        };
      }
    }
  }

  let x, y;

  if (input.ref) {
    const refResult = await getElementFromRef(tabId, input.ref);
    if (!refResult.success) {
      return { error: refResult.error };
    }
    if (refResult.directClicked) {
      // Element had no box model — was clicked directly via JS by the resolver
      return { output: `Clicked element ${input.ref} (direct JS click — element has no visual bounds)` };
    }
    [x, y] = refResult.coordinates;
  } else {
    if (!input.coordinate) {
      throw new Error(
        "Either ref or coordinate parameter is required for click action"
      );
    }
    [x, y] = input.coordinate;
    const context = screenshotContextManager.getContext(tabId);
    if (context) {
      // Use live viewport dimensions so window resizes after the screenshot don't
      // cause the click to land in the wrong spot.
      const cdp = (method, params) => sendDebuggerCommand(tabId, method, params);
      [x, y] = await scaleCoordinatesLive(x, y, context, cdp);
    }
  }

  const button = input.action === "right_click" ? "right" : "left";
  let modifiers = 0;

  if (input.modifiers) {
    const modifierMap = {
      alt: 1,
      ctrl: 2,
      control: 2,
      meta: 4,
      cmd: 4,
      command: 4,
      win: 4,
      windows: 4,
      shift: 8,
    };
    const modifierNames = input.modifiers
      .toLowerCase()
      .split("+")
      .filter((m) =>
        ["ctrl", "control", "alt", "shift", "cmd", "meta", "command", "win", "windows"].includes(m.trim())
      );
    for (const mod of modifierNames) {
      modifiers |= modifierMap[mod] || 0;
    }
  }

  // Phase 4b: 4-step click failure chain (instead of single attempt)
  try {
    const secCheck = await securityCheck(tabId, originalUrl, "click action");
    if (secCheck) {
      return secCheck;
    }

    // Step 1: Normal CDP coordinate click
    try {
      await cdpHelper.click(tabId, x, y, button, clickCount, modifiers, antiBot);
      const actionName =
        clickCount === 1 ? "Clicked" : clickCount === 2 ? "Double-clicked" : "Triple-clicked";
      const mode = antiBot ? " (human-like)" : "";
      const checkable = input.ref ? await verifyOrRepairCheckableClick(tabId, input.ref) : null;
      if (checkable?.error) throw new Error(checkable.error);
      const checkableSuffix = checkable?.output ? `; ${checkable.output}` : "";
      return input.ref
        ? { output: `${actionName} on element ${input.ref}${mode}${checkableSuffix}` }
        : {
            output: `${actionName} at (${Math.round(input.coordinate[0])}, ${Math.round(
              input.coordinate[1]
            )})${mode}${checkableSuffix}`,
          };
    } catch (step1Err) {
      console.log('[Computer] Step 1 (CDP click) failed:', step1Err.message);
    }

    // Step 2: If element is <a> with href, navigate directly
    if (input.ref) {
      try {
        const hrefResult = await elementResolver.getProperty(tabId, input.ref, 'href');
        if (hrefResult && typeof hrefResult === 'string' && hrefResult.startsWith('http')) {
          await chrome.tabs.update(tabId, { url: hrefResult });
          return { output: `Navigated to ${hrefResult} (link href — coordinate click failed)` };
        }
      } catch (_) { /* fallthrough */ }
    }

    // Step 3: JS element.click() via CDP Runtime
    if (input.ref) {
      try {
        const clickResult = await elementResolver.callFunction(tabId, input.ref, '(el) => { el.click(); return "clicked"; }');
        if (clickResult === 'clicked') {
          const checkable = await verifyOrRepairCheckableClick(tabId, input.ref);
          if (checkable?.error) throw new Error(checkable.error);
          console.log('[Computer] Step 3 (JS click) succeeded');
          return { output: `Clicked element ${input.ref} (JS fallback)${checkable?.output ? `; ${checkable.output}` : ""}` };
        }
      } catch (_) { /* fallthrough */ }
    }

    // Step 4: Synthetic MouseEvent sequence
    if (input.ref) {
      try {
        await elementResolver.callFunction(tabId, input.ref, `(el) => {
          const r = el.getBoundingClientRect();
          const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
          ['mousedown', 'mouseup', 'click'].forEach(t =>
            el.dispatchEvent(new MouseEvent(t, {bubbles:true, cancelable:true, clientX:cx, clientY:cy}))
          );
        }`);
        const checkable = await verifyOrRepairCheckableClick(tabId, input.ref);
        if (checkable?.error) throw new Error(checkable.error);
        console.log('[Computer] Step 4 (synthetic event) succeeded');
        return { output: `Clicked element ${input.ref} (synthetic event fallback)${checkable?.output ? `; ${checkable.output}` : ""}` };
      } catch (_) { /* fallthrough */ }
    }

    // All steps failed
    return {
      error: `All click attempts failed for element ${input.ref || `(${Math.round(x)}, ${Math.round(y)})`}. Try scrolling to make it visible or use escalate tool.`,
    };
  } catch (err) {
    return {
      error: `Error clicking: ${
        err instanceof Error ? err.message : "Unknown error"
      }`,
    };
  }
}

/**
 * Handle screenshot action
 * Captures viewport screenshot with proper DPR handling
 *
 * @param {number} tabId - Tab ID
 * @returns {Promise<{output?: string, base64Image?: string, imageFormat?: string, imageId?: string, error?: string}>}
 */
async function handleScreenshot(tabId) {
  try {
    // Phase 7.2 — apply the shared screenshot budget. We don't have a fresh DOM hash
    // here (cheap to read; expensive to compute), so the budget falls back to the
    // time-based and per-fingerprint caps using the last fingerprint observed by
    // read_page. If the agent has never read_page'd this tab, the fingerprint
    // bucket is empty and only the consecutive-time cap applies — which is the
    // important guard against tight screenshot loops anyway.
    const lastFp = getLastFingerprintForTab(tabId);
    const decision = checkScreenshotBudget(tabId, {
      fingerprint: lastFp?.fingerprint || '',
    });
    if (!decision.allow) {
      return {
        output: `Screenshot skipped. ${decision.reason}${decision.priorId ? ` (prior id: ${decision.priorId})` : ''}`,
      };
    }

    const result = await cdpHelper.screenshot(tabId);
    const imageId = decision.id || generateScreenshotId();
    recordScreenshotCapture(tabId, imageId, { fingerprint: lastFp?.fingerprint || '' });
    console.info(`[Computer Tool] Generated screenshot ID: ${imageId}`);
    console.info(`[Computer Tool] Screenshot dimensions: ${result.width}x${result.height}`);

    return {
      output: `Successfully captured screenshot (${result.width}x${result.height}, ${result.format}) - ID: ${imageId}`,
      base64Image: result.base64,
      imageFormat: result.format,
      imageId,
    };
  } catch (err) {
    return {
      error: `Error capturing screenshot: ${
        err instanceof Error ? err.message : "Unknown error"
      }`,
    };
  }
}

// ============================================================================
// MAIN COMPUTER TOOL HANDLER
// ============================================================================

/**
 * Handle computer tool - main dispatcher
 *
 * @param {Object} input - Tool input
 * @param {string} input.action - Action to perform
 * @param {number} input.tabId - Tab ID
 * @param {Array<number>} [input.coordinate] - [x, y] coordinates
 * @param {string} [input.ref] - Element reference
 * @param {string} [input.text] - Text for type/key actions
 * @param {number} [input.duration] - Wait duration
 * @param {string} [input.scroll_direction] - Scroll direction
 * @param {number} [input.scroll_amount] - Scroll amount
 * @param {Array<number>} [input.start_coordinate] - Start coords for drag
 * @param {Array<number>} [input.region] - Region for zoom [x0, y0, x1, y1]
 * @param {number} [input.repeat] - Key repeat count
 * @param {string} [input.modifiers] - Modifier keys for clicks
 * @returns {Promise<Object>} Tool result
 */
// eslint-disable-next-line complexity, sonarjs/cognitive-complexity, max-lines-per-function
export async function handleComputer(input) {
  try {
    const toolInput = input || {};
    if (!toolInput.action) {
      throw new Error("Action parameter is required");
    }

    // Normalize common LLM mistakes in action names
    if (toolInput.action === "scroll_direction" || toolInput.action === "scroll_down" || toolInput.action === "scroll_up") {
      if (!toolInput.scroll_direction && (toolInput.action === "scroll_down" || toolInput.action === "scroll_up")) {
        toolInput.scroll_direction = toolInput.action === "scroll_down" ? "down" : "up";
      }
      toolInput.action = "scroll";
      if (!toolInput.coordinate) toolInput.coordinate = [500, 400];
    }

    if (!toolInput.tabId) {
      throw new Error("No active tab found in context");
    }

    const tabId = toolInput.tabId;
    const tab = await chrome.tabs.get(tabId);
    if (!tab.id) {
      throw new Error("Active tab has no ID");
    }

    // Ensure debugger is attached BEFORE any action (prevents "not attached" errors)
    await ensureDebugger(tabId);

    const originalUrl = tab.url;
    // Check if anti-bot simulation is needed for this domain
    const antiBot = isAntiBotEnabled(originalUrl);
    let result;

    switch (toolInput.action) {
      case "left_click":
      case "right_click": {
        result = await handleClick(tabId, toolInput, 1, originalUrl, antiBot);
        break;
      }

      case "double_click": {
        result = await handleClick(tabId, toolInput, 2, originalUrl, antiBot);
        break;
      }

      case "triple_click": {
        result = await handleClick(tabId, toolInput, 3, originalUrl, antiBot);
        break;
      }

      case "type": {
        if (!toolInput.text) {
          throw new Error("Text parameter is required for type action");
        }
        try {
          const secCheck = await securityCheck(tabId, originalUrl, "type action");
          if (secCheck) {
            result = secCheck;
          } else {
            // Ensure tab is active before typing - required for apps like Google Docs
            await chrome.tabs.update(tabId, { active: true });
            await new Promise(resolve => setTimeout(resolve, 100)); // Brief delay for focus
            await cdpHelper.type(tabId, toolInput.text, antiBot);
            const mode = antiBot ? " (human-like)" : "";
            result = { output: `Typed "${toolInput.text}"${mode}` };
          }
        } catch (err) {
          result = {
            error: `Failed to type: ${
              err instanceof Error ? err.message : "Unknown error"
            }`,
          };
        }
        break;
      }

      case "screenshot": {
        result = await handleScreenshot(tabId);
        break;
      }

      case "wait": {
        if (!toolInput.duration || toolInput.duration <= 0) {
          throw new Error("Duration parameter is required and must be positive");
        }
        if (toolInput.duration > 30) {
          throw new Error("Duration cannot exceed 30 seconds");
        }
        const waitMs = Math.round(1000 * toolInput.duration);
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        result = {
          output: `Waited for ${toolInput.duration} second${
            toolInput.duration === 1 ? "" : "s"
          }`,
        };
        break;
      }

      case "scroll": {
        if (!toolInput.coordinate || toolInput.coordinate.length !== 2) {
          throw new Error("Coordinate parameter is required for scroll action");
        }
        let [x, y] = toolInput.coordinate;
        const context = screenshotContextManager.getContext(tabId);
        if (context) {
          [x, y] = scaleCoordinates(x, y, context);
        }
        const direction = toolInput.scroll_direction || "down";
        const amount = toolInput.scroll_amount || 3;

        try {
          let deltaX = 0;
          let deltaY = 0;
          const scrollUnit = 100;

          // Calculate scroll deltas based on direction
          const scrollDeltas = {
            up: { deltaX: 0, deltaY: -amount * scrollUnit },
            down: { deltaX: 0, deltaY: amount * scrollUnit },
            left: { deltaX: -amount * scrollUnit, deltaY: 0 },
            right: { deltaX: amount * scrollUnit, deltaY: 0 },
          };

          if (!scrollDeltas[direction]) {
            throw new Error(`Invalid scroll direction: ${direction}`);
          }
          deltaX = scrollDeltas[direction].deltaX;
          deltaY = scrollDeltas[direction].deltaY;

          const beforeScroll = await getScrollPosition(tabId);
          const currentTab = await chrome.tabs.get(tabId);

          if (currentTab.active ?? false) {
            try {
              const scrollPromise = cdpHelper.scrollWheel(tabId, x, y, deltaX, deltaY, antiBot);
              const timeoutPromise = new Promise((_, reject) => {
                setTimeout(() => reject(new Error("Scroll timeout")), 5000);
              });
              await Promise.race([scrollPromise, timeoutPromise]);
              await new Promise((resolve) => setTimeout(resolve, 200));

              const afterScroll = await getScrollPosition(tabId);
              if (!(Math.abs(afterScroll.x - beforeScroll.x) > 5 || Math.abs(afterScroll.y - beforeScroll.y) > 5)) {
                throw new Error("CDP scroll ineffective");
              }
            } catch {
              await scrollViaJavaScript(tabId, x, y, deltaX, deltaY);
              await new Promise((resolve) => setTimeout(resolve, 200));
            }
          } else {
            await scrollViaJavaScript(tabId, x, y, deltaX, deltaY);
            await new Promise((resolve) => setTimeout(resolve, 200));
          }

          const scrollMode = antiBot ? " (human-like)" : "";
          result = {
            output: `Scrolled ${direction} by ${amount} ticks at (${x}, ${y})${scrollMode}`,
          };
        } catch (err) {
          result = {
            error: `Error scrolling: ${
              err instanceof Error ? err.message : "Unknown error"
            }`,
          };
        }
        break;
      }

      case "key": {
        if (!toolInput.text) {
          throw new Error("Text parameter is required for key action");
        }
        const repeatCount = toolInput.repeat ?? 1;
        if (!Number.isInteger(repeatCount) || repeatCount < 1) {
          throw new Error("Repeat parameter must be a positive integer");
        }
        if (repeatCount > 100) {
          throw new Error("Repeat parameter cannot exceed 100");
        }

        try {
          const secCheck = await securityCheck(tabId, originalUrl, "key action");
          if (secCheck) {
            result = secCheck;
            break;
          }

          const keyInputs = toolInput.text
            .trim()
            .split(/\s+/)
            .filter((k) => k.length > 0);
          console.info({ keyInputs });

          // Handle reload shortcuts specially
          if (keyInputs.length === 1) {
            const key = keyInputs[0].toLowerCase();
            if (
              key === "cmd+r" ||
              key === "cmd+shift+r" ||
              key === "ctrl+r" ||
              key === "ctrl+shift+r" ||
              key === "f5" ||
              key === "ctrl+f5" ||
              key === "shift+f5"
            ) {
              const hardReload =
                key === "cmd+shift+r" ||
                key === "ctrl+shift+r" ||
                key === "ctrl+f5" ||
                key === "shift+f5";
              await chrome.tabs.reload(tabId, { bypassCache: hardReload });
              const reloadType = hardReload ? "hard reload" : "reload";
              result = { output: `Executed ${keyInputs[0]} (${reloadType} page)` };
              break;
            }
          }

          for (let i = 0; i < repeatCount; i++) {
            for (const key of keyInputs) {
              if (key.includes("+")) {
                await cdpHelper.pressKeyChord(tabId, key);
              } else {
                const keyDef = cdpHelper.getKeyCode(key);
                // eslint-disable-next-line max-depth
                if (keyDef) {
                  await cdpHelper.pressKey(tabId, keyDef);
                } else {
                  await cdpHelper.insertText(tabId, key);
                }
              }
            }
          }

          const repeatSuffix = repeatCount > 1 ? ` (repeated ${repeatCount} times)` : "";
          result = {
            output: `Pressed ${keyInputs.length} key${
              keyInputs.length === 1 ? "" : "s"
            }: ${keyInputs.join(" ")}${repeatSuffix}`,
          };
        } catch (err) {
          result = {
            error: `Error pressing key: ${
              err instanceof Error ? err.message : "Unknown error"
            }`,
          };
        }
        break;
      }

      case "left_click_drag": {
        if (!toolInput.start_coordinate || toolInput.start_coordinate.length !== 2) {
          throw new Error("start_coordinate parameter is required for left_click_drag action");
        }
        if (!toolInput.coordinate || toolInput.coordinate.length !== 2) {
          throw new Error("coordinate parameter (end position) is required for left_click_drag action");
        }

        let [startX, startY] = toolInput.start_coordinate;
        let [endX, endY] = toolInput.coordinate;
        const context = screenshotContextManager.getContext(tabId);
        if (context) {
          [startX, startY] = scaleCoordinates(startX, startY, context);
          [endX, endY] = scaleCoordinates(endX, endY, context);
        }

        try {
          const secCheck = await securityCheck(tabId, originalUrl, "drag action");
          if (secCheck) {
            result = secCheck;
            break;
          }

          await cdpHelper.dispatchMouseEvent(tabId, {
            type: "mouseMoved",
            x: startX,
            y: startY,
            button: "none",
            buttons: 0,
            modifiers: 0,
          });
          await cdpHelper.dispatchMouseEvent(tabId, {
            type: "mousePressed",
            x: startX,
            y: startY,
            button: "left",
            buttons: 1,
            clickCount: 1,
            modifiers: 0,
          });
          await cdpHelper.dispatchMouseEvent(tabId, {
            type: "mouseMoved",
            x: endX,
            y: endY,
            button: "left",
            buttons: 1,
            modifiers: 0,
          });
          await cdpHelper.dispatchMouseEvent(tabId, {
            type: "mouseReleased",
            x: endX,
            y: endY,
            button: "left",
            buttons: 0,
            clickCount: 1,
            modifiers: 0,
          });
          result = { output: `Dragged from (${startX}, ${startY}) to (${endX}, ${endY})` };
        } catch (err) {
          result = {
            error: `Error performing drag: ${
              err instanceof Error ? err.message : "Unknown error"
            }`,
          };
        }
        break;
      }

      case "zoom": {
        if (!toolInput.region || toolInput.region.length !== 4) {
          throw new Error("Region parameter is required for zoom action and must be [x0, y0, x1, y1]");
        }
        let [x0, y0, x1, y1] = toolInput.region;
        if (x0 < 0 || y0 < 0 || x1 <= x0 || y1 <= y0) {
          throw new Error("Invalid region coordinates: x0 and y0 must be non-negative, and x1 > x0, y1 > y0");
        }

        try {
          const context = screenshotContextManager.getContext(tabId);
          if (context) {
            [x0, y0] = scaleCoordinates(x0, y0, context);
            [x1, y1] = scaleCoordinates(x1, y1, context);
          }

          const viewportResult = await chrome.scripting.executeScript({
            target: { tabId },
            func: () => ({
              width: window.innerWidth,
              height: window.innerHeight,
            }),
          });
          if (!viewportResult || !viewportResult[0]?.result) {
            throw new Error("Failed to get viewport dimensions");
          }
          const { width, height } = viewportResult[0].result;
          if (x1 > width || y1 > height) {
            throw new Error(
              `Region exceeds viewport boundaries (${width}x${height}). Please choose a region within the visible viewport.`
            );
          }

          const regionWidth = x1 - x0;
          const regionHeight = y1 - y0;

          const captureResult = await cdpHelper.sendCommand(tabId, "Page.captureScreenshot", {
            format: "png",
            captureBeyondViewport: false,
            fromSurface: true,
            clip: { x: x0, y: y0, width: regionWidth, height: regionHeight, scale: 1 },
          });

          if (!captureResult || !captureResult.data) {
            throw new Error("Failed to capture zoomed screenshot via CDP");
          }
          result = {
            output: `Successfully captured zoomed screenshot of region (${x0},${y0}) to (${x1},${y1}) - ${regionWidth}x${regionHeight} pixels`,
            base64Image: captureResult.data,
            imageFormat: "png",
          };
        } catch (err) {
          result = {
            error: `Error capturing zoomed screenshot: ${
              err instanceof Error ? err.message : "Unknown error"
            }`,
          };
        }
        break;
      }

      case "scroll_to": {
        // Source: lines 6310-6331 - does NOT auto-screenshot (unlike scroll action)
        if (!toolInput.ref) {
          throw new Error("ref parameter is required for scroll_to action");
        }
        try {
          const secCheck = await securityCheck(tabId, originalUrl, "scroll_to action");
          if (secCheck) {
            result = secCheck;
            break;
          }
          const refResult = await getElementFromRef(tabId, toolInput.ref);
          result = refResult.success
            ? { output: `Scrolled to element with reference: ${toolInput.ref}` }
            : { error: refResult.error };
        } catch (err) {
          result = {
            error: `Failed to scroll to element: ${
              err instanceof Error ? err.message : "Unknown error"
            }`,
          };
        }
        break;
      }

      case "hover": {
        let x, y;
        if (toolInput.ref) {
          const refResult = await getElementFromRef(tabId, toolInput.ref);
          if (!refResult.success) {
            result = { error: refResult.error };
            break;
          }
          [x, y] = refResult.coordinates;
        } else {
          if (!toolInput.coordinate) {
            throw new Error("Either ref or coordinate parameter is required for hover action");
          }
          [x, y] = toolInput.coordinate;
          const context = screenshotContextManager.getContext(tabId);
          if (context) {
            [x, y] = scaleCoordinates(x, y, context);
          }
        }

        try {
          const secCheck = await securityCheck(tabId, originalUrl, "hover action");
          if (secCheck) {
            result = secCheck;
            break;
          }
          await cdpHelper.dispatchMouseEvent(tabId, {
            type: "mouseMoved",
            x,
            y,
            button: "none",
            buttons: 0,
            modifiers: 0,
          });
          result = toolInput.ref
            ? { output: `Hovered over element ${toolInput.ref}` }
            : {
                output: `Hovered at (${Math.round(toolInput.coordinate[0])}, ${Math.round(toolInput.coordinate[1])})`,
              };
        } catch (err) {
          result = {
            error: `Error hovering: ${
              err instanceof Error ? err.message : "Unknown error"
            }`,
          };
        }
        break;
      }

      default: {
        throw new Error(`Unsupported action: ${toolInput.action}`);
      }
    }

    return result;
  } catch (err) {
    return {
      error: `Failed to execute action: ${
        err instanceof Error ? err.message : "Unknown error"
      }`,
    };
  }
}
