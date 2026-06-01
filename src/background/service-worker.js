/**
 * Service Worker - Hanzi Browse
 *
 * Orchestrates browser automation by:
 * 1. Receiving tasks from the sidepanel
 * 2. Calling LLM API with tools
 * 3. Executing tool calls via content scripts
 * 4. Looping until task is complete
 */

import { getDomainSkills } from './modules/domain-skills.js';
import { recordStep, resetRecording, getRecording, getChunks, stepFromToolCall } from './modules/plan-recorder.js';
import { upsertPlanForPage, recordPlanFailure, getPlanByFingerprint, getRelevantPlansForDomain, renderPlanForPrompt } from './modules/learned-plans.js';
import { getLastFingerprintForTab, clearLastFingerprintForTab } from './tool-handlers/read-page-core.js';
import { getRefMetaForTab } from './dom-service/element-resolver.js';
import {
  loadConfig, getConfig, setConfig,
  createAbortController, abortRequest,
  callLLM, callLLMSimple, resetApiCallCounter, getApiCallCount, isClaudeProvider, resolveAgentDefaultConfig
} from './modules/api.js';
import { getMemoryStats } from './modules/memory-manager.js';
import { compactIfNeeded, calculateContextTokens } from './modules/conversation-compaction.js';
import { checkpointKey, getCheckpoint, saveCheckpoint, pruneExpiredCheckpoints, markPageComplete, getCompletedPages } from './modules/checkpoints.js';
import { startOAuthLogin, importCLICredentials, logout, getAuthStatus } from './modules/oauth-manager.js';
import { hasHandler, executeToolHandler } from './tool-handlers/index.js';
import { log, clearLog, saveTaskLogs, initLogging, registerTaskLogging, unregisterTaskLogging } from './managers/logging-manager.js';
import { startSession, resetTaskUsage, recordApiCall, recordTaskCompletion, getTaskUsage } from './managers/usage-tracker.js';
import {
  ensureDebugger,
  detachDebugger,
  sendDebuggerCommand,
  initDebugger,
  isNetworkTrackingEnabled,
  enableNetworkTracking,
  setPopupCallbacks,
  registerDebuggerSession,
  unregisterDebuggerSession,
  getConsoleMessages,
  clearConsoleMessages,
  getNetworkRequests,
  clearNetworkRequests,
  getCapturedCaptchaData,
  clearDebuggerSession,
} from './managers/debugger-manager.js';
import { showAgentIndicators, hideAgentIndicators, hideIndicatorsForToolUse, showIndicatorsAfterToolUse } from './managers/indicator-manager.js';
import { ensureTabGroup, addTabToGroup, validateTabInGroup, isTabManagedByAgent, registerTabCleanupListener, initTabManager } from './managers/tab-manager.js';
import {
  initMcpBridge, sendMcpUpdate, sendMcpComplete, sendMcpError, sendMcpScreenshot, queryMemory, sendEscalation,
  setManagedSession, clearManagedSession, getManagedSessionInfo, sendToMcpRelay, stopManagedTask,
} from './modules/mcp-bridge.js';
import { checkAndIncrementUsage, activateLicense, getLicenseStatus, deactivateLicense } from './managers/license-manager.js';
import { initErrorReporting, captureError } from './modules/error-reporter.js';
initErrorReporting();

// ============================================
// HELPERS
// ============================================

/**
 * Strip screenshots from all but the most recent `keepLast` image-bearing user messages.
 * Handles both direct image blocks and screenshots nested inside tool_result blocks
 * (read_page returns screenshots inside tool_result, not as top-level image blocks).
 * Does not mutate the original array.
 */
function pruneOldScreenshots(messages, keepLast = 2) {
  function hasImage(msg) {
    if (!Array.isArray(msg.content)) return false;
    return msg.content.some(b => {
      if (b.type === 'image') return true;
      if (b.type === 'tool_result' && Array.isArray(b.content)) {
        return b.content.some(inner => inner.type === 'image');
      }
      return false;
    });
  }

  function stripImages(msg) {
    return {
      ...msg,
      content: msg.content.map(b => {
        if (b.type === 'image') return null;
        if (b.type === 'tool_result' && Array.isArray(b.content)) {
          return { ...b, content: b.content.filter(inner => inner.type !== 'image') };
        }
        return b;
      }).filter(Boolean),
    };
  }

  const imageIndices = [];
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].role === 'user' && hasImage(messages[i])) {
      imageIndices.push(i);
    }
  }
  const toStrip = new Set(imageIndices.slice(0, -keepLast));
  if (toStrip.size === 0) return messages;
  return messages.map((msg, i) => toStrip.has(i) ? stripImages(msg) : msg);
}

// ============================================
// CONSTANTS
// ============================================

// Maximum number of concurrent task windows (each task gets its own window)
const MAX_CONCURRENT_TASK_WINDOWS = 5;
const LLM_WATCHDOG_TIMEOUT_MS = 360000; // 6 minutes — allows for local model cold starts

// ============================================
// STATE
// ============================================

// Task debug log - shared with logging manager
let taskDebugLog = [];
initLogging(taskDebugLog);

const uiSessionState = {
  currentTask: null,
  cancelled: false,
  conversationHistory: [], // Persists across tasks in the same chat session
  taskScreenshots: [],
};

// Screenshot storage for computer tool screenshots
const capturedScreenshotsByScope = new Map();

// Screenshot context tracking
// Maps screenshot ID to {viewportWidth, viewportHeight, screenshotWidth, screenshotHeight, devicePixelRatio}
let screenshotContexts = new Map();

// Plan approval state
const pendingPlanResolves = new Map();

// Session metadata (removed - not used)

// ARCHITECTURAL CHANGE: sessionTabGroupId removed from global state
// Tab groups are now managed by the UI/client and passed as parameters
// Multi-session support

// Track tabs opened BY agent actions (popups, new windows from clicks)
// For parallel execution, this is per-session in mcpSessions
const agentOpenedTabs = new Set();

// Track active agent sessions (Set of sessionIds for parallel execution)
// For UI-triggered tasks (non-MCP), we use a special ID: 'ui-task'
const activeSessions = new Set();

// Per-session state for MCP tasks (moved here for early access by popup callbacks)
// Each session has its own chat history, tab, and status
const mcpSessions = new Map(); // sessionId -> { tabId, task, messages, status, tabStack, ... }
const MCP_SESSION_STORAGE_KEY = 'mcp_sessions_v1';

// Legacy compatibility: check if any session is active
const isAnySessionActive = () => activeSessions.size > 0;

function getPlanScopeId(sessionId = null) {
  return sessionId || 'ui-task';
}

function setPendingPlanResolver(scopeId, resolver) {
  pendingPlanResolves.set(getPlanScopeId(scopeId), resolver);
}

function resolvePendingPlan(scopeId, payload) {
  const resolvedScopeId = getPlanScopeId(scopeId);
  const resolver = pendingPlanResolves.get(resolvedScopeId);
  if (!resolver) return false;
  pendingPlanResolves.delete(resolvedScopeId);
  resolver(payload);
  return true;
}

function getScreenshotScopeId(sessionId = null) {
  return sessionId || 'default';
}

function getCapturedScreenshots(sessionId = null) {
  const scopeId = getScreenshotScopeId(sessionId);
  if (!capturedScreenshotsByScope.has(scopeId)) {
    capturedScreenshotsByScope.set(scopeId, new Map());
  }
  return capturedScreenshotsByScope.get(scopeId);
}

function clearCapturedScreenshots(sessionId = null) {
  getCapturedScreenshots(sessionId).clear();
}

function removeCapturedScreenshots(sessionId = null) {
  capturedScreenshotsByScope.delete(getScreenshotScopeId(sessionId));
}

function serializeMcpSession(session) {
  return {
    sessionId: session.sessionId,
    tabId: session.tabId,
    windowId: session.windowId,
    url: session.url,
    task: session.task,
    context: session.context,
    messages: session.messages || [],
    status: session.status === 'running' ? 'stopped' : session.status,
    createdAt: session.createdAt,
    screenshots: [],
    debugLog: [],
    steps: session.steps || [],
    openedTabs: Array.from(session.openedTabs || []),
    tabStack: session.tabStack || [],
    startTime: session.startTime || null,
    endTime: session.endTime || null,
    result: session.result || null,
    modelConfig: session.modelConfig || null,
  };
}

async function persistMcpSessions() {
  const snapshot = Array.from(mcpSessions.values()).map(serializeMcpSession);
  await chrome.storage.local.set({ [MCP_SESSION_STORAGE_KEY]: snapshot });
}

async function restoreMcpSessions() {
  try {
    const data = await chrome.storage.local.get([MCP_SESSION_STORAGE_KEY]);
    const snapshot = Array.isArray(data[MCP_SESSION_STORAGE_KEY]) ? data[MCP_SESSION_STORAGE_KEY] : [];

    for (const stored of snapshot) {
      if (!stored?.sessionId) continue;
      mcpSessions.set(stored.sessionId, {
        sessionId: stored.sessionId,
        tabId: stored.tabId,
        windowId: stored.windowId,
        url: stored.url,
        task: stored.task,
        context: stored.context,
        messages: stored.messages || [],
        status: stored.status === 'running' ? 'stopped' : stored.status,
        cancelled: false,
        createdAt: stored.createdAt || Date.now(),
        screenshots: [],
        debugLog: [],
        steps: stored.steps || [],
        openedTabs: new Set(stored.openedTabs || []),
        tabStack: stored.tabStack || [],
        startTime: stored.startTime || null,
        endTime: stored.endTime || null,
        result: stored.result || null,
        modelConfig: stored.modelConfig || null,
        abortController: new AbortController(),
        runPromise: null,
        cancelReason: null,
      });
    }

    if (snapshot.length > 0) {
      console.log(`[MCP] Restored ${snapshot.length} persisted session(s)`);
    }
  } catch (error) {
    console.warn('[MCP] Failed to restore persisted sessions:', error.message);
  }
}

// Tab tracking for popups/new windows is handled by tabs_context tool.
// Automatic listeners were removed — they caused Chrome fullscreen crashes.

// Tab management delegated to tab-manager.js
// Initialize tab manager with shared state
// NOTE: sessionTabGroupId removed - now passed as parameter from client
registerTabCleanupListener(agentOpenedTabs);
initTabManager({ agentOpenedTabs, isAnySessionActive, log });

// ============================================
// DEBUGGER MANAGEMENT
// Debugger and indicator management delegated to manager modules
initDebugger({ log });

// ============================================
// POPUP TRACKING CALLBACKS
// ============================================
// When a popup opens (e.g., OAuth flow), shift agent attention to it
// When popup closes, return attention to the original tab

setPopupCallbacks({
  onOpened: async (popupTabId, openerTabId) => {
    console.log(`[POPUP] Shifting attention: popup ${popupTabId} opened by ${openerTabId}`);

    // Find which MCP session owns the opener tab
    for (const [sessionId, session] of mcpSessions.entries()) {
      if (session.tabId === openerTabId && session.status === 'running') {
        // Initialize tabStack if needed
        if (!session.tabStack) {
          session.tabStack = [];
        }

        // Push current tab onto stack and shift to popup
        session.tabStack.push(session.tabId);
        session.tabId = popupTabId;
        session.openedTabs.add(popupTabId);
        void persistMcpSessions();

        // Attach debugger to popup so we can interact with it
        await ensureDebugger(popupTabId, sessionId);

        // Show agent indicators on popup
        await showAgentIndicators(popupTabId);

        console.log(`[POPUP] Session ${sessionId} now focused on popup ${popupTabId} (stack: [${session.tabStack.join(', ')}])`);

        // Notify MCP server about the focus shift
        sendMcpUpdate(sessionId, 'running', `[Popup opened] Now interacting with popup window. Will return to original tab when done.`);
        break;
      }
    }
  },

  onClosed: async (popupTabId, openerTabId) => {
    console.log(`[POPUP] Popup ${popupTabId} closed, returning to ${openerTabId}`);

    // Find which MCP session was using this popup
    for (const [sessionId, session] of mcpSessions.entries()) {
      if (session.tabId === popupTabId && session.status === 'running') {
        // Pop from stack to return to previous tab
        if (session.tabStack && session.tabStack.length > 0) {
          const previousTabId = session.tabStack.pop();
          session.tabId = previousTabId;
          void persistMcpSessions();

          // Show agent indicators on previous tab
          await showAgentIndicators(previousTabId);

          console.log(`[POPUP] Session ${sessionId} returned to tab ${previousTabId} (stack: [${session.tabStack.join(', ')}])`);

          // Notify MCP server about the return
          sendMcpUpdate(sessionId, 'running', `[Popup closed] Returned to original tab. Continuing task.`);
        }
        break;
      }
    }
  }
});

// ============================================
// CONTENT SCRIPT COMMUNICATION
// ============================================

async function ensureContentScripts(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'PING' }, { frameId: 0 });
    return true;
  } catch (error) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        files: ['src/content/accessibility-tree.js', 'src/content/content.js'],
      });
      await new Promise(resolve => setTimeout(resolve, 100));
      return true;
    } catch (injectError) {
      console.error('Failed to inject content scripts:', injectError);
      return false;
    }
  }
}

/**
 * Send a message to a tab's content script
 * @param {number} tabId - Tab ID to send message to
 * @param {string} type - Message type
 * @param {Object} [payload] - Message payload
 * @returns {Promise<*>} Response from content script
 */
async function sendToContent(tabId, type, payload = {}) {
  await ensureContentScripts(tabId);
  try {
    return await chrome.tabs.sendMessage(tabId, { type, payload }, { frameId: 0 });
  } catch (e) {
    // Content script may not be ready or tab may have navigated
    console.warn(`[sendToContent] Failed to send ${type} to tab ${tabId}:`, e.message);
    return { success: false, error: e.message };
  }
}

// ============================================
// ERROR MESSAGE ENHANCEMENT
// ============================================

/**
 * Enhance error messages with additional context for the LLM
 * Prevents retry loops on non-retryable errors
 * @param {string} errorMessage - Original error message
 * @returns {string} Enhanced error message with context
 */
function enhanceErrorMessage(errorMessage) {
  if (!errorMessage || typeof errorMessage !== 'string') {
    return errorMessage;
  }

  // Permission denial - prevent infinite retry loops
  if (errorMessage.toLowerCase().includes('permission denied') ||
      errorMessage.toLowerCase().includes('user declined') ||
      errorMessage.toLowerCase().includes('user denied')) {
    return `${errorMessage}\n\nThe user has declined this action. Ask how to proceed instead.`;
  }

  // Restricted pages - explain Chrome's limitations (not obvious to LLM)
  if (errorMessage.includes('chrome://') ||
      errorMessage.includes('Chrome blocks extensions') ||
      errorMessage.includes('about:')) {
    return `${errorMessage}\n\nChrome blocks extensions from system pages.`;
  }

  // find tool failure — guide toward read_page + computer with ref
  if (errorMessage.includes('find element') || errorMessage.includes('Page script returned empty')) {
    return `${errorMessage}\n\nThe find tool could not locate this element. Use read_page to see the page accessibility tree with [ref] numbers, then use computer with action="left_click" and ref="[number]" to click the element.`;
  }

  // computer tool missing ref — explain required params
  if (errorMessage.includes('ref or coordinate parameter is required')) {
    return `${errorMessage}\n\nYou must provide a ref parameter (e.g. ref="[508]") from the read_page output. Use read_page first to get ref numbers, then computer with action="left_click" and ref="[number]".`;
  }

  return errorMessage;
}

// ============================================
// TOOL EXECUTION
// ============================================

/** Check if a tab URL is accessible by content scripts */
function isAccessibleTab(tab) {
  const url = tab.url || '';
  return url && !url.startsWith('chrome://') && !url.startsWith('about:') && !url.startsWith('chrome-extension://');
}

/**
 * Resolve the active tab for a session when the agent didn't specify one.
 * @param {Object|null} mcpSession - MCP session with windowId
 * @param {number|null} sessionTabGroupId - Tab group ID for UI sessions
 * @param {Object} [options]
 * @param {boolean} [options.allowRestricted=false] - If true, return tabs with restricted URLs (for navigate)
 * @returns {number|null} Tab ID or null if unresolvable
 */
async function resolveActiveTab(mcpSession, sessionTabGroupId, { allowRestricted = false } = {}) {
  const tabOk = allowRestricted ? (t) => !!t.id : isAccessibleTab;

  // MCP session with dedicated window — find active tab in that window
  if (mcpSession?.windowId) {
    try {
      const win = await chrome.windows.get(mcpSession.windowId, { populate: true });
      const activeTab = (win.tabs || []).find(t => t.active && tabOk(t));
      if (activeTab) return activeTab.id;
      const firstTab = (win.tabs || []).find(t => tabOk(t));
      if (firstTab) return firstTab.id;
    } catch {
      // Window gone
    }
  }

  // Tab group session — find active tab in the group
  if (sessionTabGroupId !== null) {
    try {
      const groupTabs = await chrome.tabs.query({ groupId: sessionTabGroupId, active: true });
      const accessible = groupTabs.find(t => tabOk(t));
      if (accessible) return accessible.id;
      const allGroupTabs = await chrome.tabs.query({ groupId: sessionTabGroupId });
      const anyAccessible = allGroupTabs.find(t => tabOk(t));
      if (anyAccessible) return anyAccessible.id;
    } catch {
      // Query failed
    }
  }

  // No last-resort fallback — never grab an unrelated user tab
  return null;
}

/**
 * Execute a tool and return its result
 * @param {string} toolName - Name of the tool to execute (e.g., 'computer', 'navigate', 'read_page')
 * @param {Object} toolInput - Tool-specific input parameters
 * @param {number} [toolInput.tabId] - Tab ID to operate on (optional, auto-resolved if missing)
 * @param {string} [toolInput.action] - Action to perform (for computer tool)
 * @param {string} [toolInput.url] - URL to navigate to (for navigate tool)
 * @param {number|null} [sessionTabGroupId] - Current session tab group ID (from client)
 * @param {Object|null} [mcpSession] - MCP session with context for get_info tool
 * @returns {Promise<Object|string>} Tool execution result or error message
 */
async function executeTool(toolName, toolInput, sessionTabGroupId = null, mcpSession = null, options = {}) {
  const sessionId = mcpSession?.sessionId || null;
  const planScopeId = options.planScopeId || getPlanScopeId(sessionId);
  const allowPlanApproval = options.askBeforeActing ?? true;
  const taskLog = (type, message, data = null) => log(type, message, data, { sessionId });
  const sessionCapturedScreenshots = getCapturedScreenshots(sessionId);
  const sessionOpenedTabs = mcpSession?.openedTabs || agentOpenedTabs;
  await taskLog('TOOL', `Executing: ${toolName}`, toolInput);

  // Shallow copy to avoid mutating the LLM response object stored in conversation history
  toolInput = { ...toolInput };

  // Auto-resolve tabId: if the agent didn't provide one, use the active tab in the session's window
  // tabs_close is excluded — it always requires an explicit tabId
  const tabTools = ['computer', 'read_page', 'find', 'form_input', 'get_page_text',
                    'javascript_tool', 'file_upload', 'read_console_messages', 'read_network_requests',
                    'resize_window', 'solve_captcha', 'navigate', 'verify_action',
                    'inspect_ui', 'select_option', 'suggest_reusable_tools'];
  if (!toolInput.tabId && tabTools.includes(toolName)) {
    // navigate can work on restricted tabs (chrome://, about:) since it changes the URL
    const allowRestricted = toolName === 'navigate';
    const resolved = await resolveActiveTab(mcpSession, sessionTabGroupId, { allowRestricted });
    if (resolved) {
      toolInput.tabId = resolved;
    }
  }

  const tabId = toolInput.tabId;

  // Validate tab is in our group (for tools that use tabId)
  // Skip URL validation for navigate tool since it changes the URL anyway
  if (tabId && tabTools.includes(toolName) && toolName !== 'navigate') {
    const validation = await validateTabInGroup(tabId, sessionTabGroupId);
    if (!validation.valid) {
      return validation.error;
    }
  }

  // For navigate tool, only check if tab is managed (not URL restrictions)
  if (toolName === 'navigate' && tabId) {
    if (sessionTabGroupId === null) {
      // No group yet - allow first navigation
    } else {
      const isManaged = await isTabManagedByAgent(tabId, sessionTabGroupId);
      if (!isManaged) {
        return `Tab ${tabId} is not managed by the Agent. Use tabs_context to see available tabs.`;
      }
    }
  }

  // Use extracted handler if available
  if (hasHandler(toolName)) {
    const deps = {
      sendDebuggerCommand,
      ensureDebugger: (tabId) => ensureDebugger(tabId, sessionId),
      log: taskLog,
      sendToContent,
      hideIndicatorsForToolUse,
      showIndicatorsAfterToolUse,
      capturedScreenshots: sessionCapturedScreenshots,
      screenshotContexts,
      taskScreenshots: uiSessionState.taskScreenshots,
      agentOpenedTabs: sessionOpenedTabs,
      sessionTabGroupId,
      isAnySessionActive,
      addTabToGroup,
      ensureContentScripts,
      getConfig,
      // MCP tasks use their own session-level model config so automation can have
      // a different default from the sidepanel.
      callLLMSimple: mcpSession
        ? async (promptOrOptions, maxTokensArg) => {
            if (typeof promptOrOptions === 'object' && promptOrOptions.messages) {
              return callLLMSimple({ ...promptOrOptions, configOverride: mcpSession.modelConfig }, maxTokensArg);
            }
            const result = await callLLMSimple({
              messages: [{ role: 'user', content: promptOrOptions }],
              maxTokens: maxTokensArg || 800,
              configOverride: mcpSession.modelConfig
            });
            return result.content?.find(b => b.type === 'text')?.text || '';
          }
        : callLLMSimple,
      getConsoleMessages: () => getConsoleMessages(sessionId),
      clearConsoleMessages: () => clearConsoleMessages(sessionId),
      getNetworkRequests: () => getNetworkRequests(sessionId),
      clearNetworkRequests: () => clearNetworkRequests(sessionId),
      isNetworkTrackingEnabled,
      enableNetworkTracking,
      getCapturedCaptchaData: () => getCapturedCaptchaData(sessionId),
      askBeforeActing: allowPlanApproval,
      setPendingPlanResolve: (resolver) => { setPendingPlanResolver(planScopeId, resolver); },
      mcpSession,  // For get_info tool to access task context
      queryMemory, // For get_info tool to query Mem0 via MCP server
      sendEscalation, // For escalate tool to send escalation via MCP bridge
      sessionId, // For escalate tool to identify the session
      // Phase B — run_script needs to recursively dispatch the inner batched
      // actions. Pass executeTool itself plus the surrounding session context
      // it requires so each inner call hits the same validation path.
      executeTool,
      sessionTabGroupId,
      // Passed to browser_run_task / browser_continue etc. so the server-side
      // orchestrator can target the correct Chrome tab for tool execution.
      currentTabId: tabId || null,
    };
    return await executeToolHandler(toolName, toolInput, deps);
  }

  // All tools have been migrated to handlers - this should never be reached
  return `Error: Unknown tool ${toolName}`;
}

// ============================================
// AGENT LOOP — helpers
// ============================================

/**
 * Build tab context for system-reminder injection.
 * Queries all tabs in the session's window (or falls back to the initial tab).
 * @returns {{ tabInfo: Object, currentTabUrl: string|null }}
 */
async function buildTabContext(initialTabId, mcpSession, taskLog) {
  const tabInfo = { availableTabs: [], initialTabId, domainSkills: [] };
  let currentTabUrl = null;
  try {
    const windowId = mcpSession?.windowId;
    if (windowId) {
      const win = await chrome.windows.get(windowId, { populate: true });
      tabInfo.availableTabs = (win.tabs || [])
        .filter(t => t.url && !t.url.startsWith('chrome://') && !t.url.startsWith('about:'))
        .map(t => ({ tabId: t.id, title: t.title || 'New Tab', url: t.url, active: t.active }));
      const activeTab = (win.tabs || []).find(t => t.active);
      currentTabUrl = activeTab?.url || null;
    }

    if (tabInfo.availableTabs.length === 0) {
      // Sidepanel / tab-group: use the window's active tab so ATS URLs apply after "open in new tab"
      const anchor = await chrome.tabs.get(initialTabId);
      const rawTabs = await chrome.tabs.query({ windowId: anchor.windowId });
      const usable = (rawTabs || [])
        .filter(t => t.url && !t.url.startsWith('chrome://') && !t.url.startsWith('about:'))
        .map(t => ({ tabId: t.id, title: t.title || 'New Tab', url: t.url, active: !!t.active }));
      tabInfo.availableTabs = usable.length > 0 ? usable : [{
        tabId: initialTabId,
        title: anchor.title || 'New Tab',
        url: anchor.url || 'chrome://newtab/',
        active: anchor.active,
      }];
      const activeTab = (rawTabs || []).find(t => t.active);
      currentTabUrl = (activeTab && activeTab.url) ? activeTab.url : anchor.url || null;
    }

    if (currentTabUrl) {
      const skills = getDomainSkills(currentTabUrl, getConfig().userSkills || []);
      if (skills.length > 0) {
        tabInfo.domainSkills = skills.map(s => ({ domain: s.domain, skill: s.skill }));
        if (taskLog) {
          await taskLog('SKILLS', `Loaded ${skills.length} domain skill(s) for ${currentTabUrl}`, { domains: skills.map(s => s.domain) });
        }
      }

      // Phase A — load any learned plan for the LIVE page. Lookup ladder:
      //
      //   (1) Exact-fingerprint match on the current page (primary). If
      //       a read_page has already fired this turn and we got a
      //       fingerprint stashed, prefer that plan. This is what makes
      //       cross-tenant replay free: Medtronic's My-Experience plan
      //       has fingerprint a3f1; Boeing's My-Experience page also
      //       fingerprints to a3f1; same row, same plan.
      //
      //   (2) Domain-soft fallback ONLY when the live URL path looks
      //       application-shaped. This catches task starts where no
      //       read_page has run yet — we offer the user's most recent
      //       plan for this host, with the relevance gate filtering out
      //       listings / dashboards / search pages.
      //
      // Per-task cache: every lookup is cached by (initialTabId, key) so
      // the lookup hits IDB at most once per cache key for the duration
      // of the task. Cleared at task start via resetLearnedPlanCache.
      try {
        const u = new URL(currentTabUrl);
        const host = u.hostname.toLowerCase();
        const fpEntry = getLastFingerprintForTab(initialTabId);
        const liveFp = fpEntry && fpEntry.fingerprint ? fpEntry.fingerprint : '';

        let plan = null;
        let plans = [];
        let lookupSource = '';
        let cacheHit = false;

        // (1) Exact-fingerprint primary path.
        if (liveFp) {
          const fpKey = `fp::${liveFp}`;
          const cachedFp = getCachedLearnedPlan(initialTabId, fpKey);
          if (cachedFp !== undefined) {
            plan = cachedFp;
            cacheHit = true;
          } else {
            plan = await getPlanByFingerprint(liveFp);
            _learnedPlanCacheByTask.set(_cacheKey(initialTabId, fpKey), plan || null);
          }
          if (plan) {
            plans = [plan];
            lookupSource = 'fingerprint';
          }
        }

        // (2) Domain-soft fallback path — only when no exact match AND the
        //     URL path looks application-shaped (no point injecting on the
        //     candidate dashboard).
        if (!plan && isPlanRelevantForPath(u.pathname || '')) {
          const cachedHost = getCachedLearnedPlan(initialTabId, host);
          if (cachedHost !== undefined) {
            plans = Array.isArray(cachedHost) ? cachedHost : (cachedHost ? [cachedHost] : []);
            plan = plans[0] || null;
            cacheHit = true;
          } else {
            plans = await loadAndCacheLearnedPlan(initialTabId, host, {
              pathname: u.pathname || '',
              taskText: extractFirstUserTaskText(mcpSession?.messages || []),
              limit: 5,
            });
            plan = plans[0] || null;
          }
          if (plan) lookupSource = 'domain-soft';
        }

        if (plan) {
          tabInfo.learnedPlan = {
            originDomains: plan.originDomains || (plan.domain ? [plan.domain] : []),
            fingerprint: plan.formFingerprint,
            taskKind: plan.taskKind || '',
            successCount: plan.successCount || 1,
            source: lookupSource,
            planCount: plans.length || 1,
            rendered: (plans.length > 1 && lookupSource === 'domain-soft')
              ? plans.map((p, idx) => `Candidate ${idx + 1}:\n${renderPlanForPrompt(p)}`).join('\n\n')
              : renderPlanForPrompt(plan),
          };
          if (taskLog && !cacheHit) {
            await taskLog('LEARNED_PLAN', `Loaded plan (${lookupSource}) for ${host} (${(plan.plan || []).length} steps, successes=${plan.successCount})`);
          }
        }
      } catch {
        // No plan found, or storage unavailable. Non-fatal.
      }
    }
  } catch {
    // Tab/window not accessible, use defaults
  }
  return { tabInfo, currentTabUrl };
}

/**
 * Format a single tool execution result into the message format expected by the LLM.
 * Handles screenshots (image+text), cancellations, and plain text/object results.
 * @returns {{ toolResult: Object, updatePayload: Object }}
 */
function formatToolResult(toolUse, result, sessionId, mcpSession, steps) {
  const isScreenshot = result && result.base64Image;
  const isError = result?.error || (typeof result === 'string' && result.includes('Error:'));

  if (result && result.base64Image) {
    const mediaType = result.imageFormat === 'jpeg' ? 'image/jpeg' : 'image/png';

    // Save screenshot for logging
    const dataUrl = `data:${mediaType};base64,${result.base64Image}`;
    if (mcpSession) {
      mcpSession.screenshots.push(dataUrl);
    } else {
      uiSessionState.taskScreenshots.push(dataUrl);
    }

    // Store in capturedScreenshots map for view_screenshot tool
    if (result.imageId) {
      getCapturedScreenshots(sessionId).set(result.imageId, dataUrl);
    }

    const textMessage = result.output || (result.imageId ? `Screenshot captured (ID: ${result.imageId})` : 'Screenshot captured');
    return {
      toolResult: {
        type: 'tool_result',
        tool_use_id: toolUse.id,
        content: [
          { type: 'text', text: textMessage },
          { type: 'image', source: { type: 'base64', media_type: mediaType, data: result.base64Image } },
        ],
      },
      updatePayload: { step: steps, status: 'executed', tool: toolUse.name, input: toolUse.input, result: textMessage.substring(0, 100) },
    };
  }

  // Extract output field directly to avoid JSON.stringify escaping overhead (\n → \\n doubles length)
  let content;
  if (typeof result === 'string') {
    content = result.toLowerCase().includes('error') ? enhanceErrorMessage(result) : result;
  } else if (result && typeof result === 'object' && typeof result.output === 'string') {
    content = result.output;
  } else if (result && typeof result === 'object' && typeof result.error === 'string') {
    content = enhanceErrorMessage(result.error);
  } else {
    content = JSON.stringify(result);
  }

  return {
    toolResult: {
      type: 'tool_result',
      tool_use_id: toolUse.id,
      content,
    },
    updatePayload: {
      step: steps,
      status: 'executed',
      tool: toolUse.name,
      input: toolUse.input,
      result: typeof result === 'string' ? result.substring(0, 200) : 'done',
    },
  };
}

/** Shrink tool results for debug log so JSON fits LIMITS.LOG_DATA_CHARS and stays parseable. */
function summarizeToolResultForDebugLog(result) {
  if (result == null) return null;
  if (typeof result === 'string') {
    return result.length > 1200 ? `${result.slice(0, 1200)}… [${result.length} chars]` : result;
  }
  if (typeof result !== 'object') return result;
  const o = { ...result };
  if (typeof o.output === 'string' && o.output.length > 1200) {
    o.output = `${o.output.slice(0, 1200)}… [truncated, ${o.output.length} chars total]`;
  }
  if (typeof o.base64Image === 'string') {
    o.base64Image = `[stripped, ${o.base64Image.length} base64 chars]`;
  }
  return o;
}

function extractFirstUserTaskText(messages) {
  const first = messages[0];
  if (!first || first.role !== 'user') return '';
  const c = first.content;
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  return c
    .filter(b => b.type === 'text' && b.text && !String(b.text).startsWith('<system-reminder>'))
    .map(b => b.text)
    .join('\n');
}

/**
 * Phase A — scan the most recent N tool_result content for explicit success
 * markers that indicate the underlying task actually completed (Workday's
 * "Application Submitted" modal, Greenhouse's "Thank you for applying", etc.).
 * Mirrors the marker list curated in conversation-compaction.js so we keep
 * one source of truth instead of two.
 *
 * @param {Array} messages - the conversation messages array
 * @param {number} lastN - how many tail messages to scan (default 6)
 * @returns {boolean}
 */
const SUCCESS_MARKER_RE = /(application[\s_-]*submitted|congratulations|thank you for applying|your application has been (submitted|received)|application complete|successfully submitted|submission received|you have no more tasks)/i;
function conversationHasSuccessMarker(messages, lastN = 6) {
  if (!Array.isArray(messages) || messages.length === 0) return false;
  const tail = messages.slice(Math.max(0, messages.length - Math.max(1, lastN)));
  for (const msg of tail) {
    if (!msg || !Array.isArray(msg.content)) continue;
    for (const block of msg.content) {
      if (!block) continue;
      // tool_result blocks carry the page-visible text the agent just read.
      // Both string content and structured array-of-text content shapes occur.
      const txt = typeof block.text === 'string' ? block.text
        : typeof block.content === 'string' ? block.content
        : (Array.isArray(block.content) ? block.content.map(c => c?.text || '').join(' ') : '');
      if (txt && SUCCESS_MARKER_RE.test(txt)) return true;
    }
  }
  return false;
}

/**
 * Phase A cache: keyed by `${initialTabId}::${hostname}`. Value is the loaded
 * plan, or `null` if a lookup happened and found nothing (so we don't re-query).
 * Cleared at task start via resetLearnedPlanCache(tabId).
 */
const _learnedPlanCacheByTask = new Map();

function _cacheKey(tabId, host) { return `${tabId}::${host}`; }

function getCachedLearnedPlan(tabId, host) {
  return _learnedPlanCacheByTask.has(_cacheKey(tabId, host))
    ? _learnedPlanCacheByTask.get(_cacheKey(tabId, host))
    : undefined;
}

async function loadAndCacheLearnedPlan(tabId, host, opts = {}) {
  const plans = await getRelevantPlansForDomain(host, opts);
  _learnedPlanCacheByTask.set(_cacheKey(tabId, host), plans);
  return plans;
}

function resetLearnedPlanCache(tabId) {
  for (const k of Array.from(_learnedPlanCacheByTask.keys())) {
    if (k.startsWith(`${tabId}::`)) _learnedPlanCacheByTask.delete(k);
  }
}

/**
 * Decide whether the live URL's path is "application-shaped" enough that
 * showing a prior learned plan is more help than noise. Liberal on the
 * positives (any apply/wizard/onboarding/form keyword) and explicit on the
 * negatives (listings/dashboards) so a single ambiguous path falls through
 * to "no injection" rather than spamming the prompt.
 */
function isPlanRelevantForPath(pathname) {
  if (!pathname) return false;
  if (/(jobs\/recommend|\/recommend|\/search|\/home|\/dashboard|\/feed|\/explore|\/userhome|\/candidatehome)/i.test(pathname)) {
    return false;
  }
  return /(apply|application|onboarding|signup|sign-up|register|wizard|checkout|form|step\d+|interview)/i.test(pathname);
}

/** Job / ATS / JobRight flows need aggressive continuation — cloud models often end_turn after one navigate/click. */
function isLikelyJobApplicationContext(messages, tabUrl) {
  const taskText = extractFirstUserTaskText(messages).toLowerCase();
  const url = (tabUrl || '').toLowerCase();
  if (/myworkday|greenhouse|lever\.|jobs\.lever|ashby|icims|smartrecruiters|workable|jobright|wd\d+\.myworkday|taleo|bamboohr|apply\.workday|successfactors|brassring|ultipro/i.test(url)) {
    return true;
  }
  if (/\bcontinue\b|\bjobright\b|job application|fill the form|easy apply|apply with autofill|\bats\b.*apply|start\b.*apply/i.test(taskText)) {
    return true;
  }
  // Sidepanel commands from job-application workflow (often before ATS URL is loaded)
  if (/^(start|continue)\s*$/i.test(taskText.trim())) {
    return true;
  }
  return false;
}

/**
 * Inject pending MCP follow-up messages into the conversation.
 * Returns the updated injection counter.
 */
async function injectMcpMessages(mcpSession, mcpMessagesInjected, messages, initialTabId, steps, onUpdate, taskLog) {
  if (!mcpSession || mcpSession.messages.length <= mcpMessagesInjected) {
    return mcpMessagesInjected;
  }

  const newMessages = mcpSession.messages.slice(mcpMessagesInjected);
  await taskLog('MCP', `Injecting ${newMessages.length} follow-up message(s) from user`);

  // Build fresh tab context
  const { tabInfo: freshTabInfo } = await buildTabContext(initialTabId, mcpSession, null);

  for (const msg of newMessages) {
    if (msg.role === 'user') {
      messages.push({
        role: 'user',
        content: [
          { type: 'text', text: msg.content },
          { type: 'text', text: `<system-reminder>${JSON.stringify(freshTabInfo)}</system-reminder>` },
        ]
      });
      onUpdate({ step: steps, status: 'message', text: `[User follow-up]: ${msg.content}` });
    }
  }

  return mcpSession.messages.length;
}

// ============================================
// AGENT LOOP
// ============================================

/**
 * Main agent loop - coordinates with LLM to execute a task
 * @param {number} initialTabId - Tab ID to start the task in
 * @param {string} task - Natural language task description
 * @param {Function} onUpdate - Callback for status updates (receives {status, message, data})
 * @param {Array<string>} [images] - Array of base64 image data URLs to include in initial message
 * @param {boolean} [askBeforeActing] - Whether to ask user before executing actions
 * @param {Array<Object>} [existingHistory] - Existing conversation history to continue from
 * @param {number|null} [initialTabGroupId] - Optional initial tab group ID from client
 * @returns {Promise<Object>} Task result with {success: boolean, message: string, error?: string}
 */
/**
 * Build a stable loop-detection key for a tool invocation.
 * Returns null for tools/inputs that are expected to repeat (read_page, tabs_context, scrolls).
 * URL is stripped of query string so the key survives session/tracking param churn.
 */
function buildLoopKey(toolName, input, url) {
  const urlPart = (url || '').split('?')[0];
  if (toolName === 'computer') {
    const action = input?.action || '';
    if (action === 'left_click') return `click:${input?.ref || input?.coordinate || ''}@${urlPart}`;
    return null;
  }
  if (toolName === 'form_input') return `form:${input?.ref || ''}=${String(input?.value || '').slice(0, 24)}@${urlPart}`;
  if (toolName === 'navigate') return `nav:${input?.url || ''}`;
  if (toolName === 'file_upload') return `upload:${input?.ref || ''}@${urlPart}`;
  return null;
}

function formFillCacheKeys(tabId, input) {
  const ref = input?.ref != null ? String(input.ref) : '';
  const keys = ref ? [`ref:${ref}`] : [];
  const meta = ref ? getRefMetaForTab(tabId).get(ref) : null;
  if (meta) {
    const stable = [
      meta.automationId,
      meta.id,
      meta.name,
      meta.placeholder,
      meta.label,
      meta.role,
      meta.tag,
    ].map(v => String(v || '').trim().toLowerCase()).filter(Boolean).join('|');
    if (stable) keys.push(`field:${stable}`);
  }
  return keys;
}

/**
 * Detect action loops by counting repeated (tool+input+url) keys in recent assistant turns.
 * Returns { key, count } if any action repeated 4+ times in the last 8 assistant messages, else null.
 */
function detectActionLoop(messages, currentTabUrl) {
  const recentAssistant = messages.filter(m => m.role === 'assistant').slice(-8);
  const counts = new Map();
  for (const m of recentAssistant) {
    if (!Array.isArray(m.content)) continue;
    for (const block of m.content) {
      if (block.type !== 'tool_use') continue;
      const key = buildLoopKey(block.name, block.input, currentTabUrl);
      if (!key) continue;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  for (const [key, count] of counts) {
    if (count >= 4) return { key, count };
  }
  return null;
}

function isLLMTimeoutError(error) {
  const message = String(error?.message || error || '').toLowerCase();
  return message.includes('timed out') || message.includes('timeout');
}

// eslint-disable-next-line complexity, sonarjs/cognitive-complexity
async function runAgentLoop(initialTabId, task, onUpdate, images = [], askBeforeActing = true, existingHistory = [], initialTabGroupId = null, mcpSession = null) {
  const sessionId = mcpSession?.sessionId || null;
  const activeCheckpointKey = checkpointKey(sessionId, initialTabId);
  let _logTurn = 0;
  let _logUrl = null;
  const taskLog = (type, message, data = null) => log(type, message, data, { sessionId, turn: _logTurn, url: _logUrl });
  const clearTaskLog = () => clearLog({ sessionId });
  const isRunCancelled = () => (mcpSession ? !!mcpSession.cancelled : uiSessionState.cancelled);

  // Only clear storage log for fresh tasks, not follow-ups (preserves debug history)
  const isFollowUp = existingHistory.length > 0;
  if (!isFollowUp) {
    await clearTaskLog();
  }
  await taskLog('START', 'Agent loop started', { tabId: initialTabId, task: task.substring(0, 100), isFollowUp });

  // Load config first to ensure userSkills and other settings are available
  await loadConfig();

  // Phase A — fresh recording for this task. Follow-ups keep adding to the
  // existing recording; new tasks start clean so the persisted plan reflects
  // a single coherent flow. The per-task plan-lookup cache is also cleared
  // here so the first buildTabContext call queries IDB exactly once and all
  // subsequent per-turn calls hit the cache.
  if (!isFollowUp) {
    try {
      resetRecording(initialTabId);
      clearLastFingerprintForTab(initialTabId);
      resetLearnedPlanCache(initialTabId);
    } catch { /* never fatal */ }
  }

  // Create or adopt tab group for this session (receives tabGroupId from client)
  // Skip tab grouping for MCP sessions with dedicated windows — chrome.tabs.group()
  // pulls tabs out of their window and into the main window's tab strip
  let sessionTabGroupId = initialTabGroupId;
  const hasDedicatedWindow = mcpSession && mcpSession.windowId;
  if (!hasDedicatedWindow) {
    const newGroupId = await ensureTabGroup(initialTabId, sessionTabGroupId);
    if (newGroupId !== sessionTabGroupId) {
      // Group was created or changed - notify client
      sessionTabGroupId = newGroupId;
      chrome.runtime.sendMessage({
        type: 'SESSION_GROUP_UPDATE',
        tabGroupId: sessionTabGroupId
      }).catch(() => {});
    }
  }

  // Get tab info for system-reminder (URL refreshed each loop turn for job-flow detection)
  const initialCtx = await buildTabContext(initialTabId, mcpSession, taskLog);
  const { tabInfo } = initialCtx;
  let { currentTabUrl } = initialCtx;
  const priorCheckpoint = !isFollowUp ? await getCheckpoint(activeCheckpointKey) : null;

  // Build new user message with optional images and system-reminders
  const userContent = [];

  // Add images first if present
  if (images && images.length > 0) {
    for (const image of images) {
      const base64Data = image.replace(/^data:image\/\w+;base64,/, '');
      const mediaType = image.match(/^data:(image\/\w+);/)?.[1] || 'image/png';
      userContent.push({ type: 'image', source: { type: 'base64', media_type: mediaType, data: base64Data } });
    }
  }

  // Add task text
  userContent.push({ type: 'text', text: task });

  // Add tab context as system-reminder
  userContent.push({
    type: 'text',
    text: `<system-reminder>${JSON.stringify(tabInfo)}</system-reminder>`,
  });

  if (priorCheckpoint) {
    const completedPagesData = Array.isArray(priorCheckpoint.completedPages) ? priorCheckpoint.completedPages : [];
    const skipBlock = completedPagesData.length > 0
      ? '\n\nALREADY COMPLETED FORM PAGES (DO NOT re-fill these — skip them by clicking Save & Continue):\n' +
        completedPagesData.map(p => `  ✓ fingerprint=${p.fingerprint} url=${p.url || '?'} label="${p.pageLabel || '?'}"`).join('\n')
      : '';
    userContent.push({
      type: 'text',
      text: `<checkpoint>
Recovered a recent checkpoint for this session. Use it as a resume hint, not as proof that the current page is identical.
- Last checkpoint URL: ${priorCheckpoint.url || '(unknown)'}
- Last checkpoint turn: ${priorCheckpoint.turn || 0}
- Last form fingerprint: ${priorCheckpoint.fingerprint || '(none)'}
- Original task: ${priorCheckpoint.task || task}${skipBlock}

First inspect the live tab. If it is still on or near the checkpoint URL, continue from there instead of restarting the application from the beginning.
</checkpoint>`,
    });
  }

  // Phase A — inject the learned plan as a separate, prominent block AFTER
  // the tab context. Kept out of the JSON blob so the LLM treats it as
  // first-class guidance rather than tab metadata. The "guidance, not script"
  // framing in the body is load-bearing: it tells the model to fall back to
  // exploration when a step's label doesn't match the live DOM. The plan
  // is PAGE-SCOPED (one row per form fingerprint), so the block is small —
  // just the steps for this exact page.
  if (tabInfo.learnedPlan && tabInfo.learnedPlan.rendered) {
    const lp = tabInfo.learnedPlan;
    const matchType = lp.source === 'fingerprint'
      ? 'an EXACT form-structure match'
      : 'a SOFT domain match (the form on this page may differ — be ready to fall back)';
    userContent.push({
      type: 'text',
      text: `<learned-plan>
A previous run produced ${matchType} for this page (${lp.successCount} verified success(es), kind=${lp.taskKind || 'generic'}, candidates=${lp.planCount || 1}). Treat this as memory, not a script:
- WORKED STEPS from verified plans are strong hints. PARTIAL STEPS from unfinished runs are weak hints: verify the live page first, then batch only matching actions in ONE tool turn.
- AVOID REPEATING failed actions listed below. If the same label/ref/action failed before, choose a different path instead of retrying it.
- If multiple candidates are shown, prefer Candidate 1 unless the live labels clearly match another candidate better.
- If a step's label/role does not appear on the live page, SKIP that step and fall back to normal read_page + form_input — do NOT invent refs.
- A step may show "(+N variants)" — multiple selector hints were recorded across tenants; the agent layer picks the live one for you.
- Values marked <profile.*> come from the user profile; <today.date> from today's date; literal values are shown as-is.
- When this page is done and you navigate to the next wizard step, a NEW learned-plan block will appear for that page — do not try to follow these steps once the page advances.

${lp.rendered}
</learned-plan>`,
    });
  }

  // Add MCP task context if provided (for filling forms, making decisions)
  // This context contains information the agent needs to complete the task
  if (mcpSession?.context) {
    userContent.push({
      type: 'text',
      text: `<system-reminder>Task context (use this information when filling forms or making decisions):
${mcpSession.context}</system-reminder>`,
    });
    await taskLog('MCP', 'Task context injected', { contextLength: mcpSession.context.length });
  }

  // Add planning mode reminder if askBeforeActing is enabled AND this is a new conversation
  // IMPORTANT: Only add for Claude models - update_plan is Claude-specific and filtered out for other providers
  if (askBeforeActing && existingHistory.length === 0 && isClaudeProvider()) {
    userContent.push({
      type: 'text',
      text: '<system-reminder>You are in planning mode. Before executing any tools, you must first present a plan to the user using the update_plan tool. The plan should include: domains (list of domains you will visit) and approach (high-level steps you will take).</system-reminder>',
    });
  }

  // Continue from existing history or start fresh
  let messages = [...existingHistory, { role: 'user', content: userContent }];
  let steps = 0;
  const filledFieldsCache = new Map(); // Track ref→value for successful form fills to prevent re-fills
  const uploadedFilesCache = new Set(); // Track filePath of successful uploads — prevents re-uploading the same resume after a compaction (a Workday run uploaded resume.pdf 3x)
  const loopWarnedKeys = new Set(); // Loop-detection: keys we've already warned the agent about
  let sameUrlStreak = 0;            // Consecutive turns on the same URL (no navigation)
  let lastStreakUrl = null;         // URL the streak is counting
  let sameUrlWarnedAt = 0;          // Streak length at which we last warned (avoid spamming)
  let lastCompactedAt = 0;          // Phase C — agent-loop turn at which the last successful compaction fired
  // maxSteps: 0 means unlimited, otherwise use configured value or default to 100
  const configMaxSteps = getConfig().maxSteps;
  const maxSteps = configMaxSteps === 0 ? Infinity : (configMaxSteps || 100);
  let lastCheckpointPageKey = '';
  let pagesSinceCheckpoint = 0;

  // Track injected MCP messages (for mid-execution message injection)
  let mcpMessagesInjected = mcpSession ? mcpSession.messages.length : 0;
  pruneExpiredCheckpoints().catch(() => {});

  // Guard against endless no-tool-progress loops (model asks for info repeatedly
  // instead of using browser tools). Resets to 0 whenever tools are actually used.
  let consecutiveNoToolTurns = 0;

  while (steps < maxSteps) {
    // Check if this run was cancelled
    if (isRunCancelled()) {
      return { success: false, message: 'Task stopped by user', messages, steps };
    }

    // Check for new MCP messages at start of each turn
    mcpMessagesInjected = await injectMcpMessages(mcpSession, mcpMessagesInjected, messages, initialTabId, steps, onUpdate, taskLog);

    steps++;
    onUpdate({ step: steps, status: 'thinking' });

    // Fresh URL after navigations/clicks (job-flow continuation relies on ATS detection)
    const freshCtx = await buildTabContext(initialTabId, mcpSession, null);
    currentTabUrl = freshCtx.currentTabUrl;
    _logTurn = steps;
    _logUrl = currentTabUrl;

    // Same-URL stall detection: many turns on one URL with no navigation usually means the
    // agent is stuck behind an overlay/modal it can't see, or repeatedly clicking a dead
    // element. Track the streak; the warning is injected after tool results below.
    if (currentTabUrl && currentTabUrl === lastStreakUrl) {
      sameUrlStreak++;
    } else {
      sameUrlStreak = 1;
      lastStreakUrl = currentTabUrl;
      sameUrlWarnedAt = 0;
    }

    try {
      const fpEntry = getLastFingerprintForTab(initialTabId);
      let pathKey = currentTabUrl || '';
      try {
        const u = new URL(currentTabUrl || '');
        pathKey = `${u.hostname}${u.pathname}`;
      } catch { /* keep raw URL */ }
      const pageKey = `${pathKey}::${fpEntry?.fingerprint || ''}`;
      if (pageKey && pageKey !== lastCheckpointPageKey) {
        lastCheckpointPageKey = pageKey;
        pagesSinceCheckpoint++;
      }
      if (pagesSinceCheckpoint >= 2) {
        pagesSinceCheckpoint = 0;
        const completedPagesSnap = await getCompletedPages(activeCheckpointKey);
        await saveCheckpoint({
          sessionKey: activeCheckpointKey,
          task,
          tabId: initialTabId,
          url: currentTabUrl,
          fingerprint: fpEntry?.fingerprint || '',
          turn: steps,
          steps,
          messages,
          startedAt: mcpSession?.startTime || uiSessionState.currentTask?.startTime || null,
          completedPages: completedPagesSnap,
        });
        const draftChunks = getChunks(initialTabId).slice(0, -1);
        let draftSaved = 0;
        for (const c of draftChunks) {
          if (c.steps.length < 1) continue;
          await upsertPlanForPage({
            domain: c.domain,
            fingerprint: c.fingerprint,
            steps: c.steps,
            startUrl: c.startUrl,
            modelVersion: getConfig().model || '',
            taskKind: 'application',
            status: 'draft',
          });
          draftSaved++;
        }
        await taskLog('CHECKPOINT', `Saved checkpoint at turn ${steps}`, { url: currentTabUrl, fingerprint: fpEntry?.fingerprint || '' });
        if (draftSaved > 0) {
          await taskLog('LEARNED_PLAN', `Saved ${draftSaved} draft page-plan(s) from unfinished run`);
        }
      }
    } catch {
      // Checkpointing must never interrupt a live automation run.
    }

    // Calculate token count for monitoring
    const currentTokens = calculateContextTokens(messages);
    const memStats = getMemoryStats(messages);
    await taskLog('MEMORY', `Turn ${steps}: ${memStats.totalMessages} messages (${currentTokens.toLocaleString()} tokens)`, {
      atThreshold: currentTokens >= 190000,
      toolUses: memStats.toolUseCount
    });

    // Stream text chunks to UI
    let streamedText = '';
    const onTextChunk = (chunk) => {
      streamedText += chunk;
      onUpdate({ step: steps, status: 'streaming', text: streamedText });
    };

    // For local models with limited context, use rolling window instead of full history.
    // Keep: first user message (task) + progress summary + last assistant/tool pair.
    const cfg = getConfig();
    const isLocalModel = (cfg.apiBaseUrl || '').match(/localhost|127\.0\.0\.1|192\.168\./);
    if (isLocalModel && messages.length > 3) {
      const firstMsg = messages[0];
      const lastTwo = messages.slice(-2);

      const actionLines = [];
      const filledFields = []; // Track successful form fills
      let lastToolCall = null;

      for (let i = 1; i < messages.length - 2; i++) {
        const msg = messages[i];
        if (msg.role === 'assistant' && Array.isArray(msg.content)) {
          const tools = msg.content.filter(b => b.type === 'tool_use');
          for (const t of tools) {
            lastToolCall = t;
            if (t.name !== 'form_input' && t.name !== 'read_page') {
              actionLines.push(`- ${t.name}(${JSON.stringify(t.input).substring(0, 60)})`);
            }
          }
        } else if (msg.role === 'user' && Array.isArray(msg.content)) {
          for (const block of msg.content) {
            if (block.type === 'tool_result' && lastToolCall) {
              const content = typeof block.content === 'string' ? block.content : JSON.stringify(block.content);
              // Track successful form fills
              if (lastToolCall.name === 'form_input' && content.includes('Set text to')) {
                filledFields.push(`ref=${lastToolCall.input?.ref} → "${lastToolCall.input?.value}"`);
              } else if (lastToolCall.name === 'computer' && content.includes('Clicked')) {
                actionLines.push(`- Clicked ${lastToolCall.input?.ref || 'element'}`);
              }
            }
          }
        }
      }

      const parts = [];
      if (filledFields.length > 0) {
        parts.push(`Fields already filled (DO NOT fill these again):\n${filledFields.map(f => `  ✓ ${f}`).join('\n')}`);
      }
      if (actionLines.length > 0) {
        parts.push(`Actions taken:\n${actionLines.join('\n')}`);
      }

      if (parts.length > 0) {
        const progressSummary = {
          role: 'user',
          content: `<progress>\n${parts.join('\n\n')}\n</progress>\nContinue with the task. Skip all fields listed above — they are already filled correctly. Only fill empty fields, then click Next/Submit.`,
        };
        messages = [firstMsg, progressSummary, { role: 'assistant', content: 'Continuing.' }, ...lastTwo];
        await taskLog('MEMORY', `Rolling window: condensed to ${messages.length} messages`);
      }
    } else {
      // Cloud models: prune stale screenshots then compact if needed.
      // Phase C — pass the loop's turn counter and the turn at which we last
      // compacted so the conversation-compaction module can fire proactively
      // every N turns (default 8) once tokens exceed PROACTIVE_THRESHOLD,
      // rather than waiting for the 30K hard ceiling.
      messages = pruneOldScreenshots(messages, 2);
      const compactionLLM = mcpSession
        ? (msgs, onChunk, log, url, signal, opts) =>
            callLLM(msgs, onChunk, log, url, signal, { ...opts, configOverride: mcpSession.modelConfig })
        : callLLM;
      const lengthBefore = messages.length;
      messages = await compactIfNeeded(messages, compactionLLM, taskLog, {
        turn: steps,
        lastCompactedAt,
      });
      // Detect "did compaction actually happen?" by an unmistakable shrink.
      if (messages.length < lengthBefore) {
        lastCompactedAt = steps;
      }
    }

    let response;
    try {
      const callOnce = () => {
        const llmPromise = callLLM(
          messages,
          onTextChunk,
          taskLog,
          currentTabUrl,
          mcpSession?.abortController?.signal,
          mcpSession ? { configOverride: mcpSession.modelConfig } : {}
        );
        const timeoutPromise = new Promise((_, reject) => {
          setTimeout(() => {
            reject(new Error(`LLM watchdog timeout after ${LLM_WATCHDOG_TIMEOUT_MS / 1000} seconds`));
          }, LLM_WATCHDOG_TIMEOUT_MS);
        });
        return Promise.race([llmPromise, timeoutPromise]);
      };

      try {
        response = await callOnce();
      } catch (firstError) {
        if (!isLLMTimeoutError(firstError) || isRunCancelled()) throw firstError;
        await taskLog('API', 'First LLM call timed out before producing a tool call; retrying once with an explicit continue nudge', {
          error: firstError.message,
          url: currentTabUrl,
        });
        messages.push({
          role: 'user',
          content: `<system-reminder>The previous model request timed out before any browser-agent tool completed. Continue by calling browser_status to inspect the current session, browser_continue to resume a blocked session, or browser_run_task to start or retry the task. Do not call low-level browser tools.</system-reminder>`,
        });
        streamedText = '';
        response = await callOnce();
      }

      // Track token usage for cost analysis
      if (response.usage) {
        recordApiCall(response.usage, sessionId);
      }

      // Log AI's complete response including reasoning
      const textBlocks = response.content.filter(b => b.type === 'text');
      const toolUseBlocks = response.content.filter(b => b.type === 'tool_use');

      await taskLog('AI_RESPONSE', `Turn ${steps}: AI reasoning and tool choices`, {
        stopReason: response.stop_reason,
        textContent: textBlocks.map(b => b.text).join('\n'),
        toolCalls: toolUseBlocks.map(t => ({
          name: t.name,
          input: t.input
        }))
      });
    } catch (error) {
      // Handle abort gracefully
      if (error.name === 'AbortError' || isRunCancelled()) {
        return { success: false, message: 'Task stopped by user', messages, steps };
      }
      throw error; // Re-throw other errors
    }
    const assistantMessage = { role: 'assistant', content: response.content };
    if (response._rawGeminiParts) assistantMessage._rawGeminiParts = response._rawGeminiParts;
    messages.push(assistantMessage);

    const toolUses = response.content.filter(b => b.type === 'tool_use');

    // Always send any text content as a message (even if there are also tool uses)
    const textBlock = response.content.find(b => b.type === 'text');
    if (textBlock) {
      onUpdate({ step: steps, status: 'message', text: textBlock.text });
    }

    if (toolUses.length === 0) {
      if (response.stop_reason === 'end_turn') {
        if (isRunCancelled()) {
          return { success: false, message: 'Task stopped by user', messages, steps };
        }
        // Never treat "end_turn + no tools" as success — the run only stops when the user hits Stop
        // or maxSteps is hit (safety ceiling). Models often quit early after one navigate/click.
        if (Number.isFinite(maxSteps) && steps >= maxSteps) {
          await taskLog('MEMORY', `Max steps (${maxSteps}) reached with end_turn and no tools`);
          return {
            success: false,
            message: `Reached max steps (${maxSteps}). Increase max steps in settings, or use Stop and send a follow-up message.`,
            messages,
            steps,
          };
        }

        // Hard guard: if the model emits end_turn with no browser tools on 2
        // consecutive turns it is stuck in a reasoning/asking loop (e.g. asking
        // for profile info after a failed browser_status, or looping after an
        // MCP disconnection). Stop immediately instead of burning more API calls.
        consecutiveNoToolTurns++;
        if (consecutiveNoToolTurns >= 2) {
          const lastText = textBlock ? textBlock.text : '';
          await taskLog('MEMORY', `NO_TOOL_PROGRESS guard: ${consecutiveNoToolTurns} consecutive end_turn with no browser tools — stopping`);
          return {
            success: false,
            blocked: true,
            blockerCode: 'NO_TOOL_PROGRESS',
            message: 'The model did not use browser tools and made no browser progress. Ensure the MCP server is running (npx hanzi-browse) and retry.',
            lastAssistantMessage: lastText,
            messages,
            steps,
          };
        }

        const jobFlow = isLikelyJobApplicationContext(messages, currentTabUrl);
        await taskLog('MEMORY', `end_turn without tools at step ${steps}, auto-continuing (until user stops or max steps)`);

        // Both nudges reference ONLY the four model-facing browser-agent tools.
        // Low-level tools (read_page, computer, form_input, navigate, file_upload,
        // tabs_context) must NOT appear here — they are not part of the model's
        // tool surface.
        const genericNudge = `You ended your turn without calling any browser-agent tools. Continue the task using one of:
- **browser_run_task** — start or continue a browser automation task
- **browser_continue** — provide guidance to a blocked session
- **browser_status** — inspect the state of an existing session
- **browser_stop** — end a session explicitly

Do not ask the user for profile data repeatedly. If required fields are missing from the profile, return a single structured blocker naming the missing fields instead of looping.`;

        const jobNudge = `You ended your turn without using browser-agent tools. This application run continues until the user clicks **Stop** — do not stop on your own.

Progress the job application by calling **browser_run_task** or **browser_continue**. Do not ask the user for personal data (name, email, phone) if a profile is already configured — check the task context. If required profile fields are genuinely absent, return one structured blocker instead of asking repeatedly.`;

        messages.push({ role: 'user', content: jobFlow ? jobNudge : genericNudge });
        continue;
      }
      continue;
    }

    // Tools are being used — reset the no-tool-progress streak.
    consecutiveNoToolTurns = 0;
    const toolResults = [];
    for (const toolUse of toolUses) {
      if (isRunCancelled()) {
        // Add stub results for all remaining tool_uses so the conversation
        // history stays valid (Codex/OpenAI requires every function_call to
        // have a function_call_output)
        for (const tu of toolUses) {
          if (!toolResults.find(r => r.tool_use_id === tu.id)) {
            toolResults.push({ type: 'tool_result', tool_use_id: tu.id, content: 'Task cancelled by user' });
          }
        }
        messages.push({ role: 'user', content: toolResults });
        return { success: false, message: 'Task stopped by user', messages, steps };
      }

      onUpdate({ step: steps, status: 'executing', tool: toolUse.name, input: toolUse.input });

      // Dedup: skip form_input if same ref+value was already successfully filled
      const isWorkdayApplyPage = /myworkdayjobs\.com|myworkday\.com/i.test(currentTabUrl || '');
      if (!isWorkdayApplyPage && toolUse.name === 'form_input' && toolUse.input?.ref && toolUse.input?.value) {
        const cacheKeys = formFillCacheKeys(toolUse.input.tabId || initialTabId, toolUse.input);
        const hitKey = cacheKeys.find(k => filledFieldsCache.get(k) === toolUse.input.value);
        if (hitKey) {
          await taskLog('TOOL', `Skipping duplicate form_input: ${hitKey} already set to "${toolUse.input.value}"`);
          const skipResult = { toolResult: { type: 'tool_result', tool_use_id: toolUse.id, content: `Already filled: ${hitKey} has value "${toolUse.input.value}". Skip this field and move to the next empty field or click Submit.` }, updatePayload: { step: steps, status: 'executed', tool: 'form_input', input: toolUse.input, result: 'skipped (already filled)' } };
          toolResults.push(skipResult.toolResult);
          onUpdate(skipResult.updatePayload);
          continue;
        }
      }

      // Dedup: skip file_upload if this exact file was already uploaded to this input. After a
      // compaction the agent forgets it uploaded the resume and re-uploads it (one Workday run
      // attached resume.pdf 3 times). The ref is stable while the page isn't reloaded, so keying on
      // ref+filePath blocks the re-upload while still allowing a genuinely different slot/file.
      if (toolUse.name === 'file_upload' && toolUse.input?.ref) {
        const rawPath = toolUse.input.filePath || toolUse.input.file_path || '';
        const uploadKey = String(toolUse.input.ref) + '::' + rawPath;
        if (rawPath && uploadedFilesCache.has(uploadKey)) {
          await taskLog('TOOL', `Skipping duplicate file_upload: "${rawPath}" already uploaded to ref=${toolUse.input.ref}`);
          const skipResult = { toolResult: { type: 'tool_result', tool_use_id: toolUse.id, content: `Already uploaded: "${rawPath}" is attached to ref=${toolUse.input.ref}. Do NOT upload it again. Move to the next field or click Submit/Next.` }, updatePayload: { step: steps, status: 'executed', tool: 'file_upload', input: toolUse.input, result: 'skipped (already uploaded)' } };
          toolResults.push(skipResult.toolResult);
          onUpdate(skipResult.updatePayload);
          continue;
        }
      }

      const toolStartTime = Date.now();
      const result = await executeTool(toolUse.name, toolUse.input, sessionTabGroupId, mcpSession, {
        askBeforeActing,
        planScopeId: getPlanScopeId(sessionId),
      });

      // Log structured tool result before cancel handling so logs always show outcomes
      // (stop during read_page previously skipped TOOL_RESULT entirely).
      const isScreenshot = result && result.base64Image;
      const isError = result?.error || (typeof result === 'string' && result.includes('Error:'));
      const safeResult = isScreenshot ? { output: result.output, imageId: result.imageId, imageFormat: result.imageFormat } : result;
      const objectForLog = typeof result === 'object' && !isScreenshot ? result : (isScreenshot ? safeResult : null);

      await taskLog('TOOL_RESULT', `Result from ${toolUse.name}`, {
        tool: toolUse.name, toolUseId: toolUse.id, success: !isError,
        durationMs: Date.now() - toolStartTime,
        resultType: isScreenshot ? 'screenshot' : typeof result,
        screenshot: isScreenshot ? `screenshot_${(mcpSession?.screenshots || uiSessionState.taskScreenshots).length + 1}.jpeg` : null,
        textResult: typeof result === 'string' ? result : null,
        objectResult: summarizeToolResultForDebugLog(objectForLog),
        error: isError ? (typeof result === 'string' ? result : result.error) : null
      });

      // MCP / relay infrastructure failure — never feed back to the LLM for
      // reasoning. Stop immediately with a structured blocker so the caller
      // can surface "start the server and retry" without burning more API calls.
      {
        const errStr = String(result?.error || (typeof result === 'string' ? result : '') || '');
        const outStr = String(typeof result?.output === 'string' ? result.output : '');
        const isMcpDisconnected =
          errStr.includes('MCP server is not connected') ||
          errStr.includes('MCP server not connected') ||
          outStr.includes('MCP server not connected');
        if (isMcpDisconnected) {
          for (const tu of toolUses) {
            if (!toolResults.find(r => r.tool_use_id === tu.id)) {
              toolResults.push({ type: 'tool_result', tool_use_id: tu.id, content: 'Infrastructure stop: MCP server disconnected.' });
            }
          }
          messages.push({ role: 'user', content: toolResults });
          await taskLog('MEMORY', 'MCP_SERVER_NOT_CONNECTED: stopping immediately — start server with npx hanzi-browse and retry');
          return {
            success: false,
            blocked: true,
            blockerCode: 'MCP_SERVER_NOT_CONNECTED',
            message: 'MCP server is not connected. Start the local server with `npx hanzi-browse`, then retry.',
            messages,
            steps,
          };
        }
      }

      if (isRunCancelled()) {
        // Add stub results for remaining unresolved tool_uses
        for (const tu of toolUses) {
          if (!toolResults.find(r => r.tool_use_id === tu.id)) {
            toolResults.push({ type: 'tool_result', tool_use_id: tu.id, content: 'Task cancelled by user' });
          }
        }
        messages.push({ role: 'user', content: toolResults });
        return { success: false, message: 'Task stopped by user', messages, steps };
      }

      // Check for cancellation
      if (result && result.cancelled) {
        for (const tu of toolUses) {
          if (!toolResults.find(r => r.tool_use_id === tu.id)) {
            toolResults.push({ type: 'tool_result', tool_use_id: tu.id, content: result.message || 'Task cancelled' });
          }
        }
        messages.push({ role: 'user', content: toolResults });
        return { success: false, message: result.message, messages, steps };
      }

      // Cache successful form fills to prevent re-fills. Match any positive output prefix —
      // earlier substring check missed 'Set tel to' (phone), 'Set number to', 'Set date to',
      // 'Checkbox checked', 'Radio button selected', and other non-text fields, which is why
      // phone fields got re-typed after the agent scrolled back to the top.
      if (!isWorkdayApplyPage && toolUse.name === 'form_input' && toolUse.input?.ref && toolUse.input?.value && !isError) {
        const resultStr = typeof result === 'object' ? JSON.stringify(result) : String(result);
        if (/(Set [a-z]+ to|Selected|Checkbox (checked|unchecked)|Radio button)/.test(resultStr)) {
          for (const key of formFillCacheKeys(toolUse.input.tabId || initialTabId, toolUse.input)) {
            filledFieldsCache.set(key, toolUse.input.value);
          }
        }
      }

      // Cache successful uploads so a post-compaction re-upload of the same file is skipped.
      if (toolUse.name === 'file_upload' && toolUse.input?.ref && !isError) {
        const rawPath = toolUse.input.filePath || toolUse.input.file_path || '';
        const resultStr = typeof result === 'object' ? JSON.stringify(result) : String(result);
        if (rawPath && /Successfully uploaded/i.test(resultStr)) {
          uploadedFilesCache.add(String(toolUse.input.ref) + '::' + rawPath);
        }
      }

      // Phase A — append a symbolic step to the per-tab plan recording. We record
      // only confirmed-successful tool calls (errors and dedup-skips already
      // `continue`d above before reaching this point). Steps are symbolic
      // (valueKind, not raw refs) so a plan recorded on tenant A replays on B.
      //
      // The recorder is now CHUNKED — passing the live URL + fingerprint lets
      // it split the recording at page boundaries, so a Workday application
      // becomes 6 per-page rows instead of one 60-step trajectory.
      if (isError && !['read_page', 'tabs_context'].includes(toolUse.name)) {
        try {
          const profile = (getConfig().profile) || getConfig().userProfile || null;
          const step = stepFromToolCall(toolUse, profile, getRefMetaForTab(initialTabId));
          const fpEntry = getLastFingerprintForTab(initialTabId);
          let domain = '';
          if (currentTabUrl) {
            try { domain = new URL(currentTabUrl).hostname.toLowerCase(); } catch { /* empty */ }
          }
          if (step && fpEntry?.fingerprint && domain) {
            await recordPlanFailure({
              domain,
              fingerprint: fpEntry.fingerprint,
              step,
              error: typeof result === 'string' ? result : result?.error || JSON.stringify(result || {}),
              startUrl: currentTabUrl,
              taskKind: 'application',
            });
            await taskLog('LEARNED_PLAN', `Saved failed-action hint for ${domain}`, { fingerprint: fpEntry.fingerprint, tool: toolUse.name });
          }
        } catch {
          // Failure memory is best-effort.
        }
      }
      if (!isError) {
        try {
          const profile = (getConfig().profile) || getConfig().userProfile || null;
          const step = stepFromToolCall(toolUse, profile, getRefMetaForTab(initialTabId));
          if (step) {
            const fpEntry = getLastFingerprintForTab(initialTabId);
            recordStep(initialTabId, step, {
              url: currentTabUrl || (fpEntry && fpEntry.url) || '',
              fingerprint: fpEntry && fpEntry.fingerprint ? fpEntry.fingerprint : '',
            });
          }
        } catch {
          // Recording is best-effort — never let it break a live task.
        }
      }

      if (isScreenshot) {
        await taskLog('SCREENSHOT_API', `Sending to API: ${result.base64Image.length} chars, format=${result.imageFormat}`);
      }
      const { toolResult, updatePayload } = formatToolResult(toolUse, result, sessionId, mcpSession, steps);

      // Detect no-op form_input: field already had the target value → rewrite response to force model forward
      if (toolUse.name === 'form_input' && typeof toolResult.content === 'string') {
        const noopMatch = toolResult.content.match(/Set text to "(.+)" \(was: "(.+)"\)/);
        if (noopMatch && noopMatch[1] === noopMatch[2]) {
          toolResult.content = `Field already has value "${noopMatch[1]}". DO NOT fill this field again. Move to the NEXT empty field or click Submit/Next.`;
        }
      }

      // read_page results are returned as-is — the system prompt instructs the agent
      // to analyze the page (DOM text + screenshot) and decide what to do next.

      // Truncate large tool results for local models to avoid context overflow.
      // Budget: 32K context - 2K output - ~8K system/history = ~22K tokens ≈ 50K chars.
      const localCfg = getConfig();
      const isLocal = (localCfg.apiBaseUrl || '').match(/localhost|127\.0\.0\.1|192\.168\./);
      if (isLocal) {
        const maxChars = 50000;
        if (typeof toolResult.content === 'string' && toolResult.content.length > maxChars) {
          toolResult.content = toolResult.content.substring(0, maxChars) + '\n... [truncated]';
        } else if (Array.isArray(toolResult.content)) {
          for (const block of toolResult.content) {
            if (block.type === 'text' && block.text && block.text.length > maxChars) {
              block.text = block.text.substring(0, maxChars) + '\n... [truncated]';
            }
          }
        }
      }

      toolResults.push(toolResult);
      onUpdate(updatePayload);
    }

    // Loop detection: if the agent has been doing the same thing 4+ times, nudge it to change tactics
    const loop = detectActionLoop(messages, currentTabUrl);
    if (loop && !loopWarnedKeys.has(loop.key)) {
      loopWarnedKeys.add(loop.key);
      await taskLog('LOOP_DETECTED', `Action repeated ${loop.count}x: ${loop.key}`);
      toolResults.push({
        type: 'text',
        text: `<system-reminder>Loop detected: the same action has failed ${loop.count} times (${loop.key}). Stop repeating it. Use browser_status to inspect the session. If blocked, call browser_continue with new semantic guidance such as "resolve the active overlay first", "choose a different visible candidate", or "stop and report the blocker". Do not repeat the failing action.</system-reminder>`,
      });
    }

    // Same-URL stall: warn once at 8 turns, again at 14. Most common cause is an unseen modal
    // overlay (e.g. JobRight's "Did you apply?" dialog) blocking the page behind it.
    if (sameUrlStreak >= 8 && sameUrlStreak > sameUrlWarnedAt && (sameUrlStreak === 8 || sameUrlStreak >= 14)) {
      sameUrlWarnedAt = sameUrlStreak;
      await taskLog('LOOP_DETECTED', `Stuck on same URL for ${sameUrlStreak} turns: ${currentTabUrl}`);
      toolResults.push({
        type: 'text',
        text: `<system-reminder>The session has spent ${sameUrlStreak} turns on the same URL without progress. The runtime may be blocked by an overlay, modal, or uncommitted widget. Use browser_status to inspect the blocker, then browser_continue with semantic guidance such as "resolve the active overlay first" or "select the visible modal action". Do not request screenshots or low-level clicks directly.</system-reminder>`,
      });
    }

    messages.push({ role: 'user', content: toolResults });

    // Check for new MCP messages injected during execution
    mcpMessagesInjected = await injectMcpMessages(mcpSession, mcpMessagesInjected, messages, initialTabId, steps, onUpdate, taskLog);
  }

  return { success: false, message: `Reached max steps (${maxSteps})`, messages, steps };
}

// ============================================
// TASK MANAGEMENT
// ============================================

/**
 * Start a new agent task
 * @param {number} tabId - Tab ID to start the task in
 * @param {string} task - Natural language task description
 * @param {boolean} [shouldAskBeforeActing] - Whether to ask user before executing actions
 * @param {Array<string>} [images] - Array of base64 image data URLs to include
 * @param {number|null} [tabGroupId] - Optional tab group ID from client (UI manages this)
 * @returns {Promise<Object>} Task result with {success: boolean, message: string}
 */
/**
 * Start a task in managed mode — sends task to the managed backend via relay.
 * The backend runs the agent loop server-side and sends progress updates back
 * through the relay, which are forwarded to the sidepanel by mcp-bridge.js.
 */
function startManagedTask(task, browserSessionId) {
  const requestId = crypto.randomUUID();

  // Track that we're running a managed task
  uiSessionState.currentTask = { task, managed: true, requestId };

  const sent = sendToMcpRelay({
    type: 'create_task',
    task,
    browserSessionId,
    requestId,
  });

  if (!sent) {
    // Relay not connected
    chrome.runtime.sendMessage({
      type: 'TASK_ERROR',
      error: 'Not connected to managed service. Check your connection.',
    }).catch(() => {});
    uiSessionState.currentTask = null;
  }
}

async function startTask(tabId, task, shouldAskBeforeActing = true, images = [], tabGroupId = null) {
  // Reset state for new task (but preserve conversation history)
  // NOTE: tabGroupId is now passed from client, not stored globally
  agentOpenedTabs.clear();  // Clear tracked tabs from previous session
  activeSessions.add('ui-task');  // Mark UI session as active for popup tracking
  uiSessionState.cancelled = false;
  uiSessionState.taskScreenshots = [];
  taskDebugLog.length = 0; // Clear debug log for new task without breaking shared reference
  resetApiCallCounter(); // Reset API call counter for logging
  resetTaskUsage(); // Reset token usage for this task
  clearDebuggerSession();
  clearCapturedScreenshots();
  resolvePendingPlan('ui-task', { approved: false });
  registerDebuggerSession(tabId);

  // Create new abort controller for this task
  createAbortController();
  const startTime = new Date().toISOString();
  uiSessionState.currentTask = { tabId, task, status: 'running', steps: [], startTime };

  // Show visual indicator on the tab
  await showAgentIndicators(tabId);

  try {
    const result = await runAgentLoop(tabId, task, update => {
      uiSessionState.currentTask.steps.push(update);
      // UI: piggyback the current task's usage on each update so the sidepanel
      // can render a live token/call meter without a separate request channel.
      const usage = getTaskUsage();
      chrome.runtime.sendMessage({ type: 'TASK_UPDATE', update, usage }).catch(() => {});
    }, images, shouldAskBeforeActing, uiSessionState.conversationHistory, tabGroupId);

    // Update conversation history with the full message history from this run
    if (result.messages) {
      uiSessionState.conversationHistory = result.messages;
    }

    await detachDebugger();
    activeSessions.delete('ui-task');  // Mark UI session as inactive
    const userStopped = result.message === 'Task stopped by user';
    // Runs blocked by MCP disconnection or a no-tool-progress loop must not
    // be reported as "completed" — they are infrastructure failures or stuck
    // loops. Only genuine success or an explicit user Stop counts as completed.
    const isInfraBlocked = result.blocked === true;
    uiSessionState.currentTask.status = isInfraBlocked
      ? 'blocked'
      : (result.success || userStopped) ? 'completed' : 'failed';
    uiSessionState.currentTask.result = result;
    uiSessionState.currentTask.endTime = new Date().toISOString();

    // Log API call summary — message must reflect the actual final status so
    // blocked/failed runs are not reported as "TASK COMPLETE" in the logs.
    const totalApiCalls = getApiCallCount();
    const _finalStatus = uiSessionState.currentTask.status;
    const _taskLogLabel =
      _finalStatus === 'completed' ? '📈 TASK COMPLETE' :
      _finalStatus === 'blocked'   ? '🚫 TASK BLOCKED' :
      _finalStatus === 'failed'    ? '❌ TASK FAILED'  :
                                     '⏹ TASK STOPPED';
    await log('TASK', `${_taskLogLabel} - Total API calls: ${totalApiCalls}`, {
      totalApiCalls,
      status: _finalStatus,
      turns: result.steps || 0,
    });

    // Phase A — persist the learned plan when the recording terminated on a
    // genuine success marker (Workday's "Application Submitted" / etc.). We
    // ignore result.success — the agent loop auto-nudges past end_turn on
    // job pages so success is never true in production.
    //
    // Per-page persistence: the recording is chunked into one entry per
    // distinct (url-path, fingerprint) pair, so a Workday application
    // produces ~6 small rows (one per wizard step) instead of one big
    // trajectory. Each chunk upserts via upsertPlanForPage, which MERGES
    // with any existing row for the same fingerprint additively — a new
    // tenant whose form matches just gets added to originDomains[] and
    // contributes any novel selector variants to per-step variants[].
    try {
      if (conversationHasSuccessMarker(result.messages, 8)) {
        const chunks = getChunks(tabId);
        const modelVersion = getConfig().model || '';
        let saved = 0;
        for (const c of chunks) {
          if (c.steps.length < 1) continue;
          await upsertPlanForPage({
            domain: c.domain,
            fingerprint: c.fingerprint,
            steps: c.steps,
            startUrl: c.startUrl,
            modelVersion,
            taskKind: 'application',
          });
          // Mark each page complete so restarts skip it
          await markPageComplete(activeCheckpointKey, {
            fingerprint: c.fingerprint,
            url: c.startUrl || '',
            pageLabel: c.domain || '',
          });
          saved++;
        }
        if (saved > 0) {
          await log('LEARNED_PLAN', `Saved ${saved} page-plan(s) from ${chunks.length} chunk(s)`);
        }
      }
    } catch (e) {
      await log('LEARNED_PLAN', `Save failed: ${e && e.message}`);
    }

    // Get task usage before recording completion
    const taskUsage = getTaskUsage();

    // Save clean task log with usage
    const logData = {
      task,
      status: uiSessionState.currentTask.status,
      startTime,
      endTime: uiSessionState.currentTask.endTime,
      messages: result.messages || [],
      usage: taskUsage,
      error: null,
    };
    await saveTaskLogs(logData, uiSessionState.taskScreenshots);

    // Hide visual indicators
    await hideAgentIndicators(tabId);

    // Record successful task completion for usage stats
    recordTaskCompletion(true);

    chrome.runtime.sendMessage({ type: 'TASK_COMPLETE', result, usage: taskUsage }).catch(() => {});
    return result;
  } catch (error) {
    await detachDebugger();
    activeSessions.delete('ui-task');  // Mark UI session as inactive
    // Hide visual indicators
    await hideAgentIndicators(tabId);

    // Check if this was a user cancellation
    const isCancelled = error.name === 'AbortError' || uiSessionState.cancelled;

    if (!isCancelled) {
      captureError(error, { source: 'ui_agent_loop' });
    }

    uiSessionState.currentTask.status = isCancelled ? 'stopped' : 'error';
    uiSessionState.currentTask.error = error.message;
    uiSessionState.currentTask.endTime = new Date().toISOString();

    // Get task usage before recording completion
    const taskUsage = getTaskUsage();

    // Save log with conversation history (not empty)
    const logData = {
      task,
      status: uiSessionState.currentTask.status,
      startTime,
      endTime: uiSessionState.currentTask.endTime,
      messages: uiSessionState.conversationHistory || [],
      usage: taskUsage,
      error: isCancelled ? 'Stopped by user' : error.message,
    };
    await saveTaskLogs(logData, uiSessionState.taskScreenshots);

    // Record failed task completion for usage stats
    recordTaskCompletion(false);

    chrome.runtime.sendMessage({
      type: isCancelled ? 'TASK_COMPLETE' : 'TASK_ERROR',
      result: isCancelled ? { success: false, message: 'Task stopped by user' } : undefined,
      error: isCancelled ? undefined : error.message,
      usage: taskUsage,
    }).catch(() => {});

    if (!isCancelled) {
      throw error;
    }
  }
}

// ============================================
// MESSAGE HANDLER
// ============================================

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const { type, payload } = message;

  switch (type) {
    case 'START_TASK':
      checkAndIncrementUsage().then(async (usage) => {
        if (!usage.allowed) {
          sendResponse({ success: false, error: usage.message });
          return;
        }
        // Check if extension is in managed mode
        const managedInfo = await getManagedSessionInfo();
        if (managedInfo.isManaged && managedInfo.browserSessionId) {
          // Managed mode: submit task via relay
          startManagedTask(payload.task, managedInfo.browserSessionId);
          sendResponse({ success: true });
        } else {
          // BYOM mode: run local agent loop
          startTask(
            payload.tabId,
            payload.task,
            payload.askBeforeActing !== false,
            payload.images || [],
            payload.tabGroupId || null
          )
            .then(result => sendResponse({ success: true, result }))
            .catch(error => sendResponse({ success: false, error: error.message }));
        }
      });
      return true;

    case 'GET_STATUS':
      sendResponse({ task: uiSessionState.currentTask });
      return false;

    case 'SAVE_CONFIG':
      chrome.storage.local.get(['providerKeys']).then(existing => {
        const providerKeys = payload.providerKeys
          ? { ...(existing.providerKeys || {}), ...payload.providerKeys }
          : existing.providerKeys;
        const normalizedPayload = { ...payload };
        if (providerKeys) {
          normalizedPayload.providerKeys = providerKeys;
        }
        return chrome.storage.local.set(normalizedPayload).then(() => normalizedPayload);
      }).then(normalizedPayload => {
        setConfig(normalizedPayload);
        sendResponse({ success: true });
      });
      return true;

    case 'GET_CONFIG':
      loadConfig().then(cfg => sendResponse(cfg));
      return true;

    case 'GET_LOG':
      chrome.storage.local.get(['agent_log']).then(data => {
        sendResponse({ log: data['agent_log'] || [] });
      });
      return true;

    case 'PLAN_APPROVAL_RESPONSE':
      resolvePendingPlan('ui-task', payload);
      sendResponse({ success: true });
      return false;

    case 'GET_LICENSE_STATUS':
      getLicenseStatus().then(status => sendResponse(status));
      return true;

    case 'ACTIVATE_LICENSE':
      activateLicense(payload.key).then(result => sendResponse(result));
      return true;

    case 'DEACTIVATE_LICENSE':
      deactivateLicense().then(result => sendResponse(result));
      return true;

    case 'MANAGED_SET_SESSION': {
      // Page already called register API — just store the session credentials
      const { session_token, browser_session_id, relay_url } = payload;
      if (session_token) {
        setManagedSession(session_token, browser_session_id, relay_url);
        sendResponse({ success: true });
      } else {
        sendResponse({ success: false, error: 'No session token' });
      }
      return false;
    }

    case 'MANAGED_PAIR': {
      // Exchange a pairing token for a managed session (legacy: used by embed widget)
      // Deduplicate: multiple content scripts can relay the same token
      const { pairing_token, api_url } = payload;
      if (!pairing_token) { sendResponse({ success: false, error: 'No token' }); return false; }
      if (globalThis._pairingInFlight === pairing_token) {
        // Already processing this exact token — wait for the first attempt's result
        sendResponse({ success: false, error: 'Pairing already in progress' });
        return false;
      }
      globalThis._pairingInFlight = pairing_token;
      const baseUrl = api_url || 'http://localhost:3456';
      (async () => {
        try {
          const res = await fetch(`${baseUrl}/v1/browser-sessions/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pairing_token }),
          });
          const data = await res.json();

          if (data.session_token) {
            // Use relay_port from server if provided (handles port fallback)
            const pairUrl = data.relay_port ? (() => {
              const u = new URL(baseUrl);
              u.port = String(data.relay_port);
              return u.origin;
            })() : baseUrl;
            setManagedSession(data.session_token, data.browser_session_id, pairUrl);
            sendResponse({ success: true, browserSessionId: data.browser_session_id });
          } else {
            sendResponse({ success: false, error: data.error || 'Pairing failed' });
          }
        } catch (err) {
          captureError(err, { source: 'managed_pair' });
          sendResponse({ success: false, error: err.message });
        } finally {
          globalThis._pairingInFlight = null;
        }
      })();
      return true;
    }

    case 'MANAGED_DISCONNECT':
      clearManagedSession();
      sendResponse({ success: true });
      return false;

    case 'GET_MANAGED_STATUS':
      getManagedSessionInfo().then(info => sendResponse(info));
      return true; // async

    case 'CLEAR_CONVERSATION':
      // Reset state for new conversation
      uiSessionState.currentTask = null;
      uiSessionState.conversationHistory = [];
      clearCapturedScreenshots();
      uiSessionState.taskScreenshots = [];
      clearDebuggerSession();
      resolvePendingPlan('ui-task', { approved: false });
      clearLog();
      sendResponse({ success: true });
      return false;

    case 'STOP_TASK':
      uiSessionState.cancelled = true;
      // Abort any ongoing API call (sidepanel agent)
      abortRequest();
      // Stop managed tasks (reject further tool executions)
      stopManagedTask();
      // Also resolve any pending plan approval
      resolvePendingPlan('ui-task', { approved: false });
      sendResponse({ success: true });
      return false;

    case 'START_OAUTH_LOGIN':
      startOAuthLogin()
        .then(async tokens => {
          await loadConfig();
          sendResponse({ success: true, tokens });
        })
        .catch(error => {
          captureError(error, { source: 'oauth_login' });
          sendResponse({ success: false, error: error.message });
        });
      return true;

    case 'OAUTH_LOGOUT':
      logout().then(async () => {
        await loadConfig();
        sendResponse({ success: true });
      });
      return true;

    case 'GET_OAUTH_STATUS':
      getAuthStatus().then(status => sendResponse(status));
      return true;

    case 'IMPORT_CLI_CREDENTIALS':
      importCLICredentials()
        .then(async credentials => {
          await loadConfig();
          sendResponse({ success: true, credentials });
        })
        .catch(error => {
          sendResponse({ success: false, error: error.message });
        });
      return true;

    case 'CLEAR_CHAT':
      uiSessionState.conversationHistory = [];
      sendResponse({ success: true });
      return false;

  }
});

// Open status page on first install
chrome.runtime.onInstalled.addListener(async (details) => {

  if (details.reason === 'install') {
    // Check if credentials already exist (e.g. user ran CLI setup first)
    const config = await chrome.storage.local.get(['providerKeys', 'customModels']);
    const hasKeys = Object.values(config.providerKeys || {}).some(k => !!k);
    const hasCustom = (config.customModels || []).length > 0;
    const alreadyConfigured = hasKeys || hasCustom;

    await chrome.storage.local.set({
      onboarding_completed: alreadyConfigured,
      onboarding_version: 2,
    });
    chrome.tabs.create({ url: chrome.runtime.getURL('dist/onboarding.html') });
  }
});

// Open side panel when clicking the extension icon
chrome.action.onClicked.addListener(async (tab) => {
  await chrome.sidePanel.open({ windowId: tab.windowId });
});

// Set side panel behavior
try {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
} catch (e) {
  // sidePanel API may not return a promise in all Chrome versions
}

// ============================================
// MCP BRIDGE INTEGRATION
// ============================================

// mcpSessions is defined at top of file (needed early for popup callbacks)

// Session cleanup interval (clean up idle sessions older than 1 hour)
// IMPORTANT: Only clean up sessions that are NOT currently running.
// Running sessions may execute for a long time — cleaning them mid-execution
// causes data loss and orphaned browser windows.
const MCP_SESSION_TTL_MS = 60 * 60 * 1000; // 1 hour
setInterval(() => {
  const now = Date.now();
  for (const [sessionId, session] of mcpSessions) {
    // Never clean up a running session
    if (session.status === 'running') continue;
    // Use lastActivityAt if available, otherwise fall back to createdAt
    const lastActive = session.lastActivityAt || session.createdAt;
    if (now - lastActive > MCP_SESSION_TTL_MS) {
      console.log(`[MCP] Cleaning up idle session: ${sessionId} (idle since ${new Date(lastActive).toISOString()})`);
      resolvePendingPlan(sessionId, { approved: false });
      unregisterTaskLogging(sessionId);
      unregisterDebuggerSession(sessionId);
      removeCapturedScreenshots(sessionId);
      mcpSessions.delete(sessionId);
      void persistMcpSessions();
    }
  }
}, 5 * 60 * 1000); // Check every 5 minutes

/**
 * Start a task from MCP server
 * @param {string} sessionId - Unique session identifier
 * @param {string} task - Task description
 * @param {string} [url] - Optional starting URL
 * @param {string} [context] - Optional task context (info needed to complete the task)
 */
async function handleMcpStartTask(sessionId, task, url, context, licenseKey) {
  console.log(`[MCP] Starting task: ${sessionId}`, { task, url, hasContext: !!context });

  // Idempotency guard: if this session already exists and is running,
  // ignore the duplicate start (relay queue replay, reconnect race, etc.)
  const existingSession = mcpSessions.get(sessionId);
  if (existingSession && (existingSession.status === 'running' || existingSession.status === 'starting')) {
    console.warn(`[MCP] Ignoring duplicate start for already-active session ${sessionId} (status: ${existingSession.status})`);
    return;
  }

  try {
    await loadConfig();
    const agentModelConfig = resolveAgentDefaultConfig(getConfig());

    // Auto-activate license key if passed from MCP server (env var path)
    if (licenseKey) {
      const existing = await getLicenseStatus();
      if (!existing.isPro) {
        const activation = await activateLicense(licenseKey);
        console.log(`[MCP] License auto-activation: ${activation.message}`);
      }
    }

    // Check license / daily usage limit
    const usage = await checkAndIncrementUsage();
    if (!usage.allowed) {
      sendMcpError(sessionId, usage.message);
      return;
    }
    console.log(`[MCP] Usage: ${usage.message}`);

    // Check concurrent task window limit
    const activeTaskWindows = Array.from(mcpSessions.values())
      .filter(s => s.windowId && s.status === 'running')
      .length;

    if (activeTaskWindows >= MAX_CONCURRENT_TASK_WINDOWS) {
      sendMcpError(sessionId, `Max concurrent tasks (${MAX_CONCURRENT_TASK_WINDOWS}) reached. Wait for a task to complete or stop one.`);
      return;
    }

    // Create a dedicated window for this task (enables true parallel execution)
    let tabId;
    let windowId;

    // Create new window - each task gets isolation
    const startUrl = url || 'about:blank';
    const window = await chrome.windows.create({
      url: startUrl,
      type: 'normal',
      focused: false,  // Don't steal focus from user's current work
      state: 'normal'
    });
    windowId = window.id;
    tabId = window.tabs[0].id;
    console.log(`[MCP] Created task window ${windowId} with tab ${tabId} for session ${sessionId}`);

    // Wait for page to load if URL was provided
    if (url) {
      await new Promise(resolve => setTimeout(resolve, 2000));
    }

    // Create session with per-session state (enables parallel execution)
    mcpSessions.set(sessionId, {
      sessionId,          // Store sessionId for Mem0 lookup
      tabId,
      windowId,           // Track window for cleanup
      url,
      task,
      context,            // Task context for memory/info lookup
      messages: [],       // Per-session chat history
      status: 'running',
      cancelled: false,   // Per-session cancellation flag
      cancelReason: null,
      createdAt: Date.now(),
      lastActivityAt: Date.now(), // Updated on status changes; used by TTL cleanup
      // Per-session state for parallel execution:
      screenshots: [],    // Screenshots collected during this task
      debugLog: [],       // Debug log for this task
      steps: [],          // Task steps
      openedTabs: new Set(), // Tabs opened by this session
      tabStack: [],       // Stack for popup navigation (push when popup opens, pop when closes)
      startTime: new Date().toISOString(),
      abortController: new AbortController(), // Per-session abort controller
      modelConfig: agentModelConfig,
    });

    // Start the task WITHOUT awaiting - enables parallel execution
    // Error handling is done inside startMcpTaskInternal
    // Track the run promise so follow-ups can wait for cleanup before re-starting
    const session = mcpSessions.get(sessionId);
    void persistMcpSessions();
    session.runPromise = startMcpTaskInternal(sessionId, tabId, task).catch(error => {
      console.error(`[MCP] Task execution error:`, error);
      captureError(error, { source: 'mcp_task_execution' });
      sendMcpError(sessionId, error.message);
    });
  } catch (error) {
    console.error(`[MCP] Task start error:`, error);
    captureError(error, { source: 'mcp_task_start' });
    sendMcpError(sessionId, error.message);
  }
}

/**
 * Internal MCP task execution
 */
async function startMcpTaskInternal(sessionId, tabId, task) {
  const session = mcpSessions.get(sessionId);
  if (!session) {
    console.error(`[MCP] Session not found: ${sessionId}`);
    return;
  }

  if (!session.modelConfig) {
    await loadConfig();
    session.modelConfig = resolveAgentDefaultConfig(getConfig());
  }

  const taskLog = (type, message, data = null) => log(type, message, data, { sessionId });

  // Mark this session as active (enables parallel execution tracking)
  activeSessions.add(sessionId);

  // Per-session state is already initialized in handleMcpStartTask
  // Note: We use session.abortController for per-session cancellation (parallel execution)
  registerDebuggerSession(tabId, sessionId);
  clearDebuggerSession(sessionId);
  clearCapturedScreenshots(sessionId);
  resolvePendingPlan(sessionId, { approved: false });

  // Reset per-run session state while preserving conversation history
  session.startTime = new Date().toISOString();
  session.endTime = null;
  session.result = null;
  session.steps.length = 0;
  session.cancelled = false;
  session.cancelReason = null;
  session.debugLog.length = 0;
  session.screenshots = [];
  registerTaskLogging(sessionId, session.debugLog);
  resetTaskUsage(sessionId);
  void persistMcpSessions();

  try {
    await showAgentIndicators(tabId, { sessionId, taskId: session.currentTaskId });
  } catch (indicatorErr) {
    console.warn(`[MCP] showAgentIndicators failed (non-fatal):`, indicatorErr.message);
  }

  await taskLog('MCP', `Starting task: ${sessionId}`, { task, tabId, hasHistory: (session.messages?.length || 0) > 0 });

  try {
    // Use per-session messages instead of global conversationHistory
    const result = await runAgentLoop(tabId, task, update => {
      if (session.cancelled && session.cancelReason === 'stopped') {
        return;
      }

      session.steps.push(update);

      // Log meaningful updates only (skip streaming chunks - they're redundant with AI_RESPONSE)
      if (update.status !== 'streaming' && update.status !== 'message') {
        taskLog('MCP', `Task update: ${update.status}`, {
          sessionId,
          step: session.steps.length,
          tool: update.tool,
          text: update.text?.substring(0, 100)
        });
      }

      // Send update to MCP server with informative step descriptions
      // Debug: log to verify sessionId
      console.log('[SW Debug] Sending MCP update:', { sessionId, status: update.status, tool: update.tool });

      if ((update.status === 'executing' || update.status === 'executed') && update.tool) {
        // Format: "Using read_page" or "Using computer: click at (100, 200)"
        let toolDesc = update.tool;
        if (update.status === 'executing') {
          // Include input details for more context
          if (update.input?.action) {
            toolDesc = `${update.tool}: ${update.input.action}`;
            if (update.input.coordinate) {
              toolDesc += ` at (${update.input.coordinate[0]}, ${update.input.coordinate[1]})`;
            }
          } else if (update.input?.selector) {
            toolDesc = `${update.tool}: ${update.input.selector.substring(0, 40)}`;
          } else if (update.input?.url) {
            toolDesc = `${update.tool}: ${update.input.url.substring(0, 50)}`;
          } else if (update.input?.text) {
            toolDesc = `${update.tool}: "${update.input.text.substring(0, 30)}"`;
          }
          sendMcpUpdate(sessionId, 'running', `[browser_agent:${update.tool}] ${toolDesc}`);
        } else if (update.status === 'executed' && update.result) {
          sendMcpUpdate(sessionId, 'running', `[browser_agent:${update.tool}] Done: ${update.result.substring(0, 80)}`);
        }
      } else if (update.status === 'thinking') {
        sendMcpUpdate(sessionId, 'running', '[browser_agent:thinking]');
      } else if (update.status === 'message') {
        sendMcpUpdate(sessionId, 'running', `[browser_agent:message] ${update.text}`);
      }
    }, [], false, session.messages, null, session);

    // Store messages back in session (per-session history)
    if (result.messages) {
      session.messages = result.messages;
    }
    session.status = result.success ? 'complete' : 'error';
    session.result = result;
    session.endTime = new Date().toISOString();
    session.lastActivityAt = Date.now();
    void persistMcpSessions();
    // Don't delete session - keep it for continuation

    await detachDebugger(tabId);  // Only detach this tab (parallel execution)
    activeSessions.delete(sessionId);  // Mark this session as inactive

    await hideAgentIndicators(tabId);

    // Get task usage before recording completion
    const taskUsage = getTaskUsage(sessionId);

    // Save MCP task logs (use per-session screenshots)
    const logData = {
      task: `[MCP:${sessionId}] ${task}`,
      sessionId,
      status: result.success ? 'completed' : 'failed',
      startTime: session.startTime,
      endTime: session.endTime,
      messages: result.messages || [],
      usage: taskUsage,
      error: null,
    };
    await saveTaskLogs(logData, session.screenshots, { sessionId });

    // Record task completion for usage stats
    recordTaskCompletion(result.success);

    // Send completion to MCP server — but NOT if session was cancelled/superseded
    // (e.g., a follow-up message arrived and is waiting for this loop to finish)
    if (!session.cancelled) {
      sendMcpComplete(sessionId, {
        success: result.success,
        message: result.message,
        steps: session.steps.length
      });
    }

    // Leave task window open so user can review the result

  } catch (error) {
    await detachDebugger(tabId);  // Only detach this tab (parallel execution)
    activeSessions.delete(sessionId);  // Mark this session as inactive
    await hideAgentIndicators(tabId);

    // Update session status but don't delete
    session.status = 'error';

    const isCancelled = error.name === 'AbortError' || session.cancelled;
    const errorMessage = isCancelled ? 'Stopped by user' : error.message;

    if (!isCancelled) {
      captureError(error, { source: 'mcp_agent_loop' });
    }

    if (isCancelled) {
      session.status = 'stopped';
    }
    session.endTime = new Date().toISOString();
    session.lastActivityAt = Date.now();
    void persistMcpSessions();

    // Log error FIRST (before saveTaskLogs) so it appears in the debug log
    await taskLog('ERROR', `[MCP] Task failed: ${errorMessage}`, { sessionId, error: error.stack });
    console.error(`[MCP] startMcpTaskInternal error:`, error);

    // Get task usage before recording completion
    const taskUsage = getTaskUsage(sessionId);

    // Save MCP task error logs (use per-session data)
    const logData = {
      task: `[MCP:${sessionId}] ${task}`,
      sessionId,
      status: isCancelled ? 'stopped' : 'error',
      startTime: session.startTime,
      endTime: session.endTime,
      messages: session.messages || [],
      usage: taskUsage,
      error: errorMessage,
    };
    await saveTaskLogs(logData, session.screenshots, { sessionId });

    // Record failed task for usage stats
    recordTaskCompletion(false);

    // For follow-up supersession, suppress terminal updates from the old run.
    if (session.cancelReason !== 'superseded') {
      if (isCancelled) {
        sendMcpComplete(sessionId, { success: false, message: 'Task stopped by user' });
      } else {
        sendMcpError(sessionId, error.message);
      }
    }

    // Leave task window open so user can review the error state
  }
}

// Per-session locks to prevent concurrent follow-up message handling.
// Without this, two follow-ups arriving simultaneously for a non-running session
// both pass the status check, both await the same runPromise, both reset state,
// and both start new agent loops — causing two concurrent loops on one session.
const sessionFollowUpLocks = new Map(); // sessionId → Promise

/**
 * Send follow-up message to MCP task (works on running, complete, or stopped sessions)
 */
async function handleMcpSendMessage(sessionId, message) {
  // Serialize follow-up handling per session to prevent concurrent re-activation.
  // IMPORTANT: Set the lock BEFORE checking for an existing one. This prevents
  // a TOCTOU race where two calls both find no lock and both proceed.
  let releaseLock;
  const lockPromise = new Promise(resolve => { releaseLock = resolve; });
  const existingLock = sessionFollowUpLocks.get(sessionId);
  sessionFollowUpLocks.set(sessionId, lockPromise); // Atomically claim the lock

  if (existingLock) {
    console.log(`[MCP] Waiting for existing follow-up lock on session ${sessionId}`);
    await existingLock;
  }

  try {
    await _handleMcpSendMessageInner(sessionId, message);
  } finally {
    // Only delete if we're still the current lock holder (another call may have replaced us)
    if (sessionFollowUpLocks.get(sessionId) === lockPromise) {
      sessionFollowUpLocks.delete(sessionId);
    }
    releaseLock();
  }
}

async function _handleMcpSendMessageInner(sessionId, message) {
  console.log(`[MCP] Follow-up message for ${sessionId}:`, message);

  const session = mcpSessions.get(sessionId);
  if (!session) {
    console.warn(`[MCP] Session not found: ${sessionId}`);
    sendMcpError(sessionId, 'Session not found');
    return;
  }

  // If session is complete/stopped/error, re-run the agent with the new message
  if (session.status !== 'running') {
    console.log(`[MCP] Re-activating session ${sessionId} (was: ${session.status})`);

    // CRITICAL: Wait for the previous agent loop to fully finish before starting a new one.
    // Without this, two loops can run concurrently on the same session — the old loop's
    // cleanup (detach debugger, set status='error', send completion) destroys the new loop's state.
    // This race condition is the root cause of follow-up messages failing with multiple tabs.
    session.cancelled = true;  // Signal old loop to exit
    session.cancelReason = 'superseded';
    if (session.abortController) session.abortController.abort();  // Abort in-progress LLM call
    if (session.runPromise) {
      console.log(`[MCP] Waiting for previous run to finish for session ${sessionId}...`);
      await session.runPromise;
      console.log(`[MCP] Previous run finished for session ${sessionId}`);
    }

    // Now safe to reset and start fresh — old loop is fully done
    session.status = 'running';
    session.cancelled = false;
    session.cancelReason = null;
    session.abortController = new AbortController();
    session.lastActivityAt = Date.now();
    void persistMcpSessions();

    // DON'T push to session.messages here — runAgentLoop will add it with
    // proper tab context. Pushing here would create a duplicate message.

    // Validate tab still exists before re-running — tab may have been closed
    // Prefer the ACTIVE tab in the session's window (user may have navigated)
    let tabId = session.tabId;
    try {
      // First try to get the active tab in the session's window
      if (session.windowId) {
        const win = await chrome.windows.get(session.windowId, { populate: true });
        const activeTab = (win.tabs || []).find(t => t.active && t.url && !t.url.startsWith('chrome://'));
        if (activeTab) {
          tabId = activeTab.id;
          session.tabId = tabId;
        }
      }
      await chrome.tabs.get(tabId);
    } catch {
      // Tab is gone — find a valid tab from the session's window
      console.log(`[MCP] Tab ${tabId} no longer exists, recovering...`);
      tabId = await recoverSessionTab(session);
      if (tabId) {
        session.tabId = tabId;
        console.log(`[MCP] Recovered to tab ${tabId}`);
      } else {
        sendMcpError(sessionId, 'Session tab and window are both gone. Start a new session.');
        session.status = 'error';
        return;
      }
    }

    // Re-run the agent with the validated tab — track the promise for future follow-ups
    session.runPromise = startMcpTaskInternal(sessionId, tabId, message).catch(error => {
      console.error(`[MCP] Follow-up execution error:`, error);
      session.status = 'error';
      sendMcpError(sessionId, error.message);
    });
  } else {
    // Session is still running — append to session.messages for mid-execution injection
    session.messages.push({
      role: 'user',
      content: message
    });
    session.lastActivityAt = Date.now(); // Prevent TTL cleanup during active message injection
    void persistMcpSessions();
    sendMcpUpdate(sessionId, 'running', 'Message received, continuing...');
  }
}

/**
 * Recover a valid tab for a session whose original tab was closed.
 * Tries: active tab in session window → any tab in session window → new tab.
 * @returns {number|null} Valid tab ID or null if unrecoverable
 */
async function recoverSessionTab(session) {
  // Try to find a tab in the session's window
  if (session.windowId) {
    try {
      const win = await chrome.windows.get(session.windowId, { populate: true });
      if (win.tabs && win.tabs.length > 0) {
        // Prefer an accessible active tab, then any accessible tab, then any tab
        const activeAccessible = win.tabs.find(t => t.active && isAccessibleTab(t));
        if (activeAccessible) return activeAccessible.id;
        const anyAccessible = win.tabs.find(t => isAccessibleTab(t));
        if (anyAccessible) return anyAccessible.id;
        // Only restricted tabs left — return one anyway so navigate can fix it
        return (win.tabs.find(t => t.active) || win.tabs[0]).id;
      }
    } catch {
      // Window is also gone
      console.log(`[MCP] Window ${session.windowId} also gone`);
    }
  }

  // Window gone — create a new one with the session's URL if available
  try {
    const url = session.url || undefined; // undefined lets Chrome open the default new tab
    const win = await chrome.windows.create({ url, focused: true });
    session.windowId = win.id;
    return win.tabs[0].id;
  } catch (e) {
    console.error(`[MCP] Failed to create recovery window:`, e);
    return null;
  }
}

/**
 * Stop an MCP task
 */
async function handleMcpStopTask(sessionId, remove = false) {
  console.log(`[MCP] Stopping task: ${sessionId}, remove: ${remove}`);

  const session = mcpSessions.get(sessionId);
  if (!session) {
    console.warn(`[MCP] Session not found: ${sessionId}`);
    sendMcpError(sessionId, 'Session not found');
    return;
  }

  session.cancelled = true;  // Per-session cancellation
  session.cancelReason = 'stopped';
  activeSessions.delete(sessionId);  // Remove from active sessions

  // Abort this session's requests using per-session abort controller
  if (session.abortController) {
    session.abortController.abort();
  }

  resolvePendingPlan(sessionId, { approved: false });

  if (remove) {
    // Clean up task window before removing session
    if (session.windowId) {
      try {
        await chrome.windows.remove(session.windowId);
        console.log(`[MCP] Closed task window ${session.windowId} for session ${sessionId}`);
      } catch (e) {
        // Window may have been closed manually by user
        console.log(`[MCP] Window ${session.windowId} already closed`);
      }
    }
    // Delete session completely - chat history gone
    console.log(`[MCP] Removing session: ${sessionId}`);
    unregisterTaskLogging(sessionId);
    unregisterDebuggerSession(sessionId);
    removeCapturedScreenshots(sessionId);
    mcpSessions.delete(sessionId);
    void persistMcpSessions();
  } else {
    // Just pause - preserve chat history for resume
    session.status = 'stopped';
    session.lastActivityAt = Date.now();
    void persistMcpSessions();
  }
}

/**
 * Take screenshot for MCP session
 */
async function handleMcpScreenshot(sessionId) {
  console.log(`[MCP] Screenshot request for session: ${sessionId}`);

  try {
    let tabId;

    if (sessionId && mcpSessions.has(sessionId)) {
      tabId = mcpSessions.get(sessionId).tabId;
    } else {
      // Use current active tab
      const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!activeTab) {
        console.warn('[MCP] No active tab for screenshot');
        return;
      }
      tabId = activeTab.id;
    }

    await ensureDebugger(tabId, sessionId || null);
    const screenshot = await sendDebuggerCommand(tabId, 'Page.captureScreenshot', {
      format: 'jpeg',
      quality: 70
    });

    sendMcpScreenshot(sessionId, screenshot.data);
  } catch (error) {
    console.error('[MCP] Screenshot error:', error);
  }
}

// Initialize MCP bridge with callbacks
initMcpBridge({
  onStartTask: handleMcpStartTask,
  onSendMessage: handleMcpSendMessage,
  onStopTask: handleMcpStopTask,
  onScreenshot: handleMcpScreenshot,
});

void restoreMcpSessions();

// Start usage tracking session
startSession();

console.log('[Hanzi Browse] Service worker loaded');
console.log('[Hanzi Browse] MCP bridge initialized');
