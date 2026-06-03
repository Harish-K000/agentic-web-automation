/**
 * Step Brain — bounded per-step reasoning for the autopilot navigator.
 *
 * For `unknown` / pure-navigation pages, the navigator delegates ONE small move
 * to the legacy per-step LLM agent loop (`runAgentLoop`) with a tight step
 * budget and a constrained task: get to the next page, never fill the
 * application form. This reuses loop.ts's existing guards (malformed-computer,
 * repeated-failure, full-read throttle) rather than reinventing them.
 */
import { runAgentLoop } from "../../agent/loop.js";
import { LOCAL_AGENT_TOOLS } from "../../agent/tools.js";
import { renderState } from "../agent-loop/agent-state.js";
/** Build a context string enriched with MessageManager history + AgentState. */
function enrichContext(base, deps) {
    const parts = [];
    if (deps.agentState) {
        parts.push(`[Session state] ${renderState(deps.agentState)}`);
    }
    if (deps.messageManager) {
        const history = deps.messageManager.getHistory().slice(-6); // last 6 messages only
        if (history.length) {
            parts.push("[Recent steps]\n" + history.map((m) => `${m.role}: ${m.content}`).join("\n"));
        }
    }
    parts.push(base);
    return parts.join("\n\n");
}
const STEP_BRAIN_TASK = "You are navigating toward a job application form. Take the SINGLE next step " +
    "that moves toward the application: click an \"Apply\" / \"Apply Now\" button, " +
    "follow an external apply link, dismiss a cookie/consent banner, or navigate. " +
    "Do NOT fill in application form fields. Do NOT sign in or create an account. " +
    "Only advance to the next page, then stop.";
/**
 * Take one bounded navigation step. `context` carries page hints (URL, title,
 * why the navigator is stuck) so the agent loop has grounding.
 */
export async function takeNavStep(context, deps) {
    const run = deps.runAgentLoopFn ?? runAgentLoop;
    const res = await run({
        task: STEP_BRAIN_TASK,
        context: enrichContext(context, deps),
        executeTool: deps.executeTool,
        model: deps.model,
        maxSteps: deps.maxSteps ?? 6,
        profile: deps.profile,
        signal: deps.signal,
        onPayload: deps.onPayload,
        tools: LOCAL_AGENT_TOOLS,
    });
    return { status: res.status, answer: res.answer, steps: res.steps };
}
const FILL_BRAIN_TASK = "You are completing a job-application page that the deterministic runtime could " +
    "not finish on its own.\n\n" +
    "RULES:\n" +
    "1. Read the page with read_page to see all fields.\n" +
    "2. Fill every required field from the profile data. Use form_input for ALL fields including dropdowns.\n" +
    "3. For 'How Did You Hear About Us' / 'Source' / 'Referral' combobox/dropdown:\n" +
    "   a. Find the input or combobox ref for that field (NOT the error-label ref).\n" +
    "   b. Click the combobox to open it: computer left_click <ref>.\n" +
    "   c. Wait 500ms then read_page to see dropdown options.\n" +
    "   d. Find the 'LinkedIn' option ref and click it: computer left_click <option-ref>.\n" +
    "   e. Do NOT use form_input for comboboxes — use click-open-click-option.\n" +
    "4. For State/Province dropdowns: use form_input with the full state name (e.g. 'New York'). If it's a combobox, open and click the option.\n" +
    "5. For Country dropdowns: use form_input with 'United States of America'.\n" +
    "6. When you see 'error-fieldname' refs in read_page output: these are validation errors. Find the ACTUAL field input (nearby ref, not the error label) and fill it properly.\n" +
    "7. After filling ALL fields (including 'How Did You Hear'), click the primary advance button.\n" +
    "8. If a validation error appears after clicking: read the page to find the unfilled field and fill it, then click advance again.\n" +
    "9. Do NOT navigate away (do NOT use navigate tool) — stay on the current page.\n" +
    "10. MUST NOT click the final 'Submit Application' button — stop instead.\n" +
    "When the page has advanced to the next step, stop.";
/**
 * LLM fill-fallback: hand a stuck application form to the reference-style agent
 * loop so it can read the DOM and complete the page when the deterministic
 * Actor (recipe / orchestrator) could not. Unlike takeNavStep this is allowed to
 * fill fields and click Save/Continue, but still stops before the final Submit.
 *
 * `context` should carry the page URL/title and the deterministic blocker message
 * so the LLM knows exactly what the runtime failed to do.
 */
export async function runFillStep(context, deps) {
    const run = deps.runAgentLoopFn ?? runAgentLoop;
    const res = await run({
        task: FILL_BRAIN_TASK,
        context: enrichContext(context, deps),
        executeTool: deps.executeTool,
        model: deps.model,
        // Filling a full page needs more headroom than a single nav move.
        maxSteps: deps.maxSteps ?? 30,
        profile: deps.profile,
        signal: deps.signal,
        onPayload: deps.onPayload,
        tools: LOCAL_AGENT_TOOLS,
    });
    return { status: res.status, answer: res.answer, steps: res.steps };
}
/**
 * LLM-driven auth step: handles login OR account-creation for any ATS/platform.
 *
 * The deterministic auth handlers (fillCredentials + clickAuthSubmit) are fragile
 * on multi-step flows (Workday: email-first → password next, or email-first →
 * create-account). This hands the auth page directly to the LLM with the actual
 * credentials from the profile so it can read the DOM and drive every step.
 *
 * The LLM is told: complete the sign-in OR create-account flow, stop when past
 * the auth gate (logged in + application page visible). Budget: 16 steps.
 */
export async function runAuthStep(context, deps) {
    const firstName = deps.profile?.personal?.firstName ?? deps.profile?.firstName ?? "";
    const lastName = deps.profile?.personal?.lastName ?? deps.profile?.lastName ?? "";
    const credContext = deps.email && deps.password
        ? `\n\nCredentials to use:\n  First Name: ${firstName}\n  Last Name: ${lastName}\n  Email: ${deps.email}\n  Password: ${deps.password}`
        : "";
    const task = "You are completing the sign-in or account-creation step for a job application.\n\n" +
        "WORKFLOW — follow ALL steps without stopping early:\n" +
        "1. Read the page to see the current state.\n" +
        "2. If a dialog/overlay is open: work INSIDE the dialog (use refs inside it).\n" +
        "3. If you see 'Sign in with email' button: click it to expand the email form.\n" +
        "4. Fill the email field with the email address from the credentials below.\n" +
        "5. If a Continue / Next button appears after filling email: click it.\n" +
        "6. If a password field appears: fill the password and click Sign In / Log In.\n" +
        "7. If sign-in fails (wrong credentials / no account):\n" +
        "   a. Look for a 'Create Account', 'Register', or 'Don't have an account?' link/button.\n" +
        "   b. Click it to open the account creation form.\n" +
        "   c. IMPORTANT: scroll UP to the TOP of the form — name fields may be above the visible area.\n" +
        "   d. Fill ALL visible fields: First Name (from credentials), Last Name, Email, Password, Verify/Confirm Password.\n" +
        "   e. Use form_input for each field. Make sure First Name and Last Name are filled before submitting.\n" +
        "   f. Accept any terms/privacy checkbox.\n" +
        "   g. Click Create Account / Submit.\n" +
        "8. If asked for email verification: stop — the system will handle it.\n" +
        "9. STOP only when you are past the login gate AND on the application page.\n\n" +
        "IMPORTANT: Never stop at an intermediate step. Read the page after each action to check progress." +
        credContext;
    const run = deps.runAgentLoopFn ?? runAgentLoop;
    const res = await run({
        task,
        context,
        executeTool: deps.executeTool,
        model: deps.model,
        maxSteps: deps.maxSteps ?? 28,
        profile: deps.profile,
        signal: deps.signal,
        onPayload: deps.onPayload,
        tools: LOCAL_AGENT_TOOLS,
    });
    return { status: res.status, answer: res.answer, steps: res.steps };
}
