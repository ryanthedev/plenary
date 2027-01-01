// @ts-check
import { styleExtent } from "./style.js";
// Uniform-grid spatial index over Doc's visible elements (M3 Phase 1).
// Pure core module: no DOM or host globals. Supports incremental patching on in-place Doc edits
// and falls back to full rebuild on structural Doc changes. Preserves exact `doc.visible()` paint order.

import { strokeWidthOf, sketchPad, isLinear, isLabel } from "./model.js";
import { bbox, bounds, labelBox, toWorld } from "./geometry.js";

export const DEFAULT_CELL_SIZE = 256;
const MAX_CELLS_PER_EL = 64;
const CELL_BIAS = 33554432;     // 2^25 -> safe packed numeric keys for cell coords in [-2^25, 2^25 - 1]
const CELL_STRIDE = 67108864;   // 2^26 -> max packed key = 2^52 < Number.MAX_SAFE_INTEGER
const INT32_LIMIT = 2147483640;

/** @type {WeakMap<object, { rev: number, structRev: number, sortedRef: any, cellSize: number, index: SpatialIndex }>} */
const cache = new WeakMap();

/** Pack integer grid coordinates into a safe JS number (no string allocation in common range). */
function cellKey(cx, cy) {
  const bx = cx + CELL_BIAS;
  const by = cy + CELL_BIAS;
  if (bx >= 0 && bx < CELL_STRIDE && by >= 0 && by < CELL_STRIDE) return bx * CELL_STRIDE + by;
  return `${cx},${cy}`;
}

/**
 * Compute cell bounds `[c0x, c1x, c0y, c1y]` into `out` at `offset`, or write sentinel `[1, 0, 0, 0]`
 * when the element must live in `always` (bound arrows, linear labels, huge or non-finite boxes).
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
    if (host.startBinding?.elementId || host.endBinding?.elementId) { out[off] = 1; out[off + 1] = 0; out[off + 2] = 0; out[off + 3] = 0; return false; }
    const b = bbox(host);
    const pad = extent + 28;
    x0 = b.x - pad; y0 = b.y - pad; x1 = b.x + b.w + pad; y1 = b.y + b.h + pad;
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
  if (host !== el) {
    const label = labelBox(doc, el, host);
    if (label) {
      const corners = [
        { x: label.x, y: label.y },
        { x: label.x + label.width, y: label.y },
        { x: label.x + label.width, y: label.y + label.height },
        { x: label.x, y: label.y + label.height },
      ];
      for (let i = 0; i < 4; i++) {
        const p = host.angle ? toWorld(host, corners[i]) : corners[i];
        x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
        x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
      }
    }
  }
  if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(x1) || !Number.isFinite(y1)) {
    out[off] = 1; out[off + 1] = 0; out[off + 2] = 0; out[off + 3] = 0;
    return false;
  }
  const c0x = Math.floor(x0 / cellSize), c1x = Math.floor(x1 / cellSize);
  const c0y = Math.floor(y0 / cellSize), c1y = Math.floor(y1 / cellSize);
  const span = (c1x - c0x + 1) * (c1y - c0y + 1);
  if (
    span <= 0 || span > MAX_CELLS_PER_EL ||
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
    /** @type {Map<number | string, number | number[]>} packed cell key -> single index or array of indices */
    this.cells = new Map();
    /** Indices of elements too large for the grid or dynamically routed (always visited). */
    this.always = [];
    /** Flat per-element cell bounds `[c0x, c1x, c0y, c1y]` (`c0x > c1x` means in `always`). */
    this.elCells = new Int32Array(n * 4);
    /** @type {Map<string, number | number[]>} container shape id -> single label index or array of label indices */
    this.containerLabels = new Map();
    /** Reusable dedup mark table for zero-Set `queryRect`. */
    this._seen = new Uint32Array(n);
    this._stamp = 0;

    for (let i = 0; i < n; i++) {
      const el = this.elements[i];
      if (isLabel(el) && el.containerId) {
        const prev = this.containerLabels.get(el.containerId);
        if (prev === undefined) this.containerLabels.set(el.containerId, i);
        else if (typeof prev === "number") this.containerLabels.set(el.containerId, [prev, i]);
        else prev.push(i);
      }
      const off = i * 4;
      if (!writeCellRange(doc, el, cellSize, this.elCells, off)) {
        this.always.push(i);
        continue;
      }
      const c0x = this.elCells[off], c1x = this.elCells[off + 1];
      const c0y = this.elCells[off + 2], c1y = this.elCells[off + 3];
      for (let cx = c0x; cx <= c1x; cx++) {
        for (let cy = c0y; cy <= c1y; cy++) {
          const k = cellKey(cx, cy);
          const cur = this.cells.get(k);
          if (cur === undefined) this.cells.set(k, i);
          else if (typeof cur === "number") this.cells.set(k, [cur, i]);
          else cur.push(i);
        }
      }
    }
  }

  /** Incrementally update one element (and any labels bound to it) after an in-place Doc edit. */
  patch(doc, idx, el) {
    this.elements[idx] = el;
    this._updateOne(doc, idx, el);
    const lbls = this.containerLabels.get(el.id);
    if (lbls !== undefined) {
      if (typeof lbls === "number") {
        this._updateOne(doc, lbls, this.elements[lbls]);
      } else {
        for (let i = 0; i < lbls.length; i++) {
          const li = lbls[i];
          this._updateOne(doc, li, this.elements[li]);
        }
      }
    }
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
          const k = cellKey(cx, cy);
          const cur = this.cells.get(k);
          if (cur === undefined) continue;
          if (typeof cur === "number") {
            if (cur === idx) this.cells.delete(k);
          } else {
            const pos = cur.indexOf(idx);
            if (pos >= 0) {
              const last = cur.pop();
              if (pos < cur.length) cur[pos] = last;
              if (cur.length === 0) this.cells.delete(k);
              else if (cur.length === 1) this.cells.set(k, cur[0]);
            }
          }
        }
      }
    }

    // Insert into new cells / always.
    this.elCells[off] = nc0x; this.elCells[off + 1] = nc1x;
    this.elCells[off + 2] = nc0y; this.elCells[off + 3] = nc1y;
    if (!inGrid) {
      this.always.push(idx);
    } else {
      for (let cx = nc0x; cx <= nc1x; cx++) {
        for (let cy = nc0y; cy <= nc1y; cy++) {
          const k = cellKey(cx, cy);
          const cur = this.cells.get(k);
          if (cur === undefined) this.cells.set(k, idx);
          else if (typeof cur === "number") this.cells.set(k, [cur, idx]);
          else cur.push(idx);
        }
      }
    }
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
        const cur = this.cells.get(cellKey(cx, cy));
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
      for (let i = 0; i < edits.length; i++) {
        const e = edits[i];
        if (e.rev > entry.rev) idx.patch(doc, e.idx, e.el);
      }
      entry.rev = doc.rev;
      return idx;
    }
  }
  const index = new SpatialIndex(doc, cellSize);
  cache.set(doc, { rev: doc.rev, structRev: doc._structRev, sortedRef: doc._sorted, cellSize, index });
  return index;
}
