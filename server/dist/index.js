#!/usr/bin/env node
// If invoked as `npx hanzi-browse setup`, delegate to the CLI
if (process.argv[2] === 'setup') {
    const { fileURLToPath } = await import('url');
    const { dirname, join } = await import('path');
    const { execFileSync } = await import('child_process');
    const __dirname = dirname(fileURLToPath(import.meta.url));
    const cliPath = join(__dirname, 'cli.js');
    try {
        execFileSync(process.execPath, [cliPath, ...process.argv.slice(2)], { stdio: 'inherit' });
    }
    catch { /* exit code propagated */ }
    process.exit(0);
}
// If invoked as `npx hanzi-browse telemetry [on|off]`, handle inline
if (process.argv[2] === 'telemetry') {
    const { isTelemetryEnabled, setTelemetryEnabled } = await import('./telemetry.js');
    const sub = process.argv[3];
    if (sub === 'on') {
        setTelemetryEnabled(true);
        console.log('Telemetry enabled. Anonymous usage stats help improve Hanzi.');
    }
    else if (sub === 'off') {
        setTelemetryEnabled(false);
        console.log('Telemetry disabled. No data will be collected.');
    }
    else {
        console.log(`Telemetry is ${isTelemetryEnabled() ? 'enabled' : 'disabled'}.`);
        console.log('Usage: hanzi-browse telemetry [on|off]');
    }
    process.exit(0);
}
import { initTelemetry, trackEvent, captureException, shutdownTelemetry } from "./telemetry.js";
initTelemetry();
trackEvent("mcp_start");
/**
 * Hanzi Browse MCP Server
 *
 * MCP transport + session wrapper for the extension-side browser agent.
 * The Chrome extension owns browser execution; this server forwards tasks,
 * tracks session metadata, and waits for completion events.
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, ListPromptsRequestSchema, GetPromptRequestSchema, } from "@modelcontextprotocol/sdk/types.js";
import { TOOLS, PROMPTS, PROMPT_TEMPLATES } from "./mcp/tools.js";
import { WebSocketClient } from "./ipc/websocket-client.js";
import { randomUUID } from "crypto";
import { exec } from "child_process";
import { describeCredentials } from "./llm/credentials.js";
import { callLLM } from "./llm/client.js";
import { checkAndIncrementUsage, getLicenseStatus } from "./license/manager.js";
import { BrowserAgentRuntime } from "./browser-agent/runtime.js";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
// --- Managed proxy mode ---
// When HANZI_API_KEY is set, tasks are proxied to the managed API instead of
// running locally. This lets users without their own LLM key use Hanzi managed.
const MANAGED_API_KEY = process.env.HANZI_API_KEY;
const MANAGED_API_URL = process.env.HANZI_API_URL || "https://api.hanzilla.co";
const IS_MANAGED_MODE = !!MANAGED_API_KEY;
async function managedApiCall(method, path, body) {
    const res = await fetch(`${MANAGED_API_URL}${path}`, {
        method,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${MANAGED_API_KEY}` },
        body: body ? JSON.stringify(body) : undefined,
    });
    return res.json();
}
async function runManagedTask(task, url, context) {
    // Find a connected browser session
    const sessionsRes = await managedApiCall("GET", "/v1/browser-sessions");
    const connected = sessionsRes?.sessions?.find((s) => s.status === "connected");
    if (!connected) {
        return { status: "error", answer: "No browser connected. Open Chrome with the Hanzi extension and pair it first.", steps: 0 };
    }
    // Create task
    const created = await managedApiCall("POST", "/v1/tasks", {
        task, url, context, browser_session_id: connected.id,
    });
    if (created.error)
        return { status: "error", answer: created.error, steps: 0 };
    // Poll until done (max 5 min)
    const taskId = created.id;
    const deadline = Date.now() + TASK_TIMEOUT_MS;
    while (Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 2000));
        const status = await managedApiCall("GET", `/v1/tasks/${taskId}`);
        if (status.status !== "running") {
            return {
                status: status.status,
                answer: status.answer || "No answer.",
                steps: status.steps || 0,
                error: status.error,
            };
        }
    }
    return { status: "timeout", answer: "Task still running. Check back later.", steps: 0 };
}
const sessions = new Map();
const pendingScreenshots = new Map();
// Max time a task can run before we return (configurable, default 5 minutes)
const TASK_TIMEOUT_MS = parseInt(process.env.HANZI_BROWSE_TIMEOUT_MS || String(5 * 60 * 1000), 10);
const MAX_CONCURRENT = parseInt(process.env.HANZI_BROWSE_MAX_SESSIONS || "5", 10);
const SESSION_TTL_MS = parseInt(process.env.HANZI_BROWSE_SESSION_TTL_MS || String(60 * 60 * 1000), 10);
// WebSocket relay connection
let connection;
const pendingWaiters = [];
/**
 * Wait for a specific message from the extension via WebSocket relay.
 * Returns null on timeout.
 */
function waitForRelayMessage(filter, timeoutMs = 60000) {
    return new Promise((resolve) => {
        const timeout = setTimeout(() => {
            const idx = pendingWaiters.findIndex((w) => w.resolve === resolve);
            if (idx !== -1)
                pendingWaiters.splice(idx, 1);
            resolve(null);
        }, timeoutMs);
        pendingWaiters.push({ filter, resolve, timeout });
    });
}
// ---------------------------------------------------------------------------
// Persistent browser-agent runtime (shared across all MCP and sidepanel calls)
// ---------------------------------------------------------------------------
/**
 * Module-level runtime so browser_continue / browser_status / browser_stop
 * can find the session created by browser_run_task.
 */
const agentRuntime = new BrowserAgentRuntime();
/**
 * Load the applicant profile from profile/profile.json, relative to the
 * project root (two directories above server/dist/index.js at runtime).
 */
function loadProfile() {
    try {
        const __filename = fileURLToPath(import.meta.url);
        const __dirname = dirname(__filename);
        const profilePath = join(__dirname, "..", "..", "profile", "profile.json");
        return JSON.parse(readFileSync(profilePath, "utf-8"));
    }
    catch {
        return {};
    }
}
/**
 * Build a relay-backed ExecuteToolFn.  Every call sends ui_execute_tool to the
 * extension via the relay and waits for ui_tool_result with the matching
 * requestId.  tabId is injected when known (sidepanel path).
 */
function makeRelayExecuteTool(tabId) {
    return async (toolName, toolInput) => {
        const toolRequestId = randomUUID();
        const merged = tabId != null ? { tabId, ...toolInput } : toolInput;
        await send({ type: "ui_execute_tool", requestId: toolRequestId, tool: toolName, input: merged });
        const result = await waitForRelayMessage((msg) => msg.type === "ui_tool_result" && msg.requestId === toolRequestId, 30_000);
        if (!result)
            return { success: false, error: `Tool ${toolName} timed out (30 s)` };
        if (result.error)
            return { success: false, error: result.error };
        return { success: true, output: result.result };
    };
}
/**
 * Ensure a session exists in the persistent runtime.
 * Creates it with the given executeTool bridge if not already present.
 */
function ensureRuntimeSession(sessionId, executeTool) {
    // BrowserAgentRuntime.createSession is idempotent — call only once.
    // We track creation via the sessions Map in index.ts.
    if (!sessions.has(sessionId)) {
        const profile = loadProfile();
        agentRuntime.createSession({ sessionId, executeTool, profile });
    }
}
// --- ui_browser_tool handler (sidepanel → server orchestrator) ---
async function handleUiBrowserTool(message) {
    const { requestId, tool, input, tabId } = message;
    if (!requestId || !tool)
        return;
    console.error(`[UI BrowserTool] ${tool} requestId=${requestId} tabId=${tabId ?? "active"}`);
    try {
        let outcome;
        switch (tool) {
            case "browser_run_task": {
                const sessionId = randomUUID().slice(0, 8);
                const executeTool = makeRelayExecuteTool(tabId);
                ensureRuntimeSession(sessionId, executeTool);
                sessions.set(sessionId, {
                    id: sessionId,
                    task: input?.task ?? "",
                    url: input?.url,
                    context: input?.context,
                    status: "running",
                    steps: [],
                    createdAt: Date.now(),
                    updatedAt: Date.now(),
                });
                const result = await agentRuntime.runTask(sessionId, {
                    task: input?.task ?? "",
                    url: input?.url,
                    context: input?.context,
                });
                const s = sessions.get(sessionId);
                s.status = result.status === "complete" ? "complete" : result.status === "blocked" ? "waiting" : "error";
                s.answer = result.answer;
                s.updatedAt = Date.now();
                outcome = { session_id: sessionId, ...result };
                break;
            }
            case "browser_continue": {
                const sid = input?.session_id;
                if (!sid)
                    throw new Error("browser_continue requires session_id");
                const msg = input?.message;
                if (!msg)
                    throw new Error("browser_continue requires message");
                const result = await agentRuntime.continueTask(sid, msg);
                const s = sessions.get(sid);
                if (s) {
                    s.status = result.status === "complete" ? "complete" : result.status === "blocked" ? "waiting" : "error";
                    s.answer = result.answer;
                    s.updatedAt = Date.now();
                }
                outcome = { session_id: sid, ...result };
                break;
            }
            case "browser_status": {
                const sid = input?.session_id;
                outcome = agentRuntime.status(sid);
                break;
            }
            case "browser_stop": {
                const sid = input?.session_id;
                if (!sid)
                    throw new Error("browser_stop requires session_id");
                agentRuntime.stop(sid, Boolean(input?.remove));
                const s = sessions.get(sid);
                if (s) {
                    s.status = "stopped";
                    s.updatedAt = Date.now();
                }
                if (input?.remove)
                    sessions.delete(sid);
                outcome = { stopped: true, session_id: sid };
                break;
            }
            default:
                throw new Error(`Unknown high-level tool: ${tool}`);
        }
        await send({ type: "ui_browser_tool_result", requestId, result: outcome });
        console.error(`[UI BrowserTool] ${tool} complete`);
    }
    catch (err) {
        const errMsg = err?.message ?? String(err);
        console.error(`[UI BrowserTool] ${tool} error:`, errMsg);
        await send({ type: "ui_browser_tool_result", requestId, error: errMsg });
    }
}
/**
 * Route incoming relay messages to pending waiters.
 */
async function handleMessage(message) {
    if (message?.type === "mcp_get_info") {
        void handleGetInfoRequest(message);
        return;
    }
    if (message?.type === "mcp_escalate") {
        void handleEscalationRequest(message);
        return;
    }
    if (message?.type === "ui_browser_tool") {
        void handleUiBrowserTool(message);
        return;
    }
    updateSessionFromMessage(message);
    // Check pending waiters first
    for (let i = 0; i < pendingWaiters.length; i++) {
        const waiter = pendingWaiters[i];
        if (waiter.filter(message)) {
            clearTimeout(waiter.timeout);
            pendingWaiters.splice(i, 1);
            waiter.resolve(message);
            return;
        }
    }
    // Handle screenshots for pending requests
    const { type, sessionId, ...data } = message;
    if (type === "screenshot" && data.data && sessionId) {
        const pending = pendingScreenshots.get(sessionId);
        if (pending) {
            clearTimeout(pending.timeout);
            pending.resolve(data.data);
            pendingScreenshots.delete(sessionId);
        }
    }
}
async function send(message) {
    await connection.send(message);
}
async function callTextModel(systemText, userText, maxTokens = 700) {
    const response = await callLLM({
        messages: [{ role: "user", content: userText }],
        system: [{ type: "text", text: systemText }],
        tools: [],
        maxTokens,
    });
    const text = response.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("")
        .trim();
    if (!text) {
        throw new Error("LLM returned no text content");
    }
    return text;
}
async function handleGetInfoRequest(message) {
    const { sessionId, query, requestId } = message;
    if (!requestId)
        return;
    const session = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
    const context = session?.context?.trim();
    let responseText;
    if (!context) {
        responseText = `Information not found: no task context was provided for this session.`;
    }
    else {
        try {
            responseText = await callTextModel("Answer the user's query using only the provided task context. If the context does not contain the answer, reply exactly with 'Information not found.' Do not invent facts.", `Task context:\n${context}\n\nQuery:\n${query}`, 500);
        }
        catch (error) {
            responseText = `Information lookup failed: ${error.message}. Raw task context:\n${context}`;
        }
    }
    await send({
        type: "mcp_get_info_response",
        sessionId,
        requestId,
        response: responseText,
    });
}
async function handleEscalationRequest(message) {
    const { sessionId, requestId, problem, whatITried, whatINeed } = message;
    if (!requestId)
        return;
    const session = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
    const taskSummary = session
        ? `Task: ${session.task}\nContext: ${session.context || "(none)"}\nRecent steps:\n${session.steps.slice(-8).join("\n") || "(none)"}`
        : "Task/session state unavailable.";
    let responseText;
    try {
        responseText = await callTextModel("You are a planning assistant helping a browser automation agent recover from a blocker. Give short, concrete next-step guidance. Prefer actions the browser agent can try immediately. If user input is required, say exactly what is missing.", `Session state:\n${taskSummary}\n\nProblem:\n${problem}\n\nWhat I tried:\n${whatITried || "(not provided)"}\n\nWhat I need:\n${whatINeed || "(not provided)"}`, 600);
    }
    catch (error) {
        responseText = `Escalation handling failed: ${error.message}. Try a smaller step, re-read the page, or request the missing information explicitly.`;
    }
    await send({
        type: "mcp_escalate_response",
        sessionId,
        requestId,
        response: responseText,
    });
}
function extractAnswer(result) {
    if (result == null)
        return undefined;
    if (typeof result === "string")
        return result;
    if (typeof result === "object") {
        const maybeMessage = result.message;
        if (typeof maybeMessage === "string")
            return maybeMessage;
        return JSON.stringify(result);
    }
    return String(result);
}
function updateSessionFromMessage(message) {
    const sessionId = message?.sessionId;
    if (!sessionId)
        return;
    const session = sessions.get(sessionId);
    if (!session)
        return;
    session.updatedAt = Date.now();
    switch (message.type) {
        case "task_update":
            session.status = message.status === "running" ? "running" : session.status;
            if (typeof message.step === "string" && message.step.trim()) {
                const lastStep = session.steps[session.steps.length - 1];
                if (lastStep !== message.step) {
                    session.steps.push(message.step);
                }
            }
            break;
        case "task_complete":
            session.status = "complete";
            session.answer = extractAnswer(message.result);
            session.error = undefined;
            break;
        case "task_error":
            session.status = "error";
            session.answer = undefined;
            session.error = typeof message.error === "string" ? message.error : "Task failed";
            break;
    }
}
/**
 * Build a status result by merging the local session metadata with live
 * runtime state from agentRuntime.  The runtime has the authoritative
 * status, blocker, and step count; the local sessions map has task/url/context.
 */
function formatResult(session, runtimeSummary) {
    // Prefer runtime status when available (it reflects current execution state)
    const effectiveStatus = runtimeSummary?.status ?? session.status;
    const effectiveAnswer = runtimeSummary?.lastAnswer ?? session.answer;
    const effectiveSteps = runtimeSummary?.steps;
    const result = {
        session_id: session.id,
        status: effectiveStatus,
        task: session.task,
    };
    if (effectiveAnswer)
        result.answer = effectiveAnswer;
    if (runtimeSummary?.blocker)
        result.blocker = runtimeSummary.blocker;
    if (session.error)
        result.error = session.error;
    if (effectiveSteps != null)
        result.total_steps = effectiveSteps;
    if (session.steps.length > 0 && !effectiveSteps) {
        result.total_steps = session.steps.length;
        result.recent_steps = session.steps.slice(-5);
    }
    return result;
}
function waitForSessionTerminal(sessionId, timeoutMs = TASK_TIMEOUT_MS) {
    return waitForRelayMessage((msg) => msg.sessionId === sessionId &&
        (msg.type === "task_complete" || msg.type === "task_error"), timeoutMs);
}
// --- Helpers ---
const EXTENSION_URL = "https://chromewebstore.google.com/detail/hanzi-browse/iklpkemlmbhemkiojndpbhoakgikpmcd";
function openInBrowser(url) {
    const cmd = process.platform === "win32" ? "start" : process.platform === "darwin" ? "open" : "xdg-open";
    exec(`${cmd} "${url}"`);
}
// --- Extension connectivity check ---
function checkExtensionOnce() {
    return new Promise((resolve) => {
        const requestId = `status-${Date.now()}-${randomUUID().slice(0, 4)}`;
        const timeout = setTimeout(() => {
            connection.offMessage(handler);
            resolve(false);
        }, 2000);
        const handler = (msg) => {
            if (msg.type === "status_response" && msg.requestId === requestId) {
                clearTimeout(timeout);
                connection.offMessage(handler);
                resolve(msg.extensionConnected === true);
            }
        };
        connection.onMessage(handler);
        connection.send({ type: "status_query", requestId }).catch(() => resolve(false));
    });
}
async function isExtensionConnected() {
    // Chrome suspends MV3 service workers after ~30s of inactivity, dropping the
    // WebSocket. The relay pings the extension every 20s to prevent this, but if
    // the connection was already lost, wait for the keepalive alarm to reconnect.
    const MAX_RETRIES = 5;
    const RETRY_DELAY_MS = 3000;
    for (let i = 0; i < MAX_RETRIES; i++) {
        if (await checkExtensionOnce())
            return true;
        if (i === 0) {
            console.error("[MCP] Extension not connected, waiting for service worker to wake up...");
        }
        if (i < MAX_RETRIES - 1) {
            await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
        }
    }
    return false;
}
setInterval(() => {
    const now = Date.now();
    for (const [sessionId, session] of sessions) {
        if (session.status === "running")
            continue;
        if (now - session.updatedAt > SESSION_TTL_MS) {
            sessions.delete(sessionId);
        }
    }
}, 5 * 60 * 1000);
// --- MCP Server ---
const server = new Server({ name: "browser-automation", version: "2.0.0" }, { capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
// --- Prompts ---
server.setRequestHandler(ListPromptsRequestSchema, async () => ({ prompts: PROMPTS }));
server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const template = PROMPT_TEMPLATES[name];
    if (!template) {
        throw new Error(`Unknown prompt: ${name}`);
    }
    return template(args || {});
});
server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    try {
        switch (name) {
            // ── browser_run_task ─────────────────────────────────────────────────────
            case "browser_run_task": {
                const task = args?.task;
                const url = args?.url;
                const ctx = args?.context;
                if (!task?.trim()) {
                    return { content: [{ type: "text", text: "Error: task cannot be empty" }], isError: true };
                }
                // Managed proxy mode — forward to hosted API
                if (IS_MANAGED_MODE) {
                    console.error(`[MCP] Managed mode — proxying task to ${MANAGED_API_URL}`);
                    const result = await runManagedTask(task, url, ctx);
                    return {
                        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                        isError: result.status === "error",
                    };
                }
                // Pre-flight checks
                const usage = await checkAndIncrementUsage();
                if (!usage.allowed)
                    return { content: [{ type: "text", text: usage.message }], isError: true };
                console.error(`[MCP] ${usage.message}`);
                if (!await isExtensionConnected()) {
                    openInBrowser(EXTENSION_URL);
                    return {
                        content: [{ type: "text", text: "Chrome extension is not connected. Opening install page.\n\nIf already installed, make sure Chrome is open with the extension enabled, then try again." }],
                        isError: true,
                    };
                }
                const activeCount = [...sessions.values()].filter((s) => s.status === "running").length;
                if (activeCount >= MAX_CONCURRENT) {
                    return { content: [{ type: "text", text: `Too many parallel tasks (${activeCount}/${MAX_CONCURRENT}). Wait for some to finish first.` }], isError: true };
                }
                const sessionId = randomUUID().slice(0, 8);
                console.error(`[MCP] browser_run_task ${sessionId}: ${task.slice(0, 80)}`);
                // Create session in the persistent runtime (relay-backed executeTool, no tabId for MCP)
                const executeTool = makeRelayExecuteTool();
                agentRuntime.createSession({ sessionId, executeTool, profile: loadProfile() });
                // Register in the index-level sessions map for browser_status to inspect
                sessions.set(sessionId, {
                    id: sessionId,
                    task,
                    url,
                    context: ctx,
                    status: "running",
                    steps: [],
                    createdAt: Date.now(),
                    updatedAt: Date.now(),
                });
                const outcome = await agentRuntime.runTask(sessionId, { task, url, context: ctx });
                const s = sessions.get(sessionId);
                s.status = outcome.status === "complete" ? "complete" : outcome.status === "blocked" ? "waiting" : "error";
                s.answer = outcome.answer;
                s.error = outcome.status === "error" ? outcome.answer : undefined;
                s.updatedAt = Date.now();
                if (outcome.status === "complete") {
                    trackEvent("task_completed", { steps: outcome.steps, duration_ms: 0 });
                }
                else if (outcome.status !== "blocked") {
                    trackEvent("task_failed", { error_category: outcome.status, steps: outcome.steps });
                }
                return {
                    content: [{ type: "text", text: JSON.stringify({ session_id: sessionId, ...outcome }, null, 2) }],
                    isError: outcome.status === "error",
                };
            }
            // ── browser_continue ─────────────────────────────────────────────────────
            case "browser_continue": {
                const sessionId = args?.session_id;
                const message = args?.message;
                if (!sessionId?.trim())
                    return { content: [{ type: "text", text: "Error: session_id is required" }], isError: true };
                if (!message?.trim())
                    return { content: [{ type: "text", text: "Error: message cannot be empty" }], isError: true };
                const existing = sessions.get(sessionId);
                if (!existing)
                    return { content: [{ type: "text", text: `Session not found: ${sessionId}` }], isError: true };
                console.error(`[MCP] browser_continue ${sessionId}: ${message.slice(0, 80)}`);
                // Delegates to the existing runtime session — does NOT create a new run.
                const outcome = await agentRuntime.continueTask(sessionId, message);
                existing.status = outcome.status === "complete" ? "complete" : outcome.status === "blocked" ? "waiting" : "error";
                existing.answer = outcome.answer;
                existing.updatedAt = Date.now();
                return {
                    content: [{ type: "text", text: JSON.stringify({ session_id: sessionId, ...outcome }, null, 2) }],
                    isError: outcome.status === "error",
                };
            }
            // ── browser_status ───────────────────────────────────────────────────────
            case "browser_status": {
                const sessionId = args?.session_id;
                if (sessionId) {
                    const session = sessions.get(sessionId);
                    if (!session)
                        return { content: [{ type: "text", text: `Session not found: ${sessionId}` }], isError: true };
                    // Enrich with live runtime state (blocker, authoritative status/steps)
                    const runtimeReport = agentRuntime.status(sessionId);
                    const runtimeSummary = runtimeReport.sessions[0];
                    return { content: [{ type: "text", text: JSON.stringify(formatResult(session, runtimeSummary), null, 2) }] };
                }
                // All sessions — enrich each with runtime state where available
                const allRuntime = agentRuntime.status();
                const runtimeById = new Map(allRuntime.sessions.map((s) => [s.sessionId, s]));
                const all = [...sessions.values()].map((s) => formatResult(s, runtimeById.get(s.id)));
                return { content: [{ type: "text", text: JSON.stringify(all, null, 2) }] };
            }
            // ── browser_stop ─────────────────────────────────────────────────────────
            case "browser_stop": {
                const sessionId = args?.session_id;
                const session = sessions.get(sessionId);
                if (!session)
                    return { content: [{ type: "text", text: `Session not found: ${sessionId}` }], isError: true };
                agentRuntime.stop(sessionId, Boolean(args?.remove));
                session.status = "stopped";
                if (args?.remove)
                    sessions.delete(sessionId);
                return { content: [{ type: "text", text: `Session ${sessionId} stopped.` }] };
            }
            default:
                return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
        }
    }
    catch (error) {
        captureException(error, { tool: name });
        return { content: [{ type: "text", text: `Error: ${error.message}` }], isError: true };
    }
});
// --- Startup ---
async function main() {
    console.error("[MCP] Starting Hanzi Browse MCP Server v2.0...");
    if (IS_MANAGED_MODE) {
        console.error(`[MCP] Mode: MANAGED (proxying tasks to ${MANAGED_API_URL})`);
        console.error(`[MCP] API key: ${MANAGED_API_KEY.slice(0, 20)}...`);
    }
    else {
        console.error("[MCP] Mode: BYOM (local agent loop)");
        // Startup diagnostics
        const credDesc = describeCredentials();
        console.error(`[MCP] Credentials: ${credDesc}`);
        const licenseStatus = getLicenseStatus();
        console.error(`[MCP] License: ${licenseStatus.message}`);
    }
    connection = new WebSocketClient({
        role: "mcp",
        autoStartRelay: true,
        onDisconnect: () => console.error("[MCP] Relay disconnected, will reconnect"),
    });
    connection.onMessage(handleMessage);
    await connection.connect();
    console.error("[MCP] Connected to relay");
    // Quick extension check at startup (single probe, no retries — don't block startup)
    try {
        if (await checkExtensionOnce()) {
            console.error("[MCP] Extension connected — ready for tasks");
        }
        else {
            console.error("[MCP] Extension not connected — will retry when tasks arrive");
        }
    }
    catch {
        // Non-fatal — don't block startup
    }
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error("[MCP] Server running (browser execution: extension-side)");
}
process.on("beforeExit", async () => {
    await shutdownTelemetry();
});
process.on("SIGTERM", async () => { await shutdownTelemetry(); process.exit(0); });
process.on("SIGINT", async () => { await shutdownTelemetry(); process.exit(0); });
main().catch((error) => {
    captureException(error, { context: "fatal_startup" });
    console.error("[MCP] Fatal:", error);
    process.exit(1);
});
