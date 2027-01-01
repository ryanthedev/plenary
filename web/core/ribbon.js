// @ts-check
// Pure contextual visibility and auto-expand state for the top horizontal control ribbon (#panel).
// Zero browser globals — imported by web/adapters/dom/panel.js and web/adapters/dom/app.js.

/** Every property group key rendered in the Properties tab of the top ribbon. */
export const ALL_PROP_KEYS = Object.freeze([
  "strokeColor",
  "backgroundColor",
  "strokeWidth",
  "strokeStyle",
  "roughness",
  "opacity",
  "fillStyle",
  "roundness",
  "fontFamily",
  "fontSize",
  "textAlign",
  "verticalAlign",
  "textFormat",
  "textColor",
  "lineHeight",
  "effects",
  "meta",
  "arrow",
  "heads",
  "bends",
]);

const TEXT_PROP_KEYS = Object.freeze([
  "strokeColor",
  "opacity",
  "fontFamily",
  "fontSize",
  "textAlign",
  "verticalAlign",
  "textFormat",
  "textColor",
  "lineHeight",
]);

const ARROW_PROP_KEYS = Object.freeze([
  "strokeColor",
  "strokeWidth",
  "strokeStyle",
  "roughness",
  "opacity",
  "arrow",
  "heads",
  "bends",
]);

const ARROW_LABEL_EXTRA_KEYS = Object.freeze([
  "fontFamily",
  "fontSize",
  "textAlign",
  "textFormat",
  "textColor",
  "lineHeight",
]);

const SHAPE_PROP_KEYS = Object.freeze([
  "strokeColor",
  "backgroundColor",
  "strokeWidth",
  "strokeStyle",
  "roughness",
  "opacity",
  "fillStyle",
  "roundness",
  "fontFamily",
  "fontSize",
  "textAlign",
  "verticalAlign",
  "textFormat",
  "textColor",
  "lineHeight",
  "effects",
  "meta",
]);

const isArrowType = t => t === "arrow" || t === "line";

/**
 * Determine which property groups are visible in the contextual Properties ribbon.
 * @param {{ selectionTypes?: readonly string[], tool?: string, showAll?: boolean, hasArrowLabel?: boolean, showVerticalAlign?: boolean }} [opts]
 * @returns {string[]}
 */
export function contextualPropKeys({
  selectionTypes = [],
  tool = "select",
  showAll = false,
  hasArrowLabel = false,
  showVerticalAlign = true,
} = {}) {
  if (showAll) return [...ALL_PROP_KEYS];
  const types = Array.isArray(selectionTypes) ? selectionTypes.filter(Boolean) : [];
  const arrowTool = isArrowType(tool);
  const hasArrow = types.some(isArrowType);
  const onlyArrow = types.length > 0 && types.every(isArrowType);
  const onlyText = types.length > 0 && types.every(t => t === "text");

  if (onlyArrow) {
    return hasArrowLabel ? [...ARROW_PROP_KEYS, ...ARROW_LABEL_EXTRA_KEYS] : [...ARROW_PROP_KEYS];
  }
  if (types.length === 0 && arrowTool) {
    return [...ARROW_PROP_KEYS];
  }
  if (onlyText && !arrowTool) {
    return showVerticalAlign ? [...TEXT_PROP_KEYS] : TEXT_PROP_KEYS.filter(k => k !== "verticalAlign");
  }
  if (hasArrow || arrowTool) {
    return [...ALL_PROP_KEYS];
  }
  return [...SHAPE_PROP_KEYS];
}

import { artboardOf } from "../../packages/core/artboard.js";

/** Preset screen / artboard frame sizes offered under the Frame tool (F) and Board insert menu. */
export const FRAME_PRESETS = Object.freeze([
  Object.freeze({ id: "mobile", name: "Mobile", label: "Mobile 390×844", width: 390, height: 844, icon: "mobile" }),
  Object.freeze({ id: "tablet", name: "Tablet", label: "Tablet 768×1024", width: 768, height: 1024, icon: "tablet" }),
  Object.freeze({ id: "desktop", name: "Desktop", label: "Desktop 1440×900", width: 1440, height: 900, icon: "desktop" }),
  Object.freeze({ id: "slide", name: "Slide 16:9", label: "Slide 16:9 (1920×1080)", width: 1920, height: 1080, icon: "slide" }),
]);

/** Sizes offered for a new UI artboard, beside the native FRAME_PRESETS. The first is what Shift+U makes. */
export const UI_ARTBOARD_PRESETS = Object.freeze([
  Object.freeze({ id: "mobile", name: "Mobile", label: "Mobile 390×844", width: 390, height: 844, icon: "mobile" }),
  Object.freeze({ id: "tablet", name: "Tablet", label: "Tablet 834×1194", width: 834, height: 1194, icon: "tablet" }),
  Object.freeze({ id: "desktop", name: "Desktop", label: "Desktop 1440×900", width: 1440, height: 900, icon: "desktop" }),
  Object.freeze({ id: "card", name: "Card", label: "Card 420×620", width: 420, height: 620, icon: "artboard" }),
]);

/**
 * Return true if `el` is a native frame/shape/text carrying design metadata
 * (`customData.style`, `customData.autoLayout`, or `customData.frame`).
 * @param {any} el
 * @returns {boolean}
 */
export function isStyledNativeElement(el) {
  if (!el || typeof el !== "object" || el.isDeleted) return false;
  const cd = el.customData;
  if (!cd || typeof cd !== "object") return false;
  const hasObj = v => Boolean(v && typeof v === "object" && !Array.isArray(v));
  return hasObj(cd.style) || hasObj(cd.autoLayout) || hasObj(cd.frame);
}

/**
 * Classify the current canvas selection for adaptive design workspace chrome.
 * @param {{ selectedElements?: readonly any[], hasArtboardNode?: boolean }} [opts]
 * @returns {"artboard-node" | "artboard" | "styled-native" | "plain" | "none"}
 */
export function designSelectionKind({ selectedElements = [], hasArtboardNode = false } = {}) {
  if (hasArtboardNode) return "artboard-node";
  if (!Array.isArray(selectedElements) || selectedElements.length === 0) return "none";
  const live = selectedElements.filter(el => el && !el.isDeleted);
  if (live.length === 0) return "none";
  if (live.some(el => artboardOf(el) !== null)) return "artboard";
  if (live.some(isStyledNativeElement)) return "styled-native";
  return "plain";
}

/**
 * Pure visibility rule for the adaptive design workspace chrome (left Outline/Tokens/DESIGN.md dock,
 * right floating numeric Design Inspector, and narrow-viewport mobile Design sheet).
 *
 * Returns hidden for Animate, Present, review mode, markup mode, read-only sessions,
 * non-presenter roles, sessions without board write access, empty selections, and plain unstyled shapes.
 *
 * @param {{
 *   workspaceMode?: string,
 *   effectiveRole?: string,
 *   canWriteBoard?: boolean,
 *   readOnly?: boolean,
 *   review?: string | null,
 *   markup?: boolean,
 *   viewport?: "desktop" | "narrow" | number,
 *   selectionKind?: "artboard-node" | "artboard" | "styled-native" | "plain" | "none" | string,
 *   toggledHidden?: boolean,
 * }} [opts]
 * @returns {{ visible: boolean, eligible: boolean, dock: boolean, inspector: boolean, mobileSheet: boolean }}
 */
export function designChromeVisibility({
  workspaceMode = "draw",
  effectiveRole = "viewer",
  canWriteBoard = false,
  readOnly = false,
  review = null,
  markup = false,
  viewport = "desktop",
  selectionKind = "none",
  toggledHidden = false,
} = {}) {
  const eligibleSelection =
    selectionKind === "artboard" ||
    selectionKind === "artboard-node" ||
    selectionKind === "styled-native";
  const eligible =
    workspaceMode === "draw" &&
    effectiveRole === "presenter" &&
    Boolean(canWriteBoard) &&
    !readOnly &&
    !review &&
    !markup &&
    eligibleSelection;
  if (!eligible) {
    return { visible: false, eligible: false, dock: false, inspector: false, mobileSheet: false };
  }
  const isDesktop = typeof viewport === "number" ? viewport >= 1024 : viewport === "desktop";
  if (!isDesktop) {
    return { visible: false, eligible: true, dock: false, inspector: false, mobileSheet: true };
  }
  if (toggledHidden) {
    return { visible: false, eligible: true, dock: false, inspector: false, mobileSheet: false };
  }
  return { visible: true, eligible: true, dock: true, inspector: true, mobileSheet: false };
}

/**
 * Determine whether the Bar 2 Word-style ribbon body (#panel) should be expanded
 * (2-bar mode) or collapsed (1-bar mode: unified top bar with tabs only).
 * @param {{ selectionCount?: number, pinnedOpen?: boolean, manualCollapsed?: boolean, activeTab?: string, designInspectorVisible?: boolean }} [opts]
 * @returns {boolean}
 */
export function shouldExpandRibbon({
  selectionCount = 0,
  pinnedOpen = false,
  manualCollapsed = false,
  activeTab = "properties",
  designInspectorVisible = false,
} = {}) {
  if (pinnedOpen) return true;
  if (manualCollapsed) return false;
  if (designInspectorVisible && (!activeTab || activeTab === "properties")) return false;
  if (selectionCount > 0) return true;
  if (activeTab && activeTab !== "properties") return true;
  return false;
}
