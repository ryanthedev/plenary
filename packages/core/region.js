// @ts-check
// Which elements a selection gesture picks: a box takes what lies wholly in it, a freehand loop what it encloses or
// crosses. Groups are picked whole and a label picks its container.
//
// One RegionPick lives as long as one gesture on one Doc and is asked on every pointer move, so it does the least it can:
// the spatial index narrows down the candidates, outlines are worked out once, and a finished stretch of the loop is
// tested once (what it crossed stays crossed). A change to the Doc starts it over.

import { isLabel, layerOf } from "./model.js";
import { bounds, boxInBox, outlinePoints, crossesPolyline, insideLoop } from "./geometry.js";
import { spatialIndex } from "./spatial.js";

/** @typedef {[number, number]} Point */
/** @typedef {{ x: number, y: number, w: number, h: number }} Box */

/** @param {ReadonlyArray<ReadonlyArray<number>>} pts */
function boxOf(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1 };
}
const apart = (a, b) => a.x0 > b.x1 || b.x0 > a.x1 || a.y0 > b.y1 || b.y0 > a.y1;

export class RegionPick {
  /** @param {import("./doc.js").Doc} doc */
  constructor(doc) { this.doc = doc; this.restart(); }

  restart() {
    this.rev = this.doc.rev;
    /** @type {Map<string, Box>} */
    this.boxes = new Map();
    /** @type {Map<string, { pts: number[][], box: ReturnType<typeof boxOf>, target: any } | null>} */
    this.outlines = new Map();
    /** Ids of the elements that the finished part of the loop crosses, and how many of its points are done. */
    this.crossed = new Set();
    this.done = 0;
    /** @type {Map<string, string[]> | null} */
    this.groups = null;
  }
  fresh() { if (this.rev !== this.doc.rev) this.restart(); }

  /** The ids that a box picks. @param {Box} box @returns {Set<string>} */
  inBox(box) {
    this.fresh();
    const out = new Set();
    for (const el of spatialIndex(this.doc).queryRect(box.x, box.y, box.x + box.w, box.y + box.h)) {
      if (isLabel(el)) continue;
      let b = this.boxes.get(el.id);
      if (!b) this.boxes.set(el.id, b = bounds(el, this.doc));
      if (boxInBox(b, box)) this.add(el, out);
    }
    return out;
  }

  /**
   * The ids that the loop through `path` to `tip` and back to its start picks. Between calls `path` may only grow.
   * @param {Point[]} path @param {Point} tip @returns {Set<string>}
   */
  inLoop(path, tip) {
    this.fresh();
    for (; this.done < path.length - 1; this.done++) this.cross(path[this.done], path[this.done + 1], this.crossed);
    const hit = new Set(this.crossed), loop = [...path, tip], area = boxOf(loop), out = new Set();
    this.cross(path[path.length - 1], tip, hit);
    this.cross(tip, path[0], hit);
    for (const el of spatialIndex(this.doc).queryRect(area.x0, area.y0, area.x1, area.y1)) {
      const o = this.outline(el);
      if (!o) continue;
      // Not crossed: it is wholly inside or wholly outside, so any one of its points tells.
      const [x, y] = o.pts[0];
      if (hit.has(el.id) || (x >= area.x0 && x <= area.x1 && y >= area.y0 && y <= area.y1 && insideLoop(o.pts[0], loop))) this.add(o.target, out);
    }
    return out;
  }

  /** @param {Point} a @param {Point} b @param {Set<string>} into */
  cross(a, b, into) {
    const s = boxOf([a, b]);
    for (const el of spatialIndex(this.doc).queryRect(s.x0, s.y0, s.x1, s.y1)) {
      if (into.has(el.id)) continue;
      const o = this.outline(el);
      if (o && !apart(s, o.box) && crossesPolyline(a, b, o.pts)) into.add(el.id);
    }
  }

  outline(el) {
    let o = this.outlines.get(el.id);
    if (o === undefined) {
      const target = isLabel(el) ? this.doc.get(el.containerId) : el;
      const pts = target && this.doc.isLayerVisible(layerOf(target)) ? outlinePoints(this.doc, el) : null;
      o = pts?.length ? { pts, box: boxOf(pts), target } : null;
      this.outlines.set(el.id, o);
    }
    return o;
  }

  /** Add an element, or the whole of its outermost group. @param {any} el @param {Set<string>} out */
  add(el, out) {
    if (out.has(el.id)) return;
    out.add(el.id);
    const g = el.groupIds?.[el.groupIds.length - 1];
    if (!g) return;
    if (!this.groups) {
      this.groups = new Map();
      for (const e of this.doc.live()) for (const id of e.groupIds ?? []) {
        const ids = this.groups.get(id);
        if (ids) ids.push(e.id); else this.groups.set(id, [e.id]);
      }
    }
    for (const id of this.groups.get(g) ?? []) out.add(id);
  }
}
