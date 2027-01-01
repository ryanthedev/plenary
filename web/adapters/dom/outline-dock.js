// @ts-check
/**
 * @module web/adapters/dom/outline-dock
 * Collapsible Left Dock (256px): Outline hierarchy tree, live Design Tokens editor,
 * and DESIGN.md markdown editor with 16,384-byte total tokens payload guard.
 */

import { artboardOf } from "../../../packages/core/artboard.js";
import { getOrderedChildren } from "../../../packages/core/ui-ast.js";
import { validateToken } from "../../../packages/core/ui-ast-emit.js";
import { isLabel } from "../../../packages/core/model.js";
import {
  renameNode,
  toggleNodeVisibility,
  toggleNodeLock,
  reparentNode,
} from "./artboard-edit.js";
import { h, replace } from "./dom.js";
import { icon } from "./icons.js";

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

/**
 * Classify a `--*` token into a UI category.
 * @param {string} name
 * @param {string} value
 * @returns {"color" | "spacing" | "radius" | "typography" | "other"}
 */
export function tokenCategory(name, value) {
  const n = name.toLowerCase();
  if (n.includes("color") || n.includes("bg") || n.includes("fg") || n.includes("surface") || n.includes("border") || n.includes("accent") || /^#|^rgba?\(|^hsla?\(/i.test(String(value).trim())) {
    return "color";
  }
  if (n.includes("space") || n.includes("gap") || n.includes("pad")) return "spacing";
  if (n.includes("radius") || n.includes("round")) return "radius";
  if (n.includes("font") || n.includes("text") || n.includes("line-height") || n.includes("tracking")) return "typography";
  return "other";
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
 *   locked: boolean,
 *   visible?: boolean,
 *   selected: boolean,
 *   children: OutlineRow[],
 * }} OutlineRow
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

  /** @param {string} artboardId @param {any} ast @param {string} nodeId @param {number} depth @returns {OutlineRow} */
  function buildAstNode(artboardId, ast, nodeId, depth) {
    const node = ast.nodes[nodeId];
    const kids = getOrderedChildren(ast.nodes, nodeId)
      .filter(c => c && !c.isDeleted)
      .map(c => buildAstNode(artboardId, ast, c.id, depth + 1));
    const isSel = selectedNode?.el?.id === artboardId && selectedNode?.row?.nodeId === nodeId;
    return {
      key: `ab:${artboardId}:${nodeId}`,
      kind: "artboard-node",
      label: node.name || (node.type === "text" && node.text ? String(node.text).slice(0, 24) : node.type),
      type: node.type,
      depth,
      artboardId,
      nodeId,
      locked: Boolean(node.provenance?.lockedByUser),
      visible: node.visible !== false,
      selected: isSel,
      children: kids,
    };
  }

  /** @param {any} frameEl @param {number} depth @returns {OutlineRow} */
  function buildNativeFrame(frameEl, depth) {
    const rawChildren = byFrame.get(frameEl.id) ?? [];
    /** @type {OutlineRow[]} */
    const children = [];
    /** @type {Map<string, any[]>} */
    const groups = new Map();
    const ungrouped = [];
    for (const child of rawChildren) {
      const gids = Array.isArray(child.groupIds) ? child.groupIds : [];
      const outerGroup = gids.length ? gids[gids.length - 1] : null;
      if (outerGroup) {
        let list = groups.get(outerGroup);
        if (!list) { list = []; groups.set(outerGroup, list); }
        list.push(child);
      } else {
        ungrouped.push(child);
      }
    }
    for (const child of ungrouped) {
      if (child.type === "frame") {
        children.push(buildNativeFrame(child, depth + 1));
      } else if (artboardOf(child)) {
        children.push(buildArtboardRoot(child, depth + 1));
      } else {
        children.push(buildNativeLeaf(child, depth + 1));
      }
    }
    for (const [gid, members] of groups) {
      const groupChildren = members.map(m =>
        m.type === "frame" ? buildNativeFrame(m, depth + 2)
          : artboardOf(m) ? buildArtboardRoot(m, depth + 2)
            : buildNativeLeaf(m, depth + 2));
      children.push({
        key: `grp:${frameEl.id}:${gid}`,
        kind: "native-group",
        label: `Group (${members.length})`,
        type: "group",
        depth: depth + 1,
        groupId: gid,
        frameId: frameEl.id,
        locked: members.every(m => Boolean(m.locked)),
        selected: members.some(m => selectedElementIds.has(m.id)),
        children: groupChildren,
      });
    }
    return {
      key: `el:${frameEl.id}`,
      kind: "native-frame",
      label: frameEl.name || "Frame",
      type: "frame",
      depth,
      elementId: frameEl.id,
      frameId: frameEl.frameId ?? null,
      locked: Boolean(frameEl.locked),
      selected: selectedElementIds.has(frameEl.id) && !selectedNode,
      children,
    };
  }

  /** @param {any} el @param {number} depth @returns {OutlineRow} */
  function buildNativeLeaf(el, depth) {
    const label = el.customData?.name || (el.type === "text" && el.text ? String(el.text).slice(0, 24) : el.name || el.type);
    return {
      key: `el:${el.id}`,
      kind: "native-el",
      label,
      type: el.type,
      depth,
      elementId: el.id,
      frameId: el.frameId ?? null,
      locked: Boolean(el.locked),
      selected: selectedElementIds.has(el.id) && !selectedNode,
      children: [],
    };
  }

  /** @param {any} el @param {number} depth @returns {OutlineRow} */
  function buildArtboardRoot(el, depth) {
    const ptr = artboardOf(el);
    const ast = getAst(el.id);
    const rootChildren = ast?.nodes && ast.rootId && ast.nodes[ast.rootId]
      ? getOrderedChildren(ast.nodes, ast.rootId)
        .filter(c => c && !c.isDeleted)
        .map(c => buildAstNode(el.id, ast, c.id, depth + 1))
      : [];
    const isSel = selectedElementIds.has(el.id) && (!selectedNode || (selectedNode.el?.id === el.id && selectedNode.row?.nodeId === ast?.rootId));
    return {
      key: `el:${el.id}`,
      kind: "artboard",
      label: ptr?.title || ast?.nodes?.[ast?.rootId]?.name || "UI Artboard",
      type: "artboard",
      depth,
      artboardId: el.id,
      nodeId: ast?.rootId ?? "root",
      elementId: el.id,
      locked: Boolean(el.locked),
      visible: true,
      selected: isSel,
      children: rootChildren,
    };
  }

  /** @type {OutlineRow[]} */
  const roots = [];
  for (const el of live) {
    if (el.frameId) continue;
    if (artboardOf(el)) roots.push(buildArtboardRoot(el, 0));
    else if (el.type === "frame") roots.push(buildNativeFrame(el, 0));
  }
  return roots;
}

/**
 * Flatten visible outline rows (respecting `expanded` set) for keyboard navigation and rendering.
 * @param {OutlineRow[]} roots
 * @param {ReadonlySet<string>} expanded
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

/**
 * Create the Left Outline / Tokens / DESIGN.md Dock controller.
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
}) {
  /** @type {"outline" | "tokens" | "design-md"} */
  let activeTab = "outline";
  const expanded = new Set();
  /** @type {string | null} */
  let renamingKey = null;
  /** @type {{ artboardId: string, nodeId: string } | null} */
  let dragNode = null;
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

  /** Auto-expand ancestors of any selected row so canvas selection reveals its row in the tree. */
  function revealSelection(roots) {
    const walk = (rows, ancestors) => {
      for (const r of rows) {
        if (r.selected) {
          for (const key of ancestors) expanded.add(key);
        }
        if (r.children.length) walk(r.children, [...ancestors, r.key]);
      }
    };
    walk(roots, []);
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
                onclick: () => { session.retrySetting(r.stream, r.i); onChange(); },
              }, "Apply mine again")
              : h("span.dim", {}, "Waiting…"),
            h("button.c", {
              type: "button",
              "data-conflict-dismiss": "1",
              onclick: () => {
                session.dismissSetting(r.stream, r.i);
                designMdDraft = null;
                lastCommittedTokensDraft = null;
                onChange();
              },
            }, "Keep theirs")))));
  }

  function commitArtboardEdit(artboardId, nodeId, transform) {
    const ast = getAst(artboardId);
    const hash = getAstHash(artboardId);
    if (!ast || !hash) return;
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
        else el.customData = { ...(el.customData ?? {}), name: trimmed };
      });
    });
    onChange();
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
    const doc = session.eds.board.doc;
    const selectedElementIds = session.eds.board.sel ?? new Set();
    const selectedNode = getNodeSelection();
    const roots = buildOutlineModel({ doc, getAst, selectedElementIds, selectedNode });
    revealSelection(roots);
    // Default expand top-level artboards/frames on first encounter if nothing expanded yet
    if (expanded.size === 0) {
      for (const r of roots) if (r.children.length) expanded.add(r.key);
    }
    const flat = flattenVisibleOutline(roots, expanded);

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
      const isExp = hasKids && expanded.has(row.key);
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
        onChange();
      };

      const startRename = () => {
        if (!isArtboardNode && !isNativeEditable) return;
        renamingKey = row.key;
        onChange();
      };

      const labelEl = isRenaming
        ? h("input.outline-rename-input", {
          type: "text",
          value: row.label,
          "aria-label": `Rename ${row.label}`,
          "data-outline-rename": row.key,
          onclick: e => e.stopPropagation?.(),
          onkeydown: e => {
            e.stopPropagation?.();
            if (e.key === "Escape") { renamingKey = null; onChange(); }
            else if (e.key === "Enter") {
              const val = e.target.value.trim();
              renamingKey = null;
              if (val && val !== row.label) {
                if (isArtboardNode) commitArtboardEdit(row.artboardId, row.nodeId, (base, peer) => renameNode(base, row.nodeId, val, peer));
                else if (isNativeEditable && row.elementId) commitNativeRename(row.elementId, val);
              }
              onChange();
            }
          },
          onblur: e => {
            if (renamingKey !== row.key) return;
            const val = e.target.value.trim();
            renamingKey = null;
            if (val && val !== row.label) {
              if (isArtboardNode) commitArtboardEdit(row.artboardId, row.nodeId, (base, peer) => renameNode(base, row.nodeId, val, peer));
              else if (isNativeEditable && row.elementId) commitNativeRename(row.elementId, val);
            }
            onChange();
          },
        })
        : h("span.outline-row-label", {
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
            onChange();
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

      const dropProps = (isArtboardNode || row.kind === "artboard")
        ? {
          draggable: isArtboardNode ? "true" : "false",
          ondragstart: e => {
            if (!isArtboardNode) return;
            dragNode = { artboardId: row.artboardId, nodeId: row.nodeId };
            e.dataTransfer?.setData?.("text/plain", row.nodeId);
          },
          ondragend: e => {
            dragNode = null;
            clearDropClasses(e.currentTarget);
          },
          ondragleave: e => {
            clearDropClasses(e.currentTarget);
          },
          ondragover: e => {
            if (!dragNode || dragNode.artboardId !== row.artboardId) return;
            const ast = getAst(row.artboardId);
            const pos = inferDropPosition(e, row);
            const plan = resolveArtboardDrop(ast, dragNode.nodeId, row, pos);
            clearDropClasses(e.currentTarget);
            if (plan) {
              e.preventDefault?.();
              e.currentTarget?.classList?.add?.(`drop-${plan.position}`);
            }
          },
          ondrop: e => {
            e.preventDefault?.();
            clearDropClasses(e.currentTarget);
            if (!dragNode || dragNode.artboardId !== row.artboardId) { dragNode = null; return; }
            const { artboardId, nodeId: srcId } = dragNode;
            dragNode = null;
            const ast = getAst(artboardId);
            if (!ast) return;
            const pos = inferDropPosition(e, row);
            const plan = resolveArtboardDrop(ast, srcId, row, pos);
            if (!plan) return;
            commitArtboardEdit(artboardId, srcId, (base, peer) => reparentNode(base, srcId, plan.parentId, plan.index, peer));
          },
        }
        : {};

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
            if (hasKids && !isExp) { expanded.add(row.key); onChange(); }
            else if (hasKids && isExp) itemEls[index + 1]?.focus?.();
          } else if (e.key === "ArrowLeft") {
            e.preventDefault?.();
            if (hasKids && isExp) { expanded.delete(row.key); onChange(); }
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

  function renderTokensTab() {
    const existing = currentTokens();
    const refusals = tokenRefusals();
    const hasConflict = refusals.length > 0;
    const latestRefusal = hasConflict ? refusals[refusals.length - 1] : null;
    const refusedTokens = latestRefusal?.values?.tokens && typeof latestRefusal.values.tokens === "object"
      ? latestRefusal.values.tokens
      : (hasConflict ? lastCommittedTokensDraft : null);
    const displayTokens = refusedTokens ? { ...existing, ...refusedTokens } : existing;
    const entries = Object.entries(displayTokens).filter(([k, v]) => k.startsWith("--") && typeof v === "string");
    const groups = [
      { id: "color", title: "Colors", items: [] },
      { id: "spacing", title: "Spacing", items: [] },
      { id: "radius", title: "Radius", items: [] },
      { id: "typography", title: "Typography", items: [] },
      { id: "other", title: "Other", items: [] },
    ];
    const byId = Object.fromEntries(groups.map(g => [g.id, g]));
    for (const [name, value] of entries) {
      byId[tokenCategory(name, value)].items.push([name, value]);
    }

    const addToken = () => {
      const name = newTokenName.trim();
      const val = newTokenValue.trim();
      const err = validateTokenDraft(name, val);
      if (err) { tokenError = err; onChange(); return; }
      const merged = mergeTokensObject(currentTokens(), { [name]: val });
      const commitErr = commitTokens(merged);
      if (commitErr) { tokenError = commitErr; onChange(); return; }
      tokenError = "";
      newTokenName = "--color-";
      newTokenValue = "";
      onChange();
    };

    const sections = groups
      .filter(g => g.items.length > 0)
      .map(g =>
        h("div.tok-group", { "data-token-group": g.id },
          h("div.tok-group-title", {}, g.title),
          g.items.map(([name, value]) => {
            const isDraft = Boolean(refusedTokens && refusedTokens[name] !== existing[name]);
            return h("div.tok-row" + (isDraft ? ".is-draft" : ""), {
              "data-token-row": name,
              ...(isDraft ? { "data-token-draft": "1" } : {}),
            },
            g.id === "color" ? h("span.tok-swatch", { style: { background: value }, "aria-hidden": "true" }) : null,
            h("span.tok-name", { title: name }, name),
            h("input.field.tok-val", {
              type: "text",
              value,
              "aria-label": `Value for ${name}`,
              "data-token-input": name,
              onchange: e => {
                const nextVal = e.target.value.trim();
                const err = validateTokenDraft(name, nextVal);
                if (err) { rowErrors[name] = err; onChange(); return; }
                const merged = mergeTokensObject(currentTokens(), { [name]: nextVal });
                const commitErr = commitTokens(merged);
                if (commitErr) { rowErrors[name] = commitErr; onChange(); return; }
                delete rowErrors[name];
                onChange();
              },
            }),
            h("button.tb.tok-del", {
              type: "button",
              title: `Remove ${name}`,
              "aria-label": `Remove token ${name}`,
              "data-token-delete": name,
              onclick: () => {
                const merged = mergeTokensObject(currentTokens(), { [name]: undefined });
                const commitErr = commitTokens(merged);
                if (commitErr) { tokenError = commitErr; onChange(); }
              },
            }, icon("close", { size: 12 })),
            rowErrors[name] ? h("div.tok-err", { role: "alert", "data-token-error": name }, rowErrors[name]) : null);
          })));

    return h("div.dock-tokens", { "data-tokens-panel": "1" },
      renderConflictBanner(),
      h("div.tok-add-form", {},
        h("input.field.tok-add-name", {
          type: "text",
          value: newTokenName,
          placeholder: "--color-brand",
          "aria-label": "New token name",
          "data-token-new-name": "1",
          oninput: e => { newTokenName = e.target.value; },
        }),
        h("input.field.tok-add-val", {
          type: "text",
          value: newTokenValue,
          placeholder: "#3B48E8 or 12px",
          "aria-label": "New token value",
          "data-token-new-value": "1",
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
        onChange();
        return;
      }
      const err = commitTokens(latestMerged);
      if (err) {
        designMdError = err;
        onChange();
        return;
      }
      designMdError = "";
      onChange();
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

  function render(host) {
    const tabs = [
      { id: "outline", label: "Outline", iconName: "layers" },
      { id: "tokens", label: "Tokens", iconName: "tokens" },
      { id: "design-md", label: "DESIGN.md", iconName: "code" },
    ];
    const tabBar = h("div.design-dock-tabs", { role: "tablist", "aria-label": "Outline dock tabs" },
      tabs.map(t => h("button.design-dock-tab" + (activeTab === t.id ? ".on" : ""), {
        type: "button",
        role: "tab",
        "aria-selected": String(activeTab === t.id),
        "data-dock-tab": t.id,
        onclick: () => { activeTab = /** @type {any} */ (t.id); onChange(); },
      }, icon(t.iconName, { size: 13 }), h("span", {}, t.label))),
      h("button.tb.design-close-btn", {
        type: "button",
        title: "Hide design panels (⌘\\)",
        "aria-label": "Hide design panels",
        onclick: () => onHide(),
      }, icon("close", { size: 14 })));

    const body = activeTab === "outline"
      ? renderOutlineTab()
      : activeTab === "tokens"
        ? renderTokensTab()
        : renderDesignMdTab();

    replace(host, tabBar, h("div.design-dock-body", {}, body));
  }

  return {
    render,
    getTab: () => activeTab,
    setTab: t => { activeTab = t; onChange(); },
    getDesignMdDraft: () => designMdDraft,
  };
}
