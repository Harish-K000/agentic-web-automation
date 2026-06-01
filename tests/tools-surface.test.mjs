/**
 * Asserts that getToolsForUrl exposes ONLY the four high-level browser tools.
 * This is the acceptance criterion for the browser-agent refactor:
 * the outer LLM must not see any low-level browser tools.
 */
import assert from "node:assert/strict";
import { getToolsForUrl } from "../src/tools/definitions.js";

const EXPECTED = [
  "browser_run_task",
  "browser_continue",
  "browser_status",
  "browser_stop",
];

const actual = getToolsForUrl("https://workday.wd5.myworkdayjobs.com/en-US/Workday/job/x").map((t) => t.name);

assert.deepEqual(
  actual,
  EXPECTED,
  `getToolsForUrl must expose exactly [${EXPECTED.join(", ")}] — got [${actual.join(", ")}]`
);

console.log("✓ getToolsForUrl exposes exactly the 4 high-level tools:", actual.join(", "));
