/**
 * agent/prompts.ts — system prompt + snapshot formatter for the agentic loop.
 *
 * Keeps all LLM-facing text in one place so it's easy to tune without hunting
 * through loop logic.
 */

import type { Snapshot, SnapshotElement } from "../perception/snapshot.js";
import type { Message, ContentBlockText } from "../llm/client.js";

// ---------------------------------------------------------------------------
// System prompt
// ---------------------------------------------------------------------------

export function buildSystemPrompt(): ContentBlockText[] {
  return [
    {
      type: "text",
      text: SYSTEM_PROMPT,
      cache_control: { type: "ephemeral" },
    },
  ];
}

const SYSTEM_PROMPT = `\
You are an autonomous job-application agent filling out an online job application.

## Workflow
Each turn you receive the current page state as an indexed list of form elements.
Use the available tools to interact with the page, one action per response.

## How to fill fields
1. Call resolve_profile_value(intent) to get the applicant's value for that field.
2. Call fill(id, value) or select_option(id, value) with the element's numeric id.
3. Continue until all required fields show non-empty values.
4. When all required fields are filled, call done() to advance to the next page.

## When to call stop
- A sensitive field appears (SSN, payment, government ID, DOB, CAPTCHA): stop(reason, "SENSITIVE_DATA_REQUIRED")
- A final Submit Application button is the only action left and you have not been given explicit permission: stop(reason, "FINAL_SUBMIT_CONFIRMATION_REQUIRED")
- You are stuck in a loop (same failure 3 times): stop(reason, "LOOP_GUARD_STOPPED")
- A required field cannot be resolved from the profile: stop(reason, "USER_INPUT_REQUIRED")

## Rules
- Never auto-fill SSN, payment info, government ID, date of birth, or CAPTCHA.
- Never click a final submit button unless the task explicitly grants permission.
- Fill required fields before optional ones.
- Prefer resolve_profile_value over guessing values.
`;

// ---------------------------------------------------------------------------
// Snapshot formatter
// ---------------------------------------------------------------------------

/**
 * Serialize a Snapshot into the compact indexed text the LLM sees.
 * Format: [id] role "label" required=true|false value="current"
 */
export function formatSnapshot(snapshot: Snapshot): string {
  const lines: string[] = [
    `URL: ${snapshot.url}`,
    `Title: ${snapshot.title}`,
    "",
    "Page elements:",
  ];

  for (const el of snapshot.elements) {
    const req = el.required ? " required=true" : "";
    const val = el.value ? ` value=${JSON.stringify(el.value)}` : ' value=""';
    const dis = el.disabled ? " (disabled)" : "";
    lines.push(`[${el.id}] ${el.role || el.tag} "${el.label}"${req}${val}${dis}`);
  }

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Message builder
// ---------------------------------------------------------------------------

export function buildInitialMessages(task: string, snapshotText: string): Message[] {
  return [
    {
      role: "user",
      content: `Task: ${task}\n\n${snapshotText}`,
    },
  ];
}

export function appendToolResult(
  messages: Message[],
  toolUseId: string,
  result: string,
  nextSnapshot?: string,
): Message[] {
  // The assistant's tool_use block was already appended before dispatch.
  // Append the tool_result then the next perception turn.
  const updated: Message[] = [
    ...messages,
    {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: toolUseId, content: result },
        ...(nextSnapshot ? [{ type: "text" as const, text: nextSnapshot }] : []),
      ],
    },
  ];
  return updated;
}

export function appendAssistantTurn(messages: Message[], content: any[]): Message[] {
  return [...messages, { role: "assistant", content }];
}

// ---------------------------------------------------------------------------
// Required-field summary for stop messages
// ---------------------------------------------------------------------------

export function requiredFieldSummary(snapshot: Snapshot): string {
  const required = snapshot.elements.filter((e) => e.required);
  const filled = required.filter((e) => e.value && e.value.trim().length > 0);
  return `${filled.length}/${required.length} required fields filled`;
}
