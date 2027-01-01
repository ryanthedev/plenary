// @ts-check
/**
 * @module web/adapters/dom/design-inspector
 * Right Floating Numeric Design Inspector (268px): component and variants, + Add Node bar, content, geometry & layout,
 * style & tokens, typography, prototype links and code export. Its sections are in `./inspector-*.js`.
 *
 * Every artboard edit routes through `createAstWriter` + `artboard-author.js`;
 * every native edit runs in one `Editor` transaction via `session.act("board", ...)`.
 */

import { artboardOf } from "../../../packages/core/artboard.js";
import { isLabel } from "../../../packages/core/model.js";
import { listPrototypeTargets, viewsOf } from "../../../packages/core/views.js";
import { assertValidUiAst, getOrderedChildren } from "../../../packages/core/ui-ast.js";
import { emitHtmlCss, emitReactTailwind } from "../../../packages/core/ui-ast-emit.js";
import { designTokens } from "./artboard-overlay.js";
import { insertNode, patchNodeProps, updateNodeProps, updateNodeStyle } from "./artboard-edit.js";
import { tokenRevision } from "./design-revision.js";
import { h, replace } from "./dom.js";
import { icon } from "./icons.js";
import { createImageImporter } from "./image-import.js";
import { renderComponent } from "./inspector-components.js";
import { createIconPicker, renderContent } from "./inspector-content.js";
import { createFields } from "./inspector-fields.js";
import { renderLayout } from "./inspector-layout.js";
import { renderStyle } from "./inspector-style.js";
import { renderTypography } from "./inspector-typography.js";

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
  Object.freeze({ type: "select", label: "Select" }),
  Object.freeze({ type: "progress", label: "Progress" }),
  Object.freeze({ type: "slider", label: "Slider" }),
  Object.freeze({ type: "switch", label: "Switch" }),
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
        props: { name: "plus", size: 20 },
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
    case "progress":
      return {
        type: "progress",
        name: "Progress",
        layout: { width: "fill" },
        props: { value: 65, max: 100, height: 8, radius: 999, trackColor: "#E5E7EB", barColor: "#3B82F6" },
      };
    case "slider":
      return {
        type: "slider",
        name: "Slider",
        layout: { width: "fill" },
        props: { value: 65, min: 0, max: 100, trackHeight: 6, thumbSize: 18, trackColor: "#E5E7EB", fillColor: "#C45D35", thumbColor: "#FFFFFF" },
      };
    case "switch":
      return {
        type: "switch",
        name: "Switch",
        props: { checked: true, width: 44, height: 24, activeColor: "#34C759", inactiveColor: "#D1D5DB", thumbColor: "#FFFFFF" },
      };
    case "select":
      return {
        type: "select",
        name: "Select",
        layout: { padding: { top: 8, right: 12, bottom: 8, left: 12 } },
        props: { value: "Option 1", options: ["Option 1", "Option 2"] },
        style: { background: "#FFFFFF", color: "#18181B", radius: 999, border: { width: 1, style: "solid", color: "#D4D4D8" }, typography: { size: 13, weight: 500 } },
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

/** @typedef {import("./inspector-values.js").Rect} Rect */
/**
 * Everything a section needs: the fields, the writes, and who may use them. Made once per redraw.
 * @typedef {Fields & {
 *   session: any, state: ReturnType<typeof newState>, boardTokens: () => Record<string, string>, toast: (text: string, ms?: number) => void, changed: () => void,
 *   disabled: boolean, isArt: boolean, isRoot: boolean,
 *   commitArtboard: (target: any, transform: (base: any, peer: string) => any, o?: { key?: string }) => Promise<void>,
 *   commitNative: (id: string, mutate: (element: any, tx: any) => void) => void,
 *   moveNative: (id: string, axis: "x" | "y", value: number) => void,
 *   write: (patch: Record<string, any> | ((props: any) => Record<string, any>)) => Promise<void>,
 *   writeStyle: (patch: Record<string, any>) => Promise<void>,
 *   rectOf: (nodeId: string) => Rect | null, isCurrent: (target: any) => boolean,
 *   iconPicker: ReturnType<typeof createIconPicker>, importImage: (source: File | Blob | string) => Promise<string>,
 *   components: import("./component-actions.js").ComponentActions | null, makeComponent: (() => void) | null, canMakeComponent: () => boolean,
 *   fieldErrors: Record<string, string>,
 * }} InspectorContext
 */
/** @typedef {import("./inspector-fields.js").Fields} Fields */

/** What the inspector remembers about one target between redraws. */
const newState = () => ({
  /** The border side edited, null for all of them. @type {number | null} */
  borderSide: null,
  customFont: false, importing: false, address: "", savingVariant: false, variantName: "",
});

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
 *   components?: import("./component-actions.js").ComponentActions | null,
 *   makeComponent?: (() => void) | null,
 *   canMakeComponent?: () => boolean,
 *   copyCss?: ((target: any) => void) | null,
 *   nodeRectOf?: ((elementId: string, nodeId: string) => Rect | null) | null,
 *   importImage?: (source: File | Blob | string) => Promise<string>,
 * }} deps
 *   components: variants can be made, changed and deleted. copyCss: given the target with the `row` the page's copy commands take.
 *   nodeRectOf: where a node is laid out, in its artboard's pixels. importImage: a picture as the data URI a design may hold.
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
  components = null,
  makeComponent = null,
  canMakeComponent = () => true,
  copyCss = null,
  nodeRectOf = null,
  importImage = createImageImporter({ note: text => toast(text, 4000) }),
}) {
  let revision = 0, identity = "", state = newState();
  /** @type {ReturnType<typeof createIconPicker> | null} */
  let iconPicker = null;
  const changed = () => { revision++; onChange(); };
  const doc = () => session.eds.board.doc;
  const canWrite = () => session.canWriteStream("board") && !session.readOnly;

  const tokenCache = { raw: /** @type {unknown} */ (undefined), tokens: /** @type {Record<string, string>} */ ({}) };
  /** The board's tokens as artboards use them; the same object until they change. */
  function boardTokens() {
    const raw = doc().appState?.herdr?.tokens;
    if (raw !== tokenCache.raw) {
      tokenCache.raw = raw;
      tokenCache.tokens = raw && typeof raw === "object" && !Array.isArray(raw) ? designTokens(raw) : {};
    }
    return tokenCache.tokens;
  }

  const fields = createFields({ parseNumber: parseNumericField, boardTokens, changed, prefs, canvas });
  const { errors: fieldErrors, section } = fields;

  const linkCache = { doc: /** @type {any} */ (null), rev: -1, views: /** @type {unknown} */ (null), options: /** @type {string[][]} */ ([]), revision: 0 };
  /** What a prototype link can lead to. Listed once per document revision. */
  function linkTargets() {
    const d = doc(), views = d.appState?.herdr?.views;
    if (linkCache.doc === d && linkCache.rev === d.rev && linkCache.views === views) return linkCache;
    const options = [
      ...listPrototypeTargets(d).map(t => [`#frame=${t.id}`, `${t.kind === "artboard" ? "Artboard" : "Frame"}: ${t.name || t.id}`]),
      ...viewsOf(d).map(v => [`#view=${v.id}`, `View: ${v.name || v.id}`]),
    ];
    if (JSON.stringify(options) !== JSON.stringify(linkCache.options)) linkCache.revision++;
    return Object.assign(linkCache, { doc: d, rev: d.rev, views, options });
  }

  /** Resolve the current inspector target: artboard inner node, artboard element, or native element. */
  function resolveTarget() {
    const nodeSel = getNodeSelection();
    if (nodeSel?.el && nodeSel?.row?.nodeId) {
      const el = doc().get(nodeSel.el.id), latest = getAst(nodeSel.el.id), latestHash = getAstHash(nodeSel.el.id);
      // A design and its hash always come together: the writer rebases on the one the hash names.
      const [ast, hash] = latest && latestHash ? [latest, latestHash] : [nodeSel.ast, nodeSel.hash];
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
      const ast = getAst(el.id) ?? null, node = ast?.nodes?.[ast.rootId] ?? null;
      return { kind: /** @type {const} */ ("artboard-el"), el, ast, hash: ptr.astSha256, node, locked: Boolean(el.locked) || Boolean(node?.provenance?.lockedByUser) };
    }
    return { kind: /** @type {const} */ ("native"), el, locked: Boolean(el.locked) };
  }
  const identityOf = target => (target ? `${target.el.id}:${target.kind === "native" ? "" : target.node?.id ?? target.ast?.rootId ?? ""}` : "");
  /** An artboard whose design is still loading and the same one loaded are one target. */
  const sameTarget = (a, b) => a === b || (a !== "" && b !== "" && a.split(":")[0] === b.split(":")[0] && (a.endsWith(":") || b.endsWith(":")));
  const isCurrent = target => identityOf(resolveTarget()) === identityOf(target);

  /** Where a node is laid out. Without the page's answer only the selected one is known, and the artboard itself. @returns {Rect | null} */
  function rectIn(target, id) {
    if (nodeRectOf) return nodeRectOf(target.el.id, id);
    if (id === target.ast?.rootId) return { x: 0, y: 0, width: target.el.width, height: target.el.height };
    const row = getNodeSelection()?.row;
    return row?.nodeId === id ? row.rect ?? null : null;
  }

  /**
   * Save one edit of the target's design. Nothing is written while the design loads, or to what is locked or gone.
   * @param {any} target @param {(base: any, peer: string) => any} transform @param {{ key?: string }} [o]  key: the field that shows a refusal; without one it is a toast
   */
  async function commitArtboard(target, transform, { key } = {}) {
    if (!canWrite() || !target?.node) return;
    const el = doc().get(target.el.id);
    if (!el || el.isDeleted || el.locked) return;
    const latestAst = getAst(target.el.id), latestHash = getAstHash(target.el.id);
    const [base, hash] = latestAst && latestHash ? [latestAst, latestHash] : [target.ast, target.hash];
    const node = base?.nodes?.[target.node.id];
    if (!hash || !node || node.isDeleted || isArtboardNodeLocked(base, node.id)) return;
    try { await writeAst({ id: el.id, base, hash, nodeId: node.id, refused: () => {} }, transform); }
    catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (key && isCurrent(target)) fieldErrors[key] = text; else toast(text, 4000);
    }
    changed();
  }

  function commitNative(elId, mutate) {
    if (!canWrite()) return;
    const cur = doc().get(elId);
    if (!cur || cur.locked) return;
    session.act("board", ed => {
      ed.transact(tx => {
        const x = tx.get(elId);
        if (!x || x.locked) return;
        mutate(x, tx);
      });
    });
    changed();
  }

  /**
   * Move a native element along `x` or `y` by delta, expanding containers and bound labels
   * via `ed.expandMoveIds` so frames move together with their children in one undo step.
   */
  function moveNative(elId, axis, nextValue) {
    if (!canWrite()) return;
    const cur = doc().get(elId);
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
    changed();
  }

  /** @param {any} target @returns {InspectorContext} */
  function contextOf(target) {
    const isArt = target.kind !== "native", id = target.node?.id;
    return /** @type {InspectorContext} */ ({
      ...fields, session, state, boardTokens, toast, changed, commitArtboard, commitNative, moveNative, importImage, components, makeComponent, canMakeComponent, isCurrent, fieldErrors,
      disabled: target.locked || !canWrite(), isArt, isRoot: isArt && (target.kind === "artboard-el" || id === target.ast.rootId),
      colorTrigger: o => fields.colorTrigger({ tokenMode: isArt ? "bind" : "copy", ...o }),
      write: patch => commitArtboard(target, (b, p) => patchNodeProps(b, id, typeof patch === "function" ? patch(b.nodes[id].props ?? {}) : patch, p)),
      writeStyle: patch => commitArtboard(target, (b, p) => updateNodeStyle(b, id, patch, p)),
      rectOf: nodeId => rectIn(target, nodeId),
      get iconPicker() { return (iconPicker ??= createIconPicker()); },
    });
  }

  function renderPrototypeLinkSection(ctx, target) {
    const { disabled } = ctx, isNode = target.kind === "artboard-node", link = (isNode ? target.node.link : target.el.link) ?? "";
    const current = typeof link === "object" ? link.href : link, options = [["", "None"], ["#back", "Back (#back)"], ...linkTargets().options];
    if (PROTOTYPE_LINK_RE.test(current) && !options.some(([value]) => value === current)) options.push([current, `Missing: ${current}`]);
    const commitLink = raw => {
      const res = validateInspectorLink(raw, { allowHttps: !isNode });
      if (!res.ok) {
        fieldErrors.link = res.error ?? "Invalid link";
        changed();
        return;
      }
      delete fieldErrors.link;
      if (isNode) {
        const value = res.value && typeof link === "object" ? { ...link, href: res.value } : res.value;
        commitArtboard(target, (b, p) => updateNodeProps(b, target.node.id, { link: value }, p));
      } else commitNative(target.el.id, x => { x.link = res.value; });
    };
    return section("link", "Prototype link",
      h("select.field", { disabled, "aria-label": "Prototype link target", "data-insp-link-select": "1", onchange: e => commitLink(e.target.value) },
        ...options.map(([value, label]) => h("option", { value, selected: current === value }, label))),
      isNode ? null : fields.textInput({
        key: "link-url", label: "Address", aria: "External HTTPS or prototype link", value: current, disabled, placeholder: "https://… or #frame=…",
        attrs: { "data-insp-link-url": "1" }, onCommit: commitLink,
      }),
      fields.errorLine("link"));
  }

  // + Add Node quick-insert bar (artboard selections only)
  function renderAddNodeSection(ctx, target) {
    const { disabled } = ctx;
    const addType = type => {
      const latestAst = getAst(target.el.id), latestHash = getAstHash(target.el.id);
      const [initBase, initHash] = latestAst && latestHash ? [latestAst, latestHash] : [target.ast, target.hash];
      if (!canWrite() || !initBase || !initHash) return;
      const initTarget = resolveInsertTarget(initBase, target.node?.id);
      const nodeSpec = buildDefaultNode(type);
      let newNodeId = null;
      let resolvedParentId = initTarget.parentId;
      writeAst({ id: target.el.id, base: initBase, hash: initHash, nodeId: initTarget.parentId, refused: () => {} }, (base, peer) => {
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
        changed();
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

  // Code Export panel (artboard selections only; hidden for native-only selections)
  function renderCodeExportSection(target) {
    const title = artboardOf(target.el)?.title || target.ast.nodes?.[target.ast.rootId]?.name || "Artboard";
    const componentName = title.replace(/[^A-Za-z0-9_]+/g, "").replace(/^[^A-Za-z]+/, "") || "Artboard";
    const safeCompName = componentName[0].toUpperCase() + componentName.slice(1);
    const failed = (what, err) => {
      const msg = `${what} failed: ${err instanceof Error ? err.message : String(err)}`;
      fieldErrors.export = msg;
      toast(msg, 4000);
      changed();
    };
    const done = msg => { delete fieldErrors.export; toast(msg, 1800); changed(); };

    const copyCode = async (format, label) => {
      try {
        const code = exportArtboardCode(target.ast, boardTokens(), format, { title, componentName: safeCompName });
        const clip = globalThis.navigator?.clipboard;
        if (!clip || typeof clip.writeText !== "function") throw new Error("Clipboard unavailable");
        await clip.writeText(code);
        done(`Copied ${label}`);
      } catch (err) { failed("Export", err); }
    };
    const downloadJsx = () => {
      try {
        const code = exportArtboardCode(target.ast, boardTokens(), "react", { title, componentName: safeCompName });
        const url = URL.createObjectURL(new Blob([code], { type: "text/javascript;charset=utf-8" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = `${safeCompName}.jsx`;
        a.click();
        URL.revokeObjectURL?.(url);
        done(`Downloaded ${safeCompName}.jsx`);
      } catch (err) { failed("Download", err); }
    };
    const button = (attr, glyph, label, onclick) => h("button.c.insp-export-btn", { type: "button", [attr]: "1", onclick }, icon(glyph, { size: 13 }), label);
    const rect = rectIn(target, target.node.id) ?? { x: 0, y: 0, width: target.el.width, height: target.el.height };

    return section("code-export", "Code Export",
      h("div.insp-export-col", { "data-insp-code-export": "1" },
        copyCss ? button("data-export-css", "copy", "Copy CSS", () => copyCss({ ...target, row: { nodeId: target.node.id, rect } })) : null,
        button("data-export-react", "copy", "Copy React + Tailwind", () => copyCode("react", "React + Tailwind")),
        button("data-export-html", "code", "Copy HTML + CSS", () => copyCode("html", "HTML + CSS")),
        button("data-export-jsx", "export", "Download JSX", downloadJsx),
        fields.errorLine("export")));
  }

  /** @param {any} target */
  function sections(target) {
    const ctx = contextOf(target), isArt = target.kind !== "native";
    const extra = renderExtraSections({ target, session, boardTokens, commitArtboard, commitNative, setNodeSelection, onChange: changed, toast, section });
    const own = isArt && !target.node
      ? [
        h("div.dock-empty", { role: "status", "data-insp-loading": "1" }, "Loading this artboard's design…"),
        renderLayout(ctx, target),
        renderPrototypeLinkSection(ctx, target),
      ]
      : [
        isArt ? renderComponent(ctx, target) : null,
        isArt ? renderAddNodeSection(ctx, target) : null,
        isArt ? renderContent(ctx, target) : null,
        renderLayout(ctx, target),
        renderStyle(ctx, target, SHADOW_PRESETS, hexWithOpacityToRgba),
        renderTypography(ctx, target),
        renderPrototypeLinkSection(ctx, target),
        isArt ? renderCodeExportSection(target) : null,
      ];
    return [...extra.filter(s => s?.placement === "top").map(s => s.node), ...own, ...extra.filter(s => s?.placement !== "top").map(s => s.node)];
  }

  /**
   * Draw the inspector into `host`. Returns false, and draws nothing, while someone is typing or dragging in it: ask again later.
   * @param {any} host @param {{ embedded?: boolean }} [o]  embedded: inside a sheet, which has its own title and close button
   */
  function render(host, { embedded = false } = {}) {
    const target = resolveTarget(), next = identityOf(target), moved = !sameTarget(next, identity);
    // While a design loads its node is unknown: the one drawn last still counts.
    if (moved || !next.endsWith(":")) identity = next;
    if (moved) {
      // What was being typed belongs to the last target: leaving the field commits it there.
      const active = /** @type {any} */ (document.activeElement);
      if (active && host.contains(active)) active.blur?.();
      fields.reset();
      iconPicker?.clear();
      state = newState();
    } else if (fields.drafting(host)) return false;

    const active = /** @type {any} */ (document.activeElement), focused = active && host.contains(active) ? active : null, field = focused && fields.keyOf(focused);
    const caret = focused && typeof focused.selectionStart === "number" ? [focused.selectionStart, focused.selectionEnd] : null;
    const old = host.children ? [...host.children].find(el => el.classList.contains("design-insp-body")) : null;
    const scroll = moved || !old ? 0 : old.scrollTop, iconScroll = moved || !iconPicker ? 0 : iconPicker.grid.scrollTop;

    const title = !target ? "Design"
      : target.kind === "artboard-node" ? `${target.node.name || target.node.type}`
      : target.kind === "artboard-el" ? artboardOf(target.el)?.title || "UI Artboard"
      : target.el.name || target.el.type;
    const lock = target?.locked ? h("span.insp-locked-badge", { "data-insp-locked": "1" }, icon("lock", { size: 12 }), " Locked") : null;
    const head = embedded ? null : h("div.design-insp-head", {},
      h("span.design-insp-title", { title }, title),
      lock,
      h("button.tb.design-close-btn", { type: "button", title: "Hide design panels (⌘\\)", "aria-label": "Hide design panels", onclick: () => onHide() }, icon("close", { size: 14 })));

    fields.begin();
    const body = target ? h("div.design-insp-body", {}, embedded ? lock : null, ...sections(target)) : h("div.dock-empty", {}, "Select a UI artboard or styled element.");
    replace(host, head, body);
    fields.end(host);
    body.scrollTop = scroll;
    if (iconPicker) iconPicker.grid.scrollTop = iconScroll;
    const again = focused && (host.contains(focused) ? focused : field && fields.fieldAt(field));
    if (again) {
      again.focus({ preventScroll: true });
      if (caret && again.type !== "number") again.setSelectionRange?.(caret[0], caret[1]);
    }
    return true;
  }

  /** Changes when what the inspector shows may have: cheap enough for every frame. */
  function key() {
    const target = resolveTarget();
    if (!target) return `-:${revision}`;
    const { el, kind, node, ast, hash } = target, rect = node ? rectIn(target, node.id) : null, place = rect && node.parentId !== null ? rectIn(target, ast.rootId) : null;
    return [
      kind, el.id, el.version, el.versionNonce, hash ?? "", ast ? 1 : 0, node?.id ?? "", tokenRevision(doc().appState?.herdr?.tokens), linkTargets().revision,
      rect ? [rect.x - (place?.x ?? 0), rect.y - (place?.y ?? 0), rect.width, rect.height].map(Math.round).join(",") : "",
      target.locked ? 1 : 0, canWrite() ? 1 : 0, makeComponent && canMakeComponent() ? 1 : 0, revision,
    ].join(":");
  }

  return { render, resolveTarget, key };
}
