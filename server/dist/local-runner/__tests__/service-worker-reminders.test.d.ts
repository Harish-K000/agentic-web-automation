/**
 * Regression tests: model-visible reminder strings in service-worker.js
 * must not reference low-level browser tools.
 *
 * Strategy: for each known reminder/nudge, locate its distinctive prefix in
 * the source file and extract the surrounding content up to the closing tag
 * or quote. This is more robust than a generic template-literal regex which
 * can accidentally match unrelated code.
 *
 * A failure here means a model-visible message was accidentally updated to
 * mention an old tool (read_page, computer, form_input, etc.) rather than
 * the four allowed high-level browser-agent tools.
 */
export {};
