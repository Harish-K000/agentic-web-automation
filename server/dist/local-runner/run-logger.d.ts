export interface LocalRunLog {
    task: string;
    url?: string;
    startTime: string;
    endTime?: string;
    status: string;
    model?: string;
    usage: {
        inputTokens: number;
        outputTokens: number;
        apiCalls: number;
    };
    turns: any[];
    analysis?: any;
}
export interface UsageTotals {
    inputTokens: number;
    outputTokens: number;
    apiCalls: number;
}
export interface LiveRunStatus {
    status?: string;
    step?: number;
    phase?: string;
    engine?: string;
    toolCalls?: number;
    model?: string;
    usage?: UsageTotals;
    message?: string;
}
export type RunPayloadEvent = Record<string, any>;
export type RunIssueEvent = Record<string, any>;
export declare class RunLogger {
    readonly dir: string;
    private screenshotCount;
    private log;
    private live;
    private readonly startMs;
    constructor(baseDir: string, task: string, url?: string);
    init(): Promise<void>;
    saveScreenshot(base64: string): Promise<void>;
    complete(params: {
        status: string;
        model?: string;
        usage: LocalRunLog["usage"];
        turns: any[];
        analysis?: any;
    }): Promise<void>;
    updateLive(patch: LiveRunStatus): Promise<void>;
    recordPayload(event: RunPayloadEvent): Promise<void>;
    recordIssue(event: RunIssueEvent): Promise<void>;
    recordEvent(event: Record<string, any>): Promise<void>;
    private flush;
    private flushLive;
    private appendJsonl;
    private writeReplayArtifacts;
}
export declare function analyzeTurns(turns: any[]): any;
/**
 * Render the Phase 7 metrics block for the run summary. Stable text format
 * so it can be diff'd between runs.
 */
export declare function formatMetricsSummary(usage: {
    inputTokens: number;
    outputTokens: number;
    apiCalls: number;
}, analysis: any): string;
/**
 * Redact secrets and very large binary blobs before writing local observability
 * files. Text prompts/tool payloads are otherwise preserved so failed runs can
 * be debugged from payloads.jsonl.
 */
export declare function sanitizeForRunLog(value: any, key?: string): any;
