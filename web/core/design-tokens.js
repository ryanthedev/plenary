// @ts-check
// Board design tokens without a page: their category, editable shadow layers, and the two exports (CSS and W3C DTCG JSON).
import { hexToRgba } from "../../packages/core/color.js";
import { validateToken } from "../../packages/core/ui-ast-emit.js";
import { isValidCssColor, isValidCssLength, isValidCssShadow } from "../../packages/core/ui-ast.js";

/** @typedef {"color" | "spacing" | "radius" | "typography" | "shadow" | "other"} TokenCategory */
/** @typedef {{ inset: boolean, x: string, y: string, blur: string, spread: string, color: string }} ShadowLayer */

/** The categories in the order they are shown, each with what a new token of it starts as. */
export const TOKEN_CATEGORIES = Object.freeze(/** @type {{ id: TokenCategory, title: string, prefix: string, sample: string }[]} */ ([
  { id: "color", title: "Colors", prefix: "--color-", sample: "#3B48E8" },
  { id: "spacing", title: "Spacing", prefix: "--space-", sample: "16px" },
  { id: "radius", title: "Radius", prefix: "--radius-", sample: "8px" },
  { id: "typography", title: "Typography", prefix: "--font-", sample: "16px" },
  { id: "shadow", title: "Shadows", prefix: "--shadow-", sample: "0 2px 8px 0 rgba(0, 0, 0, 0.2)" },
  { id: "other", title: "Other", prefix: "--", sample: "" },
]));

const VAR_RE = /^var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,\s*(.+))?\)$/;
const NUMBER_RE = /^-?(?:\d+|\d*\.\d+)$/;

/**
 * Which part of the design system a `--*` token belongs to. The value decides where it can: a length is never a color,
 * whatever its name says.
 * @param {string} name @param {string} value @returns {TokenCategory}
 */
export function tokenCategory(name, value) {
  const n = name.toLowerCase(), v = String(value).trim();
  const alias = v.startsWith("var("), literal = alias ? "" : v;
  if (literal && isValidCssShadow(literal)) return "shadow";
  if (literal && isValidCssColor(literal)) return "color";
  const size = literal !== "" && (isValidCssLength(literal) || NUMBER_RE.test(literal));
  if (!size) {
    if (/shadow|elevation/.test(n) && !n.includes("color")) return "shadow";
    if (/color|bg|fg|background|foreground|surface|border|accent|gradient/.test(n) && !/radius|space|gap|pad|width/.test(n)) return "color";
  }
  if (/radius|round/.test(n)) return "radius";
  if (/font|text|type|line-height|leading|tracking|letter|weight/.test(n)) return "typography";
  if (/space|spacing|gap|pad|margin|inset/.test(n)) return "spacing";
  return "other";
}

/** The `--*` string entries of a board's token object: not DESIGN.md, nor anything else kept beside them. @param {unknown} tokens @returns {[string, string][]} */
export function tokenEntries(tokens) {
  if (!tokens || typeof tokens !== "object" || Array.isArray(tokens)) return [];
  return /** @type {[string, string][]} */ (Object.entries(tokens).filter(([k, v]) => k.startsWith("--") && typeof v === "string"));
}

/** @param {string} value @returns {string[]} the parts between the commas that are in no parentheses */
function splitLayers(value) {
  const out = [];
  let depth = 0, start = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "(") depth++;
    else if (value[i] === ")") depth--;
    else if (value[i] === "," && depth === 0) { out.push(value.slice(start, i).trim()); start = i + 1; }
  }
  out.push(value.slice(start).trim());
  return out;
}

/** @param {string} value @returns {ShadowLayer[] | null} null when it isn't a CSS shadow */
export function parseShadow(value) {
  if (!isValidCssShadow(value)) return null;
  return splitLayers(value).map(layer => {
    const parts = layer.split(/ +/), inset = parts[0] === "inset";
    if (inset) parts.shift();
    let n = 0;
    while (n < parts.length && n < 4 && isValidCssLength(parts[n]) && !parts[n].startsWith("var(")) n++;
    const [x, y, blur = "0", spread = "0"] = parts.slice(0, n);
    return { inset, x, y, blur, spread, color: parts.slice(n).join(" ") };
  });
}

/** @param {readonly ShadowLayer[]} layers @returns {string} */
export function formatShadow(layers) {
  return layers.map(l => `${l.inset ? "inset " : ""}${l.x} ${l.y} ${l.blur} ${l.spread} ${l.color}`).join(", ");
}

/** The board's tokens as one `:root` rule. Throws on a token that isn't safe CSS. @param {unknown} tokens @returns {string} */
export function tokensToCss(tokens) {
  const entries = tokenEntries(tokens);
  if (!entries.length) throw new Error("There are no tokens to export");
  return `:root {\n${entries.map(([name, value]) => {
    validateToken(name, value);
    return `  ${name}: ${value.trim()};`;
  }).join("\n")}\n}\n`;
}

/** @type {Record<string, string>} the color keywords a token may be that CSS gives a fixed color */
const NAMED = {
  transparent: "#00000000", black: "#000000", white: "#ffffff", gray: "#808080", grey: "#808080", red: "#ff0000", green: "#008000",
  blue: "#0000ff", yellow: "#ffff00", orange: "#ffa500", purple: "#800080", pink: "#ffc0cb", cyan: "#00ffff", magenta: "#ff00ff",
  teal: "#008080", indigo: "#4b0082", violet: "#ee82ee", navy: "#000080", maroon: "#800000", olive: "#808000", lime: "#00ff00",
  aqua: "#00ffff", silver: "#c0c0c0", gold: "#ffd700", coral: "#ff7f50", crimson: "#dc143c",
};

/** @param {string} angle @returns {number} degrees */
function degrees(angle) {
  const n = parseFloat(angle);
  return angle.endsWith("turn") ? n * 360 : angle.endsWith("rad") ? n * 180 / Math.PI : n;
}

/** @param {string} value a CSS color the board accepts @returns {{ r: number, g: number, b: number, a: number } | null} channels from 0 to 1 */
function srgb(value) {
  const s = value.trim().toLowerCase(), hex = hexToRgba(Object.hasOwn(NAMED, s) ? NAMED[s] : s.startsWith("#") ? s : "");
  if (hex) return { r: hex.r / 255, g: hex.g / 255, b: hex.b / 255, a: hex.a };
  const call = /^(rgb|hsl)a?\((.+)\)$/.exec(s);
  if (!call) return null;
  const args = call[2].split(",").map(x => x.trim()), a = args[3] === undefined ? 1 : Number(args[3]);
  const clamp = (/** @type {number} */ n) => Math.min(1, Math.max(0, n));
  if (call[1] === "rgb") {
    const [r, g, b] = args.map(x => clamp(parseFloat(x) / (x.endsWith("%") ? 100 : 255)));
    return { r, g, b, a };
  }
  const h = ((degrees(args[0]) % 360) + 360) % 360, sat = clamp(parseFloat(args[1]) / 100), light = clamp(parseFloat(args[2]) / 100);
  const f = (/** @type {number} */ n) => { const k = (n + h / 30) % 12; return light - sat * Math.min(light, 1 - light) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return { r: f(0), g: f(8), b: f(4), a };
}

/**
 * The board's tokens as a W3C Design Tokens document (format 2025.10): one group per category, every token with its `$type`.
 * What the format cannot say (an `em` or `%` length, a gradient, `currentcolor`) is listed in `skipped`, for the caller to show.
 * Throws when nothing can be exported.
 * @param {unknown} tokens
 * @returns {{ document: Record<string, Record<string, { $type: string, $value: any }>>, skipped: { name: string, reason: string }[] }}
 */
export function tokensToDtcg(tokens) {
  const entries = new Map(tokenEntries(tokens));
  if (!entries.size) throw new Error("There are no tokens to export");
  /** @type {Map<string, { category: TokenCategory, $type: string, $value: any } | Error>} */
  const done = new Map();
  /** @type {Set<string>} */
  const running = new Set();

  /** A token's typed value, or why it has none. @param {string} name @returns {{ category: TokenCategory, $type: string, $value: any }} */
  function token(name) {
    const known = done.get(name);
    if (known instanceof Error) throw known;
    if (known) return known;
    const value = entries.get(name);
    if (value === undefined) throw new Error(`refers to ${name}, which isn't defined`);
    if (running.has(name)) throw new Error("refers to itself");
    running.add(name);
    try {
      validateToken(name, value);
      const result = typed(name, value.trim());
      done.set(name, result);
      return result;
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      done.set(name, failure);
      throw failure;
    } finally { running.delete(name); }
  }

  /** @param {string} name */
  const reference = name => `{${token(name).category}.${name.slice(2)}}`;

  /** @param {string} value */
  function color(value) {
    const alias = VAR_RE.exec(value);
    if (alias) {
      if (!entries.has(alias[1]) && alias[2]) return color(alias[2].trim());
      if (token(alias[1]).$type !== "color") throw new Error(`refers to ${alias[1]}, which isn't a color`);
      return reference(alias[1]);
    }
    const c = srgb(value);
    if (!c) throw new Error(`"${value}" has no fixed color`);
    const round = (/** @type {number} */ n) => Number(n.toFixed(4)), byte = (/** @type {number} */ n) => Math.round(n * 255).toString(16).padStart(2, "0");
    return { colorSpace: "srgb", components: [round(c.r), round(c.g), round(c.b)], alpha: round(c.a), hex: `#${byte(c.r)}${byte(c.g)}${byte(c.b)}` };
  }

  /** @param {string} value */
  function dimension(value) {
    const m = /^(-?(?:\d+|\d*\.\d+))(px|rem)?$/.exec(value);
    if (!m || (!m[2] && Number(m[1]) !== 0)) throw new Error(`"${value}" isn't in px or rem, the only units the format has`);
    return { value: Number(m[1]), unit: m[2] ?? "px" };
  }

  /** @param {string} name @param {string} value @returns {{ category: TokenCategory, $type: string, $value: any }} */
  function typed(name, value) {
    const category = tokenCategory(name, value), alias = VAR_RE.exec(value);
    if (alias) {
      if (!entries.has(alias[1]) && alias[2]) return { ...typed(name, alias[2].trim()), category };
      return { category, $type: token(alias[1]).$type, $value: reference(alias[1]) };
    }
    const layers = parseShadow(value);
    if (layers) {
      const values = layers.map(l => ({ color: color(l.color), offsetX: dimension(l.x), offsetY: dimension(l.y), blur: dimension(l.blur), spread: dimension(l.spread), inset: l.inset }));
      return { category, $type: "shadow", $value: values.length === 1 ? values[0] : values };
    }
    if (isValidCssColor(value)) return { category, $type: "color", $value: color(value) };
    const weight = /weight/i.test(name);
    if (NUMBER_RE.test(value)) {
      if (weight && Number(value) >= 1 && Number(value) <= 1000) return { category, $type: "fontWeight", $value: Number(value) };
      if (Number(value) === 0 && (category === "spacing" || category === "radius")) return { category, $type: "dimension", $value: dimension(value) };
      return { category, $type: "number", $value: Number(value) };
    }
    if (isValidCssLength(value)) return { category, $type: "dimension", $value: dimension(value) };
    if (value.includes("(")) throw new Error("a gradient has no angle in the format");
    if (weight) {
      if (!/^(normal|bold)$/.test(value)) throw new Error(`"${value}" isn't a font weight`);
      return { category, $type: "fontWeight", $value: value };
    }
    if (category !== "typography") throw new Error(`"${value}" has no type in the format`);
    const families = value.split(",").map(x => x.trim().replace(/^(["'])(.*)\1$/, "$2")).filter(Boolean);
    if (!families.length) throw new Error("names no font");
    return { category, $type: "fontFamily", $value: families.length === 1 ? families[0] : families };
  }

  /** @type {Record<string, Record<string, { $type: string, $value: any }>>} */
  const document = {};
  /** @type {{ name: string, reason: string }[]} */
  const skipped = [];
  for (const name of entries.keys()) {
    try {
      const { category, $type, $value } = token(name);
      (document[category] ??= Object.create(null))[name.slice(2)] = { $type, $value };
    } catch (error) { skipped.push({ name, reason: error instanceof Error ? error.message : String(error) }); }
  }
  if (skipped.length === entries.size) throw new Error(`No token fits the W3C format: ${skipped[0].name} ${skipped[0].reason}`);
  return { document, skipped };
}
