import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  isBedrockConfigured,
  getBedrockAuthMode,
  buildBearerConverseUrl,
  buildIamCredentials,
  parseConverseResponse,
  callBedrockWithBearer,
} from "../src/llm/bedrock.js";
import type { CallLLMParams } from "../src/llm/client.js";

// Keys this suite mutates — snapshot and restore so tests don't leak env.
const AWS_KEYS = [
  "AWS_BEARER_TOKEN_BEDROCK",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_REGION",
  "BEDROCK_MODEL",
] as const;

let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = {};
  for (const k of AWS_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of AWS_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

function baseParams(over: Partial<CallLLMParams> = {}): CallLLMParams {
  return {
    messages: [{ role: "user", content: "hello" }],
    system: [],
    tools: [],
    ...over,
  };
}

// ---------------------------------------------------------------------------
// isBedrockConfigured / getBedrockAuthMode
// ---------------------------------------------------------------------------

describe("isBedrockConfigured / auth mode", () => {
  it("is configured (bearer) when only AWS_BEARER_TOKEN_BEDROCK is set", () => {
    process.env.AWS_BEARER_TOKEN_BEDROCK = "bdrk-abc";
    expect(isBedrockConfigured()).toBe(true);
    expect(getBedrockAuthMode()).toBe("bearer");
  });

  it("is configured (iam) when AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY are set", () => {
    process.env.AWS_ACCESS_KEY_ID = "AKIA...";
    process.env.AWS_SECRET_ACCESS_KEY = "secret";
    expect(isBedrockConfigured()).toBe(true);
    expect(getBedrockAuthMode()).toBe("iam");
  });

  it("bearer token takes precedence over IAM keys", () => {
    process.env.AWS_BEARER_TOKEN_BEDROCK = "bdrk-abc";
    process.env.AWS_ACCESS_KEY_ID = "AKIA...";
    process.env.AWS_SECRET_ACCESS_KEY = "secret";
    expect(getBedrockAuthMode()).toBe("bearer");
  });

  it("is NOT configured when neither auth mode is set", () => {
    expect(isBedrockConfigured()).toBe(false);
    expect(getBedrockAuthMode()).toBe("none");
  });

  it("is NOT configured with only access key id (no secret)", () => {
    process.env.AWS_ACCESS_KEY_ID = "AKIA...";
    expect(isBedrockConfigured()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// buildIamCredentials (session token for temporary creds)
// ---------------------------------------------------------------------------

describe("buildIamCredentials", () => {
  it("includes sessionToken when AWS_SESSION_TOKEN is set", () => {
    process.env.AWS_ACCESS_KEY_ID = "AKIA...";
    process.env.AWS_SECRET_ACCESS_KEY = "secret";
    process.env.AWS_SESSION_TOKEN = "session-tok";
    const creds = buildIamCredentials();
    expect(creds.accessKeyId).toBe("AKIA...");
    expect(creds.secretAccessKey).toBe("secret");
    expect(creds.sessionToken).toBe("session-tok");
  });

  it("omits sessionToken when AWS_SESSION_TOKEN is not set", () => {
    process.env.AWS_ACCESS_KEY_ID = "AKIA...";
    process.env.AWS_SECRET_ACCESS_KEY = "secret";
    const creds = buildIamCredentials();
    expect(creds.sessionToken).toBeUndefined();
  });

  it("throws when IAM keys are missing", () => {
    expect(() => buildIamCredentials()).toThrow();
  });
});

// ---------------------------------------------------------------------------
// buildBearerConverseUrl
// ---------------------------------------------------------------------------

describe("buildBearerConverseUrl", () => {
  it("uses region and model id in the Converse path", () => {
    const url = buildBearerConverseUrl("eu-west-1", "us.anthropic.claude-sonnet-4-6");
    expect(url).toBe(
      "https://bedrock-runtime.eu-west-1.amazonaws.com/model/us.anthropic.claude-sonnet-4-6/converse"
    );
  });

  it("defaults region to us-east-1 when empty", () => {
    expect(buildBearerConverseUrl("", "m")).toContain("bedrock-runtime.us-east-1.amazonaws.com");
  });
});

// ---------------------------------------------------------------------------
// parseConverseResponse
// ---------------------------------------------------------------------------

describe("parseConverseResponse", () => {
  it("parses text + usage into an LLMResponse", () => {
    const data = {
      output: { message: { content: [{ text: "hi there" }] } },
      stopReason: "end_turn",
      usage: { inputTokens: 12, outputTokens: 5 },
    };
    const r = parseConverseResponse(data, "m");
    expect(r.content[0]).toEqual({ type: "text", text: "hi there" });
    expect(r.usage).toEqual({ input_tokens: 12, output_tokens: 5 });
    expect(r.stop_reason).toBe("end_turn");
    expect(r.model).toBe("m");
  });

  it("maps tool_use stop reason and tool blocks", () => {
    const data = {
      output: { message: { content: [{ toolUse: { toolUseId: "t1", name: "do", input: { a: 1 } } }] } },
      stopReason: "tool_use",
      usage: {},
    };
    const r = parseConverseResponse(data, "m");
    expect(r.stop_reason).toBe("tool_use");
    expect(r.content[0]).toMatchObject({ type: "tool_use", id: "t1", name: "do", input: { a: 1 } });
  });
});

// ---------------------------------------------------------------------------
// callBedrockWithBearer
// ---------------------------------------------------------------------------

describe("callBedrockWithBearer", () => {
  it("sends Authorization: Bearer and works without IAM env vars", async () => {
    // No IAM env vars set (cleared in beforeEach).
    process.env.AWS_REGION = "us-east-1";
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    const fakeFetch = async (url: string, init: any) => {
      seenUrl = url;
      seenHeaders = init.headers;
      return {
        ok: true,
        status: 200,
        text: async () => "",
        json: async () => ({
          output: { message: { content: [{ text: "ok" }] } },
          stopReason: "end_turn",
          usage: { inputTokens: 1, outputTokens: 1 },
        }),
      };
    };

    const r = await callBedrockWithBearer(baseParams({ model: "us.anthropic.claude-sonnet-4-6" }), "bdrk-secret-token", fakeFetch as any);

    expect(seenHeaders.Authorization).toBe("Bearer bdrk-secret-token");
    expect(seenUrl).toContain("bedrock-runtime.us-east-1.amazonaws.com");
    expect(seenUrl).toContain("us.anthropic.claude-sonnet-4-6/converse");
    expect(r.content[0]).toEqual({ type: "text", text: "ok" });
    expect(r.usage.input_tokens).toBe(1);
  });

  it("uses AWS_REGION and the model id in the Converse URL", async () => {
    process.env.AWS_REGION = "ap-southeast-2";
    let seenUrl = "";
    const fakeFetch = async (url: string) => {
      seenUrl = url;
      return { ok: true, status: 200, text: async () => "", json: async () => ({ output: { message: { content: [{ text: "x" }] } }, stopReason: "end_turn", usage: {} }) };
    };
    await callBedrockWithBearer(baseParams({ model: "anthropic.claude-3-haiku" }), "tok", fakeFetch as any);
    expect(seenUrl).toContain("ap-southeast-2");
    expect(seenUrl).toContain("anthropic.claude-3-haiku/converse");
  });

  it("never includes the token in thrown error messages", async () => {
    const TOKEN = "bdrk-super-secret-1234567890";
    const fakeFetch = async () => ({
      ok: false,
      status: 403,
      statusText: "Forbidden",
      text: async () => `access denied for ${TOKEN}`, // echo the token in the body
      json: async () => ({}),
    });
    let message = "";
    try {
      await callBedrockWithBearer(baseParams(), TOKEN, fakeFetch as any);
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).toContain("403");
    expect(message).not.toContain(TOKEN);
    expect(message).toContain("[REDACTED]");
  });

  it("redacts the token even when fetch itself throws with the token in the message", async () => {
    const TOKEN = "bdrk-throw-secret";
    const fakeFetch = async () => { throw new Error(`network blew up using ${TOKEN}`); };
    let message = "";
    try {
      await callBedrockWithBearer(baseParams(), TOKEN, fakeFetch as any);
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).not.toContain(TOKEN);
  });
});
