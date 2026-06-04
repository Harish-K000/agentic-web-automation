/**
 * compactHistory — every step re-sends the whole conversation, and each
 * tool_result turn carries the full page snapshot folded in. Old snapshots are
 * dead weight (only the current page matters), so token use grew 4.6K -> 89.5K
 * over 80 steps. compactHistory trims the snapshot text out of OLD tool_results
 * while preserving the action outcome and the tool_use_id mapping (Bedrock needs
 * every tool_use to keep its matching tool_result).
 */
import { describe, it, expect } from "vitest";
import { compactHistory } from "../prompts.js";
import type { Message } from "../../llm/client.js";

function toolResultMsg(id: string, outcome: string, snapshot: string): Message {
  return { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: `${outcome}\n\n${snapshot}` }] };
}
function assistantMsg(id: string): Message {
  return { role: "assistant", content: [{ type: "tool_use", id, name: "click", input: {} } as any] };
}

describe("compactHistory", () => {
  it("strips stale snapshots from old turns but keeps recent ones and ids", () => {
    const msgs: Message[] = [
      { role: "user", content: [{ type: "text", text: "Task: apply" }] }, // 0 — first
      assistantMsg("a"),
      toolResultMsg("a", "Filled email", "OLD SNAPSHOT lots of element lines ".repeat(50)),
      assistantMsg("b"),
      toolResultMsg("b", "Clicked next", "ANOTHER OLD SNAPSHOT ".repeat(50)),
      assistantMsg("c"),
      toolResultMsg("c", "Selected option", "CURRENT SNAPSHOT element lines"),
    ];

    const out = compactHistory(msgs, 2); // keep last 2 messages verbatim

    // First turn untouched
    expect((out[0].content as any)[0].text).toContain("Task: apply");

    // Old tool_result (index 2): snapshot stripped, outcome + id kept
    const old = (out[2].content as any)[0];
    expect(old.tool_use_id).toBe("a");
    expect(old.content).toContain("Filled email");
    expect(old.content).not.toContain("OLD SNAPSHOT");

    // Recent tool_result (index 6, within last 2): kept verbatim
    const recent = (out[6].content as any)[0];
    expect(recent.content).toContain("CURRENT SNAPSHOT");
  });

  it("returns short histories unchanged", () => {
    const msgs: Message[] = [
      { role: "user", content: [{ type: "text", text: "Task" }] },
      assistantMsg("a"),
      toolResultMsg("a", "Did thing", "snap"),
    ];
    expect(compactHistory(msgs, 6)).toEqual(msgs);
  });
});
