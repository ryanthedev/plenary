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

/**
 * The elements in each frame, in `doc.live()` order, without labels: they follow their hosts.
 * @typedef {{ live: any[], structRev: number, rev: number, byFrame: Map<string, number[]>, frameOf: Map<number, string> }} FrameIndex
 */
/** @type {WeakMap<object, FrameIndex>} */
const frameIndexes = new WeakMap();

/** The frame `el` is laid out in, or null. */
const memberOf = (el) => (el.frameId && !isLabel(el) ? el.frameId : null);

/**
 * Edits in place keep every element's position in `live()` and are logged by the Doc (doc.js); replay those. Anything
 * else changed the order or the members, and starts a new index.
 * @returns {FrameIndex}
 */
function frameIndex(doc) {
  const live = doc.live(), edits = doc._edits ?? [];
  const old = frameIndexes.get(doc);
  const same = old && old.live === live && old.structRev === doc._structRev;
  if (same && old.rev === doc.rev) return old;
  if (same && edits.length && edits[0].rev <= old.rev + 1 && edits[edits.length - 1].rev === doc.rev) {
    for (const { rev, idx, el } of edits) if (rev > old.rev) moveMember(old, idx, memberOf(el));
    old.rev = doc.rev;
    return old;
  }
  const byFrame = new Map(), frameOf = new Map();
  for (let i = 0; i < live.length; i++) {
    const frameId = memberOf(live[i]);
    if (!frameId) continue;
    frameOf.set(i, frameId);
    const members = byFrame.get(frameId);
    if (members) members.push(i);
    else byFrame.set(frameId, [i]);
  }
  const index = { live, structRev: doc._structRev, rev: doc.rev, byFrame, frameOf };
  frameIndexes.set(doc, index);
  return index;
}

/** @param {FrameIndex} index @param {number} idx @param {string | null} frameId */
function moveMember({ byFrame, frameOf }, idx, frameId) {
  const from = frameOf.get(idx) ?? null;
  if (from === frameId) return;
  if (from) byFrame.set(from, byFrame.get(from).filter((i) => i !== idx));
  if (!frameId) { frameOf.delete(idx); return; }
  frameOf.set(idx, frameId);
  byFrame.set(frameId, [...(byFrame.get(frameId) ?? []), idx].sort((a, b) => a - b));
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
  const { live, byFrame } = frameIndex(doc);
  const childIds = (id) => (byFrame.get(id) ?? []).map((i) => live[i].id);
  const drafts = new Map();
  const get = (id) => drafts.get(id) ?? doc.get(id);
  // Each element is copied once, however often the two passes move it.
  const draft = (id) => {
    let el = drafts.get(id);
    if (!el) drafts.set(id, (el = { ...doc.get(id) }));
    return el;
  };
  const frames = [];
  for (const id of affected) {
    const f = doc.get(id);
    if (!config(f)) continue;
    const parents = ancestorFrames(doc, f);
    if (f.frameId === id || parents.some((p) => p.frameId === id)) continue;
    frames.push({ id, depth: parents.length });
    for (const kid of childIds(id)) if (config(get(kid))) affected.add(kid);
  }
  frames.sort((a, b) => b.depth - a.depth);
  const place = (id, box) => {
    const el = get(id),
      dx = box.x - el.x,
      dy = box.y - el.y;
    if (!dx && !dy && el.width === box.width && el.height === box.height) return;
    Object.assign(draft(id), box);
    if (el.type !== "frame" || (!dx && !dy)) return;
    const queue = new Set(childIds(id));
    for (const key of queue) {
      if (key === id) continue;
      const e = draft(key);
      e.x += dx;
      e.y += dy;
      for (const kid of childIds(key)) queue.add(kid);
    }
  };
  const solve = (id) => solveAutoLayout(get(id), childIds(id).map(get));
  for (const { id } of frames) place(id, solve(id).get(id));
  for (const { id } of frames.reverse()) for (const [key, box] of solve(id)) place(key, box);
  return [...drafts.values()].filter((e) => {
    const old = doc.get(e.id);
    return e.x !== old.x || e.y !== old.y || e.width !== old.width || e.height !== old.height;
  });
}
