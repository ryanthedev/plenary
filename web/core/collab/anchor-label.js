// @ts-check
// What a comment is on, in words, from the names people gave things: `On "Dashboard Screen" → Primary CTA`. Names are
// untrusted text: whoever shows a label puts it in as text, never as HTML. Pure.
import { artboardOf } from "../../../packages/core/artboard.js";

const named = value => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

/**
 * @param {Record<string, any> | null} el  the element the comment is anchored to
 * @param {{ nodeId?: string, ast?: import("../../../packages/core/ui-ast.js").UiAstDocument | null, get?: (id: string) => Record<string, any> | null }} [o]
 *   ast: the artboard's design, null while it isn't loaded (the label then names the artboard alone).
 *   get: looks an element up in the same stream, for the frame it is in.
 * @returns {string | null}  null: nothing here has a name
 */
export function anchorLabel(el, { nodeId, ast = null, get = () => null } = {}) {
  if (!el) return null;
  const board = artboardOf(el);
  if (board) {
    const root = ast?.nodes[ast.rootId];
    const title = named(board.title) || named(root?.name) || "Artboard";
    const node = ast && nodeId && nodeId !== ast.rootId && Object.hasOwn(ast.nodes, nodeId) ? ast.nodes[nodeId] : null;
    if (!node || node.isDeleted) return `On "${title}"`;
    return `On "${title}" → ${named(node.name) || node.type[0].toUpperCase() + node.type.slice(1)}`;
  }
  if (el.type === "frame") return `On "${named(el.name) || "Frame"}"`;
  const frame = el.frameId ? get(el.frameId) : null;
  return frame && !frame.isDeleted ? `On an element in "${named(frame.name) || "Frame"}"` : null;
}
