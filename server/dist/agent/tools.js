/**
 * agent/tools.ts — the tool schemas the LLM sees in the ONE agentic loop.
 *
 * Generic tools: read_state, fill, click, select_option, navigate, scroll, done, stop.
 * Domain tools:  resolve_profile_value (deterministic lookup, no LLM).
 *
 * Every element argument is the stable numeric backendNodeId from the snapshot.
 */
import { ALL_INTENTS } from "../domain/value-resolver.js";
export const AGENT_TOOLS = [
    {
        name: "read_state",
        description: "Return the current page state as an indexed list of form elements and buttons. " +
            "Call this when you need a fresh view after navigation or DOM changes.",
        input_schema: { type: "object", properties: {}, required: [] },
    },
    {
        name: "fill",
        description: "Fill a text input, textarea, or search field by its numeric id.",
        input_schema: {
            type: "object",
            properties: {
                id: { type: "number", description: "Element id from the page state (backendNodeId)" },
                value: { type: "string", description: "The text value to fill" },
            },
            required: ["id", "value"],
        },
    },
    {
        name: "click",
        description: "Click an element (button, link, checkbox, radio). " +
            "The safety policy blocks final-submit buttons automatically.",
        input_schema: {
            type: "object",
            properties: {
                id: { type: "number", description: "Element id from the page state (backendNodeId)" },
            },
            required: ["id"],
        },
    },
    {
        name: "select_option",
        description: "Select an option in a dropdown (<select>) or ARIA listbox/combobox by value or label text.",
        input_schema: {
            type: "object",
            properties: {
                id: { type: "number", description: "Element id of the select/combobox" },
                value: { type: "string", description: "Option value or visible label text to select" },
            },
            required: ["id", "value"],
        },
    },
    {
        name: "navigate",
        description: "Navigate to a URL.",
        input_schema: {
            type: "object",
            properties: {
                url: { type: "string", description: "Absolute URL to navigate to" },
            },
            required: ["url"],
        },
    },
    {
        name: "scroll",
        description: "Scroll an element into view, or scroll the whole page up/down.",
        input_schema: {
            type: "object",
            properties: {
                id: { type: "number", description: "Element id to scroll to (omit to scroll the page)" },
                direction: { type: "string", enum: ["down", "up"], description: "Page scroll direction (default: down)" },
            },
            required: [],
        },
    },
    {
        name: "resolve_profile_value",
        description: "Look up the applicant's profile value for a field intent (e.g. 'firstName', 'email', 'city'). " +
            "Always call this before fill() — never guess values.",
        input_schema: {
            type: "object",
            properties: {
                intent: {
                    type: "string",
                    enum: ALL_INTENTS,
                    description: "The semantic intent of the field",
                },
            },
            required: ["intent"],
        },
    },
    {
        name: "done",
        description: "Signal that the current page is fully filled and the advance button has been clicked. " +
            "The loop takes a fresh snapshot to confirm.",
        input_schema: {
            type: "object",
            properties: {
                reason: { type: "string", description: "Brief completion note" },
            },
            required: [],
        },
    },
    {
        name: "stop",
        description: "Stop the run with a structured reason: sensitive fields, final-submit gates, " +
            "loop-guard trips, missing profile values, CAPTCHA, unexpected states.",
        input_schema: {
            type: "object",
            properties: {
                reason: { type: "string", description: "Human-readable explanation" },
                error_code: {
                    type: "string",
                    enum: [
                        "SENSITIVE_DATA_REQUIRED",
                        "FINAL_SUBMIT_CONFIRMATION_REQUIRED",
                        "USER_INPUT_REQUIRED",
                        "LOOP_GUARD_STOPPED",
                        "EMAIL_CREDENTIALS_REQUIRED",
                        "OVERLAY_BLOCKING",
                        "AUTH_REQUIRED",
                    ],
                },
                field: { type: "string", description: "Field label that triggered the stop (if applicable)" },
            },
            required: ["reason", "error_code"],
        },
    },
];
// ---------------------------------------------------------------------------
// Workday domain tools (deterministic — no LLM inside)
// ---------------------------------------------------------------------------
export const WORKDAY_TOOLS = [
    {
        name: "workday_start_application",
        description: "Navigate to the Workday job's /apply URL and click 'Apply Manually'. " +
            "Call this when you see the 'Start Your Application' modal or are on a Workday job details page.",
        input_schema: {
            type: "object",
            properties: {
                url: { type: "string", description: "Current Workday job URL (will be rewritten to /apply if needed)" },
            },
            required: ["url"],
        },
    },
    {
        name: "workday_fill",
        description: "Fill a Workday text field using React-compatible insertText events. " +
            "Prefer this over fill() for Workday inputs.",
        input_schema: {
            type: "object",
            properties: {
                id: { type: "number", description: "Element backendNodeId from the page state" },
                value: { type: "string", description: "Text to fill" },
            },
            required: ["id", "value"],
        },
    },
    {
        name: "workday_search_prompt",
        description: "For Workday fields that require typing + Enter to trigger a remote search " +
            "(school, company, degree, field of study): type searchText, press Enter, wait for results, " +
            "and click the best match.",
        input_schema: {
            type: "object",
            properties: {
                id: { type: "number", description: "Element backendNodeId of the search input" },
                search_text: { type: "string", description: "Short query to type (3–12 chars)" },
                target_value: { type: "string", description: "Full target value to match in results" },
            },
            required: ["id", "search_text", "target_value"],
        },
    },
    {
        name: "workday_select_phone_code",
        description: "Select the country calling code from Workday's virtualized phone-code dropdown.",
        input_schema: {
            type: "object",
            properties: {
                value: { type: "string", description: "Country code to select, e.g. 'United States of America (+1)'" },
            },
            required: ["value"],
        },
    },
    {
        name: "workday_save_continue",
        description: "Click the Workday 'Save and Continue' / 'Next' button to advance to the next step.",
        input_schema: {
            type: "object",
            properties: {
                id: { type: "number", description: "Element backendNodeId (optional; found by label if omitted)" },
            },
            required: [],
        },
    },
    {
        name: "workday_select_radio",
        description: "Select a Yes/No radio button by its field label and semantic answer.",
        input_schema: {
            type: "object",
            properties: {
                field_label: { type: "string", description: "The question label, e.g. 'Are you legally authorized to work?'" },
                answer: { type: "string", enum: ["yes", "no"], description: "yes or no" },
            },
            required: ["field_label", "answer"],
        },
    },
    {
        name: "verify_email",
        description: "Fetch the latest verification email (OTP code or magic link) from Gmail IMAP and " +
            "return it so you can fill the code field or navigate the magic link. " +
            "Requires GMAIL_IMAP_USER and GMAIL_IMAP_APP_PASSWORD env vars.",
        input_schema: {
            type: "object",
            properties: {
                company: { type: "string", description: "Company name hint for email matching" },
                job_title: { type: "string", description: "Job title hint for email matching" },
            },
            required: [],
        },
    },
];
/** All tools the LLM sees in a Workday job application run. */
export const ALL_TOOLS = [...AGENT_TOOLS, ...WORKDAY_TOOLS];
