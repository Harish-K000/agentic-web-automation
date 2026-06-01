/**
 * Browser Agent High-Level Tool Handlers
 *
 * Handles browser_run_task / browser_continue / browser_status / browser_stop
 * by forwarding them to the MCP server (which owns the orchestrator) via the
 * relay WebSocket, then awaiting the ui_browser_tool_result response.
 *
 * Message flow:
 *   Extension (sidepanel LLM calls browser_run_task)
 *     → ui_browser_tool { requestId, tool, input, tabId }  (via relay)
 *   MCP server runs orchestrator; orchestrator calls low-level tools via:
 *     → ui_execute_tool { requestId, tool, input }         (server → extension)
 *     ← ui_tool_result  { requestId, result/error }        (extension → server)
 *   MCP server sends final outcome:
 *     ← ui_browser_tool_result { requestId, result/error } (server → extension)
 *   Extension resolves the pending Promise → returns to agent loop.
 *
 * Imports only from relay-client.js to avoid the mcp-bridge ↔ index.js
 * circular dependency.
 */

import { sendRawToRelay } from '../modules/relay-client.js';

// Pending high-level requests awaiting ui_browser_tool_result.
// Map<requestId, { resolve, timeout }>
const pendingRequests = new Map();

const TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Called by service-worker.js when ui_browser_tool_result arrives via relay.
 * Matches by requestId and resolves the pending tool-call Promise.
 */
export function resolveBrowserAgentResult(requestId, message) {
  const pending = pendingRequests.get(requestId);
  if (!pending) return;
  clearTimeout(pending.timeout);
  pendingRequests.delete(requestId);

  if (message.error) {
    pending.resolve({
      success: false,
      error: message.error,
      output: JSON.stringify({ error: message.error, session_id: message.session_id }),
    });
  } else {
    const out = message.result ?? message.output;
    pending.resolve({
      success: true,
      output: typeof out === 'string' ? out : JSON.stringify(out ?? {}),
    });
  }
}

/**
 * Core: send a high-level tool call to the MCP server and return a Promise
 * that resolves when the server replies with ui_browser_tool_result.
 */
function sendAndAwait(tool, input, deps) {
  return new Promise((resolve) => {
    const requestId = crypto.randomUUID();
    // deps.currentTabId is the active tab in the sidepanel session so the
    // orchestrator can target the right Chrome tab for tool execution.
    const tabId = deps?.currentTabId ?? null;

    const timeout = setTimeout(() => {
      pendingRequests.delete(requestId);
      resolve({
        success: false,
        error: `browser-agent tool "${tool}" timed out after 5 minutes`,
        output: JSON.stringify({ error: 'Timeout', tool }),
      });
    }, TIMEOUT_MS);

    pendingRequests.set(requestId, { resolve, timeout });

    const sent = sendRawToRelay({
      type: 'ui_browser_tool',
      requestId,
      tool,
      input: input ?? {},
      tabId,
    });

    if (!sent) {
      clearTimeout(timeout);
      pendingRequests.delete(requestId);
      resolve({
        success: false,
        error: 'MCP server is not connected. Run `npx hanzi-browse` first, then try again.',
        output: JSON.stringify({ error: 'MCP server not connected' }),
      });
    }
  });
}

// ─── Exported handlers ────────────────────────────────────────────

export function handleBrowserRunTask(input, deps) {
  return sendAndAwait('browser_run_task', input, deps);
}

export function handleBrowserContinue(input, deps) {
  return sendAndAwait('browser_continue', input, deps);
}

export function handleBrowserStatus(input, deps) {
  return sendAndAwait('browser_status', input, deps);
}

export function handleBrowserStop(input, deps) {
  return sendAndAwait('browser_stop', input, deps);
}
