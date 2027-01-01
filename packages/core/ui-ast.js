// @ts-check
// Constrained UI-AST v1: normalized node-map document, strict sanitization/validation,
// component/variant resolution, instance detachment, and deterministic 3-way merge.
// Zero external dependencies, no Node imports, QuickJS-clean.

import { ICONS } from "./icon-registry.js";
import { keyBetween, isValidOrderKey, compareSiblings } from "./fractional-index.js";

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
]);

export const NODE_TYPES = Object.freeze([...PRIMITIVE_TYPES, "instance"]);

const NODE_TYPE_SET = new Set(NODE_TYPES);
const CONTAINER_TYPE_SET = new Set(["artboard", "box", "grid", "button", "badge", "table"]);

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

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SAFE_ID_RE = /^[A-Za-z0-9._:-]+$/;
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
  "padding",
  "align",
  "justify",
  "alignSelf",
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
  "color",
  "border",
  "radius",
  "shadows",
  "opacity",
  "typography",
]);

const ALLOWED_TYPOGRAPHY_KEYS = new Set([
  "fontFamily",
  "weight",
  "size",
  "lineHeight",
  "letterSpacing",
  "align",
  "ellipsis",
  "transform",
  "decoration",
]);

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
  instance: new Set([]),
};

const MISSING = Symbol("MISSING");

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
 * @property {number | string} [weight]
 * @property {number | string} [size]
 * @property {number | string} [lineHeight]
 * @property {number | string} [letterSpacing]
 * @property {"left" | "center" | "right" | "justify"} [align]
 * @property {boolean} [ellipsis]
 * @property {"none" | "uppercase" | "lowercase" | "capitalize"} [transform]
 * @property {"none" | "underline" | "line-through"} [decoration]
 */

/**
 * @typedef {Object} LinearGradientDef
 * @property {"linear-gradient"} type
 * @property {number | string} [angle]
 * @property {Array<{ color: string, position?: number | string }>} stops
 */

/**
 * @typedef {Object} NodeStyle
 * @property {string | LinearGradientDef} [fill]
 * @property {string | LinearGradientDef} [background]
 * @property {string} [color]
 * @property {BorderSide | { top?: BorderSide, right?: BorderSide, bottom?: BorderSide, left?: BorderSide }} [border]
 * @property {number | string | { topLeft?: number | string, topRight?: number | string, bottomRight?: number | string, bottomLeft?: number | string }} [radius]
 * @property {ShadowDef[]} [shadows]
 * @property {number} [opacity]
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
 * @property {number | string | { top?: number | string, right?: number | string, bottom?: number | string, left?: number | string }} [padding]
 * @property {"start" | "center" | "end" | "stretch" | "baseline"} [align]
 * @property {"start" | "center" | "end" | "between" | "around" | "evenly" | "stretch"} [justify]
 * @property {"auto" | "start" | "center" | "end" | "stretch" | "baseline"} [alignSelf]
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
 * @property {"artboard"|"box"|"grid"|"text"|"button"|"input"|"image"|"avatar"|"icon"|"badge"|"divider"|"table"|"instance"} type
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
function isPlainObject(v) {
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
function deepClone(v) {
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
function deepEqual(a, b) {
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
 * Validate a CSS fill/background value (color, var(--...), linear-gradient string, or structured gradient object).
 * @param {unknown} val
 * @returns {boolean}
 */
export function isValidCssFill(val) {
  if (typeof val === "string") {
    const s = val.trim();
    if (!s || hasUnsafeCssToken(s)) return false;
    if (isValidCssColor(s)) return true;
    if (s.startsWith("linear-gradient(")) return isValidLinearGradientString(s);
    return false;
  }
  if (isPlainObject(val)) {
    const keys = Object.getOwnPropertyNames(val);
    for (const k of keys) {
      if (FORBIDDEN_KEYS.has(k)) return false;
      if (k !== "type" && k !== "angle" && k !== "stops") return false;
    }
    if (val.type !== "linear-gradient") return false;
    if (val.angle !== undefined) {
      if (typeof val.angle === "number") {
        if (!Number.isFinite(val.angle)) return false;
      } else if (typeof val.angle === "string") {
        if (hasUnsafeCssToken(val.angle) || !CSS_ANGLE_RE.test(val.angle.trim())) return false;
      } else {
        return false;
      }
    }
    if (!Array.isArray(val.stops) || val.stops.length < 2) return false;
    for (const stop of val.stops) {
      if (!isPlainObject(stop)) return false;
      for (const sk of Object.getOwnPropertyNames(stop)) {
        if (FORBIDDEN_KEYS.has(sk) || (sk !== "color" && sk !== "position")) return false;
      }
      if (!isValidCssColor(stop.color)) return false;
      if (stop.position !== undefined && !isValidCssLength(stop.position)) return false;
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
function scanForbiddenKeys(value, path, errors) {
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
 */
function validateStyle(style, path, errors) {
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
      case "color":
        if (!isValidCssColor(v)) errors.push(path + ".color: invalid CSS color");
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
function validateProps(nodeType, props, path, errors, options) {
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
      if (!Array.isArray(v) || v.length === 0 || !v.every(p => isValidSvgPath(p))) {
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
    } else if (k === "disabled" || k === "striped") {
      if (typeof v !== "boolean") errors.push(path + "." + k + ": must be boolean");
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
    else if (k === "style") validateStyle(v, path + ".style", errors);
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
function validateNode(key, nodes, rootId, scopePath, components, errors, options) {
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
      } else if (isPlainObject(parent) && typeof parent.type === "string" && NODE_TYPE_SET.has(parent.type) && !CONTAINER_TYPE_SET.has(parent.type)) {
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
  if (node.style !== undefined) validateStyle(node.style, npath + ".style", errors);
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
function throwIfInvalid(errors) {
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
function isPerSideBorder(obj) {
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
function applyOverrideToNode(node, ov) {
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
 * Allocate a deterministic, collision-free node ID for an expanded descendant node.
 * @param {string} baseId
 * @param {Set<string>} usedIds
 * @returns {string}
 */
function allocateNodeId(baseId, usedIds) {
  if (!usedIds.has(baseId)) {
    usedIds.add(baseId);
    return baseId;
  }
  let suffix = 2;
  while (usedIds.has(baseId + "_" + suffix)) suffix++;
  const next = baseId + "_" + suffix;
  usedIds.add(next);
  return next;
}

/**
 * What one call that expands instances works with.
 * @typedef {Object} Expansion
 * @property {Record<string, ComponentDef>} components
 * @property {Record<string, UINode>} outNodes
 * @property {Set<string>} usedIds
 * @property {string[]} expandedIds nodes made from a component: new combinations of values that were only valid apart
 * @property {Map<string, Map<string | null, UINode[]>>} childMaps children per component, for all its instances
 */

/**
 * @param {UiAstDocument} doc
 * @returns {Expansion}
 */
function startExpansion(doc) {
  return { components: doc.components, outNodes: {}, usedIds: new Set(Object.keys(doc.nodes)), expandedIds: [], childMaps: new Map() };
}

/**
 * Throw as `assertValidUiAst` would if an expanded node is invalid (an override may set a prop that its target's type
 * lacks). The rest was copied from a valid document, and expansion itself keeps the tree sound and its depth in bounds.
 * @param {Expansion} ex
 * @param {string} rootId
 * @param {ValidationOptions} options
 */
function assertValidExpansion(ex, rootId, options) {
  /** @type {string[]} */
  const errors = [];
  for (const id of ex.expandedIds.sort()) validateNode(id, ex.outNodes, rootId, "doc.nodes", ex.components, errors, options);
  throwIfInvalid(errors);
}

/**
 * Expand a single `instance` node into concrete primitive nodes inside `ex.outNodes`.
 * @param {UINode} instNode
 * @param {Expansion} ex
 * @param {string[]} activeStack
 * @param {number} baseDepth
 */
function expandInstanceNode(instNode, ex, activeStack, baseDepth) {
  const { components, outNodes, usedIds } = ex;
  const compId = instNode.componentId;
  if (!compId || !Object.prototype.hasOwnProperty.call(components, compId)) {
    throw new Error("Missing component reference: " + String(compId));
  }
  if (activeStack.includes(compId)) {
    throw new Error("Recursive component reference: " + [...activeStack, compId].join(" -> "));
  }
  const comp = components[compId];
  let childrenOf = ex.childMaps.get(compId);
  if (!childrenOf) ex.childMaps.set(compId, childrenOf = buildChildrenMap(comp.nodes));
  const variantName = instNode.variant ?? comp.defaultVariant;
  const variantOverrides = variantName && comp.variants ? comp.variants[variantName] : undefined;
  const instOverrides = instNode.overrides;

  // Map component-internal node IDs to expanded node IDs
  /** @type {Map<string, string>} */
  const idMap = new Map();
  idMap.set(comp.rootId, instNode.id);

  // Deterministic traversal of component subtree
  /**
   * @param {string} compNodeId
   * @param {string | null} parentExpandedId
   * @param {number} depth
   */
  function visit(compNodeId, parentExpandedId, depth) {
    if (depth > MAX_TREE_DEPTH) {
      throw new Error("Expanded tree depth exceeds maximum of " + MAX_TREE_DEPTH + " at node " + instNode.id);
    }
    const orig = comp.nodes[compNodeId];
    const isCompRoot = compNodeId === comp.rootId;
    const expandedId = isCompRoot
      ? instNode.id
      : allocateNodeId(instNode.id + "__" + compNodeId, usedIds);
    idMap.set(compNodeId, expandedId);

    let resolved = deepClone(orig);
    // 1. Apply variant overrides (slot match first, then node ID match)
    if (variantOverrides) {
      if (resolved.slot && Object.prototype.hasOwnProperty.call(variantOverrides, resolved.slot)) {
        resolved = applyOverrideToNode(resolved, variantOverrides[resolved.slot]);
      }
      if (Object.prototype.hasOwnProperty.call(variantOverrides, compNodeId)) {
        resolved = applyOverrideToNode(resolved, variantOverrides[compNodeId]);
      }
    }
    // 2. Apply instance overrides (slot match first, then node ID match)
    if (instOverrides) {
      if (resolved.slot && Object.prototype.hasOwnProperty.call(instOverrides, resolved.slot)) {
        resolved = applyOverrideToNode(resolved, instOverrides[resolved.slot]);
      }
      if (Object.prototype.hasOwnProperty.call(instOverrides, compNodeId)) {
        resolved = applyOverrideToNode(resolved, instOverrides[compNodeId]);
      }
    }

    // 3. Wire identity, placement, and instance-level properties on the component root
    resolved.id = expandedId;
    resolved.parentId = isCompRoot ? instNode.parentId : parentExpandedId;
    if (isCompRoot) {
      resolved.orderKey = instNode.orderKey;
      if (instNode.name !== undefined) resolved.name = instNode.name;
      if (instNode.isDeleted) resolved.isDeleted = true;
      if (instNode.visible !== undefined) resolved.visible = instNode.visible;
      if (instNode.link !== undefined) resolved.link = deepClone(instNode.link);
      if (instNode.layout !== undefined) {
        resolved.layout = /** @type {NodeLayout} */ (mergePatchObject(resolved.layout, instNode.layout));
      }
      if (instNode.style !== undefined) {
        resolved.style = /** @type {NodeStyle} */ (mergePatchObject(resolved.style, instNode.style));
      }
      if (instNode.provenance !== undefined) resolved.provenance = deepClone(instNode.provenance);
      if (instNode.commentAnchors !== undefined) resolved.commentAnchors = deepClone(instNode.commentAnchors);
    }

    if (resolved.type === "instance") {
      expandInstanceNode(resolved, ex, [...activeStack, compId], depth);
    } else {
      outNodes[expandedId] = resolved;
      ex.expandedIds.push(expandedId);
      for (const child of childrenOf.get(compNodeId) ?? []) {
        visit(child.id, expandedId, depth + 1);
      }
    }
  }

  visit(comp.rootId, instNode.parentId, baseDepth);
}

/**
 * Validate a UI-AST document and expand all `instance` nodes into concrete primitives.
 * Validates both the input document and what the expansion made (including depth <= 32).
 * Pure and non-mutating.
 * @param {UiAstDocument} doc
 * @param {ValidationOptions} [options]
 * @returns {UiAstDocument}
 */
export function resolveUiAst(doc, options = {}) {
  assertValidUiAst(doc, options);

  const ex = startExpansion(doc);
  const childrenOf = buildChildrenMap(doc.nodes);

  /**
   * @param {string} nodeId
   * @param {number} depth
   */
  function walk(nodeId, depth) {
    if (depth > MAX_TREE_DEPTH) {
      throw new Error("Expanded tree depth exceeds maximum of " + MAX_TREE_DEPTH);
    }
    const node = doc.nodes[nodeId];
    if (node.type === "instance") {
      expandInstanceNode(node, ex, [], depth);
      return;
    }
    ex.outNodes[nodeId] = deepClone(node);
    for (const child of childrenOf.get(nodeId) ?? []) {
      walk(child.id, depth + 1);
    }
  }

  walk(doc.rootId, 0);
  assertValidExpansion(ex, doc.rootId, options);

  return {
    schema: UI_AST_SCHEMA,
    rootId: doc.rootId,
    width: doc.width,
    height: doc.height,
    ...(doc.tokensRef !== undefined ? { tokensRef: doc.tokensRef } : {}),
    ...(doc.tokens !== undefined ? { tokens: deepClone(doc.tokens) } : {}),
    components: {},
    nodes: sortObjectKeys(ex.outNodes),
  };
}

/**
 * Detach a single `instance` node into an independent concrete subtree inside a new document.
 * Preserves resolved appearance, placement (`parentId`, `orderKey`), `id`, and `commentAnchors`.
 * Subsequent edits to `doc.components` will not affect the detached subtree.
 * Pure and non-mutating.
 * @param {UiAstDocument} doc
 * @param {string} instanceId
 * @param {ValidationOptions} [options]
 * @returns {UiAstDocument}
 */
export function detachInstance(doc, instanceId, options = {}) {
  assertValidUiAst(doc, options);
  if (typeof instanceId !== "string" || !Object.prototype.hasOwnProperty.call(doc.nodes, instanceId)) {
    throw new Error("Cannot detach: node " + JSON.stringify(instanceId) + " does not exist");
  }
  const instNode = doc.nodes[instanceId];
  if (instNode.type !== "instance") {
    throw new Error("Cannot detach: node " + JSON.stringify(instanceId) + " is not an instance (type=" + instNode.type + ")");
  }

  // Compute current depth of instanceId
  let depth = 0;
  let curr = instNode;
  while (curr.parentId !== null) {
    curr = doc.nodes[curr.parentId];
    depth++;
  }

  const ex = startExpansion(doc);
  for (const id of Object.keys(doc.nodes)) {
    if (id !== instanceId) ex.outNodes[id] = deepClone(doc.nodes[id]);
  }
  expandInstanceNode(instNode, ex, [], depth);
  assertValidExpansion(ex, doc.rootId, options);

  return {
    schema: UI_AST_SCHEMA,
    rootId: doc.rootId,
    width: doc.width,
    height: doc.height,
    ...(doc.tokensRef !== undefined ? { tokensRef: doc.tokensRef } : {}),
    ...(doc.tokens !== undefined ? { tokens: deepClone(doc.tokens) } : {}),
    components: deepClone(doc.components),
    nodes: sortObjectKeys(ex.outNodes),
  };
}

// Component authoring

/** @param {UiAstDocument} doc @param {string} id */
function requireComponent(doc, id) {
  if (typeof id !== "string" || !Object.hasOwn(doc.components, id)) throw new Error("Unknown component: " + id);
  return doc.components[id];
}

/** @param {string} key */
function checkComponentKey(key) {
  if (typeof key !== "string" || !SAFE_ID_RE.test(key) || FORBIDDEN_KEYS.has(key) || /^on[a-z]/i.test(key)) {
    throw new Error("Invalid component ID or variant name: " + key);
  }
}

/**
 * @param {UiAstDocument} doc
 * @param {string} nodeId
 * @param {{name: string, componentId?: string, variantName?: string}} options
 */
export function createComponentFromNode(doc, nodeId, { name, componentId, variantName = "default" }) {
  assertValidUiAst(doc);
  if (typeof nodeId !== "string" || nodeId === doc.rootId || !Object.hasOwn(doc.nodes, nodeId) || doc.nodes[nodeId].isDeleted) {
    throw new Error("Expected a live non-root node: " + nodeId);
  }
  if (typeof name !== "string" || !name.trim() || /\p{Cc}/u.test(name)) throw new Error("Invalid component name");
  if (componentId === undefined) {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "component";
    const base = /^on[a-z]/.test(slug) ? "component-" + slug : slug;
    componentId = allocateNodeId(base, new Set([...Object.keys(doc.components), ...FORBIDDEN_KEYS]));
  }
  checkComponentKey(componentId);
  checkComponentKey(variantName);
  if (Object.hasOwn(doc.components, componentId)) throw new Error("Component ID already in use: " + componentId);

  const next = deepClone(doc);
  /** @type {Record<string, UINode>} */
  const nodes = {};
  // Index once so extracting a large subtree does not rescan the document for each child.
  /** @type {Map<string, UINode[]>} */
  const children = new Map();
  for (const node of Object.values(next.nodes)) {
    if (node.parentId === null) continue;
    const siblings = children.get(node.parentId);
    if (siblings) siblings.push(node);
    else children.set(node.parentId, [node]);
  }
  /** @param {string} id @param {boolean} live */
  function move(id, live) {
    const node = next.nodes[id];
    delete next.nodes[id];
    if (live) nodes[id] = node;
    for (const child of children.get(id) ?? []) move(child.id, live && !child.isDeleted);
  }
  move(nodeId, true);
  const root = nodes[nodeId];
  const { parentId, orderKey, layout, provenance, commentAnchors } = root;
  root.parentId = null;
  delete root.isDeleted;
  delete root.provenance;
  delete root.commentAnchors;
  next.components[componentId] = {
    id: componentId, name, rootId: nodeId, nodes, variants: { [variantName]: {} }, defaultVariant: variantName,
  };
  next.nodes[nodeId] = {
    id: nodeId, type: "instance", componentId, parentId, orderKey,
    ...(layout && { layout }), ...(provenance && { provenance }), ...(commentAnchors && { commentAnchors }),
  };
  assertValidUiAst(next);
  return { doc: next, componentId, instanceId: nodeId };
}

/**
 * @param {UiAstDocument} doc
 * @param {string} componentId
 * @param {string} parentId
 * @param {{variant?: string, order?: string, layout?: NodeLayout, overrides?: Record<string, NodeOverride>, nodeId?: string}} [options]
 */
export function instantiateComponent(doc, componentId, parentId, { variant, order, layout, overrides, nodeId } = {}) {
  requireComponent(doc, componentId);
  const parent = doc.nodes[parentId];
  if (!Object.hasOwn(doc.nodes, parentId) || parent.isDeleted || !CONTAINER_TYPE_SET.has(parent.type)) {
    throw new Error("Expected a live container: " + parentId);
  }
  const id = nodeId === undefined ? allocateNodeId(componentId + "-instance", new Set(Object.keys(doc.nodes))) : nodeId;
  if (typeof id !== "string" || !SAFE_ID_RE.test(id)) throw new Error("Invalid node ID");
  if (Object.hasOwn(doc.nodes, id)) throw new Error("Node ID already in use: " + id);
  const orderKey = order === undefined ? keyBetween(getOrderedChildren(doc.nodes, parentId).at(-1)?.orderKey ?? null, null) : order;
  /** @type {UINode} */
  const node = { id, type: "instance", parentId, componentId, orderKey };
  if (variant !== undefined) node.variant = variant;
  if (layout !== undefined) node.layout = layout;
  if (overrides !== undefined) node.overrides = overrides;
  const next = { ...doc, nodes: { ...doc.nodes, [id]: node } };
  assertValidUiAst(next);
  return next;
}

/**
 * @param {UiAstDocument} doc
 * @param {string} componentId
 * @param {string} variantName
 * @param {Record<string, NodeOverride>} patch
 */
export function upsertComponentVariant(doc, componentId, variantName, patch) {
  const comp = requireComponent(doc, componentId);
  checkComponentKey(variantName);
  if (!isPlainObject(patch)) throw new Error("Invalid variant patch");
  const targets = new Set(Object.keys(comp.nodes));
  for (const node of Object.values(comp.nodes)) if (node.slot) targets.add(node.slot);
  const variants = { ...comp.variants };
  const updated = Object.hasOwn(variants, variantName) ? { ...variants[variantName] } : {};
  /** @type {string[]} */
  const errors = [];
  scanForbiddenKeys(patch, "patch", errors);
  if (errors.length) throw new Error(errors.join("\n"));
  for (const [key, override] of Object.entries(patch)) {
    if (!targets.has(key)) throw new Error("Unknown variant target: " + key);
    if (!isPlainObject(override)) throw new Error("Invalid override: " + key);
    updated[key] = mergePatchObject(Object.hasOwn(updated, key) ? updated[key] : {}, override);
  }
  for (const node of Object.values(comp.nodes)) {
    for (const key of [node.id, node.slot]) {
      if (key && Object.hasOwn(patch, key) && updated[key].props !== undefined) {
        validateProps(node.type, updated[key].props, "patch." + key + ".props", errors, {});
      }
    }
  }
  if (errors.length) throw new Error(errors.join("\n"));
  variants[variantName] = updated;
  const next = { ...doc, components: { ...doc.components, [componentId]: { ...comp, variants } } };
  assertValidUiAst(next);
  return next;
}

/** @param {UiAstDocument} doc @param {string} componentId @param {string} variantName */
export function deleteComponentVariant(doc, componentId, variantName) {
  const comp = requireComponent(doc, componentId);
  if (typeof variantName !== "string" || !Object.hasOwn(comp.variants ?? {}, variantName)) throw new Error("Unknown variant: " + variantName);
  if (variantName === comp.defaultVariant) throw new Error("Cannot delete the default variant");
  const next = deepClone(doc);
  delete next.components[componentId].variants[variantName];
  for (const nodes of [next.nodes, ...Object.values(next.components).map(c => c.nodes)]) {
    for (const node of Object.values(nodes)) {
      if (node.type === "instance" && node.componentId === componentId && node.variant === variantName) delete node.variant;
    }
  }
  assertValidUiAst(next);
  return next;
}

// ---------------------------------------------------------------------------
// Deterministic 3-Way Merge: mergeUiAst(base, local, remote)
// ---------------------------------------------------------------------------

/**
 * Return a shallow copy of an object with keys sorted lexicographically.
 * @template T
 * @param {Record<string, T>} obj
 * @returns {Record<string, T>}
 */
function sortObjectKeys(obj) {
  /** @type {Record<string, T>} */
  const out = {};
  for (const k of Object.keys(obj).sort()) {
    out[k] = obj[k];
  }
  return out;
}

/**
 * @param {string | undefined} actor
 * @returns {boolean}
 */
function isHumanActor(actor) {
  return actor === "human" || actor === "user";
}

/**
 * @param {string | undefined} actor
 * @returns {boolean}
 */
function isAiActor(actor) {
  return actor === "ai" || actor === "agent";
}

/**
 * Compare two `(lamport, peer, tieKey)` tuples. Returns > 0 if A wins, < 0 if B wins, 0 if equal.
 * @param {number} lamportA
 * @param {string} peerA
 * @param {string} tieA
 * @param {number} lamportB
 * @param {string} peerB
 * @param {string} tieB
 * @returns {number}
 */
function compareOrderTuple(lamportA, peerA, tieA, lamportB, peerB, tieB) {
  if (lamportA !== lamportB) return lamportA - lamportB;
  if (peerA !== peerB) return peerA < peerB ? -1 : 1;
  if (tieA !== tieB) return tieA < tieB ? -1 : 1;
  return 0;
}

/**
 * Collect leaf dot-paths that differ between `baseObj` and `sideObj`.
 * @param {unknown} baseObj
 * @param {unknown} sideObj
 * @param {readonly string[]} segments
 * @param {Set<string>} out
 */
function collectChangedPaths(baseObj, sideObj, segments, out) {
  if (deepEqual(baseObj, sideObj)) return;
  if (
    isPlainObject(baseObj) &&
    isPlainObject(sideObj) &&
    !isAtomicObjectPath(segments)
  ) {
    const keys = new Set([...Object.keys(baseObj), ...Object.keys(sideObj)]);
    for (const k of keys) {
      if (segments.length === 0 && (k === "provenance" || k === "commentAnchors" || k === "id")) continue;
      const bVal = Object.prototype.hasOwnProperty.call(baseObj, k) ? baseObj[k] : MISSING;
      const sVal = Object.prototype.hasOwnProperty.call(sideObj, k) ? sideObj[k] : MISSING;
      collectChangedPaths(bVal, sVal, [...segments, k], out);
    }
    return;
  }
  if (segments.length > 0) out.add(segments.join("."));
}

/**
 * Check if `path` is protected by any entry in `humanProps` (exact match or ancestor/descendant prefix).
 * @param {string} path
 * @param {Set<string>} humanProps
 * @returns {boolean}
 */
function isPathProtectedByHuman(path, humanProps) {
  if (humanProps.has(path)) return true;
  for (const hp of humanProps) {
    if (path.startsWith(hp + ".") || hp.startsWith(path + ".")) return true;
  }
  return false;
}

/**
 * Check if a node's content (excluding provenance/commentAnchors) changed relative to `baseNode`.
 * @param {UINode} baseNode
 * @param {UINode} sideNode
 * @returns {boolean}
 */
export function nodeEditedFromBase(baseNode, sideNode) {
  const keys = new Set([...Object.keys(baseNode), ...Object.keys(sideNode)]);
  for (const k of keys) {
    if (k === "provenance") {
      if ((baseNode.provenance?.lockedByUser ?? false) !== (sideNode.provenance?.lockedByUser ?? false)) {
        return true;
      }
      continue;
    }
    if (!deepEqual(/** @type {any} */ (baseNode)[k], /** @type {any} */ (sideNode)[k])) return true;
  }
  return false;
}

/**
 * Deterministically merge a single scalar or atomic field value.
 * Completely symmetric in (local, remote).
 * @param {unknown} bVal
 * @param {unknown} lVal
 * @param {unknown} rVal
 * @param {string} fieldPath
 * @param {{
 *   isLocked: boolean,
 *   protectedHumanProps: Set<string>,
 *   lHuman: boolean,
 *   rHuman: boolean,
 *   lAi: boolean,
 *   rAi: boolean,
 *   lLamport: number,
 *   rLamport: number,
 *   lPeer: string,
 *   rPeer: string,
 *   acceptedHuman: { value: boolean },
 *   acceptedAi: { value: boolean },
 * }} ctx
 * @returns {unknown}
 */
function mergeAtomicField(bVal, lVal, rVal, fieldPath, ctx) {
  const lChangedRaw = !deepEqual(lVal, bVal);
  const rChangedRaw = !deepEqual(rVal, bVal);

  const protectedField = ctx.isLocked || isPathProtectedByHuman(fieldPath, ctx.protectedHumanProps);
  const lChanged = lChangedRaw && !(ctx.lAi && protectedField);
  const rChanged = rChangedRaw && !(ctx.rAi && protectedField);

  if (!lChanged && !rChanged) return bVal === MISSING ? MISSING : deepClone(bVal);
  if (lChanged && !rChanged) {
    if (ctx.lHuman) ctx.acceptedHuman.value = true;
    else if (ctx.lAi) ctx.acceptedAi.value = true;
    return lVal === MISSING ? MISSING : deepClone(lVal);
  }
  if (!lChanged && rChanged) {
    if (ctx.rHuman) ctx.acceptedHuman.value = true;
    else if (ctx.rAi) ctx.acceptedAi.value = true;
    return rVal === MISSING ? MISSING : deepClone(rVal);
  }
  // Both sides changed
  if (deepEqual(lVal, rVal)) {
    if (ctx.lHuman || ctx.rHuman) ctx.acceptedHuman.value = true;
    else if (ctx.lAi || ctx.rAi) ctx.acceptedAi.value = true;
    return lVal === MISSING ? MISSING : deepClone(lVal);
  }
  // Human always wins over AI on conflict
  if (ctx.lHuman && ctx.rAi) {
    ctx.acceptedHuman.value = true;
    return lVal === MISSING ? MISSING : deepClone(lVal);
  }
  if (ctx.rHuman && ctx.lAi) {
    ctx.acceptedHuman.value = true;
    return rVal === MISSING ? MISSING : deepClone(rVal);
  }
  // Same authority: deterministic symmetric tie-breaker (lamport, peer, canonicalJson(val))
  const cmp = compareOrderTuple(
    ctx.lLamport,
    ctx.lPeer,
    canonicalJson(lVal),
    ctx.rLamport,
    ctx.rPeer,
    canonicalJson(rVal)
  );
  const lWins = cmp >= 0;
  if (lWins) {
    if (ctx.lHuman) ctx.acceptedHuman.value = true;
    else if (ctx.lAi) ctx.acceptedAi.value = true;
    return lVal === MISSING ? MISSING : deepClone(lVal);
  }
  if (ctx.rHuman) ctx.acceptedHuman.value = true;
  else if (ctx.rAi) ctx.acceptedAi.value = true;
  return rVal === MISSING ? MISSING : deepClone(rVal);
}

/**
 * Extract the node/override-relative path segments from a nested merge path.
 * Returns null for user-keyed container levels (`variants.<name>`, `variants.<name>.<target>`,
 * `overrides.<target>`, `tokens.*`) so user-chosen keys like `"link"` are never confused
 * with the hyperlink field.
 * @param {readonly string[]} segments
 * @returns {readonly string[] | null}
 */
function getOverrideRelativePath(segments) {
  if (segments.length === 0) return null;
  const head = segments[0];
  if (head === "tokens") return null;
  if (head === "overrides") {
    return segments.length >= 3 ? segments.slice(2) : null;
  }
  if (head === "variants") {
    return segments.length >= 4 ? segments.slice(3) : null;
  }
  return segments;
}

/**
 * Check whether a nested merge path refers to an atomic object field,
 * including inside instance `overrides.<slot>.*` and component `variants.<name>.<target>.*`.
 * @param {readonly string[]} segments
 * @returns {boolean}
 */
function isAtomicObjectPath(segments) {
  const rel = getOverrideRelativePath(segments);
  if (!rel) return false;
  if (rel.length === 1) return rel[0] === "link";
  if (rel.length === 2) {
    return (
      (rel[0] === "style" && (rel[1] === "fill" || rel[1] === "background")) ||
      (rel[0] === "layout" && (rel[1] === "width" || rel[1] === "height"))
    );
  }
  return false;
}

/**
 * Check whether a nested merge path refers to a `style.border` object.
 * @param {readonly string[]} segments
 * @returns {boolean}
 */
function isBorderObjectPath(segments) {
  const rel = getOverrideRelativePath(segments);
  return rel !== null && rel.length === 2 && rel[0] === "style" && rel[1] === "border";
}

/**
 * Recursively merge nested plain objects field-by-field (e.g. layout, style, typography, props, overrides).
 * @param {unknown} bObj
 * @param {unknown} lObj
 * @param {unknown} rObj
 * @param {readonly string[]} segments
 * @param {any} ctx
 * @returns {unknown}
 */
function mergeNestedValue(bObj, lObj, rObj, segments, ctx) {
  const prefix = segments.join(".");
  if (isAtomicObjectPath(segments)) {
    return mergeAtomicField(bObj, lObj, rObj, prefix, ctx);
  }
  const bPlain = isPlainObject(bObj);
  const lPlain = isPlainObject(lObj);
  const rPlain = isPlainObject(rObj);

  // If all present values are plain objects, merge per sub-key
  const presentPlain =
    (bObj === MISSING || bPlain) &&
    (lObj === MISSING || lPlain) &&
    (rObj === MISSING || rPlain) &&
    (bPlain || lPlain || rPlain);

  if (!presentPlain) {
    return mergeAtomicField(bObj, lObj, rObj, prefix, ctx);
  }

  // If merging `style.border` and sides mix uniform vs per-side shapes, merge atomically
  if (isBorderObjectPath(segments)) {
    const present = [bPlain ? bObj : null, lPlain ? lObj : null, rPlain ? rObj : null].filter(Boolean);
    const firstIsPerSide = isPerSideBorder(present[0]);
    if (present.some(p => isPerSideBorder(p) !== firstIsPerSide)) {
      return mergeAtomicField(bObj, lObj, rObj, prefix, ctx);
    }
  }

  const keys = new Set([
    ...(bPlain ? Object.keys(bObj) : []),
    ...(lPlain ? Object.keys(lObj) : []),
    ...(rPlain ? Object.keys(rObj) : []),
  ]);

  // Empty plain objects (e.g. `variants: { default: {} }`) must be preserved/deleted atomically
  if (keys.size === 0) {
    return mergeAtomicField(bObj, lObj, rObj, prefix, ctx);
  }

  /** @type {Record<string, any>} */
  const out = {};
  let hasAny = false;
  for (const k of [...keys].sort()) {
    const bv = bPlain && Object.prototype.hasOwnProperty.call(bObj, k) ? bObj[k] : MISSING;
    const lv = lPlain && Object.prototype.hasOwnProperty.call(lObj, k) ? lObj[k] : MISSING;
    const rv = rPlain && Object.prototype.hasOwnProperty.call(rObj, k) ? rObj[k] : MISSING;
    const merged = mergeNestedValue(bv, lv, rv, [...segments, k], ctx);
    if (merged !== MISSING) {
      out[k] = merged;
      hasAny = true;
    }
  }
  if (hasAny) return out;
  // An empty border object is invalid; removing all border sides removes the border
  if (isBorderObjectPath(segments)) return MISSING;
  if (lObj === MISSING && rObj === MISSING) return MISSING;
  if (lObj === MISSING) {
    return bObj !== MISSING && deepEqual(bObj, rObj)
      ? MISSING
      : mergeAtomicField(bObj, lObj, rObj, prefix, ctx);
  }
  if (rObj === MISSING) {
    return bObj !== MISSING && deepEqual(bObj, lObj)
      ? MISSING
      : mergeAtomicField(bObj, lObj, rObj, prefix, ctx);
  }
  // Neither side deleted the container object itself; all its keys were cleared
  return {};
}

/**
 * What `mergeNestedValue` returns when all three sides equal `v`: a copy, with the keys of every merged object sorted.
 * @param {unknown} v
 * @param {readonly string[]} segments
 * @returns {unknown}
 */
function copyUnchanged(v, segments) {
  if (!isPlainObject(v) || isAtomicObjectPath(segments)) return deepClone(v);
  /** @type {Record<string, any>} */
  const out = {};
  for (const k of Object.keys(v).sort()) out[k] = copyUnchanged(v[k], [...segments, k]);
  return out;
}

/**
 * What `mergeNode` returns for a node without provenance that neither side changed.
 * @param {UINode} node
 * @returns {UINode}
 */
function copyUnchangedNode(node) {
  /** @type {Record<string, unknown>} */
  const fields = { ...node };
  /** @type {Record<string, any>} */
  const out = { id: node.id };
  for (const k of Object.keys(fields).sort()) {
    if (k === "id" || k === "provenance" || k === "commentAnchors") continue;
    out[k] = copyUnchanged(fields[k], [k]);
  }
  const anchors = mergeStringSet(node.commentAnchors, node.commentAnchors, node.commentAnchors);
  if (anchors !== undefined) out.commentAnchors = anchors;
  return /** @type {UINode} */ (out);
}

/**
 * 3-way set merge for string arrays such as `commentAnchors` (sorted, deduplicated, commutative).
 * @param {string[] | undefined} baseArr
 * @param {string[] | undefined} localArr
 * @param {string[] | undefined} remoteArr
 * @returns {string[] | undefined}
 */
function mergeStringSet(baseArr, localArr, remoteArr) {
  if (baseArr === undefined && localArr === undefined && remoteArr === undefined) return undefined;
  const bSet = new Set(baseArr ?? []);
  const lSet = new Set(localArr ?? []);
  const rSet = new Set(remoteArr ?? []);
  const all = new Set([...bSet, ...lSet, ...rSet]);
  /** @type {string[]} */
  const out = [];
  for (const item of all) {
    const inB = bSet.has(item);
    const inL = lSet.has(item);
    const inR = rSet.has(item);
    if (inB) {
      // Keep unless both removed or one removed while other didn't change?
      // Standard 3-way set merge: remove if removed by either side (if both kept, keep).
      if (inL && inR) out.push(item);
    } else {
      // Added by at least one side
      if (inL || inR) out.push(item);
    }
  }
  out.sort();
  return out.length > 0 ? out : undefined;
}

/**
 * Merge a single node present in both `local` and `remote` (with optional `base`).
 * @param {UINode | null} baseNode
 * @param {UINode} localNode
 * @param {UINode} remoteNode
 * @returns {UINode}
 */
function mergeNode(baseNode, localNode, remoteNode) {
  const bProv = baseNode?.provenance;
  const lProv = localNode.provenance;
  const rProv = remoteNode.provenance;

  // Most nodes of a merge were touched by neither side.
  if (baseNode && !bProv && !lProv && !rProv && deepEqual(baseNode, localNode) && deepEqual(baseNode, remoteNode)) {
    return copyUnchangedNode(baseNode);
  }

  const lHuman = isHumanActor(lProv?.lastEditedBy);
  const rHuman = isHumanActor(rProv?.lastEditedBy);
  const lAi = isAiActor(lProv?.lastEditedBy);
  const rAi = isAiActor(rProv?.lastEditedBy);

  const lLamport = lProv?.lamport ?? 0;
  const rLamport = rProv?.lamport ?? 0;
  const bLamport = bProv?.lamport ?? 0;
  const lPeer = lProv?.peer ?? "";
  const rPeer = rProv?.peer ?? "";
  const bPeer = bProv?.peer ?? "";

  // Determine merged `lockedByUser` (AI cannot unlock a locked node)
  const bLocked = bProv?.lockedByUser ?? false;
  const lLocked = lProv?.lockedByUser ?? false;
  const rLocked = rProv?.lockedByUser ?? false;
  const lLockedChanged = lLocked !== bLocked && !(lAi && bLocked && !lLocked);
  const rLockedChanged = rLocked !== bLocked && !(rAi && bLocked && !rLocked);
  let mergedLocked = bLocked;
  if (lLockedChanged && !rLockedChanged) mergedLocked = lLocked;
  else if (!lLockedChanged && rLockedChanged) mergedLocked = rLocked;
  else if (lLockedChanged && rLockedChanged) {
    if (lLocked === rLocked) mergedLocked = lLocked;
    else if (lHuman && rAi) mergedLocked = lLocked;
    else if (rHuman && lAi) mergedLocked = rLocked;
    else {
      const cmp = compareOrderTuple(lLamport, lPeer, String(lLocked), rLamport, rPeer, String(rLocked));
      mergedLocked = cmp >= 0 ? lLocked : rLocked;
    }
  }

  // Collect human-edited properties from base and both sides
  const protectedHumanProps = new Set([
    ...(bProv?.humanEditedProps ?? []),
    ...(lProv?.humanEditedProps ?? []),
    ...(rProv?.humanEditedProps ?? []),
  ]);
  const sidesIdentical = deepEqual(localNode, remoteNode);
  if (lHuman && !(sidesIdentical && lProv?.humanEditedProps !== undefined)) {
    collectChangedPaths(baseNode ?? {}, localNode, [], protectedHumanProps);
  }
  if (rHuman && !(sidesIdentical && rProv?.humanEditedProps !== undefined)) {
    collectChangedPaths(baseNode ?? {}, remoteNode, [], protectedHumanProps);
  }

  const acceptedHuman = { value: false };
  const acceptedAi = { value: false };
  const ctx = {
    isLocked: mergedLocked,
    protectedHumanProps,
    lHuman,
    rHuman,
    lAi,
    rAi,
    lLamport,
    rLamport,
    lPeer,
    rPeer,
    acceptedHuman,
    acceptedAi,
  };

  /** @type {Record<string, any>} */
  const out = { id: localNode.id };
  const allKeys = new Set([
    ...(baseNode ? Object.keys(baseNode) : []),
    ...Object.keys(localNode),
    ...Object.keys(remoteNode),
  ]);

  for (const k of [...allKeys].sort()) {
    if (k === "id" || k === "provenance" || k === "commentAnchors") continue;
    const bv = baseNode && Object.prototype.hasOwnProperty.call(baseNode, k) ? /** @type {any} */ (baseNode)[k] : MISSING;
    const lv = Object.prototype.hasOwnProperty.call(localNode, k) ? /** @type {any} */ (localNode)[k] : MISSING;
    const rv = Object.prototype.hasOwnProperty.call(remoteNode, k) ? /** @type {any} */ (remoteNode)[k] : MISSING;
    const unchanged = bv !== MISSING && deepEqual(bv, lv) && deepEqual(bv, rv);
    const merged = unchanged ? copyUnchanged(bv, [k]) : mergeNestedValue(bv, lv, rv, [k], ctx);
    if (merged !== MISSING) {
      out[k] = merged;
    }
  }

  const mergedAnchors = mergeStringSet(baseNode?.commentAnchors, localNode.commentAnchors, remoteNode.commentAnchors);
  if (mergedAnchors !== undefined) out.commentAnchors = mergedAnchors;

  // Build merged provenance deterministically
  const hasAnyProv = bProv !== undefined || lProv !== undefined || rProv !== undefined || protectedHumanProps.size > 0 || mergedLocked;
  if (hasAnyProv) {
    /** @type {NodeProvenance} */
    const nextProv = {};
    if (acceptedHuman.value) {
      nextProv.lastEditedBy = "human";
    } else if (acceptedAi.value) {
      nextProv.lastEditedBy = "ai";
    } else if (bProv?.lastEditedBy !== undefined) {
      nextProv.lastEditedBy = bProv.lastEditedBy;
    } else {
      // Both inserted without base, pick deterministically
      const cmp = compareOrderTuple(lLamport, lPeer, lProv?.lastEditedBy ?? "", rLamport, rPeer, rProv?.lastEditedBy ?? "");
      const winner = cmp >= 0 ? lProv : rProv;
      if (winner?.lastEditedBy !== undefined) nextProv.lastEditedBy = winner.lastEditedBy;
    }
    if (mergedLocked || bProv?.lockedByUser !== undefined || lProv?.lockedByUser !== undefined || rProv?.lockedByUser !== undefined) {
      nextProv.lockedByUser = mergedLocked;
    }
    if (protectedHumanProps.size > 0) {
      nextProv.humanEditedProps = [...protectedHumanProps].sort();
    }
    const maxLamport = Math.max(bLamport, lLamport, rLamport);
    if (bProv?.lamport !== undefined || lProv?.lamport !== undefined || rProv?.lamport !== undefined) {
      nextProv.lamport = maxLamport;
    }
    // Symmetric peer selection: highest (lamport, peer) among base/local/remote
    const candidates = [
      { l: bLamport, p: bPeer, has: bProv?.peer !== undefined },
      { l: lLamport, p: lPeer, has: lProv?.peer !== undefined },
      { l: rLamport, p: rPeer, has: rProv?.peer !== undefined },
    ].filter(c => c.has);
    if (candidates.length > 0) {
      candidates.sort((a, b) => compareOrderTuple(b.l, b.p, "", a.l, a.p, ""));
      nextProv.peer = candidates[0].p;
    }
    out.provenance = nextProv;
  }

  return /** @type {UINode} */ (out);
}

/**
 * Find the nearest surviving ancestor of `nodeId` in `baseNodes`, falling back to `rootId`.
 * @param {string} nodeId
 * @param {Record<string, UINode>} baseNodes
 * @param {Record<string, UINode>} mergedNodes
 * @param {string} rootId
 * @param {Set<string>} [exclude]
 * @returns {string}
 */
function findFallbackParent(nodeId, baseNodes, mergedNodes, rootId, exclude = new Set()) {
  const visited = new Set([nodeId]);
  let curr = baseNodes[nodeId]?.parentId ?? null;
  while (curr !== null && !visited.has(curr)) {
    visited.add(curr);
    if (
      Object.prototype.hasOwnProperty.call(mergedNodes, curr) &&
      !exclude.has(curr) &&
      CONTAINER_TYPE_SET.has(mergedNodes[curr].type)
    ) {
      return curr;
    }
    curr = baseNodes[curr]?.parentId ?? null;
  }
  return rootId;
}

/**
 * Break any cycles in `mergedNodes` deterministically using `(lamport, peer, nodeId)` ordering.
 * In each cycle, the node with the lowest `(lamport, peer, nodeId)` loses its move and reverts
 * to its nearest valid ancestor in `baseNodes` (falling back to `rootId`).
 * @param {Record<string, UINode>} mergedNodes
 * @param {Record<string, UINode>} baseNodes
 * @param {string} rootId
 */
function repairTreeAndBreakCycles(mergedNodes, baseNodes, rootId) {
  // 1. Ensure root has parentId === null and all other nodes point to an existing container parent
  if (mergedNodes[rootId]) {
    mergedNodes[rootId].parentId = null;
  }
  for (const id of Object.keys(mergedNodes).sort()) {
    if (id === rootId) continue;
    const node = mergedNodes[id];
    if (
      typeof node.parentId !== "string" ||
      !Object.prototype.hasOwnProperty.call(mergedNodes, node.parentId) ||
      !CONTAINER_TYPE_SET.has(mergedNodes[node.parentId].type)
    ) {
      node.parentId = findFallbackParent(id, baseNodes, mergedNodes, rootId);
    }
  }

  // 2. Iteratively detect and break cycles deterministically
  let guard = Object.keys(mergedNodes).length + 1;
  while (guard-- > 0) {
    /** @type {string[] | null} */
    let foundCycle = null;
    const sortedIds = Object.keys(mergedNodes).sort();

    for (const startId of sortedIds) {
      /** @type {Map<string, number>} */
      const indexMap = new Map();
      /** @type {string[]} */
      const chain = [];
      let curr = startId;
      while (curr !== null && curr !== rootId && Object.prototype.hasOwnProperty.call(mergedNodes, curr)) {
        const seenIdx = indexMap.get(curr);
        if (seenIdx !== undefined) {
          foundCycle = chain.slice(seenIdx);
          break;
        }
        indexMap.set(curr, chain.length);
        chain.push(curr);
        curr = mergedNodes[curr].parentId;
      }
      if (foundCycle) break;
    }

    if (!foundCycle) break;

    // Pick the lowest (lamport, peer, nodeId) node in the cycle to revert its move
    const cycleSet = new Set(foundCycle);
    let loserId = foundCycle[0];
    for (let i = 1; i < foundCycle.length; i++) {
      const candId = foundCycle[i];
      const loser = mergedNodes[loserId];
      const cand = mergedNodes[candId];
      const cmp = compareOrderTuple(
        cand.provenance?.lamport ?? 0,
        cand.provenance?.peer ?? "",
        cand.id,
        loser.provenance?.lamport ?? 0,
        loser.provenance?.peer ?? "",
        loser.id
      );
      if (cmp < 0) loserId = candId;
    }

    mergedNodes[loserId].parentId = findFallbackParent(loserId, baseNodes, mergedNodes, rootId, cycleSet);
  }
}

/**
 * Merge two node maps against a common base node map.
 * @param {Record<string, UINode>} baseNodes
 * @param {Record<string, UINode>} localNodes
 * @param {Record<string, UINode>} remoteNodes
 * @param {string} rootId
 * @returns {Record<string, UINode>}
 */
function mergeNodeMaps(baseNodes, localNodes, remoteNodes, rootId) {
  const allIds = new Set([
    ...Object.keys(baseNodes),
    ...Object.keys(localNodes),
    ...Object.keys(remoteNodes),
  ]);

  /** @type {Record<string, UINode>} */
  const merged = {};

  for (const id of [...allIds].sort()) {
    const inB = Object.prototype.hasOwnProperty.call(baseNodes, id);
    const inL = Object.prototype.hasOwnProperty.call(localNodes, id);
    const inR = Object.prototype.hasOwnProperty.call(remoteNodes, id);

    if (inB && inL && inR) {
      merged[id] = mergeNode(baseNodes[id], localNodes[id], remoteNodes[id]);
    } else if (!inB && inL && !inR) {
      merged[id] = deepClone(localNodes[id]);
    } else if (!inB && !inL && inR) {
      merged[id] = deepClone(remoteNodes[id]);
    } else if (!inB && inL && inR) {
      merged[id] = mergeNode(null, localNodes[id], remoteNodes[id]);
    } else if (inB && inL && !inR) {
      // Delete-vs-keep/edit conflict: root, locked nodes, or edited nodes survive
      const bNode = baseNodes[id];
      const lNode = localNodes[id];
      if (id === rootId || bNode.provenance?.lockedByUser === true || lNode.provenance?.lockedByUser === true || nodeEditedFromBase(bNode, lNode)) {
        merged[id] = deepClone(lNode);
      }
    } else if (inB && !inL && inR) {
      // Symmetric delete-vs-keep/edit conflict
      const bNode = baseNodes[id];
      const rNode = remoteNodes[id];
      if (id === rootId || bNode.provenance?.lockedByUser === true || rNode.provenance?.lockedByUser === true || nodeEditedFromBase(bNode, rNode)) {
        merged[id] = deepClone(rNode);
      }
    } else if (inB && !inL && !inR) {
      // Both deleted (except rootId which can never be deleted)
      if (id === rootId) {
        merged[id] = deepClone(baseNodes[id]);
      }
    }
  }

  repairTreeAndBreakCycles(merged, baseNodes, rootId);
  return sortObjectKeys(merged);
}

/**
 * Deterministic 3-way merge of two component definitions against a common base.
 * @param {ComponentDef | null} baseComp
 * @param {ComponentDef} localComp
 * @param {ComponentDef} remoteComp
 * @returns {ComponentDef}
 */
function mergeComponent(baseComp, localComp, remoteComp) {
  const rootId = baseComp?.rootId ?? localComp.rootId;
  const nodes = mergeNodeMaps(baseComp?.nodes ?? {}, localComp.nodes, remoteComp.nodes, rootId);
  const ctx = {
    isLocked: false,
    protectedHumanProps: new Set(),
    lHuman: false,
    rHuman: false,
    lAi: false,
    rAi: false,
    lLamport: 0,
    rLamport: 0,
    lPeer: "",
    rPeer: "",
    acceptedHuman: { value: false },
    acceptedAi: { value: false },
  };
  const name = mergeAtomicField(baseComp?.name ?? MISSING, localComp.name ?? MISSING, remoteComp.name ?? MISSING, "name", ctx);
  const defaultVariant = mergeAtomicField(
    baseComp?.defaultVariant ?? MISSING,
    localComp.defaultVariant ?? MISSING,
    remoteComp.defaultVariant ?? MISSING,
    "defaultVariant",
    ctx
  );
  const variants = mergeNestedValue(
    baseComp?.variants ?? MISSING,
    localComp.variants ?? MISSING,
    remoteComp.variants ?? MISSING,
    ["variants"],
    ctx
  );

  /** @type {ComponentDef} */
  const out = {
    id: localComp.id,
    ...(name !== MISSING ? { name: /** @type {string} */ (name) } : {}),
    rootId,
    nodes,
    ...(variants !== MISSING ? { variants: /** @type {Record<string, Record<string, NodeOverride>>} */ (variants) } : {}),
    ...(defaultVariant !== MISSING ? { defaultVariant: /** @type {string} */ (defaultVariant) } : {}),
  };
  return out;
}

/**
 * Deterministically merge `local` and `remote` UI-AST documents against a common `base`.
 * - Pure & non-mutating.
 * - Commutative: `mergeUiAst(base, local, remote)` deeply equals `mergeUiAst(base, remote, local)`.
 * - Idempotent: `mergeUiAst(base, merged, merged)` deeply equals `merged`.
 * - Protects `lockedByUser` nodes and `humanEditedProps` from conflicting AI edits.
 * - Breaks concurrent move cycles deterministically via `(lamport, peer, nodeId)`.
 * - Always validates and returns a valid `UiAstDocument`.
 * @param {UiAstDocument} base
 * @param {UiAstDocument} local
 * @param {UiAstDocument} remote
 * @param {ValidationOptions} [options]
 * @returns {UiAstDocument}
 */
export function mergeUiAst(base, local, remote, options = {}) {
  // A side that did not change is often the base itself: check each document once.
  for (const doc of new Set([base, local, remote])) assertValidUiAst(doc, options);

  const docCtx = {
    isLocked: false,
    protectedHumanProps: new Set(),
    lHuman: false,
    rHuman: false,
    lAi: false,
    rAi: false,
    lLamport: 0,
    rLamport: 0,
    lPeer: "",
    rPeer: "",
    acceptedHuman: { value: false },
    acceptedAi: { value: false },
  };

  const width = /** @type {number} */ (mergeAtomicField(base.width, local.width, remote.width, "width", docCtx));
  const height = /** @type {number} */ (mergeAtomicField(base.height, local.height, remote.height, "height", docCtx));
  const tokensRef = mergeAtomicField(
    base.tokensRef ?? MISSING,
    local.tokensRef ?? MISSING,
    remote.tokensRef ?? MISSING,
    "tokensRef",
    docCtx
  );
  const tokens = mergeNestedValue(
    base.tokens ?? MISSING,
    local.tokens ?? MISSING,
    remote.tokens ?? MISSING,
    ["tokens"],
    docCtx
  );

  // Merge components map
  const compIds = new Set([
    ...Object.keys(base.components),
    ...Object.keys(local.components),
    ...Object.keys(remote.components),
  ]);
  /** @type {Record<string, ComponentDef>} */
  const components = {};
  for (const cid of [...compIds].sort()) {
    const inB = Object.prototype.hasOwnProperty.call(base.components, cid);
    const inL = Object.prototype.hasOwnProperty.call(local.components, cid);
    const inR = Object.prototype.hasOwnProperty.call(remote.components, cid);
    if (inB && inL && inR) {
      components[cid] = mergeComponent(base.components[cid], local.components[cid], remote.components[cid]);
    } else if (!inB && inL && !inR) {
      components[cid] = deepClone(local.components[cid]);
    } else if (!inB && !inL && inR) {
      components[cid] = deepClone(remote.components[cid]);
    } else if (!inB && inL && inR) {
      components[cid] = mergeComponent(null, local.components[cid], remote.components[cid]);
    } else if (inB && inL && !inR) {
      if (!deepEqual(base.components[cid], local.components[cid])) {
        components[cid] = deepClone(local.components[cid]);
      }
    } else if (inB && !inL && inR) {
      if (!deepEqual(base.components[cid], remote.components[cid])) {
        components[cid] = deepClone(remote.components[cid]);
      }
    }
  }

  const nodes = mergeNodeMaps(base.nodes, local.nodes, remote.nodes, base.rootId);

  // Preserve referential integrity: if any surviving instance (in document nodes or
  // in surviving components, transitively) or component `defaultVariant` references
  // a component or variant deleted by the other side, restore it deterministically.
  let restoredAny = true;
  while (restoredAny) {
    restoredAny = false;
    for (const cid of Object.keys(components).sort()) {
      const comp = components[cid];
      if (typeof comp.defaultVariant === "string") {
        if (!comp.variants || !Object.prototype.hasOwnProperty.call(comp.variants, comp.defaultVariant)) {
          const vSrc =
            base.components[cid]?.variants?.[comp.defaultVariant] ??
            local.components[cid]?.variants?.[comp.defaultVariant] ??
            remote.components[cid]?.variants?.[comp.defaultVariant];
          if (vSrc !== undefined) {
            comp.variants = sortObjectKeys({ ...comp.variants, [comp.defaultVariant]: deepClone(vSrc) });
            restoredAny = true;
          }
        }
      }
    }
    /** @type {UINode[]} */
    const allNodes = Object.values(nodes);
    for (const cid of Object.keys(components).sort()) {
      for (const cn of Object.values(components[cid].nodes)) {
        allNodes.push(cn);
      }
    }
    for (const n of allNodes) {
      if (n.type !== "instance" || typeof n.componentId !== "string") continue;
      const cid = n.componentId;
      if (!Object.prototype.hasOwnProperty.call(components, cid)) {
        const src = base.components[cid] ?? local.components[cid] ?? remote.components[cid];
        if (src) {
          components[cid] = deepClone(src);
          restoredAny = true;
        }
      }
      const comp = components[cid];
      if (comp && typeof n.variant === "string") {
        if (!comp.variants || !Object.prototype.hasOwnProperty.call(comp.variants, n.variant)) {
          const vSrc =
            base.components[cid]?.variants?.[n.variant] ??
            local.components[cid]?.variants?.[n.variant] ??
            remote.components[cid]?.variants?.[n.variant];
          if (vSrc !== undefined) {
            comp.variants = sortObjectKeys({ ...comp.variants, [n.variant]: deepClone(vSrc) });
            restoredAny = true;
          }
        }
      }
    }
  }

  /** @type {UiAstDocument} */
  const merged = {
    schema: UI_AST_SCHEMA,
    rootId: base.rootId,
    width,
    height,
    ...(tokensRef !== MISSING ? { tokensRef: /** @type {string} */ (tokensRef) } : {}),
    ...(tokens !== MISSING ? { tokens: /** @type {Record<string, string>} */ (tokens) } : {}),
    components: sortObjectKeys(components),
    nodes,
  };

  assertValidUiAst(merged, options);
  return merged;
}
