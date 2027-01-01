// @ts-check
// Mobile bottom sheets & touch long-press controller (Chrome on iOS / WKWebView):
// - Single-finger 450ms long-press tracker (< 8px movement, cancelled on move >= 8px, pinch, up, cancel)
// - Context-aware Mobile Selection Action Sheet (44x44px rows, role & stream write gating)
// - Mobile Rename Board Sheet (16px font input to prevent iOS auto-zoom, >= 44px Save/Cancel)

import { h } from "./dom.js";
import { icon } from "./icons.js";
import { isLabel } from "../../../packages/core/model.js";
import { parseColor, rgbaToHex } from "./color-picker.js";

export const LONG_PRESS_MS = 450;
export const LONG_PRESS_TOLERANCE_PX = 8;

/**
 * @typedef {{
 *   id: string,
 *   label: string,
 *   icon: string,
 *   danger?: boolean,
 *   action: () => void,
 * }} MobileSelectionAction
 */

/**
 * Track single-finger touch long-presses on the canvas.
 * Cancels immediately on movement >= `moveTolerancePx`, multi-touch pinch, pointerup, or pointercancel.
 * @param {{
 *   clock: import("../../ports/clock.js").Clock,
 *   delayMs?: number,
 *   moveTolerancePx?: number,
 *   onLongPress: (info: { point: { x: number, y: number }, pointerId: number }) => void,
 * }} opts
 */
export function createLongPressTracker({
  clock,
  delayMs = LONG_PRESS_MS,
  moveTolerancePx = LONG_PRESS_TOLERANCE_PX,
  onLongPress,
}) {
  /** @type {Set<number>} */
  const activeTouches = new Set();
  /** @type {{ pointerId: number, startX: number, startY: number, point: { x: number, y: number }, timer: any } | null} */
  let armed = null;

  function cancel() {
    if (!armed) return;
    if (armed.timer != null) clock.clear(armed.timer);
    armed = null;
  }

  /**
   * @param {{ pointerType?: string, pointerId?: number, button?: number, isPrimary?: boolean }} e
   * @param {{ x: number, y: number }} point
   */
  function onPointerDown(e, point) {
    if (!e || e.pointerType !== "touch") {
      cancel();
      return;
    }
    const id = typeof e.pointerId === "number" ? e.pointerId : 0;
    activeTouches.add(id);
    if (activeTouches.size > 1 || e.isPrimary === false || (typeof e.button === "number" && e.button !== 0)) {
      cancel();
      return;
    }
    cancel();
    const startX = point.x;
    const startY = point.y;
    const snap = { x: point.x, y: point.y };
    const timer = clock.set(() => {
      if (!armed || armed.pointerId !== id) return;
      const fired = armed;
      armed = null;
      if (activeTouches.size !== 1 || !activeTouches.has(id)) return;
      onLongPress({ point: fired.point, pointerId: id });
    }, delayMs);
    armed = { pointerId: id, startX, startY, point: snap, timer };
  }

  /**
   * @param {{ pointerType?: string, pointerId?: number }} e
   * @param {{ x: number, y: number }} point
   */
  function onPointerMove(e, point) {
    if (!armed) return;
    if (activeTouches.size > 1) {
      cancel();
      return;
    }
    const id = typeof e?.pointerId === "number" ? e.pointerId : 0;
    if (id !== armed.pointerId) return;
    if (Math.hypot(point.x - armed.startX, point.y - armed.startY) >= moveTolerancePx) {
      cancel();
    }
  }

  /** @param {{ pointerType?: string, pointerId?: number }} e */
  function onPointerEnd(e) {
    if (e?.pointerType === "touch") {
      const id = typeof e.pointerId === "number" ? e.pointerId : 0;
      activeTouches.delete(id);
    }
    cancel();
  }

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: onPointerEnd,
    onPointerCancel: onPointerEnd,
    cancel,
    isArmed: () => armed !== null,
  };
}

/**
 * Build context-aware selection action items for the mobile bottom sheet.
 * Respects write gating: viewers / read-only users only see non-mutating items (Copy link, Add Comment).
 * `onBoard`: the press was on empty board, where a comment is all there is.
 * @param {{
 *   onBoard?: boolean,
 *   canWrite: boolean,
 *   canComment: boolean,
 *   canDesign?: boolean,
 *   selected: any[],
 *   actions: {
 *     openDesign?: () => void,
 *     duplicate: () => void,
 *     del: () => void,
 *     copyLink: () => void,
 *     group: () => void,
 *     ungroup: () => void,
 *     reorder: (how: "front" | "back") => void,
 *     toggleLock: () => void,
 *     tidy: () => void,
 *     spliceImage: (cols: number, rows: number) => void,
 *     addComment: () => void,
 *   },
 * }} ctx
 * @returns {MobileSelectionAction[]}
 */
export function buildMobileSelectionActions({ canWrite, canComment, canDesign = false, selected, actions, onBoard = false }) {
  const els = (selected ?? []).filter(e => e && !isLabel(e));
  const comment = { id: "comment", label: "Add Comment", icon: "comments", action: actions.addComment };
  if (!els.length) return onBoard && canComment ? [comment] : [];

  const canGroup = canWrite && els.length >= 2;
  const canUngroup = canWrite && els.some(e => Array.isArray(e.groupIds) && e.groupIds.length > 0);
  const unlockedCount = els.filter(e => !e.locked).length;
  const canTidy = canWrite && unlockedCount >= 2;
  const allLocked = els.every(e => Boolean(e.locked));
  const canSplice = canWrite && els.length === 1 && els[0].type === "image" && !els[0].locked;
  const isFrame = els.length === 1 && els[0].type === "frame";

  /** @type {MobileSelectionAction[]} */
  const items = [];

  if (canWrite) {
    if (canDesign && typeof actions.openDesign === "function") {
      items.push({ id: "design", label: "Design", icon: "sliders", action: actions.openDesign });
    }
    items.push(
      { id: "duplicate", label: "Duplicate", icon: "duplicate", action: actions.duplicate },
      { id: "delete", label: "Delete", icon: "trash", danger: true, action: actions.del },
    );
    if (canGroup) items.push({ id: "group", label: "Group", icon: "group", action: actions.group });
    if (canUngroup) items.push({ id: "ungroup", label: "Ungroup", icon: "ungroup", action: actions.ungroup });
    if (canTidy) items.push({ id: "tidy", label: "Tidy", icon: "grid", action: actions.tidy });
    if (canSplice) {
      items.push(
        { id: "splice-2x1", label: "Splice 2×1", icon: "grid", action: () => actions.spliceImage(2, 1) },
        { id: "splice-2x2", label: "Splice 2×2", icon: "grid", action: () => actions.spliceImage(2, 2) },
      );
    }
    items.push(
      { id: "bring-front", label: "Bring to Front", icon: "bringFront", action: () => actions.reorder("front") },
      { id: "send-back", label: "Send to Back", icon: "sendBack", action: () => actions.reorder("back") },
      { id: "lock", label: allLocked ? "Unlock" : "Lock", icon: allLocked ? "unlock" : "lock", action: actions.toggleLock },
    );
  }

  items.push({
    id: "copy-link",
    label: isFrame ? "Copy link to frame" : "Copy link to selection",
    icon: "share",
    action: actions.copyLink,
  });

  if (canComment) items.push(comment);

  return items;
}

/**
 * Render the Mobile Selection Action Sheet body (44×44px touch rows).
 * @param {{
 *   items: MobileSelectionAction[],
 *   count: number,
 *   title?: string,
 *   onRun: (item: MobileSelectionAction) => void,
 * }} opts
 */
export function renderSelectionActionSheet({ items, count, onRun, title: given }) {
  const title = given ?? (count > 1 ? `${count} elements selected` : "Selection actions");
  return h("div.scroll.mobile-action-sheet", {},
    h("div.mobile-sheet-header", {}, h("h3.mobile-sheet-title", {}, title)),
    h("div.mobile-action-list", { role: "group", "aria-label": title },
      items.map(item => h("button.sheet-action-row" + (item.danger ? ".danger" : ""), {
        type: "button",
        "data-sheet-action": item.id,
        "aria-label": item.label,
        onclick: () => onRun(item),
      },
      h("span.ic", {}, icon(item.icon, { size: 18 })),
      h("span.sheet-action-label", {}, item.label)))));
}

/**
 * Render the Mobile Rename Board Sheet body (16px font input + >= 44px Save/Cancel).
 * @param {{
 *   initialValue: string,
 *   onSave: (value: string) => void,
 *   onCancel: () => void,
 * }} opts
 * @returns {{ root: HTMLElement, input: HTMLInputElement }}
 */
export function renderRenameBoardSheet({ initialValue, onSave, onCancel }) {
  const input = /** @type {HTMLInputElement} */ (h("input.field.mobile-rename-input", {
    type: "text",
    "aria-label": "Board title",
    maxLength: 200,
    placeholder: "Untitled board",
    value: initialValue,
    style: { fontSize: "16px" },
    onkeydown: e => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        onSave(input.value);
      } else if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    },
  }));

  const root = h("div.scroll.mobile-rename-sheet", {},
    h("div.mobile-sheet-header", {}, h("h3.mobile-sheet-title", {}, "Rename board")),
    h("div.mobile-rename-body", {}, input),
    h("div.mobile-rename-actions", {},
      h("button.btn.mobile-rename-cancel", {
        type: "button",
        "data-action": "rename-cancel",
        onclick: () => onCancel(),
      }, "Cancel"),
      h("button.btn.primary.mobile-rename-save", {
        type: "button",
        "data-action": "rename-save",
        onclick: () => onSave(input.value),
      }, "Save")));

  return { root, input };
}

/**
 * Render the Mobile Design Editor sheet body inside `#sheet`.
 * All interactive touch targets are >= 44×44px and all inputs use 16px font size.
 * @param {{
 *   target: { kind: "artboard-node" | "artboard-el" | "native", el: any, ast?: any, node?: any, locked?: boolean },
 *   tokens?: Record<string, any> | null,
 *   disabled?: boolean,
 *   onApplyFill: (value: string) => void,
 *   onApplyText?: (text: string) => void,
 *   onApplyRadius: (radius: number) => void,
 *   onApplyVariant?: (variant: string | undefined) => void,
 *   onCopyCode?: () => void,
 * }} opts
 */
export function renderMobileDesignSheet({
  target,
  tokens = null,
  disabled = false,
  onApplyFill,
  onApplyText = null,
  onApplyRadius,
  onApplyVariant = null,
  onCopyCode = null,
}) {
  const isArt = target.kind === "artboard-node" || target.kind === "artboard-el";
  const node = target.node;
  const isLocked = Boolean(disabled || target.locked || (isArt && !node));   // its design is still loading
  const el = target.el;
  const title = target.kind === "artboard-node"
    ? (node?.name || node?.type || "Design")
    : target.kind === "artboard-el"
      ? (el?.customData?.artboard?.title || "UI Artboard")
      : (el?.name || el?.type || "Design");

  // Token color chips (>= 44×44px)
  const colorTokens = tokens && typeof tokens === "object"
    ? Object.entries(tokens)
      .filter(([k, v]) => k.startsWith("--") && typeof v === "string" && Boolean(parseColor(v)))
      .map(([name, raw]) => {
        const parsed = parseColor(raw);
        const hex = parsed ? rgbaToHex(parsed, parsed.a < 0.999) : raw;
        return { name, hex };
      })
    : [];
  const currentFill = isArt
    ? (node?.style?.fill ?? node?.style?.background ?? "")
    : (el?.backgroundColor ?? "");

  const tokenChipsSection = h("div.mobile-design-sec", { "data-mobile-design-sec": "tokens" },
    h("div.mobile-design-lab", {}, isArt ? "Token colors (live binding)" : "Token colors (copy hex)"),
    colorTokens.length
      ? h("div.mobile-token-chips", {},
        colorTokens.map(({ name, hex }) => {
          const active = isArt ? currentFill === `var(${name})` : !el?.customData?.style?.fill && String(currentFill).toLowerCase() === hex.toLowerCase();
          return h("button.mobile-token-chip" + (active ? ".on" : ""), {
            type: "button",
            disabled: isLocked,
            "aria-label": isArt ? `Bind ${name}` : `Copy ${name} (${hex})`,
            "data-mobile-token": name,
            style: { minWidth: "44px", minHeight: "44px" },
            onclick: () => onApplyFill(isArt ? `var(${name})` : hex),
          },
          h("span.mobile-token-dot", { style: { background: hex }, "aria-hidden": "true" }),
          h("span.mobile-token-name", {}, name.replace(/^--/, "")));
        }))
      : h("div.mobile-design-empty", {}, "No color tokens defined yet."));

  // Text field (16px font, >= 44px height) when target supports text
  const hasText = target.kind === "artboard-node"
    ? (node?.type === "text" || node?.type === "button" || node?.type === "badge" || node?.type === "input")
    : (target.kind === "native" && el?.type === "text");
  const isInput = target.kind === "artboard-node" && node?.type === "input";
  const currentText = isInput ? (node.props?.label ?? "") : target.kind === "artboard-node" ? (node?.text ?? "") : (el?.text ?? "");
  const textSection = hasText && onApplyText
    ? h("label.mobile-design-sec", { "data-mobile-design-sec": "text" },
      h("span.mobile-design-lab", {}, isInput ? "Label" : "Text"),
      h("input.field.mobile-design-input", {
        type: "text",
        value: currentText,
        disabled: isLocked,
        "aria-label": isInput ? "Input label" : "Text content",
        "data-mobile-design-text": "1",
        style: { fontSize: "16px", minHeight: "44px" },
        onchange: e => onApplyText(e.target.value),
      }))
    : null;

  // Corner radius (16px font, >= 44px height)
  const currentRadius = isArt
    ? (typeof node?.style?.radius === "number" ? node.style.radius : (node?.style?.radius?.topLeft ?? 0))
    : (Array.isArray(el?.customData?.style?.radii) ? el.customData.style.radii[0] : (el?.roundness?.value ?? 0));
  const radiusSection = h("label.mobile-design-sec", { "data-mobile-design-sec": "radius" },
    h("span.mobile-design-lab", {}, "Corner radius"),
    h("input.field.mobile-design-input", {
      type: "number",
      min: "0",
      max: "999",
      value: String(currentRadius ?? 0),
      disabled: isLocked,
      "aria-label": "Corner radius",
      "data-mobile-design-radius": "1",
      style: { fontSize: "16px", minHeight: "44px" },
      onchange: e => {
        const n = Number(e.target.value);
        if (Number.isFinite(n) && n >= 0) onApplyRadius(n);
      },
    }));

  // Variant selector (instance nodes ONLY, 16px font, >= 44px height)
  const isInstance = target.kind === "artboard-node" && node?.type === "instance";
  const comp = isInstance ? target.ast?.components?.[node.componentId] : null;
  const variantKeys = comp?.variants && typeof comp.variants === "object" ? Object.keys(comp.variants) : [];
  const variantSection = isInstance && variantKeys.length > 0 && onApplyVariant
    ? h("label.mobile-design-sec", { "data-mobile-design-sec": "variant" },
      h("span.mobile-design-lab", {}, "Variant"),
      h("select.field.mobile-design-input", {
        disabled: isLocked,
        "aria-label": "Component variant",
        "data-mobile-design-variant": "1",
        style: { fontSize: "16px", minHeight: "44px" },
        onchange: e => onApplyVariant(e.target.value || undefined),
      },
      h("option", { value: "", selected: !node.variant }, "Default"),
      ...variantKeys.map(v => h("option", { value: v, selected: node.variant === v }, v))))
    : null;

  // Copy Code button (artboard selections ONLY, >= 44×44px)
  const codeSection = isArt && target.ast && onCopyCode
    ? h("div.mobile-design-sec", { "data-mobile-design-sec": "code" },
      h("button.btn.primary.mobile-design-code-btn", {
        type: "button",
        "aria-label": "Copy Code",
        "data-mobile-design-copy-code": "1",
        style: { minWidth: "44px", minHeight: "44px" },
        onclick: () => onCopyCode(),
      }, icon("code", { size: 18 }), "Copy Code"))
    : null;

  return h("div.scroll.mobile-design-sheet", { "data-mobile-design-sheet": "1" },
    h("div.mobile-sheet-header", {}, h("h3.mobile-sheet-title", {}, title)),
    tokenChipsSection,
    textSection,
    radiusSection,
    variantSection,
    codeSection);
}
