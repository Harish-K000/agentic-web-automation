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
            "Call this when you need a fresh view after navigation or DOM changes. After a " +
            "remote search (press_key 'Enter'), pass wait_ms (e.g. 2000) so the snapshot " +
            "waits for results to load before reading.",
        input_schema: {
            type: "object",
            properties: {
                wait_ms: { type: "number", description: "Wait until the DOM settles, up to this many ms, before snapshotting (default 0)" },
            },
            required: [],
        },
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
        name: "press_key",
        description: "Focus an element and press a single key. Use press_key(id, 'Enter') after " +
            "fill() to trigger a remote typeahead/search, then read_state to see results. " +
            "Supported keys: Enter, Tab, Escape, ArrowDown, ArrowUp.",
        input_schema: {
            type: "object",
            properties: {
                id: { type: "number", description: "Element id to focus before the key press" },
                key: { type: "string", enum: ["Enter", "Tab", "Escape", "ArrowDown", "ArrowUp"], description: "Key to press" },
            },
            required: ["id", "key"],
        },
    },
    {
        name: "upload_file",
        description: "Upload the applicant's resume or cover letter to a file input. The file " +
            "path comes from the profile — you only choose WHICH document. Call this on " +
            "any <input type=file> (shown with inputType 'file' in the page state).",
        input_schema: {
            type: "object",
            properties: {
                id: { type: "number", description: "Element id of the file input" },
                document: { type: "string", enum: ["resume", "coverLetter"], description: "Which document to upload" },
            },
            required: ["id", "document"],
        },
    },
    {
        name: "resolve_profile_value",
        description: "Look up the applicant's profile value for a field intent (e.g. 'firstName', 'email', 'city'). " +
            "Always call this before fill() — never guess values. " +
            "For multi-entry sections, call 'workHistoryCount' / 'educationCount' first to learn how many entries exist, " +
            "then pass `index` (0 = most recent, 1, 2, …) to read each additional Work Experience / Education entry.",
        input_schema: {
            type: "object",
            properties: {
                intent: {
                    type: "string",
                    enum: ALL_INTENTS,
                    description: "The semantic intent of the field",
                },
                index: {
                    type: "integer",
                    description: "Which entry to read for list-backed sections (Work Experience, Education). " +
                        "0 = first/most-recent (default). Use 1, 2, … for additional entries.",
                },
            },
            required: ["intent"],
        },
    },
    {
        name: "verify_email",
        description: "Fetch the latest verification email (OTP code or magic link) from Gmail IMAP and " +
            "return it so you can fill the code field or navigate the magic link. " +
            "Works on any ATS that emails a code/link. Requires GMAIL_IMAP_USER and " +
            "GMAIL_IMAP_APP_PASSWORD env vars.",
        input_schema: {
            type: "object",
            properties: {
                company: { type: "string", description: "Company name hint for email matching" },
                job_title: { type: "string", description: "Job title hint for email matching" },
            },
            required: [],
        },
    },
    {
        name: "done",
        description: "Call this ONLY when the entire application is complete and there is nothing left to do — " +
            "it ends the run. To move to the next page/section, click the advance button " +
            "('Next' / 'Continue' / 'Save and Continue') instead; do not use done() for that.",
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
/** All tools the LLM sees — one generic set for every ATS. */
export const ALL_TOOLS = [...AGENT_TOOLS];
