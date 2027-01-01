// @ts-check
// Position, size and layout in the Design Inspector.
import { toggleAbsoluteBreakout, updateNodeLayout } from "./artboard-author.js";
import { h } from "./dom.js";
import { SIDES, fixedSize, moveTo, placeOf, sidesOf, sizingMode } from "./inspector-values.js";

/** @typedef {import("./design-inspector.js").InspectorContext} Context */
const PADS = ["T", "R", "B", "L"];
const AUTO_LAYOUT = { dir: "row", gap: 8, pad: [0, 0, 0, 0], align: "start", justify: "start" };
const title = s => s[0].toUpperCase() + s.slice(1);
const num = v => (typeof v === "number" && Number.isFinite(v) ? v : 0);
/** @param {any} x @param {any} patch */
const patchData = (x, patch) => { x.customData = { ...(x.customData ?? {}), ...patch }; };

/** @param {Context} ctx @param {any} target */
function geometry(ctx, target) {
  const { commitArtboard, commitNative, moveNative, rectOf, disabled, isArt, isRoot, numInput, lengthInput } = ctx;
  const { el, node, ast } = target, layout = node?.layout ?? {};
  if (!isArt || isRoot) {
    /** The element's size is what shows; the page brings the design to it. A design with a CSS length of its own keeps one. @param {"width" | "height"} prop */
    const size = prop => {
      const own = fixedSize(layout[prop]), css = typeof own === "string" && sizingMode(layout[prop]) === "fixed";
      const field = { key: prop[0], label: prop[0].toUpperCase(), value: css ? own : Math.round(el[prop]), disabled, min: 1 };
      if (!node) return numInput({ ...field, onCommit: v => commitNative(el.id, x => { x[prop] = v; }) });
      return lengthInput({
        ...field,
        onCommit: v => (css || typeof v === "string"
          ? commitArtboard(target, (b, p) => updateNodeLayout(b, node.id, { [prop]: v }, p), { key: prop[0] })
          : commitNative(el.id, x => { x[prop] = v; })),
      });
    };
    return h("div.insp-grid-2", {},
      numInput({ key: "x", label: "X", value: Math.round(el.x), disabled, onCommit: v => moveNative(el.id, "x", v) }),
      numInput({ key: "y", label: "Y", value: Math.round(el.y), disabled, onCommit: v => moveNative(el.id, "y", v) }),
      size("width"), size("height"),
      numInput({
        key: "rotation", label: "Rot°", value: Math.round((num(el.angle) * 180) / Math.PI), disabled, min: -360, max: 360,
        onCommit: v => commitNative(el.id, x => { x.angle = (v * Math.PI) / 180; }),
      }));
  }
  const place = placeOf(ast, node.id, rectOf), measured = rectOf(node.id), absolute = layout.position === "absolute";
  /** @param {"left" | "top"} side @param {"x" | "y"} axis */
  const at = (side, axis) => lengthInput({
    key: axis, label: axis.toUpperCase(), value: (absolute ? layout[side] : undefined) ?? (place ? Math.round(place[axis]) : ""), disabled,
    title: absolute ? undefined : "Placed by its parent. A value here makes it absolute.",
    onCommit: v => commitArtboard(target, (b, p) => moveTo(b, node.id, side, v, rectOf, p), { key: axis }),
  });
  /** @param {"width" | "height"} prop */
  const size = prop => {
    const own = sizingMode(layout[prop]) === "fixed" ? fixedSize(layout[prop]) : undefined;
    return lengthInput({
      key: prop[0], label: prop[0].toUpperCase(), value: own ?? (measured ? Math.round(measured[prop]) : ""), disabled, min: 0,
      title: own === undefined ? "Measured. A value here fixes it." : undefined,
      onCommit: v => commitArtboard(target, (b, p) => updateNodeLayout(b, node.id, { [prop]: v }, p), { key: prop[0] }),
    });
  };
  return h("div.insp-grid-2", {}, at("left", "x"), at("top", "y"), size("width"), size("height"));
}

/** @param {Context} ctx @param {any} target */
function toggles(ctx, target) {
  const { commitArtboard, commitNative, rectOf, disabled, isArt, isRoot, toggle } = ctx;
  const { el, node } = target, layout = node?.layout ?? {}, child = el.customData?.layoutChild;
  const absolute = isArt ? layout.position === "absolute" : child?.pos === "absolute";
  const clips = isArt ? layout.overflow === "hidden" : Boolean(el.customData?.frame?.clipsContent);
  return h("div.insp-row-wrap", {},
    (isArt ? !isRoot : el.frameId) ? toggle("Absolute", absolute, {
      attr: "data-insp-toggle", attrValue: "absolute", disabled,
      onclick: () => (isArt
        ? commitArtboard(target, (b, p) => {
          // It leaves the flow where it is, once that is known.
          const place = b.nodes[node.id]?.layout?.position === "absolute" ? null : placeOf(b, node.id, rectOf);
          return place ? moveTo(b, node.id, "left", place.x, rectOf, p) : toggleAbsoluteBreakout(b, node.id, p);
        })
        : commitNative(el.id, x => {
          const { pos, ...rest } = x.customData?.layoutChild ?? {};
          patchData(x, { layoutChild: pos === "absolute" ? rest : { ...rest, pos: "absolute" } });
        })),
    }) : null,
    (isArt || el.type === "frame") ? toggle("Clips content", clips, {
      attr: "data-insp-toggle", attrValue: "clips", disabled,
      onclick: () => (isArt
        ? commitArtboard(target, (b, p) => updateNodeLayout(b, node.id, { overflow: b.nodes[node.id]?.layout?.overflow === "hidden" ? "visible" : "hidden" }, p))
        : commitNative(el.id, x => patchData(x, { frame: { ...(x.customData?.frame ?? {}), clipsContent: !x.customData?.frame?.clipsContent } }))),
    }) : null);
}

/** @param {Context} ctx @param {any} target */
function sizing(ctx, target) {
  const { commitArtboard, commitNative, rectOf, disabled, isArt, isRoot, select } = ctx;
  const { el, node } = target, layout = node?.layout ?? {}, data = el.customData;
  /** @param {"w" | "h"} axis */
  const one = axis => {
    const prop = axis === "w" ? "width" : "height";
    const value = isArt ? sizingMode(layout[prop]) : data?.layoutChild?.sizing?.[axis] ?? data?.autoLayout?.sizing?.[axis] ?? "fixed";
    return select({
      label: `${axis.toUpperCase()} Size`, aria: `${title(prop)} sizing`, attr: "data-insp-sizing", attrValue: axis, value, disabled,
      options: [...(isArt ? ["auto"] : []), "fixed", "hug", "fill"].map(m => [m, title(m)]),
      onCommit: mode => {
        if (!isArt) return commitNative(el.id, x => {
          const sized = { ...(x.customData?.layoutChild?.sizing ?? {}), [axis]: mode };
          patchData(x, { layoutChild: { ...(x.customData?.layoutChild ?? {}), sizing: sized } });
          const auto = x.customData.autoLayout;
          if (x.type === "frame" && auto) patchData(x, { autoLayout: { ...auto, sizing: { ...(auto.sizing ?? {}), [axis]: mode } } });
        });
        return commitArtboard(target, (b, p) => {
          const now = b.nodes[node.id]?.layout?.[prop], own = sizingMode(now) === "fixed" ? fixedSize(now) : undefined;
          const shown = isRoot ? el[prop] : rectOf(node.id)?.[prop];
          const size = mode === "auto" ? undefined : mode === "fixed" ? own ?? Math.round(shown ?? 120) : mode;
          return updateNodeLayout(b, node.id, { [prop]: size }, p);
        });
      },
    });
  };
  return h("div.insp-grid-2", {}, one("w"), one("h"));
}

/** @param {Context} ctx @param {any} target */
function container(ctx, target) {
  const { commitArtboard, commitNative, disabled, isArt, toggle, select, numInput, lengthInput } = ctx;
  const { el, node } = target, layout = node?.layout ?? {}, auto = el.customData?.autoLayout ?? null;
  if (!isArt && el.type !== "frame") return null;
  /** @param {(now: any) => any} patch */
  const write = patch => (isArt
    ? commitArtboard(target, (b, p) => updateNodeLayout(b, node.id, patch(b.nodes[node.id]?.layout ?? {}), p))
    : commitNative(el.id, x => { const now = x.customData?.autoLayout ?? AUTO_LAYOUT; patchData(x, { autoLayout: { ...now, ...patch(now) } }); }));
  const display = isArt ? layout.display ?? (node.type === "grid" ? "grid" : "flex") : auto?.dir ? "flex" : "none";
  const direction = isArt ? layout.direction ?? "column" : auto?.dir ?? "row";
  const wraps = now => now.wrap === true || now.wrap === "wrap";
  const pads = isArt ? sidesOf(layout.padding) : PADS.map((_, i) => num(auto?.pad?.[i]));
  const flows = display === "flex" || display === "grid";
  const field = isArt ? lengthInput : numInput;
  return h("div.insp-sub", {},
    h("div.insp-row-wrap", {},
      ...(isArt ? ["flex", "grid", "block"] : ["flex", "none"]).map(d => toggle(d === "none" ? "Off" : title(d), display === d, {
        attr: "data-insp-display", attrValue: d, disabled,
        onclick: () => {
          if (isArt) return write(() => ({ display: d }));
          if (d === "flex") return write(now => ({ dir: now.dir ?? "row" }));
          return commitNative(el.id, x => { const { autoLayout, ...rest } = x.customData ?? {}; x.customData = rest; });
        },
      })),
      ...(display === "flex" ? ["row", "column"].map(d => toggle(d === "row" ? "Row" : "Col", direction === d, {
        attr: "data-insp-dir", attrValue: d, disabled, onclick: () => write(() => (isArt ? { direction: d } : { dir: d })),
      })) : []),
      display === "flex" ? toggle("Wrap", wraps(isArt ? layout : auto ?? {}), {
        attr: "data-insp-wrap", disabled, onclick: () => write(now => ({ wrap: isArt ? (wraps(now) ? "nowrap" : "wrap") : !now.wrap })),
      }) : null),
    flows ? h("div.insp-grid-2", {},
      field({ key: "gap", label: "Gap", value: (isArt ? layout.gap : auto?.gap) ?? 0, disabled, min: 0, onCommit: gap => write(() => ({ gap })) }),
      display === "grid" ? numInput({
        key: "columns", label: "Cols", value: typeof layout.columns === "string" ? "" : layout.columns ?? 2, disabled, min: 1, max: 24,
        placeholder: typeof layout.columns === "string" ? layout.columns : undefined, onCommit: v => write(() => ({ columns: Math.round(v) })),
      }) : null,
      select({
        label: "Align", aria: "Align items", attr: "data-insp-align", disabled, value: (isArt ? layout.align : auto?.align) ?? (isArt ? "stretch" : "start"),
        options: ["start", "center", "end", ...(isArt ? ["stretch"] : [])].map(v => [v, v]), onCommit: align => write(() => ({ align })),
      }),
      select({
        label: "Justify", aria: "Justify content", attr: "data-insp-justify", disabled, value: (isArt ? layout.justify : auto?.justify) ?? "start",
        options: ["start", "center", "end", ...(isArt ? ["between", "around", "evenly"] : ["space-between"])].map(v => [v, v]), onCommit: justify => write(() => ({ justify })),
      })) : null,
    flows || (isArt && sidesOf(layout.padding).some(Boolean)) ? h("div.insp-grid-4", {}, ...PADS.map((side, i) => field({
      key: `pad-${side}`, label: `P${side}`, aria: `Padding ${SIDES[i]}`, value: pads[i], disabled, min: 0,
      onCommit: v => write(now => (isArt
        ? { padding: Object.fromEntries(SIDES.map((s, n) => [s, n === i ? v : sidesOf(now.padding)[n]])) }
        : { pad: PADS.map((_, n) => (n === i ? v : num(now.pad?.[n]))) })),
    }))) : null);
}

/** @param {Context} ctx @param {any} target */
export function renderLayout(ctx, target) {
  // An artboard whose design is still loading has a place and a size on the board, and nothing else to change.
  if (ctx.isArt && !target.node) return ctx.section("layout", "Layout", geometry(ctx, target));
  return ctx.section("layout", "Layout", geometry(ctx, target), toggles(ctx, target), sizing(ctx, target), container(ctx, target));
}
