// @ts-check
// Deterministic emitters for Constrained UI-AST v1:
// 1. Standalone zero-JavaScript HTML + CSS with `data-node-id` attributes and resolved token CSS custom properties.
// 2. Idiomatic React JSX + Tailwind CSS classes for code handoff.
// Zero external dependencies, no Node imports, QuickJS-clean.

import { ICONS } from "./icon-registry.js";
import {
  isValidCssShadow,
  isIconName,
  resolveUiAst,
  buildChildrenMap,
  isValidTokenName,
  isValidCssColor,
  isValidCssLength,
  isValidCssFill,
} from "./ui-ast.js";

export { isValidCssShadow };

/** @param {Record<string, unknown>} props @returns {string[]} */
function iconPaths(props) {
  if (Array.isArray(props.paths)) return props.paths;
  if (typeof props.path === "string") return [props.path];
  return isIconName(props.name) ? [ICONS[props.name]] : [];
}

/**
 * @typedef {import("./ui-ast.js").UiAstDocument} UiAstDocument
 * @typedef {import("./ui-ast.js").UINode} UINode
 * @typedef {import("./ui-ast.js").NodeLayout} NodeLayout
 * @typedef {import("./ui-ast.js").NodeStyle} NodeStyle
 * @typedef {import("./ui-ast.js").BorderSide} BorderSide
 * @typedef {import("./ui-ast.js").LinearGradientDef} LinearGradientDef
 * @typedef {import("./ui-ast.js").ValidationOptions} ValidationOptions
 */

/**
 * @typedef {ValidationOptions & {
 *   tokens?: Record<string, string>,
 *   title?: string,
 *   componentName?: string,
 * }} EmitOptions
 */

const UNSAFE_TOKEN_RE = /@import|url\(|expression\(|javascript:|vbscript:|behavior:|-moz-binding|\/\*|\*\/|[<>;{}\\]/i;
const SAFE_COMPONENT_NAME_RE = /^[A-Z][A-Za-z0-9_]*$/;

/**
 * @param {string} s
 * @returns {boolean}
 */
function hasControlChar(s) {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Context-aware escaping helpers
// ---------------------------------------------------------------------------

/**
 * Escape text for HTML body content.
 * @param {string} s
 * @returns {string}
 */
function escapeHtmlText(s) {
  if (!/[&<>"']/.test(s)) return s;
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Escape a string for an HTML double-quoted attribute value.
 * @param {string} s
 * @returns {string}
 */
function escapeHtmlAttr(s) {
  return escapeHtmlText(s);
}

/**
 * Escape text for safe JSX text content.
 * Uses a JSX string expression `{"..."}` whenever braces, angle brackets, quotes, or newlines appear.
 * @param {string} s
 * @returns {string}
 */
function escapeJsxText(s) {
  if (s.length === 0) return "";
  if (/[{}<>&"'\r\n]/.test(s) || s.trim() !== s) {
    return "{" + JSON.stringify(s) + "}";
  }
  return s;
}

/**
 * Format a JSX attribute assignment (`name="val"` or `name={"val"}` when special chars exist).
 * @param {string} name
 * @param {string} value
 * @returns {string}
 */
function formatJsxAttr(name, value) {
  if (/["\r\n\\<>]/.test(value)) {
    return name + "={" + JSON.stringify(value) + "}";
  }
  return name + '="' + value + '"';
}

/**
 * Build a deterministic, safe CSS class selector suffix for a nodeId.
 * @param {string} nodeId
 * @returns {string}
 */
export function cssClassForNode(nodeId) {
  return "ui-n-" + nodeId.replace(/[^A-Za-z0-9_-]/g, "_");
}

// ---------------------------------------------------------------------------
// CSS formatting helpers (deterministic, canonical)
// ---------------------------------------------------------------------------

/**
 * @param {number | string} v
 * @returns {string}
 */
function formatLength(v) {
  if (typeof v === "number") return v === 0 ? "0" : v + "px";
  return v.trim();
}

/**
 * @param {string | LinearGradientDef} fill
 * @returns {string}
 */
function formatFill(fill) {
  if (typeof fill === "string") return fill.trim();
  const anglePart = fill.angle !== undefined
    ? (typeof fill.angle === "number" ? fill.angle + "deg" : fill.angle.trim()) + ", "
    : "";
  const stopsPart = fill.stops
    .map(st => st.position !== undefined ? st.color.trim() + " " + formatLength(st.position) : st.color.trim())
    .join(", ");
  return "linear-gradient(" + anglePart + stopsPart + ")";
}

/**
 * @param {BorderSide} side
 * @returns {string}
 */
function formatBorderSide(side) {
  return formatLength(side.width) + " " + (side.style ?? "solid") + " " + side.color.trim();
}

/**
 * @param {number | string} track
 * @returns {string}
 */
function formatGridTrack(track) {
  if (typeof track === "number") return "repeat(" + track + ", minmax(0, 1fr))";
  return track.trim();
}

/**
 * @param {string} align
 * @returns {string}
 */
function mapAlignCss(align) {
  if (align === "start") return "flex-start";
  if (align === "end") return "flex-end";
  return align;
}

/**
 * @param {string} justify
 * @returns {string}
 */
function mapJustifyCss(justify) {
  switch (justify) {
    case "start": return "flex-start";
    case "end": return "flex-end";
    case "between": return "space-between";
    case "around": return "space-around";
    case "evenly": return "space-evenly";
    default: return justify;
  }
}

/** @param {string} k @param {unknown} val */
export function validateToken(k, val) {
  if (!isValidTokenName(k)) {
    throw new Error("Invalid CSS token name: " + k);
  }
  if (typeof val !== "string" || !val.trim() || hasControlChar(val) || UNSAFE_TOKEN_RE.test(val)) {
    throw new Error("Invalid CSS token value for " + k);
  }
  if (
    !isValidCssShadow(val) &&
    !isValidCssColor(val) &&
    !isValidCssLength(val) &&
    !isValidCssFill(val) &&
    !/^-?\d+(?:\.\d+)?$/.test(val.trim()) &&
    !/^[A-Za-z0-9\s,'"-]+$/.test(val.trim())
  ) {
    throw new Error("Disallowed CSS token value for " + k);
  }
}

/** @param {unknown} raw @returns {Record<string, string>} */
export function extractDesignTokens(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  /** @type {Record<string,string>} */
  const tokens = {};
  /** @param {object} group @param {string[]} path */
  function walk(group, path) {
    for (const [name, value] of Object.entries(group)) {
      if (name === "__proto__" || name === "constructor" || name === "prototype") continue;
      if (!path.length && name === "designMd") continue;   // the DESIGN.md text lives beside the tokens
      if (value && typeof value === "object" && !Array.isArray(value)) { walk(value, [...path, name]); continue; }
      if (typeof value !== "string") continue;
      const slug = [...path, name].join("-").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
      const key = !path.length && isValidTokenName(name) ? name : "--" + slug;
      const text = value.trim();
      try {
        validateToken(key, text);
        tokens[key] = text;
      } catch {
        // Unsupported leaves do not invalidate neighboring tokens.
      }
    }
  }
  walk(raw, []);
  return tokens;
}

/**
 * Resolve & validate merged tokens from `doc.tokens` and `options.tokens`.
 * @param {UiAstDocument} doc
 * @param {EmitOptions} options
 * @returns {Array<[string, string]>}
 */
function resolveTokens(doc, options) {
  /** @type {Record<string, string>} */
  const merged = {};
  const sources = [doc.tokens, options.tokens];
  for (const src of sources) {
    if (!src) continue;
    if (typeof src !== "object" || Array.isArray(src)) {
      throw new Error("Invalid tokens map: expected plain object");
    }
    for (const k of Object.getOwnPropertyNames(src)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") {
        throw new Error("Forbidden prototype key in tokens: " + k);
      }
      const val = src[k];
      validateToken(k, val);
      merged[k] = val.trim();
    }
  }
  return Object.keys(merged)
    .sort()
    .map(k => [k, merged[k]]);
}

/**
 * Emit `:root { ... }` CSS block for resolved tokens.
 * @param {Array<[string, string]>} tokens
 * @returns {string}
 */
function emitTokensCss(tokens) {
  if (tokens.length === 0) return "";
  const lines = tokens.map(([k, v]) => "  " + k + ": " + v + ";");
  return ":root {\n" + lines.join("\n") + "\n}\n";
}

/**
 * Determine whether `node` is a direct in-flow flex item of its parent, and if so
 * return the parent's main axis ("horizontal" | "vertical"), else null.
 * @param {UINode} node
 * @param {UiAstDocument} doc
 * @returns {"horizontal" | "vertical" | null}
 */
function getParentFlexAxis(node, doc) {
  if (!node.parentId) return null;
  if (node.layout?.position === "absolute") return null;
  const parent = doc.nodes[node.parentId];
  if (!parent) return null;
  const pLayout = parent.layout ?? {};
  const pDisplay =
    pLayout.display ??
    (parent.type === "grid"
      ? "grid"
      : parent.type === "artboard" || parent.type === "box"
        ? "flex"
        : parent.type === "button" || parent.type === "badge" || parent.type === "avatar"
          ? "inline-flex"
          : "block");
  if (pDisplay !== "flex" && pDisplay !== "inline-flex") return null;
  const pDir =
    pLayout.direction ??
    (parent.type === "artboard" || parent.type === "box" ? "column" : "row");
  return pDir === "row" || pDir === "row-reverse" ? "horizontal" : "vertical";
}

/**
 * Compute canonical CSS declarations for a resolved UINode.
 * @param {UINode} node
 * @param {UiAstDocument} doc
 * @returns {Array<[string, string]>}
 */
function computeNodeCssDecls(node, doc) {
  /** @type {Array<[string, string]>} */
  const decls = [];
  const layout = node.layout ?? {};
  const style = node.style ?? {};
  const props = node.props ?? {};

  // Visibility
  if (node.visible === false) {
    decls.push(["display", "none"]);
  } else if (layout.display) {
    decls.push(["display", layout.display]);
  } else if (node.type === "grid") {
    decls.push(["display", "grid"]);
  } else if (node.type === "artboard" || node.type === "box") {
    decls.push(["display", "flex"]);
  } else if (node.type === "button" || node.type === "badge" || node.type === "avatar") {
    decls.push(["display", "inline-flex"]);
  }

  // Layout
  if (layout.direction) {
    decls.push(["flex-direction", layout.direction]);
  } else if (node.type === "artboard" || node.type === "box") {
    decls.push(["flex-direction", "column"]);
  }

  if (layout.wrap !== undefined) {
    decls.push(["flex-wrap", typeof layout.wrap === "boolean" ? (layout.wrap ? "wrap" : "nowrap") : layout.wrap]);
  }
  if (layout.columns !== undefined) decls.push(["grid-template-columns", formatGridTrack(layout.columns)]);
  if (layout.rows !== undefined) decls.push(["grid-template-rows", formatGridTrack(layout.rows)]);
  if (layout.gap !== undefined) decls.push(["gap", formatLength(layout.gap)]);
  if (layout.rowGap !== undefined) decls.push(["row-gap", formatLength(layout.rowGap)]);
  if (layout.columnGap !== undefined) decls.push(["column-gap", formatLength(layout.columnGap)]);

  if (layout.padding !== undefined) {
    if (typeof layout.padding === "object") {
      if (layout.padding.top !== undefined) decls.push(["padding-top", formatLength(layout.padding.top)]);
      if (layout.padding.right !== undefined) decls.push(["padding-right", formatLength(layout.padding.right)]);
      if (layout.padding.bottom !== undefined) decls.push(["padding-bottom", formatLength(layout.padding.bottom)]);
      if (layout.padding.left !== undefined) decls.push(["padding-left", formatLength(layout.padding.left)]);
    } else {
      decls.push(["padding", formatLength(layout.padding)]);
    }
  }

  if (layout.align) decls.push(["align-items", mapAlignCss(layout.align)]);
  if (layout.justify) decls.push(["justify-content", mapJustifyCss(layout.justify)]);
  if (layout.alignSelf) decls.push(["align-self", mapAlignCss(layout.alignSelf)]);

  // Sizing (hug / fill / fixed)
  const parentFlexAxis = getParentFlexAxis(node, doc);

  if (node.id === doc.rootId && layout.width === undefined) {
    decls.push(["width", doc.width + "px"]);
  } else if (layout.width !== undefined) {
    if (layout.width === "hug" || (typeof layout.width === "object" && layout.width.mode === "hug")) {
      decls.push(["width", "fit-content"]);
    } else if (layout.width === "fill" || (typeof layout.width === "object" && layout.width.mode === "fill")) {
      if (parentFlexAxis === "horizontal") {
        decls.push(["flex", "1 1 0%"]);
      } else {
        decls.push(["width", "100%"]);
      }
    } else if (typeof layout.width === "object" && layout.width.mode === "fixed") {
      decls.push(["width", formatLength(layout.width.value)]);
    } else {
      decls.push(["width", formatLength(/** @type {number | string} */ (layout.width))]);
    }
  }

  if (node.id === doc.rootId && layout.height === undefined) {
    decls.push(["min-height", doc.height + "px"]);
  } else if (layout.height !== undefined) {
    if (layout.height === "hug" || (typeof layout.height === "object" && layout.height.mode === "hug")) {
      decls.push(["height", "fit-content"]);
    } else if (layout.height === "fill" || (typeof layout.height === "object" && layout.height.mode === "fill")) {
      if (parentFlexAxis === "vertical") {
        decls.push(["flex", "1 1 0%"]);
      } else {
        decls.push(["height", "100%"]);
      }
    } else if (typeof layout.height === "object" && layout.height.mode === "fixed") {
      decls.push(["height", formatLength(layout.height.value)]);
    } else {
      decls.push(["height", formatLength(/** @type {number | string} */ (layout.height))]);
    }
  }

  if (layout.minWidth !== undefined) decls.push(["min-width", formatLength(layout.minWidth)]);
  if (layout.maxWidth !== undefined) decls.push(["max-width", formatLength(layout.maxWidth)]);
  if (layout.minHeight !== undefined) decls.push(["min-height", formatLength(layout.minHeight)]);
  if (layout.maxHeight !== undefined) decls.push(["max-height", formatLength(layout.maxHeight)]);

  // Positioning
  if (layout.position) {
    decls.push(["position", layout.position]);
  } else if (node.id === doc.rootId) {
    decls.push(["position", "relative"]);
  }
  if (layout.top !== undefined) decls.push(["top", formatLength(layout.top)]);
  if (layout.right !== undefined) decls.push(["right", formatLength(layout.right)]);
  if (layout.bottom !== undefined) decls.push(["bottom", formatLength(layout.bottom)]);
  if (layout.left !== undefined) decls.push(["left", formatLength(layout.left)]);
  if (layout.zIndex !== undefined) decls.push(["z-index", String(layout.zIndex)]);
  if (layout.overflow !== undefined) decls.push(["overflow", layout.overflow]);

  // Style: fill/background & color
  const fillVal = style.fill ?? style.background;
  if (fillVal !== undefined) decls.push(["background", formatFill(fillVal)]);
  if (style.color !== undefined) decls.push(["color", style.color.trim()]);

  // Borders (uniform or per-side)
  if (style.border !== undefined) {
    const b = /** @type {any} */ (style.border);
    if (b.top !== undefined || b.right !== undefined || b.bottom !== undefined || b.left !== undefined) {
      if (b.top) decls.push(["border-top", formatBorderSide(b.top)]);
      if (b.right) decls.push(["border-right", formatBorderSide(b.right)]);
      if (b.bottom) decls.push(["border-bottom", formatBorderSide(b.bottom)]);
      if (b.left) decls.push(["border-left", formatBorderSide(b.left)]);
    } else {
      decls.push(["border", formatBorderSide(b)]);
    }
  }

  // Radii (uniform or per-corner)
  if (style.radius !== undefined) {
    if (typeof style.radius === "object") {
      if (style.radius.topLeft !== undefined) decls.push(["border-top-left-radius", formatLength(style.radius.topLeft)]);
      if (style.radius.topRight !== undefined) decls.push(["border-top-right-radius", formatLength(style.radius.topRight)]);
      if (style.radius.bottomRight !== undefined) decls.push(["border-bottom-right-radius", formatLength(style.radius.bottomRight)]);
      if (style.radius.bottomLeft !== undefined) decls.push(["border-bottom-left-radius", formatLength(style.radius.bottomLeft)]);
    } else {
      decls.push(["border-radius", formatLength(style.radius)]);
    }
  }

  // Drop & inner shadows
  if (style.shadows && style.shadows.length > 0) {
    const parts = style.shadows.map(sh => {
      const inset = sh.type === "inner" || sh.inset === true ? "inset " : "";
      const blur = sh.blur ?? 0;
      const spread = sh.spread ?? 0;
      return inset + sh.x + "px " + sh.y + "px " + blur + "px " + spread + "px " + sh.color.trim();
    });
    decls.push(["box-shadow", parts.join(", ")]);
  }

  // Opacity
  if (style.opacity !== undefined) decls.push(["opacity", String(style.opacity)]);

  // Typography
  if (style.typography) {
    const t = style.typography;
    if (t.fontFamily !== undefined) decls.push(["font-family", t.fontFamily.trim()]);
    if (t.weight !== undefined) decls.push(["font-weight", String(t.weight)]);
    if (t.size !== undefined) decls.push(["font-size", formatLength(t.size)]);
    if (t.lineHeight !== undefined) {
      decls.push(["line-height", typeof t.lineHeight === "number" ? String(t.lineHeight) : t.lineHeight.trim()]);
    }
    if (t.letterSpacing !== undefined) {
      decls.push(["letter-spacing", typeof t.letterSpacing === "number" ? formatLength(t.letterSpacing) : t.letterSpacing.trim()]);
    }
    if (t.align !== undefined) decls.push(["text-align", t.align]);
    if (t.transform !== undefined) decls.push(["text-transform", t.transform]);
    if (t.decoration !== undefined) decls.push(["text-decoration", t.decoration]);
    if (t.ellipsis === true) {
      decls.push(["overflow", "hidden"]);
      decls.push(["text-overflow", "ellipsis"]);
      decls.push(["white-space", "nowrap"]);
    }
  }

  // Image / Avatar / Divider specific defaults
  if (node.type === "image" && props.objectFit) {
    decls.push(["object-fit", props.objectFit]);
  }
  if (node.type === "avatar" && props.size) {
    decls.push(["width", props.size + "px"]);
    decls.push(["height", props.size + "px"]);
    decls.push(["border-radius", "9999px"]);
    decls.push(["align-items", "center"]);
    decls.push(["justify-content", "center"]);
    decls.push(["overflow", "hidden"]);
  }
  if (node.type === "divider") {
    decls.push(["border", "none"]);
    if (props.orientation === "vertical") {
      decls.push(["width", "1px"]);
      decls.push(["align-self", "stretch"]);
    } else {
      decls.push(["height", "1px"]);
      decls.push(["width", "100%"]);
    }
  }

  return decls;
}

/**
 * Extract normalized link href string from a node's `link` property.
 * @param {UINode} node
 * @returns {string | null}
 */
function getLinkHref(node) {
  if (!node.link) return null;
  return typeof node.link === "string" ? node.link : node.link.href;
}

// ---------------------------------------------------------------------------
// 1. Standalone Zero-JavaScript HTML + CSS Emitter
// ---------------------------------------------------------------------------

/**
 * Emit a validated, component-resolved UI-AST document as standalone zero-JS HTML + CSS.
 * Byte-identical for equivalent maps regardless of key insertion order.
 * @param {UiAstDocument} doc
 * @param {EmitOptions} [options]
 * @returns {{ html: string, css: string, document: string }}
 */
export function emitHtmlCss(doc, options = {}) {
  const resolved = resolveUiAst(doc, options);
  const childrenOf = buildChildrenMap(resolved.nodes);
  const tokens = resolveTokens(resolved, options);

  /** @type {string[]} */
  const cssBlocks = [];
  const tokenBlock = emitTokensCss(tokens);
  if (tokenBlock) cssBlocks.push(tokenBlock.trimEnd());
  const sans = '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif';
  cssBlocks.push(`*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; font-family: ${sans}; line-height: 1.4; -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale; }
.ui-artboard { font-family: ${sans}; line-height: 1.4; }
p, h1, h2, h3, h4, h5, h6, hr { margin: 0; }
button, input, textarea, select { font: inherit; color: inherit; margin: 0; }
button.ui-button { border: none; background: transparent; padding: 0; appearance: none; cursor: pointer; }
a.ui-button, .ui-link { color: inherit; text-decoration: none; }
svg.ui-icon { display: block; flex-shrink: 0; }
table.ui-table { border-collapse: collapse; width: 100%; }
table.ui-table th, table.ui-table td { padding: 8px 12px; text-align: left; }
table.ui-table[data-striped="true"] tbody tr:nth-child(even) { background: rgba(127,127,127,0.06); }`);

  /**
   * @param {string} nodeId
   * @param {number} indent
   * @returns {string}
   */
  function renderNode(nodeId, indent) {
    const node = resolved.nodes[nodeId];
    const pad = "  ".repeat(indent);
    const cls = cssClassForNode(node.id);
    const decls = computeNodeCssDecls(node, resolved);
    if (decls.length > 0) {
      const ruleLines = decls.map(([p, v]) => "  " + p + ": " + v + ";");
      cssBlocks.push(".ui-node." + cls + " {\n" + ruleLines.join("\n") + "\n}");
    }

    const props = node.props ?? {};
    const children = (childrenOf.get(node.id) ?? []).filter(child => !child.isDeleted);
    const hiddenAttr = node.visible === false ? " hidden" : "";
    const commonAttrs =
      'data-node-id="' + escapeHtmlAttr(node.id) + '"' +
      ' data-node-type="' + escapeHtmlAttr(node.type) + '"' +
      ' class="ui-node ui-' + escapeHtmlAttr(node.type) + " " + cls + '"' +
      hiddenAttr;
    const href = getLinkHref(node);

    /** @type {string} */
    let markup = "";
    switch (node.type) {
      case "artboard":
      case "box":
      case "grid": {
        const tag = props.tag ?? "div";
        const inner = children.map(c => renderNode(c.id, indent + 1)).join("\n");
        if (inner) {
          markup = pad + "<" + tag + " " + commonAttrs + ">\n" + inner + "\n" + pad + "</" + tag + ">";
        } else {
          markup = pad + "<" + tag + " " + commonAttrs + "></" + tag + ">";
        }
        break;
      }
      case "text": {
        const tag = props.tag ?? "p";
        const text = escapeHtmlText(node.text ?? "");
        markup = pad + "<" + tag + " " + commonAttrs + ">" + text + "</" + tag + ">";
        break;
      }
      case "button": {
        const text = escapeHtmlText(node.text ?? "");
        const inner = children.map(c => renderNode(c.id, indent + 1)).join("\n");
        const content = inner ? "\n" + (text ? pad + "  " + text + "\n" : "") + inner + "\n" + pad : text;
        if (href) {
          markup = pad + '<a href="' + escapeHtmlAttr(href) + '" role="button" ' + commonAttrs + ">" + content + "</a>";
        } else {
          const disabledAttr = props.disabled ? " disabled" : "";
          markup = pad + '<button type="button" ' + commonAttrs + disabledAttr + ">" + content + "</button>";
        }
        return markup;
      }
      case "input": {
        const inputType = escapeHtmlAttr(props.inputType ?? "text");
        const placeholderAttr = props.placeholder !== undefined ? ' placeholder="' + escapeHtmlAttr(props.placeholder) + '"' : "";
        const valueAttr = props.value !== undefined ? ' value="' + escapeHtmlAttr(props.value) + '"' : "";
        const ariaLabelAttr = props.label !== undefined ? ' aria-label="' + escapeHtmlAttr(props.label) + '"' : "";
        const disabledAttr = props.disabled ? " disabled" : "";
        markup = pad + '<input type="' + inputType + '" ' + commonAttrs + placeholderAttr + valueAttr + ariaLabelAttr + disabledAttr + " />";
        break;
      }
      case "image": {
        const srcAttr = props.src ? ' src="' + escapeHtmlAttr(props.src) + '"' : "";
        const altAttr = ' alt="' + escapeHtmlAttr(props.alt ?? "") + '"';
        markup = pad + "<img " + commonAttrs + srcAttr + altAttr + " />";
        break;
      }
      case "avatar": {
        if (props.src) {
          markup =
            pad + "<div " + commonAttrs + '><img src="' + escapeHtmlAttr(props.src) + '" alt="' +
            escapeHtmlAttr(props.alt ?? "") + '" style="width:100%;height:100%;object-fit:cover" /></div>';
        } else {
          const initials = escapeHtmlText(props.initials ?? node.text ?? "");
          markup = pad + "<div " + commonAttrs + "><span>" + initials + "</span></div>";
        }
        break;
      }
      case "icon": {
        const viewBox = escapeHtmlAttr(props.viewBox ?? "0 0 24 24");
        const size = props.size ?? 20;
        const fill = escapeHtmlAttr(props.fill ?? "none");
        const stroke = escapeHtmlAttr(props.stroke ?? "currentColor");
        const strokeWidth = props.strokeWidth ?? 2;
        const paths = iconPaths(props);
        const pathEls = paths.map((/** @type {string} */ d) => '<path d="' + escapeHtmlAttr(d) + '" />').join("");
        markup =
          pad +
          '<svg viewBox="' + viewBox + '" width="' + size + '" height="' + size +
          '" fill="' + fill + '" stroke="' + stroke + '" stroke-width="' + strokeWidth +
          '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ' + commonAttrs + ">" + pathEls + "</svg>";
        break;
      }
      case "badge": {
        const text = escapeHtmlText(node.text ?? "");
        const inner = children.map(c => renderNode(c.id, indent + 1)).join("\n");
        const content = inner ? "\n" + (text ? pad + "  " + text + "\n" : "") + inner + "\n" + pad : text;
        markup = pad + "<span " + commonAttrs + ">" + content + "</span>";
        break;
      }
      case "divider": {
        markup = pad + "<hr " + commonAttrs + " />";
        break;
      }
      case "table": {
        const cols = Array.isArray(props.columns) ? props.columns : [];
        const rows = Array.isArray(props.rows) ? props.rows : [];
        const parts = [];
        if (props.caption) parts.push(pad + "  <caption>" + escapeHtmlText(props.caption) + "</caption>");
        if (cols.length > 0) {
          parts.push(
            pad + "  <thead><tr>" +
            cols.map((/** @type {string} */ c) => "<th>" + escapeHtmlText(c) + "</th>").join("") +
            "</tr></thead>"
          );
        }
        if (rows.length > 0) {
          parts.push(
            pad + "  <tbody>" +
            rows.map((/** @type {string[]} */ r) =>
              "<tr>" + r.map((/** @type {string} */ cell) => "<td>" + escapeHtmlText(cell) + "</td>").join("") + "</tr>"
            ).join("") +
            "</tbody>"
          );
        }
        const childInner = children.map(c => renderNode(c.id, indent + 1)).join("\n");
        if (childInner) parts.push(childInner);
        markup = pad + "<table " + commonAttrs + (props.striped === true ? ' data-striped="true"' : "") + ">\n" + parts.join("\n") + "\n" + pad + "</table>";
        break;
      }
    }

    if (href) {
      return pad + '<a class="ui-link" href="' + escapeHtmlAttr(href) + '">\n' + markup + "\n" + pad + "</a>";
    }
    return markup;
  }

  const html = renderNode(resolved.rootId, 0);
  const css = cssBlocks.join("\n\n");
  const title = escapeHtmlText(options.title ?? "UI-AST Export");
  const document =
    "<!DOCTYPE html>\n" +
    '<html lang="en">\n' +
    "<head>\n" +
    '  <meta charset="utf-8" />\n' +
    '  <meta name="viewport" content="width=device-width, initial-scale=1" />\n' +
    "  <title>" + title + "</title>\n" +
    "  <style>\n" + css + "\n  </style>\n" +
    "</head>\n" +
    "<body>\n" + html + "\n</body>\n" +
    "</html>";

  return { html, css, document };
}

// ---------------------------------------------------------------------------
// 2. React JSX + Tailwind CSS Emitter
// ---------------------------------------------------------------------------

/**
 * Encode a CSS value for Tailwind arbitrary-value bracket syntax `[...]`.
 * @param {string} val
 * @returns {string}
 */
function twArbitrary(val) {
  return val.trim().replace(/\s+/g, "_");
}

/**
 * Compute deterministic Tailwind CSS class list for a resolved UINode.
 * @param {UINode} node
 * @param {UiAstDocument} doc
 * @returns {string[]}
 */
function computeTailwindClasses(node, doc) {
  /** @type {string[]} */
  const classes = [];
  const layout = node.layout ?? {};
  const style = node.style ?? {};
  const props = node.props ?? {};

  // Visibility & Display
  if (node.visible === false) {
    classes.push("hidden");
  } else if (node.type === "icon" && !layout.display) {
    classes.push("block");
  } else if (layout.display === "grid" || node.type === "grid") {
    classes.push("grid");
  } else if (layout.display === "block") {
    classes.push("block");
  } else if (layout.display === "inline-flex" || node.type === "button" || node.type === "badge" || node.type === "avatar") {
    classes.push("inline-flex");
  } else if (layout.display === "flex" || node.type === "artboard" || node.type === "box") {
    classes.push("flex");
  }

  if (node.type === "icon") classes.push("shrink-0");
  if (node.type === "button" && getLinkHref(node) && style.typography?.decoration === undefined) {
    classes.push("no-underline");
  }

  // Flex direction & wrap
  if (layout.direction === "row") classes.push("flex-row");
  else if (layout.direction === "column") classes.push("flex-col");
  else if (layout.direction === "row-reverse") classes.push("flex-row-reverse");
  else if (layout.direction === "column-reverse") classes.push("flex-col-reverse");
  else if (node.type === "artboard" || node.type === "box") classes.push("flex-col");

  if (layout.wrap === true || layout.wrap === "wrap") classes.push("flex-wrap");
  else if (layout.wrap === "nowrap") classes.push("flex-nowrap");
  else if (layout.wrap === "wrap-reverse") classes.push("flex-wrap-reverse");

  // Grid tracks
  if (layout.columns !== undefined) {
    classes.push(typeof layout.columns === "number" ? "grid-cols-" + layout.columns : "grid-cols-[" + twArbitrary(layout.columns) + "]");
  }
  if (layout.rows !== undefined) {
    classes.push(typeof layout.rows === "number" ? "grid-rows-" + layout.rows : "grid-rows-[" + twArbitrary(layout.rows) + "]");
  }

  // Gaps & Padding
  if (layout.gap !== undefined) classes.push("gap-[" + twArbitrary(formatLength(layout.gap)) + "]");
  if (layout.rowGap !== undefined) classes.push("gap-y-[" + twArbitrary(formatLength(layout.rowGap)) + "]");
  if (layout.columnGap !== undefined) classes.push("gap-x-[" + twArbitrary(formatLength(layout.columnGap)) + "]");

  if (layout.padding !== undefined) {
    if (typeof layout.padding === "object") {
      if (layout.padding.top !== undefined) classes.push("pt-[" + twArbitrary(formatLength(layout.padding.top)) + "]");
      if (layout.padding.right !== undefined) classes.push("pr-[" + twArbitrary(formatLength(layout.padding.right)) + "]");
      if (layout.padding.bottom !== undefined) classes.push("pb-[" + twArbitrary(formatLength(layout.padding.bottom)) + "]");
      if (layout.padding.left !== undefined) classes.push("pl-[" + twArbitrary(formatLength(layout.padding.left)) + "]");
    } else {
      classes.push("p-[" + twArbitrary(formatLength(layout.padding)) + "]");
    }
  }

  // Alignment & Justification
  if (layout.align) classes.push("items-" + layout.align);
  if (layout.justify) classes.push("justify-" + layout.justify);
  if (layout.alignSelf) classes.push("self-" + layout.alignSelf);

  // Sizing
  const parentFlexAxis = getParentFlexAxis(node, doc);

  if (node.id === doc.rootId && layout.width === undefined) {
    classes.push("w-[" + doc.width + "px]");
  } else if (layout.width !== undefined) {
    if (layout.width === "hug" || (typeof layout.width === "object" && layout.width.mode === "hug")) {
      classes.push("w-fit");
    } else if (layout.width === "fill" || (typeof layout.width === "object" && layout.width.mode === "fill")) {
      classes.push(parentFlexAxis === "horizontal" ? "flex-1" : "w-full");
    } else if (typeof layout.width === "object" && layout.width.mode === "fixed") {
      classes.push("w-[" + twArbitrary(formatLength(layout.width.value)) + "]");
    } else {
      classes.push("w-[" + twArbitrary(formatLength(/** @type {number | string} */ (layout.width))) + "]");
    }
  }

  if (node.id === doc.rootId && layout.height === undefined) {
    classes.push("min-h-[" + doc.height + "px]");
  } else if (layout.height !== undefined) {
    if (layout.height === "hug" || (typeof layout.height === "object" && layout.height.mode === "hug")) {
      classes.push("h-fit");
    } else if (layout.height === "fill" || (typeof layout.height === "object" && layout.height.mode === "fill")) {
      classes.push(parentFlexAxis === "vertical" ? "flex-1" : "h-full");
    } else if (typeof layout.height === "object" && layout.height.mode === "fixed") {
      classes.push("h-[" + twArbitrary(formatLength(layout.height.value)) + "]");
    } else {
      classes.push("h-[" + twArbitrary(formatLength(/** @type {number | string} */ (layout.height))) + "]");
    }
  }

  if (layout.minWidth !== undefined) classes.push("min-w-[" + twArbitrary(formatLength(layout.minWidth)) + "]");
  if (layout.maxWidth !== undefined) classes.push("max-w-[" + twArbitrary(formatLength(layout.maxWidth)) + "]");
  if (layout.minHeight !== undefined) classes.push("min-h-[" + twArbitrary(formatLength(layout.minHeight)) + "]");
  if (layout.maxHeight !== undefined) classes.push("max-h-[" + twArbitrary(formatLength(layout.maxHeight)) + "]");

  // Positioning
  if (layout.position === "absolute") classes.push("absolute");
  else if (layout.position === "relative" || node.id === doc.rootId) classes.push("relative");
  if (layout.top !== undefined) classes.push("top-[" + twArbitrary(formatLength(layout.top)) + "]");
  if (layout.right !== undefined) classes.push("right-[" + twArbitrary(formatLength(layout.right)) + "]");
  if (layout.bottom !== undefined) classes.push("bottom-[" + twArbitrary(formatLength(layout.bottom)) + "]");
  if (layout.left !== undefined) classes.push("left-[" + twArbitrary(formatLength(layout.left)) + "]");
  if (layout.zIndex !== undefined) classes.push("z-[" + layout.zIndex + "]");
  if (layout.overflow !== undefined) classes.push("overflow-" + layout.overflow);

  // Fill / Background & Text Color
  const fillVal = style.fill ?? style.background;
  if (fillVal !== undefined) {
    const formatted = formatFill(fillVal);
    if (formatted.startsWith("linear-gradient(")) {
      classes.push("bg-[image:" + twArbitrary(formatted) + "]");
    } else {
      classes.push("bg-[" + twArbitrary(formatted) + "]");
    }
  }
  if (style.color !== undefined) {
    classes.push("text-[" + twArbitrary(style.color) + "]");
  }

  // Borders
  if (style.border !== undefined) {
    const b = /** @type {any} */ (style.border);
    if (b.top !== undefined || b.right !== undefined || b.bottom !== undefined || b.left !== undefined) {
      if (b.top) {
        classes.push(
          "border-t-[" + twArbitrary(formatLength(b.top.width)) + "]",
          "border-t-[" + twArbitrary(b.top.color) + "]",
          "[border-top-style:" + (b.top.style ?? "solid") + "]"
        );
      }
      if (b.right) {
        classes.push(
          "border-r-[" + twArbitrary(formatLength(b.right.width)) + "]",
          "border-r-[" + twArbitrary(b.right.color) + "]",
          "[border-right-style:" + (b.right.style ?? "solid") + "]"
        );
      }
      if (b.bottom) {
        classes.push(
          "border-b-[" + twArbitrary(formatLength(b.bottom.width)) + "]",
          "border-b-[" + twArbitrary(b.bottom.color) + "]",
          "[border-bottom-style:" + (b.bottom.style ?? "solid") + "]"
        );
      }
      if (b.left) {
        classes.push(
          "border-l-[" + twArbitrary(formatLength(b.left.width)) + "]",
          "border-l-[" + twArbitrary(b.left.color) + "]",
          "[border-left-style:" + (b.left.style ?? "solid") + "]"
        );
      }
    } else {
      classes.push(
        "border-[" + twArbitrary(formatLength(b.width)) + "]",
        "border-[" + twArbitrary(b.color) + "]",
        "border-" + (b.style ?? "solid")
      );
    }
  }

  // Radii
  if (style.radius !== undefined) {
    if (typeof style.radius === "object") {
      if (style.radius.topLeft !== undefined) classes.push("rounded-tl-[" + twArbitrary(formatLength(style.radius.topLeft)) + "]");
      if (style.radius.topRight !== undefined) classes.push("rounded-tr-[" + twArbitrary(formatLength(style.radius.topRight)) + "]");
      if (style.radius.bottomRight !== undefined) classes.push("rounded-br-[" + twArbitrary(formatLength(style.radius.bottomRight)) + "]");
      if (style.radius.bottomLeft !== undefined) classes.push("rounded-bl-[" + twArbitrary(formatLength(style.radius.bottomLeft)) + "]");
    } else {
      classes.push("rounded-[" + twArbitrary(formatLength(style.radius)) + "]");
    }
  }

  // Shadows
  if (style.shadows && style.shadows.length > 0) {
    const joined = style.shadows
      .map(sh => {
        const inset = sh.type === "inner" || sh.inset === true ? "inset_" : "";
        return inset + sh.x + "px_" + sh.y + "px_" + (sh.blur ?? 0) + "px_" + (sh.spread ?? 0) + "px_" + twArbitrary(sh.color);
      })
      .join(",");
    classes.push("shadow-[" + joined + "]");
  }

  // Opacity
  if (style.opacity !== undefined) {
    classes.push("opacity-[" + style.opacity + "]");
  }

  // Typography
  if (style.typography) {
    const t = style.typography;
    if (t.fontFamily !== undefined) classes.push("font-[" + twArbitrary(t.fontFamily) + "]");
    if (t.weight !== undefined) classes.push("font-[" + twArbitrary(String(t.weight)) + "]");
    if (t.size !== undefined) classes.push("text-[" + twArbitrary(formatLength(t.size)) + "]");
    if (t.lineHeight !== undefined) {
      classes.push("leading-[" + twArbitrary(typeof t.lineHeight === "number" ? String(t.lineHeight) : t.lineHeight) + "]");
    }
    if (t.letterSpacing !== undefined) {
      classes.push("tracking-[" + twArbitrary(typeof t.letterSpacing === "number" ? formatLength(t.letterSpacing) : t.letterSpacing) + "]");
    }
    if (t.align !== undefined) classes.push("text-" + t.align);
    if (t.transform === "uppercase") classes.push("uppercase");
    else if (t.transform === "lowercase") classes.push("lowercase");
    else if (t.transform === "capitalize") classes.push("capitalize");
    else if (t.transform === "none") classes.push("normal-case");
    if (t.decoration === "underline") classes.push("underline");
    else if (t.decoration === "line-through") classes.push("line-through");
    else if (t.decoration === "none") classes.push("no-underline");
    if (t.ellipsis === true) classes.push("truncate");
  }

  // Type-specific defaults
  if (node.type === "image" && props.objectFit) {
    classes.push("object-" + props.objectFit);
  }
  if (node.type === "avatar" && props.size) {
    classes.push("w-[" + props.size + "px]", "h-[" + props.size + "px]", "rounded-full", "items-center", "justify-center", "overflow-hidden");
  }
  if (node.type === "divider") {
    classes.push("border-0", props.orientation === "vertical" ? "w-px self-stretch" : "h-px w-full");
  }

  return classes;
}

/**
 * Emit a validated, component-resolved UI-AST document as clean React JSX + Tailwind CSS classes.
 * Byte-identical for equivalent maps regardless of key insertion order.
 * @param {UiAstDocument} doc
 * @param {EmitOptions} [options]
 * @returns {{ componentName: string, jsx: string, css: string }}
 */
export function emitReactTailwind(doc, options = {}) {
  const resolved = resolveUiAst(doc, options);
  const childrenOf = buildChildrenMap(resolved.nodes);
  const tokens = resolveTokens(resolved, options);
  const componentName = options.componentName ?? "GeneratedUi";
  if (!SAFE_COMPONENT_NAME_RE.test(componentName)) {
    throw new Error("Invalid React componentName: " + JSON.stringify(componentName));
  }

  /**
   * @param {string} nodeId
   * @param {number} indent
   * @returns {string}
   */
  function renderJsx(nodeId, indent) {
    const node = resolved.nodes[nodeId];
    const pad = "  ".repeat(indent);
    const props = node.props ?? {};
    const children = (childrenOf.get(node.id) ?? []).filter(child => !child.isDeleted);
    const classes = computeTailwindClasses(node, resolved);
    const attrs = [
      formatJsxAttr("data-node-id", node.id),
      formatJsxAttr("data-node-type", node.type),
    ];
    if (classes.length > 0) attrs.push(formatJsxAttr("className", classes.join(" ")));
    const attrStr = attrs.join(" ");
    const href = getLinkHref(node);

    /** @type {string} */
    let el = "";
    switch (node.type) {
      case "artboard":
      case "box":
      case "grid": {
        const tag = props.tag ?? "div";
        const inner = children.map(c => renderJsx(c.id, indent + 1)).join("\n");
        el = inner
          ? pad + "<" + tag + " " + attrStr + ">\n" + inner + "\n" + pad + "</" + tag + ">"
          : pad + "<" + tag + " " + attrStr + " />";
        break;
      }
      case "text": {
        const tag = props.tag ?? "p";
        el = pad + "<" + tag + " " + attrStr + ">" + escapeJsxText(node.text ?? "") + "</" + tag + ">";
        break;
      }
      case "button": {
        const text = escapeJsxText(node.text ?? "");
        const inner = children.map(c => renderJsx(c.id, indent + 1)).join("\n");
        const content = inner ? "\n" + (text ? pad + "  " + text + "\n" : "") + inner + "\n" + pad : text;
        if (href) {
          return pad + "<a " + formatJsxAttr("href", href) + ' role="button" ' + attrStr + ">" + content + "</a>";
        }
        const disabledAttr = props.disabled ? " disabled" : "";
        return pad + '<button type="button" ' + attrStr + disabledAttr + ">" + content + "</button>";
      }
      case "input": {
        const inputAttrs = [
          formatJsxAttr("type", props.inputType ?? "text"),
          attrStr,
        ];
        if (props.placeholder !== undefined) inputAttrs.push(formatJsxAttr("placeholder", props.placeholder));
        if (props.value !== undefined) {
          inputAttrs.push(formatJsxAttr("defaultValue", props.value));
        }
        if (props.label !== undefined) inputAttrs.push(formatJsxAttr("aria-label", props.label));
        if (props.disabled) inputAttrs.push("disabled");
        el = pad + "<input " + inputAttrs.join(" ") + " />";
        break;
      }
      case "image": {
        const imgAttrs = [attrStr];
        if (props.src) imgAttrs.push(formatJsxAttr("src", props.src));
        imgAttrs.push(formatJsxAttr("alt", props.alt ?? ""));
        el = pad + "<img " + imgAttrs.join(" ") + " />";
        break;
      }
      case "avatar": {
        if (props.src) {
          el =
            pad + "<div " + attrStr + "><img " + formatJsxAttr("src", props.src) + " " +
            formatJsxAttr("alt", props.alt ?? "") + ' className="h-full w-full object-cover" /></div>';
        } else {
          el = pad + "<div " + attrStr + "><span>" + escapeJsxText(props.initials ?? node.text ?? "") + "</span></div>";
        }
        break;
      }
      case "icon": {
        const viewBox = props.viewBox ?? "0 0 24 24";
        const size = props.size ?? 20;
        const fill = props.fill ?? "none";
        const stroke = props.stroke ?? "currentColor";
        const strokeWidth = props.strokeWidth ?? 2;
        const paths = iconPaths(props);
        const pathEls = paths.map((/** @type {string} */ d) => "<path " + formatJsxAttr("d", d) + " />").join("");
        el =
          pad +
          "<svg " + formatJsxAttr("viewBox", viewBox) + " width={" + size + "} height={" + size + "} " +
          formatJsxAttr("fill", fill) + " " + formatJsxAttr("stroke", stroke) + " strokeWidth={" + strokeWidth + '} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" ' +
          attrStr + ">" + pathEls + "</svg>";
        break;
      }
      case "badge": {
        const text = escapeJsxText(node.text ?? "");
        const inner = children.map(c => renderJsx(c.id, indent + 1)).join("\n");
        const content = inner ? "\n" + (text ? pad + "  " + text + "\n" : "") + inner + "\n" + pad : text;
        el = pad + "<span " + attrStr + ">" + content + "</span>";
        break;
      }
      case "divider": {
        el = pad + "<hr " + attrStr + " />";
        break;
      }
      case "table": {
        const cols = Array.isArray(props.columns) ? props.columns : [];
        const rows = Array.isArray(props.rows) ? props.rows : [];
        const parts = [];
        if (props.caption) parts.push(pad + "  <caption>" + escapeJsxText(props.caption) + "</caption>");
        if (cols.length > 0) {
          parts.push(
            pad + "  <thead><tr>" +
            cols.map((/** @type {string} */ c) => "<th>" + escapeJsxText(c) + "</th>").join("") +
            "</tr></thead>"
          );
        }
        if (rows.length > 0) {
          parts.push(
            pad + "  <tbody>" +
            rows.map((/** @type {string[]} */ r) =>
              (props.striped === true ? '<tr className="even:bg-[rgba(127,127,127,0.06)]">' : "<tr>") +
              r.map((/** @type {string} */ cell) => "<td>" + escapeJsxText(cell) + "</td>").join("") + "</tr>"
            ).join("") +
            "</tbody>"
          );
        }
        const childInner = children.map(c => renderJsx(c.id, indent + 1)).join("\n");
        if (childInner) parts.push(childInner);
        el = pad + "<table " + attrStr + ">\n" + parts.join("\n") + "\n" + pad + "</table>";
        break;
      }
    }

    if (href) {
      return pad + "<a " + formatJsxAttr("href", href) + ' className="no-underline text-inherit">\n' + el + "\n" + pad + "</a>";
    }
    return el;
  }

  const body = renderJsx(resolved.rootId, 2);
  const jsx =
    "export function " + componentName + "() {\n" +
    "  return (\n" +
    body + "\n" +
    "  );\n" +
    "}\n";

  const css = emitTokensCss(tokens).trimEnd();
  return { componentName, jsx, css };
}
