import WebSocket from "ws";

export interface CdpTargetInfo {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

export class CdpSession {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (value: any) => void; reject: (err: Error) => void }>();

  constructor(webSocketDebuggerUrl: string) {
    this.ws = new WebSocket(webSocketDebuggerUrl);
    this.ws.on("message", (data) => this.onMessage(String(data)));
    this.ws.on("close", () => {
      for (const [, p] of this.pending) p.reject(new Error("CDP socket closed"));
      this.pending.clear();
    });
  }

  async ready(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve, reject) => {
      this.ws.once("open", () => resolve());
      this.ws.once("error", (err) => reject(err));
    });
  }

  async send<T = any>(method: string, params: Record<string, any> = {}): Promise<T> {
    await this.ready();
    const id = this.nextId++;
    const payload = JSON.stringify({ id, method, params });
    return await new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(payload, (err) => {
        if (err) {
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  close(): void {
    this.ws.close();
  }

  private onMessage(raw: string): void {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg.id) return;
    const pending = this.pending.get(msg.id);
    if (!pending) return;
    this.pending.delete(msg.id);
    if (msg.error) {
      pending.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
    } else {
      pending.resolve(msg.result);
    }
  }
}

/** Minimal fetch shape so callers can inject a fake in tests. */
type FetchLike = (url: string, init?: any) => Promise<{ ok: boolean; json: () => Promise<any> }>;

/**
 * Clear, actionable error when Chrome is not listening on the debug port.
 * The local runner ATTACHES to an existing Chrome (it never launches its own),
 * so the user must start Chrome with --remote-debugging-port themselves.
 */
export function formatChromeUnreachableError(debugPort: number): string {
  return [
    `Chrome is not running with --remote-debugging-port=${debugPort}.`,
    `Start Chrome with:`,
    `  chrome.exe --remote-debugging-port=${debugPort} --user-data-dir="D:\\Code\\Git\\job_apply\\chrome-local-agent"`,
    `(Use a real, VISIBLE Chrome window so you can watch the automation.)`,
  ].join("\n");
}

/**
 * Verify Chrome is reachable on the debug port and return its current targets.
 * Throws a formatted, actionable error if it cannot be reached.
 */
export async function preflightChrome(debugPort: number, fetchImpl?: FetchLike): Promise<CdpTargetInfo[]> {
  const doFetch = (fetchImpl ?? (globalThis.fetch as unknown as FetchLike));
  let res: { ok: boolean; json: () => Promise<any> };
  try {
    res = await doFetch(`http://127.0.0.1:${debugPort}/json/list`);
  } catch {
    throw new Error(formatChromeUnreachableError(debugPort));
  }
  if (!res.ok) throw new Error(formatChromeUnreachableError(debugPort));
  return (await res.json()) as CdpTargetInfo[];
}

/** Open a NEW visible Chrome tab for the given URL via /json/new. */
export async function createNewTab(debugPort: number, url: string, fetchImpl?: FetchLike): Promise<CdpTargetInfo> {
  const doFetch = (fetchImpl ?? (globalThis.fetch as unknown as FetchLike));
  const res = await doFetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(url)}`, { method: "PUT" });
  if (!res.ok) {
    throw new Error(`Failed to open a new Chrome tab for ${url} on port ${debugPort}. ${formatChromeUnreachableError(debugPort)}`);
  }
  return (await res.json()) as CdpTargetInfo;
}

/** Pick the first debuggable page target (visible tab) from a target list. */
export function pickPageTarget(targets: CdpTargetInfo[]): CdpTargetInfo | undefined {
  return targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl) ?? targets[0];
}

export async function createOrAttachTarget(debugPort: number, url?: string): Promise<CdpTargetInfo> {
  // Preflight first so an unreachable Chrome produces a clear, actionable error.
  const targets = await preflightChrome(debugPort);

  if (url) {
    // Reuse an existing tab that's already loaded on the target URL instead of
    // opening a new one that starts at about:blank (causing evidence gathering
    // to see an empty page before the real content loads).
    const existing = targets.find(
      (t) => t.type === "page" && t.webSocketDebuggerUrl && t.url === url
    );
    if (existing) return existing;
    return await createNewTab(debugPort, url);
  }

  const page = pickPageTarget(targets);
  if (!page || !page.webSocketDebuggerUrl) throw new Error("No debuggable Chrome page target found.");
  return page;
}
