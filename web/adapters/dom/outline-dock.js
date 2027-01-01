// @ts-check
/**
 * @module web/adapters/dom/outline-dock
 * Collapsible Left Dock: Outline hierarchy tree, component library, live Design Tokens editor,
 * and DESIGN.md markdown editor with 16,384-byte total tokens payload guard.
 */

import { artboardOf } from "../../../packages/core/artboard.js";
import { compareSiblings } from "../../../packages/core/fractional-index.js";
import { getOrderedChildren } from "../../../packages/core/ui-ast.js";
import { validateToken } from "../../../packages/core/ui-ast-emit.js";
import { isLabel, layerOf, zOf } from "../../../packages/core/model.js";
import { TOKEN_CATEGORIES, formatShadow, parseShadow, tokenCategory, tokenEntries, tokensToCss, tokensToDtcg } from "../../core/design-tokens.js";
import { isStyledNativeElement } from "../../core/ribbon.js";
import {
  renameNode,
  toggleNodeVisibility,
  toggleNodeLock,
  reparentNode,
} from "./artboard-edit.js";
import { cancelActiveSampler, createColorPicker } from "./color-picker.js";
import { createComponentLibrary } from "./component-library.js";
import { tokenRevision } from "./design-revision.js";
import { h, replace } from "./dom.js";
import { icon } from "./icons.js";

export { tokenCategory };

/** Maximum UTF-8 byte size of the serialized `appState.herdr.tokens` JSON payload. */
export const TOKENS_MAX_BYTES = 16384;

const utf8Encoder = new TextEncoder();

/**
 * Measure the exact UTF-8 byte length of the serialized `tokens` JSON object.
 * @param {Record<string, any> | null | undefined} tokens
 * @returns {number}
 */
export function tokensPayloadBytes(tokens) {
  return utf8Encoder.encode(JSON.stringify(tokens ?? {})).byteLength;
}

/**
 * Validate a CSS design token name & value using `packages/core/ui-ast-emit.js`'s `validateToken`.
 * Returns `null` when valid, or an error string when invalid.
 * @param {string} name
 * @param {string} value
 * @returns {string | null}
 */
export function validateTokenDraft(name, value) {
  if (typeof name !== "string" || !name.trim()) return "Token name must start with --";
  if (typeof value !== "string" || !value.trim()) return "Token value is required";
  try {
    validateToken(name.trim(), value.trim());
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * Merge a patch into the existing `appState.herdr.tokens` object, preserving unknown keys,
 * nested objects, and `designMd`. Keys set to `undefined` are removed.
 * @param {Record<string, any> | null | undefined} existing
 * @param {Record<string, any>} patch
 * @returns {Record<string, any>}
 */
export function mergeTokensObject(existing, patch) {
  const base = existing && typeof existing === "object" && !Array.isArray(existing) ? { ...existing } : {};
  for (const [k, v] of Object.entries(patch ?? {})) {
    if (v === undefined) delete base[k];
    else base[k] = v;
  }
  return base;
}

const CONTAINER_NODE_TYPES = new Set(["artboard", "box", "grid", "button", "badge", "table"]);

/**
 * Pure guard for artboard node drag-and-drop: refuses moving root, moving into own subtree,
 * or moving into a deleted or locked parent (or any locked ancestor).
 * @param {any} ast
 * @param {string} dragId
 * @param {string} targetParentId
 * @returns {boolean}
 */
export function canDropArtboardNode(ast, dragId, targetParentId) {
  if (!ast?.nodes || !dragId || !targetParentId) return false;
  if (dragId === ast.rootId || dragId === targetParentId) return false;
  const dragNode = ast.nodes[dragId];
  const targetNode = ast.nodes[targetParentId];
  if (!dragNode || dragNode.isDeleted || !targetNode || targetNode.isDeleted) return false;
  // Refuse if dragNode itself or any of its ancestors is locked
  for (let cur = dragNode; cur; cur = cur.parentId === null ? null : ast.nodes[cur.parentId]) {
    if (cur.isDeleted || cur.provenance?.lockedByUser) return false;
  }
  // Refuse if targetParentId is inside dragId's subtree or has any locked/deleted ancestor
  for (let cur = targetNode; cur; cur = cur.parentId === null ? null : ast.nodes[cur.parentId]) {
    if (cur.id === dragId) return false;
    if (cur.isDeleted || cur.provenance?.lockedByUser) return false;
  }
  return true;
}

/**
 * Resolve a drag-and-drop target for an artboard node, supporting sibling reorder
 * (`"before"` / `"after"`) as well as reparenting (`"inside"`).
 * Returns `{ parentId, index, position }` or `null` if the drop is not allowed.
 * @param {any} ast
 * @param {string} dragId
 * @param {{ kind: string, nodeId?: string, type?: string }} targetRow
 * @param {"before" | "inside" | "after"} position
 * @returns {{ parentId: string, index: number, position: "before" | "inside" | "after" } | null}
 */
export function resolveArtboardDrop(ast, dragId, targetRow, position) {
  if (!ast?.nodes || !dragId || !targetRow) return null;
  if (targetRow.kind === "artboard") {
    const parentId = ast.rootId;
    if (!canDropArtboardNode(ast, dragId, parentId)) return null;
    const list = getOrderedChildren(ast.nodes, parentId).filter(c => !c.isDeleted && c.id !== dragId);
    return { parentId, index: list.length, position: "inside" };
  }
  if (targetRow.kind !== "artboard-node" || !targetRow.nodeId) return null;
  const targetId = targetRow.nodeId;
  if (targetId === dragId) return null;
  const targetNode = ast.nodes[targetId];
  if (!targetNode || targetNode.isDeleted) return null;

  if (position === "before" || position === "after") {
    const parentId = targetNode.parentId;
    if (!parentId) return null;
    if (!canDropArtboardNode(ast, dragId, parentId)) return null;
    const list = getOrderedChildren(ast.nodes, parentId).filter(c => !c.isDeleted && c.id !== dragId);
    const targetIdx = list.findIndex(c => c.id === targetId);
    if (targetIdx < 0) return null;
    return { parentId, index: position === "before" ? targetIdx : targetIdx + 1, position };
  }

  // "inside"
  if (!canDropArtboardNode(ast, dragId, targetId)) return null;
  const list = getOrderedChildren(ast.nodes, targetId).filter(c => !c.isDeleted && c.id !== dragId);
  return { parentId: targetId, index: list.length, position: "inside" };
}

/** @type {WeakMap<object, Map<string, any[]>>} */
const childIndexes = new WeakMap();

/**
 * Every live node of a design under its parent, in sibling order: one pass over the nodes, kept for as long as the design is.
 * @param {any} ast
 * @returns {Map<string, any[]>}
 */
export function astChildIndex(ast) {
  const known = childIndexes.get(ast.nodes);
  if (known) return known;
  /** @type {Map<string, any[]>} */
  const index = new Map();
  for (const node of Object.values(ast.nodes)) {
    if (!node || node.isDeleted || typeof node.parentId !== "string") continue;
    const siblings = index.get(node.parentId);
    if (siblings) siblings.push(node);
    else index.set(node.parentId, [node]);
  }
  // Siblings already in order cost one look along them; only a list out of order is sorted.
  for (const siblings of index.values()) {
    for (let i = 1; i < siblings.length; i++) {
      if (compareSiblings(siblings[i - 1], siblings[i]) > 0) { siblings.sort(compareSiblings); break; }
    }
  }
  childIndexes.set(ast.nodes, index);
  return index;
}

/** The group an element is listed in: its outermost one. @param {any} el @returns {string | null} */
const outerGroup = el => (Array.isArray(el.groupIds) && el.groupIds.length ? el.groupIds[el.groupIds.length - 1] : null);

/** A group's name lives on its members (`customData.groupNames[groupId]`): a group is no element of its own. @param {readonly any[]} members @param {string} gid @returns {string} */
function groupName(members, gid) {
  for (const m of members) {
    const names = m.customData?.groupNames;
    if (names && Object.hasOwn(names, gid) && typeof names[gid] === "string" && names[gid]) return names[gid];
  }
  return "";
}

/** The board elements a native row stands for: itself, and everything in it. @param {OutlineRow} row @returns {string[]} */
function rowElements(row) {
  if (row.kind === "artboard-node") return [];
  return [...(row.elementId ? [row.elementId] : []), ...(row.whole ?? row).children.flatMap(rowElements)];
}

/**
 * The new `customData.z` of each element that has to change for `dragIds` to paint just below (`"before"`) or just above
 * (`"after"`) `targetIds`, keeping everyone else's order. Null when they aren't on one layer or nothing would move.
 * @param {any} doc @param {readonly string[]} dragIds @param {readonly string[]} targetIds @param {"before" | "after"} position
 * @returns {Map<string, number> | null}
 */
export function planNativeReorder(doc, dragIds, targetIds, position) {
  const first = doc.get(dragIds[0]);
  if (!first || !targetIds.length) return null;
  const layer = layerOf(first), dragging = new Set(dragIds), targets = new Set(targetIds);
  if ([...dragIds, ...targetIds].some(id => { const el = doc.get(id); return !el || el.isDeleted || layerOf(el) !== layer; })) return null;
  if (targetIds.some(id => dragging.has(id))) return null;
  const peers = doc.live().filter((/** @type {any} */ e) => layerOf(e) === layer && !isLabel(e));
  const moved = peers.filter((/** @type {any} */ e) => dragging.has(e.id)), rest = peers.filter((/** @type {any} */ e) => !dragging.has(e.id));
  const at = position === "before" ? rest.findIndex((/** @type {any} */ e) => targets.has(e.id)) : rest.findLastIndex((/** @type {any} */ e) => targets.has(e.id)) + 1;
  const order = [...rest.slice(0, at), ...moved, ...rest.slice(at)];
  if (order.every((e, i) => e === peers[i])) return null;
  const low = at > 0 ? zOf(rest[at - 1]) : null;
  // Elements that share a z keep their order by luck of insertion: spread the ones above the gap too until there is room.
  let end = at;
  const roomy = () => { const high = end < rest.length ? zOf(rest[end]) : null; return high === null || low === null || high - low > 1e-6 * (moved.length + end - at + 1); };
  while (!roomy()) end++;
  const spread = [...moved, ...rest.slice(at, end)], high = end < rest.length ? zOf(rest[end]) : null;
  const from = low ?? (high === null ? 0 : high - spread.length - 1), step = high === null ? 1 : (high - from) / (spread.length + 1);
  return new Map(spread.map((e, i) => [e.id, from + step * (i + 1)]));
}

/**
 * @typedef {{
 *   key: string,
 *   kind: "artboard" | "artboard-node" | "native-frame" | "native-group" | "native-el",
 *   label: string,
 *   type: string,
 *   depth: number,
 *   artboardId?: string,
 *   nodeId?: string,
 *   elementId?: string,
 *   groupId?: string,
 *   frameId?: string | null,
 *   parentKey: string,
 *   locked: boolean,
 *   visible?: boolean,
 *   selected: boolean,
 *   children: OutlineRow[],
 *   whole?: OutlineRow,
 * }} OutlineRow  `whole`: a filtered row as it is without the filter
 */

/**
 * Build the hierarchical Outline tree model for all board frames and UIArtboards.
 * @param {{
 *   doc: any,
 *   getAst: (artboardId: string) => any,
 *   selectedElementIds: ReadonlySet<string>,
 *   selectedNode?: { el: { id: string }, row: { nodeId: string } } | null,
 * }} opts
 * @returns {OutlineRow[]}
 */
export function buildOutlineModel({ doc, getAst, selectedElementIds, selectedNode = null }) {
  const live = (doc?.live?.() ?? []).filter(e => e && !e.isDeleted && !isLabel(e));
  const byFrame = new Map();
  for (const el of live) {
    if (el.frameId) {
      let arr = byFrame.get(el.frameId);
      if (!arr) { arr = []; byFrame.set(el.frameId, arr); }
      arr.push(el);
    }
  }

  /** @param {string} artboardId @param {Map<string, any[]>} index @param {any} node @param {number} depth @param {string} parentKey @returns {OutlineRow} */
  function buildAstNode(artboardId, index, node, depth, parentKey) {
    const key = `ab:${artboardId}:${node.id}`;
    return {
      key,
      kind: "artboard-node",
      label: node.name || (node.type === "text" && node.text ? String(node.text).slice(0, 24) : node.type),
      type: node.type,
      depth,
      artboardId,
      nodeId: node.id,
      parentKey,
      locked: Boolean(node.provenance?.lockedByUser),
      visible: node.visible !== false,
      selected: selectedNode?.el?.id === artboardId && selectedNode?.row?.nodeId === node.id,
      children: (index.get(node.id) ?? []).map(c => buildAstNode(artboardId, index, c, depth + 1, key)),
    };
  }

  /** @param {any} el @param {number} depth @param {string} parentKey @returns {OutlineRow} */
  const buildNative = (el, depth, parentKey) =>
    el.type === "frame" ? buildNativeFrame(el, depth, parentKey)
      : artboardOf(el) ? buildArtboardRoot(el, depth, parentKey)
        : buildNativeLeaf(el, depth, parentKey);

  /** Rows of one level in paint order; a group stands where its first member does. @param {any[]} els @param {string | null} frameId @param {number} depth @param {string} parentKey @returns {OutlineRow[]} */
  function buildLevel(els, frameId, depth, parentKey) {
    /** @type {Map<string, any[]>} */
    const groups = new Map();
    for (const el of els) {
      const gid = outerGroup(el);
      if (!gid) continue;
      const members = groups.get(gid);
      if (members) members.push(el); else groups.set(gid, [el]);
    }
    /** @type {OutlineRow[]} */
    const rows = [];
    for (const el of els) {
      const gid = outerGroup(el), members = gid ? groups.get(gid) : undefined;
      if (!gid || !members) { rows.push(buildNative(el, depth, parentKey)); continue; }
      if (members[0] !== el) continue;
      const key = `grp:${frameId ?? ""}:${gid}`;
      rows.push({
        key,
        kind: "native-group",
        label: groupName(members, gid) || `Group (${members.length})`,
        type: "group",
        depth,
        groupId: gid,
        frameId,
        parentKey,
        locked: members.every(m => Boolean(m.locked)),
        selected: members.some(m => selectedElementIds.has(m.id)),
        children: members.map(m => buildNative(m, depth + 1, key)),
      });
    }
    return rows;
  }

  /** @param {any} frameEl @param {number} depth @param {string} parentKey @returns {OutlineRow} */
  function buildNativeFrame(frameEl, depth, parentKey) {
    const key = `el:${frameEl.id}`;
    return {
      key,
      kind: "native-frame",
      label: frameEl.name || "Frame",
      type: "frame",
      depth,
      elementId: frameEl.id,
      frameId: frameEl.frameId ?? null,
      parentKey,
      locked: Boolean(frameEl.locked),
      selected: selectedElementIds.has(frameEl.id) && !selectedNode,
      children: buildLevel(byFrame.get(frameEl.id) ?? [], frameEl.id, depth + 1, key),
    };
  }

  /** @param {any} el @param {number} depth @param {string} parentKey @returns {OutlineRow} */
  function buildNativeLeaf(el, depth, parentKey) {
    const label = el.customData?.name || (el.type === "text" && el.text ? String(el.text).slice(0, 24) : el.name || el.type);
    return {
      key: `el:${el.id}`,
      kind: "native-el",
      label,
      type: el.type,
      depth,
      elementId: el.id,
      frameId: el.frameId ?? null,
      parentKey,
      locked: Boolean(el.locked),
      selected: selectedElementIds.has(el.id) && !selectedNode,
      children: [],
    };
  }

  /** @param {any} el @param {number} depth @param {string} parentKey @returns {OutlineRow} */
  function buildArtboardRoot(el, depth, parentKey) {
    const ptr = artboardOf(el);
    const ast = getAst(el.id);
    const key = `el:${el.id}`, index = ast?.nodes && ast.rootId && ast.nodes[ast.rootId] ? astChildIndex(ast) : null;
    const isSel = selectedElementIds.has(el.id) && (!selectedNode || (selectedNode.el?.id === el.id && selectedNode.row?.nodeId === ast?.rootId));
    return {
      key,
      kind: "artboard",
      label: ptr?.title || ast?.nodes?.[ast?.rootId]?.name || "UI Artboard",
      type: "artboard",
      depth,
      artboardId: el.id,
      nodeId: ast?.rootId ?? "root",
      elementId: el.id,
      parentKey,
      locked: Boolean(el.locked),
      visible: true,
      selected: isSel,
      children: index ? (index.get(ast.rootId) ?? []).map(c => buildAstNode(el.id, index, c, depth + 1, key)) : [],
    };
  }

  return buildLevel(outlineRoots(live), null, 0, "");
}

/**
 * The elements the Outline lists outside every frame: frames, artboards, shapes with design properties, and whatever is
 * grouped with one of them. @param {readonly any[]} live @returns {any[]}
 */
function outlineRoots(live) {
  const free = live.filter(el => !el.frameId);
  const listed = (/** @type {any} */ el) => el.type === "frame" || artboardOf(el) !== null || isStyledNativeElement(el);
  const groups = new Set(free.filter(listed).map(outerGroup).filter(Boolean));
  return free.filter(el => listed(el) || groups.has(outerGroup(el)));
}

/**
 * Only the rows whose name or type contains `query`, under the rows that lead to them.
 * @param {OutlineRow[]} rows @param {string} query @returns {OutlineRow[]}
 */
export function filterOutline(rows, query) {
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  const visit = (/** @type {OutlineRow[]} */ list) => list.flatMap(row => {
    const children = visit(row.children);
    return children.length || row.label.toLowerCase().includes(q) || row.type.toLowerCase().includes(q) ? [{ ...row, children, whole: row }] : [];
  });
  return visit(rows);
}

/**
 * Flatten visible outline rows (respecting `expanded` set) for keyboard navigation and rendering.
 * @param {OutlineRow[]} roots
 * @param {{ has(key: string): boolean }} expanded
 * @returns {OutlineRow[]}
 */
export function flattenVisibleOutline(roots, expanded) {
  /** @type {OutlineRow[]} */
  const out = [];
  const visit = rows => {
    for (const r of rows) {
      out.push(r);
      if (r.children.length > 0 && expanded.has(r.key)) visit(r.children);
    }
  };
  visit(roots);
  return out;
}

/** @typedef {import("./component-actions.js").AstState} AstState */
/** @typedef {{ id: string, label: string, icon?: string }} ArtboardPreset */
/** @typedef {"outline" | "components" | "tokens" | "design-md"} DockTab */

/** @type {readonly { id: DockTab, label: string }[]} */
const TABS = [
  { id: "outline", label: "Outline" },
  { id: "components", label: "Components" },
  { id: "tokens", label: "Tokens" },
  { id: "design-md", label: "DESIGN.md" },
];
/** @param {string} value @returns {string | undefined} the token a `var()` names */
const tokenReference = value => /^var\(\s*(--[A-Za-z0-9_-]+)/.exec(value.trim())?.[1];
/** How long typing rests before a token is written. */
const TOKEN_INPUT_MS = 300;
/** What names a control across renders, so focus can go back to it. */
const FOCUS_KEYS = ["data-focus-key", "data-outline-key", "data-token-input", "data-dock-tab"];

/** @param {string} name @param {string} text @param {string} type */
function downloadFile(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  h("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** @param {any} root @param {(el: any) => boolean} test @returns {any} */
function findWithin(root, test) {
  for (const child of root.children ?? []) {
    const hit = test(child) ? child : findWithin(child, test);
    if (hit) return hit;
  }
  return null;
}

/**
 * Create the Left Outline / Components / Tokens / DESIGN.md Dock controller.
 * @param {{
 *   session: any,
 *   getAst: (artboardId: string) => any,
 *   getAstHash: (artboardId: string) => string | null,
 *   getNodeSelection: () => any,
 *   selectElement: (elementId: string) => void,
 *   selectArtboardNode: (artboardId: string, nodeId: string) => void,
 *   writeAst: (source: any, transform: (base: any, peer: string) => any) => Promise<void>,
 *   onHide?: () => void,
 *   onChange?: () => void,
 *   toast?: (msg: string, ms?: number) => void,
 *   getAstState?: (artboardId: string) => AstState,
 *   components?: import("./component-actions.js").ComponentActions | null,
 *   makeComponent?: () => void,
 *   canMakeComponent?: () => boolean,
 *   newArtboard?: (preset: ArtboardPreset) => void,
 *   artboardPresets?: readonly ArtboardPreset[],
 *   prefs?: { get(k: string): string | null, set(k: string, v: string): void } | null,
 *   canvas?: HTMLCanvasElement | null,
 *   saveFile?: (name: string, text: string, type: string) => void,
 * }} deps
 */
export function createOutlineDock({
  session,
  getAst,
  getAstHash,
  getNodeSelection,
  selectElement,
  selectArtboardNode,
  writeAst,
  onHide = () => {},
  onChange = () => {},
  toast = () => {},
  getAstState = id => {
    const ast = getAst(id), hash = getAstHash(id);
    return ast && hash ? { status: "ready", ast, hash } : { status: "loading", ast: null, hash };
  },
  components = null,
  makeComponent,
  canMakeComponent,
  newArtboard,
  artboardPresets = [],
  prefs = null,
  canvas = null,
  saveFile = downloadFile,
}) {
  /** @type {DockTab} */
  let activeTab = "outline";
  /** @type {Set<string>} */
  const expanded = new Set();
  let filter = "";
  let presetId = artboardPresets[0]?.id ?? "";
  /** What is on the page: where, in which form, and the parts that outlive a render. @type {{ host: any, embedded: boolean, tab: DockTab, body: any, tree: any } | null} */
  let shown = null;
  /** @type {Partial<Record<DockTab, number>>} */
  const scrolls = {};
  /** @type {string | null} the control to focus after the next render */
  let focusNext = null;
  let renameDraft = "";
  let rendering = false, again = false;
  /** @type {string | null} */
  let renamingKey = null;
  /** @type {{ artboardId: string, nodeId: string } | null} */
  let dragNode = null;
  /** @type {OutlineRow | null} */
  let dragNative = null;
  /** @type {import("../../core/design-tokens.js").TokenCategory} */
  let newTokenCategory = "color";
  /** @type {Map<string, { value: string, timer: ReturnType<typeof setTimeout> }>} typed values that wait for the typing to rest */
  const pendingTokens = new Map();
  /** @type {Record<string, string>} what a field holds that could not be saved */
  const rowDrafts = {};
  /** The open color picker; its element is kept while it is open, so a slider in use stays the same slider. @type {{ key: string, value: string, el: any, dragging: boolean } | null} */
  let picker = null;
  /** @type {{ name: string, value: string, layers: import("../../core/design-tokens.js").ShadowLayer[] } | null} */
  let shadowEdit = null;
  let exportError = "";
  let exportNote = "";
  let newTokenName = "--color-";
  let newTokenValue = "#3B48E8";
  let tokenError = "";
  /** @type {Record<string, string>} */
  const rowErrors = {};
  /** @type {string | null} */
  let designMdDraft = null;
  let lastCommittedDesignMd = null;
  let designMdError = "";
  /** @type {Record<string, any> | null} */
  let lastCommittedTokensDraft = null;

  const currentTokens = () => {
    const raw = session.eds.board.doc.appState?.herdr?.tokens;
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  };

  const tokenRefusals = () =>
    (session.settingsRefused ?? []).filter(r => r.stream === "board" && Array.isArray(r.keys) && r.keys.includes("tokens"));

  /** A change made in the dock: show it now, even beside a focused field, then tell the page. */
  function changed() {
    if (shown) render(shown.host, { embedded: shown.embedded, force: true });
    onChange();
  }
  const library = createComponentLibrary({ actions: components, makeComponent, canMakeComponent, changed });

  /** Auto-expand ancestors of any selected row so canvas selection reveals its row in the tree. */
  function revealSelection(roots) {
    /** @param {OutlineRow[]} rows @returns {boolean} whether one of them, or one inside, is selected */
    const walk = rows => {
      let any = false;
      for (const r of rows) {
        const inside = walk(r.children);
        if (inside) expanded.add(r.key);
        if (inside || r.selected) any = true;
      }
      return any;
    };
    walk(roots);
  }

  function commitTokens(nextTokens) {
    const bytes = tokensPayloadBytes(nextTokens);
    if (bytes > TOKENS_MAX_BYTES) {
      return `Tokens payload is ${bytes} bytes (over ${TOKENS_MAX_BYTES}-byte limit by ${bytes - TOKENS_MAX_BYTES} bytes)`;
    }
    lastCommittedTokensDraft = { ...nextTokens };
    const ok = session.act("board", ed => {
      ed.setAppState({ tokens: nextTokens });
    }, { settings: true });
    if (!ok) return "Board write access required";
    onChange();
    return null;
  }

  function renderConflictBanner() {
    const refusals = tokenRefusals();
    if (!refusals.length) return null;
    return h("div.dock-conflict", { role: "alert", "data-tokens-conflict": "1" },
      refusals.map(r =>
        h("div.dock-conflict-row", {},
          h("span.dock-conflict-msg", {},
            r.code === "stale-setting"
              ? "Someone else updated tokens first. Your draft is preserved."
              : `Token update refused (${r.code}).`),
          h("div.dock-conflict-acts", {},
            r.ready
              ? h("button.c.primary", {
                type: "button",
                "data-conflict-retry": "1",
                onclick: () => { session.retrySetting(r.stream, r.i); changed(); },
              }, "Apply mine again")
              : h("span.dim", {}, "Waiting…"),
            h("button.c", {
              type: "button",
              "data-conflict-dismiss": "1",
              onclick: () => {
                session.dismissSetting(r.stream, r.i);
                designMdDraft = null;
                lastCommittedTokensDraft = null;
                changed();
              },
            }, "Keep theirs")))));
  }

  function commitArtboardEdit(artboardId, nodeId, transform) {
    const ast = getAst(artboardId);
    const hash = getAstHash(artboardId);
    if (!ast || !hash) { toast("This design isn't loaded yet", 4000); return; }
    writeAst({ id: artboardId, base: ast, hash, nodeId }, transform).then(
      () => onChange(),
      err => toast(err?.message ?? String(err), 4000),
    );
  }

  function commitNativeRename(elementId, nextName) {
    const trimmed = String(nextName ?? "").trim();
    if (!trimmed) return;
    session.act("board", ed => {
      ed.transact(tx => {
        const el = tx.get(elementId);
        if (!el) return;
        if (el.type === "frame") el.name = trimmed;
        else el.customData = { ...el.customData, name: trimmed };
      });
    });
    onChange();
  }

  /** @param {OutlineRow} row @param {string} name */
  function commitGroupRename(row, name) {
    const gid = row.groupId;
    if (!gid) return;
    session.act("board", ed => {
      ed.transact(tx => {
        for (const member of (row.whole ?? row).children) {
          const el = member.elementId ? tx.get(member.elementId) : null;
          if (el) el.customData = { ...el.customData, groupNames: { ...el.customData?.groupNames, [gid]: name } };
        }
      });
    });
    onChange();
  }

  /** @param {OutlineRow} row @param {string} value */
  function commitRename(row, value) {
    const name = value.trim();
    if (!name || name === row.label) return;
    if (row.kind === "native-group") commitGroupRename(row, name);
    else if (row.kind === "artboard" || row.kind === "artboard-node") {
      const { artboardId, nodeId } = row;
      if (artboardId && nodeId) commitArtboardEdit(artboardId, nodeId, (base, peer) => renameNode(base, nodeId, name, peer));
    } else if (row.elementId) commitNativeRename(row.elementId, name);
  }

  /** What dropping the dragged native row beside `row` would change, or null. @param {OutlineRow} row @param {"before" | "after"} position */
  function nativeDrop(row, position) {
    if (!dragNative || dragNative.key === row.key || dragNative.parentKey !== row.parentKey) return null;
    const { doc } = session.eds.board, ids = rowElements(dragNative);
    if (ids.some(id => { const el = doc.get(id); return !el || !doc.editable(el); })) return null;
    return planNativeReorder(doc, ids, rowElements(row), position);
  }

  function toggleNativeLock(elementId) {
    session.act("board", ed => {
      ed.transact(tx => {
        const el = tx.get(elementId);
        if (!el) return;
        el.locked = !el.locked;
      });
    });
    onChange();
  }

  function renderOutlineTab() {
    const tree = h("div.outline-slot", {}, renderTree());
    const canWrite = session.canWriteStream("board");
    return {
      tree,
      el: h("div.dock-outline", {},
        h("div.outline-bar", {},
          h("input.field.outline-filter", {
            type: "search", value: filter, placeholder: "Filter layers", "aria-label": "Filter layers", "data-outline-filter": "1", "data-focus-key": "filter",
            oninput: e => { filter = e.target.value; replace(tree, renderTree()); },
            onkeydown: e => { if (e.key === "Escape" && filter) { e.stopPropagation?.(); filter = ""; changed(); } },
          })),
        newArtboard && artboardPresets.length
          ? h("div.outline-bar", {},
            h("select.field", {
              value: presetId, "aria-label": "New artboard size", "data-artboard-preset": "1", "data-focus-key": "preset",
              onchange: e => { presetId = e.target.value; },
            }, artboardPresets.map(p => h("option", { value: p.id, selected: p.id === presetId }, p.label))),
            h("button.btn", {
              type: "button", disabled: !canWrite, "data-new-artboard": "1",
              onclick: () => { const preset = artboardPresets.find(p => p.id === presetId); if (preset) newArtboard(preset); },
            }, icon("plus", { size: 12 }), "New Artboard"))
          : null,
        tree),
    };
  }

  function renderTree() {
    const doc = session.eds.board.doc;
    const selectedElementIds = session.eds.board.sel ?? new Set();
    const selectedNode = getNodeSelection();
    const all = buildOutlineModel({ doc, getAst, selectedElementIds, selectedNode });
    const filtering = filter.trim() !== "", roots = filterOutline(all, filter);
    if (!filtering) revealSelection(roots);
    // Default expand top-level artboards/frames on first encounter if nothing expanded yet
    if (!filtering && expanded.size === 0) {
      for (const r of roots) if (r.children.length) expanded.add(r.key);
    }
    const flat = flattenVisibleOutline(roots, filtering ? { has: () => true } : expanded);

    if (flat.length === 0 && filtering) {
      return h("div.dock-empty", { "data-outline-no-match": "1" }, "No layer matches this filter.");
    }
    if (flat.length === 0) {
      return h("div.dock-empty", { "data-outline-empty": "1" },
        "No frames or UI artboards on this board yet.");
    }

    /** @type {HTMLElement[]} */
    const itemEls = [];
    const rowIconName = row => {
      if (row.kind === "artboard") return "artboard";
      if (row.kind === "native-frame") return "frame";
      if (row.kind === "native-group") return "group";
      if (row.type === "text") return "text";
      if (row.type === "image") return "image";
      if (row.type === "grid") return "grid";
      return "rectangle";
    };

    const rowsDom = flat.map((row, index) => {
      const hasKids = row.children.length > 0;
      const isExp = hasKids && (filtering || expanded.has(row.key));
      const isArtboardNode = row.kind === "artboard-node";
      const isNativeEditable = row.kind === "native-frame" || row.kind === "native-el";
      const isRenaming = renamingKey === row.key;

      const selectRow = () => {
        if (row.kind === "artboard") {
          selectElement(row.artboardId);
        } else if (row.kind === "artboard-node") {
          selectArtboardNode(row.artboardId, row.nodeId);
        } else if (row.kind === "native-group" && row.children[0]?.elementId) {
          selectElement(row.children[0].elementId);
        } else if (row.elementId) {
          selectElement(row.elementId);
        }
        changed();
      };

      const startRename = () => {
        if (renamingKey === row.key) return;
        renamingKey = row.key;
        renameDraft = row.label;
        focusNext = `rename:${row.key}`;
        changed();
      };
      const endRename = (/** @type {string | null} */ value) => {
        if (renamingKey !== row.key) return;
        renamingKey = null;
        if (value !== null) commitRename(row, value);
        changed();
      };

      const labelEl = isRenaming
        ? h("input.outline-rename-input", {
          type: "text",
          value: renameDraft,
          maxlength: "120",
          "aria-label": `Rename ${row.label}`,
          "data-outline-rename": row.key,
          "data-focus-key": `rename:${row.key}`,
          onclick: e => e.stopPropagation?.(),
          oninput: e => { renameDraft = e.target.value; },
          onkeydown: e => {
            e.stopPropagation?.();
            if (e.key !== "Escape" && e.key !== "Enter") return;
            e.preventDefault?.();
            focusNext = row.key;
            endRename(e.key === "Enter" ? e.target.value : null);
          },
          onblur: e => endRename(e.target.value),
        })
        : h("span.outline-row-label", {
          title: row.label,
          // The first click selects and draws the row again, so the second may come without a dblclick.
          onclick: e => { if (e.detail === 2) { e.stopPropagation?.(); startRename(); } },
          ondblclick: e => { e.stopPropagation?.(); startRename(); },
        }, row.label);

      const twisty = hasKids
        ? h("button.outline-twisty", {
          type: "button",
          tabindex: "-1",
          "aria-label": isExp ? `Collapse ${row.label}` : `Expand ${row.label}`,
          onclick: e => {
            e.stopPropagation?.();
            if (expanded.has(row.key)) expanded.delete(row.key);
            else expanded.add(row.key);
            changed();
          },
        }, icon(isExp ? "chevronDown" : "chevronRight", { size: 12 }))
        : h("span.outline-twisty-spacer", { "aria-hidden": "true" });

      // Artboard nodes get eye visibility + lock; native rows get lock ONLY (no eye control).
      const acts = [];
      if (isArtboardNode) {
        acts.push(h("button.tb.outline-act" + (row.visible === false ? ".active-state" : ""), {
          type: "button",
          tabindex: "-1",
          title: row.visible === false ? "Show node" : "Hide node",
          "aria-label": row.visible === false ? `Show ${row.label}` : `Hide ${row.label}`,
          "data-outline-eye": row.nodeId,
          onclick: e => {
            e.stopPropagation?.();
            commitArtboardEdit(row.artboardId, row.nodeId, (base, peer) => toggleNodeVisibility(base, row.nodeId, peer));
          },
        }, icon(row.visible === false ? "eyeOff" : "eye", { size: 13 })));
        acts.push(h("button.tb.outline-act" + (row.locked ? ".active-state" : ""), {
          type: "button",
          tabindex: "-1",
          title: row.locked ? "Unlock node" : "Lock node",
          "aria-label": row.locked ? `Unlock ${row.label}` : `Lock ${row.label}`,
          "data-outline-lock": row.nodeId,
          onclick: e => {
            e.stopPropagation?.();
            commitArtboardEdit(row.artboardId, row.nodeId, (base, peer) => toggleNodeLock(base, row.nodeId, peer));
          },
        }, icon(row.locked ? "lock" : "unlock", { size: 13 })));
      } else if (isNativeEditable && row.elementId) {
        acts.push(h("button.tb.outline-act" + (row.locked ? ".active-state" : ""), {
          type: "button",
          tabindex: "-1",
          title: row.locked ? "Unlock" : "Lock",
          "aria-label": row.locked ? `Unlock ${row.label}` : `Lock ${row.label}`,
          "data-outline-lock": row.elementId,
          onclick: e => {
            e.stopPropagation?.();
            toggleNativeLock(row.elementId);
          },
        }, icon(row.locked ? "lock" : "unlock", { size: 13 })));
      }

      const inferDropPosition = (e, targetRow) => {
        if (targetRow.kind === "artboard") return "inside";
        const explicit = e?.dropPosition ?? e?.currentTarget?.getAttribute?.("data-drop-position");
        if (explicit === "before" || explicit === "inside" || explicit === "after") return explicit;
        const rect = e?.currentTarget?.getBoundingClientRect?.();
        if (!rect || !rect.height || typeof e?.clientY !== "number") return "inside";
        const rel = (e.clientY - rect.top) / rect.height;
        const isContainer = CONTAINER_NODE_TYPES.has(targetRow.type);
        if (isContainer) {
          if (rel < 0.25) return "before";
          if (rel > 0.75) return "after";
          return "inside";
        }
        return rel < 0.5 ? "before" : "after";
      };

      const clearDropClasses = el => {
        el?.classList?.remove?.("drop-before", "drop-inside", "drop-after");
      };

      /** A native row goes before or after another of its level. @returns {"before" | "after"} */
      const nativePosition = e => {
        if (e?.dropPosition === "before" || e?.dropPosition === "after") return e.dropPosition;
        const rect = e?.currentTarget?.getBoundingClientRect?.();
        return rect?.height && typeof e?.clientY === "number" && e.clientY - rect.top < rect.height / 2 ? "before" : "after";
      };
      const artboardDrop = e => {
        if (!dragNode || dragNode.artboardId !== row.artboardId) return null;
        return resolveArtboardDrop(getAst(row.artboardId), dragNode.nodeId, row, inferDropPosition(e, row));
      };

      const dropProps = {
        draggable: isRenaming ? "false" : "true",
        ondragstart: e => {
          if (isArtboardNode) dragNode = { artboardId: row.artboardId, nodeId: row.nodeId };
          else dragNative = row;
          e.dataTransfer?.setData?.("text/plain", row.nodeId ?? row.key);
        },
        ondragend: e => {
          dragNode = dragNative = null;
          clearDropClasses(e.currentTarget);
        },
        ondragleave: e => {
          clearDropClasses(e.currentTarget);
        },
        ondragover: e => {
          clearDropClasses(e.currentTarget);
          const plan = artboardDrop(e), position = plan?.position ?? (nativeDrop(row, nativePosition(e)) ? nativePosition(e) : null);
          if (!position) return;
          e.preventDefault?.();
          e.currentTarget?.classList?.add?.(`drop-${position}`);
        },
        ondrop: e => {
          e.preventDefault?.();
          clearDropClasses(e.currentTarget);
          const plan = artboardDrop(e), order = nativeDrop(row, nativePosition(e)), source = dragNode;
          dragNode = dragNative = null;
          if (plan && source) {
            commitArtboardEdit(source.artboardId, source.nodeId, (base, peer) => reparentNode(base, source.nodeId, plan.parentId, plan.index, peer));
          } else if (order) {
            session.act("board", ed => ed.transact(tx => {
              for (const [id, z] of order) {
                const el = tx.get(id);
                if (el) el.customData = { ...el.customData, z };
              }
            }));
            changed();
          }
        },
      };

      const item = h("div.outline-row" + (row.selected ? ".on" : "") + (row.visible === false ? ".is-hidden" : "") + (row.locked ? ".is-locked" : ""), {
        role: "treeitem",
        tabindex: row.selected || index === 0 ? "0" : "-1",
        "aria-selected": String(row.selected),
        "aria-level": String(row.depth + 1),
        ...(hasKids ? { "aria-expanded": String(isExp) } : {}),
        "data-outline-key": row.key,
        "data-outline-kind": row.kind,
        ...(row.nodeId ? { "data-node-id": row.nodeId } : {}),
        ...(row.elementId ? { "data-element-id": row.elementId } : {}),
        style: { paddingLeft: `${8 + row.depth * 14}px` },
        onclick: () => selectRow(),
        onkeydown: e => {
          if (e.key === "ArrowDown") {
            e.preventDefault?.();
            itemEls[Math.min(itemEls.length - 1, index + 1)]?.focus?.();
          } else if (e.key === "ArrowUp") {
            e.preventDefault?.();
            itemEls[Math.max(0, index - 1)]?.focus?.();
          } else if (e.key === "Home") {
            e.preventDefault?.();
            itemEls[0]?.focus?.();
          } else if (e.key === "End") {
            e.preventDefault?.();
            itemEls[itemEls.length - 1]?.focus?.();
          } else if (e.key === "ArrowRight") {
            e.preventDefault?.();
            if (hasKids && !isExp) { expanded.add(row.key); changed(); }
            else if (hasKids && isExp) itemEls[index + 1]?.focus?.();
          } else if (e.key === "ArrowLeft") {
            e.preventDefault?.();
            if (hasKids && isExp) { expanded.delete(row.key); changed(); }
            else if (row.depth > 0) {
              for (let j = index - 1; j >= 0; j--) {
                if (flat[j].depth < row.depth) { itemEls[j]?.focus?.(); break; }
              }
            }
          } else if (e.key === "Enter" || e.key === " ") {
            e.preventDefault?.();
            selectRow();
          } else if (e.key === "F2") {
            e.preventDefault?.();
            startRename();
          }
        },
        ...dropProps,
      },
      twisty,
      h("span.outline-row-ic", {}, icon(rowIconName(row), { size: 13 })),
      labelEl,
      acts.length ? h("span.outline-row-acts", {}, acts) : null);

      itemEls.push(item);
      return item;
    });

    return h("div.outline-tree", {
      role: "tree",
      "aria-label": "Board outline",
      "data-outline-tree": "1",
    }, rowsDom);
  }

  /** @param {string} id */
  const categoryOf = id => TOKEN_CATEGORIES.find(c => c.id === id) ?? TOKEN_CATEGORIES[0];

  /** Write one token now. Returns why it can't be, or null. @param {string} name @param {string} value @returns {string | null} */
  function writeToken(name, value) {
    cancelPending(name);
    const err = validateTokenDraft(name, value);
    if (err) return err;
    if (currentTokens()[name] === value) return null;
    return commitTokens(mergeTokensObject(currentTokens(), { [name]: value }));
  }

  /** @param {string} name */
  function cancelPending(name) {
    const pending = pendingTokens.get(name);
    if (pending) clearTimeout(pending.timer);
    pendingTokens.delete(name);
  }

  /** Write a token once the typing rests. What isn't valid yet waits for the field's `change`, which reports it. @param {string} name @param {string} value @param {(error: string) => void} failed */
  function writeTokenSoon(name, value, failed) {
    cancelPending(name);
    if (validateTokenDraft(name, value)) return;
    pendingTokens.set(name, { value, timer: setTimeout(() => {
      const err = writeToken(name, value);
      if (err) failed(err); else delete rowDrafts[name];
    }, TOKEN_INPUT_MS) });
  }

  /** @param {"css" | "dtcg"} format */
  function exportTokens(format) {
    exportError = exportNote = "";
    try {
      for (const [name, { value }] of pendingTokens) {
        const err = writeToken(name, value);
        if (err) throw new Error(err);
      }
      if (format === "css") saveFile("tokens.css", tokensToCss(currentTokens()), "text/css");
      else {
        const { document: json, skipped } = tokensToDtcg(currentTokens());
        saveFile("tokens.json", JSON.stringify(json, null, 2) + "\n", "application/json");
        if (skipped.length) exportNote = `Not in the file: ${skipped.map(s => `${s.name} (${s.reason})`).join("; ")}`;
      }
    } catch (error) { exportError = `Export failed: ${error instanceof Error ? error.message : String(error)}`; }
    changed();
  }

  function closePicker() {
    if (picker) cancelActiveSampler();
    picker = null;
  }

  /** The picker under a swatch: the same element for as long as it is open on a color nobody else changed. @param {string} key @param {string} value @param {(hex: string) => void} pick */
  function pickerFor(key, value, pick) {
    if (picker?.key !== key) return null;
    if (!picker.el || (picker.value !== value && !picker.dragging)) {
      const mine = picker;
      cancelActiveSampler();
      mine.value = value;
      mine.el = h("div.tok-picker", {
        "data-token-picker": key,
        onpointerdown: () => { mine.dragging = true; },
        onpointerup: () => { mine.dragging = false; },
        onpointercancel: () => { mine.dragging = false; },
      }, createColorPicker({
        value: paint(value), prefs, canvas,
        onChange: next => { mine.value = next; pick(next); },
        onClose: () => { closePicker(); changed(); },
      }));
    }
    return picker.el;
  }

  /** @param {string} key @param {string} color @param {string} label */
  const swatch = (key, color, label) => h("button.tok-swatch", {
    type: "button", style: { background: paint(color) }, title: label, "aria-label": label, "aria-expanded": String(picker?.key === key),
    "data-token-swatch": key, "data-focus-key": `swatch:${key}`,
    onclick: () => {
      const open = picker?.key === key;
      closePicker();
      if (!open) picker = { key, value: color, el: null, dragging: false };
      changed();
    },
  });

  /** The color a token stands for, through the tokens it refers to. @param {string} value @returns {string} */
  function paint(value) {
    const seen = new Set();
    for (let name = tokenReference(value); name && !seen.has(name); name = tokenReference(value)) {
      seen.add(name);
      const next = currentTokens()[name];
      if (typeof next !== "string") break;
      value = next;
    }
    return value;
  }

  /** @param {string} name @param {string} value @param {string} category @param {boolean} isDraft */
  function tokenRow(name, value, category, isDraft) {
    const errors = h("div.tok-errs", {});
    const showError = (/** @type {string | null} */ err) => {
      if (err) rowErrors[name] = err; else delete rowErrors[name];
      replace(errors, err ? h("div.tok-err", { role: "alert", "data-token-error": name }, err) : null);
    };
    showError(rowErrors[name] ?? null);
    /** From the picker and the shadow fields. @param {string} next */
    const save = next => {
      const err = writeToken(name, next);
      if (!err) { delete rowDrafts[name]; input.value = next; }
      showWritten(next, err);
    };
    const colorButton = category === "color" ? swatch(name, value, `Pick a color for ${name}`) : null;
    /** The row may be held back from a render by its own field, so it shows what was written itself. @param {string} next @param {string | null} err */
    const showWritten = (next, err) => {
      if (!err && colorButton) colorButton.style.background = paint(next);
      showError(err);
    };
    const input = h("input.field.tok-val", {
      type: "text",
      value: rowDrafts[name] ?? value,
      "aria-label": `Value for ${name}`,
      "data-token-input": name,
      oninput: e => { rowDrafts[name] = e.target.value; writeTokenSoon(name, e.target.value.trim(), showError); },
      onblur: () => { if (!rowErrors[name] && !pendingTokens.has(name)) delete rowDrafts[name]; },
      onchange: e => {
        const next = e.target.value.trim(), err = writeToken(name, next);
        if (err) rowDrafts[name] = next; else delete rowDrafts[name];
        showWritten(next, err);
        onChange();
      },
    });
    const layers = category === "shadow" ? parseShadow(value) : null;
    return h("div.tok-row" + (isDraft ? ".is-draft" : ""), {
      "data-token-row": name,
      ...(isDraft ? { "data-token-draft": "1" } : {}),
    },
    h("span.tok-name", { title: name }, name),
    colorButton,
    layers ? h("button.tb.outline-act", {
      type: "button", title: `Edit the layers of ${name}`, "aria-label": `Edit the layers of ${name}`, "aria-expanded": String(shadowEdit?.name === name),
      "data-shadow-edit": name, "data-focus-key": `shadow:${name}`,
      onclick: () => {
        closePicker();
        shadowEdit = shadowEdit?.name === name ? null : { name, value, layers };
        changed();
      },
    }, icon("sliders", { size: 12 })) : null,
    input,
    h("button.tb.tok-del", {
      type: "button",
      title: `Remove ${name}`,
      "aria-label": `Remove token ${name}`,
      "data-token-delete": name,
      onclick: () => {
        cancelPending(name);
        delete rowDrafts[name];
        delete rowErrors[name];
        if (picker?.key === name || picker?.key.startsWith(`${name}#`)) closePicker();
        const merged = mergeTokensObject(currentTokens(), { [name]: undefined });
        const commitErr = commitTokens(merged);
        if (commitErr) tokenError = commitErr;
        changed();
      },
    }, icon("close", { size: 12 })),
    category === "color" ? pickerFor(name, value, save) : null,
    layers && shadowEdit?.name === name ? shadowFields(name, value, layers, save, showError) : null,
    errors);
  }

  /** @param {string} name @param {string} value @param {import("../../core/design-tokens.js").ShadowLayer[]} saved @param {(value: string) => void} save @param {(error: string | null) => void} showError */
  function shadowFields(name, value, saved, save, showError) {
    // Someone else's value replaces the fields, except while this one is being written.
    if (!shadowEdit || (shadowEdit.value !== value && !pendingTokens.has(name))) shadowEdit = { name, value, layers: saved };
    const edit = shadowEdit;
    const put = (/** @type {boolean} */ now) => {
      const next = formatShadow(edit.layers);
      if (!now) { writeTokenSoon(name, next, showError); return; }
      if (parseShadow(next)) { edit.value = next; save(next); } else showError("Lengths need a unit (4px), blur can't be negative, and the color must be a CSS color");
    };
    const field = (/** @type {number} */ i, /** @type {"x" | "y" | "blur" | "spread" | "color"} */ key, /** @type {string} */ label) => h("label.shadow-field", {}, h("span", {}, label),
      h("input.field", {
        type: "text", value: edit.layers[i][key], "aria-label": `${label} of layer ${i + 1} of ${name}`,
        "data-shadow-field": `${i}:${key}`, "data-focus-key": `shadow:${name}:${i}:${key}`,
        oninput: e => { edit.layers[i] = { ...edit.layers[i], [key]: e.target.value.trim() }; put(false); },
        onchange: () => put(true),
      }));
    return h("div.shadow-editor", { "data-shadow-editor": name },
      edit.layers.map((layer, i) => h("div.shadow-layer", { "data-shadow-layer": String(i) },
        field(i, "x", "X"), field(i, "y", "Y"), field(i, "blur", "Blur"), field(i, "spread", "Spread"),
        h("div.shadow-color", {}, swatch(`${name}#${i}`, layer.color, `Pick the color of layer ${i + 1} of ${name}`), field(i, "color", "Color")),
        h("label.comp-check", {}, h("input", {
          type: "checkbox", checked: layer.inset, "data-shadow-field": `${i}:inset`,
          onchange: e => { edit.layers[i] = { ...edit.layers[i], inset: e.target.checked }; put(true); },
        }), "Inset"),
        edit.layers.length > 1 ? h("button.tb.outline-act", {
          type: "button", title: "Remove this layer", "aria-label": `Remove layer ${i + 1} of ${name}`, "data-shadow-remove": String(i),
          onclick: () => { closePicker(); edit.layers = edit.layers.filter((_, j) => j !== i); put(true); changed(); },
        }, icon("trash", { size: 12 })) : null,
        pickerFor(`${name}#${i}`, layer.color, color => { edit.layers[i] = { ...edit.layers[i], color }; put(true); }))),
      h("button.btn", {
        type: "button", "data-shadow-add": name,
        onclick: () => { edit.layers = [...edit.layers, { inset: false, x: "0", y: "2px", blur: "8px", spread: "0", color: "rgba(0, 0, 0, 0.2)" }]; put(true); changed(); },
      }, "Add layer"));
  }

  function renderTokensTab() {
    const existing = currentTokens();
    const refusals = tokenRefusals();
    const hasConflict = refusals.length > 0;
    const latestRefusal = hasConflict ? refusals[refusals.length - 1] : null;
    const refusedTokens = latestRefusal?.values?.tokens && typeof latestRefusal.values.tokens === "object"
      ? latestRefusal.values.tokens
      : (hasConflict ? lastCommittedTokensDraft : null);
    const displayTokens = refusedTokens ? { ...existing, ...refusedTokens } : existing;
    const entries = tokenEntries(displayTokens);
    const groups = TOKEN_CATEGORIES.map(c => ({ ...c, items: /** @type {[string, string][]} */ ([]) }));
    const byId = Object.fromEntries(groups.map(g => [g.id, g]));
    for (const [name, value] of entries) {
      byId[tokenCategory(name, value)].items.push([name, value]);
    }

    const addToken = () => {
      const name = newTokenName.trim();
      const val = newTokenValue.trim();
      const err = validateTokenDraft(name, val);
      if (err) { tokenError = err; changed(); return; }
      const merged = mergeTokensObject(currentTokens(), { [name]: val });
      const commitErr = commitTokens(merged);
      if (commitErr) { tokenError = commitErr; changed(); return; }
      tokenError = "";
      newTokenName = categoryOf(newTokenCategory).prefix;
      newTokenValue = "";
      focusNext = "token-name";
      changed();
    };

    const sections = groups
      .filter(g => g.items.length > 0)
      .map(g =>
        h("div.tok-group", { "data-token-group": g.id },
          h("div.tok-group-title", {}, g.title),
          g.items.map(([name, value]) => {
            const isDraft = Boolean(refusedTokens && refusedTokens[name] !== existing[name]);
            return tokenRow(name, value, g.id, isDraft);
          })));

    return h("div.dock-tokens", { "data-tokens-panel": "1" },
      renderConflictBanner(),
      h("div.tok-export", {},
        h("button.btn", { type: "button", "data-token-export": "css", onclick: () => exportTokens("css") }, "Export CSS"),
        h("button.btn", { type: "button", "data-token-export": "dtcg", onclick: () => exportTokens("dtcg") }, "Export W3C DTCG JSON")),
      exportError ? h("div.tok-err", { role: "alert", "data-token-export-error": "1" }, exportError) : null,
      exportNote ? h("div.dock-conflict", { role: "status", "data-token-export-note": "1" }, exportNote) : null,
      h("div.tok-add-form", {},
        h("select.field.tok-add-category", {
          value: newTokenCategory,
          "aria-label": "New token category",
          "data-token-new-category": "1",
          "data-focus-key": "token-category",
          onchange: e => {
            const before = categoryOf(newTokenCategory), next = categoryOf(e.target.value);
            if (newTokenName === before.prefix || !newTokenName) newTokenName = next.prefix;
            if (newTokenValue === before.sample || !newTokenValue) newTokenValue = next.sample;
            newTokenCategory = next.id;
            changed();
          },
        }, TOKEN_CATEGORIES.map(c => h("option", { value: c.id, selected: c.id === newTokenCategory }, c.title))),
        h("input.field.tok-add-name", {
          type: "text",
          value: newTokenName,
          placeholder: "--color-brand",
          "aria-label": "New token name",
          "data-token-new-name": "1",
          "data-focus-key": "token-name",
          oninput: e => { newTokenName = e.target.value; },
        }),
        h("input.field.tok-add-val", {
          type: "text",
          value: newTokenValue,
          placeholder: "#3B48E8 or 12px",
          "aria-label": "New token value",
          "data-token-new-value": "1",
          "data-focus-key": "token-value",
          oninput: e => { newTokenValue = e.target.value; },
          onkeydown: e => { if (e.key === "Enter") { e.preventDefault?.(); addToken(); } },
        }),
        h("button.btn.primary.tok-add-btn", {
          type: "button",
          "data-token-add": "1",
          onclick: addToken,
        }, "Add")),
      tokenError ? h("div.tok-err", { role: "alert", "data-token-form-error": "1" }, tokenError) : null,
      sections.length ? sections : h("div.dock-empty", {}, "No design tokens defined yet. Add a --token above."));
  }

  function renderDesignMdTab() {
    const existing = currentTokens();
    const committed = typeof existing.designMd === "string" ? existing.designMd : "";
    const hasConflict = tokenRefusals().length > 0;
    if (designMdDraft === null || (!hasConflict && committed !== lastCommittedDesignMd && designMdDraft === lastCommittedDesignMd)) {
      designMdDraft = committed;
    }
    lastCommittedDesignMd = committed;

    const merged = mergeTokensObject(existing, { designMd: designMdDraft });
    const bytes = tokensPayloadBytes(merged);
    const over = bytes > TOKENS_MAX_BYTES;
    const overBy = Math.max(0, bytes - TOKENS_MAX_BYTES);
    const dirty = designMdDraft !== committed;

    const save = () => {
      const latestMerged = mergeTokensObject(currentTokens(), { designMd: designMdDraft ?? "" });
      const latestBytes = tokensPayloadBytes(latestMerged);
      if (latestBytes > TOKENS_MAX_BYTES) {
        designMdError = `Over 16,384-byte limit by ${latestBytes - TOKENS_MAX_BYTES} bytes`;
        changed();
        return;
      }
      const err = commitTokens(latestMerged);
      if (err) {
        designMdError = err;
        changed();
        return;
      }
      designMdError = "";
      changed();
    };

    const counterEl = h("span.design-md-counter" + (over ? ".over" : ""), {
      "data-design-md-bytes": String(bytes),
      "aria-live": "polite",
    }, over ? `${bytes} / ${TOKENS_MAX_BYTES} bytes (over by ${overBy})` : `${bytes} / ${TOKENS_MAX_BYTES} bytes`);

    const saveBtn = h("button.btn.primary.design-md-save", {
      type: "button",
      disabled: over || !dirty || !session.canWriteStream("board"),
      "data-design-md-save": "1",
      onclick: save,
    }, "Save");

    return h("div.dock-design-md", { "data-design-md-panel": "1" },
      renderConflictBanner(),
      h("textarea.field.design-md-editor", {
        value: designMdDraft,
        placeholder: "# DESIGN.md\nDocument design tokens, spacing rules, and component guidelines for agents & collaborators…",
        "aria-label": "DESIGN.md markdown editor",
        "data-design-md-input": "1",
        "data-focus-key": "design-md",
        oninput: e => {
          designMdDraft = e.target.value;
          const nextBytes = tokensPayloadBytes(mergeTokensObject(currentTokens(), { designMd: designMdDraft }));
          const nextOver = nextBytes > TOKENS_MAX_BYTES;
          const nextOverBy = Math.max(0, nextBytes - TOKENS_MAX_BYTES);
          counterEl.setAttribute("data-design-md-bytes", String(nextBytes));
          counterEl.classList.toggle("over", nextOver);
          counterEl.textContent = nextOver
            ? `${nextBytes} / ${TOKENS_MAX_BYTES} bytes (over by ${nextOverBy})`
            : `${nextBytes} / ${TOKENS_MAX_BYTES} bytes`;
          saveBtn.disabled = nextOver || designMdDraft === committed || !session.canWriteStream("board");
        },
      }),
      designMdError ? h("div.tok-err", { role: "alert", "data-design-md-error": "1" }, designMdError) : null,
      h("div.design-md-foot", {}, counterEl, saveBtn));
  }

  /** @type {{ rev: number, doc: any, text: string, id: number, artboards: string[] }} */
  let structure = { rev: -1, doc: null, text: "", id: 0, artboards: [] };
  /** The board as the Outline shows it: its number changes with what is listed, its names and its order, not with geometry or style. */
  function outlineStructure() {
    const { doc } = session.eds.board;
    if (structure.doc === doc && structure.rev === doc.rev) return structure;
    const live = doc.live().filter((/** @type {any} */ e) => !isLabel(e));
    const roots = new Set(outlineRoots(live));
    /** @type {string[]} */
    const artboards = [];
    const text = JSON.stringify(live.filter((/** @type {any} */ e) => e.frameId || roots.has(e)).map((/** @type {any} */ e) => {
      const ptr = artboardOf(e);
      if (ptr) artboards.push(e.id);
      return [e.id, e.type, e.frameId, e.groupIds, Boolean(e.locked), e.name, e.customData?.name, e.customData?.groupNames, ptr?.title, e.type === "text" ? String(e.text ?? "").slice(0, 24) : 0];
    }));
    structure = { rev: doc.rev, doc, text, id: text === structure.text ? structure.id : structure.id + 1, artboards };
    return structure;
  }

  /** Changes when what the dock shows may have: cheap enough for every frame. */
  function key() {
    const { board } = session.eds, node = getNodeSelection();
    const parts = [activeTab, tokenRevision(board.doc.appState?.herdr?.tokens), (session.settingsRefused ?? []).map((/** @type {any} */ r) => `${r.code}${r.ready ? 1 : 0}`).join(","), session.canWriteStream("board")];
    if (activeTab === "outline" || activeTab === "components") {
      const { id, artboards } = outlineStructure();
      if (activeTab === "components") parts.push(components?.revision ?? 0);
      parts.push(id, [...(board.sel ?? [])].join(","), node?.el?.id ?? "", node?.row?.nodeId ?? "", filter,
        artboards.map(a => { const state = getAstState(a); return `${state.status}:${state.hash}`; }).join(","));
    }
    return parts.join("|");
  }

  /** @param {any} host @param {{ embedded?: boolean, force?: boolean }} [o] @returns {boolean} false when a field in use held the render back */
  function render(host, { embedded = false, force = false } = {}) {
    const active = document.activeElement, focused = active && host.contains(active) ? active : null;
    const typing = focused !== null && /^(INPUT|TEXTAREA)$/.test(focused.tagName);
    if (!force && shown?.host === host && shown.embedded === embedded && shown.tab === activeTab && (typing || picker?.dragging || dragNode || dragNative)) {
      if (activeTab !== "outline" || !shown.tree || focused?.getAttribute("data-outline-filter") !== "1") return false;
      replace(shown.tree, renderTree());
      return true;
    }
    if (rendering) { again = true; return true; }   // a field that leaves the page blurs, and that may end a rename
    rendering = true;
    if (shown && shown.body.isConnected !== false) scrolls[shown.tab] = shown.body.scrollTop;
    const wanted = focusNext ?? (focused ? FOCUS_KEYS.map(k => focused.getAttribute(k)).find(Boolean) ?? null : null);
    focusNext = null;

    const tabBar = embedded ? null : h("div.design-dock-tabs", { role: "tablist", "aria-label": "Outline dock tabs" },
      TABS.map(t => h("button.design-dock-tab" + (activeTab === t.id ? ".on" : ""), {
        type: "button",
        role: "tab",
        "aria-selected": String(activeTab === t.id),
        "data-dock-tab": t.id,
        onclick: () => setTab(t.id),
      }, t.label)),
      h("button.tb.design-close-btn", {
        type: "button",
        title: "Hide design panels (⌘\\)",
        "aria-label": "Hide design panels",
        onclick: () => onHide(),
      }, icon("close", { size: 14 })));

    const outline = activeTab === "outline" ? renderOutlineTab() : null;
    const tab = activeTab;
    const body = h("div.design-dock-body", { onscroll: () => { if (shown?.body === body) scrolls[tab] = body.scrollTop; } }, outline?.el
      ?? (activeTab === "components" ? library.render() : activeTab === "tokens" ? renderTokensTab() : renderDesignMdTab()));
    shown = { host, embedded, tab: activeTab, body, tree: outline?.tree ?? null };
    replace(host, tabBar, body);
    body.scrollTop = scrolls[activeTab] ?? 0;
    // A kept picker came along, its slider still the one in use; any other control is found again by name.
    const next = focused && host.contains(focused) ? focused
      : wanted === null ? null : findWithin(host, el => FOCUS_KEYS.some(k => el.getAttribute?.(k) === wanted));
    if (next) {
      next.focus({ preventScroll: true });
      if (wanted?.startsWith("rename:")) next.select?.();
      else if (focused && next !== focused && "selectionStart" in focused && "selectionEnd" in focused && typeof focused.selectionStart === "number") next.setSelectionRange?.(focused.selectionStart, focused.selectionEnd);
    }
    rendering = false;
    if (again) { again = false; render(host, { embedded, force: true }); }
    return true;
  }

  /** @param {DockTab} tab */
  function setTab(tab) {
    if (!TABS.some(t => t.id === tab)) return;
    if (tab !== activeTab) { closePicker(); renamingKey = null; }
    activeTab = tab;
    changed();
  }

  return {
    render,
    key,
    getTab: () => activeTab,
    setTab,
    getDesignMdDraft: () => designMdDraft,
  };
}
