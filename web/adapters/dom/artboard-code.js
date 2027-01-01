// @ts-check
// Code for one node of an artboard: its CSS, and its subtree as React or HTML. Read only; nothing here edits a design.
import { getOrderedChildren } from "../../../packages/core/ui-ast.js";
import { cssClassForNode, emitHtmlCss } from "../../../packages/core/ui-ast-emit.js";
import { designTokens } from "./artboard-overlay.js";
import { exportArtboardCode } from "./design-inspector.js";

/** @typedef {import("../../../packages/core/ui-ast.js").UiAstDocument} Ast */
/** @typedef {{ x: number, y: number, width: number, height: number }} Rect */

/**
 * The declarations the live artboard gives a node, and the tokens they use with their values.
 * @param {Ast} ast @param {string} id @param {unknown} rawTokens
 * @returns {{ css: string, tokens: [string, string][] }}
 */
export function nodeCss(ast, id, rawTokens) {
  const all = designTokens(rawTokens), { css } = emitHtmlCss(ast, { tokens: all });
  const open = `.ui-node.${cssClassForNode(id)} {\n`, at = css.indexOf(open);
  const body = at < 0 ? "" : css.slice(at + open.length, css.indexOf("\n}", at)).replace(/^ {2}/gm, "");
  const values = { ...all, ...ast.tokens };
  const used = [...new Set([...body.matchAll(/var\((--[A-Za-z0-9_-]+)/g)].map(m => m[1]))];
  return { css: body, tokens: used.map(name => [name, values[name] ?? ""]) };
}

/** What "Copy CSS" copies. */
export function nodeCssText(ast, id, rawTokens) {
  const { css, tokens } = nodeCss(ast, id, rawTokens), node = ast.nodes[id];
  const name = String(node.name || node.type).replace(/\*\//g, "");
  return [`/* ${name} */`, css, ...(tokens.length ? ["", "/* Tokens */", ...tokens.map(([k, v]) => `/* ${k}: ${v || "not set"}; */`)] : [])].filter((line, i) => line || i > 1).join("\n");
}

/**
 * A design made of one node's subtree, at its measured size and free of its place in the parent.
 * @param {Ast} ast @param {string} id @param {Rect} rect @returns {Ast}
 */
export function nodeDocument(ast, id, rect) {
  if (id === ast.rootId) return ast;
  const { isDeleted, layout, ...root } = ast.nodes[id];
  const { position, left, top, right, bottom, ...size } = layout ?? {};
  /** @type {Ast["nodes"]} */
  const nodes = { [id]: { ...root, parentId: null, layout: size } };
  const pending = [id];
  for (const parent of pending) {
    for (const child of getOrderedChildren(ast.nodes, parent)) {
      if (child.isDeleted) continue;
      nodes[child.id] = child;
      pending.push(child.id);
    }
  }
  return { ...ast, rootId: id, width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)), nodes };
}

/** A name fit for a React component. @param {unknown} name */
export function componentNameOf(name) {
  const plain = String(name ?? "").replace(/[^A-Za-z0-9_]+/g, "").replace(/^[^A-Za-z]+/, "") || "Artboard";
  return plain[0].toUpperCase() + plain.slice(1);
}

/** @param {Ast} ast @param {string} id @param {Rect} rect @param {any} rawTokens @param {"react" | "html"} format */
export function nodeCode(ast, id, rect, rawTokens, format) {
  const node = ast.nodes[id], title = node.name || node.type;
  return exportArtboardCode(nodeDocument(ast, id, rect), rawTokens, format, { title, componentName: componentNameOf(title) });
}
