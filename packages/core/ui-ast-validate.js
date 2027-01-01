// @ts-check
// UI-AST schema, validation and shared node operations.

import { ICONS } from "./icon-registry.js";
import { isValidOrderKey, compareSiblings } from "./fractional-index.js";

export const UI_AST_SCHEMA = "ui-ast-v1";
export const MAX_TREE_DEPTH = 32;

export const PRIMITIVE_TYPES = Object.freeze([
  "artboard",
  "box",
  "grid",
  "text",
  "button",
  "input",
  "image",
  "avatar",
  "icon",
  "badge",
  "divider",
  "table",
  "progress",
  "slider",
  "switch",
  "select",
]);

export const NODE_TYPES = Object.freeze([...PRIMITIVE_TYPES, "instance"]);

const NODE_TYPE_SET = new Set(NODE_TYPES);
export const CONTAINER_NODE_TYPES = Object.freeze(["artboard", "box", "grid", "button", "badge", "table"]);

/** @param {unknown} type */
export function isContainerNodeType(type) {
  return typeof type === "string" && CONTAINER_NODE_TYPES.includes(type);
}

/** @param {UiAstDocument | null | undefined} ast @param {string} nodeId */
export function isNodeLocked(ast, nodeId) {
  if (!ast?.nodes || !nodeId) return false;
  const seen = new Set();
  for (let node = ast.nodes[nodeId]; node && !seen.has(node); node = ast.nodes[node.parentId]) {
    if (node.provenance?.lockedByUser) return true;
    if (node.parentId === null) break;
    seen.add(node);
  }
  return false;
}

export const ALLOWED_CONTAINER_TAGS = Object.freeze([
  "div",
  "section",
  "article",
  "header",
  "footer",
  "main",
  "nav",
  "aside",
]);
const ALLOWED_CONTAINER_TAG_SET = new Set(ALLOWED_CONTAINER_TAGS);

export const ALLOWED_TEXT_TAGS = Object.freeze([
  "p",
  "span",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "label",
  "strong",
  "em",
  "small",
]);
const ALLOWED_TEXT_TAG_SET = new Set(ALLOWED_TEXT_TAGS);

export const ALLOWED_INPUT_TYPES = Object.freeze([
  "text",
  "email",
  "password",
  "search",
  "number",
  "tel",
  "url",
]);
const ALLOWED_INPUT_TYPE_SET = new Set(ALLOWED_INPUT_TYPES);

export const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
export const SAFE_ID_RE = /^[A-Za-z0-9._:-]+$/;
const TOKEN_NAME_RE = /^--[A-Za-z0-9_-]+$/;
const LINK_RE = /^(?:#back|#(?:frame|view)=[A-Za-z0-9._-]+)$/;
const DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;
const BLOB_URI_RE = /^blob:(https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?)\/[A-Za-z0-9._-]+$/;
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const RGB_COLOR_RE = /^rgba?\(\s*(?:\d{1,3}%?)\s*,\s*(?:\d{1,3}%?)\s*,\s*(?:\d{1,3}%?)(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/;
const HSL_COLOR_RE = /^hsla?\(\s*(?:-?\d+(?:\.\d+)?(?:deg|rad|turn)?)\s*,\s*(?:\d{1,3}(?:\.\d+)?%)\s*,\s*(?:\d{1,3}(?:\.\d+)?%)(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/;
const CSS_LENGTH_RE = /^(?:0|-?(?:\d+|\d*\.\d+)(?:px|rem|em|%|vh|vw|ch|ex|fr))$/;
const CSS_ANGLE_RE = /^(?:to\s+(?:top|bottom|left|right)(?:\s+(?:top|bottom|left|right))?|-?(?:\d+|\d*\.\d+)(?:deg|rad|grad|turn))$/;
const FONT_FAMILY_RE = /^[A-Za-z0-9\s,'"-]+$/;
const SVG_PATH_RE = /^[Mm][MmLlHhVvCcSsQqTtAaZz0-9.,+\-\s]*$/;
const SVG_VIEWBOX_RE = /^-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?\s+\d+(?:\.\d+)?\s+\d+(?:\.\d+)?$/;
// Control characters, and the tokens with which a value could leave its declaration or load something.
const UNSAFE_CSS_RE = /[\x00-\x1f\x7f<>;{}\\]|@import|url\(|expression\(|javascript:|vbscript:|behavior:|-moz-binding|\/\*|\*\//i;

const ALLOWED_COLOR_NAMES = new Set([
  "transparent",
  "currentcolor",
  "black",
  "white",
  "gray",
  "grey",
  "red",
  "green",
  "blue",
  "yellow",
  "orange",
  "purple",
  "pink",
  "cyan",
  "magenta",
  "teal",
  "indigo",
  "violet",
  "navy",
  "maroon",
  "olive",
  "lime",
  "aqua",
  "silver",
  "gold",
  "coral",
  "crimson",
  "amber",
  "slate",
  "zinc",
  "neutral",
  "stone",
  "emerald",
  "sky",
  "rose",
  "inherit",
]);

const ALLOWED_NODE_KEYS = new Set([
  "id",
  "type",
  "parentId",
  "orderKey",
  "name",
  "slot",
  "isDeleted",
  "visible",
  "text",
  "props",
  "layout",
  "style",
  "link",
  "provenance",
  "commentAnchors",
  "componentId",
  "variant",
  "overrides",
]);

const ALLOWED_LAYOUT_KEYS = new Set([
  "display",
  "direction",
  "wrap",
  "gap",
  "rowGap",
  "columnGap",
  "columns",
  "rows",
  "colSpan",
  "rowSpan",
  "padding",
  "align",
  "justify",
  "alignSelf",
  "justifySelf",
  "flexGrow",
  "flexShrink",
  "aspectRatio",
  "width",
  "height",
  "minWidth",
  "maxWidth",
  "minHeight",
  "maxHeight",
  "position",
  "top",
  "right",
  "bottom",
  "left",
  "zIndex",
  "overflow",
]);

const ALLOWED_STYLE_KEYS = new Set([
  "fill",
  "background",
  "backgroundImage",
  "backgroundSize",
  "backgroundPosition",
  "color",
  "border",
  "outline",
  "radius",
  "shadows",
  "opacity",
  "backdropBlur",
  "backdropSaturate",
  "filter",
  "mixBlendMode",
  "transform",
  "typography",
]);

const ALLOWED_TYPOGRAPHY_KEYS = new Set([
  "fontFamily",
  "fontStyle",
  "weight",
  "size",
  "lineHeight",
  "letterSpacing",
  "align",
  "ellipsis",
  "transform",
  "decoration",
  "tabularNums",
  "whiteSpace",
  "wordBreak",
  "textShadow",
]);

const ALLOWED_FILTER_KEYS = new Set(["blur", "brightness", "contrast", "saturate", "grayscale"]);
const ALLOWED_TRANSFORM_KEYS = new Set(["rotate", "scale", "translateX", "translateY"]);
const ALLOWED_OUTLINE_KEYS = new Set(["width", "style", "color", "offset"]);
const ALLOWED_MIX_BLEND_MODES = new Set(["normal", "multiply", "screen", "overlay", "darken", "lighten", "soft-light", "difference"]);
const ALLOWED_FONT_STYLES = new Set(["normal", "italic"]);
const ALLOWED_WHITE_SPACE = new Set(["normal", "nowrap", "pre", "pre-wrap", "break-spaces"]);
const ALLOWED_WORD_BREAK = new Set(["normal", "break-all", "keep-all", "break-word"]);
const ALLOWED_BG_SIZE = new Set(["cover", "contain", "auto"]);
const ALLOWED_BG_POS_RE = /^(?:(?:left|right|top|bottom|center|-?(?:\d+|\d*\.\d+)(?:px|%|rem|em))(?:\s+(?:left|right|top|bottom|center|-?(?:\d+|\d*\.\d+)(?:px|%|rem|em)))?)$/;
const ASPECT_RATIO_RE = /^\d+(?:\.\d+)?\s*\/\s*\d+(?:\.\d+)?$/;
const RADIAL_HEAD_RE = /^(?:(?:circle|ellipse)(?:\s+(?:closest-side|farthest-side|closest-corner|farthest-corner))?|(?:closest-side|farthest-side|closest-corner|farthest-corner))?(?:\s*at\s+(?:left|right|top|bottom|center|-?(?:\d+|\d*\.\d+)(?:px|%|rem|em))(?:\s+(?:left|right|top|bottom|center|-?(?:\d+|\d*\.\d+)(?:px|%|rem|em)))?)?$/;
const CONIC_HEAD_RE = /^(?:from\s+-?(?:\d+|\d*\.\d+)(?:deg|rad|grad|turn))?(?:\s*at\s+(?:left|right|top|bottom|center|-?(?:\d+|\d*\.\d+)(?:px|%|rem|em))(?:\s+(?:left|right|top|bottom|center|-?(?:\d+|\d*\.\d+)(?:px|%|rem|em)))?)?$/;
const CSS_ANGLE_OR_PCT_RE = /^(?:0|-?(?:\d+|\d*\.\d+)(?:px|rem|em|%|deg|rad|grad|turn))$/;
const ALLOWED_ICON_PATH_OBJ_KEYS = new Set(["d", "fill", "stroke", "strokeWidth", "opacity"]);

const ALLOWED_BORDER_SIDE_KEYS = new Set(["width", "style", "color"]);
const ALLOWED_BORDER_MAP_KEYS = new Set(["top", "right", "bottom", "left"]);
const ALLOWED_BORDER_STYLES = new Set(["solid", "dashed", "dotted", "double", "none"]);
const ALLOWED_RADIUS_KEYS = new Set(["topLeft", "topRight", "bottomRight", "bottomLeft"]);
const ALLOWED_PADDING_KEYS = new Set(["top", "right", "bottom", "left"]);
const ALLOWED_SHADOW_KEYS = new Set(["type", "inset", "x", "y", "blur", "spread", "color"]);
const ALLOWED_PROVENANCE_KEYS = new Set(["lastEditedBy", "lockedByUser", "humanEditedProps", "lamport", "peer"]);
const ALLOWED_OVERRIDE_KEYS = new Set(["text", "style", "layout", "visible", "props", "link"]);

const ALLOWED_DISPLAY = new Set(["flex", "grid", "block", "inline-flex"]);
const ALLOWED_DIRECTION = new Set(["row", "column", "row-reverse", "column-reverse"]);
const ALLOWED_WRAP = new Set(["nowrap", "wrap", "wrap-reverse"]);
const ALLOWED_ALIGN = new Set(["start", "center", "end", "stretch", "baseline"]);
const ALLOWED_JUSTIFY = new Set(["start", "center", "end", "between", "around", "evenly", "stretch"]);
const ALLOWED_ALIGN_SELF = new Set(["auto", "start", "center", "end", "stretch", "baseline"]);
const ALLOWED_POSITION = new Set(["relative", "absolute"]);
const ALLOWED_OVERFLOW = new Set(["visible", "hidden", "auto", "scroll", "clip"]);
const ALLOWED_OBJECT_FIT = new Set(["cover", "contain", "fill", "none", "scale-down"]);
const ALLOWED_TEXT_ALIGN = new Set(["left", "center", "right", "justify"]);
const ALLOWED_TEXT_TRANSFORM = new Set(["none", "uppercase", "lowercase", "capitalize"]);
const ALLOWED_TEXT_DECORATION = new Set(["none", "underline", "line-through"]);
const ALLOWED_FONT_WEIGHT_STR = new Set(["normal", "bold", "lighter", "bolder", "100", "200", "300", "400", "500", "600", "700", "800", "900"]);

const ALLOWED_PROPS_BY_TYPE = {
  artboard: new Set(["tag"]),
  box: new Set(["tag"]),
  grid: new Set(["tag"]),
  text: new Set(["tag"]),
  button: new Set(["disabled", "variant"]),
  input: new Set(["placeholder", "value", "inputType", "disabled", "label"]),
  image: new Set(["src", "alt", "objectFit"]),
  avatar: new Set(["src", "alt", "initials", "size"]),
  icon: new Set(["name", "path", "paths", "viewBox", "size", "strokeWidth", "fill", "stroke"]),
  badge: new Set(["variant"]),
  divider: new Set(["orientation"]),
  table: new Set(["columns", "rows", "caption", "striped"]),
  progress: new Set(["value", "max", "trackColor", "barColor", "height", "radius", "label"]),
  slider: new Set(["value", "min", "max", "trackColor", "fillColor", "thumbColor", "thumbBorder", "trackHeight", "thumbSize", "disabled", "label"]),
  switch: new Set(["checked", "activeColor", "inactiveColor", "thumbColor", "width", "height", "disabled", "label"]),
  select: new Set(["value", "placeholder", "options", "chevronColor", "disabled", "label"]),
  instance: new Set([]),
};

export const MISSING = Symbol("MISSING");

/**
 * @typedef {Object} NodeProvenance
 * @property {string} [lastEditedBy]
 * @property {boolean} [lockedByUser]
 * @property {string[]} [humanEditedProps]
 * @property {number} [lamport]
 * @property {string} [peer]
 */

/**
 * @typedef {Object} BorderSide
 * @property {number | string} width
 * @property {"solid" | "dashed" | "dotted" | "double" | "none"} [style]
 * @property {string} color
 */

/**
 * @typedef {Object} ShadowDef
 * @property {"drop" | "inner"} [type]
 * @property {boolean} [inset]
 * @property {number} x
 * @property {number} y
 * @property {number} [blur]
 * @property {number} [spread]
 * @property {string} color
 */

/**
 * @typedef {Object} TypographyStyle
 * @property {string} [fontFamily]
 * @property {"normal" | "italic"} [fontStyle]
 * @property {number | string} [weight]
 * @property {number | string} [size]
 * @property {number | string} [lineHeight]
 * @property {number | string} [letterSpacing]
 * @property {"left" | "center" | "right" | "justify"} [align]
 * @property {boolean} [ellipsis]
 * @property {"none" | "uppercase" | "lowercase" | "capitalize"} [transform]
 * @property {"none" | "underline" | "line-through"} [decoration]
 * @property {boolean} [tabularNums]
 * @property {"normal" | "nowrap" | "pre" | "pre-wrap" | "break-spaces"} [whiteSpace]
 * @property {"normal" | "break-all" | "keep-all" | "break-word"} [wordBreak]
 * @property {string | { x: number, y: number, blur?: number, color: string }} [textShadow]
 */

/**
 * @typedef {Object} LinearGradientDef
 * @property {"linear-gradient" | "radial-gradient" | "conic-gradient"} type
 * @property {number | string} [angle]
 * @property {"circle" | "ellipse"} [shape]
 * @property {string} [position]
 * @property {Array<{ color: string, position?: number | string }>} stops
 */

/**
 * @typedef {Object} NodeStyle
 * @property {string | LinearGradientDef} [fill]
 * @property {string | LinearGradientDef} [background]
 * @property {string} [backgroundImage]
 * @property {string} [backgroundSize]
 * @property {string} [backgroundPosition]
 * @property {string} [color]
 * @property {BorderSide | { top?: BorderSide, right?: BorderSide, bottom?: BorderSide, left?: BorderSide }} [border]
 * @property {BorderSide & { offset?: number | string }} [outline]
 * @property {number | string | { topLeft?: number | string, topRight?: number | string, bottomRight?: number | string, bottomLeft?: number | string }} [radius]
 * @property {ShadowDef[]} [shadows]
 * @property {number} [opacity]
 * @property {number | string} [backdropBlur]
 * @property {number | string} [backdropSaturate]
 * @property {{ blur?: number, brightness?: number, contrast?: number, saturate?: number, grayscale?: number }} [filter]
 * @property {"normal" | "multiply" | "screen" | "overlay" | "darken" | "lighten" | "soft-light" | "difference"} [mixBlendMode]
 * @property {{ rotate?: number, scale?: number, translateX?: number | string, translateY?: number | string }} [transform]
 * @property {TypographyStyle} [typography]
 */

/**
 * @typedef {Object} NodeLayout
 * @property {"flex" | "grid" | "block" | "inline-flex"} [display]
 * @property {"row" | "column" | "row-reverse" | "column-reverse"} [direction]
 * @property {"nowrap" | "wrap" | "wrap-reverse" | boolean} [wrap]
 * @property {number | string} [gap]
 * @property {number | string} [rowGap]
 * @property {number | string} [columnGap]
 * @property {number | string} [columns]
 * @property {number | string} [rows]
 * @property {number | "full"} [colSpan]
 * @property {number} [rowSpan]
 * @property {number | string | { top?: number | string, right?: number | string, bottom?: number | string, left?: number | string }} [padding]
 * @property {"start" | "center" | "end" | "stretch" | "baseline"} [align]
 * @property {"start" | "center" | "end" | "between" | "around" | "evenly" | "stretch"} [justify]
 * @property {"auto" | "start" | "center" | "end" | "stretch" | "baseline"} [alignSelf]
 * @property {"auto" | "start" | "center" | "end" | "stretch" | "baseline"} [justifySelf]
 * @property {number} [flexGrow]
 * @property {number} [flexShrink]
 * @property {number | string} [aspectRatio]
 * @property {"hug" | "fill" | number | string | { mode: "hug" | "fill" } | { mode: "fixed", value: number | string }} [width]
 * @property {"hug" | "fill" | number | string | { mode: "hug" | "fill" } | { mode: "fixed", value: number | string }} [height]
 * @property {number | string} [minWidth]
 * @property {number | string} [maxWidth]
 * @property {number | string} [minHeight]
 * @property {number | string} [maxHeight]
 * @property {"relative" | "absolute"} [position]
 * @property {number | string} [top]
 * @property {number | string} [right]
 * @property {number | string} [bottom]
 * @property {number | string} [left]
 * @property {number} [zIndex]
 * @property {"visible" | "hidden" | "auto" | "scroll" | "clip"} [overflow]
 */

/**
 * @typedef {Object} NodeOverride
 * @property {string} [text]
 * @property {NodeStyle} [style]
 * @property {NodeLayout} [layout]
 * @property {boolean} [visible]
 * @property {Record<string, any>} [props]
 * @property {string | { href: string, label?: string }} [link]
 */

/**
 * @typedef {Object} UINode
 * @property {string} id
 * @property {"artboard"|"box"|"grid"|"text"|"button"|"input"|"image"|"avatar"|"icon"|"badge"|"divider"|"table"|"progress"|"slider"|"switch"|"select"|"instance"} type
 * @property {string | null} parentId
 * @property {string} orderKey
 * @property {string} [name]
 * @property {string} [slot]
 * @property {boolean} [isDeleted]
 * @property {boolean} [visible]
 * @property {string} [text]
 * @property {Record<string, any>} [props]
 * @property {NodeLayout} [layout]
 * @property {NodeStyle} [style]
 * @property {string | { href: string, label?: string }} [link]
 * @property {NodeProvenance} [provenance]
 * @property {string[]} [commentAnchors]
 * @property {string} [componentId]
 * @property {string} [variant]
 * @property {Record<string, NodeOverride>} [overrides]
 */

/**
 * @typedef {Object} ComponentDef
 * @property {string} id
 * @property {string} [name]
 * @property {string} rootId
 * @property {Record<string, UINode>} nodes
 * @property {Record<string, Record<string, NodeOverride>>} [variants]
 * @property {string} [defaultVariant]
 */

/**
 * @typedef {Object} UiAstDocument
 * @property {"ui-ast-v1"} schema
 * @property {string} rootId
 * @property {number} width
 * @property {number} height
 * @property {string} [tokensRef]
 * @property {Record<string, string>} [tokens]
 * @property {Record<string, ComponentDef>} components
 * @property {Record<string, UINode>} nodes
 */

/**
 * @typedef {Object} ValidationOptions
 * @property {string[] | Set<string>} [allowedBlobOrigins]
 */

// ---------------------------------------------------------------------------
// Low-level pure helpers (no structuredClone, no Node/DOM globals)
// ---------------------------------------------------------------------------

/**
 * @param {unknown} v
 * @returns {v is Record<string, any>}
 */
export function isPlainObject(v) {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * Deep clone a JSON-like value without using structuredClone.
 * @template T
 * @param {T} v
 * @returns {T}
 */
export function deepClone(v) {
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) {
    return /** @type {any} */ (v.map(item => deepClone(item)));
  }
  /** @type {Record<string, any>} */
  const out = {};
  for (const k of Object.keys(v)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    out[k] = deepClone(/** @type {any} */ (v)[k]);
  }
  return /** @type {any} */ (out);
}

/**
 * Canonical deterministic JSON serialization (sorted object keys).
 * @param {unknown} v
 * @returns {string}
 */
export function canonicalJson(v) {
  if (v === MISSING) return "__MISSING__";
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) {
    return "[" + v.map(item => canonicalJson(item)).join(",") + "]";
  }
  const keys = Object.keys(v).sort();
  return "{" + keys.map(k => JSON.stringify(k) + ":" + canonicalJson(/** @type {any} */ (v)[k])).join(",") + "}";
}

/**
 * Structural equality for JSON-like values.
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
export function deepEqual(a, b) {
  if (a === b) return true;
  if (a === MISSING || b === MISSING) return false;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!deepEqual(/** @type {any} */ (a)[k], /** @type {any} */ (b)[k])) return false;
  }
  return true;
}

/**
 * Check if a string contains control characters or forbidden CSS injection tokens.
 * @param {string} s
 * @returns {boolean}
 */
function hasUnsafeCssToken(s) {
  return UNSAFE_CSS_RE.test(s);
}

/**
 * Split a comma-separated string at top-level commas (ignoring commas inside parentheses).
 * Returns null if parentheses are unbalanced.
 * @param {string} s
 * @returns {string[] | null}
 */
function splitTopLevelCommas(s) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth < 0) return null;
    } else if (ch === "," && depth === 0) {
      parts.push(s.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (depth !== 0) return null;
  parts.push(s.slice(start).trim());
  return parts;
}

/**
 * Validate a CSS custom property name (`--token-name`).
 * @param {unknown} name
 * @returns {boolean}
 */
export function isValidTokenName(name) {
  return typeof name === "string" && TOKEN_NAME_RE.test(name);
}

/**
 * Validate a `var(--token)` or `var(--token, fallback)` expression.
 * @param {string} val
 * @param {(fallback: string) => boolean} fallbackCheck
 * @returns {boolean}
 */
function isValidCssVar(val, fallbackCheck) {
  const trimmed = val.trim();
  if (!trimmed.startsWith("var(") || !trimmed.endsWith(")")) return false;
  if (hasUnsafeCssToken(trimmed)) return false;
  const inner = trimmed.slice(4, -1).trim();
  const parts = splitTopLevelCommas(inner);
  if (!parts || parts.length === 0 || parts.length > 2) return false;
  if (!TOKEN_NAME_RE.test(parts[0])) return false;
  if (parts.length === 2) {
    return parts[1].length > 0 && fallbackCheck(parts[1]);
  }
  return true;
}

/**
 * Validate a CSS color value (hex, rgb/rgba, hsl/hsla, allowlisted keyword, or var(--...)).
 * @param {unknown} val
 * @returns {boolean}
 */
export function isValidCssColor(val) {
  if (typeof val !== "string") return false;
  const s = val.trim();
  if (!s || hasUnsafeCssToken(s)) return false;
  if (HEX_COLOR_RE.test(s)) return true;
  if (RGB_COLOR_RE.test(s)) return true;
  if (HSL_COLOR_RE.test(s)) return true;
  if (ALLOWED_COLOR_NAMES.has(s.toLowerCase())) return true;
  if (s.startsWith("var(")) return isValidCssVar(s, isValidCssColor);
  return false;
}

/** @param {unknown} val */
export function isValidCssShadow(val) {
  if (typeof val !== "string" || hasUnsafeCssToken(val)) return false;
  const items = splitTopLevelCommas(val);
  return items !== null && items.every(item => {
    const parts = item.split(/ +/);
    const start = parts[0] === "inset" ? 1 : 0;
    let end = start;
    while (end < parts.length && CSS_LENGTH_RE.test(parts[end])) {
      if (/(%|fr)$/.test(parts[end]) || (end === start + 2 && parseFloat(parts[end]) < 0)) return false;
      end++;
    }
    return end - start >= 2 && end - start <= 4 && isValidCssColor(parts.slice(end).join(" "));
  });
}

/** @param {unknown} name @returns {name is keyof typeof ICONS} */
export function isIconName(name) {
  return typeof name === "string" && Object.hasOwn(ICONS, name);
}

/**
 * Validate a CSS length value (finite number, CSS length string, or var(--...)).
 * @param {unknown} val
 * @param {{ allowAuto?: boolean }} [opts]
 * @returns {boolean}
 */
export function isValidCssLength(val, opts = {}) {
  if (typeof val === "number") return Number.isFinite(val);
  if (typeof val !== "string") return false;
  const s = val.trim();
  if (!s || hasUnsafeCssToken(s)) return false;
  if (opts.allowAuto && s === "auto") return true;
  if (CSS_LENGTH_RE.test(s)) return true;
  if (s.startsWith("var(")) return isValidCssVar(s, fb => isValidCssLength(fb, opts));
  return false;
}

/**
 * Validate a CSS `linear-gradient(...)` string.
 * @param {string} val
 * @returns {boolean}
 */
function isValidLinearGradientString(val) {
  const s = val.trim();
  if (!s.startsWith("linear-gradient(") || !s.endsWith(")")) return false;
  if (hasUnsafeCssToken(s)) return false;
  const inner = s.slice("linear-gradient(".length, -1).trim();
  const parts = splitTopLevelCommas(inner);
  if (!parts || parts.length < 2) return false;
  let stopStart = 0;
  if (CSS_ANGLE_RE.test(parts[0])) {
    stopStart = 1;
  }
  if (parts.length - stopStart < 2) return false;
  for (let i = stopStart; i < parts.length; i++) {
    const stop = parts[i];
    if (!stop) return false;
    // Stop is either "<color>" or "<color> <length-or-percent>"
    if (isValidCssColor(stop)) continue;
    const lastSpace = stop.lastIndexOf(" ");
    if (lastSpace === -1) return false;
    const colorPart = stop.slice(0, lastSpace).trim();
    const posPart = stop.slice(lastSpace + 1).trim();
    if (!isValidCssColor(colorPart) || !CSS_LENGTH_RE.test(posPart)) return false;
  }
  return true;
}

/**
 * Validate a single gradient stop (`<color>` or `<color> <pos>`).
 * @param {string} stop
 * @param {boolean} [allowAngle]
 * @returns {boolean}
 */
function isValidGradientStop(stop, allowAngle = false) {
  if (!stop) return false;
  if (isValidCssColor(stop)) return true;
  const lastSpace = stop.lastIndexOf(" ");
  if (lastSpace === -1) return false;
  const colorPart = stop.slice(0, lastSpace).trim();
  const posPart = stop.slice(lastSpace + 1).trim();
  if (!isValidCssColor(colorPart)) return false;
  return allowAngle ? CSS_ANGLE_OR_PCT_RE.test(posPart) : CSS_LENGTH_RE.test(posPart);
}

/**
 * Validate a CSS `radial-gradient(...)` or `conic-gradient(...)` string.
 * @param {string} val
 * @param {"radial-gradient" | "conic-gradient"} kind
 * @returns {boolean}
 */
function isValidRadialOrConicGradientString(val, kind) {
  const prefix = kind + "(";
  const s = val.trim();
  if (!s.startsWith(prefix) || !s.endsWith(")")) return false;
  if (hasUnsafeCssToken(s)) return false;
  const inner = s.slice(prefix.length, -1).trim();
  const parts = splitTopLevelCommas(inner);
  if (!parts || parts.length < 2) return false;
  let stopStart = 0;
  const headRe = kind === "radial-gradient" ? RADIAL_HEAD_RE : CONIC_HEAD_RE;
  if (!isValidGradientStop(parts[0], kind === "conic-gradient") && parts[0].length > 0 && headRe.test(parts[0])) {
    stopStart = 1;
  }
  if (parts.length - stopStart < 2) return false;
  for (let i = stopStart; i < parts.length; i++) {
    if (!isValidGradientStop(parts[i], kind === "conic-gradient")) return false;
  }
  return true;
}

/**
 * Validate a CSS fill/background value (color, var(--...), linear/radial/conic gradient string, or structured gradient object).
 * @param {unknown} val
 * @returns {boolean}
 */
export function isValidCssFill(val) {
  if (typeof val === "string") {
    const s = val.trim();
    if (!s || hasUnsafeCssToken(s)) return false;
    if (isValidCssColor(s)) return true;
    if (s.startsWith("linear-gradient(")) return isValidLinearGradientString(s);
    if (s.startsWith("radial-gradient(")) return isValidRadialOrConicGradientString(s, "radial-gradient");
    if (s.startsWith("conic-gradient(")) return isValidRadialOrConicGradientString(s, "conic-gradient");
    return false;
  }
  if (isPlainObject(val)) {
    const type = val.type;
    if (type !== "linear-gradient" && type !== "radial-gradient" && type !== "conic-gradient") return false;
    const keys = Object.getOwnPropertyNames(val);
    for (const k of keys) {
      if (FORBIDDEN_KEYS.has(k)) return false;
      if (k !== "type" && k !== "angle" && k !== "shape" && k !== "position" && k !== "stops") return false;
    }
    if (val.angle !== undefined) {
      if (type === "radial-gradient") return false;
      if (typeof val.angle === "number") {
        if (!Number.isFinite(val.angle)) return false;
      } else if (typeof val.angle === "string") {
        if (hasUnsafeCssToken(val.angle) || !CSS_ANGLE_RE.test(val.angle.trim())) return false;
      } else {
        return false;
      }
    }
    if (val.shape !== undefined) {
      if (type !== "radial-gradient" || (val.shape !== "circle" && val.shape !== "ellipse")) return false;
    }
    if (val.position !== undefined) {
      if (type === "linear-gradient" || typeof val.position !== "string" || !ALLOWED_BG_POS_RE.test(val.position.trim())) return false;
    }
    if (!Array.isArray(val.stops) || val.stops.length < 2) return false;
    for (const stop of val.stops) {
      if (!isPlainObject(stop)) return false;
      for (const sk of Object.getOwnPropertyNames(stop)) {
        if (FORBIDDEN_KEYS.has(sk) || (sk !== "color" && sk !== "position")) return false;
      }
      if (!isValidCssColor(stop.color)) return false;
      if (stop.position !== undefined) {
        if (type === "conic-gradient") {
          if (typeof stop.position === "number") {
            if (!Number.isFinite(stop.position)) return false;
          } else if (typeof stop.position !== "string" || !CSS_ANGLE_OR_PCT_RE.test(stop.position.trim())) {
            return false;
          }
        } else if (!isValidCssLength(stop.position)) {
          return false;
        }
      }
    }
    return true;
  }
  return false;
}

/**
 * Validate a CSS grid track template (number of columns/rows or allowlisted track list).
 * @param {unknown} val
 * @returns {boolean}
 */
function isValidGridTrack(val) {
  if (typeof val === "number") return Number.isInteger(val) && val >= 1 && val <= 24;
  if (typeof val !== "string") return false;
  const s = val.trim();
  if (!s || hasUnsafeCssToken(s)) return false;
  if (/^repeat\(\s*(?:[1-9]\d?|auto-fit|auto-fill)\s*,\s*(?:1fr|auto|minmax\(\s*(?:0|\d+(?:\.\d+)?(?:px|rem|em|%))\s*,\s*(?:1fr|auto|\d+(?:\.\d+)?(?:px|rem|em|%))\s*\)|\d+(?:\.\d+)?(?:px|rem|em|%|fr))\s*\)$/.test(s)) {
    return true;
  }
  const tokens = s.split(/\s+/);
  return tokens.length > 0 && tokens.every(t => t === "auto" || CSS_LENGTH_RE.test(t));
}

/**
 * Validate a same-board link (`#frame=<id>`, `#view=<id>`, or `#back`).
 * @param {unknown} link
 * @returns {boolean}
 */
export function isValidLink(link) {
  if (typeof link === "string") return LINK_RE.test(link);
  if (isPlainObject(link)) {
    for (const k of Object.getOwnPropertyNames(link)) {
      if (FORBIDDEN_KEYS.has(k) || (k !== "href" && k !== "label")) return false;
    }
    if (typeof link.href !== "string" || !LINK_RE.test(link.href)) return false;
    if (link.label !== undefined && typeof link.label !== "string") return false;
    return true;
  }
  return false;
}

/**
 * Validate an image/avatar source URI (`data:image/(png|jpeg|webp|gif);base64,...` or host-authorized `blob:`).
 * @param {unknown} src
 * @param {ValidationOptions} [options]
 * @returns {boolean}
 */
export function isValidImageSrc(src, options = {}) {
  if (typeof src !== "string" || src.length === 0) return false;
  if (DATA_IMAGE_RE.test(src)) return true;
  const match = BLOB_URI_RE.exec(src);
  if (!match) return false;
  const origin = match[1];
  if (options.allowedBlobOrigins !== undefined) {
    const allowed = options.allowedBlobOrigins instanceof Set
      ? options.allowedBlobOrigins
      : new Set(options.allowedBlobOrigins);
    return allowed.has(origin);
  }
  // Default policy when no explicit host allowlist is passed:
  // allow HTTPS blob origins and localhost HTTP blob origins.
  if (origin.startsWith("https://")) return true;
  if (/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/.test(origin)) return true;
  return false;
}

/**
 * Validate a geometric-only SVG path `d` attribute.
 * @param {unknown} path
 * @returns {boolean}
 */
export function isValidSvgPath(path) {
  if (typeof path !== "string") return false;
  const trimmed = path.trim();
  if (trimmed.length === 0 || trimmed.length > 8192) return false;
  return SVG_PATH_RE.test(trimmed);
}

/**
 * Validate a token value string (color, shadow, length, fill, font-family, or numeric).
 * @param {unknown} val
 * @returns {boolean}
 */
function isValidTokenValue(val) {
  if (typeof val !== "string") return false;
  const s = val.trim();
  if (!s || hasUnsafeCssToken(s)) return false;
  return (
    isValidCssShadow(val) ||
    isValidCssColor(s) ||
    isValidCssLength(s) ||
    isValidCssFill(s) ||
    /^-?\d+(?:\.\d+)?$/.test(s) ||
    FONT_FAMILY_RE.test(s)
  );
}

// ---------------------------------------------------------------------------
// Recursive prototype-pollution & event-handler scanner
// ---------------------------------------------------------------------------

/** @param {string} key */
function isForbiddenKey(key) {
  const c = key.charCodeAt(0) | 32;   // lower case: only the names that start with these letters need a closer look
  return ((c === 111 || c === 99 || c === 112) && (/^on[a-z]/i.test(key) || FORBIDDEN_KEYS.has(key))) || key === "__proto__";
}

/**
 * Would `scanForbiddenKeys` report anything? Nearly always not, and finding that out needs no paths.
 * @param {unknown} value
 * @returns {boolean}
 */
function hasForbiddenKeys(value) {
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(hasForbiddenKeys);
  if (!isPlainObject(value)) return true;
  for (const key of Object.getOwnPropertyNames(value)) {
    if (isForbiddenKey(key) || hasForbiddenKeys(value[key])) return true;
  }
  return false;
}

/**
 * Scan any value tree for prototype-polluting keys or `on*` event handler keys.
 * @param {unknown} value
 * @param {string} path
 * @param {string[]} errors
 */
export function scanForbiddenKeys(value, path, errors) {
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      scanForbiddenKeys(value[i], path + "[" + i + "]", errors);
    }
    return;
  }
  if (!isPlainObject(value)) {
    errors.push(path + ": expected plain object");
    return;
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      errors.push(path + ": forbidden prototype-polluting key " + JSON.stringify(key));
      continue;
    }
    if (/^on[a-z]/i.test(key)) {
      errors.push(path + ": forbidden event handler key " + JSON.stringify(key));
      continue;
    }
    scanForbiddenKeys(/** @type {any} */ (value)[key], path + "." + key, errors);
  }
}

// ---------------------------------------------------------------------------
// Layout, Style, Props, Provenance & Node Validation
// ---------------------------------------------------------------------------

/**
 * @param {unknown} val
 * @param {string} path
 * @param {string[]} errors
 */
function validateSizeSpec(val, path, errors) {
  if (val === "hug" || val === "fill") return;
  if (isValidCssLength(val)) return;
  if (isPlainObject(val)) {
    for (const k of Object.getOwnPropertyNames(val)) {
      if (k !== "mode" && k !== "value") {
        errors.push(path + ": unknown sizing key " + k);
        return;
      }
    }
    if (val.mode === "hug" || val.mode === "fill") {
      if (val.value !== undefined) errors.push(path + ": unexpected value for mode " + val.mode);
      return;
    }
    if (val.mode === "fixed" && isValidCssLength(val.value)) return;
  }
  errors.push(path + ": invalid sizing value");
}

/**
 * @param {unknown} layout
 * @param {string} path
 * @param {string[]} errors
 */
function validateLayout(layout, path, errors) {
  if (!isPlainObject(layout)) {
    errors.push(path + ": layout must be an object");
    return;
  }
  for (const k of Object.getOwnPropertyNames(layout)) {
    if (!ALLOWED_LAYOUT_KEYS.has(k)) {
      errors.push(path + "." + k + ": disallowed layout property");
      continue;
    }
    const v = layout[k];
    if (v === undefined) continue;
    switch (k) {
      case "display":
        if (typeof v !== "string" || !ALLOWED_DISPLAY.has(v)) errors.push(path + ".display: invalid value");
        break;
      case "direction":
        if (typeof v !== "string" || !ALLOWED_DIRECTION.has(v)) errors.push(path + ".direction: invalid value");
        break;
      case "wrap":
        if (typeof v !== "boolean" && (typeof v !== "string" || !ALLOWED_WRAP.has(v))) {
          errors.push(path + ".wrap: invalid value");
        }
        break;
      case "gap":
      case "rowGap":
      case "columnGap":
      case "minWidth":
      case "maxWidth":
      case "minHeight":
      case "maxHeight":
        if (!isValidCssLength(v)) errors.push(path + "." + k + ": invalid CSS length");
        break;
      case "top":
      case "right":
      case "bottom":
      case "left":
        if (!isValidCssLength(v, { allowAuto: true })) errors.push(path + "." + k + ": invalid CSS offset");
        break;
      case "columns":
      case "rows":
        if (!isValidGridTrack(v)) errors.push(path + "." + k + ": invalid grid track template");
        break;
      case "colSpan":
        if (v !== "full" && (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 24)) {
          errors.push(path + ".colSpan: must be integer 1..24 or 'full'");
        }
        break;
      case "rowSpan":
        if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 24) {
          errors.push(path + ".rowSpan: must be integer 1..24");
        }
        break;
      case "flexGrow":
      case "flexShrink":
        if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 24) {
          errors.push(path + "." + k + ": must be finite number 0..24");
        }
        break;
      case "aspectRatio":
        if (typeof v === "number") {
          if (!Number.isFinite(v) || v <= 0) errors.push(path + ".aspectRatio: must be positive finite number");
        } else if (typeof v !== "string" || !ASPECT_RATIO_RE.test(v.trim())) {
          errors.push(path + ".aspectRatio: must be positive number or 'W / H'");
        }
        break;
      case "justifySelf":
        if (typeof v !== "string" || !ALLOWED_ALIGN_SELF.has(v)) errors.push(path + ".justifySelf: invalid value");
        break;
      case "padding":
        if (isValidCssLength(v)) break;
        if (isPlainObject(v)) {
          for (const pk of Object.getOwnPropertyNames(v)) {
            if (!ALLOWED_PADDING_KEYS.has(pk)) {
              errors.push(path + ".padding." + pk + ": disallowed padding side");
            } else if (v[pk] !== undefined && !isValidCssLength(v[pk])) {
              errors.push(path + ".padding." + pk + ": invalid CSS length");
            }
          }
        } else {
          errors.push(path + ".padding: invalid padding");
        }
        break;
      case "align":
        if (typeof v !== "string" || !ALLOWED_ALIGN.has(v)) errors.push(path + ".align: invalid value");
        break;
      case "justify":
        if (typeof v !== "string" || !ALLOWED_JUSTIFY.has(v)) errors.push(path + ".justify: invalid value");
        break;
      case "alignSelf":
        if (typeof v !== "string" || !ALLOWED_ALIGN_SELF.has(v)) errors.push(path + ".alignSelf: invalid value");
        break;
      case "width":
      case "height":
        validateSizeSpec(v, path + "." + k, errors);
        break;
      case "position":
        if (typeof v !== "string" || !ALLOWED_POSITION.has(v)) errors.push(path + ".position: invalid value");
        break;
      case "zIndex":
        if (typeof v !== "number" || !Number.isInteger(v)) errors.push(path + ".zIndex: must be an integer");
        break;
      case "overflow":
        if (typeof v !== "string" || !ALLOWED_OVERFLOW.has(v)) errors.push(path + ".overflow: invalid value");
        break;
    }
  }
}

/**
 * @param {unknown} side
 * @param {string} path
 * @param {string[]} errors
 */
function validateBorderSide(side, path, errors) {
  if (!isPlainObject(side)) {
    errors.push(path + ": border side must be an object");
    return;
  }
  for (const k of Object.getOwnPropertyNames(side)) {
    if (!ALLOWED_BORDER_SIDE_KEYS.has(k)) {
      errors.push(path + "." + k + ": disallowed border property");
    }
  }
  if (!isValidCssLength(side.width)) {
    errors.push(path + ".width: invalid border width");
  }
  if (side.style !== undefined && (typeof side.style !== "string" || !ALLOWED_BORDER_STYLES.has(side.style))) {
    errors.push(path + ".style: invalid border style");
  }
  if (!isValidCssColor(side.color)) {
    errors.push(path + ".color: invalid border color");
  }
}

/**
 * @param {unknown} style
 * @param {string} path
 * @param {string[]} errors
 * @param {ValidationOptions} [options]
 */
function validateStyle(style, path, errors, options = {}) {
  if (!isPlainObject(style)) {
    errors.push(path + ": style must be an object");
    return;
  }
  for (const k of Object.getOwnPropertyNames(style)) {
    if (!ALLOWED_STYLE_KEYS.has(k)) {
      errors.push(path + "." + k + ": disallowed CSS/style property");
      continue;
    }
    const v = style[k];
    if (v === undefined) continue;
    switch (k) {
      case "fill":
      case "background":
        if (!isValidCssFill(v)) errors.push(path + "." + k + ": invalid fill/background value");
        break;
      case "backgroundImage":
        if (!isValidImageSrc(v, options)) errors.push(path + ".backgroundImage: disallowed or invalid image URI");
        break;
      case "backgroundSize":
        if (typeof v !== "string" || (!ALLOWED_BG_SIZE.has(v.trim()) && !v.trim().split(/\s+/).every(p => p === "auto" || CSS_LENGTH_RE.test(p)))) {
          errors.push(path + ".backgroundSize: invalid backgroundSize");
        }
        break;
      case "backgroundPosition":
        if (typeof v !== "string" || !ALLOWED_BG_POS_RE.test(v.trim())) {
          errors.push(path + ".backgroundPosition: invalid backgroundPosition");
        }
        break;
      case "color":
        if (!isValidCssColor(v)) errors.push(path + ".color: invalid CSS color");
        break;
      case "outline":
        if (!isPlainObject(v)) {
          errors.push(path + ".outline: must be an object");
        } else {
          for (const ok of Object.getOwnPropertyNames(v)) {
            if (!ALLOWED_OUTLINE_KEYS.has(ok)) errors.push(path + ".outline." + ok + ": disallowed outline property");
          }
          if (!isValidCssLength(v.width)) errors.push(path + ".outline.width: invalid outline width");
          if (v.style !== undefined && (typeof v.style !== "string" || !ALLOWED_BORDER_STYLES.has(v.style))) {
            errors.push(path + ".outline.style: invalid outline style");
          }
          if (!isValidCssColor(v.color)) errors.push(path + ".outline.color: invalid outline color");
          if (v.offset !== undefined && !isValidCssLength(v.offset)) errors.push(path + ".outline.offset: invalid outline offset");
        }
        break;
      case "backdropBlur":
        if (typeof v === "number") {
          if (!Number.isFinite(v) || v < 0 || v > 200) errors.push(path + ".backdropBlur: must be 0..200");
        } else if (!isValidCssLength(v)) {
          errors.push(path + ".backdropBlur: invalid CSS length");
        }
        break;
      case "backdropSaturate":
        if (typeof v === "number") {
          if (!Number.isFinite(v) || v < 0 || v > 10) errors.push(path + ".backdropSaturate: must be 0..10");
        } else if (typeof v !== "string" || !/^\d+(?:\.\d+)?%$/.test(v.trim())) {
          errors.push(path + ".backdropSaturate: must be number 0..10 or percentage");
        }
        break;
      case "filter":
        if (!isPlainObject(v)) {
          errors.push(path + ".filter: must be an object");
        } else {
          for (const fk of Object.getOwnPropertyNames(v)) {
            if (!ALLOWED_FILTER_KEYS.has(fk)) {
              errors.push(path + ".filter." + fk + ": disallowed filter key");
            } else if (v[fk] !== undefined && (typeof v[fk] !== "number" || !Number.isFinite(v[fk]) || v[fk] < 0)) {
              errors.push(path + ".filter." + fk + ": must be non-negative finite number");
            }
          }
        }
        break;
      case "mixBlendMode":
        if (typeof v !== "string" || !ALLOWED_MIX_BLEND_MODES.has(v)) {
          errors.push(path + ".mixBlendMode: invalid blend mode");
        }
        break;
      case "transform":
        if (!isPlainObject(v)) {
          errors.push(path + ".transform: must be an object");
        } else {
          for (const tk of Object.getOwnPropertyNames(v)) {
            if (!ALLOWED_TRANSFORM_KEYS.has(tk)) {
              errors.push(path + ".transform." + tk + ": disallowed transform key");
            } else if (v[tk] !== undefined) {
              if ((tk === "rotate" || tk === "scale") && (typeof v[tk] !== "number" || !Number.isFinite(v[tk]))) {
                errors.push(path + ".transform." + tk + ": must be finite number");
              } else if ((tk === "translateX" || tk === "translateY") && !isValidCssLength(v[tk])) {
                errors.push(path + ".transform." + tk + ": invalid CSS length");
              }
            }
          }
        }
        break;
      case "border":
        if (!isPlainObject(v)) {
          errors.push(path + ".border: must be an object");
        } else {
          const keys = Object.getOwnPropertyNames(v);
          const hasSideKeys = keys.some(bk => ALLOWED_BORDER_MAP_KEYS.has(bk));
          if (hasSideKeys) {
            for (const bk of keys) {
              if (!ALLOWED_BORDER_MAP_KEYS.has(bk)) {
                errors.push(path + ".border." + bk + ": disallowed border side");
              } else if (v[bk] !== undefined) {
                validateBorderSide(v[bk], path + ".border." + bk, errors);
              }
            }
          } else {
            validateBorderSide(v, path + ".border", errors);
          }
        }
        break;
      case "radius":
        if (isValidCssLength(v)) break;
        if (isPlainObject(v)) {
          for (const rk of Object.getOwnPropertyNames(v)) {
            if (!ALLOWED_RADIUS_KEYS.has(rk)) {
              errors.push(path + ".radius." + rk + ": disallowed corner radius");
            } else if (v[rk] !== undefined && !isValidCssLength(v[rk])) {
              errors.push(path + ".radius." + rk + ": invalid corner radius length");
            }
          }
        } else {
          errors.push(path + ".radius: invalid border radius");
        }
        break;
      case "shadows":
        if (!Array.isArray(v)) {
          errors.push(path + ".shadows: must be an array");
        } else {
          for (let i = 0; i < v.length; i++) {
            const sh = v[i];
            const sp = path + ".shadows[" + i + "]";
            if (!isPlainObject(sh)) {
              errors.push(sp + ": shadow must be an object");
              continue;
            }
            for (const sk of Object.getOwnPropertyNames(sh)) {
              if (!ALLOWED_SHADOW_KEYS.has(sk)) errors.push(sp + "." + sk + ": disallowed shadow key");
            }
            if (sh.type !== undefined && sh.type !== "drop" && sh.type !== "inner") {
              errors.push(sp + ".type: must be 'drop' or 'inner'");
            }
            if (sh.inset !== undefined && typeof sh.inset !== "boolean") {
              errors.push(sp + ".inset: must be boolean");
            }
            if (typeof sh.x !== "number" || !Number.isFinite(sh.x)) errors.push(sp + ".x: must be finite number");
            if (typeof sh.y !== "number" || !Number.isFinite(sh.y)) errors.push(sp + ".y: must be finite number");
            if (sh.blur !== undefined && (typeof sh.blur !== "number" || !Number.isFinite(sh.blur) || sh.blur < 0)) {
              errors.push(sp + ".blur: must be non-negative finite number");
            }
            if (sh.spread !== undefined && (typeof sh.spread !== "number" || !Number.isFinite(sh.spread))) {
              errors.push(sp + ".spread: must be finite number");
            }
            if (!isValidCssColor(sh.color)) errors.push(sp + ".color: invalid CSS color");
          }
        }
        break;
      case "opacity":
        if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1) {
          errors.push(path + ".opacity: must be a number between 0 and 1");
        }
        break;
      case "typography":
        if (!isPlainObject(v)) {
          errors.push(path + ".typography: must be an object");
        } else {
          for (const tk of Object.getOwnPropertyNames(v)) {
            if (!ALLOWED_TYPOGRAPHY_KEYS.has(tk)) {
              errors.push(path + ".typography." + tk + ": disallowed typography property");
              continue;
            }
            const tv = v[tk];
            if (tv === undefined) continue;
            switch (tk) {
              case "fontFamily":
                if (typeof tv !== "string" || !tv.trim() || hasUnsafeCssToken(tv) || !FONT_FAMILY_RE.test(tv)) {
                  errors.push(path + ".typography.fontFamily: invalid font family");
                }
                break;
              case "weight":
                if (typeof tv === "number") {
                  if (!Number.isInteger(tv) || tv < 100 || tv > 900) errors.push(path + ".typography.weight: invalid weight");
                } else if (typeof tv === "string") {
                  if (!ALLOWED_FONT_WEIGHT_STR.has(tv) && !isValidCssVar(tv, fb => ALLOWED_FONT_WEIGHT_STR.has(fb))) {
                    errors.push(path + ".typography.weight: invalid weight");
                  }
                } else {
                  errors.push(path + ".typography.weight: invalid weight");
                }
                break;
              case "size":
                if (!isValidCssLength(tv)) errors.push(path + ".typography.size: invalid font size");
                break;
              case "lineHeight":
                if (typeof tv === "number") {
                  if (!Number.isFinite(tv) || tv <= 0) errors.push(path + ".typography.lineHeight: invalid lineHeight");
                } else if (tv !== "normal" && !isValidCssLength(tv)) {
                  errors.push(path + ".typography.lineHeight: invalid lineHeight");
                }
                break;
              case "letterSpacing":
                if (tv !== "normal" && !isValidCssLength(tv)) {
                  errors.push(path + ".typography.letterSpacing: invalid letterSpacing");
                }
                break;
              case "align":
                if (typeof tv !== "string" || !ALLOWED_TEXT_ALIGN.has(tv)) {
                  errors.push(path + ".typography.align: invalid text align");
                }
                break;
              case "ellipsis":
                if (typeof tv !== "boolean") errors.push(path + ".typography.ellipsis: must be boolean");
                break;
              case "transform":
                if (typeof tv !== "string" || !ALLOWED_TEXT_TRANSFORM.has(tv)) {
                  errors.push(path + ".typography.transform: invalid text transform");
                }
                break;
              case "decoration":
                if (typeof tv !== "string" || !ALLOWED_TEXT_DECORATION.has(tv)) {
                  errors.push(path + ".typography.decoration: invalid text decoration");
                }
                break;
              case "fontStyle":
                if (typeof tv !== "string" || !ALLOWED_FONT_STYLES.has(tv)) {
                  errors.push(path + ".typography.fontStyle: invalid fontStyle");
                }
                break;
              case "tabularNums":
                if (typeof tv !== "boolean") errors.push(path + ".typography.tabularNums: must be boolean");
                break;
              case "whiteSpace":
                if (typeof tv !== "string" || !ALLOWED_WHITE_SPACE.has(tv)) {
                  errors.push(path + ".typography.whiteSpace: invalid whiteSpace");
                }
                break;
              case "wordBreak":
                if (typeof tv !== "string" || !ALLOWED_WORD_BREAK.has(tv)) {
                  errors.push(path + ".typography.wordBreak: invalid wordBreak");
                }
                break;
              case "textShadow":
                if (typeof tv === "string") {
                  if (!isValidCssShadow(tv)) errors.push(path + ".typography.textShadow: invalid CSS textShadow");
                } else if (isPlainObject(tv)) {
                  for (const sk of Object.getOwnPropertyNames(tv)) {
                    if (sk !== "x" && sk !== "y" && sk !== "blur" && sk !== "color") {
                      errors.push(path + ".typography.textShadow." + sk + ": disallowed textShadow key");
                    }
                  }
                  if (typeof tv.x !== "number" || !Number.isFinite(tv.x)) errors.push(path + ".typography.textShadow.x: must be finite number");
                  if (typeof tv.y !== "number" || !Number.isFinite(tv.y)) errors.push(path + ".typography.textShadow.y: must be finite number");
                  if (tv.blur !== undefined && (typeof tv.blur !== "number" || !Number.isFinite(tv.blur) || tv.blur < 0)) {
                    errors.push(path + ".typography.textShadow.blur: must be non-negative finite number");
                  }
                  if (!isValidCssColor(tv.color)) errors.push(path + ".typography.textShadow.color: invalid CSS color");
                } else {
                  errors.push(path + ".typography.textShadow: must be shadow string or object");
                }
                break;
            }
          }
        }
        break;
    }
  }
}

/**
 * Validate node-type-specific props.
 * @param {string} nodeType
 * @param {unknown} props
 * @param {string} path
 * @param {string[]} errors
 * @param {ValidationOptions} options
 */
export function validateProps(nodeType, props, path, errors, options) {
  if (!isPlainObject(props)) {
    errors.push(path + ": props must be an object");
    return;
  }
  const allowed = ALLOWED_PROPS_BY_TYPE[/** @type {keyof typeof ALLOWED_PROPS_BY_TYPE} */ (nodeType)];
  if (!allowed) return;
  for (const k of Object.getOwnPropertyNames(props)) {
    if (!allowed.has(k)) {
      errors.push(path + "." + k + ": disallowed prop for type " + nodeType);
      continue;
    }
    const v = props[k];
    if (k === "name" && !isIconName(v)) errors.push(path + ".name: invalid icon name");
    if (v === undefined) continue;
    if (k === "tag") {
      if (nodeType === "text") {
        if (typeof v !== "string" || !ALLOWED_TEXT_TAG_SET.has(v)) {
          errors.push(path + ".tag: disallowed text tag " + JSON.stringify(v));
        }
      } else {
        if (typeof v !== "string" || !ALLOWED_CONTAINER_TAG_SET.has(v)) {
          errors.push(path + ".tag: disallowed container tag " + JSON.stringify(v));
        }
      }
    } else if (k === "src") {
      if (!isValidImageSrc(v, options)) {
        errors.push(path + ".src: disallowed or invalid image URI");
      }
    } else if (k === "objectFit") {
      if (typeof v !== "string" || !ALLOWED_OBJECT_FIT.has(v)) {
        errors.push(path + ".objectFit: invalid objectFit");
      }
    } else if (k === "inputType") {
      if (typeof v !== "string" || !ALLOWED_INPUT_TYPE_SET.has(v)) {
        errors.push(path + ".inputType: disallowed inputType");
      }
    } else if (k === "path") {
      if (!isValidSvgPath(v)) {
        errors.push(path + ".path: invalid or non-geometric SVG path");
      }
    } else if (k === "paths") {
      const validEntry = (/** @type {unknown} */ p) => {
        if (isValidSvgPath(p)) return true;
        if (!isPlainObject(p)) return false;
        for (const pk of Object.getOwnPropertyNames(p)) {
          if (!ALLOWED_ICON_PATH_OBJ_KEYS.has(pk)) return false;
        }
        if (!isValidSvgPath(p.d)) return false;
        if (p.fill !== undefined && p.fill !== "none" && !isValidCssColor(p.fill)) return false;
        if (p.stroke !== undefined && p.stroke !== "none" && !isValidCssColor(p.stroke)) return false;
        if (p.strokeWidth !== undefined && (typeof p.strokeWidth !== "number" || !Number.isFinite(p.strokeWidth) || p.strokeWidth < 0)) return false;
        if (p.opacity !== undefined && (typeof p.opacity !== "number" || !Number.isFinite(p.opacity) || p.opacity < 0 || p.opacity > 1)) return false;
        return true;
      };
      if (!Array.isArray(v) || v.length === 0 || !v.every(validEntry)) {
        errors.push(path + ".paths: invalid or non-geometric SVG paths");
      }
    } else if (k === "viewBox") {
      if (typeof v !== "string" || !SVG_VIEWBOX_RE.test(v.trim())) {
        errors.push(path + ".viewBox: invalid SVG viewBox");
      }
    } else if (k === "size" || k === "strokeWidth") {
      if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
        errors.push(path + "." + k + ": must be a positive finite number");
      }
    } else if (k === "fill" || k === "stroke") {
      if (v !== "none" && !isValidCssColor(v)) {
        errors.push(path + "." + k + ": invalid SVG color");
      }
    } else if (k === "orientation") {
      if (v !== "horizontal" && v !== "vertical") {
        errors.push(path + ".orientation: must be 'horizontal' or 'vertical'");
      }
    } else if (k === "disabled" || k === "striped" || k === "checked") {
      if (typeof v !== "boolean") errors.push(path + "." + k + ": must be boolean");
    } else if (k === "value" && (nodeType === "progress" || nodeType === "slider")) {
      if (typeof v !== "number" || !Number.isFinite(v)) errors.push(path + ".value: must be a finite number");
    } else if (k === "min" || k === "max" || k === "height" || k === "width" || k === "radius" || k === "trackHeight" || k === "thumbSize") {
      if (typeof v !== "number" || !Number.isFinite(v) || (k !== "min" && v < 0)) {
        errors.push(path + "." + k + ": must be a valid finite number");
      }
    } else if (k === "trackColor" || k === "barColor" || k === "fillColor" || k === "thumbColor" || k === "thumbBorder" || k === "activeColor" || k === "inactiveColor" || k === "chevronColor") {
      if (!isValidCssColor(v)) errors.push(path + "." + k + ": invalid CSS color");
    } else if (k === "options") {
      if (!Array.isArray(v) || !v.every(o => typeof o === "string")) {
        errors.push(path + ".options: must be string[]");
      }
    } else if (k === "columns") {
      if (!Array.isArray(v) || !v.every(c => typeof c === "string")) {
        errors.push(path + ".columns: must be string[]");
      }
    } else if (k === "rows") {
      if (!Array.isArray(v) || !v.every(r => Array.isArray(r) && r.every(c => typeof c === "string"))) {
        errors.push(path + ".rows: must be string[][]");
      }
    } else if (typeof v !== "string") {
      errors.push(path + "." + k + ": must be a string");
    }
  }
}

/**
 * Validate an override record (used in component variants and instance overrides).
 * @param {unknown} ov
 * @param {string} path
 * @param {string[]} errors
 * @param {ValidationOptions} options
 */
function validateOverride(ov, path, errors, options) {
  if (!isPlainObject(ov)) {
    errors.push(path + ": override must be an object");
    return;
  }
  for (const k of Object.getOwnPropertyNames(ov)) {
    if (!ALLOWED_OVERRIDE_KEYS.has(k)) {
      errors.push(path + "." + k + ": disallowed override property");
      continue;
    }
    const v = ov[k];
    if (v === undefined) continue;
    if (k === "text" && typeof v !== "string") errors.push(path + ".text: must be string");
    else if (k === "visible" && typeof v !== "boolean") errors.push(path + ".visible: must be boolean");
    else if (k === "style") validateStyle(v, path + ".style", errors, options);
    else if (k === "layout") validateLayout(v, path + ".layout", errors);
    else if (k === "link" && !isValidLink(v)) errors.push(path + ".link: invalid link");
    else if (k === "props") {
      if (!isPlainObject(v)) {
        errors.push(path + ".props: must be an object");
      } else {
        // Validate any security-sensitive prop fields in overrides even before target node type binding
        if (v.tag !== undefined && (typeof v.tag !== "string" || (!ALLOWED_TEXT_TAG_SET.has(v.tag) && !ALLOWED_CONTAINER_TAG_SET.has(v.tag)))) {
          errors.push(path + ".props.tag: disallowed tag");
        }
        if (v.src !== undefined && !isValidImageSrc(v.src, options)) {
          errors.push(path + ".props.src: disallowed image URI");
        }
        if (Object.hasOwn(v, "name") && !isIconName(v.name)) errors.push(path + ".props.name: invalid icon name");
        if (v.path !== undefined && !isValidSvgPath(v.path)) {
          errors.push(path + ".props.path: invalid SVG path");
        }
        if (v.paths !== undefined && (!Array.isArray(v.paths) || !v.paths.every(p => isValidSvgPath(p)))) {
          errors.push(path + ".props.paths: invalid SVG paths");
        }
      }
    }
  }
}

/**
 * Validate provenance metadata on a node.
 * @param {unknown} prov
 * @param {string} path
 * @param {string[]} errors
 */
function validateProvenance(prov, path, errors) {
  if (!isPlainObject(prov)) {
    errors.push(path + ": provenance must be an object");
    return;
  }
  for (const k of Object.getOwnPropertyNames(prov)) {
    if (!ALLOWED_PROVENANCE_KEYS.has(k)) {
      errors.push(path + "." + k + ": disallowed provenance key");
      continue;
    }
    const v = prov[k];
    if (v === undefined) continue;
    if (k === "lastEditedBy" && typeof v !== "string") errors.push(path + ".lastEditedBy: must be string");
    if (k === "lockedByUser" && typeof v !== "boolean") errors.push(path + ".lockedByUser: must be boolean");
    if (k === "humanEditedProps") {
      if (!Array.isArray(v) || !v.every(p => typeof p === "string" && p.length > 0)) {
        errors.push(path + ".humanEditedProps: must be non-empty string[]");
      }
    }
    if (k === "lamport" && (typeof v !== "number" || !Number.isInteger(v) || v < 0)) {
      errors.push(path + ".lamport: must be non-negative integer");
    }
    if (k === "peer" && typeof v !== "string") errors.push(path + ".peer: must be string");
  }
}

/**
 * Validate one node of a node map: everything but its place in the tree as a whole (cycles and depth).
 * @param {string} key
 * @param {Record<string, any>} nodes
 * @param {string} rootId
 * @param {string} scopePath
 * @param {Record<string, any>} components
 * @param {string[]} errors
 * @param {ValidationOptions} options
 */
export function validateNode(key, nodes, rootId, scopePath, components, errors, options) {
  const node = nodes[key];
  const npath = scopePath + "." + key;
  if (!SAFE_ID_RE.test(key)) {
    errors.push(npath + ": invalid node ID");
  }
  if (!isPlainObject(node)) {
    errors.push(npath + ": node must be an object");
    return;
  }
  for (const nk of Object.getOwnPropertyNames(node)) {
    if (!ALLOWED_NODE_KEYS.has(nk)) {
      errors.push(npath + "." + nk + ": disallowed node property");
    }
  }
  if (node.id !== key) {
    errors.push(npath + ": node.id must match its map key");
  }
  if (typeof node.type !== "string" || !NODE_TYPE_SET.has(node.type)) {
    errors.push(npath + ".type: unsupported node type " + JSON.stringify(node.type));
  }
  if (key === rootId) {
    if (node.parentId !== null) {
      errors.push(npath + ".parentId: root node must have parentId === null");
    }
  } else {
    if (typeof node.parentId !== "string" || !Object.prototype.hasOwnProperty.call(nodes, node.parentId)) {
      errors.push(npath + ".parentId: must reference an existing parent node");
    } else {
      const parent = nodes[node.parentId];
      if (isPlainObject(parent) && parent.type === "instance") {
        errors.push(npath + ".parentId: instance nodes cannot have direct children");
      } else if (isPlainObject(parent) && typeof parent.type === "string" && NODE_TYPE_SET.has(parent.type) && !isContainerNodeType(parent.type)) {
        errors.push(npath + ".parentId: parent type " + parent.type + " cannot contain children");
      }
    }
  }
  if (!isValidOrderKey(node.orderKey)) {
    errors.push(npath + ".orderKey: invalid fractional orderKey " + JSON.stringify(node.orderKey));
  }
  if (node.name !== undefined && typeof node.name !== "string") errors.push(npath + ".name: must be string");
  if (node.slot !== undefined && (typeof node.slot !== "string" || !SAFE_ID_RE.test(node.slot))) {
    errors.push(npath + ".slot: invalid slot identifier");
  }
  if (Object.hasOwn(node, "isDeleted") && (key === rootId || typeof node.isDeleted !== "boolean"))
    errors.push(npath + ".isDeleted: only a boolean on non-root nodes is allowed");
  if (node.visible !== undefined && typeof node.visible !== "boolean") errors.push(npath + ".visible: must be boolean");
  if (node.text !== undefined && typeof node.text !== "string") errors.push(npath + ".text: must be string");
  if (node.layout !== undefined) validateLayout(node.layout, npath + ".layout", errors);
  if (node.style !== undefined) validateStyle(node.style, npath + ".style", errors, options);
  if (node.props !== undefined && typeof node.type === "string" && NODE_TYPE_SET.has(node.type)) {
    validateProps(node.type, node.props, npath + ".props", errors, options);
  }
  if (node.link !== undefined && !isValidLink(node.link)) {
    errors.push(npath + ".link: disallowed link target");
  }
  if (node.provenance !== undefined) validateProvenance(node.provenance, npath + ".provenance", errors);
  if (node.commentAnchors !== undefined) {
    if (!Array.isArray(node.commentAnchors) || !node.commentAnchors.every(c => typeof c === "string" && c.length > 0)) {
      errors.push(npath + ".commentAnchors: must be non-empty string[]");
    }
  }

  if (node.type === "instance") {
    if (typeof node.componentId !== "string" || !Object.prototype.hasOwnProperty.call(components, node.componentId)) {
      errors.push(npath + ".componentId: missing component reference " + JSON.stringify(node.componentId));
    } else {
      const comp = components[node.componentId];
      if (node.variant !== undefined) {
        if (typeof node.variant !== "string") {
          errors.push(npath + ".variant: must be string");
        } else if (!isPlainObject(comp?.variants) || !Object.prototype.hasOwnProperty.call(comp.variants, node.variant)) {
          errors.push(npath + ".variant: unknown variant " + JSON.stringify(node.variant) + " for component " + node.componentId);
        }
      }
    }
    if (node.overrides !== undefined) {
      if (!isPlainObject(node.overrides)) {
        errors.push(npath + ".overrides: must be an object");
      } else {
        for (const targetKey of Object.getOwnPropertyNames(node.overrides)) {
          validateOverride(node.overrides[targetKey], npath + ".overrides." + targetKey, errors, options);
        }
      }
    }
  }
}

/**
 * Validate a node map (used for both document.nodes and component.nodes).
 * @param {Record<string, any>} nodes
 * @param {string} rootId
 * @param {string} scopePath
 * @param {Record<string, any>} components
 * @param {string[]} errors
 * @param {ValidationOptions} options
 */
function validateNodeMap(nodes, rootId, scopePath, components, errors, options) {
  if (!isPlainObject(nodes)) {
    errors.push(scopePath + ": nodes must be an object");
    return;
  }
  const nodeKeys = Object.getOwnPropertyNames(nodes);
  if (typeof rootId !== "string" || !Object.prototype.hasOwnProperty.call(nodes, rootId)) {
    errors.push(scopePath + ": rootId " + JSON.stringify(rootId) + " missing from nodes");
    return;
  }

  for (const key of nodeKeys) validateNode(key, nodes, rootId, scopePath, components, errors, options);

  // Cycle detection, root membership, and depth <= MAX_TREE_DEPTH
  /** @type {Map<string, number>} depth of every node known to hang from the root */
  const depths = new Map([[rootId, 0]]);
  /**
   * Depth of a node, or Infinity when its parents don't lead to the root within `left` steps.
   * @param {string} key
   * @param {number} left
   * @returns {number}
   */
  const depthOf = (key, left) => {
    const known = depths.get(key);
    if (known !== undefined) return known;
    const parentId = nodes[key]?.parentId;
    if (left === 0 || typeof parentId !== "string" || !Object.hasOwn(nodes, parentId)) return Infinity;
    const depth = depthOf(parentId, left - 1) + 1;
    if (depth <= MAX_TREE_DEPTH) depths.set(key, depth);
    return depth;
  };
  for (const key of nodeKeys) {
    if (depthOf(key, MAX_TREE_DEPTH) <= MAX_TREE_DEPTH) continue;
    // Walk it again, alone, to name what is wrong.
    let curr = key;
    const seen = new Set();
    let depth = 0;
    while (curr !== rootId) {
      if (seen.has(curr)) {
        errors.push(scopePath + "." + key + ": cycle detected in parentId chain");
        break;
      }
      seen.add(curr);
      const node = nodes[curr];
      if (!isPlainObject(node) || typeof node.parentId !== "string" || !Object.prototype.hasOwnProperty.call(nodes, node.parentId)) {
        break;
      }
      curr = node.parentId;
      depth++;
      if (depth > MAX_TREE_DEPTH) {
        errors.push(scopePath + "." + key + ": tree depth exceeds maximum of " + MAX_TREE_DEPTH);
        break;
      }
    }
  }
}

/**
 * Detect recursive component reference cycles (e.g. A -> A or A -> B -> A).
 * @param {Record<string, any>} components
 * @param {string[]} errors
 */
function validateComponentAcyclicity(components, errors) {
  /** @type {Map<string, Set<string>>} */
  const deps = new Map();
  for (const compId of Object.getOwnPropertyNames(components)) {
    const comp = components[compId];
    const set = new Set();
    if (isPlainObject(comp) && isPlainObject(comp.nodes)) {
      for (const nId of Object.getOwnPropertyNames(comp.nodes)) {
        const node = comp.nodes[nId];
        if (isPlainObject(node) && node.type === "instance" && typeof node.componentId === "string") {
          set.add(node.componentId);
        }
      }
    }
    deps.set(compId, set);
  }

  const state = new Map(); // 0 = unvisited, 1 = visiting, 2 = done
  /**
   * @param {string} cid
   * @param {string[]} stack
   */
  function dfs(cid, stack) {
    state.set(cid, 1);
    const nexts = deps.get(cid);
    if (nexts) {
      for (const next of nexts) {
        if (!deps.has(next)) continue;
        if (state.get(next) === 1) {
          errors.push("components." + cid + ": recursive component reference cycle (" + [...stack, next].join(" -> ") + ")");
        } else if (!state.has(next)) {
          dfs(next, [...stack, next]);
        }
      }
    }
    state.set(cid, 2);
  }

  for (const compId of Object.getOwnPropertyNames(components)) {
    if (!state.has(compId)) dfs(compId, [compId]);
  }
}

/**
 * Validate a UI-AST document (schema, nodes, components, variants, overrides, security allowlists,
 * cycles, recursion, and depth <= 32). Pure and non-mutating.
 * @param {unknown} doc
 * @param {ValidationOptions} [options]
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateUiAst(doc, options = {}) {
  /** @type {string[]} */
  const errors = [];
  if (!isPlainObject(doc)) {
    return { ok: false, errors: ["UI-AST must be a plain object"] };
  }

  if (hasForbiddenKeys(doc)) scanForbiddenKeys(doc, "doc", errors);
  if (errors.length > 0) {
    return { ok: false, errors };
  }

  if (doc.schema !== UI_AST_SCHEMA) {
    errors.push("doc.schema: expected " + JSON.stringify(UI_AST_SCHEMA));
  }
  if (typeof doc.rootId !== "string" || !SAFE_ID_RE.test(doc.rootId)) {
    errors.push("doc.rootId: must be a valid node ID string");
  }
  if (typeof doc.width !== "number" || !Number.isFinite(doc.width) || doc.width <= 0) {
    errors.push("doc.width: must be a positive finite number");
  }
  if (typeof doc.height !== "number" || !Number.isFinite(doc.height) || doc.height <= 0) {
    errors.push("doc.height: must be a positive finite number");
  }
  if (doc.tokensRef !== undefined && (typeof doc.tokensRef !== "string" || doc.tokensRef.length === 0)) {
    errors.push("doc.tokensRef: must be a non-empty string");
  }
  if (doc.tokens !== undefined) {
    if (!isPlainObject(doc.tokens)) {
      errors.push("doc.tokens: must be an object");
    } else {
      for (const tk of Object.getOwnPropertyNames(doc.tokens)) {
        if (!isValidTokenName(tk)) errors.push("doc.tokens." + tk + ": invalid CSS custom property name");
        else if (!isValidTokenValue(doc.tokens[tk])) errors.push("doc.tokens." + tk + ": invalid CSS token value");
      }
    }
  }

  const components = isPlainObject(doc.components) ? doc.components : null;
  if (!components) {
    errors.push("doc.components: must be an object");
  } else {
    for (const compId of Object.getOwnPropertyNames(components)) {
      const comp = components[compId];
      const cpath = "doc.components." + compId;
      if (!SAFE_ID_RE.test(compId)) errors.push(cpath + ": invalid component ID");
      if (!isPlainObject(comp)) {
        errors.push(cpath + ": component definition must be an object");
        continue;
      }
      if (comp.id !== compId) errors.push(cpath + ".id: must match component map key");
      if (comp.name !== undefined && typeof comp.name !== "string") errors.push(cpath + ".name: must be string");
      if (typeof comp.rootId !== "string" || !SAFE_ID_RE.test(comp.rootId)) {
        errors.push(cpath + ".rootId: invalid rootId");
      }
      if (comp.defaultVariant !== undefined) {
        if (typeof comp.defaultVariant !== "string" || !isPlainObject(comp.variants) || !Object.prototype.hasOwnProperty.call(comp.variants, comp.defaultVariant)) {
          errors.push(cpath + ".defaultVariant: must reference an existing variant");
        }
      }
      if (comp.variants !== undefined) {
        if (!isPlainObject(comp.variants)) {
          errors.push(cpath + ".variants: must be an object");
        } else {
          for (const vName of Object.getOwnPropertyNames(comp.variants)) {
            const vMap = comp.variants[vName];
            if (!isPlainObject(vMap)) {
              errors.push(cpath + ".variants." + vName + ": must be an object");
            } else {
              for (const targetKey of Object.getOwnPropertyNames(vMap)) {
                validateOverride(vMap[targetKey], cpath + ".variants." + vName + "." + targetKey, errors, options);
              }
            }
          }
        }
      }
      validateNodeMap(comp.nodes, comp.rootId, cpath + ".nodes", components, errors, options);
    }
    validateComponentAcyclicity(components, errors);
  }

  validateNodeMap(doc.nodes, doc.rootId, "doc.nodes", components ?? {}, errors, options);

  return { ok: errors.length === 0, errors };
}

/**
 * Assert that a UI-AST document is valid; throws Error with diagnostics if invalid.
 * @param {unknown} doc
 * @param {ValidationOptions} [options]
 * @returns {asserts doc is UiAstDocument}
 */
export function assertValidUiAst(doc, options = {}) {
  throwIfInvalid(validateUiAst(doc, options).errors);
}

/** @param {string[]} errors */
export function throwIfInvalid(errors) {
  if (errors.length > 0) throw new Error("Invalid UI-AST:\n- " + errors.join("\n- "));
}

// ---------------------------------------------------------------------------
// Tree ordering helper
// ---------------------------------------------------------------------------

/**
 * Return the direct children of `parentId` sorted deterministically by `(orderKey, id)`.
 * @param {Record<string, UINode>} nodes
 * @param {string} parentId
 * @returns {UINode[]}
 */
export function getOrderedChildren(nodes, parentId) {
  /** @type {UINode[]} */
  const children = [];
  for (const id of Object.keys(nodes)) {
    const node = nodes[id];
    if (node && node.parentId === parentId) {
      children.push(node);
    }
  }
  children.sort(compareSiblings);
  return children;
}

/**
 * Group nodes by `parentId` in one pass, every group sorted once as `getOrderedChildren` sorts it (deleted nodes
 * included). For code that visits a whole tree; `getOrderedChildren` scans all the nodes for each parent.
 * @param {Record<string, UINode>} nodes
 * @returns {Map<string | null, UINode[]>}
 */
export function buildChildrenMap(nodes) {
  /** @type {Map<string | null, UINode[]>} */
  const children = new Map();
  for (const id of Object.keys(nodes)) {
    const node = nodes[id];
    if (!node) continue;
    const siblings = children.get(node.parentId);
    if (siblings) siblings.push(node);
    else children.set(node.parentId, [node]);
  }
  for (const siblings of children.values()) if (siblings.length > 1) siblings.sort(compareSiblings);
  return children;
}

// ---------------------------------------------------------------------------
// Component Resolution & Instance Detachment
// ---------------------------------------------------------------------------

const ATOMIC_PATCH_KEYS = new Set(["fill", "background", "width", "height", "link"]);

/**
 * Returns true if a border object uses per-side keys (`top`/`right`/`bottom`/`left`).
 * @param {unknown} obj
 * @returns {boolean}
 */
export function isPerSideBorder(obj) {
  if (!isPlainObject(obj)) return false;
  for (const k of Object.keys(obj)) {
    if (ALLOWED_BORDER_MAP_KEYS.has(k)) return true;
  }
  return false;
}

/**
 * Deep-merge a partial style/layout/props override object onto a base object (immutably).
 * Replaces discriminated/atomic values (fills, sizing specs, links, and mismatched
 * uniform-vs-per-side borders) atomically so overrides never produce malformed shapes.
 * @param {Record<string, any> | undefined} baseObj
 * @param {Record<string, any> | undefined} patchObj
 * @returns {Record<string, any> | undefined}
 */
export function mergePatchObject(baseObj, patchObj) {
  if (patchObj === undefined) return baseObj === undefined ? undefined : deepClone(baseObj);
  if (baseObj === undefined) return deepClone(patchObj);
  if (!isPlainObject(baseObj) || !isPlainObject(patchObj)) return deepClone(patchObj);
  const out = deepClone(baseObj);
  for (const k of Object.keys(patchObj)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    const pv = patchObj[k];
    if (pv === undefined) continue;
    if (
      isPlainObject(pv) &&
      isPlainObject(out[k]) &&
      !ATOMIC_PATCH_KEYS.has(k) &&
      !(k === "border" && isPerSideBorder(out[k]) !== isPerSideBorder(pv))
    ) {
      out[k] = mergePatchObject(out[k], pv);
    } else {
      out[k] = deepClone(pv);
    }
  }
  return out;
}

/**
 * Apply a NodeOverride onto a cloned UINode.
 * @param {UINode} node
 * @param {NodeOverride | undefined} ov
 * @returns {UINode}
 */
export function mergeNodePatch(node, ov) {
  if (!ov) return node;
  const out = deepClone(node);
  if (ov.text !== undefined) out.text = ov.text;
  if (ov.visible !== undefined) out.visible = ov.visible;
  if (ov.link !== undefined) out.link = deepClone(ov.link);
  if (ov.style !== undefined) out.style = /** @type {NodeStyle} */ (mergePatchObject(out.style, ov.style));
  if (ov.layout !== undefined) out.layout = /** @type {NodeLayout} */ (mergePatchObject(out.layout, ov.layout));
  if (ov.props !== undefined) out.props = mergePatchObject(out.props, ov.props);
  return out;
}

/**
 * Return a shallow copy of an object with keys sorted lexicographically.
 * @template T
 * @param {Record<string, T>} obj
 * @returns {Record<string, T>}
 */
export function sortObjectKeys(obj) {
  /** @type {Record<string, T>} */
  const out = {};
  for (const k of Object.keys(obj).sort()) {
    out[k] = obj[k];
  }
  return out;
}
