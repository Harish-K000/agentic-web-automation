/**
 * browser/cdp.ts — the single browser transport.
 *
 * Attaches to a Chrome started with --remote-debugging-port (we never launch
 * our own — the user runs a real, visible Chrome so the automation can be
 * watched).
 *
 * Surface:
 *   send(method, params)   raw CDP call
 *   evaluate(expression)   Runtime.evaluate, throws on page error
 *   navigate(url)          Page.navigate + readyState wait
 *   frames()               flat list of frame IDs from Page.getFrameTree
 */

import WebSocket from "ws";

// ---------------------------------------------------------------------------
// CdpLike — the minimal surface perception + action need
// ---------------------------------------------------------------------------

export interface CdpLike {
  send<T = any>(method: string, params?: Record<string, any>): Promise<T>;
}

// ---------------------------------------------------------------------------
// Raw WebSocket CDP session (self-contained — no external import)
// ---------------------------------------------------------------------------

export interface CdpTargetInfo {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

class CdpSession implements CdpLike {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

  constructor(wsUrl: string) {
    this.ws = new WebSocket(wsUrl);
    this.ws.on("message", (data) => this.onMessage(String(data)));
    this.ws.on("close", () => {
      for (const [, p] of this.pending) p.reject(new Error("CDP socket closed"));
      this.pending.clear();
    });
  }

  async ready(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve, reject) => {
      this.ws.once("open", resolve);
      this.ws.once("error", reject);
    });
  }

  send<T = any>(method: string, params: Record<string, any> = {}): Promise<T> {
    return new Promise<T>(async (resolve, reject) => {
      await this.ready().catch(reject);
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }), (err) => {
        if (err) { this.pending.delete(id); reject(err); }
      });
    });
  }

  close(): void {
    this.ws.close();
  }

  private onMessage(raw: string): void {
    let msg: any;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg.id) return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
    else p.resolve(msg.result);
  }
}

// ---------------------------------------------------------------------------
// Target discovery helpers
// ---------------------------------------------------------------------------

type FetchLike = (url: string, init?: any) => Promise<{ ok: boolean; json: () => Promise<any> }>;

export function formatChromeUnreachableError(port: number): string {
  return [
    `Chrome is not running with --remote-debugging-port=${port}.`,
    `Start it with:`,
    `  chrome.exe --remote-debugging-port=${port} --user-data-dir=<dir>`,
  ].join("\n");
}

async function fetchTargets(port: number, fetchImpl?: FetchLike): Promise<CdpTargetInfo[]> {
  const doFetch = fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  let res: { ok: boolean; json: () => Promise<any> };
  try {
    res = await doFetch(`http://127.0.0.1:${port}/json/list`);
  } catch {
    throw new Error(formatChromeUnreachableError(port));
  }
  if (!res.ok) throw new Error(formatChromeUnreachableError(port));
  return (await res.json()) as CdpTargetInfo[];
}

async function openNewTab(port: number, url: string, fetchImpl?: FetchLike): Promise<CdpTargetInfo> {
  const doFetch = fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const res = await doFetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: "PUT" });
  if (!res.ok) throw new Error(`Failed to open new tab on port ${port}`);
  return (await res.json()) as CdpTargetInfo;
}

// ---------------------------------------------------------------------------
// CdpBrowser — the public API
// ---------------------------------------------------------------------------

export interface AttachOptions {
  debugPort?: number;
  url?: string;
}

export class CdpBrowser implements BrowserSession {
  private constructor(
    private readonly session: CdpSession,
    public readonly target: CdpTargetInfo,
  ) {}

  static async attach(opts: AttachOptions = {}): Promise<CdpBrowser> {
    const port = opts.debugPort ?? 9222;
    const targets = await fetchTargets(port);

    let target: CdpTargetInfo | undefined;
    if (opts.url) {
      target = targets.find((t) => t.type === "page" && t.url === opts.url);
      if (!target) target = await openNewTab(port, opts.url);
    } else {
      target = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl) ?? targets[0];
    }
    if (!target?.webSocketDebuggerUrl) {
      throw new Error(`No debuggable Chrome tab found on port ${port}`);
    }

    const session = new CdpSession(target.webSocketDebuggerUrl);
    await session.ready();
    const browser = new CdpBrowser(session, target);
    await browser.enableDomains();
    return browser;
  }

  /** Use a raw session directly (for tests that pass a Playwright CDPSession). */
  static fromRawSession(session: CdpLike): CdpBrowser {
    return new CdpBrowser(session as any, { id: "raw", type: "page", title: "", url: "" });
  }

  private async enableDomains(): Promise<void> {
    // Enable ONLY the domains whose *command methods* need it. We consume zero CDP
    // events — onMessage() drops every message without an `id` — so any `*.enable`
    // that exists purely to deliver events buys us nothing but fingerprint surface.
    //
    // Deliberately NOT enabled:
    //   - Runtime.enable — the well-known CDP detection vector (DataDome/Kasada
    //     fingerprint it). Runtime.evaluate / callFunctionOn / releaseObject are
    //     command methods that work WITHOUT enable; enable only turns on Runtime
    //     *events* (executionContextCreated, …) which we never read.
    //   - DOMSnapshot.enable — no DOMSnapshot.* method is ever called (dead).
    //
    // Kept: Accessibility (getFullAXTree needs it), DOM (resolveNode/getBoxModel/
    // scrollIntoViewIfNeeded), Page (navigate/getFrameTree).
    await Promise.all([
      this.send("Page.enable").catch(() => {}),
      this.send("DOM.enable").catch(() => {}),
      this.send("Accessibility.enable").catch(() => {}),
    ]);
  }

  send<T = any>(method: string, params: Record<string, any> = {}): Promise<T> {
    return this.session.send<T>(method, params);
  }

  async evaluate<T = any>(expression: string): Promise<T> {
    const res = await this.session.send<any>("Runtime.evaluate", {
      expression, returnByValue: true, awaitPromise: true,
    });
    if (res?.exceptionDetails) {
      const d = res.exceptionDetails;
      throw new Error(d.text ?? d.exception?.description ?? "Runtime.evaluate failed");
    }
    return res?.result?.value as T;
  }

  async navigate(url: string): Promise<void> {
    await this.send("Page.navigate", { url });
    await this.waitForLoad();
  }

  private async waitForLoad(timeoutMs = 15000): Promise<void> {
    return waitForReadyState(this, timeoutMs);
  }

  async frames(): Promise<string[]> {
    const tree = await this.send<{ frameTree: FrameTree }>("Page.getFrameTree");
    return flattenFrameIds(tree.frameTree);
  }

  async url(): Promise<string> {
    return (await this.evaluate<string>("location.href").catch(() => "")) || this.target.url;
  }

  async title(): Promise<string> {
    return (await this.evaluate<string>("document.title").catch(() => "")) || "";
  }

  close(): void {
    if (this.session instanceof CdpSession) this.session.close();
  }
}

export interface BrowserSession extends CdpLike {
  evaluate<T = any>(expression: string): Promise<T>;
  navigate(url: string): Promise<void>;
  frames(): Promise<string[]>;
  url(): Promise<string>;
  title(): Promise<string>;
  close(): void;
}

export interface FrameTree {
  frame: { id: string };
  childFrames?: FrameTree[];
}

/** Flatten a Page.getFrameTree result to a depth-first list of frame IDs. */
export function flattenFrameIds(tree: FrameTree): string[] {
  const ids: string[] = [];
  (function walk(n: FrameTree) {
    ids.push(n.frame.id);
    for (const c of n.childFrames ?? []) walk(c);
  })(tree);
  return ids;
}

/**
 * Poll document.readyState until "interactive"/"complete" or timeout. Shared by
 * CdpBrowser.navigate and the agent loop (which only holds a raw CdpLike). Note:
 * this only waits for the document — SPA hydration needs a separate settle step
 * (see waitForSpaSettle in the loop), so do NOT fold that into this helper.
 */
export async function waitForReadyState(cdp: CdpLike, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await cdp.send<any>("Runtime.evaluate", {
        expression: "document.readyState",
        returnByValue: true,
      });
      const state = res?.result?.value;
      if (state === "complete" || state === "interactive") return;
    } catch { /* ignore */ }
    await sleep(150);
  }
}

/**
 * Resolve once the DOM has been quiet (no mutations) for `quietMs`, or after
 * `timeoutMs` regardless. Backs read_state({ wait_ms }) so a snapshot taken right
 * after a remote typeahead search waits for the results to render. Best-effort:
 * a MutationObserver runs in-page and resolves a promise we await.
 */
export async function waitForDomSettle(cdp: CdpLike, timeoutMs = 2000, quietMs = 350): Promise<void> {
  const expr = `new Promise((resolve) => {
    let timer = setTimeout(done, ${quietMs});
    let obs;
    try {
      obs = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(done, ${quietMs}); });
      obs.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    } catch (e) {}
    const hard = setTimeout(done, ${timeoutMs});
    function done() { clearTimeout(timer); clearTimeout(hard); if (obs) obs.disconnect(); resolve(true); }
  })`;
  try {
    await cdp.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  } catch {
    // best-effort — fall through with no wait
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
