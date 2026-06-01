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

import { resolve, relative, isAbsolute } from "path";

/** Is `target` strictly inside `workspaceDir`? */
export function isPathInsideWorkspace(workspaceDir: string, target: string): boolean {
  const base = resolve(workspaceDir);
  const abs = isAbsolute(target) ? resolve(target) : resolve(base, target);
  const rel = relative(base, abs);
  // Inside iff the relative path doesn't escape and isn't absolute.
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/** Throw if a scratch write target escapes the workspace. */
export function assertPathInsideWorkspace(workspaceDir: string, target: string): void {
  if (!isPathInsideWorkspace(workspaceDir, target)) {
    throw new Error(`Sandbox violation: scratch write outside workspace is not allowed (${target}).`);
  }
}

const SECRET_PATTERNS: RegExp[] = [
  /process\.env\b/,
  /\bos\.environ\b/,
  /AWS_BEARER_TOKEN_BEDROCK/,
  /AWS_SECRET_ACCESS_KEY/,
  /AWS_SESSION_TOKEN/,
  /GMAIL_IMAP_APP_PASSWORD/,
  /QWEN[_A-Z]*KEY/i,
  /ANTHROPIC_API_KEY/,
  /document\.cookie/,
  /authorization\s*:/i,
];

const FS_ESCAPE_PATTERNS: RegExp[] = [
  /require\(\s*['"]fs['"]\s*\)/,
  /from\s+['"]fs['"]/,
  /child_process/,
  /\.\.[\\/]/, // parent-dir traversal
];

/**
 * Scan scratch source for attempts to read secrets or write outside the
 * workspace. Returns the list of violations (empty = clean).
 */
export function scanScratchForViolations(source: string): string[] {
  const violations: string[] = [];
  for (const re of SECRET_PATTERNS) {
    if (re.test(source)) violations.push(`secret-access:${re.source}`);
  }
  for (const re of FS_ESCAPE_PATTERNS) {
    if (re.test(source)) violations.push(`fs-escape:${re.source}`);
  }
  return violations;
}

/** True if the scratch source is safe to persist (no secret/fs-escape attempts). */
export function isScratchSafe(source: string): boolean {
  return scanScratchForViolations(source).length === 0;
}
