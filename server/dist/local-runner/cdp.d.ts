export interface CdpTargetInfo {
    id: string;
    type: string;
    title: string;
    url: string;
    webSocketDebuggerUrl?: string;
}
export declare class CdpSession {
    private ws;
    private nextId;
    private pending;
    constructor(webSocketDebuggerUrl: string);
    ready(): Promise<void>;
    send<T = any>(method: string, params?: Record<string, any>): Promise<T>;
    close(): void;
    private onMessage;
}
/** Minimal fetch shape so callers can inject a fake in tests. */
type FetchLike = (url: string, init?: any) => Promise<{
    ok: boolean;
    json: () => Promise<any>;
}>;
/**
 * Clear, actionable error when Chrome is not listening on the debug port.
 * The local runner ATTACHES to an existing Chrome (it never launches its own),
 * so the user must start Chrome with --remote-debugging-port themselves.
 */
export declare function formatChromeUnreachableError(debugPort: number): string;
/**
 * Verify Chrome is reachable on the debug port and return its current targets.
 * Throws a formatted, actionable error if it cannot be reached.
 */
export declare function preflightChrome(debugPort: number, fetchImpl?: FetchLike): Promise<CdpTargetInfo[]>;
/** Open a NEW visible Chrome tab for the given URL via /json/new. */
export declare function createNewTab(debugPort: number, url: string, fetchImpl?: FetchLike): Promise<CdpTargetInfo>;
/** Pick the first debuggable page target (visible tab) from a target list. */
export declare function pickPageTarget(targets: CdpTargetInfo[]): CdpTargetInfo | undefined;
export declare function createOrAttachTarget(debugPort: number, url?: string): Promise<CdpTargetInfo>;
export {};
