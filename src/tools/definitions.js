/**
 * Tool Definitions for Browser Automation
 */

/**
 * Tools that only work with Claude models.
 * These should be filtered out for other providers (OpenAI, Codex, etc.)
 * - turn_answer_start: Claude signals before responding
 * - update_plan: Claude's "ask before acting" planning tool
 */
export const CLAUDE_ONLY_TOOLS = ['turn_answer_start', 'update_plan'];

/**
 * Low-level browser tools are NO LONGER model-facing after the browser-agent
 * refactor. They are dispatched ONLY internally — by the server-side
 * orchestrator (server/src/browser-agent/) via the relay bridge, never chosen
 * by an LLM. Letting the model decide whether to call read_page / computer /
 * select_option / screenshot caused infinite loops on overlays, portaled
 * dropdowns, and virtualized lists.
 *
 * `getToolsForUrl()` (the model-facing API surface) excludes every name in this
 * set. The full definitions remain in TOOL_DEFINITIONS so the bridge can still
 * resolve/execute them when the orchestrator requests them.
 */
/**
 * ALL tools that must NOT be exposed to an outer LLM.
 * This includes:
 *   - Low-level browser interaction tools (read_page, computer, form_input, etc.)
 *   - Navigation/tab/utility tools that the orchestrator drives internally
 *   - Legacy planning tools (update_plan, turn_answer_start)
 *
 * The outer LLM sees ONLY browser_run_task / browser_continue /
 * browser_status / browser_stop.  Everything below is orchestrator-internal.
 */
export const INTERNAL_ONLY_TOOLS = new Set([
  // ── Low-level browser interaction ────────────────────────────────
  'read_page',
  'find',
  'form_input',
  'computer',
  'inspect_ui',
  'select_option',
  'run_script',
  'verify_action',
  'javascript_tool',
  'view_screenshot',
  'suggest_reusable_tools',
  'get_page_text',
  // ── Navigation / tab management (orchestrator-owned) ─────────────
  'navigate',
  'tabs_context',
  'tabs_create',
  'tabs_close',
  // ── File operations (orchestrator-owned) ─────────────────────────
  'file_upload',
  // ── Monitoring (orchestrator-owned) ──────────────────────────────
  'read_console_messages',
  'read_network_requests',
  // ── Utility / agent scaffolding ───────────────────────────────────
  'get_info',
  'escalate',
  'resize_window',
  'solve_captcha',
  // ── Claude-only planning scaffolding ──────────────────────────────
  'update_plan',
  'turn_answer_start',
]);

/**
 * The only tools an LLM is allowed to call. These map to the browser-agent
 * runtime (server/src/browser-agent/runtime.ts). browser_debug_state is
 * developer-only and excluded from the default model-facing list.
 */
export const HIGH_LEVEL_TOOL_DEFINITIONS = [
  {
    name: 'browser_run_task',
    description: `Run a browser automation task. An internal runtime owns the real Chrome browser (with the user's logins) and autonomously perceives the page, plans semantic actions, executes them, and verifies the result. Hardened for job-application flows (Workday, Greenhouse, Lever): overlays, portaled dropdowns, virtualized option lists, remote-search prompts, nested menus, and fuzzy option matching are all handled internally. You do NOT control clicks/typing/reading — describe the task and provide context (profile data, answers). Returns "complete", "blocked" (needs your input — see blocker), "max_steps", or "error".`,
    input_schema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'What to accomplish, e.g. "Apply to this Workday job using my profile".' },
        url: { type: 'string', description: 'Starting URL (e.g. the job posting). Optional if already on the right page.' },
        context: { type: 'string', description: 'All info the runtime may need: profile field values, screening answers, resume/cover-letter file paths, preferences.' },
      },
      required: ['task'],
    },
  },
  {
    name: 'browser_continue',
    description: `Resume a blocked session by answering the runtime's question. Use after browser_run_task (or a prior browser_continue) returns status "blocked" — the "blocker" field says what is needed (choose among ambiguous dropdown candidates, supply a missing value, confirm a final submit). Your message is fed back and the runtime resumes.`,
    input_schema: {
      type: 'object',
      properties: {
        session_id: { type: 'string', description: 'The session id returned by browser_run_task.' },
        message: { type: 'string', description: 'Your answer/guidance to unblock the runtime.' },
      },
      required: ['session_id', 'message'],
    },
  },
  {
    name: 'browser_status',
    description: `Check the status of one or all browser sessions (idle/running/complete/blocked/error/stopped), the last answer, any active blocker, and step count. Omit session_id to list all sessions.`,
    input_schema: {
      type: 'object',
      properties: {
        session_id: { type: 'string', description: 'Optional. A specific session to inspect.' },
      },
      required: [],
    },
  },
  {
    name: 'browser_stop',
    description: `Stop a running browser session and optionally remove it. Use to cancel a task that is taking too long or is no longer needed.`,
    input_schema: {
      type: 'object',
      properties: {
        session_id: { type: 'string', description: 'The session id to stop.' },
        remove: { type: 'boolean', description: 'If true, also delete the session record. Default false.' },
      },
      required: ['session_id'],
    },
  },
];

export const TOOL_DEFINITIONS = [
  {
    name: 'read_page',
    description: `Read the current page in one of five modes. Default mode is "summary" — a compact ~1-2K view with the fields, buttons, errors, blocker, and next safe action. Use "full" only when you genuinely need the raw DOM tree. Refs (e.g., [42]) only stay valid until the page changes — re-read after navigations. Pierces shadow DOM and iframes automatically. tabId optional.

Modes:
- summary       (DEFAULT, ~1-2K) page meta + fields + buttons + errors + blocker + next safe action — use this for almost every read.
- actions       (~0.5-1K)        interactive elements only ([ref] kind "label" state) — when you only need targets, not page text.
- errors        (~0.2-0.5K)      validation errors and invalid fields — after a failed submit.
- form_summary  (~0.5-1K)        required-field fill state + submit button state — to check "am I ready to submit?".
- full          (~15-20K)        raw DOM tree (the previous default) — only when summary/actions is insufficient.
- region        (full subtree)    subtree of a single ref (provide ref).

Screenshots are budgeted: <=2 per page-fingerprint and <=1 within ~1.5s. If the DOM hash hasn't changed since the last screenshot, the request is blocked with a reuse note — there is no point capturing the same image twice.`,
    input_schema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'number',
          description: 'Tab ID to target. Optional — if omitted, uses the active tab in your window.',
        },
        mode: {
          type: 'string',
          enum: ['summary', 'actions', 'errors', 'form_summary', 'full', 'region'],
          description: 'Output mode (default: "summary"). See tool description for details. Use "full" only when summary/actions is insufficient.',
        },
        ref: {
          type: 'string',
          description: 'Required when mode="region". The ref to scope output to.',
        },
        max_chars: {
          type: 'number',
          description: 'Only applied to mode="full" or "region" (default 20000, capped at 20000). Ignored for compact modes which are bounded by construction.',
        },
        screenshot: {
          type: 'boolean',
          description: 'Include a screenshot with the read. Default false. Subject to per-fingerprint budget (<=2) and a ~1.5s consecutive-screenshot cap. Each screenshot costs ~1800 tokens.',
        },
      },
      required: [],
    },
  },

  {
    name: 'find',
    description: `Find elements on the page using natural language. Can search for elements by their purpose (e.g., "search bar", "login button") or by text content (e.g., "organic mango product"). Returns up to 20 matching elements with references that can be used with other tools. If more than 20 matches exist, you'll be notified to use a more specific query. tabId is optional — if omitted, the active tab in your window is used automatically.`,
    input_schema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Natural language description of what to find (e.g., "search bar", "add to cart button", "product title containing organic")',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID to search in. Optional — if omitted, uses the active tab in your window.',
        },
      },
      required: ['query'],
    },
  },

  {
    name: 'form_input',
    description: `Set values in ANY form element — text inputs, textareas, native <select> dropdowns, custom React/Workday/MUI dropdown comboboxes, checkboxes, radio buttons, date pickers, and number inputs. For dropdowns (both native and custom), just pass the desired option text as the value — the tool automatically opens the dropdown, searches, and selects the match. This is the FASTEST way to fill any form field (1 tool call vs 5-10 with computer clicks). ALWAYS prefer form_input over computer clicks for form fields. tabId is optional — if omitted, the active tab in your window is used automatically.`,
    input_schema: {
      type: 'object',
      properties: {
        ref: {
          type: 'string',
          description: 'Element reference from read_page (numeric backendNodeId, e.g., "42") or find tool (e.g., "ref_1")',
        },
        value: {
          type: ['string', 'boolean', 'number'],
          description: 'The value to set. For checkboxes use boolean, for selects/dropdowns use option text, for other inputs use appropriate string/number',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID to set form value in. Optional — if omitted, uses the active tab in your window.',
        },
      },
      required: ['ref', 'value'],
    },
  },

  {
    name: 'computer',
    description: `Use a mouse and keyboard to interact with a web browser, and take screenshots. tabId is optional — if omitted, the active tab in your window is used automatically.
* Whenever you intend to click on an element like an icon, you should consult a screenshot to determine the coordinates of the element before moving the cursor.
* If you tried clicking on a program or link but it failed to load, even after waiting, try adjusting your click location so that the tip of the cursor visually falls on the element that you want to click.
* Make sure to click any buttons, links, icons, etc with the cursor tip in the center of the element. Don't click boxes on their edges unless asked.`,
    input_schema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'left_click',
            'right_click',
            'type',
            'screenshot',
            'wait',
            'scroll',
            'key',
            'left_click_drag',
            'double_click',
            'triple_click',
            'zoom',
            'scroll_to',
            'hover',
          ],
          description: `The action to perform:
* \`left_click\`: Click the left mouse button at the specified coordinates.
* \`right_click\`: Click the right mouse button at the specified coordinates to open context menus.
* \`double_click\`: Double-click the left mouse button at the specified coordinates.
* \`triple_click\`: Triple-click the left mouse button at the specified coordinates.
* \`type\`: Type a string of text.
* \`screenshot\`: Take a screenshot of the screen.
* \`wait\`: Wait for a specified number of seconds.
* \`scroll\`: Scroll up, down, left, or right at the specified coordinates.
* \`key\`: Press a specific keyboard key.
* \`left_click_drag\`: Drag from start_coordinate to coordinate.
* \`zoom\`: Take a screenshot of a specific region for closer inspection.
* \`scroll_to\`: Scroll an element into view using its element reference ID from read_page or find tools.
* \`hover\`: Move the mouse cursor to the specified coordinates or element without clicking. Useful for revealing tooltips, dropdown menus, or triggering hover states.`,
        },
        coordinate: {
          type: 'array',
          items: { type: 'number' },
          minItems: 2,
          maxItems: 2,
          description: '(x, y): The x (pixels from the left edge) and y (pixels from the top edge) coordinates. Required for `left_click`, `right_click`, `double_click`, `triple_click`, and `scroll`. For `left_click_drag`, this is the end position.',
        },
        text: {
          type: 'string',
          description: 'The text to type (for `type` action) or the key(s) to press (for `key` action). For `key` action: Provide space-separated keys (e.g., "Backspace Backspace Delete"). Supports keyboard shortcuts using the platform\'s modifier key (use "cmd" on Mac, "ctrl" on Windows/Linux, e.g., "cmd+a" or "ctrl+a" for select all).',
        },
        duration: {
          type: 'number',
          minimum: 0,
          maximum: 30,
          description: 'The number of seconds to wait. Required for `wait`. Maximum 30 seconds.',
        },
        scroll_direction: {
          type: 'string',
          enum: ['up', 'down', 'left', 'right'],
          description: 'The direction to scroll. Required for `scroll`.',
        },
        scroll_amount: {
          type: 'number',
          minimum: 1,
          maximum: 10,
          description: 'The number of scroll wheel ticks. Optional for `scroll`, defaults to 3.',
        },
        start_coordinate: {
          type: 'array',
          items: { type: 'number' },
          minItems: 2,
          maxItems: 2,
          description: '(x, y): The starting coordinates for `left_click_drag`.',
        },
        region: {
          type: 'array',
          items: { type: 'number' },
          minItems: 4,
          maxItems: 4,
          description: '(x0, y0, x1, y1): The rectangular region to capture for `zoom`. Coordinates define a rectangle from top-left (x0, y0) to bottom-right (x1, y1) in pixels from the viewport origin. Required for `zoom` action. Useful for inspecting small UI elements like icons, buttons, or text.',
        },
        repeat: {
          type: 'number',
          minimum: 1,
          maximum: 100,
          description: 'Number of times to repeat the key sequence. Only applicable for `key` action. Must be a positive integer between 1 and 100. Default is 1. Useful for navigation tasks like pressing arrow keys multiple times.',
        },
        ref: {
          type: 'string',
          description: 'Element reference from read_page (numeric backendNodeId, e.g., "42") or find tool (e.g., "ref_1"). Required for `scroll_to` action. Can be used as alternative to `coordinate` for click actions.',
        },
        modifiers: {
          type: 'string',
          description: 'Modifier keys for click actions. Supports: "ctrl", "shift", "alt", "cmd" (or "meta"), "win" (or "windows"). Can be combined with "+" (e.g., "ctrl+shift", "cmd+alt"). Optional.',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID to execute the action on. Optional — if omitted, uses the active tab in your window.',
        },
      },
      required: ['action'],
    },
  },

  {
    name: 'navigate',
    description: `Navigate to a URL, or go forward/back in browser history. tabId is optional — if omitted, the active tab in your window is used automatically.`,
    input_schema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'The URL to navigate to. Can be provided with or without protocol (defaults to https://). Use "forward" to go forward in history or "back" to go back in history.',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID to navigate. Optional — if omitted, uses the active tab in your window.',
        },
      },
      required: ['url'],
    },
  },

  {
    name: 'get_page_text',
    description: `Extract raw text content from the page, prioritizing article content. Ideal for reading articles, blog posts, or other text-heavy pages. Returns plain text without HTML formatting. tabId is optional — if omitted, the active tab in your window is used automatically. Output is limited to 50000 characters by default. If the output exceeds this limit, you will receive an error suggesting alternatives.`,
    input_schema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'number',
          description: 'Tab ID to extract text from. Optional — if omitted, uses the active tab in your window.',
        },
        max_chars: {
          type: 'number',
          description: 'Maximum characters for output (default: 50000).',
        },
      },
      required: [],
    },
  },

  {
    type: 'custom',
    name: 'update_plan',
    description: 'Update the plan and present it to the user for approval before proceeding.',
    input_schema: {
      type: 'object',
      properties: {
        domains: {
          type: 'array',
          items: { type: 'string' },
          description: "List of domains you will visit (e.g., ['github.com', 'stackoverflow.com']). These domains will be approved for the session when the user accepts the plan.",
        },
        approach: {
          type: 'array',
          items: { type: 'string' },
          description: "Ordered list of steps you will follow (e.g., ['Navigate to homepage', 'Search for documentation', 'Extract key information']). Be concise - aim for 3-7 steps.",
        },
      },
      required: ['domains', 'approach'],
    },
  },

  {
    name: 'tabs_create',
    description: 'Creates a new empty tab in the current tab group',
    input_schema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },

  {
    name: 'tabs_context',
    description: 'Get context information about all tabs in the current tab group',
    input_schema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },

  {
    name: 'tabs_close',
    description: 'Close a tab or popup window. Use this to close popup windows after completing actions in them, or to clean up tabs that are no longer needed. You MUST specify the tabId — use tabs_context to find it.',
    input_schema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'number',
          description: 'Tab ID to close. Required. Use tabs_context to see available tabs.',
        },
      },
      required: ['tabId'],
    },
  },

  {
    name: 'read_console_messages',
    description: `Read browser console messages (console.log, console.error, console.warn, etc.) from a specific tab. Useful for debugging JavaScript errors, viewing application logs, or understanding what's happening in the browser console. Returns console messages from the current domain only. tabId is optional — if omitted, the active tab in your window is used automatically. IMPORTANT: Always provide a pattern to filter messages - without a pattern, you may get too many irrelevant messages.`,
    input_schema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'number',
          description: 'Tab ID to read console messages from. Optional — if omitted, uses the active tab in your window.',
        },
        onlyErrors: {
          type: 'boolean',
          description: 'If true, only return error and exception messages. Default is false (return all message types).',
        },
        clear: {
          type: 'boolean',
          description: 'If true, clear the console messages after reading to avoid duplicates on subsequent calls. Default is false.',
        },
        pattern: {
          type: 'string',
          description: "Regex pattern to filter console messages. Only messages matching this pattern will be returned (e.g., 'error|warning' to find errors and warnings, 'MyApp' to filter app-specific logs). You should always provide a pattern to avoid getting too many irrelevant messages.",
        },
        limit: {
          type: 'number',
          description: 'Maximum number of messages to return. Defaults to 100. Increase only if you need more results.',
        },
      },
      required: [],
    },
  },

  {
    name: 'read_network_requests',
    description: `Read HTTP network requests (XHR, Fetch, documents, images, etc.) from a specific tab. Useful for debugging API calls, monitoring network activity, or understanding what requests a page is making. Returns all network requests made by the current page, including cross-origin requests. Requests are automatically cleared when the page navigates to a different domain. tabId is optional — if omitted, the active tab in your window is used automatically.`,
    input_schema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'number',
          description: 'Tab ID to read network requests from. Optional — if omitted, uses the active tab in your window.',
        },
        urlPattern: {
          type: 'string',
          description: "Optional URL pattern to filter requests. Only requests whose URL contains this string will be returned (e.g., '/api/' to filter API calls, 'example.com' to filter by domain).",
        },
        clear: {
          type: 'boolean',
          description: 'If true, clear the network requests after reading to avoid duplicates on subsequent calls. Default is false.',
        },
        limit: {
          type: 'number',
          description: 'Maximum number of requests to return. Defaults to 100. Increase only if you need more results.',
        },
      },
      required: [],
    },
  },

  {
    name: 'solve_captcha',
    description: `Solve a CAPTCHA on deckathon-concordia.com. This tool automatically uses the captured challenge data and brute-forces the solution. Returns the indices of images to click (0-indexed). After getting the indices, click those images and then click Verify.`,
    input_schema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'number',
          description: 'Tab ID where the CAPTCHA is displayed. Optional — if omitted, uses the active tab in your window.',
        },
      },
      required: [],
    },
    // Domain-specific tool: only show on matching domains
    _domains: ['deckathon-concordia.com'],
  },

  {
    name: 'resize_window',
    description: `Resize the current browser window to specified dimensions. Useful for testing responsive designs or setting up specific screen sizes. tabId is optional — if omitted, the active tab in your window is used automatically.`,
    input_schema: {
      type: 'object',
      properties: {
        width: {
          type: 'number',
          description: 'Target window width in pixels',
        },
        height: {
          type: 'number',
          description: 'Target window height in pixels',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID to get the window for. Optional — if omitted, uses the active tab in your window.',
        },
      },
      required: ['width', 'height'],
    },
  },

  {
    type: 'custom',
    name: 'turn_answer_start',
    description: 'Call this immediately before your text response to the user for this turn. Required every turn - whether or not you made tool calls. After calling, write your response. No more tools after this.',
    input_schema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },

  {
    name: 'javascript_tool',
    description: `Execute JavaScript code in the context of the current page. The code runs in the page's context and can interact with the DOM, window object, and page variables. Returns the result of the last expression or any thrown errors. tabId is optional — if omitted, the active tab in your window is used automatically.`,
    input_schema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: "Must be set to 'javascript_exec'",
        },
        text: {
          type: 'string',
          description: "The JavaScript code to execute. The code will be evaluated in the page context. The result of the last expression will be returned automatically. Do NOT use 'return' statements - just write the expression you want to evaluate (e.g., 'window.myData.value' not 'return window.myData.value'). You can access and modify the DOM, call page functions, and interact with page variables.",
        },
        tabId: {
          type: 'number',
          description: 'Tab ID to execute the code in. Optional — if omitted, uses the active tab in your window.',
        },
      },
      required: ['action', 'text'],
    },
  },

  {
    name: 'view_screenshot',
    description: `View a previously captured screenshot. Use this when you need to re-examine a screenshot you took earlier (e.g., after many steps, to recall what you saw). Returns the image so you can see it. Does NOT upload anything to a webpage — use file_upload for that.`,
    input_schema: {
      type: 'object',
      properties: {
        imageId: {
          type: 'string',
          description: 'ID of a previously captured screenshot (e.g., "screenshot_1"). Get this from the computer tool\'s screenshot action.',
        },
      },
      required: ['imageId'],
    },
  },

  {
    name: 'file_upload',
    description: `Upload a file to a file input element on the page. You can provide just the filename (e.g., "report.pdf") and it will be resolved from the downloads folder, or provide a full absolute path. Provide either a ref or CSS selector to identify the file input. Works with hidden file inputs and custom upload buttons.`,
    input_schema: {
      type: 'object',
      properties: {
        ref: {
          type: 'string',
          description: 'Element reference from read_page (numeric backendNodeId, e.g., "42") or find tool (e.g., "ref_1")',
        },
        selector: {
          type: 'string',
          description: 'CSS selector for the file input (e.g., "input[type=file]", "#resume-upload"). Used if ref not provided.',
        },
        filePath: {
          type: 'string',
          description: 'Filename (e.g., "resume.pdf") resolved from downloads folder, or absolute path (e.g., "/Users/name/Documents/resume.pdf"). Prefer just the filename.',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID where the file input is located. Optional — if omitted, uses the active tab in your window.',
        },
      },
      required: ['filePath'],
    },
    cache_control: {
      type: 'ephemeral',
    },
  },

  {
    name: 'get_info',
    description: `Search task memory for specific information needed to fill forms.

BEFORE using this tool: Check the <system-reminder> tags in the conversation first!
Task context is often already provided there. Only use get_info if the info isn't in the reminders.

The query should describe what information you need in natural language.

Examples:
- "product description"
- "pricing information"
- "company website URL"
- "logo file path"

If get_info returns "not found":
1. Check <system-reminder> tags again (you might have missed it)
2. If truly missing, ASK THE USER: "I need [field] but don't have it. What should I put?"
3. Do NOT call get_info repeatedly for the same missing info`,
    input_schema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Natural language description of the information you need (e.g., "product description", "pricing", "company website URL")',
        },
      },
      required: ['query'],
    },
  },

  {
    name: 'escalate',
    description: `Report a blocker to get guidance from the planning system.

Use this ONLY when you are genuinely STUCK and cannot proceed:
- A required field needs information you don't have (file paths, credentials, specific data)
- An element keeps failing after 2-3 attempts with different approaches
- The page requires something unexpected that wasn't in your instructions

Do NOT use for normal progress or minor UI quirks you can work around.
The response will contain specific guidance on how to proceed.`,
    input_schema: {
      type: 'object',
      properties: {
        problem: {
          type: 'string',
          description: 'What specific problem are you stuck on? Be precise about what element/field/action is failing.',
        },
        what_i_tried: {
          type: 'string',
          description: 'What approaches have you already attempted?',
        },
        what_i_need: {
          type: 'string',
          description: 'What specific information or guidance would unblock you?',
        },
      },
      required: ['problem', 'what_i_need'],
    },
  },

  // ---------------------------------------------------------------------------
  // Phase D — Webwright-inspired advanced-UI tools. Crafted, deterministic
  // handling of complex dropdowns so the model selects-by-text in 1-2 calls
  // instead of looping read_page/screenshot/click 20-30 times.
  // ---------------------------------------------------------------------------
  {
    name: 'inspect_ui',
    description: `Return a COMPACT structured description of the interactive widgets on the page so you don't have to infer UI state from raw HTML. Detects text inputs, textareas, native selects, checkboxes, radios, buttons, modals, datepickers, ARIA combobox/listbox, Workday prompt/multiselect, React Select, MUI Autocomplete, and virtualized option lists.

For each widget it reports: widgetId, type, label, current value, selected value(s), required/disabled, expanded/collapsed, visible options (for open dropdowns), option count (aria-setsize), whether the list is virtualized, portal evidence, and the recommended next tool/action.

USE THIS when the page has dynamic widgets, when read_page is ambiguous about a dropdown, or BEFORE select_option to confirm a widget's type and whether its list is virtualized. Do NOT screenshot/read_page repeatedly just to discover dropdown options — call inspect_ui once. The returned widgetId can be passed straight to select_option. tabId optional.`,
    input_schema: {
      type: 'object',
      properties: {
        max: {
          type: 'number',
          description: 'Maximum number of widgets to return (default 50). Advanced widgets are listed first.',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID. Optional — defaults to the active tab in your window.',
        },
      },
      required: [],
    },
  },

  {
    name: 'select_option',
    description: `Select an option from ANY advanced dropdown — Workday prompt/multiselect, ARIA combobox/listbox, React Select, MUI Autocomplete, and generic portal or VIRTUALIZED option lists — deterministically in ONE call. It opens the field like a real user, types search text (explicit or derived from value), waits for the option list (including portals rendered outside the field), scrolls virtualized lists with hard caps (no infinite loops), clicks the best match, and verifies the value actually committed.

WHEN TO USE: any custom dropdown where form_input has failed or the list is virtualized/portaled/typeahead. For plain text inputs and native <select> elements, prefer form_input. Identify the field with ONE of: ref (from read_page), widgetId (from inspect_ui), or fieldLabel. On failure it returns visible options + a next recommendation — if it returns target_not_found, retry once with a better searchText, then call inspect_ui. tabId optional.`,
    input_schema: {
      type: 'object',
      properties: {
        ref: {
          type: 'string',
          description: 'Element reference (numeric backendNodeId from read_page, e.g. "123"). Provide ref OR widgetId OR fieldLabel.',
        },
        widgetId: {
          type: 'string',
          description: 'Widget id from a recent inspect_ui call (e.g. "ui_1"). Provide ref OR widgetId OR fieldLabel.',
        },
        fieldLabel: {
          type: 'string',
          description: 'Visible label of the field (e.g. "Field of Study"). Used to locate the field when no ref/widgetId is given.',
        },
        value: {
          type: 'string',
          description: 'The desired option text to select (e.g. "Computer Science").',
        },
        searchText: {
          type: 'string',
          description: 'Optional text to type into the field before matching (e.g. "Computer"). If omitted, derived from value.',
        },
        matchMode: {
          type: 'string',
          enum: ['exact', 'contains', 'fuzzy'],
          description: 'How to match the option against value. Default "fuzzy".',
        },
        allowPartial: {
          type: 'boolean',
          description: 'Allow a close (non-exact) match when no exact option exists. Default true.',
        },
        verify: {
          type: 'boolean',
          description: 'Verify the value committed to the field after clicking. Default true.',
        },
        timeoutMs: {
          type: 'number',
          description: 'How long to wait for options + scroll a virtualized list, in ms. Default 8000.',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID. Optional — defaults to the active tab in your window.',
        },
      },
      required: ['value'],
    },
  },

  {
    name: 'suggest_reusable_tools',
    description: `Return reusable UI workflow recipes that match the current page/domain — crafted, parameterized step sequences (Webwright-style) that have worked before for this kind of widget/page (e.g. "select a Workday prompt option"). Call this when you start an unfamiliar form or a complex widget and want a proven sequence instead of rediscovering the UI. Each recipe lists its parameters, steps, and verification rule; recipes with recorded failures are de-prioritized. tabId optional.`,
    input_schema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Optional keywords describing what you are trying to do (e.g. "field of study dropdown").',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID. Optional — defaults to the active tab in your window.',
        },
      },
      required: [],
    },
  },

  // ---------------------------------------------------------------------------
  // Phase B — Webwright-inspired batching + verification.
  // ---------------------------------------------------------------------------
  {
    name: 'run_script',
    description: `Execute MULTIPLE action steps in ONE tool call. Use this whenever you have a string of independent steps that target the same page — e.g. 6 form_input calls in a row, or "click Save and Continue then verify_action navigated". One run_script with N actions costs you one LLM turn instead of N. Each action runs the same as if you had called the tool directly.

WHEN TO USE:
- You have ≥3 form_input or click calls planned with no need to read the page between them.
- A wizard step you have already filled the fields for, where you just need to press Save and Continue.
- A learned-plan injection that lists ≥3 batched steps.

WHEN NOT TO USE:
- You need to read_page between steps (read_page is NOT allowed inside the batch — call it before or after).
- Steps are conditional on the result of an earlier step (run smaller batches instead).

Each action is {tool, input} where tool ∈ {form_input, computer, file_upload, navigate}. All steps run in order. By default the batch CONTINUES on per-action errors and reports them — set stopOnError=true to halt at the first failure. Returns a per-action status line for each step plus a summary.`,
    input_schema: {
      type: 'object',
      properties: {
        actions: {
          type: 'array',
          description: 'Ordered list of action steps. Each item must be {tool, input}.',
          items: {
            type: 'object',
            properties: {
              tool: {
                type: 'string',
                description: 'Tool to invoke. Allowed: form_input | computer | file_upload | navigate.',
              },
              input: {
                type: 'object',
                description: 'The exact input you would pass if calling the tool directly.',
              },
            },
            required: ['tool', 'input'],
          },
        },
        stopOnError: {
          type: 'boolean',
          description: 'If true, abort the batch on the first failing action. Default false — continue and report every action.',
        },
      },
      required: ['actions'],
    },
  },

  {
    name: 'verify_action',
    description: `Confirm that a previous action actually changed the page state, WITHOUT spending a read_page round-trip. Polls a single observable condition (URL change, text appears, element disappears, modal appears) and returns ok=true/false with evidence.

Use after Submit, Save and Continue, navigation clicks, or any action where the next step depends on the page advancing. Much cheaper than read_page when you only need a yes/no.

expect modes:
- "navigated"        — URL changed. Optional hint = substring or regex source the new URL should contain.
- "text-appeared"    — hint substring is now visible in document.body.innerText.
- "ref-disappeared"  — hint is a backendNodeId (number); poll until DOM.resolveNode fails.
- "modal-present"    — a [role=dialog]/[role=alertdialog]/Workday taskModal element is visible.`,
    input_schema: {
      type: 'object',
      properties: {
        expect: {
          type: 'string',
          enum: ['navigated', 'text-appeared', 'ref-disappeared', 'modal-present'],
          description: 'Which observable to wait for.',
        },
        hint: {
          type: 'string',
          description: 'Text/ref/URL substring that qualifies the expectation. See expect docs above for per-mode meaning.',
        },
        timeoutMs: {
          type: 'number',
          description: 'How long to poll, in ms. Clamped to [200, 15000]. Default 3000.',
        },
        tabId: {
          type: 'number',
          description: 'Tab ID. Optional — defaults to the active tab in your window.',
        },
      },
      required: ['expect'],
    },
  },
];

/**
 * Get the MODEL-FACING tools for a URL.
 *
 * After the browser-agent refactor this returns ONLY the high-level tools
 * (browser_run_task / browser_continue / browser_status / browser_stop) plus
 * any domain-specific tools that are NOT internal-only. Low-level browser tools
 * (read_page, computer, form_input, select_option, screenshots, javascript,
 * etc.) are excluded — they are dispatched internally by the orchestrator, not
 * chosen by an LLM.
 *
 * @param {string} url - Current page URL
 * @returns {Array} Model-facing tool definitions (without internal _domains property)
 */
export function getToolsForUrl(_url) {
  // The outer LLM sees ONLY the four high-level tools.
  // All navigation, tab management, low-level browser ops, and scaffolding
  // are internal to the orchestrator — never chosen by the model.
  return HIGH_LEVEL_TOOL_DEFINITIONS;
}

/**
 * Get the low-level tool definitions for INTERNAL dispatch only (used by the
 * relay bridge / orchestrator to resolve a tool by name). Never sent to an LLM.
 * @returns {Array} Internal-only tool definitions.
 */
export function getInternalTools() {
  return TOOL_DEFINITIONS.filter(tool => INTERNAL_ONLY_TOOLS.has(tool.name));
}

/**
 * Filter out Claude-only tools for non-Claude providers
 * @param {Array} tools - Tool definitions array
 * @returns {Array} Filtered tools without Claude-specific ones
 */
export function filterClaudeOnlyTools(tools) {
  return tools.filter(tool => !CLAUDE_ONLY_TOOLS.includes(tool.name));
}
