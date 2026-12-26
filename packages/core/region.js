// @ts-check
// Which elements a selection gesture picks: a box takes what lies wholly in it, a freehand loop what it encloses or
// crosses. Groups are picked whole and a label picks its container.
//
// One RegionPick lives as long as one gesture on one Doc and is asked on every pointer move, so it does the least it can:
// the spatial index narrows down the candidates, outlines are worked out once, and a finished stretch of the loop is
// tested once: what it crossed stays crossed, and each element keeps how often it winds round it. A change to the Doc
// starts all over but the windings, which hold for as long as the element's point stays where it is.

import { isLabel, layerOf } from "./model.js";
import { bounds, boxInBox, outlinePoints, crossesPolyline, turnAround } from "./geometry.js";
import { spatialIndex } from "./spatial.js";

/** @typedef {[number, number]} Point */
/** @typedef {{ x: number, y: number, w: number, h: number }} Box */

const noBox = () => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
/** @param {ReturnType<typeof noBox>} box @param {ReadonlyArray<number>} p */
function widen(box, [x, y]) {
  if (x < box.x0) box.x0 = x;
  if (x > box.x1) box.x1 = x;
  if (y < box.y0) box.y0 = y;
  if (y > box.y1) box.y1 = y;
  return box;
}
/** @param {ReadonlyArray<ReadonlyArray<number>>} pts */
const boxOf = pts => pts.reduce(widen, noBox());
const apart = (a, b) => a.x0 > b.x1 || b.x0 > a.x1 || a.y0 > b.y1 || b.y0 > a.y1;

export class RegionPick {
  /** @param {import("./doc.js").Doc} doc */
  constructor(doc) {
    this.doc = doc;
    /** The box around the first `boxed` points of the loop. */
    this.area = noBox();
    this.boxed = 0;
    /** How often the loop's first `done` edges wind round an element's point. @type {Map<string, { x: number, y: number, done: number, turns: number }>} */
    this.windings = new Map();
    this.restart();
  }

  restart() {
    this.rev = this.doc.rev;
    /** @type {Map<string, Box>} */
    this.boxes = new Map();
    /** @type {Map<string, { pts: number[][], box: ReturnType<typeof boxOf>, target: any } | null>} */
    this.outlines = new Map();
    /** Ids of the elements that the finished part of the loop crosses, and how many of its points are done. */
    this.crossed = new Set();
    this.done = 0;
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
    for (; this.boxed < path.length; this.boxed++) widen(this.area, path[this.boxed]);
    const hit = new Set(this.crossed), area = widen({ ...this.area }, tip), out = new Set();
    this.cross(path[path.length - 1], tip, hit);
    this.cross(tip, path[0], hit);
    for (const el of spatialIndex(this.doc).queryRect(area.x0, area.y0, area.x1, area.y1)) {
      const o = this.outline(el);
      if (!o) continue;
      // Not crossed: it is wholly inside or wholly outside, so any one of its points tells.
      const [x, y] = o.pts[0];
      if (hit.has(el.id) || (x >= area.x0 && x <= area.x1 && y >= area.y0 && y <= area.y1 && this.winds(el.id, o.pts[0], path, tip))) this.add(o.target, out);
    }
    return out;
  }

  /** Is point `p` of element `id` inside the loop? Only the edges that are new since the last call are looked at. */
  winds(id, p, path, tip) {
    let w = this.windings.get(id);
    if (!w || w.x !== p[0] || w.y !== p[1]) this.windings.set(id, w = { x: p[0], y: p[1], done: 0, turns: 0 });
    for (; w.done < path.length - 1; w.done++) w.turns += turnAround(p, path[w.done], path[w.done + 1]);
    return w.turns + turnAround(p, path[path.length - 1], tip) + turnAround(p, tip, path[0]) !== 0;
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

  /** Add what picking `el` picks. @param {any} el @param {Set<string>} out */
  add(el, out) { if (!out.has(el.id)) for (const id of this.doc.pickedWith(el)) out.add(id); }
}
