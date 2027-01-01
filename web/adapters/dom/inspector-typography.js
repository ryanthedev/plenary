// @ts-check
// Text style in the Design Inspector: an artboard's text layers, and the board's own text.
import { FONT_FAMILY, fontClass } from "../../../packages/core/style.js";
import { updateNodeStyle } from "./artboard-author.js";
import { h } from "./dom.js";

/** @typedef {import("./design-inspector.js").InspectorContext} Context */
export const DESIGN_FONTS = Object.freeze([
  "Inter, sans-serif", "system-ui, sans-serif", "Helvetica, Arial, sans-serif", "Verdana, sans-serif", "Trebuchet MS, sans-serif",
  "Georgia, serif", "Times New Roman, serif", "ui-monospace, monospace", "Courier New, monospace",
]);
const TEXT_TYPES = new Set(["text", "button", "badge", "input", "table", "avatar"]);
const FONT_RE = /^[A-Za-z0-9\s,'"-]+$/;
const CUSTOM = "custom";
const WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900];
const title = s => s[0].toUpperCase() + s.slice(1);

/** @param {Context} ctx @param {any} target */
function artboardText(ctx, target) {
  const { commitArtboard, disabled, state, fieldErrors, section, lengthInput, textInput, colorTrigger, select, changed } = ctx;
  const { node } = target, typo = node.style?.typography ?? {};
  /** @param {Record<string, any>} patch */
  const write = patch => commitArtboard(target, (b, p) => updateNodeStyle(b, node.id, { typography: { ...b.nodes[node.id]?.style?.typography, ...patch } }, p));
  const family = typo.fontFamily ?? DESIGN_FONTS[0], custom = state.customFont || !DESIGN_FONTS.includes(family);
  const weight = String(typo.weight ?? 400), weights = WEIGHTS.map(String);
  return section("typography", "Typography",
    colorTrigger({
      id: "text-color", label: "Text color", value: node.style?.color ?? "#18181B", disabled,
      onPick: color => commitArtboard(target, (b, p) => updateNodeStyle(b, node.id, { color }, p)),
    }),
    select({
      label: "Font", aria: "Font family", attr: "data-insp-font", disabled, value: custom ? CUSTOM : family,
      options: [...DESIGN_FONTS.map(f => [f, f.split(",")[0]]), [CUSTOM, "Custom…"]],
      onCommit: value => {
        state.customFont = value === CUSTOM;
        delete fieldErrors["font-custom"];
        if (value === CUSTOM) changed(); else write({ fontFamily: value });
      },
    }),
    custom ? textInput({
      key: "font-custom", label: "Custom font", value: family, disabled, placeholder: "Font name, sans-serif",
      title: "Shows where the font is installed; the next name in the list is used elsewhere",
      check: value => (FONT_RE.test(value) && value.trim() ? null : "Use font names separated by commas"),
      onCommit: fontFamily => write({ fontFamily: fontFamily.trim() }),
    }) : null,
    h("div.insp-grid-2", {},
      select({
        label: "Weight", aria: "Font weight", attr: "data-insp-weight", disabled, value: weight,
        options: [...weights, ...(weights.includes(weight) ? [] : [weight])].map(w => [w, w]), onCommit: w => write({ weight: Number(w) || w }),
      }),
      lengthInput({ key: "font-size", label: "Size", value: typo.size ?? 14, disabled, min: 1, max: 512, onCommit: size => write({ size }) }),
      lengthInput({ key: "line-height", label: "Line H", value: typo.lineHeight ?? 1.4, disabled, min: 0.1, max: 512, words: ["normal"], onCommit: lineHeight => write({ lineHeight }) }),
      lengthInput({ key: "letter-spacing", label: "Track", value: typo.letterSpacing ?? 0, disabled, min: -100, max: 100, words: ["normal"], onCommit: letterSpacing => write({ letterSpacing }) }),
      select({
        label: "Case", aria: "Text transform", attr: "data-insp-transform", disabled, value: typo.transform ?? "none",
        options: ["none", "uppercase", "lowercase", "capitalize"].map(v => [v, title(v)]), onCommit: transform => write({ transform }),
      }),
      select({
        label: "Decoration", aria: "Text decoration", attr: "data-insp-decoration", disabled, value: typo.decoration ?? "none",
        options: [["none", "None"], ["underline", "Underline"], ["line-through", "Strikethrough"]], onCommit: decoration => write({ decoration }),
      })),
    h("div.insp-row-wrap", {},
      ...["left", "center", "right", "justify"].map(a => h("button.c" + ((typo.align ?? "left") === a ? ".on" : ""), {
        type: "button", disabled, "aria-pressed": String((typo.align ?? "left") === a), "data-insp-text-align": a, onclick: () => write({ align: a }),
      }, title(a))),
      h("button.c" + (typo.ellipsis ? ".on" : ""), {
        type: "button", disabled, "aria-pressed": String(Boolean(typo.ellipsis)), "data-insp-ellipsis": "1",
        onclick: () => commitArtboard(target, (b, p) => {
          const now = b.nodes[node.id]?.style?.typography ?? {};
          return updateNodeStyle(b, node.id, { typography: { ...now, ellipsis: !now.ellipsis } }, p);
        }),
      }, "Ellipsis"),
      h("button.c", { type: "button", disabled: true, title: "Artboard designs can't store italic text yet", "data-insp-italic-unsupported": "1" }, "Italic")));
}

/** @param {Context} ctx @param {any} target */
function boardText(ctx, target) {
  const { commitNative, disabled, section, numInput, select } = ctx;
  const { el } = target, typo = el.customData?.style?.typography ?? {};
  /** @param {(typography: any) => Record<string, any>} patch */
  const write = patch => commitNative(el.id, x => {
    const style = x.customData?.style ?? {}, now = style.typography ?? {};
    x.customData = { ...(x.customData ?? {}), style: { ...style, typography: { ...now, ...patch(now) } } };
  });
  return section("typography", "Typography",
    select({
      label: "Font", aria: "Font family", attr: "data-insp-font", disabled, value: fontClass(el.fontFamily),
      options: Object.keys(FONT_FAMILY).map(k => [k, k]), onCommit: value => commitNative(el.id, x => { x.fontFamily = FONT_FAMILY[value] ?? 2; }),
    }),
    h("div.insp-grid-2", {},
      select({
        label: "Weight", aria: "Font weight", attr: "data-insp-weight", disabled, value: String(typo.weight ?? 400),
        options: [400, 500, 600, 700, 800].map(w => [String(w), String(w)]), onCommit: weight => write(() => ({ weight: Number(weight) })),
      }),
      numInput({ key: "font-size", label: "Size", value: el.fontSize ?? 20, disabled, min: 6, max: 256, onCommit: v => commitNative(el.id, x => { x.fontSize = v; }) }),
      numInput({ key: "line-height", label: "Line H", value: el.lineHeight ?? 1.25, disabled, min: 0.5, max: 10, onCommit: v => commitNative(el.id, x => { x.lineHeight = v; }) }),
      numInput({ key: "letter-spacing", label: "Track", value: typo.letterSpacing ?? 0, disabled, min: -10, max: 40, onCommit: letterSpacing => write(() => ({ letterSpacing })) }),
      numInput({ key: "max-lines", label: "Max lines", value: typo.maxLines ?? 0, disabled, min: 0, max: 100, onCommit: v => write(() => ({ maxLines: Math.round(v) || undefined })) })),
    h("div.insp-row-wrap", {},
      ...["left", "center", "right"].map(a => h("button.c" + ((el.textAlign ?? "left") === a ? ".on" : ""), {
        type: "button", disabled, "data-insp-text-align": a, onclick: () => commitNative(el.id, x => { x.textAlign = a; }),
      }, title(a))),
      h("button.c" + (typo.italic ? ".on" : ""), {
        type: "button", disabled, "aria-pressed": String(Boolean(typo.italic)), "data-insp-italic": "1", onclick: () => write(now => ({ italic: !now.italic })),
      }, "Italic")));
}

/** @param {Context} ctx @param {any} target */
export function renderTypography(ctx, target) {
  if (target.kind === "artboard-node" && TEXT_TYPES.has(target.node.type)) return artboardText(ctx, target);
  return target.kind === "native" && target.el.type === "text" ? boardText(ctx, target) : null;
}
