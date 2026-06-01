/**
 * Browser Agent — Shared Types
 *
 * All types used across the orchestrator, adapters, perception, execution, and
 * verification layers.  Pure data — no runtime dependencies.
 */

// ---------------------------------------------------------------------------
// Platform detection
// ---------------------------------------------------------------------------

export type Platform = "workday" | "greenhouse" | "lever" | "ashby" | "icims" | "smartrecruiters" | "generic";

// ---------------------------------------------------------------------------
// Semantic actions (the only vocabulary the orchestrator plans in)
// ---------------------------------------------------------------------------

export type SemanticActionType =
  | "StartApplication"        // open the apply flow / dismiss start-overlay
  | "FillField"               // fill a text / date / number field
  | "SelectOption"            // pick from a dropdown/combobox
  | "SelectOptionPath"        // pick nested option: ["Parent", "Child"]
  | "SearchPromptAndSelect"   // type search text → Enter → wait → pick result
  | "UploadFile"              // attach a file to a file-input
  | "ClickPrimaryAction"      // Save and Continue / Next / Submit
  | "DismissOverlay"          // close a blocking modal/popover
  | "SubmitStep"              // final submit confirmation
  | "WaitForEmailVerification"// poll Gmail for an OTP code or magic link
  | "AskUser"                 // surface a question to the caller
  | "StopWithBlocker";        // structured stop — cannot proceed autonomously

export interface SemanticAction {
  type: SemanticActionType;
  /** The visible label or ARIA label of the target field/button. */
  fieldLabel?: string;
  /** The value to fill, option to select, or button label to click. */
  value?: string;
  /** For SearchPromptAndSelect: a short distinctive search query (not full value). */
  searchText?: string;
  /** For SelectOptionPath: the ordered chain of ancestor→child option labels. */
  optionPath?: string[];
  /** For UploadFile: absolute path to the file. */
  filePath?: string;
  /** For AskUser / StopWithBlocker. */
  blocker?: BlockerInfo;
}

// ---------------------------------------------------------------------------
// Error taxonomy
// ---------------------------------------------------------------------------

export type BlockerErrorCode =
  | "OVERLAY_BLOCKING"
  | "VIRTUAL_OPTION_NOT_FOUND"
  | "AMBIGUOUS_MATCH"
  | "VALUE_NOT_COMMITTED"
  | "REMOTE_SEARCH_NO_RESULTS"
  | "AUTH_REQUIRED"
  | "USER_INPUT_REQUIRED"
  | "FINAL_SUBMIT_CONFIRMATION_REQUIRED"
  | "LOOP_GUARD_STOPPED"
  | "CLOSED_SHADOW_UNSUPPORTED"
  | "EMAIL_CREDENTIALS_REQUIRED"
  | "EMAIL_NOT_FOUND"
  | "EMAIL_AMBIGUOUS"
  // Sensitive-data & mode-router codes
  | "SENSITIVE_DATA_REQUIRED"
  | "NO_TRUSTED_RECIPE"
  | "DISCOVERY_FAILED"
  | "REPAIR_FAILED"
  | "NO_NETWORK_CANDIDATES"
  | "POLICY_BLOCKED"
  | "AMBIGUOUS_CHOICE"
  // Widget engine codes
  | "UNKNOWN_WIDGET_PATTERN"
  | "HIERARCHICAL_NAV_FAILED"
  // Autopilot navigator codes
  | "NAVIGATOR_STUCK";

export interface BlockerInfo {
  errorCode: BlockerErrorCode;
  message: string;
  /** The field label that is blocked (if applicable). */
  field?: string;
  /** Top candidates when fuzzy match is ambiguous. */
  candidates?: FuzzyCandidate[];
  /** Redacted email candidate summaries (for EMAIL_AMBIGUOUS). */
  emailCandidates?: EmailCandidateSummary[];
}

/** Redacted summary of a candidate verification email — never includes body/OTP. */
export interface EmailCandidateSummary {
  /** ISO timestamp the email was received. */
  receivedAt: string;
  /** Sender domain only (local-part redacted). */
  senderDomain: string;
  /** Subject line. */
  subject: string;
  /** Confidence score 0..1 from the ranker. */
  confidence: number;
}

export interface FuzzyCandidate {
  text: string;
  score: number;
  /** aria-posinset position in a virtualized list (if known). */
  pos?: number;
}

// ---------------------------------------------------------------------------
// Active layer (output of the perception pipeline)
// ---------------------------------------------------------------------------

export interface ActiveLayer {
  url: string;
  title: string;
  /** Short hash of field-label+type list — stable across DOM ref churns. */
  fingerprint: string;
  platform: Platform;
  /** True when a modal/popover is blocking the background page. */
  hasOverlay: boolean;
  overlayType?: "modal" | "dialog" | "popover" | "portal" | "top-layer";
  overlayTitle?: string;
  /** Interactive fields in the active layer (overlay scope when hasOverlay=true). */
  fields: FieldNode[];
  /** Interactive buttons in the active layer. */
  buttons: ButtonNode[];
  /** Detected step heading, e.g. "My Information". */
  stepTitle?: string;
  stepNumber?: number;
  totalSteps?: number;
  requiredMissing: number;
  requiredFilled: number;
  /** The primary advance button (Save and Continue / Next). */
  submitButton?: ButtonNode;
  /** Raw DOM text from read_page — not forwarded to outer LLM. */
  rawDom?: string;
}

export interface FieldNode {
  ref: string;
  widgetId?: string;
  label: string;
  /** Widget type: text | select | checkbox | radio | workday_multiselect | workday_prompt | ... */
  type: string;
  required: boolean;
  value: string;
  selected: string[];
  disabled: boolean;
  /** True when the option list is ReactVirtualized or otherwise partially-rendered. */
  isVirtualized?: boolean;
  /** Total option count from aria-setsize (only when list is open/virtualized). */
  totalOptions?: number;
  placeholder?: string;
  /** Workday data-automation-id, useful for reliable targeting. */
  automationId?: string;
}

export interface ButtonNode {
  ref: string;
  label: string;
  type?: string;
  isPrimary?: boolean;
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

export interface VerificationResult {
  ok: boolean;
  evidence: string;
  errorType?: BlockerErrorCode;
}

// ---------------------------------------------------------------------------
// Low-level tool execution bridge
// ---------------------------------------------------------------------------

export interface LowLevelToolResult {
  success: boolean;
  output?: any;
  error?: string;
  screenshot?: { data: string; mediaType: string };
}

/** The callback that routes low-level tool calls to the Chrome extension or CDP. */
export type ExecuteToolFn = (
  toolName: string,
  input: Record<string, any>
) => Promise<LowLevelToolResult>;

// ---------------------------------------------------------------------------
// Orchestrator API
// ---------------------------------------------------------------------------

/** Passed back from WidgetResolver.resolveSearchPrompt / resolveWidget. */
export interface WidgetResolveOutcome {
  ok: boolean;
  selectedText?: string;
  errorCode?: string;
  candidates?: Array<{ label: string; value: string; score: number }>;
  suggestedNextAction?: string;
}

/**
 * Injected by engine-runner when the Playwright engine is active.
 * Lets the orchestrator delegate search-prompt / typeahead resolution
 * to the Click+Catch+Learn flow without exposing Playwright internals.
 * Returns null → caller falls back to CDP/extension path.
 */
export interface WidgetResolver {
  resolveSearchPrompt(opts: {
    fieldRef: string;
    fieldLabel: string;
    targetValue: string;
    searchText?: string;
    platform: Platform;
    /** Optional WorkdayFieldIntent — used to select the matching policy. */
    intent?: WorkdayFieldIntent | "other";
  }): Promise<WidgetResolveOutcome | null>;

  /**
   * Generic widget resolution: classifies the widget at runtime, dispatches
   * to the appropriate resolver (flat_select, hierarchical_select,
   * remote_search_select, etc.), and returns the result.
   * Returns null when the Playwright engine is not available — the caller
   * falls back to the CDP/adapter path.
   */
  resolveWidget?(opts: {
    fieldRef: string;
    fieldLabel: string;
    targetValue: string;
    searchText?: string;
    platform: Platform;
    intent?: WorkdayFieldIntent | "other";
    parentHints?: string[];
  }): Promise<WidgetResolveOutcome | null>;
}

export interface OrchestratorParams {
  task: string;
  url?: string;
  context?: string;
  executeTool: ExecuteToolFn;
  /** Flat profile key→value map for field intent resolution. */
  profile?: Record<string, any>;
  maxSteps?: number;
  signal?: AbortSignal;
  onStep?: (event: StepEvent) => void;
  /**
   * Optional email-verification provider (Gmail IMAP). Injected by the runtime
   * so the orchestrator stays engine-agnostic and unit-testable. Returns an OTP
   * code or magic link, or a structured blocker.
   */
  emailVerifier?: EmailVerifier;
  /**
   * Optional Playwright-native snapshot function. When provided, the orchestrator
   * calls this instead of buildActiveSnapshot(executeTool) for perception.
   * Injected by engine-runner when using the Playwright engine so the
   * orchestrator benefits from Playwright ARIA/role locators rather than the
   * page-side JS extraction script.
   */
  snapshotFn?: (rootSel?: string) => Promise<ActiveLayer>;
  /**
   * Optional Playwright-backed widget resolver for Click+Catch+Learn.
   * When provided, search-prompt fields (school/company/degree on Workday)
   * are resolved via network interception rather than DOM scraping.
   * Returns null for a field → falls back to the legacy CDP/extension path.
   */
  widgetResolver?: WidgetResolver;
  /**
   * Whether the runtime is permitted to click a FINAL submit button.
   * Default false: a final submit returns FINAL_SUBMIT_CONFIRMATION_REQUIRED.
   * Set true only when the profile/context grants explicit auto-submit.
   * "Next" / "Save and Continue" advances are always allowed regardless.
   */
  allowFinalSubmit?: boolean;
}

/** Hints passed to the email verifier, derived from task context + current page. */
export interface EmailVerificationHints {
  company?: string;
  jobTitle?: string;
  platform?: string;
  applicationUrl?: string;
  expectedSenderDomain?: string;
  sessionStart: Date;
}

export interface EmailVerificationResult {
  status: "selected" | "blocked";
  code?: string;
  link?: string;
  kind?: "code" | "link";
  blocker?: BlockerInfo;
}

export type EmailVerifier = (
  hints: EmailVerificationHints
) => Promise<EmailVerificationResult>;

export interface StepEvent {
  step: number;
  type: "perception" | "action" | "verification" | "blocker" | "complete";
  action?: SemanticAction;
  result?: string;
  layer?: Partial<ActiveLayer>;
}

export interface OrchestratorResult {
  status: "complete" | "blocked" | "max_steps" | "error" | "cancelled";
  answer: string;
  steps: number;
  blocker?: BlockerInfo;
}

// ---------------------------------------------------------------------------
// Recipes (Webwright-style reusable parameterized scripts)
// ---------------------------------------------------------------------------

export interface Recipe {
  id: string;
  platform: Platform;
  flow: string;
  /** Stable fingerprint of the step (based on required-field intents, not URL). */
  stepFingerprint: string;
  actions: RecipeAction[];
  successCount: number;
  failCount: number;
  lastUsed: number;
  // ── Trust metadata (set when a discovery/repair run verifies the recipe) ──
  /** Explicitly trusted for local reuse after a passing verification run. */
  trustedForLocalUse?: boolean;
  /** Epoch ms of the last passing verification. */
  lastVerifiedAt?: number;
  /** Human-readable verifier summary from the last verification. */
  verificationSummary?: string;
  /** Model that first generated this recipe. */
  createdByModel?: string;
  /** Model that last patched this recipe (repair). */
  updatedByModel?: string;
  /** Model/verifier confidence 0..1; decays on failure. */
  confidence?: number;
}

export interface RecipeAction {
  type: SemanticActionType;
  /** Semantic intent key, e.g. "firstName", "phone.countryCode". */
  fieldIntent?: string;
  /** Literal value (for non-profile-bound actions). */
  value?: string;
  /** Short search text for SearchPromptAndSelect. */
  searchText?: string;
  /** Ordered ancestor→child labels for SelectOptionPath nested menus. */
  optionPath?: string[];
  /** Literal file path — ONLY for UploadFile actions with no fieldIntent. */
  filePath?: string;
  /**
   * When true, a missing target field is skipped instead of failing. When
   * false/absent, a required recipe action whose field is absent is a failure.
   */
  optional?: boolean;
}

// ---------------------------------------------------------------------------
// Loop guard
// ---------------------------------------------------------------------------

export interface LoopGuardEntry {
  /** Hash of (url + active-layer fingerprint). */
  layerKey: string;
  /** Hash of (SemanticAction type + fieldLabel + value). */
  actionKey: string;
  failCount: number;
  lastErrorCode?: BlockerErrorCode;
}

// ---------------------------------------------------------------------------
// Workday adapter helpers
// ---------------------------------------------------------------------------

/** Field classification returned by the Workday adapter. */
export type WorkdayFieldIntent =
  | "firstName"
  | "lastName"
  | "middleName"
  | "preferredName"
  | "email"
  | "addressLine1"
  | "addressLine2"
  | "city"
  | "state"
  | "country"
  | "postalCode"
  | "phoneCountryCode"
  | "phoneNumber"
  | "phoneExtension"
  | "phoneDeviceType"
  | "howDidYouHear"
  | "isPreviousWorker"
  | "linkedin"
  | "website"
  | "resume"
  | "coverLetter"
  | "school"
  | "degree"
  | "fieldOfStudy"
  | "graduationDate"
  | "company"
  | "jobTitle"
  | "startDate"
  | "endDate"
  | "currentlyWorking"
  | "workDescription"
  | "workAuthStatus"
  | "requireSponsorship"
  | "veteranStatus"
  | "disabilityStatus"
  | "gender"
  | "ethnicity"
  | "legallyAuthorized"
  | "visaType"
  | "other";

// ---------------------------------------------------------------------------
// Widget classification types
// ---------------------------------------------------------------------------

/** All classified widget types supported by the engine. */
export type WidgetType =
  | "text"
  | "masked_text"
  | "date"
  | "flat_select"
  | "remote_search_select"
  | "hierarchical_select"
  | "virtualized_select"
  | "multi_select_chips"
  | "radio_group"
  | "checkbox_group"
  | "file_upload"
  | "iframe_field"
  | "shadow_field"
  | "overlay_modal"
  | "progressive_disclosure"
  | "captcha_blocker"
  | "unknown";

/**
 * Compact evidence packet describing a single field/widget for classification.
 * Never includes full page content — only the widget-local signals.
 */
export interface WidgetEvidence {
  fieldLabel: string;
  fieldIntent?: string;
  required: boolean;
  currentValue: string;
  input: {
    id?: string;
    role?: string;
    ariaExpanded?: string;
    ariaControls?: string;
    ariaActivedescendant?: string;
    dataAutomationId?: string;
    dataAutomationLabel?: string;
    dataUxiWidgetType?: string;
    dataUxiElementId?: string;
    dataUxiMultiselectId?: string;
  };
  overlay: {
    visible: boolean;
    role?: string;
    portalRoot?: string;
    listSelector?: string;
    hasBackButton: boolean;
    mountedOptionCount: number;
    ariaSetsize?: number;
    isReactVirtualized: boolean;
  };
  optionSamples: Array<{
    text: string;
    role?: string;
    dataAutomationId?: string;
    dataAutomationLabel?: string;
    dataUxiMultiselectlistitemType?: string;
    ariaExpanded?: string;
    ariaPosinset?: number;
    isParentCandidate: boolean;
    isLeafCandidate: boolean;
  }>;
  dynamicSignals: {
    requiresEnter: boolean;
    requiresSearchButton: boolean;
    networkCandidatesAvailable: boolean;
    optionSetChangedAfterSearch: boolean;
    backButtonVisibleAfterParentClick: boolean;
  };
  previousFailedAttempts?: string[];
}

/** Output of the rules-based widget classifier. */
export interface WidgetClassification {
  widgetType: WidgetType;
  confidence: number;
  reason: string;
}
