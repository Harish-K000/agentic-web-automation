/**
 * Widget Classifier
 *
 * Rules-based classifier that categorizes a widget into one of 17 types
 * using a compact WidgetEvidence packet. Pure function — no I/O, no browser
 * access, fully unit-testable.
 *
 * Classification order matters: more specific types are checked first so
 * that e.g. a virtualized hierarchical list is classified as hierarchical
 * (not just virtualized).
 *
 * When no rule matches → returns "unknown" with confidence 0.0.
 * The caller (widget dispatcher) can then optionally send the evidence
 * to the LLM for classification.
 */

import type { WidgetEvidence, WidgetClassification, WidgetType } from "../browser-agent/types.js";

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Classify a widget from its evidence packet.
 * Returns the most specific matching type with a confidence score.
 */
export function classifyWidget(evidence: WidgetEvidence): WidgetClassification {
  // Each rule returns a classification or null.
  // First match wins (rules are ordered most-specific-first).
  return (
    checkCaptchaBlocker(evidence) ??
    checkFileUpload(evidence) ??
    checkIframeField(evidence) ??
    checkShadowField(evidence) ??
    checkOverlayModal(evidence) ??
    checkRadioGroup(evidence) ??
    checkCheckboxGroup(evidence) ??
    checkHierarchicalSelect(evidence) ??
    checkVirtualizedSelect(evidence) ??
    checkRemoteSearchSelect(evidence) ??
    checkMultiSelectChips(evidence) ??
    checkFlatSelect(evidence) ??
    checkProgressiveDisclosure(evidence) ??
    checkDate(evidence) ??
    checkMaskedText(evidence) ??
    checkText(evidence) ??
    unknownResult()
  );
}

// ---------------------------------------------------------------------------
// Individual type rules
// ---------------------------------------------------------------------------

function checkCaptchaBlocker(e: WidgetEvidence): WidgetClassification | null {
  const label = e.fieldLabel.toLowerCase();
  if (/captcha|recaptcha|hcaptcha|i'm not a robot|verify you'?re human/i.test(label)) {
    return { widgetType: "captcha_blocker", confidence: 0.95, reason: "captcha-related label detected" };
  }
  if (e.input.dataAutomationId?.includes("captcha") || e.input.role === "captcha") {
    return { widgetType: "captcha_blocker", confidence: 0.9, reason: "captcha data-automation-id or role" };
  }
  return null;
}

function checkFileUpload(e: WidgetEvidence): WidgetClassification | null {
  if (e.input.role === "file" || e.input.dataAutomationId?.includes("file-upload")) {
    return { widgetType: "file_upload", confidence: 0.95, reason: "file input detected" };
  }
  return null;
}

function checkIframeField(e: WidgetEvidence): WidgetClassification | null {
  if (e.input.role === "iframe" || e.fieldLabel.toLowerCase().includes("iframe")) {
    return { widgetType: "iframe_field", confidence: 0.8, reason: "iframe context detected" };
  }
  return null;
}

function checkShadowField(e: WidgetEvidence): WidgetClassification | null {
  if (e.input.role === "shadow" || e.fieldLabel.toLowerCase().includes("shadow")) {
    return { widgetType: "shadow_field", confidence: 0.7, reason: "shadow DOM context detected" };
  }
  return null;
}

function checkOverlayModal(e: WidgetEvidence): WidgetClassification | null {
  if (e.overlay.role === "dialog" || e.overlay.role === "alertdialog") {
    return { widgetType: "overlay_modal", confidence: 0.85, reason: "dialog/alertdialog overlay detected" };
  }
  return null;
}

function checkRadioGroup(e: WidgetEvidence): WidgetClassification | null {
  if (e.input.role === "radiogroup" || e.input.role === "radio") {
    return { widgetType: "radio_group", confidence: 0.95, reason: "radiogroup role detected" };
  }
  // Workday radio groups often use data-automation-id
  if (e.input.dataAutomationId?.includes("radio")) {
    return { widgetType: "radio_group", confidence: 0.9, reason: "radio data-automation-id" };
  }
  return null;
}

function checkCheckboxGroup(e: WidgetEvidence): WidgetClassification | null {
  if (e.input.role === "checkbox" || e.input.role === "group") {
    // "group" alone is ambiguous; check if options look like checkboxes
    const hasCheckboxOptions = e.optionSamples.some(
      (opt) => opt.role === "checkbox"
    );
    if (e.input.role === "checkbox" || hasCheckboxOptions) {
      return { widgetType: "checkbox_group", confidence: 0.9, reason: "checkbox role or group with checkbox options" };
    }
  }
  return null;
}

function checkHierarchicalSelect(e: WidgetEvidence): WidgetClassification | null {
  // Strong signal: any option has data-uxi-multiselectlistitem-type="2" (parent)
  const hasParentOptions = e.optionSamples.some(
    (opt) => opt.dataUxiMultiselectlistitemType === "2" || opt.isParentCandidate
  );
  if (hasParentOptions) {
    return {
      widgetType: "hierarchical_select",
      confidence: 0.95,
      reason: "parent/folder options detected (data-uxi-multiselectlistitem-type=2 or isParentCandidate)",
    };
  }

  // Strong signal: back button is visible after parent interaction
  if (e.dynamicSignals.backButtonVisibleAfterParentClick) {
    return {
      widgetType: "hierarchical_select",
      confidence: 0.9,
      reason: "back button visible after parent click",
    };
  }

  // Medium signal: options have aria-expanded (can expand to show children)
  const hasExpandableOptions = e.optionSamples.some(
    (opt) => opt.ariaExpanded === "true" || opt.ariaExpanded === "false"
  );
  if (hasExpandableOptions && e.overlay.mountedOptionCount > 0) {
    return {
      widgetType: "hierarchical_select",
      confidence: 0.8,
      reason: "options with aria-expanded detected",
    };
  }

  // Weaker signal: overlay has back button selector present
  if (e.overlay.hasBackButton) {
    return {
      widgetType: "hierarchical_select",
      confidence: 0.75,
      reason: "overlay has back button",
    };
  }

  return null;
}

function checkVirtualizedSelect(e: WidgetEvidence): WidgetClassification | null {
  if (e.overlay.isReactVirtualized) {
    return {
      widgetType: "virtualized_select",
      confidence: 0.95,
      reason: "ReactVirtualized list detected",
    };
  }

  if (
    e.overlay.ariaSetsize != null &&
    e.overlay.ariaSetsize > e.overlay.mountedOptionCount + 2
  ) {
    return {
      widgetType: "virtualized_select",
      confidence: 0.9,
      reason: `aria-setsize (${e.overlay.ariaSetsize}) > mounted count (${e.overlay.mountedOptionCount})`,
    };
  }

  return null;
}

function checkRemoteSearchSelect(e: WidgetEvidence): WidgetClassification | null {
  if (e.dynamicSignals.networkCandidatesAvailable) {
    return {
      widgetType: "remote_search_select",
      confidence: 0.9,
      reason: "network candidates available",
    };
  }

  if (e.dynamicSignals.requiresEnter && e.input.dataUxiWidgetType === "selectinput") {
    return {
      widgetType: "remote_search_select",
      confidence: 0.85,
      reason: "selectinput widget requiring Enter to search",
    };
  }

  if (e.dynamicSignals.optionSetChangedAfterSearch && e.dynamicSignals.requiresEnter) {
    return {
      widgetType: "remote_search_select",
      confidence: 0.8,
      reason: "option set changed after search with Enter",
    };
  }

  return null;
}

function checkMultiSelectChips(e: WidgetEvidence): WidgetClassification | null {
  if (e.input.dataUxiMultiselectId && e.overlay.mountedOptionCount > 0) {
    // Check if it looks like a multi-select (has multiselect ID and options)
    // But NOT if it has hierarchy signals (those are hierarchical_select)
    return {
      widgetType: "multi_select_chips",
      confidence: 0.8,
      reason: "data-uxi-multiselect-id with visible options",
    };
  }

  return null;
}

function checkFlatSelect(e: WidgetEvidence): WidgetClassification | null {
  // Overlay visible with options, no hierarchy/virtualization/network signals
  if (
    e.overlay.visible &&
    e.overlay.mountedOptionCount > 0 &&
    !e.dynamicSignals.networkCandidatesAvailable
  ) {
    return {
      widgetType: "flat_select",
      confidence: 0.85,
      reason: "overlay visible with options, no hierarchy or network signals",
    };
  }

  // Role=combobox or role=listbox without special signals
  if (
    (e.input.role === "combobox" || e.input.role === "listbox") &&
    !e.dynamicSignals.networkCandidatesAvailable
  ) {
    return {
      widgetType: "flat_select",
      confidence: 0.75,
      reason: "combobox/listbox role without network signals",
    };
  }

  // Workday selectinput without remote search signals
  if (e.input.dataUxiWidgetType === "selectinput" && !e.dynamicSignals.requiresEnter) {
    return {
      widgetType: "flat_select",
      confidence: 0.7,
      reason: "Workday selectinput without requiresEnter",
    };
  }

  return null;
}

function checkProgressiveDisclosure(e: WidgetEvidence): WidgetClassification | null {
  // Progressive disclosure fields reveal new fields after answering
  // This is hard to detect from static evidence alone
  if (e.input.dataAutomationId?.includes("progressive") ||
      e.input.dataAutomationId?.includes("conditional")) {
    return {
      widgetType: "progressive_disclosure",
      confidence: 0.7,
      reason: "progressive/conditional data-automation-id",
    };
  }
  return null;
}

function checkDate(e: WidgetEvidence): WidgetClassification | null {
  if (e.input.role === "date" || e.input.dataAutomationId?.includes("date")) {
    return { widgetType: "date", confidence: 0.9, reason: "date role or data-automation-id" };
  }
  const label = e.fieldLabel.toLowerCase();
  if (/\bdate\b/.test(label) && !e.overlay.visible) {
    return { widgetType: "date", confidence: 0.7, reason: "date in field label" };
  }
  return null;
}

function checkMaskedText(e: WidgetEvidence): WidgetClassification | null {
  if (e.input.role === "password" || e.input.dataAutomationId?.includes("password")) {
    return { widgetType: "masked_text", confidence: 0.9, reason: "password role or data-automation-id" };
  }
  const label = e.fieldLabel.toLowerCase();
  if (/\bssn\b|social security|password/i.test(label)) {
    return { widgetType: "masked_text", confidence: 0.8, reason: "sensitive field label" };
  }
  return null;
}

function checkText(e: WidgetEvidence): WidgetClassification | null {
  // Default for text/number/email/tel inputs with no overlay
  if (!e.overlay.visible && e.overlay.mountedOptionCount === 0) {
    const role = e.input.role;
    if (
      role === "textbox" || role === "spinbutton" || role === "searchbox" ||
      !role // bare input
    ) {
      return { widgetType: "text", confidence: 0.8, reason: "text-like input with no overlay" };
    }
  }
  return null;
}

function unknownResult(): WidgetClassification {
  return { widgetType: "unknown", confidence: 0.0, reason: "no classification rule matched" };
}
