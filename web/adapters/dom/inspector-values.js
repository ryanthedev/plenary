// @ts-check
// The design values the inspector's fields read and write: lengths, sizing modes, and the four-sided properties.
import { isValidCssLength } from "../../../packages/core/ui-ast.js";
import { positionedAncestor, updateNodeLayout } from "./artboard-author.js";
import { parseColor, rgbaToHex } from "./color-picker.js";

/** @typedef {number | string} Length */
/** @typedef {{ x: number, y: number, width: number, height: number }} Rect */
export const SIDES = /** @type {const} */ (["top", "right", "bottom", "left"]);
export const CORNERS = /** @type {const} */ (["topLeft", "topRight", "bottomRight", "bottomLeft"]);

/**
 * A number of pixels, or a CSS length a design takes: px, %, rem, em, or a token as var(--name).
 * @param {unknown} raw @param {{ min?: number, max?: number, words?: readonly string[] }} [o]  words: what else the property takes
 * @returns {{ ok: true, value: Length } | { ok: false, error: string }}
 */
export function parseLengthField(raw, { min = -1e6, max = 1e6, words = [] } = {}) {
  const s = String(raw ?? "").trim();
  if (words.includes(s)) return { ok: true, value: s };
  const n = Number(s);
  if (s && Number.isFinite(n)) return n < min || n > max ? { ok: false, error: `Must be between ${min} and ${max}` } : { ok: true, value: n };
  if (!isValidCssLength(s) || /fr$/.test(s)) return { ok: false, error: "Enter a number, px, %, rem, em or var(--token)" };
  if (min >= 0 && /^-/.test(s)) return { ok: false, error: "Can't be negative" };
  return { ok: true, value: s };
}

/** The mode of a width or height, in any spelling a design has. "auto" is no size at all: the parent decides. @param {any} size @returns {"auto" | "hug" | "fill" | "fixed"} */
export function sizingMode(size) {
  if (size === undefined || size === null) return "auto";
  const mode = typeof size === "object" ? size.mode : size;
  if (mode === "hug" || mode === "fill") return mode;
  return mode === "100%" ? "fill" : "fixed";
}
/** The length of a fixed width or height. @param {any} size @returns {Length | undefined} */
export function fixedSize(size) {
  if (typeof size === "object" && size) return size.mode === "fixed" ? size.value : undefined;
  return size === "hug" || size === "fill" ? undefined : size;
}

/** Padding, per side. @param {any} padding @returns {Length[]} */
export const sidesOf = padding => SIDES.map(side => (padding && typeof padding === "object" ? padding[side] : padding) ?? 0);
/** Radius, per corner. @param {any} radius @returns {Length[]} */
export const cornersOf = radius => CORNERS.map(corner => (radius && typeof radius === "object" ? radius[corner] : radius) ?? 0);

/** @typedef {{ width: Length, style?: string, color: string }} BorderSide */
/** A design's border as its sides; a side it doesn't have is null. @param {any} border @returns {(BorderSide | null)[]} */
export function borderSides(border) {
  if (!border || typeof border !== "object") return [null, null, null, null];
  return SIDES.map(side => (Object.hasOwn(border, "width") ? { ...border } : border[side] ? { ...border[side] } : null));
}
/**
 * Change some sides of a border and leave the others exactly as they are.
 * @param {any} border @param {readonly number[]} indexes @param {Partial<BorderSide>} patch
 */
export function patchBorder(border, indexes, patch) {
  const sides = borderSides(border), color = sides.find(Boolean)?.color ?? "#E3E0D8";
  for (const i of indexes) {
    const next = { width: 0, style: "solid", color, ...sides[i], ...patch };
    // A width on a side without a line would show nothing.
    if (patch.width && next.style === "none") next.style = "solid";
    sides[i] = next;
  }
  return Object.fromEntries(SIDES.flatMap((side, i) => (sides[i] ? [[side, sides[i]]] : [])));
}

/** A colour with another alpha, or null when it has none to change (a token). @param {string} color @param {number} alpha */
export function withAlpha(color, alpha) {
  const c = parseColor(color);
  if (!c) return null;
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 100) / 100;
  return a === 1 ? rgbaToHex({ ...c, a: 1 }) : `rgba(${c.r}, ${c.g}, ${c.b}, ${a})`;
}
/** @param {string} color @returns {number | null} */
export const alphaOf = color => parseColor(color)?.a ?? null;

/** A colour's identity, however it is written. @param {unknown} color */
export function colorKey(color) {
  if (typeof color !== "string") return JSON.stringify(color ?? null);
  const c = parseColor(color);
  return c ? rgbaToHex(c, true).toLowerCase() : color.trim();
}

/** @param {number} v */
const round = v => Math.round(v * 100) / 100;
/**
 * Where a node is in its positioned ancestor: what left and top would say if it were absolute.
 * @param {any} ast @param {string} id @param {(id: string) => Rect | null | undefined} rectOf @returns {Rect | null}
 */
export function placeOf(ast, id, rectOf) {
  const rect = rectOf(id);
  if (!rect || ast.nodes[id].parentId === null) return rect ?? null;
  const box = rectOf(positionedAncestor(ast, id));
  return box ? { x: round(rect.x - box.x), y: round(rect.y - box.y), width: round(rect.width), height: round(rect.height) } : null;
}

/**
 * Give a node a coordinate. One its parent lays out leaves the flow for it: it becomes absolute where it was, and a size
 * only its parent gave it becomes its own.
 * @param {any} ast @param {string} id @param {"left" | "top"} side @param {Length} value @param {(id: string) => Rect | null | undefined} rectOf @param {string} peer
 */
export function moveTo(ast, id, side, value, rectOf, peer) {
  const node = ast.nodes[id], layout = node?.layout ?? {}, far = side === "left" ? "right" : "bottom";
  if (!node || layout.position === "absolute")
    return updateNodeLayout(ast, id, { [side]: value, ...(layout[side] === undefined && { [far]: undefined }) }, peer);
  const place = placeOf(ast, id, rectOf);
  if (!place) throw new Error("The artboard is still being laid out. Try again.");
  const parent = ast.nodes[node.parentId], { display, direction } = parent.layout ?? {};
  const grid = (display ?? parent.type) === "grid", row = !grid && direction === "row";
  /** @param {"width" | "height"} prop @param {boolean} stretched */
  const keep = (prop, stretched) => {
    const mode = sizingMode(layout[prop]);
    return mode === "fill" || (mode === "auto" && stretched) ? { [prop]: place[prop] } : {};
  };
  return updateNodeLayout(ast, id, {
    position: "absolute", left: place.x, top: place.y, right: undefined, bottom: undefined, [side]: value, ...keep("width", grid || !row), ...keep("height", grid || row),
  }, peer);
}
