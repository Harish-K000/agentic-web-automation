/**
 * Tests for the Chrome attach preflight (cdp.ts). The local runner never
 * launches its own browser — it attaches to an existing Chrome started with
 * --remote-debugging-port — so an unreachable Chrome must produce a clear,
 * actionable error and the chosen target must be a real page (not a hidden one).
 */

import { describe, it, expect } from "vitest";
import {
  formatChromeUnreachableError,
  preflightChrome,
  createNewTab,
  pickPageTarget,
  type CdpTargetInfo,
} from "../cdp.js";

const okFetch = (body: any) =>
  (async () => ({ ok: true, json: async () => body })) as any;

describe("formatChromeUnreachableError", () => {
  it("names the port and how to start Chrome", () => {
    const msg = formatChromeUnreachableError(9222);
    expect(msg).toContain("--remote-debugging-port=9222");
    expect(msg).toContain("Start Chrome with");
  });
});

describe("preflightChrome", () => {
  it("throws a formatted error when the fetch rejects (Chrome down)", async () => {
    const fetchImpl = (async () => { throw new Error("ECONNREFUSED"); }) as any;
    await expect(preflightChrome(9222, fetchImpl)).rejects.toThrow("--remote-debugging-port=9222");
  });

  it("throws a formatted error when /json/list returns non-ok", async () => {
    const fetchImpl = (async () => ({ ok: false, json: async () => [] })) as any;
    await expect(preflightChrome(9333, fetchImpl)).rejects.toThrow("--remote-debugging-port=9333");
  });

  it("returns the target list when Chrome is reachable", async () => {
    const targets: CdpTargetInfo[] = [
      { id: "1", type: "page", title: "Jobs", url: "https://x.com", webSocketDebuggerUrl: "ws://1" },
    ];
    const got = await preflightChrome(9222, okFetch(targets));
    expect(got).toEqual(targets);
  });
});

describe("createNewTab", () => {
  it("returns the new visible tab target info", async () => {
    const target: CdpTargetInfo = { id: "new", type: "page", title: "", url: "https://x.com/job/1", webSocketDebuggerUrl: "ws://new" };
    const got = await createNewTab(9222, "https://x.com/job/1", okFetch(target));
    expect(got.url).toBe("https://x.com/job/1");
  });

  it("throws (with start-Chrome hint) when the new-tab request fails", async () => {
    const fetchImpl = (async () => ({ ok: false, json: async () => ({}) })) as any;
    await expect(createNewTab(9222, "https://x.com", fetchImpl)).rejects.toThrow("--remote-debugging-port=9222");
  });
});

describe("pickPageTarget", () => {
  it("prefers a page-type target with a debugger URL over background targets", () => {
    const targets: CdpTargetInfo[] = [
      { id: "bg", type: "service_worker", title: "sw", url: "chrome-extension://x", webSocketDebuggerUrl: "ws://bg" },
      { id: "pg", type: "page", title: "Tab", url: "https://x.com", webSocketDebuggerUrl: "ws://pg" },
    ];
    expect(pickPageTarget(targets)?.id).toBe("pg");
  });
});
