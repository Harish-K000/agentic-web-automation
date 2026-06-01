/**
 * Workspace Sandbox
 *
 * Explore mode may write SCRATCH probe artifacts (selectors found, network
 * shapes, overlay/shadow/virtual-scroll notes) — but only inside the run
 * workspace, and never with access to environment secrets. These guards enforce
 * that. NOTE: explore mode never EXECUTES model-generated code as the trusted
 * runtime — findings are converted to a semantic recipe and replayed
 * deterministically. These checks are defense-in-depth for the scratch path.
 */
/** Is `target` strictly inside `workspaceDir`? */
export declare function isPathInsideWorkspace(workspaceDir: string, target: string): boolean;
/** Throw if a scratch write target escapes the workspace. */
export declare function assertPathInsideWorkspace(workspaceDir: string, target: string): void;
/**
 * Scan scratch source for attempts to read secrets or write outside the
 * workspace. Returns the list of violations (empty = clean).
 */
export declare function scanScratchForViolations(source: string): string[];
/** True if the scratch source is safe to persist (no secret/fs-escape attempts). */
export declare function isScratchSafe(source: string): boolean;
