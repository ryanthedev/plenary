// @ts-check
// Fill, opacity, corners, borders and shadows in the Design Inspector.
import { updateNodeStyle } from "./artboard-author.js";
import { h } from "./dom.js";
import { patchNativeStyle, renderBorders, renderShadows } from "./inspector-effects.js";
import { CORNERS, cornersOf } from "./inspector-values.js";

/** @typedef {import("./design-inspector.js").InspectorContext} Context */
const CORNER_LABELS = ["TL", "TR", "BR", "BL"];
const isGradient = fill => Boolean(fill && typeof fill === "object" && Array.isArray(fill.stops));
const angleOf = fill => { const n = typeof fill?.angle === "number" ? fill.angle : parseFloat(fill?.angle); return Number.isFinite(n) ? n : 90; };

/** @param {Context} ctx @param {any} target */
function renderFill(ctx, target) {
  const { commitArtboard, commitNative, disabled, isArt, numInput, colorTrigger, toggle } = ctx;
  const { el, node } = target;
  const fillOf = x => (isArt ? x?.style?.fill ?? x?.style?.background ?? "#ffffff" : x?.customData?.style?.fill ?? x?.backgroundColor ?? "transparent");
  const fill = fillOf(isArt ? node : el), gradient = isGradient(fill);
  const first = typeof fill === "string" && fill !== "transparent" ? fill : "#3B48E8";

  const solid = color => (isArt
    ? commitArtboard(target, (b, p) => updateNodeStyle(b, node.id, { fill: color }, p))
    : commitNative(el.id, x => {
      x.backgroundColor = color;
      if (!x.customData?.style?.fill) return;
      const { fill: _, ...style } = x.customData.style;
      x.customData = { ...x.customData, style };
    }));
  /** Change the gradient there is, or start one. @param {(gradient: any) => any} change */
  const write = (change = g => g) => {
    const next = now => change(isGradient(now) ? now : isArt
      ? { type: "linear-gradient", angle: "90deg", stops: [{ color: first, position: "0%" }, { color: "#818CF8", position: "100%" }] }
      : { type: "linear", angle: 90, stops: [{ color: first, offset: 0 }, { color: "#818CF8", offset: 1 }] });
    return isArt
      ? commitArtboard(target, (b, p) => updateNodeStyle(b, node.id, { fill: next(fillOf(b.nodes[node.id])) }, p))
      : commitNative(el.id, x => patchNativeStyle(x, { fill: next(fillOf(x)) }));
  };
  const stop = (i, label) => {
    const at = stops => (i ? stops.length - 1 : 0);
    return colorTrigger({
      id: `grad-${i}`, label: `Gradient ${label} color`, value: fill.stops[at(fill.stops)]?.color ?? first, disabled,
      onPick: color => write(g => ({ ...g, stops: g.stops.map((s, n) => (n === at(g.stops) ? { ...s, color } : s)) })),
    });
  };
  return [
    h("div.insp-row-wrap", {},
      toggle("Solid", !gradient, { attr: "data-insp-fill-mode", attrValue: "solid", disabled, onclick: () => solid(gradient ? fill.stops[0]?.color ?? first : first) }),
      toggle("Gradient", gradient, { attr: "data-insp-fill-mode", attrValue: "gradient", disabled, onclick: () => { if (!gradient) write(); } })),
    gradient
      ? h("div.insp-sub", {},
        fill.type === "radial-gradient" || fill.type === "radial" ? null : numInput({
          key: "grad-angle", label: "Angle°", value: angleOf(fill), disabled, min: -360, max: 360,
          onCommit: v => write(g => ({ ...g, angle: isArt ? `${v}deg` : v })),
        }),
        h("div.insp-grid-2", {}, stop(0, "start"), stop(1, "end")))
      : colorTrigger({ id: "fill", label: "Fill color", value: fill, disabled, onPick: solid }),
  ];
}

/** @param {Context} ctx @param {any} target @param {readonly any[]} presets @param {(color: string, opacity?: number) => string} toCss */
export function renderStyle(ctx, target, presets, toCss) {
  const { commitArtboard, commitNative, disabled, isArt, numInput, lengthInput, section } = ctx;
  const { el, node } = target, style = (isArt ? node.style : el.customData?.style) ?? {};
  const radii = isArt ? cornersOf(style.radius) : Array.isArray(style.radii) && style.radii.length === 4 ? style.radii : [0, 0, 0, 0];
  return section("style", "Style",
    renderFill(ctx, target),
    numInput({
      key: "opacity", label: "Opacity %", value: Math.round(isArt ? (style.opacity ?? 1) * 100 : el.opacity ?? 100), disabled, min: 0, max: 100,
      onCommit: v => (isArt
        ? commitArtboard(target, (b, p) => updateNodeStyle(b, node.id, { opacity: Math.round(v) / 100 }, p))
        : commitNative(el.id, x => { x.opacity = Math.round(v); })),
    }),
    isArt ? numInput({
      key: "backdrop-blur", label: "Glass Blur px", value: typeof style.backdropBlur === "number" ? style.backdropBlur : parseFloat(style.backdropBlur) || 0, disabled, min: 0, max: 200,
      onCommit: v => commitArtboard(target, (b, p) => updateNodeStyle(b, node.id, { backdropBlur: v > 0 ? Math.round(v) : undefined }, p)),
    }) : null,
    h("div.insp-sub-lab", {}, "Corner radius"),
    h("div.insp-grid-4", {}, ...CORNER_LABELS.map((label, i) => (isArt ? lengthInput : numInput)({
      key: `rad-${label}`, label, aria: `Radius ${CORNERS[i].replace(/[A-Z]/, c => " " + c.toLowerCase())}`, value: radii[i], disabled, min: 0,
      onCommit: v => (isArt
        ? commitArtboard(target, (b, p) => {
          const now = cornersOf(b.nodes[node.id]?.style?.radius);
          return updateNodeStyle(b, node.id, { radius: Object.fromEntries(CORNERS.map((corner, n) => [corner, n === i ? v : now[n]])) }, p);
        })
        : commitNative(el.id, x => {
          const now = x.customData?.style?.radii;
          patchNativeStyle(x, { radii: [0, 1, 2, 3].map(n => (n === i ? v : Array.isArray(now) && now.length === 4 ? now[n] : 0)) });
        })),
    }))),
    renderBorders(ctx, target),
    renderShadows(ctx, target, presets, toCss));
}
