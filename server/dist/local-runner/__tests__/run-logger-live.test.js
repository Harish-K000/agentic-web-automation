import { mkdtemp, readFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { describe, expect, it } from "vitest";
import { RunLogger, sanitizeForRunLog } from "../run-logger.js";
describe("RunLogger live observability", () => {
    it("writes live status, payloads, and issues as redacted local artifacts", async () => {
        const base = await mkdtemp(join(tmpdir(), "run-logger-"));
        const logger = new RunLogger(base, "test task", "https://example.test");
        await logger.init();
        await logger.updateLive({
            status: "running",
            step: 2,
            phase: "action:FillField",
            usage: { inputTokens: 123, outputTokens: 45, apiCalls: 2 },
            toolCalls: 3,
            model: "test-model",
        });
        await logger.recordPayload({
            type: "llm_request",
            messages: [{ role: "user", content: "hello" }],
            usage: { inputTokens: 12, outputTokens: 3 },
            apiKey: "must-not-log",
            image: { source: { data: "a".repeat(1200) } },
        });
        await logger.recordIssue({
            type: "tool_error",
            errorCode: "VALUE_NOT_COMMITTED",
            appPassword: "must-not-log",
        });
        const live = JSON.parse(await readFile(join(logger.dir, "live.json"), "utf8"));
        expect(live.step).toBe(2);
        expect(live.usage.inputTokens).toBe(123);
        expect(live.toolCalls).toBe(3);
        const payload = await readFile(join(logger.dir, "payloads.jsonl"), "utf8");
        expect(payload).toContain("llm_request");
        expect(payload).toContain("\"inputTokens\":12");
        expect(payload).toContain("[redacted]");
        expect(payload).not.toContain("must-not-log");
        expect(payload).toContain("base64 omitted");
        const issues = await readFile(join(logger.dir, "issues.jsonl"), "utf8");
        expect(issues).toContain("VALUE_NOT_COMMITTED");
        expect(issues).not.toContain("must-not-log");
    });
    it("does not redact normal blocker errorCode fields", () => {
        expect(sanitizeForRunLog({ errorCode: "LOOP_GUARD_STOPPED" })).toEqual({
            errorCode: "LOOP_GUARD_STOPPED",
        });
    });
});
