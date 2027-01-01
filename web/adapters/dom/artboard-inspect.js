// @ts-check
// The read-only inspector of Inspect mode: what a node measures, the tokens it uses and its code. It has no field and
// no write: people who can only look can still take a design's values with them.
import { artboardOf } from "../../../packages/core/artboard.js";
import { nodeCode, nodeCss, nodeCssText } from "./artboard-code.js";
import { h, replace } from "./dom.js";
import { icon } from "./icons.js";

/** @typedef {import("../../../packages/core/ui-ast.js").UiAstDocument} Ast */
/** @typedef {import("./artboard-overlay.js").Placement} Placement */
/**
 * @param {{
 *   getTarget: () => { el: unknown, ast: Ast, nodeId: string, rect: Placement } | null,
 *   getTokens: () => unknown,
 *   copyText: (text: string, label: string) => void,
 *   onExit: () => void,
 * }} deps  getTarget: the inspected node (the root when only the artboard is in focus), null without a focused artboard
 */
export function createInspectPanel({ getTarget, getTokens, copyText, onExit }) {
  /** @param {number} v */
  const px = v => String(Math.round(v * 100) / 100);
  /** @param {string} title @param {...Parameters<typeof h>[2]} body */
  const section = (title, ...body) => h("section.inspect-section", { "aria-label": title }, h("h4", {}, title), ...body);
  /** @param {string} value */
  const swatch = value => (/^(#|rgb|hsl)/i.test(value) ? h("span.inspect-swatch", { "aria-hidden": "true", style: { background: value } }) : null);

  /** @param {HTMLElement} host */
  function render(host) {
    const target = getTarget();
    const node = target?.ast.nodes[target.nodeId];
    const title = node ? node.name || node.type : "Inspect";
    const head = h("div.design-insp-head", {},
      h("span.design-insp-title", { title }, title),
      h("span.inspect-badge", {}, "View only"),
      h("button.tb.design-close-btn", { type: "button", title: "Leave Inspect (Esc)", "aria-label": "Leave Inspect", "data-inspect-exit": "1", onclick: onExit }, icon("close", { size: 14 })));
    if (!target || !node) {
      replace(host, head, h("div.dock-empty", { "data-inspect-empty": "1" }, "Click an artboard to inspect it."));
      return;
    }
    const { ast, nodeId, rect, el } = target, tokens = getTokens(), { css, tokens: used } = nodeCss(ast, nodeId, tokens);
    /** @type {Array<[string, number]>} */
    const size = [["X", rect.x], ["Y", rect.y], ["W", rect.width], ["H", rect.height]];
    /** @param {string} id @param {string} label @param {() => string} text */
    const copy = (id, label, text) => h("button.c.insp-export-btn", { type: "button", "data-inspect-copy": id, onclick: () => copyText(text(), label) }, icon("copy", { size: 13 }), `Copy ${label}`);
    replace(host, head, h("div.inspect-body", {},
      h("div.inspect-where", {}, nodeId === ast.rootId ? "Artboard" : `${node.type} in ${artboardOf(el)?.title || "UI Artboard"}`),
      section("Dimensions", h("dl.inspect-dims", { "data-inspect-dims": "1" }, ...size.map(([k, v]) => h("div", {}, h("dt", {}, k), h("dd", {}, px(v)))))),
      section("Tokens", used.length
        ? h("ul.inspect-tokens", {}, ...used.map(([name, value]) => h("li", { "data-inspect-token": name }, swatch(value), h("code", {}, name), h("span", {}, value || "not set"))))
        : h("p.dim", {}, "No tokens used.")),
      section("CSS", h("pre.inspect-css", { "data-inspect-css": "1", tabindex: "0", "aria-label": "CSS" }, css || "/* inherits everything */")),
      h("div.insp-export-col", {},
        copy("css", "CSS", () => nodeCssText(ast, nodeId, tokens)),
        copy("react", "React + Tailwind", () => nodeCode(ast, nodeId, rect, tokens, "react")),
        copy("html", "HTML + CSS", () => nodeCode(ast, nodeId, rect, tokens, "html")))));
  }
  return { render };
}
