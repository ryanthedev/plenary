// @ts-check
// Borders and shadows in the Design Inspector.
import { clearNodeStyle, updateNodeStyle } from "./artboard-author.js";
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { SIDES, alphaOf, borderSides, patchBorder, withAlpha } from "./inspector-values.js";

/** @typedef {import("./design-inspector.js").InspectorContext} Context */
/** What the canvas paints of a native element's shadows. */
const MAX_NATIVE_SHADOWS = 4;
const LETTERS = ["T", "R", "B", "L"];
const STYLES = ["solid", "dashed", "dotted"];

/** @param {any} element @param {Record<string, any>} patch */
export function patchNativeStyle(element, patch) {
  element.customData = { ...(element.customData ?? {}), style: { ...(element.customData?.style ?? {}), ...patch } };
}

/** @param {Context} ctx @param {any} target */
export function renderBorders(ctx, target) {
  const { commitArtboard, commitNative, disabled, isArt, state, numInput, lengthInput, colorTrigger, changed } = ctx;
  const { el, node } = target, stored = isArt ? node.style?.border : el.customData?.style?.borders;
  const sides = borderSides(stored), only = state.borderSide, edited = only === null ? [0, 1, 2, 3] : [only];
  /** @param {readonly number[]} indexes @param {any} patch */
  const write = (indexes, patch) => (isArt
    ? commitArtboard(target, (b, p) => updateNodeStyle(b, node.id, { border: patchBorder(b.nodes[node.id]?.style?.border, indexes, patch) }, p))
    : commitNative(el.id, x => {
      const now = borderSides(x.customData?.style?.borders), fallback = now.find(Boolean)?.color ?? x.strokeColor ?? "#18181B";
      patchNativeStyle(x, { borders: Object.fromEntries(SIDES.map((side, i) => [side, { width: 0, color: fallback, ...now[i], ...(indexes.includes(i) && patch) }])) });
    }));
  const shown = edited.map(i => sides[i]), present = shown.filter(Boolean);
  const styles = new Set(present.map(s => s.style ?? "solid")), colors = new Set(present.map(s => s.color));
  const where = only === null ? "all sides" : SIDES[only], style = styles.size === 1 ? [...styles][0] : "";
  return h("div.insp-sub", {},
    h("div.insp-sub-lab", {}, "Borders (T / R / B / L)"),
    h("div.insp-grid-4", {}, ...LETTERS.map((label, i) => {
      const field = { key: `bw-${label}`, label, aria: `Border ${SIDES[i]} width`, value: sides[i]?.width ?? 0, disabled, min: 0, onCommit: width => write([i], { width }) };
      return isArt ? lengthInput(field) : numInput({ ...field, max: 64 });
    })),
    h("div.insp-row-wrap", { role: "group", "aria-label": "Sides the style and color apply to" }, ...[null, 0, 1, 2, 3].map(i => h("button.c" + (only === i ? ".on" : ""), {
      type: "button", disabled, "aria-pressed": String(only === i), "data-insp-border-side": i === null ? "all" : LETTERS[i],
      "aria-label": i === null ? "All border sides" : `Border ${SIDES[i]} only`,
      onclick: () => { state.borderSide = i; changed(); },
    }, i === null ? "All" : LETTERS[i]))),
    isArt ? h("label.insp-sel-wrap", {},
      h("span.insp-num-lab", {}, "Style"),
      h("select.field", { disabled, "aria-label": `Border style, ${where}`, "data-insp-border-style": "1", onchange: e => { if (e.target.value) write(edited, { style: e.target.value }); } },
        ...(styles.size > 1 ? [h("option", { value: "", selected: true }, "Mixed")] : []),
        ...[...STYLES, ...(style && !STYLES.includes(style) ? [style] : [])].map(s => h("option", { value: s, selected: style === s || (!style && !styles.size && s === "solid") }, s[0].toUpperCase() + s.slice(1))))) : null,
    colorTrigger({
      id: "border-color", label: `Border color, ${where}`, disabled,
      value: present[0]?.color ?? (isArt ? "#E3E0D8" : el.strokeColor ?? "#18181B"), text: colors.size > 1 ? "Mixed" : undefined,
      onPick: color => write(edited, { color }),
    }));
}

/** @param {Context} ctx @param {any} target @param {readonly any[]} presets @param {(color: string, opacity?: number) => string} toCss */
export function renderShadows(ctx, target, presets, toCss) {
  const { commitArtboard, commitNative, disabled, isArt, numInput, colorTrigger } = ctx;
  const { el, node } = target;
  const listOf = style => (Array.isArray(style?.shadows) ? style.shadows : []);
  const list = listOf(isArt ? node.style : el.customData?.style);
  /** @param {(list: any[]) => any[]} change */
  const write = change => (isArt
    ? commitArtboard(target, (b, p) => {
      const next = change(listOf(b.nodes[node.id]?.style));
      return next.length ? updateNodeStyle(b, node.id, { shadows: next }, p) : clearNodeStyle(b, node.id, ["shadows"], p);
    })
    : commitNative(el.id, x => patchNativeStyle(x, { shadows: change(listOf(x.customData?.style)) })));
  /** @param {number} i @param {(shadow: any) => any} change */
  const edit = (i, change) => write(now => now.map((shadow, n) => (n === i ? change(shadow) : shadow)));
  const make = ({ x, y, blur, spread, color, opacity }) => (isArt ? { x, y, blur, spread, color: toCss(color, opacity) } : { x, y, blur, spread, color, opacity });
  const full = !isArt && list.length >= MAX_NATIVE_SHADOWS;

  return h("div.insp-sub", {},
    h("div.insp-sub-lab", {}, "Elevation"),
    h("div.insp-row-wrap", {}, ...presets.map(({ id, label, shadow }) => {
      const on = shadow ? list.length === 1 && list[0].y === shadow.y && list[0].blur === shadow.blur : !list.length;
      return h("button.c" + (on ? ".on" : ""), {
        type: "button", disabled, "data-insp-shadow-preset": id, onclick: () => write(() => (shadow ? [make(shadow)] : [])),
      }, label);
    })),
    ...list.map((shadow, i) => {
      const n = i + 1, key = name => (i ? `${name}-${i}` : name), inset = shadow.inset === true || shadow.type === "inner";
      const alpha = isArt ? alphaOf(shadow.color) : shadow.opacity ?? 0.25;
      /** @param {string} name @param {string} label @param {string} prop @param {number} [min] */
      const field = (name, label, prop, min) => numInput({
        key: key(name), label, aria: `Shadow ${n} ${prop}`, value: shadow[prop] ?? 0, disabled, min, onCommit: v => edit(i, s => ({ ...s, [prop]: v })),
      });
      return h("div.insp-shadow", { role: "group", "aria-label": `Shadow ${n}`, "data-insp-shadow": String(i) },
        h("div.insp-grid-4", {},
          field("sh-x", "X", "x"), field("sh-y", "Y", "y"), field("sh-b", "Blur", "blur", 0), field("sh-s", "Sprd", "spread", isArt ? undefined : 0)),
        h("div.insp-shadow-row", {},
          colorTrigger({
            id: `shadow-${i}`, label: `Shadow ${n} color`, disabled, value: isArt ? shadow.color : toCss(shadow.color, shadow.opacity),
            onPick: color => edit(i, s => {
              if (isArt) return { ...s, color };
              return { ...s, color: withAlpha(color, 1) ?? s.color, opacity: alphaOf(color) ?? s.opacity };
            }),
          }),
          numInput({
            key: key("sh-a"), label: "Alpha %", aria: `Shadow ${n} alpha`, value: alpha === null ? "" : Math.round(alpha * 100), min: 0, max: 100,
            disabled: disabled || alpha === null, title: alpha === null ? "The token sets this shadow's alpha" : undefined,
            onCommit: v => edit(i, s => (isArt ? { ...s, color: withAlpha(s.color, v / 100) ?? s.color } : { ...s, opacity: v / 100 })),
          }),
          isArt ? h("button.c" + (inset ? ".on" : ""), {
            type: "button", disabled, "aria-pressed": String(inset), "aria-label": `Shadow ${n} inset`, "data-insp-shadow-inset": String(i),
            onclick: () => edit(i, ({ type, ...s }) => ({ ...s, inset: !(s.inset === true || type === "inner") })),
          }, "Inset") : null,
          h("button.c", {
            type: "button", disabled, title: `Remove shadow ${n}`, "aria-label": `Remove shadow ${n}`, "data-insp-shadow-remove": String(i),
            onclick: () => write(now => now.filter((_, at) => at !== i)),
          }, icon("trash", { size: 12 }))));
    }),
    h("button.c", {
      type: "button", disabled: disabled || full, "data-insp-shadow-add": "1", title: full ? `The canvas shows up to ${MAX_NATIVE_SHADOWS} shadows` : undefined,
      onclick: () => write(now => [...now, make({ x: 0, y: 2, blur: 6, spread: 0, color: "#18181b", opacity: 0.12 })]),
    }, "+ Add shadow"));
}
