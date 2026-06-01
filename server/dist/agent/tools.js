/**
 * Model-facing tool definitions.
 *
 * After the browser-agent refactor, the LLM is exposed ONLY to high-level
 * tools. The low-level browser tools (read_page, find, form_input, computer,
 * inspect_ui, select_option, run_script, verify_action, javascript_tool, and
 * screenshot tools) are NO LONGER model-facing — they are internal-only and
 * owned by the browser-agent orchestrator/adapters in
 * `server/src/browser-agent/`.
 *
 * Rationale: letting the model decide whether to call read_page / computer /
 * select_option / screenshot caused infinite loops on overlays, portaled
 * dropdowns, and virtualized lists. The orchestrator now owns perception,
 * planning, action, and verification. The model only states intent.
 *
 * See server/src/browser-agent/runtime.ts for the implementation each tool
 * maps to.
 */
export const AGENT_TOOLS = [
    {
        name: "browser_run_task",
        description: `Run a browser automation task. An internal runtime owns the real Chrome browser (with the user's logins) and autonomously perceives the page, plans semantic actions, executes them, and verifies the result. It is specifically hardened for job-application flows (Workday, Greenhouse, Lever) — overlays, portaled dropdowns, virtualized option lists, remote-search prompts, nested menus, and fuzzy option matching are all handled internally.

You do NOT control clicks/typing/reading — just describe the task and provide context (profile data, answers). The runtime returns one of:
  - "complete" — task finished; details in "answer".
  - "blocked" — needs your input. "blocker" describes why (e.g. ambiguous dropdown match with candidates, missing profile value, sign-in required, final-submit confirmation). Call browser_continue with the answer.
  - "max_steps" / "error" — could not finish.

WHEN TO USE: filling and submitting job applications, navigating multi-step ATS wizards, any task on a real signed-in website.`,
        input_schema: {
            type: "object",
            properties: {
                task: {
                    type: "string",
                    description: "What to accomplish, e.g. 'Apply to this Workday job using my profile'.",
                },
                url: {
                    type: "string",
                    description: "Starting URL (e.g. the job posting). Optional if already on the right page.",
                },
                context: {
                    type: "string",
                    description: "All information the runtime may need: profile field values, answers to screening questions, file paths for resume/cover letter, tone/preferences.",
                },
            },
            required: ["task"],
        },
    },
    {
        name: "browser_continue",
        description: `Resume a blocked session by answering the runtime's question. Use this after browser_run_task (or a prior browser_continue) returns status "blocked" — the "blocker" field tells you what is needed (e.g. choose among ambiguous dropdown candidates, supply a missing field value, confirm a final submit). Your message is fed back into the runtime and it resumes from where it stopped.`,
        input_schema: {
            type: "object",
            properties: {
                session_id: {
                    type: "string",
                    description: "The session id returned by browser_run_task.",
                },
                message: {
                    type: "string",
                    description: "Your answer/guidance to unblock the runtime (e.g. the correct option, the missing value, 'yes, submit').",
                },
            },
            required: ["session_id", "message"],
        },
    },
    {
        name: "browser_status",
        description: `Check the status of one or all browser sessions. Returns each session's state (idle/running/complete/blocked/error/stopped), the last answer, any active blocker, and the step count. Call with no session_id to list all sessions.`,
        input_schema: {
            type: "object",
            properties: {
                session_id: {
                    type: "string",
                    description: "Optional. A specific session to inspect. Omit to list all sessions.",
                },
            },
            required: [],
        },
    },
    {
        name: "browser_stop",
        description: `Stop a running browser session and optionally remove it. Use this to cancel a task that is taking too long or that you no longer need.`,
        input_schema: {
            type: "object",
            properties: {
                session_id: {
                    type: "string",
                    description: "The session id to stop.",
                },
                remove: {
                    type: "boolean",
                    description: "If true, also delete the session record. Default false.",
                },
            },
            required: ["session_id"],
        },
    },
];
/**
 * Developer-only tool — NOT included in AGENT_TOOLS by default. Surface it only
 * behind a debug flag. Returns the internal orchestrator step trace for a
 * session (perception snapshots, semantic actions, verification results).
 */
export const DEBUG_TOOLS = [
    {
        name: "browser_debug_state",
        description: `(Developer only) Return the internal step trace for a session: active-layer snapshots, the semantic actions the orchestrator chose, and verification results. Use only for debugging the runtime — not for normal task flow.`,
        input_schema: {
            type: "object",
            properties: {
                session_id: { type: "string", description: "The session id to inspect." },
            },
            required: ["session_id"],
        },
    },
];
