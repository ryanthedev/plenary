// @ts-check
/**
 * @module web/adapters/dom/design-inspector
 * Right Floating Numeric Design Inspector (268px):
 * Geometry & Layout, Style & Tokens, Typography, Prototype Links,
 * and (Slice D) Components/Variants, + Add Node bar, and Code Export.
 *
 * Every artboard edit routes through `createAstWriter` + `artboard-author.js`;
 * every native edit runs in one `Editor` transaction via `session.act("board", ...)`.
 */

import { artboardOf } from "../../../packages/core/artboard.js";
import { isLabel } from "../../../packages/core/model.js";
import { listNamedFrames, viewsOf } from "../../../packages/core/views.js";
import { FONT_FAMILY, fontClass } from "../../../packages/core/style.js";
import { assertValidUiAst, getOrderedChildren } from "../../../packages/core/ui-ast.js";
import { emitHtmlCss, emitReactTailwind } from "../../../packages/core/ui-ast-emit.js";
import { designTokens } from "./artboard-overlay.js";
import {
  updateNodeLayout,
  updateNodeStyle,
  updateNodeProps,
  toggleAbsoluteBreakout,
  insertNode,
  setInstanceVariant,
  setInstanceOverride,
  detachNodeInstance,
} from "./artboard-edit.js";
import { createColorPicker } from "./color-picker.js";
import { h, replace } from "./dom.js";
import { icon } from "./icons.js";

export const SHADOW_PRESETS = Object.freeze([
  Object.freeze({ id: "none", label: "None", shadow: null }),
  Object.freeze({ id: "sm", label: "Subtle", shadow: Object.freeze({ x: 0, y: 2, blur: 6, spread: 0, color: "#18181b", opacity: 0.12 }) }),
  Object.freeze({ id: "md", label: "Medium", shadow: Object.freeze({ x: 0, y: 6, blur: 16, spread: 0, color: "#18181b", opacity: 0.16 }) }),
  Object.freeze({ id: "lg", label: "Elevated", shadow: Object.freeze({ x: 0, y: 12, blur: 32, spread: 0, color: "#18181b", opacity: 0.22 }) }),
]);

const PROTOTYPE_LINK_RE = /^(?:#back|#(?:frame|view)=[A-Za-z0-9._-]+)$/;
const HTTPS_LINK_RE = /^https:\/\/[^\s<>]+$/i;

/**
 * Validate a link string for artboard nodes (`#frame=`, `#view=`, `#back`, or empty)
 * or native elements (same + `https://`). Other schemes are rejected.
 * @param {string} raw
 * @param {{ allowHttps?: boolean }} [opts]
 * @returns {{ ok: boolean, value?: string | null, error?: string }}
 */
export function validateInspectorLink(raw, { allowHttps = false } = {}) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return { ok: true, value: null };
  if (PROTOTYPE_LINK_RE.test(trimmed)) return { ok: true, value: trimmed };
  if (allowHttps && HTTPS_LINK_RE.test(trimmed)) return { ok: true, value: trimmed };
  return {
    ok: false,
    error: allowHttps
      ? "Link must be #frame=<id>, #view=<id>, #back, or https://"
      : "Artboard link must be #frame=<id>, #view=<id>, or #back",
  };
}

/**
 * Parse a finite number from a numeric inspector input.
 * @param {string | number} raw
 * @param {{ min?: number, max?: number }} [bounds]
 * @returns {{ ok: boolean, value?: number, error?: string }}
 */
export function parseNumericField(raw, { min = -1e6, max = 1e6 } = {}) {
  const s = String(raw ?? "").trim();
  if (!s) return { ok: false, error: "Enter a number" };
  const n = Number(s);
  if (!Number.isFinite(n)) return { ok: false, error: "Invalid number" };
  if (n < min || n > max) return { ok: false, error: `Must be between ${min} and ${max}` };
  return { ok: true, value: n };
}

/**
 * Check if an artboard node or any of its ancestors is locked.
 * @param {any} ast
 * @param {string} nodeId
 * @returns {boolean}
 */
export function isArtboardNodeLocked(ast, nodeId) {
  if (!ast?.nodes || !nodeId) return false;
  for (let cur = ast.nodes[nodeId]; cur; cur = cur.parentId === null ? null : ast.nodes[cur.parentId]) {
    if (cur.provenance?.lockedByUser) return true;
  }
  return false;
}

const CONTAINER_NODE_TYPES = new Set(["artboard", "box", "grid", "button", "badge", "table"]);

export const ADD_NODE_TYPES = Object.freeze([
  Object.freeze({ type: "box", label: "Box" }),
  Object.freeze({ type: "text", label: "Text" }),
  Object.freeze({ type: "button", label: "Button" }),
  Object.freeze({ type: "input", label: "Input" }),
  Object.freeze({ type: "badge", label: "Badge" }),
  Object.freeze({ type: "icon", label: "Icon" }),
  Object.freeze({ type: "image", label: "Image" }),
  Object.freeze({ type: "divider", label: "Divider" }),
]);

/**
 * Build a valid default `ui-ast-v1` node payload for `+ Add Node` quick-insert.
 * Every returned node passes `assertValidUiAst` once inserted via `insertNode`.
 * @param {string} type
 */
export function buildDefaultNode(type) {
  switch (type) {
    case "box":
      return {
        type: "box",
        name: "Box",
        layout: { display: "flex", direction: "column", gap: 8, padding: { top: 12, right: 12, bottom: 12, left: 12 } },
        style: { background: "#F2F0EB", radius: 8 },
      };
    case "text":
      return {
        type: "text",
        name: "Text",
        text: "Text",
        style: { color: "#18181B", typography: { size: 14, weight: 400 } },
      };
    case "button":
      return {
        type: "button",
        name: "Button",
        text: "Button",
        layout: { padding: { top: 8, right: 14, bottom: 8, left: 14 } },
        style: { background: "#3B48E8", color: "#FFFFFF", radius: 8, typography: { size: 13, weight: 600 } },
      };
    case "input":
      return {
        type: "input",
        name: "Input",
        props: { label: "Label", placeholder: "Enter value…", inputType: "text" },
        style: { background: "#FFFFFF", radius: 8, border: { width: 1, style: "solid", color: "#E3E0D8" } },
      };
    case "badge":
      return {
        type: "badge",
        name: "Badge",
        text: "Badge",
        layout: { padding: { top: 2, right: 8, bottom: 2, left: 8 } },
        style: { background: "#EBE8E1", color: "#18181B", radius: 999, typography: { size: 11, weight: 600 } },
      };
    case "icon":
      return {
        type: "icon",
        name: "Icon",
        props: { path: "M12 5v14M5 12h14", viewBox: "0 0 24 24", size: 20 },
        style: { color: "#18181B" },
      };
    case "image":
      return {
        type: "image",
        name: "Image",
        layout: { width: 160, height: 100 },
        props: { alt: "Placeholder image" },
        style: { background: "#EBE8E1", radius: 8 },
      };
    case "divider":
      return {
        type: "divider",
        name: "Divider",
        layout: { height: 1 },
        style: { background: "#E3E0D8" },
      };
    default:
      throw new Error(`Unsupported node type: ${type}`);
  }
}

/**
 * Determine `(parentId, index)` for `+ Add Node`:
 * - If selected node is a container, insert as its last child.
 * - If selected node is a leaf, insert immediately after it in its parent.
 * @param {any} ast
 * @param {string | null | undefined} selectedNodeId
 * @returns {{ parentId: string, index: number }}
 */
export function resolveInsertTarget(ast, selectedNodeId) {
  const sel = selectedNodeId && ast?.nodes?.[selectedNodeId] && !ast.nodes[selectedNodeId].isDeleted
    ? ast.nodes[selectedNodeId]
    : ast.nodes[ast.rootId];
  if (CONTAINER_NODE_TYPES.has(sel.type) || sel.id === ast.rootId) {
    const kids = getOrderedChildren(ast.nodes, sel.id).filter(c => !c.isDeleted);
    return { parentId: sel.id, index: kids.length };
  }
  const parentId = sel.parentId ?? ast.rootId;
  const siblings = getOrderedChildren(ast.nodes, parentId).filter(c => !c.isDeleted);
  const idx = siblings.findIndex(c => c.id === sel.id);
  return { parentId, index: idx >= 0 ? idx + 1 : siblings.length };
}

/**
 * Export the whole selected artboard AST using `emitReactTailwind` or `emitHtmlCss`,
 * filtering board tokens through `designTokens` (matching live artboard rendering).
 * @param {any} ast
 * @param {Record<string, any> | null | undefined} rawTokens
 * @param {"react" | "html"} format
 * @param {{ title?: string, componentName?: string }} [opts]
 * @returns {string}
 */
export function exportArtboardCode(ast, rawTokens, format, { title = "Artboard", componentName = "Artboard" } = {}) {
  assertValidUiAst(ast);
  const tokens = designTokens(rawTokens);
  if (format === "react") {
    const res = emitReactTailwind(ast, { tokens, componentName });
    return typeof res === "string" ? res : res.jsx;
  }
  const res = emitHtmlCss(ast, { tokens, title });
  return typeof res === "string" ? res : `<style>\n${res.css}\n</style>\n${res.html}`;
}

const numVal = (v, fallback = 0) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const radToDeg = rad => Math.round(((Number(rad) || 0) * 180) / Math.PI);
const degToRad = deg => ((Number(deg) || 0) * Math.PI) / 180;

/**
 * Convert a 6-digit hex color + opacity (< 1) into an `rgba(r, g, b, a)` CSS color string
 * valid in `ui-ast-v1` shadows (which encode alpha in `color` rather than a separate `opacity` key).
 * @param {string} color
 * @param {number | undefined} opacity
 * @returns {string}
 */
export function hexWithOpacityToRgba(color, opacity) {
  if (typeof color === "string" && typeof opacity === "number" && Number.isFinite(opacity) && opacity >= 0 && opacity < 1) {
    const m = /^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/.exec(color.trim());
    if (m) {
      const r = parseInt(m[1], 16);
      const g = parseInt(m[2], 16);
      const b = parseInt(m[3], 16);
      const a = Math.round(opacity * 1000) / 1000;
      return `rgba(${r}, ${g}, ${b}, ${a})`;
    }
  }
  return color;
}

/**
 * Create the Right Floating Numeric Design Inspector controller.
 * @param {{
 *   session: any,
 *   getAst: (artboardId: string) => any,
 *   getAstHash: (artboardId: string) => string | null,
 *   getNodeSelection: () => any,
 *   setNodeSelection?: (next: any) => void,
 *   writeAst: (source: any, transform: (base: any, peer: string) => any) => Promise<void>,
 *   prefs?: any,
 *   canvas?: HTMLCanvasElement | null,
 *   onHide?: () => void,
 *   onChange?: () => void,
 *   toast?: (msg: string, ms?: number) => void,
 *   renderExtraSections?: (ctx: any) => any[],
 * }} deps
 */
export function createDesignInspector({
  session,
  getAst,
  getAstHash,
  getNodeSelection,
  setNodeSelection = () => {},
  writeAst,
  prefs = null,
  canvas = null,
  onHide = () => {},
  onChange = () => {},
  toast = () => {},
  renderExtraSections = () => [],
}) {
  /** @type {string | null} */
  let openPicker = null;
  const pickerState = { h: null, mode: "hex", tab: "custom" };
  /** @type {Record<string, string>} */
  const fieldErrors = {};

  const boardTokens = () => {
    const raw = session.eds.board.doc.appState?.herdr?.tokens;
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  };

  /** Resolve the current inspector target: artboard inner node, artboard element, or native element. */
  function resolveTarget() {
    const nodeSel = getNodeSelection();
    if (nodeSel?.el && nodeSel?.row?.nodeId) {
      const el = session.eds.board.doc.get(nodeSel.el.id);
      const ast = getAst(nodeSel.el.id) ?? nodeSel.ast;
      const hash = getAstHash(nodeSel.el.id) ?? nodeSel.hash;
      const node = ast?.nodes?.[nodeSel.row.nodeId];
      if (el && !el.isDeleted && ast && hash && node && !node.isDeleted) {
        const locked = Boolean(el.locked) || isArtboardNodeLocked(ast, node.id);
        return { kind: /** @type {const} */ ("artboard-node"), el, ast, hash, node, locked };
      }
    }
    const sel = session.eds.board.selected().filter(e => e && !e.isDeleted && !isLabel(e));
    const el = sel[0] ?? null;
    if (!el) return null;
    const ptr = artboardOf(el);
    if (ptr) {
      const ast = getAst(el.id);
      const hash = ptr.astSha256;
      const rootNode = ast?.nodes?.[ast.rootId] ?? null;
      return {
        kind: /** @type {const} */ ("artboard-el"),
        el,
        ast,
        hash,
        node: rootNode,
        locked: Boolean(el.locked) || Boolean(rootNode?.provenance?.lockedByUser),
      };
    }
    return { kind: /** @type {const} */ ("native"), el, locked: Boolean(el.locked) };
  }

  function commitArtboard(target, transform) {
    if (!session.canWriteStream("board")) return;
    const el = session.eds.board.doc.get(target.el.id);
    if (!el || el.isDeleted || el.locked) return;
    const latestAst = getAst(target.el.id);
    const latestHash = getAstHash(target.el.id);
    const base = latestAst && latestHash ? latestAst : target.ast;
    const hash = latestAst && latestHash ? latestHash : target.hash;
    if (!base || !hash) return;
    if (target.node?.id && isArtboardNodeLocked(base, target.node.id)) return;
    writeAst({ id: target.el.id, base, hash, nodeId: target.node?.id }, transform).then(
      () => onChange(),
      err => toast(err?.message ?? String(err), 4000),
    );
  }

  function commitNative(elId, mutate) {
    if (!session.canWriteStream("board")) return;
    const cur = session.eds.board.doc.get(elId);
    if (!cur || cur.locked) return;
    session.act("board", ed => {
      ed.transact(tx => {
        const x = tx.get(elId);
        if (!x || x.locked) return;
        mutate(x, tx);
      });
    });
    onChange();
  }

  /**
   * Move a native element along `x` or `y` by delta, expanding containers and bound labels
   * via `ed.expandMoveIds` so frames move together with their children in one undo step.
   */
  function moveNativeElement(elId, axis, nextValue) {
    if (!session.canWriteStream("board")) return;
    const cur = session.eds.board.doc.get(elId);
    if (!cur || cur.locked) return;
    const delta = nextValue - (axis === "x" ? cur.x : cur.y);
    if (!delta) return;
    session.act("board", ed => {
      const ids = typeof ed.expandMoveIds === "function" ? ed.expandMoveIds([elId]) : new Set([elId]);
      ed.transact(tx => {
        for (const id of ids) {
          const c = tx.get(id);
          if (!c || c.locked) continue;
          if (axis === "x") c.x += delta;
          else c.y += delta;
        }
      });
    });
    onChange();
  }

  function section(id, title, ...children) {
    const body = children.flat().filter(Boolean);
    if (!body.length) return null;
    return h("section.insp-sec", { "data-insp-sec": id, "aria-label": title },
      h("div.insp-sec-title", {}, title),
      ...body);
  }

  function numInput({ key, label, value, disabled, min = -1e6, max = 1e6, step = 1, onCommit }) {
    const strVal = value == null || value === "" ? "" : String(value);
    const err = fieldErrors[key];
    return h("label.insp-num", { "data-insp-field": key },
      h("span.insp-num-lab", {}, label),
      h("input.field.insp-num-input" + (err ? ".invalid" : ""), {
        type: "text",
        inputmode: "decimal",
        value: strVal,
        disabled,
        "aria-label": label,
        "data-insp-input": key,
        onchange: e => {
          const parsed = parseNumericField(e.target.value, { min, max });
          if (!parsed.ok) {
            fieldErrors[key] = parsed.error;
            e.target.value = strVal;
            onChange();
            return;
          }
          delete fieldErrors[key];
          onCommit(parsed.value);
        },
      }),
      err ? h("span.insp-err", { role: "alert", "data-insp-error": key }, err) : null);
  }

  function renderColorTrigger({ id, label, value, disabled, tokenMode, onPick }) {
    const isOpen = openPicker === id;
    const tokens = boardTokens();
    const match = typeof value === "string" ? /^var\(\s*(--[A-Za-z0-9_-]+)\s*\)$/.exec(value.trim()) : null;
    const displayBg = match && tokens[match[1]] ? tokens[match[1]] : (typeof value === "string" ? value : "#ffffff");
    const displayLabel = match ? match[1] : (typeof value === "string" ? value : "Gradient");
    return h("div.insp-color-wrap", {},
      h("button.c.insp-color-btn", {
        type: "button",
        disabled,
        "aria-label": label,
        "aria-expanded": String(isOpen),
        "data-insp-color": id,
        onclick: () => { openPicker = isOpen ? null : id; onChange(); },
      },
      h("span.insp-color-dot", { style: { background: displayBg }, "aria-hidden": "true" }),
      h("span.insp-color-text", {}, displayLabel)),
      isOpen && !disabled
        ? h("div.insp-color-pop", { "data-insp-color-pop": id },
          createColorPicker({
            value: typeof value === "string" ? value : "#3b48e8",
            disabled,
            prefs,
            canvas,
            pickerState,
            tokens,
            tokenMode,
            onChange: next => { onPick(next); },
            onClose: () => { openPicker = null; onChange(); },
            h,
          }))
        : null);
  }

  function renderGeometryAndLayout(target) {
    const disabled = target.locked || !session.canWriteStream("board");
    const isNode = target.kind === "artboard-node";
    const isArtboardEl = target.kind === "artboard-el";
    const el = target.el;
    const node = target.node;
    const lay = node?.layout ?? {};
    const auto = el.customData?.autoLayout ?? null;
    const lc = el.customData?.layoutChild ?? null;

    // X, Y, W, H (+ Rotation for native & artboard element, NOT artboard inner nodes per Known Gap)
    const xVal = isNode ? (typeof lay.left === "number" ? lay.left : 0) : Math.round(el.x);
    const yVal = isNode ? (typeof lay.top === "number" ? lay.top : 0) : Math.round(el.y);
    const wVal = isNode ? (typeof lay.width === "number" ? lay.width : "") : Math.round(el.width);
    const hVal = isNode ? (typeof lay.height === "number" ? lay.height : "") : Math.round(el.height);

    const geomRow = h("div.insp-grid-2", {},
      numInput({
        key: "x", label: "X", value: xVal, disabled,
        onCommit: v => isNode
          ? commitArtboard(target, (b, p) => updateNodeLayout(b, node.id, { left: v }, p))
          : moveNativeElement(el.id, "x", v),
      }),
      numInput({
        key: "y", label: "Y", value: yVal, disabled,
        onCommit: v => isNode
          ? commitArtboard(target, (b, p) => updateNodeLayout(b, node.id, { top: v }, p))
          : moveNativeElement(el.id, "y", v),
      }),
      numInput({
        key: "w", label: "W", value: wVal, disabled, min: 1,
        onCommit: v => isNode
          ? commitArtboard(target, (b, p) => updateNodeLayout(b, node.id, { width: v }, p))
          : commitNative(el.id, x => { x.width = v; }),
      }),
      numInput({
        key: "h", label: "H", value: hVal, disabled, min: 1,
        onCommit: v => isNode
          ? commitArtboard(target, (b, p) => updateNodeLayout(b, node.id, { height: v }, p))
          : commitNative(el.id, x => { x.height = v; }),
      }),
      !isNode ? numInput({
        key: "rotation", label: "Rot°", value: radToDeg(el.angle), disabled, min: -360, max: 360,
        onCommit: v => commitNative(el.id, x => { x.angle = degToRad(v); }),
      }) : null,
    );

    // Absolute Breakout & Clips Content
    const absOn = isNode ? lay.position === "absolute" : lc?.pos === "absolute";
    const clipsOn = isNode || isArtboardEl
      ? lay.overflow === "hidden"
      : Boolean(el.customData?.frame?.clipsContent);

    const togglesRow = h("div.insp-row-wrap", {},
      (isNode || el.frameId) ? h("button.c" + (absOn ? ".on" : ""), {
        type: "button",
        disabled,
        "aria-pressed": String(absOn),
        "data-insp-toggle": "absolute",
        onclick: () => isNode
          ? commitArtboard(target, (b, p) => toggleAbsoluteBreakout(b, node.id, p))
          : commitNative(el.id, x => {
            const nextLc = { ...(x.customData?.layoutChild ?? {}) };
            if (nextLc.pos === "absolute") delete nextLc.pos;
            else nextLc.pos = "absolute";
            x.customData = { ...(x.customData ?? {}), layoutChild: nextLc };
          }),
      }, "Absolute") : null,
      (isNode || isArtboardEl || el.type === "frame") ? h("button.c" + (clipsOn ? ".on" : ""), {
        type: "button",
        disabled,
        "aria-pressed": String(clipsOn),
        "data-insp-toggle": "clips",
        onclick: () => (isNode || isArtboardEl)
          ? commitArtboard(target, (b, p) => updateNodeLayout(b, node.id, { overflow: b.nodes[node.id]?.layout?.overflow === "hidden" ? "visible" : "hidden" }, p))
          : commitNative(el.id, x => {
            const cur = Boolean(x.customData?.frame?.clipsContent);
            x.customData = { ...(x.customData ?? {}), frame: { ...(x.customData?.frame ?? {}), clipsContent: !cur } };
          }),
      }, "Clips content") : null,
    );

    // Sizing (Fixed / Hug / Fill)
    const sizingModeOf = (axis) => {
      if (isNode) {
        const val = axis === "w" ? lay.width : lay.height;
        if (val === "100%") return "fill";
        if (val === "auto" || val === undefined) return "hug";
        return "fixed";
      }
      return lc?.sizing?.[axis] ?? auto?.sizing?.[axis] ?? "fixed";
    };
    const setSizing = (axis, mode) => {
      if (isNode) {
        const prop = axis === "w" ? "width" : "height";
        const val = mode === "fill" ? "100%" : mode === "hug" ? "auto" : (typeof lay[prop] === "number" ? lay[prop] : 120);
        commitArtboard(target, (b, p) => updateNodeLayout(b, node.id, { [prop]: val }, p));
      } else {
        commitNative(el.id, x => {
          const curLc = { ...(x.customData?.layoutChild ?? {}) };
          curLc.sizing = { ...(curLc.sizing ?? {}), [axis]: mode };
          x.customData = { ...(x.customData ?? {}), layoutChild: curLc };
          if (x.type === "frame" && x.customData?.autoLayout) {
            x.customData.autoLayout = {
              ...x.customData.autoLayout,
              sizing: { ...(x.customData.autoLayout.sizing ?? {}), [axis]: mode },
            };
          }
        });
      }
    };
    const sizingRow = h("div.insp-grid-2", {},
      h("label.insp-sel-wrap", {},
        h("span.insp-num-lab", {}, "W Size"),
        h("select.field", {
          disabled,
          "aria-label": "Width sizing",
          "data-insp-sizing": "w",
          onchange: e => setSizing("w", e.target.value),
        }, ...["fixed", "hug", "fill"].map(m => h("option", { value: m, selected: sizingModeOf("w") === m }, m[0].toUpperCase() + m.slice(1))))),
      h("label.insp-sel-wrap", {},
        h("span.insp-num-lab", {}, "H Size"),
        h("select.field", {
          disabled,
          "aria-label": "Height sizing",
          "data-insp-sizing": "h",
          onchange: e => setSizing("h", e.target.value),
        }, ...["fixed", "hug", "fill"].map(m => h("option", { value: m, selected: sizingModeOf("h") === m }, m[0].toUpperCase() + m.slice(1))))),
    );

    // Layout container controls (Flex/Grid for artboard nodes; Auto Layout Flex only for native frames)
    const showContainerLayout = isNode || isArtboardEl || el.type === "frame";
    let layoutBlock = null;
    if (showContainerLayout) {
      const display = isNode || isArtboardEl ? (lay.display ?? "flex") : (auto?.dir ? "flex" : "none");
      const dir = isNode || isArtboardEl ? (lay.direction ?? "column") : (auto?.dir ?? "row");
      const wrapOn = isNode || isArtboardEl ? (lay.wrap === "wrap" || lay.wrap === true) : Boolean(auto?.wrap);
      const gapVal = isNode || isArtboardEl ? numVal(lay.gap, 0) : numVal(auto?.gap, 0);
      const alignVal = isNode || isArtboardEl ? (lay.align ?? "stretch") : (auto?.align ?? "start");
      const justifyVal = isNode || isArtboardEl ? (lay.justify ?? "start") : (auto?.justify ?? "start");

      const padObj = isNode || isArtboardEl
        ? (typeof lay.padding === "number"
          ? [lay.padding, lay.padding, lay.padding, lay.padding]
          : [numVal(lay.padding?.top, 0), numVal(lay.padding?.right, 0), numVal(lay.padding?.bottom, 0), numVal(lay.padding?.left, 0)])
        : [numVal(auto?.pad?.[0], 0), numVal(auto?.pad?.[1], 0), numVal(auto?.pad?.[2], 0), numVal(auto?.pad?.[3], 0)];

      const patchNativeAuto = patch => commitNative(el.id, x => {
        const prev = x.customData?.autoLayout ?? { dir: "row", gap: 8, pad: [0, 0, 0, 0], align: "start", justify: "start" };
        x.customData = { ...(x.customData ?? {}), autoLayout: { ...prev, ...patch } };
      });

      const displayChoices = isNode || isArtboardEl ? ["flex", "grid", "block"] : ["flex", "none"];
      const justifyChoices = isNode || isArtboardEl
        ? ["start", "center", "end", "between", "around", "evenly"]
        : ["start", "center", "end", "space-between"];
      const alignChoices = isNode || isArtboardEl
        ? ["start", "center", "end", "stretch"]
        : ["start", "center", "end"];

      layoutBlock = h("div.insp-sub", {},
        h("div.insp-row-wrap", {},
          ...displayChoices.map(d => h("button.c" + (display === d ? ".on" : ""), {
            type: "button",
            disabled,
            "aria-pressed": String(display === d),
            "data-insp-display": d,
            onclick: () => {
              if (isNode || isArtboardEl) {
                commitArtboard(target, (b, p) => updateNodeLayout(b, node.id, { display: d }, p));
              } else if (d === "flex") {
                patchNativeAuto({ dir: auto?.dir ?? "row" });
              } else {
                commitNative(el.id, x => {
                  const cd = { ...(x.customData ?? {}) };
                  delete cd.autoLayout;
                  x.customData = cd;
                });
              }
            },
          }, d === "none" ? "Off" : d[0].toUpperCase() + d.slice(1))),
          (display === "flex") ? ["row", "column"].map(d => h("button.c" + (dir === d ? ".on" : ""), {
            type: "button",
            disabled,
            "aria-pressed": String(dir === d),
            "data-insp-dir": d,
            onclick: () => (isNode || isArtboardEl)
              ? commitArtboard(target, (b, p) => updateNodeLayout(b, node.id, { direction: d }, p))
              : patchNativeAuto({ dir: d }),
          }, d === "row" ? "Row" : "Col")) : null,
          (display === "flex") ? h("button.c" + (wrapOn ? ".on" : ""), {
            type: "button",
            disabled,
            "aria-pressed": String(wrapOn),
            "data-insp-wrap": "1",
            onclick: () => (isNode || isArtboardEl)
              ? commitArtboard(target, (b, p) => {
                const curWrap = b.nodes[node.id]?.layout?.wrap;
                return updateNodeLayout(b, node.id, { wrap: (curWrap === "wrap" || curWrap === true) ? "nowrap" : "wrap" }, p);
              })
              : commitNative(el.id, x => {
                const prev = x.customData?.autoLayout ?? { dir: "row", gap: 8, pad: [0, 0, 0, 0], align: "start", justify: "start" };
                x.customData = { ...(x.customData ?? {}), autoLayout: { ...prev, wrap: !prev.wrap } };
              }),
          }, "Wrap") : null,
        ),
        (display === "flex" || display === "grid") ? h("div.insp-grid-2", {},
          numInput({
            key: "gap", label: "Gap", value: gapVal, disabled, min: 0,
            onCommit: v => (isNode || isArtboardEl)
              ? commitArtboard(target, (b, p) => updateNodeLayout(b, node.id, { gap: v }, p))
              : patchNativeAuto({ gap: v }),
          }),
          (display === "grid" && (isNode || isArtboardEl)) ? numInput({
            key: "columns", label: "Cols", value: numVal(lay.columns, 2), disabled, min: 1, max: 24,
            onCommit: v => commitArtboard(target, (b, p) => updateNodeLayout(b, node.id, { columns: Math.round(v) }, p)),
          }) : null,
          h("label.insp-sel-wrap", {},
            h("span.insp-num-lab", {}, "Align"),
            h("select.field", {
              disabled,
              "aria-label": "Align items",
              "data-insp-align": "1",
              onchange: e => (isNode || isArtboardEl)
                ? commitArtboard(target, (b, p) => updateNodeLayout(b, node.id, { align: e.target.value }, p))
                : patchNativeAuto({ align: e.target.value }),
            }, ...alignChoices.map(a => h("option", { value: a, selected: alignVal === a }, a)))),
          h("label.insp-sel-wrap", {},
            h("span.insp-num-lab", {}, "Justify"),
            h("select.field", {
              disabled,
              "aria-label": "Justify content",
              "data-insp-justify": "1",
              onchange: e => (isNode || isArtboardEl)
                ? commitArtboard(target, (b, p) => updateNodeLayout(b, node.id, { justify: e.target.value }, p))
                : patchNativeAuto({ justify: e.target.value }),
            }, ...justifyChoices.map(j => h("option", { value: j, selected: justifyVal === j }, j)))),
        ) : null,
        (display === "flex" || display === "grid") ? h("div.insp-grid-4", {},
          ...["T", "R", "B", "L"].map((side, idx) => numInput({
            key: `pad-${side}`,
            label: `P${side}`,
            value: padObj[idx],
            disabled,
            min: 0,
            onCommit: v => {
              if (isNode || isArtboardEl) {
                commitArtboard(target, (b, p) => {
                  const curLay = b.nodes[node.id]?.layout ?? {};
                  const curPad = typeof curLay.padding === "number"
                    ? [curLay.padding, curLay.padding, curLay.padding, curLay.padding]
                    : [numVal(curLay.padding?.top, 0), numVal(curLay.padding?.right, 0), numVal(curLay.padding?.bottom, 0), numVal(curLay.padding?.left, 0)];
                  curPad[idx] = v;
                  return updateNodeLayout(b, node.id, {
                    padding: { top: curPad[0], right: curPad[1], bottom: curPad[2], left: curPad[3] },
                  }, p);
                });
              } else {
                commitNative(el.id, x => {
                  const prev = x.customData?.autoLayout ?? { dir: "row", gap: 8, pad: [0, 0, 0, 0], align: "start", justify: "start" };
                  const curPad = [numVal(prev.pad?.[0], 0), numVal(prev.pad?.[1], 0), numVal(prev.pad?.[2], 0), numVal(prev.pad?.[3], 0)];
                  curPad[idx] = v;
                  x.customData = { ...(x.customData ?? {}), autoLayout: { ...prev, pad: curPad } };
                });
              }
            },
          })),
        ) : null,
      );
    }

    return section("layout", "Layout", geomRow, togglesRow, sizingRow, layoutBlock);
  }

  function renderStyleSection(target) {
    const disabled = target.locked || !session.canWriteStream("board");
    const isArt = target.kind === "artboard-node" || target.kind === "artboard-el";
    const el = target.el;
    const node = target.node;
    const st = isArt ? (node?.style ?? {}) : (el.customData?.style ?? {});
    const tokenMode = isArt ? "bind" : "copy";

    // Fill (solid vs linear gradient)
    const rawFill = isArt ? (st.fill ?? st.background ?? "#ffffff") : (st.fill ?? el.backgroundColor ?? "transparent");
    const isGrad = Boolean(rawFill && typeof rawFill === "object" && Array.isArray(rawFill.stops));
    const gradStart = isGrad ? (rawFill.stops[0]?.color ?? "#3B48E8") : (typeof rawFill === "string" && rawFill !== "transparent" ? rawFill : "#3B48E8");
    const gradEnd = isGrad ? (rawFill.stops[1]?.color ?? "#818CF8") : "#818CF8";
    const gradAngle = isGrad ? (typeof rawFill.angle === "number" ? rawFill.angle : parseFloat(String(rawFill.angle || "90")) || 90) : 90;

    const applySolidFill = color => {
      if (isArt) {
        commitArtboard(target, (b, p) => updateNodeStyle(b, node.id, { fill: color }, p));
      } else {
        commitNative(el.id, x => {
          x.backgroundColor = color;
          if (x.customData?.style?.fill) {
            const nextSt = { ...x.customData.style };
            delete nextSt.fill;
            x.customData = { ...x.customData, style: nextSt };
          }
        });
      }
    };
    const applyGradientFill = (angle, c0, c1) => {
      if (isArt) {
        commitArtboard(target, (b, p) => updateNodeStyle(b, node.id, {
          fill: { type: "linear-gradient", angle: `${angle}deg`, stops: [{ color: c0, position: "0%" }, { color: c1, position: "100%" }] },
        }, p));
      } else {
        commitNative(el.id, x => {
          x.customData = {
            ...(x.customData ?? {}),
            style: {
              ...(x.customData?.style ?? {}),
              fill: { type: "linear", angle, stops: [{ color: c0, offset: 0 }, { color: c1, offset: 1 }] },
            },
          };
        });
      }
    };

    const patchGradientFill = patch => {
      if (isArt) {
        commitArtboard(target, (b, p) => {
          const curFill = b.nodes[node.id]?.style?.fill;
          const curIsGrad = Boolean(curFill && typeof curFill === "object" && Array.isArray(curFill.stops));
          const curAngle = curIsGrad ? (typeof curFill.angle === "number" ? curFill.angle : parseFloat(String(curFill.angle || "90")) || 90) : gradAngle;
          const curC0 = curIsGrad ? (curFill.stops[0]?.color ?? gradStart) : gradStart;
          const curC1 = curIsGrad ? (curFill.stops[1]?.color ?? gradEnd) : gradEnd;
          const angle = patch.angle ?? curAngle;
          const c0 = patch.c0 ?? curC0;
          const c1 = patch.c1 ?? curC1;
          return updateNodeStyle(b, node.id, {
            fill: { type: "linear-gradient", angle: `${angle}deg`, stops: [{ color: c0, position: "0%" }, { color: c1, position: "100%" }] },
          }, p);
        });
      } else {
        commitNative(el.id, x => {
          const curFill = x.customData?.style?.fill;
          const curIsGrad = Boolean(curFill && typeof curFill === "object" && Array.isArray(curFill.stops));
          const curAngle = curIsGrad && typeof curFill.angle === "number" ? curFill.angle : gradAngle;
          const curC0 = curIsGrad ? (curFill.stops[0]?.color ?? gradStart) : gradStart;
          const curC1 = curIsGrad ? (curFill.stops[1]?.color ?? gradEnd) : gradEnd;
          const angle = patch.angle ?? curAngle;
          const c0 = patch.c0 ?? curC0;
          const c1 = patch.c1 ?? curC1;
          x.customData = {
            ...(x.customData ?? {}),
            style: {
              ...(x.customData?.style ?? {}),
              fill: { type: "linear", angle, stops: [{ color: c0, offset: 0 }, { color: c1, offset: 1 }] },
            },
          };
        });
      }
    };

    const fillModeRow = h("div.insp-row-wrap", {},
      h("button.c" + (!isGrad ? ".on" : ""), {
        type: "button", disabled, "data-insp-fill-mode": "solid",
        onclick: () => applySolidFill(gradStart),
      }, "Solid"),
      h("button.c" + (isGrad ? ".on" : ""), {
        type: "button", disabled, "data-insp-fill-mode": "gradient",
        onclick: () => applyGradientFill(gradAngle, gradStart, gradEnd),
      }, "Gradient"),
    );

    const fillControls = isGrad
      ? h("div.insp-sub", {},
        numInput({
          key: "grad-angle", label: "Angle°", value: gradAngle, disabled, min: -360, max: 360,
          onCommit: v => patchGradientFill({ angle: v }),
        }),
        h("div.insp-grid-2", {},
          renderColorTrigger({ id: "grad-0", label: "Gradient start color", value: gradStart, disabled, tokenMode, onPick: c => patchGradientFill({ c0: c }) }),
          renderColorTrigger({ id: "grad-1", label: "Gradient end color", value: gradEnd, disabled, tokenMode, onPick: c => patchGradientFill({ c1: c }) }),
        ))
      : renderColorTrigger({ id: "fill", label: "Fill color", value: rawFill, disabled, tokenMode, onPick: applySolidFill });

    // Opacity (0..100%)
    const opacityPct = isArt ? Math.round((st.opacity ?? 1) * 100) : Math.round(el.opacity ?? 100);
    const opacityField = numInput({
      key: "opacity", label: "Opacity %", value: opacityPct, disabled, min: 0, max: 100,
      onCommit: v => isArt
        ? commitArtboard(target, (b, p) => updateNodeStyle(b, node.id, { opacity: Math.round(v) / 100 }, p))
        : commitNative(el.id, x => { x.opacity = Math.round(v); }),
    });

    // Per-corner radii [TL, TR, BR, BL]
    const radiiArr = isArt
      ? (typeof st.radius === "number"
        ? [st.radius, st.radius, st.radius, st.radius]
        : [numVal(st.radius?.topLeft, 0), numVal(st.radius?.topRight, 0), numVal(st.radius?.bottomRight, 0), numVal(st.radius?.bottomLeft, 0)])
      : (Array.isArray(st.radii) && st.radii.length === 4 ? st.radii : [0, 0, 0, 0]);

    const radiiRow = h("div.insp-grid-4", {},
      ...["TL", "TR", "BR", "BL"].map((lbl, idx) => numInput({
        key: `rad-${lbl}`, label: lbl, value: radiiArr[idx], disabled, min: 0,
        onCommit: v => {
          if (isArt) {
            commitArtboard(target, (b, p) => {
              const curR = b.nodes[node.id]?.style?.radius;
              const curArr = typeof curR === "number"
                ? [curR, curR, curR, curR]
                : [numVal(curR?.topLeft, 0), numVal(curR?.topRight, 0), numVal(curR?.bottomRight, 0), numVal(curR?.bottomLeft, 0)];
              curArr[idx] = v;
              return updateNodeStyle(b, node.id, {
                radius: { topLeft: curArr[0], topRight: curArr[1], bottomRight: curArr[2], bottomLeft: curArr[3] },
              }, p);
            });
          } else {
            commitNative(el.id, x => {
              const prevR = x.customData?.style?.radii;
              const curArr = Array.isArray(prevR) && prevR.length === 4 ? [...prevR] : [0, 0, 0, 0];
              curArr[idx] = v;
              x.customData = { ...(x.customData ?? {}), style: { ...(x.customData?.style ?? {}), radii: curArr } };
            });
          }
        },
      })),
    );

    // Per-side borders [T, R, B, L]
    const borderSides = ["top", "right", "bottom", "left"];
    const readArtBorderWidths = bObj => borderSides.map(side => {
      if (bObj && typeof bObj === "object") {
        if (bObj[side]) return numVal(bObj[side].width, 0);
        if ("width" in bObj) return numVal(bObj.width, 0);
      }
      return 0;
    });
    const readNativeBorderWidths = bObj => borderSides.map(side => numVal(bObj?.[side]?.width, 0));
    const readArtBorderColor = bObj => bObj?.top?.color ?? bObj?.color ?? "#E3E0D8";
    const readNativeBorderColor = (bObj, strokeFallback) => bObj?.top?.color ?? strokeFallback ?? "#18181B";

    const curBorderWidths = isArt ? readArtBorderWidths(st.border) : readNativeBorderWidths(st.borders);
    const borderColor = isArt ? readArtBorderColor(st.border) : readNativeBorderColor(st.borders, el.strokeColor);

    const patchBorders = ({ idx = null, width = null, color = null }) => {
      if (isArt) {
        commitArtboard(target, (b, p) => {
          const curB = b.nodes[node.id]?.style?.border;
          const widths = readArtBorderWidths(curB);
          if (idx !== null && width !== null) widths[idx] = width;
          const nextColor = color ?? readArtBorderColor(curB);
          const map = {};
          borderSides.forEach((s, i) => {
            map[s] = { width: widths[i], style: widths[i] > 0 ? "solid" : "none", color: nextColor };
          });
          return updateNodeStyle(b, node.id, { border: map }, p);
        });
      } else {
        commitNative(el.id, x => {
          const curB = x.customData?.style?.borders;
          const widths = readNativeBorderWidths(curB);
          if (idx !== null && width !== null) widths[idx] = width;
          const nextColor = color ?? readNativeBorderColor(curB, x.strokeColor);
          const map = {};
          borderSides.forEach((s, i) => {
            map[s] = { width: widths[i], color: nextColor };
          });
          x.customData = { ...(x.customData ?? {}), style: { ...(x.customData?.style ?? {}), borders: map } };
        });
      }
    };
    const borderRow = h("div.insp-sub", {},
      h("div.insp-sub-lab", {}, "Borders (T / R / B / L)"),
      h("div.insp-grid-4", {},
        ...["T", "R", "B", "L"].map((lbl, idx) => numInput({
          key: `bw-${lbl}`, label: lbl, value: curBorderWidths[idx], disabled, min: 0, max: 64,
          onCommit: v => patchBorders({ idx, width: v }),
        }))),
      renderColorTrigger({ id: "border-color", label: "Border color", value: borderColor, disabled, tokenMode, onPick: c => patchBorders({ color: c }) }),
    );

    // Elevation shadow presets + editable values
    const curShadow = Array.isArray(st.shadows) && st.shadows[0] ? st.shadows[0] : null;
    const writeShadow = nextShadow => {
      if (isArt) {
        const list = nextShadow
          ? [{
            x: nextShadow.x,
            y: nextShadow.y,
            blur: nextShadow.blur,
            spread: nextShadow.spread ?? 0,
            color: hexWithOpacityToRgba(nextShadow.color, nextShadow.opacity),
          }]
          : [];
        commitArtboard(target, (b, p) => updateNodeStyle(b, node.id, { shadows: list }, p));
      } else {
        const list = nextShadow ? [{ x: nextShadow.x, y: nextShadow.y, blur: nextShadow.blur, spread: nextShadow.spread ?? 0, color: nextShadow.color, opacity: nextShadow.opacity ?? 0.2 }] : [];
        commitNative(el.id, x => {
          x.customData = { ...(x.customData ?? {}), style: { ...(x.customData?.style ?? {}), shadows: list } };
        });
      }
    };
    const patchShadow = patch => {
      if (isArt) {
        commitArtboard(target, (b, p) => {
          const prev = Array.isArray(b.nodes[node.id]?.style?.shadows) && b.nodes[node.id].style.shadows[0]
            ? b.nodes[node.id].style.shadows[0]
            : { x: 0, y: 2, blur: 6, spread: 0, color: "rgba(24, 24, 27, 0.12)" };
          const next = { ...prev, ...patch };
          return updateNodeStyle(b, node.id, {
            shadows: [{ x: next.x, y: next.y, blur: next.blur, spread: next.spread ?? 0, color: next.color }],
          }, p);
        });
      } else {
        commitNative(el.id, x => {
          const prev = Array.isArray(x.customData?.style?.shadows) && x.customData.style.shadows[0]
            ? x.customData.style.shadows[0]
            : { x: 0, y: 2, blur: 6, spread: 0, color: "#18181b", opacity: 0.12 };
          const next = { ...prev, ...patch };
          x.customData = {
            ...(x.customData ?? {}),
            style: { ...(x.customData?.style ?? {}), shadows: [next] },
          };
        });
      }
    };
    const shadowSection = h("div.insp-sub", {},
      h("div.insp-sub-lab", {}, "Elevation"),
      h("div.insp-row-wrap", {},
        ...SHADOW_PRESETS.map(p => h("button.c" + ((p.shadow === null && !curShadow) || (p.shadow && curShadow && curShadow.y === p.shadow.y && curShadow.blur === p.shadow.blur) ? ".on" : ""), {
          type: "button",
          disabled,
          "data-insp-shadow-preset": p.id,
          onclick: () => writeShadow(p.shadow ? { ...p.shadow } : null),
        }, p.label))),
      curShadow ? h("div.insp-grid-4", {},
        numInput({ key: "sh-x", label: "X", value: numVal(curShadow.x, 0), disabled, onCommit: v => patchShadow({ x: v }) }),
        numInput({ key: "sh-y", label: "Y", value: numVal(curShadow.y, 0), disabled, onCommit: v => patchShadow({ y: v }) }),
        numInput({ key: "sh-b", label: "Blur", value: numVal(curShadow.blur, 0), disabled, min: 0, onCommit: v => patchShadow({ blur: v }) }),
        numInput({ key: "sh-s", label: "Sprd", value: numVal(curShadow.spread, 0), disabled, onCommit: v => patchShadow({ spread: v }) }),
      ) : null,
    );

    return section("style", "Style", fillModeRow, fillControls, opacityField, h("div.insp-sub-lab", {}, "Corner radius"), radiiRow, borderRow, shadowSection);
  }

  function renderTypographySection(target) {
    const disabled = target.locked || !session.canWriteStream("board");
    const isArtNode = target.kind === "artboard-node";
    const isNativeText = target.kind === "native" && target.el.type === "text";
    const isArtText = isArtNode && (target.node.type === "text" || target.node.type === "button" || target.node.type === "badge" || target.node.type === "input");
    if (!isArtText && !isNativeText) return null;

    if (isArtText) {
      const node = target.node;
      const typo = node.style?.typography ?? {};
      const patchTypo = patch => commitArtboard(target, (b, p) => {
        const curTypo = b.nodes[node.id]?.style?.typography ?? {};
        return updateNodeStyle(b, node.id, { typography: { ...curTypo, ...patch } }, p);
      });
      return section("typography", "Typography",
        renderColorTrigger({
          id: "text-color",
          label: "Text color",
          value: node.style?.color ?? "#18181B",
          disabled,
          tokenMode: "bind",
          onPick: c => commitArtboard(target, (b, p) => updateNodeStyle(b, node.id, { color: c }, p)),
        }),
        h("label.insp-sel-wrap", {},
          h("span.insp-num-lab", {}, "Font"),
          h("select.field", {
            disabled, "aria-label": "Font family", "data-insp-font": "1",
            onchange: e => patchTypo({ fontFamily: e.target.value }),
          }, ...["Inter, sans-serif", "Georgia, serif", "ui-monospace, monospace"].map(f =>
            h("option", { value: f, selected: (typo.fontFamily ?? "Inter, sans-serif") === f }, f.split(",")[0])))),
        h("div.insp-grid-2", {},
          h("label.insp-sel-wrap", {},
            h("span.insp-num-lab", {}, "Weight"),
            h("select.field", {
              disabled, "aria-label": "Font weight", "data-insp-weight": "1",
              onchange: e => patchTypo({ weight: Number(e.target.value) }),
            }, ...[400, 500, 600, 700, 800].map(w => h("option", { value: String(w), selected: (typo.weight ?? 400) === w }, String(w))))),
          numInput({ key: "font-size", label: "Size", value: numVal(typo.size, 14), disabled, min: 6, max: 256, onCommit: v => patchTypo({ size: v }) }),
          numInput({ key: "line-height", label: "Line H", value: numVal(typo.lineHeight, 1.4), disabled, min: 0.5, max: 10, onCommit: v => patchTypo({ lineHeight: v }) }),
          numInput({ key: "letter-spacing", label: "Track", value: numVal(typo.letterSpacing, 0), disabled, min: -10, max: 40, onCommit: v => patchTypo({ letterSpacing: v }) }),
        ),
        h("div.insp-row-wrap", {},
          ...["left", "center", "right"].map(a => h("button.c" + ((typo.align ?? "left") === a ? ".on" : ""), {
            type: "button", disabled, "data-insp-text-align": a,
            onclick: () => patchTypo({ align: a }),
          }, a[0].toUpperCase() + a.slice(1))),
          h("button.c" + (typo.ellipsis ? ".on" : ""), {
            type: "button", disabled, "aria-pressed": String(Boolean(typo.ellipsis)), "data-insp-ellipsis": "1",
            onclick: () => commitArtboard(target, (b, p) => {
              const curTypo = b.nodes[node.id]?.style?.typography ?? {};
              return updateNodeStyle(b, node.id, { typography: { ...curTypo, ellipsis: !curTypo.ellipsis } }, p);
            }),
          }, "Ellipsis"),
        ),
      );
    }

    // Native text element: includes Italic and Max lines
    const el = target.el;
    const typo = el.customData?.style?.typography ?? {};
    const patchNativeTypo = patch => commitNative(el.id, x => {
      x.customData = {
        ...(x.customData ?? {}),
        style: { ...(x.customData?.style ?? {}), typography: { ...(x.customData?.style?.typography ?? {}), ...patch } },
      };
    });
    return section("typography", "Typography",
      h("label.insp-sel-wrap", {},
        h("span.insp-num-lab", {}, "Font"),
        h("select.field", {
          disabled, "aria-label": "Font family", "data-insp-font": "1",
          onchange: e => commitNative(el.id, x => { x.fontFamily = FONT_FAMILY[e.target.value] ?? 2; }),
        }, ...Object.keys(FONT_FAMILY).map(k => h("option", { value: k, selected: fontClass(el.fontFamily) === k }, k)))),
      h("div.insp-grid-2", {},
        h("label.insp-sel-wrap", {},
          h("span.insp-num-lab", {}, "Weight"),
          h("select.field", {
            disabled, "aria-label": "Font weight", "data-insp-weight": "1",
            onchange: e => patchNativeTypo({ weight: Number(e.target.value) }),
          }, ...[400, 500, 600, 700, 800].map(w => h("option", { value: String(w), selected: (typo.weight ?? 400) === w }, String(w))))),
        numInput({ key: "font-size", label: "Size", value: numVal(el.fontSize, 20), disabled, min: 6, max: 256, onCommit: v => commitNative(el.id, x => { x.fontSize = v; }) }),
        numInput({ key: "line-height", label: "Line H", value: numVal(el.lineHeight, 1.25), disabled, min: 0.5, max: 10, onCommit: v => commitNative(el.id, x => { x.lineHeight = v; }) }),
        numInput({ key: "letter-spacing", label: "Track", value: numVal(typo.letterSpacing, 0), disabled, min: -10, max: 40, onCommit: v => patchNativeTypo({ letterSpacing: v }) }),
        numInput({ key: "max-lines", label: "Max lines", value: typo.maxLines ?? 0, disabled, min: 0, max: 100, onCommit: v => patchNativeTypo({ maxLines: Math.round(v) || undefined }) }),
      ),
      h("div.insp-row-wrap", {},
        ...["left", "center", "right"].map(a => h("button.c" + ((el.textAlign ?? "left") === a ? ".on" : ""), {
          type: "button", disabled, "data-insp-text-align": a,
          onclick: () => commitNative(el.id, x => { x.textAlign = a; }),
        }, a[0].toUpperCase() + a.slice(1))),
        h("button.c" + (typo.italic ? ".on" : ""), {
          type: "button", disabled, "aria-pressed": String(Boolean(typo.italic)), "data-insp-italic": "1",
          onclick: () => commitNative(el.id, x => {
            const curTypo = x.customData?.style?.typography ?? {};
            x.customData = {
              ...(x.customData ?? {}),
              style: { ...(x.customData?.style ?? {}), typography: { ...curTypo, italic: !curTypo.italic } },
            };
          }),
        }, "Italic"),
      ),
    );
  }

  function renderPrototypeLinkSection(target) {
    const disabled = target.locked || !session.canWriteStream("board");
    const isArtNode = target.kind === "artboard-node";
    const allowHttps = !isArtNode;
    const currentLink = isArtNode ? (target.node.link ?? "") : (target.el.link ?? "");
    const frames = listNamedFrames(session.eds.board.doc);
    const views = viewsOf(session.eds.board.doc);

    const options = [
      { value: "", label: "None" },
      { value: "#back", label: "Back (#back)" },
      ...frames.map(f => ({ value: `#frame=${f.id}`, label: `Frame: ${f.name || f.id}` })),
      ...views.map(v => ({ value: `#view=${v.id}`, label: `View: ${v.name || v.id}` })),
    ];

    const commitLink = raw => {
      const res = validateInspectorLink(raw, { allowHttps });
      if (!res.ok) {
        fieldErrors.link = res.error;
        onChange();
        return;
      }
      delete fieldErrors.link;
      if (isArtNode) {
        commitArtboard(target, (b, p) => updateNodeProps(b, target.node.id, { link: res.value }, p));
      } else {
        commitNative(target.el.id, x => { x.link = res.value; });
      }
    };

    return section("link", "Prototype link",
      h("select.field", {
        disabled,
        "aria-label": "Prototype link target",
        "data-insp-link-select": "1",
        onchange: e => commitLink(e.target.value),
      }, ...options.map(o => h("option", { value: o.value, selected: currentLink === o.value }, o.label))),
      allowHttps ? h("input.field", {
        type: "text",
        value: currentLink,
        placeholder: "https://… or #frame=…",
        disabled,
        "aria-label": "External HTTPS or prototype link",
        "data-insp-link-url": "1",
        onchange: e => commitLink(e.target.value),
      }) : null,
      fieldErrors.link ? h("div.insp-err", { role: "alert", "data-insp-error": "link" }, fieldErrors.link) : null,
    );
  }

  // D1: Components & Variants (instance nodes ONLY)
  function renderComponentSection(target) {
    if (target.kind !== "artboard-node" || target.node?.type !== "instance") return null;
    const disabled = target.locked || !session.canWriteStream("board");
    const node = target.node;
    const comp = target.ast?.components?.[node.componentId];
    const variantKeys = comp?.variants && typeof comp.variants === "object" ? Object.keys(comp.variants) : [];
    const compTextNodes = comp?.nodes
      ? Object.values(comp.nodes).filter(n => n && !n.isDeleted && (n.type === "text" || n.type === "button" || n.type === "badge"))
      : [];
    const compRootId = comp?.rootId ?? null;
    const rootBgOverride = compRootId ? (node.overrides?.[compRootId]?.style?.background ?? node.overrides?.[compRootId]?.style?.fill ?? "") : "";

    return section("component", "Component",
      h("div.insp-comp-head", { "data-insp-component": node.componentId },
        h("span.insp-comp-badge", { "data-insp-component-badge": "1" },
          icon("component", { size: 13 }),
          h("span", {}, comp?.name || node.componentId)),
        h("button.c.insp-detach-btn", {
          type: "button",
          disabled,
          title: "Detach instance into editable nodes",
          "aria-label": "Detach Instance",
          "data-insp-detach": "1",
          onclick: () => commitArtboard(target, (b, p) => detachNodeInstance(b, node.id, p)),
        }, icon("detach", { size: 12 }), "Detach")),
      variantKeys.length > 0 ? h("label.insp-sel-wrap", {},
        h("span.insp-num-lab", {}, "Variant"),
        h("select.field", {
          disabled,
          "aria-label": "Component variant",
          "data-insp-variant": "1",
          onchange: e => {
            const nextVar = e.target.value || undefined;
            commitArtboard(target, (b, p) => setInstanceVariant(b, node.id, nextVar, p));
          },
        },
        h("option", { value: "", selected: !node.variant }, "Default"),
        ...variantKeys.map(v => h("option", { value: v, selected: node.variant === v }, v)))) : null,
      compTextNodes.map(tn => {
        const curText = node.overrides?.[tn.id]?.text ?? tn.text ?? "";
        return h("label.insp-sel-wrap", {},
          h("span.insp-num-lab", {}, `Override: ${tn.name || tn.id}`),
          h("input.field", {
            type: "text",
            value: curText,
            disabled,
            "aria-label": `Override text for ${tn.name || tn.id}`,
            "data-insp-override-text": tn.id,
            onchange: e => commitArtboard(target, (b, p) => setInstanceOverride(b, node.id, tn.id, { text: e.target.value }, p)),
          }));
      }),
      compRootId ? h("label.insp-sel-wrap", {},
        h("span.insp-num-lab", {}, "Override fill"),
        h("input.field", {
          type: "text",
          value: typeof rootBgOverride === "string" ? rootBgOverride : "",
          placeholder: "#hex or var(--token)",
          disabled,
          "aria-label": "Override component fill",
          "data-insp-override-fill": compRootId,
          onchange: e => {
            const val = e.target.value.trim();
            if (!val) return;
            commitArtboard(target, (b, p) => setInstanceOverride(b, node.id, compRootId, { style: { fill: val } }, p));
          },
        })) : null,
    );
  }

  // D2: + Add Node quick-insert bar (artboard selections only)
  function renderAddNodeSection(target) {
    if ((target.kind !== "artboard-node" && target.kind !== "artboard-el") || !target.ast) return null;
    const disabled = target.locked || !session.canWriteStream("board");
    const addType = type => {
      if (disabled) return;
      const latestAst = getAst(target.el.id);
      const latestHash = getAstHash(target.el.id);
      const initBase = latestAst && latestHash ? latestAst : target.ast;
      const initHash = latestAst && latestHash ? latestHash : target.hash;
      const initTarget = resolveInsertTarget(initBase, target.node?.id);
      const nodeSpec = buildDefaultNode(type);
      let newNodeId = null;
      let resolvedParentId = initTarget.parentId;
      writeAst({ id: target.el.id, base: initBase, hash: initHash, nodeId: initTarget.parentId }, (base, peer) => {
        const { parentId, index } = resolveInsertTarget(base, target.node?.id);
        resolvedParentId = parentId;
        const next = insertNode(base, parentId, nodeSpec, index, peer);
        newNodeId = Object.keys(next.nodes).find(id => !Object.hasOwn(base.nodes, id)) ?? null;
        return next;
      }).then(() => {
        if (newNodeId) {
          setNodeSelection({
            el: target.el,
            ast: getAst(target.el.id) ?? initBase,
            hash: getAstHash(target.el.id) ?? initHash,
            rows: [],
            row: { nodeId: newNodeId, parentId: resolvedParentId, type, rect: { x: 0, y: 0, width: target.el.width, height: target.el.height }, isText: type === "text" },
          });
        }
        onChange();
      }, err => toast(err?.message ?? String(err), 4000));
    };

    return section("add-node", "+ Add Node",
      h("div.insp-add-grid", { "data-insp-add-bar": "1" },
        ...ADD_NODE_TYPES.map(item => h("button.c.insp-add-btn", {
          type: "button",
          disabled,
          "aria-label": `Add ${item.label} node`,
          "data-add-node": item.type,
          onclick: () => addType(item.type),
        }, item.label))));
  }

  // D3: Code Export panel (artboard selections only; hidden for native-only selections)
  function renderCodeExportSection(target) {
    if ((target.kind !== "artboard-node" && target.kind !== "artboard-el") || !target.ast) return null;
    const title = artboardOf(target.el)?.title || target.ast.nodes?.[target.ast.rootId]?.name || "Artboard";
    const componentName = title.replace(/[^A-Za-z0-9_]+/g, "").replace(/^[^A-Za-z]+/, "") || "Artboard";
    const safeCompName = componentName[0].toUpperCase() + componentName.slice(1);

    const copyCode = async (format, label) => {
      try {
        const code = exportArtboardCode(target.ast, boardTokens(), format, { title, componentName: safeCompName });
        const clip = globalThis.navigator?.clipboard;
        if (!clip || typeof clip.writeText !== "function") throw new Error("Clipboard unavailable");
        await clip.writeText(code);
        delete fieldErrors.export;
        toast(`Copied ${label}`, 1800);
        onChange();
      } catch (err) {
        const msg = `Export failed: ${err instanceof Error ? err.message : String(err)}`;
        fieldErrors.export = msg;
        toast(msg, 4000);
        onChange();
      }
    };

    const downloadJsx = () => {
      try {
        const code = exportArtboardCode(target.ast, boardTokens(), "react", { title, componentName: safeCompName });
        const blob = new Blob([code], { type: "text/javascript;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${safeCompName}.jsx`;
        a.click();
        URL.revokeObjectURL?.(url);
        delete fieldErrors.export;
        toast(`Downloaded ${safeCompName}.jsx`, 1800);
        onChange();
      } catch (err) {
        const msg = `Download failed: ${err instanceof Error ? err.message : String(err)}`;
        fieldErrors.export = msg;
        toast(msg, 4000);
        onChange();
      }
    };

    return section("code-export", "Code Export",
      h("div.insp-export-col", { "data-insp-code-export": "1" },
        h("button.c.insp-export-btn", {
          type: "button",
          "data-export-react": "1",
          onclick: () => copyCode("react", "React + Tailwind"),
        }, icon("copy", { size: 13 }), "Copy React + Tailwind"),
        h("button.c.insp-export-btn", {
          type: "button",
          "data-export-html": "1",
          onclick: () => copyCode("html", "HTML + CSS"),
        }, icon("code", { size: 13 }), "Copy HTML + CSS"),
        h("button.c.insp-export-btn", {
          type: "button",
          "data-export-jsx": "1",
          onclick: downloadJsx,
        }, icon("export", { size: 13 }), "Download JSX"),
        fieldErrors.export ? h("div.insp-err", { role: "alert", "data-insp-error": "export" }, fieldErrors.export) : null));
  }

  function render(host) {
    const target = resolveTarget();
    const title = !target
      ? "Design"
      : target.kind === "artboard-node"
        ? `${target.node.name || target.node.type}`
        : target.kind === "artboard-el"
          ? (artboardOf(target.el)?.title || "UI Artboard")
          : (target.el.name || target.el.type);

    const head = h("div.design-insp-head", {},
      h("span.design-insp-title", { title }, title),
      target?.locked ? h("span.insp-locked-badge", { "data-insp-locked": "1" }, icon("lock", { size: 12 }), " Locked") : null,
      h("button.tb.design-close-btn", {
        type: "button",
        title: "Hide design panels (⌘\\)",
        "aria-label": "Hide design panels",
        onclick: () => onHide(),
      }, icon("close", { size: 14 })));

    if (!target) {
      replace(host, head, h("div.dock-empty", {}, "Select a UI artboard or styled element."));
      return;
    }

    const extra = renderExtraSections({
      target,
      session,
      boardTokens,
      commitArtboard,
      commitNative,
      setNodeSelection,
      onChange,
      toast,
      section,
    });

    replace(host, head,
      h("div.design-insp-body", {},
        ...extra.filter(s => s?.placement === "top").map(s => s.node),
        renderComponentSection(target),
        renderAddNodeSection(target),
        renderGeometryAndLayout(target),
        renderStyleSection(target),
        renderTypographySection(target),
        renderPrototypeLinkSection(target),
        renderCodeExportSection(target),
        ...extra.filter(s => s?.placement !== "top").map(s => s.node),
      ));
  }

  return { render, resolveTarget };
}
