// @ts-check
import { styleExtent } from "./style.js";
// Uniform-grid spatial index over Doc's visible elements (M3 Phase 1).
// Pure core module: no DOM or host globals. Supports incremental patching on in-place Doc edits
// and falls back to full rebuild on structural Doc changes. Preserves exact `doc.visible()` paint order.

import { strokeWidthOf, sketchPad, isLinear, isLabel } from "./model.js";
import { bbox, bounds, drawnPoints, isObstacle, labelBox, toWorld } from "./geometry.js";
import { labelSurelyFits, largestLabelBox } from "./text.js";

export const DEFAULT_CELL_SIZE = 256;
const MAX_CELLS_PER_EL = 64;
const CELL_BIAS = 33554432;     // 2^25 -> safe packed numeric keys for cell coords in [-2^25, 2^25 - 1]
const CELL_STRIDE = 67108864;   // 2^26
const FAR_KEYS = 4294967296;    // 2^32: above every int32 key -> max packed key = 2^52 + 2^32 < Number.MAX_SAFE_INTEGER
const INT32_LIMIT = 2147483640;

/** @type {WeakMap<object, { rev: number, structRev: number, sortedRef: any, cellSize: number, index: SpatialIndex }>} */
const cache = new WeakMap();

/** Pack integer grid coordinates into a safe JS number (no string allocation in common range). Near cells get an int32: Maps hash those fastest. */
function cellKey(cx, cy) {
  if (cx >= -32768 && cx < 32768 && cy >= -32768 && cy < 32768) return (cx << 16) | (cy & 0xffff);
  const bx = cx + CELL_BIAS;
  const by = cy + CELL_BIAS;
  if (bx >= 0 && bx < CELL_STRIDE && by >= 0 && by < CELL_STRIDE) return FAR_KEYS + bx * CELL_STRIDE + by;
  return `${cx},${cy}`;
}

const isElbow = el => !!el.elbowed && isLinear(el) && el.type !== "freedraw";
/** Is the line drawn along a route worked out from other elements, rather than through its stored points? */
const isRouted = el => isElbow(el) || (isLinear(el) && !!(el.startBinding?.elementId || el.endBinding?.elementId));

// What an element is to the index: a surface that may lie behind text, and a shape that elbows route around.
const SURFACE = 1, OBSTACLE = 2;
const kindOf = el => (el.type === "text" || isLinear(el) ? 0 : isObstacle(el) ? SURFACE | OBSTACLE : SURFACE);

/**
 * Compute cell bounds `[c0x, c1x, c0y, c1y]` into `out` at `offset`, or write sentinel `[1, 0, 0, 0]`
 * when the element must live in `always` (linear labels, huge or non-finite boxes).
 * @param {import("./doc.js").Doc} doc
 * @param {any} el
 * @param {number} cellSize
 * @param {Int32Array} out
 * @param {number} off
 * @returns {boolean} true if grid-indexed, false if placed in `always`
 */
function writeCellRange(doc, el, cellSize, out, off) {
  let host = el;
  if (isLabel(el)) {
    host = doc.get(el.containerId);
    if (!host || isLinear(host)) { out[off] = 1; out[off + 1] = 0; out[off + 2] = 0; out[off + 3] = 0; return false; }
  }
  let x0, y0, x1, y1;
  const extent = strokeWidthOf(host) + sketchPad(host) + styleExtent(host);
  if (isLinear(host)) {
    // Arrowheads reach 12 + 3 × stroke width around an end (see paintElement).
    const pad = extent + Math.max(28, 12 + 3 * strokeWidthOf(host));
    if (isRouted(host)) {
      x0 = Infinity; y0 = Infinity; x1 = -Infinity; y1 = -Infinity;
      for (const p of drawnPoints(doc, host)) {
        x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]);
        x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]);
      }
      x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
    } else {
      const b = bbox(host);
      x0 = b.x - pad; y0 = b.y - pad; x1 = b.x + b.w + pad; y1 = b.y + b.h + pad;
    }
  } else if (!host.angle && host.type !== "text") {
    // Fast path for unrotated shapes/frames/media: zero object allocation.
    const w = host.width, h = host.height;
    const bx = w < 0 ? host.x + w : host.x;
    const by = h < 0 ? host.y + h : host.y;
    const bw = w < 0 ? -w : w;
    const bh = h < 0 ? -h : h;
    const pad = extent + 12;
    const topPad = host.type === "frame" ? Math.max(28, pad) : pad;
    x0 = bx - pad; y0 = by - topPad; x1 = bx + bw + pad; y1 = by + bh + pad;
  } else {
    const b = bounds(host);
    const pad = extent + 12;
    const topPad = host.type === "frame" ? Math.max(28, pad) : pad;
    x0 = b.x - pad; y0 = b.y - topPad; x1 = b.x + b.w + pad; y1 = b.y + b.h + pad;
  }
  const fits = toCells(x0, y0, x1, y1, cellSize, out, off);
  if (host === el || !el.text || labelSurelyFits(el, host)) return fits;
  // Wrapping is the slow part. Skip it when even the largest box it could give lands in the cells the shape is in.
  const most = host.angle ? null : largestLabelBox(el, host);
  if (fits && most) {
    toCells(Math.min(x0, most.x), Math.min(y0, most.y), Math.max(x1, most.x + most.width), Math.max(y1, most.y + most.height), cellSize, _outer, 0);
    if (_outer[0] === out[off] && _outer[1] === out[off + 1] && _outer[2] === out[off + 2] && _outer[3] === out[off + 3]) return true;
  }
  const label = labelBox(doc, el, host);
  for (let i = 0; i < 4; i++) {
    const corner = { x: label.x + (i & 1 ? label.width : 0), y: label.y + (i & 2 ? label.height : 0) };
    const p = host.angle ? toWorld(host, corner) : corner;
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
  }
  return toCells(x0, y0, x1, y1, cellSize, out, off);
}

const _outer = new Int32Array(4);

/** Write the cells that a world box covers, or the `always` sentinel when it is not finite or covers too many. */
function toCells(x0, y0, x1, y1, cellSize, out, off) {
  const c0x = Math.floor(x0 / cellSize), c1x = Math.floor(x1 / cellSize);
  const c0y = Math.floor(y0 / cellSize), c1y = Math.floor(y1 / cellSize);
  const span = (c1x - c0x + 1) * (c1y - c0y + 1);
  // A coordinate that isn't finite fails the first test or the limits.
  if (
    !(span > 0 && span <= MAX_CELLS_PER_EL) ||
    c0x < -INT32_LIMIT || c1x > INT32_LIMIT || c0y < -INT32_LIMIT || c1y > INT32_LIMIT
  ) {
    out[off] = 1; out[off + 1] = 0; out[off + 2] = 0; out[off + 3] = 0;
    return false;
  }
  out[off] = c0x; out[off + 1] = c1x; out[off + 2] = c0y; out[off + 3] = c1y;
  return true;
}

const _tmpRange = new Int32Array(4);

export class SpatialIndex {
  /** @param {import("./doc.js").Doc} doc @param {number} [cellSize] */
  constructor(doc, cellSize = DEFAULT_CELL_SIZE) {
    this.cellSize = cellSize;
    this.elements = doc.visible();
    const n = this.elements.length;
    /** @type {Map<number | string, number | number[]>} packed cell key -> single index or array of indices, for cells outside `_grid` */
    this.cells = new Map();
    /** Indices of elements too large for the grid, and of labels on lines (always visited). */
    this.always = [];
    /** Flat per-element cell bounds `[c0x, c1x, c0y, c1y]` (`c0x > c1x` means in `always`). */
    this.elCells = new Int32Array(n * 4);
    /** @type {Map<string, number | number[]>} container shape id -> single label index or array of label indices */
    this.containerLabels = new Map();
    /** @type {Map<string, number[]>} bound element id -> indices of the arrows and lines that end on it */
    this.boundArrows = new Map();
    /** @type {Map<number, string[]>} arrow index -> the ids it is listed under in `boundArrows` */
    this._arrowEnds = new Map();
    /** @type {Set<number>} indices of elbows: any shape may be in their way, so any move may reroute them */
    this._elbows = new Set();
    this._kinds = new Uint8Array(n);
    /** Reusable dedup mark table for zero-Set `queryRect`. */
    this._seen = new Uint32Array(n);
    this._stamp = 0;

    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (let i = 0; i < n; i++) {
      const el = this.elements[i];
      if (isLabel(el) && el.containerId) {
        const prev = this.containerLabels.get(el.containerId);
        if (prev === undefined) this.containerLabels.set(el.containerId, i);
        else if (typeof prev === "number") this.containerLabels.set(el.containerId, [prev, i]);
        else prev.push(i);
      }
      this._kinds[i] = kindOf(el);
      if (isRouted(el)) this._linkArrow(i, el);
      const off = i * 4;
      if (!writeCellRange(doc, el, cellSize, this.elCells, off)) {
        this.always.push(i);
        continue;
      }
      left = Math.min(left, this.elCells[off]); right = Math.max(right, this.elCells[off + 1]);
      top = Math.min(top, this.elCells[off + 2]); bottom = Math.max(bottom, this.elCells[off + 3]);
    }

    // The cells of a board are mostly next to each other: an array over them is much faster to fill than a Map.
    const wide = right - left + 1, high = bottom - top + 1;
    const dense = wide > 0 && wide * high <= Math.max(1024, n * 4);
    this._left = left; this._top = top;
    this._wide = dense ? wide : 0;
    this._high = dense ? high : 0;
    /** @type {(number | number[] | undefined)[]} what `cells` holds, by column then row, for the cells the board covered when built */
    this._grid = new Array(this._wide * this._high).fill(undefined);
    for (let i = 0; i < n; i++) this._insert(i);
  }

  /** How many cells list an element. */
  get cellCount() { return this.cells.size + this._grid.filter(entry => entry !== undefined).length; }

  /** What is listed in a cell: nothing, one index, or several. */
  _cell(cx, cy) {
    const x = cx - this._left, y = cy - this._top;
    return x >= 0 && x < this._wide && y >= 0 && y < this._high ? this._grid[x * this._high + y] : this.cells.get(cellKey(cx, cy));
  }

  /** @param {number} cx @param {number} cy @param {number | number[] | undefined} entry */
  _setCell(cx, cy, entry) {
    const x = cx - this._left, y = cy - this._top;
    if (x >= 0 && x < this._wide && y >= 0 && y < this._high) this._grid[x * this._high + y] = entry;
    else if (entry === undefined) this.cells.delete(cellKey(cx, cy));
    else this.cells.set(cellKey(cx, cy), entry);
  }

  /** List element `idx` in each of its cells. */
  _insert(idx) {
    const off = idx * 4, c1x = this.elCells[off + 1], c0y = this.elCells[off + 2], c1y = this.elCells[off + 3];
    for (let cx = this.elCells[off]; cx <= c1x; cx++) {
      for (let cy = c0y; cy <= c1y; cy++) {
        const cur = this._cell(cx, cy);
        if (cur === undefined) this._setCell(cx, cy, idx);
        else if (typeof cur === "number") this._setCell(cx, cy, [cur, idx]);
        else cur.push(idx);
      }
    }
  }

  /** List the arrow at `idx` under the elements it is bound to now, and no longer under those it was. */
  _linkArrow(idx, el) {
    for (const id of this._arrowEnds.get(idx) ?? []) {
      const left = this.boundArrows.get(id).filter(i => i !== idx);
      if (left.length) this.boundArrows.set(id, left);
      else this.boundArrows.delete(id);
    }
    const ends = [];
    if (isLinear(el)) for (const binding of [el.startBinding, el.endBinding]) {
      const id = binding?.elementId;
      if (!id || ends.includes(id)) continue;
      ends.push(id);
      const arrows = this.boundArrows.get(id);
      if (arrows) arrows.push(idx);
      else this.boundArrows.set(id, [idx]);
    }
    if (ends.length) this._arrowEnds.set(idx, ends);
    else this._arrowEnds.delete(idx);
    if (isElbow(el)) this._elbows.add(idx);
    else this._elbows.delete(idx);
  }

  /** Incrementally update one element, and the labels and arrows bound to it, after an in-place Doc edit. */
  patch(doc, idx, el) {
    if (this._patchBound(doc, idx, el)) this._rerouteElbows(doc);
  }

  /** `patch`, but for elbows: returns whether the edit may have rerouted them. */
  _patchBound(doc, idx, el) {
    const kind = kindOf(el), obstacle = ((kind | this._kinds[idx]) & OBSTACLE) !== 0;
    this.elements[idx] = el;
    this._kinds[idx] = kind;
    if (isRouted(el) || this._arrowEnds.has(idx) || this._elbows.has(idx)) this._linkArrow(idx, el);
    this._updateOne(doc, idx, el);
    const lbls = this.containerLabels.get(el.id);
    if (typeof lbls === "number") this._updateOne(doc, lbls, this.elements[lbls]);
    else if (lbls) for (const i of lbls) this._updateOne(doc, i, this.elements[i]);
    for (const i of this.boundArrows.get(el.id) ?? []) this._updateOne(doc, i, this.elements[i]);
    return obstacle;
  }

  _rerouteElbows(doc) {
    for (const i of this._elbows) this._updateOne(doc, i, this.elements[i]);
  }

  _updateOne(doc, idx, el) {
    const off = idx * 4;
    const oc0x = this.elCells[off], oc1x = this.elCells[off + 1];
    const oc0y = this.elCells[off + 2], oc1y = this.elCells[off + 3];
    const inGrid = writeCellRange(doc, el, this.cellSize, _tmpRange, 0);
    const nc0x = _tmpRange[0], nc1x = _tmpRange[1], nc0y = _tmpRange[2], nc1y = _tmpRange[3];
    if (oc0x === nc0x && oc1x === nc1x && oc0y === nc0y && oc1y === nc1y) return;

    // Remove from old cells / always.
    if (oc0x > oc1x) {
      const pos = this.always.indexOf(idx);
      if (pos >= 0) {
        const last = this.always.pop();
        if (pos < this.always.length) this.always[pos] = last;
      }
    } else {
      for (let cx = oc0x; cx <= oc1x; cx++) {
        for (let cy = oc0y; cy <= oc1y; cy++) {
          const cur = this._cell(cx, cy);
          if (cur === undefined) continue;
          if (typeof cur === "number") {
            if (cur === idx) this._setCell(cx, cy, undefined);
          } else {
            const pos = cur.indexOf(idx);
            if (pos >= 0) {
              const last = cur.pop();
              if (pos < cur.length) cur[pos] = last;
              if (cur.length === 0) this._setCell(cx, cy, undefined);
              else if (cur.length === 1) this._setCell(cx, cy, cur[0]);
            }
          }
        }
      }
    }

    // Insert into new cells / always.
    this.elCells[off] = nc0x; this.elCells[off + 1] = nc1x;
    this.elCells[off + 2] = nc0y; this.elCells[off + 3] = nc1y;
    if (inGrid) this._insert(idx);
    else this.always.push(idx);
  }

  /**
   * Elements whose indexed bounds intersect `[x0, y0, x1, y1]`, in exact `doc.visible()` paint order.
   * Deduplicated across cells with a reusable stamp array (zero Set allocation).
   */
  queryRect(x0, y0, x1, y1) {
    const cs = this.cellSize;
    // No element is gridded past INT32_LIMIT (writeCellRange). Beyond 2^53 `cx++` would not even advance: clamp, so a
    // query out there visits no cells, only `always`.
    const c0x = Math.max(-INT32_LIMIT, Math.floor(x0 / cs)), c1x = Math.min(INT32_LIMIT, Math.floor(x1 / cs));
    const c0y = Math.max(-INT32_LIMIT, Math.floor(y0 / cs)), c1y = Math.min(INT32_LIMIT, Math.floor(y1 / cs));
    // If the query itself spans a huge number of cells, a linear scan is cheaper than cell hashing.
    if (!(c0x <= c1x && c0y <= c1y)) return this.always.slice().sort((a, b) => a - b).map(i => this.elements[i]);
    if ((c1x - c0x + 1) * (c1y - c0y + 1) > 1024) return this.elements;
    let stamp = ++this._stamp;
    if (stamp === 0xffffffff) {
      this._seen.fill(0);
      stamp = this._stamp = 1;
    }
    const seen = this._seen;
    const indices = [];
    const always = this.always;
    for (let i = 0; i < always.length; i++) {
      const idx = always[i];
      seen[idx] = stamp;
      indices.push(idx);
    }
    for (let cx = c0x; cx <= c1x; cx++) {
      for (let cy = c0y; cy <= c1y; cy++) {
        const cur = this._cell(cx, cy);
        if (cur === undefined) continue;
        if (typeof cur === "number") {
          if (seen[cur] !== stamp) { seen[cur] = stamp; indices.push(cur); }
        } else {
          for (let j = 0; j < cur.length; j++) {
            const idx = cur[j];
            if (seen[idx] !== stamp) { seen[idx] = stamp; indices.push(idx); }
          }
        }
      }
    }
    indices.sort((a, b) => a - b);
    const out = new Array(indices.length);
    const els = this.elements;
    for (let i = 0; i < indices.length; i++) out[i] = els[indices[i]];
    return out;
  }

  /**
   * The elements that may paint a surface behind element `id` within `[x0, y0, x1, y1]`: those below it in paint order,
   * bottom first, without text and lines. Null when there are none, or when `id` itself is not there.
   */
  querySurfacesBelow(id, x0, y0, x1, y1) {
    const cs = this.cellSize, els = this.elements, kinds = this._kinds;
    const c0x = Math.max(-INT32_LIMIT, Math.floor(x0 / cs)), c1x = Math.min(INT32_LIMIT, Math.floor(x1 / cs));
    const c0y = Math.max(-INT32_LIMIT, Math.floor(y0 / cs)), c1y = Math.min(INT32_LIMIT, Math.floor(y1 / cs));
    const out = [];
    let top = -1;
    const take = i => {
      if (els[i].id === id) top = i;
      else if (kinds[i] & SURFACE) out.push(i);
    };
    if ((c1x - c0x + 1) * (c1y - c0y + 1) > 1024) for (let i = 0; i < els.length; i++) take(i);
    else {
      for (const i of this.always) take(i);
      for (let cx = c0x; cx <= c1x; cx++) for (let cy = c0y; cy <= c1y; cy++) {
        const cur = this._cell(cx, cy);
        if (typeof cur === "number") take(cur);
        else if (cur) for (const i of cur) take(i);
      }
    }
    if (top < 0) return null;
    const below = out.filter(i => i < top).sort((a, b) => a - b);
    return below.length ? below.filter((i, k) => i !== below[k - 1]).map(i => els[i]) : null;
  }

  /** Elements near `(x, y)` within `pad` world units, in exact `doc.visible()` paint order. */
  queryPoint(x, y, pad = 0) {
    return this.queryRect(x - pad, y - pad, x + pad, y + pad);
  }
}

/** Lazily build, incrementally patch, or reuse the spatial index for `doc` at its current `doc.rev`. */
export function spatialIndex(doc, cellSize = DEFAULT_CELL_SIZE) {
  const entry = cache.get(doc);
  if (entry && entry.cellSize === cellSize) {
    if (entry.rev === doc.rev && entry.structRev === doc._structRev && entry.sortedRef === doc._sorted) {
      return entry.index;
    }
    const edits = doc._edits;
    if (
      entry.structRev === doc._structRev &&
      entry.sortedRef === doc._sorted &&
      edits && edits.length > 0 &&
      edits[0].rev <= entry.rev + 1 &&
      edits[edits.length - 1].rev === doc.rev
    ) {
      const idx = entry.index;
      let reroute = false;
      for (let i = 0; i < edits.length; i++) {
        const e = edits[i];
        if (e.rev > entry.rev && idx._patchBound(doc, e.idx, e.el)) reroute = true;
      }
      if (reroute) idx._rerouteElbows(doc);
      entry.rev = doc.rev;
      return idx;
    }
  }
  const index = new SpatialIndex(doc, cellSize);
  cache.set(doc, { rev: doc.rev, structRev: doc._structRev, sortedRef: doc._sorted, cellSize, index });
  return index;
}
