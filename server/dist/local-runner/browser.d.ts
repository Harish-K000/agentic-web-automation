import { CdpSession } from "./cdp.js";
import type { ToolResult } from "../agent/loop.js";
export interface LocalBrowserOptions {
    /**
     * Stealth mode: skip the detectable `Runtime.enable` CDP call (Runtime.evaluate
     * works without it) and add human-like mouse movement + delays before clicks.
     */
    stealth?: boolean;
}
export declare class LocalBrowser {
    private cdp;
    private screenshotSink?;
    private stealth;
    constructor(cdp: CdpSession, screenshotSink?: ((base64: string) => Promise<void> | void) | undefined, opts?: LocalBrowserOptions);
    init(): Promise<void>;
    executeTool(toolName: string, input: Record<string, any>): Promise<ToolResult>;
    private navigate;
    private readPage;
    private getPageText;
    private find;
    private formInput;
    private computer;
    private runScript;
    private verifyAction;
    private javascriptTool;
    private screenshot;
    private evaluate;
    private wait;
}
