// @ts-check
import { isLabel, isLinear, zOf } from "./model.js";
import { standaloneLayout, textWidth } from "./text.js";
import { ancestorFrames } from "./frame-tree.js";

const number = (v) => (Number.isFinite(v) ? v : 0);
const child = (el) => el.customData?.layoutChild;
const config = (el) => {
  const layout = el?.type === "frame" && el.customData?.autoLayout;
  return layout?.dir === "row" || layout?.dir === "column" ? layout : null;
};
const offset = (placement, free) => (placement === "center" ? free / 2 : placement === "end" ? free : 0);
const compare = (a, b) =>
  number(child(a)?.order) - number(child(b)?.order) ||
  number(zOf(a)) - number(zOf(b)) ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Solve a single frame in world units. The result includes the frame for hug sizing.
 * @returns {Map<string, {x:number, y:number, width:number, height:number}>}
 */
export function solveAutoLayout(frame, children) {
  const layout = config(frame),
    boxes = new Map();
  if (!layout) return boxes;
  const row = layout.dir !== "column";
  const [main, cross] = row ? ["w", "h"] : ["h", "w"];
  const [t, r, b, l] = [0, 1, 2, 3].map((i) => number(layout.pad?.[i]));
  const mainPad = row ? l + r : t + b,
    crossPad = row ? t + b : l + r;
  const sizing = child(frame)?.sizing ?? layout.sizing;
  const hug = sizing?.[main] === "hug",
    hugCross = sizing?.[cross] === "hug";
  const flow = children
    .filter(
      (e) => e.id !== frame.id && !e.isDeleted && !isLabel(e) && !isLinear(e) && child(e)?.pos !== "absolute",
    )
    .sort(compare);
  let gap = number(layout.gap),
    used = gap * Math.max(0, flow.length - 1),
    largest = 0,
    fills = 0;
  const entries = flow.map((el) => {
    const mode = child(el)?.sizing;
    let w = el.width,
      h = el.height;
    if (el.type === "text" && (mode?.w === "hug" || mode?.h === "hug")) {
      const layout = standaloneLayout(mode.w === "hug" ? { ...el, autoResize: true } : el);
      const lines = layout.text.split("\n");
      if (mode.w === "hug")
        w = lines.reduce((max, line) => Math.max(max, textWidth(line, el.fontSize, el.fontFamily, layout)), 0);
      if (mode.h === "hug") h = lines.length * el.fontSize * (el.lineHeight ?? 1.25);
    }
    const size = row ? w : h,
      breadth = row ? h : w;
    const fill = !hug && mode?.[main] === "fill";
    if (fill) fills++;
    else used += size;
    largest = Math.max(largest, breadth);
    return { el, size, breadth, fill, stretch: !hugCross && mode?.[cross] === "fill" };
  });
  const length = hug ? Math.max(0, used + mainPad) : row ? frame.width : frame.height;
  const extent = hugCross ? Math.max(0, largest + crossPad) : row ? frame.height : frame.width;
  const free = Math.max(0, length - mainPad - used),
    available = Math.max(0, extent - crossPad);
  const box = (x, y, w, h) =>
    row
      ? { x: frame.x + x, y: frame.y + y, width: w, height: h }
      : { x: frame.x + y, y: frame.y + x, width: h, height: w };
  boxes.set(frame.id, box(0, 0, length, extent));
  let cursor = (row ? l : t) + (fills ? 0 : offset(layout.justify, free));
  if (!fills && layout.justify === "space-between" && flow.length > 1) gap += free / (flow.length - 1);
  for (const entry of entries) {
    const w = entry.fill ? free / fills : entry.size,
      h = entry.stretch ? available : entry.breadth;
    boxes.set(entry.el.id, box(cursor, (row ? t : l) + offset(layout.align, available - h), w, h));
    cursor += w + gap;
  }
  return boxes;
}

/** Measure nested frames bottom-up. Resolve fill sizes top-down against the final parent boxes.
 * Drafts stay local until both passes finish, so intermediate positions never get versions.
 */
export function layoutChanges(doc, ids, before) {
  const affected = new Set();
  const include = (e) => {
    if (!e) return;
    if (config(e)) affected.add(e.id);
    if (e.frameId) for (const parent of ancestorFrames(doc, e)) if (config(parent)) affected.add(parent.id);
  };
  for (const id of ids) {
    include(doc.get(id));
    include(before?.get(id));
  }
  if (!affected.size) return [];
  const children = new Map(),
    drafts = new Map();
  const get = (id) => drafts.get(id) ?? doc.get(id);
  for (const e of doc.live()) {
    if (!e.frameId || isLabel(e)) continue;
    if (!children.has(e.frameId)) children.set(e.frameId, []);
    children.get(e.frameId).push(e.id);
  }
  const frames = [];
  for (const id of affected) {
    const f = doc.get(id);
    if (!config(f)) continue;
    const parents = ancestorFrames(doc, f);
    if (f.frameId === id || parents.some((p) => p.frameId === id)) continue;
    frames.push({ id, depth: parents.length });
    for (const kid of children.get(id) ?? []) if (config(get(kid))) affected.add(kid);
  }
  frames.sort((a, b) => b.depth - a.depth);
  const place = (id, box) => {
    const el = get(id),
      dx = box.x - el.x,
      dy = box.y - el.y;
    if (!dx && !dy && el.width === box.width && el.height === box.height) return;
    drafts.set(id, { ...el, ...box });
    if (el.type !== "frame" || (!dx && !dy)) return;
    const queue = new Set(children.get(id));
    for (const key of queue) {
      if (key === id) continue;
      const e = get(key);
      drafts.set(key, { ...e, x: e.x + dx, y: e.y + dy });
      for (const kid of children.get(key) ?? []) queue.add(kid);
    }
  };
  const solve = (id) => solveAutoLayout(get(id), (children.get(id) ?? []).map(get));
  for (const { id } of frames) place(id, solve(id).get(id));
  for (const { id } of frames.reverse()) for (const [key, box] of solve(id)) place(key, box);
  return [...drafts.values()].filter((e) => {
    const old = doc.get(e.id);
    return e.x !== old.x || e.y !== old.y || e.width !== old.width || e.height !== old.height;
  });
}
