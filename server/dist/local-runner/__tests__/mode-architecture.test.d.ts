/**
 * Tests for the Webwright-style local-runner mode architecture:
 *   - mode parsing
 *   - mode-router state machine (auto / recipe / discover / repair / orchestrator)
 *   - workspace artifacts + redaction
 *   - per-run selection log path
 *   - safety policy (final submit, sensitive fields)
 *   - NO_NETWORK_CANDIDATES surfaces explicitly (not silent)
 *   - discovery runner writes artifacts + logs payloads, saves only if verified
 *
 * Browser + LLM are faked; the state machine and runners are exercised in full.
 */
export {};
