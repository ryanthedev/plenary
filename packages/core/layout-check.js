// @ts-check
// Deterministic spatial clash, occlusion, text-overflow, arrow-crossing, and escaped-newline
// detector for Plenary boards and notes. Pure geometry: zero DOM, Node, or network imports.

import { isShape, isMedia, isLinear, isLabel } from "./model.js";
import { bbox, resolvedPoints, segmentsIntersect } from "./geometry.js";
import { labelHostHeight, fitLabelFontSize } from "./text.js";

const round1 = n => Math.round(n * 10) / 10;

/**
 * Axis-aligned intersection of two boxes `{ x, y, w, h }`, or null when overlap on
 * either axis is `<= minPx`.
 */
function boxOverlap(a, b, minPx = 4) {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  const w = x1 - x0;
  const h = y1 - y0;
  if (w <= minPx || h <= minPx) return null;
  return { x: round1(x0), y: round1(y0), w: round1(w), h: round1(h), area: Math.round(w * h) };
}

/** True when `outer` completely encloses `inner` (with a small tolerance). */
function encloses(outer, inner, tol = 2) {
  return inner.x >= outer.x - tol
    && inner.y >= outer.y - tol
    && inner.x + inner.w <= outer.x + outer.w + tol
    && inner.y + inner.h <= outer.y + outer.h + tol;
}

/** True when segment `[p1, p2]` intersects the interior of box `b` (shrunk by `inset`). */
function segmentHitsBoxInterior(p1, p2, b, inset = 2) {
  const x0 = b.x + inset, y0 = b.y + inset;
  const x1 = b.x + b.w - inset, y1 = b.y + b.h - inset;
  if (x1 <= x0 || y1 <= y0) return false;
  const inside = p => p[0] > x0 && p[0] < x1 && p[1] > y0 && p[1] < y1;
  if (inside(p1) || inside(p2)) return true;
  const tl = [x0, y0], tr = [x1, y0], br = [x1, y1], bl = [x0, y1];
  return segmentsIntersect(p1, p2, tl, tr)
    || segmentsIntersect(p1, p2, tr, br)
    || segmentsIntersect(p1, p2, br, bl)
    || segmentsIntersect(p1, p2, bl, tl);
}

/** Normalize a Doc, `{ elements }`, or raw Element[] into live elements. */
function liveElements(input) {
  if (!input) return [];
  const raw = typeof input.live === "function"
    ? input.live()
    : Array.isArray(input)
      ? input
      : Array.isArray(input.elements)
        ? input.elements
        : [];
  return raw.filter(e => e && !e.isDeleted);
}

/** Build a fast lookup of `containerId -> bound text element`. */
function labelsByContainer(els) {
  /** @type {Map<string, any>} */
  const map = new Map();
  for (const e of els) {
    if (isLabel(e) && e.containerId && !map.has(e.containerId)) map.set(e.containerId, e);
  }
  return map;
}

function shortLabel(el, labels) {
  const txt = el.type === "frame"
    ? el.name
    : el.type === "text"
      ? el.text
      : labels.get(el.id)?.text;
  if (typeof txt !== "string" || !txt.trim()) return el.id;
  const one = txt.replace(/\s+/g, " ").trim();
  return one.length > 40 ? one.slice(0, 39) + "…" : one;
}

/** Minimal single-axis push that separates `b` from `a` with `gap` px clearance. */
function minimalPush(a, b, gap = 24) {
  const pushRight = (a.x + a.w + gap) - b.x;
  const pushLeft = (a.x - gap - b.w) - b.x;
  const pushDown = (a.y + a.h + gap) - b.y;
  const pushUp = (a.y - gap - b.h) - b.y;
  const choices = [
    { dx: Math.ceil(pushRight), dy: 0 },
    { dx: Math.floor(pushLeft), dy: 0 },
    { dx: 0, dy: Math.ceil(pushDown) },
    { dx: 0, dy: Math.floor(pushUp) },
  ];
  choices.sort((u, v) => (Math.abs(u.dx) + Math.abs(u.dy)) - (Math.abs(v.dx) + Math.abs(v.dy)));
  return choices[0];
}

/**
 * Deterministically find a clear `{ x, y }` rectangle of size `{ width, height }`
 * that does not overlap any live non-frame shape on `board` or sticky note on `notes`.
 * @param {any} boardInput
 * @param {any} [notesInput]
 * @param {{ width?: number, height?: number, near?: { x: number, y: number } | null, gap?: number }} [opts]
 * @returns {{ x: number, y: number }}
 */
export function findClearRect(boardInput, notesInput = null, { width = 200, height = 140, near = null, gap = 32 } = {}) {
  const bEls = liveElements(boardInput);
  const nEls = liveElements(notesInput);
  const obstacles = [];
  for (const e of bEls) {
    if ((isShape(e) && e.type !== "frame") || isMedia(e)) obstacles.push(bbox(e));
  }
  for (const e of nEls) {
    if (isShape(e) && e.type !== "frame") obstacles.push(bbox(e));
  }
  const free = (x, y) => {
    const cand = { x, y, w: width, h: height };
    return obstacles.every(o => !boxOverlap(cand, o, 0));
  };
  if (near && Number.isFinite(near.x) && Number.isFinite(near.y) && free(near.x, near.y)) {
    return { x: Math.round(near.x), y: Math.round(near.y) };
  }
  if (!obstacles.length) {
    return { x: Math.round(near?.x ?? 0), y: Math.round(near?.y ?? 0) };
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const o of obstacles) {
    if (o.x < minX) minX = o.x;
    if (o.y < minY) minY = o.y;
    if (o.x + o.w > maxX) maxX = o.x + o.w;
    if (o.y + o.h > maxY) maxY = o.y + o.h;
  }
  const baseX = near && Number.isFinite(near.x) ? near.x : minX;
  const baseY = near && Number.isFinite(near.y) ? near.y : minY;
  const candidates = [
    { x: maxX + gap, y: Math.max(minY, Math.min(baseY, maxY - height)) },
    { x: Math.max(minX, Math.min(baseX, maxX - width)), y: maxY + gap },
    { x: minX - gap - width, y: Math.max(minY, Math.min(baseY, maxY - height)) },
    { x: Math.max(minX, Math.min(baseX, maxX - width)), y: minY - gap - height },
  ];
  for (const c of candidates) {
    if (free(c.x, c.y)) return { x: Math.round(c.x), y: Math.round(c.y) };
  }
  // Fallback guaranteed clear to the right of everything
  return { x: Math.round(maxX + gap), y: Math.round(minY) };
}

/**
 * Deterministically inspect a Plenary board (and optional notes stream) for layout clashes:
 * - `shape-overlap`: two non-frame shapes overlapping on the same stream
 * - `note-covers-shape`: a sticky note occluding a board shape
 * - `frame-overlap`: two sibling frames partially overlapping
 * - `text-overflow`: a labeled shape or note whose wrapped text exceeds its box height
 * - `arrow-crosses-box`: an arrow/line segment cutting across an unrelated shape
 * - `escaped-newline`: a text element containing literal `\n` instead of a newline
 *
 * @param {any} boardInput  Doc, `{ elements }`, or Element[] for the `board` stream
 * @param {any} [notesInput]  Doc, `{ elements }`, or Element[] for the `notes` stream
 * @param {{ minOverlapPx?: number, maxClashes?: number }} [opts]
 */
export function checkBoardLayout(boardInput, notesInput = null, { minOverlapPx = 4, maxClashes = 100 } = {}) {
  const bEls = liveElements(boardInput);
  const nEls = liveElements(notesInput);
  const bLabels = labelsByContainer(bEls);
  const nLabels = labelsByContainer(nEls);

  const bById = new Map(bEls.map(e => [e.id, e]));
  const docShim = { get: id => bById.get(id) ?? null };

  const boardShapes = bEls.filter(e => (isShape(e) && e.type !== "frame") || isMedia(e)).map(e => ({ el: e, box: bbox(e) }));
  const boardFrames = bEls.filter(e => e.type === "frame").map(e => ({ el: e, box: bbox(e) }));
  const noteShapes = nEls.filter(e => isShape(e) && e.type !== "frame").map(e => ({ el: e, box: bbox(e) }));

  /** @type {Array<Record<string, any>>} */
  const clashes = [];
  const push = c => { if (clashes.length < maxClashes) clashes.push(c); };

  // 1. Shape-to-shape overlaps on the board stream
  for (let i = 0; i < boardShapes.length; i++) {
    for (let j = i + 1; j < boardShapes.length; j++) {
      const a = boardShapes[i], b = boardShapes[j];
      const ov = boxOverlap(a.box, b.box, minOverlapPx);
      if (!ov) continue;
      // Ignore intentional nested badge/card only if one strictly encloses the other AND has no label clash?
      // No: two rectangles overlapping is almost always a layout error unless one is a frame.
      const pushVec = minimalPush(a.box, b.box, 24);
      push({
        kind: "shape-overlap",
        severity: "error",
        stream: "board",
        ids: [a.el.id, b.el.id],
        labels: [shortLabel(a.el, bLabels), shortLabel(b.el, bLabels)],
        overlap: ov,
        suggestion: `Move "${shortLabel(b.el, bLabels)}" (${b.el.id}) by dx=${pushVec.dx}, dy=${pushVec.dy} (to x=${Math.round(b.box.x + pushVec.dx)}, y=${Math.round(b.box.y + pushVec.dy)})`,
      });
    }
  }

  // 2. Sticky note overlapping a board shape (occlusion)
  for (const n of noteShapes) {
    for (const s of boardShapes) {
      const ov = boxOverlap(n.box, s.box, minOverlapPx);
      if (!ov) continue;
      const clear = findClearRect(bEls, nEls, { width: n.box.w, height: n.box.h, near: { x: n.box.x, y: n.box.y } });
      push({
        kind: "note-covers-shape",
        severity: "error",
        stream: "notes",
        ids: [n.el.id, s.el.id],
        labels: [shortLabel(n.el, nLabels), shortLabel(s.el, bLabels)],
        overlap: ov,
        suggestedPosition: clear,
        suggestion: `Move note "${shortLabel(n.el, nLabels)}" (${n.el.id}) to clear space at x=${clear.x}, y=${clear.y}`,
      });
    }
  }

  // 3. Note-to-note overlaps
  for (let i = 0; i < noteShapes.length; i++) {
    for (let j = i + 1; j < noteShapes.length; j++) {
      const a = noteShapes[i], b = noteShapes[j];
      const ov = boxOverlap(a.box, b.box, minOverlapPx);
      if (!ov) continue;
      const pushVec = minimalPush(a.box, b.box, 24);
      push({
        kind: "shape-overlap",
        severity: "error",
        stream: "notes",
        ids: [a.el.id, b.el.id],
        labels: [shortLabel(a.el, nLabels), shortLabel(b.el, nLabels)],
        overlap: ov,
        suggestion: `Move note "${shortLabel(b.el, nLabels)}" (${b.el.id}) by dx=${pushVec.dx}, dy=${pushVec.dy}`,
      });
    }
  }

  // 4. Partial sibling frame overlaps (nested child frames are allowed)
  for (let i = 0; i < boardFrames.length; i++) {
    for (let j = i + 1; j < boardFrames.length; j++) {
      const a = boardFrames[i], b = boardFrames[j];
      const ov = boxOverlap(a.box, b.box, minOverlapPx);
      if (!ov) continue;
      if (encloses(a.box, b.box) || encloses(b.box, a.box)) continue;
      const pushVec = minimalPush(a.box, b.box, 32);
      push({
        kind: "frame-overlap",
        severity: "error",
        stream: "board",
        ids: [a.el.id, b.el.id],
        labels: [shortLabel(a.el, bLabels), shortLabel(b.el, bLabels)],
        overlap: ov,
        suggestion: `Separate overlapping frames "${shortLabel(a.el, bLabels)}" and "${shortLabel(b.el, bLabels)}" (shift by dx=${pushVec.dx}, dy=${pushVec.dy})`,
      });
    }
  }

  // 5. Text overflow inside labeled shapes & notes
  const checkOverflow = (shapes, labels, stream) => {
    for (const { el, box } of shapes) {
      const lbl = labels.get(el.id);
      if (!lbl?.text) continue;
      const requiredH = Math.ceil(labelHostHeight(lbl, el));
      if (requiredH > Math.ceil(box.h) + 2) {
        const fitFs = fitLabelFontSize(lbl.text, el, { fontFamily: lbl.fontFamily, lineHeight: lbl.lineHeight, min: 14, max: lbl.fontSize ?? 28 });
        push({
          kind: "text-overflow",
          severity: "warning",
          stream,
          ids: [el.id, lbl.id],
          labels: [shortLabel(el, labels)],
          actualHeight: Math.round(box.h),
          requiredHeight: requiredH,
          suggestedFontSize: fitFs,
          suggestion: `Grow "${shortLabel(el, labels)}" (${el.id}) height from ${Math.round(box.h)} to at least ${requiredH}, or reduce fontSize to ${fitFs}`,
        });
      }
    }
  };
  checkOverflow(boardShapes, bLabels, "board");
  checkOverflow(noteShapes, nLabels, "notes");

  // 6. Arrows/lines cutting directly through unrelated shapes
  for (const e of bEls) {
    if (!isLinear(e) || e.type === "freedraw") continue;
    const pts = resolvedPoints(docShim, e);
    if (pts.length < 2) continue;
    const skipStart = e.startBinding?.elementId ?? null;
    const skipEnd = e.endBinding?.elementId ?? null;
    for (const s of boardShapes) {
      if (s.el.id === skipStart || s.el.id === skipEnd) continue;
      let hit = false;
      for (let k = 0; k + 1 < pts.length; k++) {
        if (segmentHitsBoxInterior(pts[k], pts[k + 1], s.box, 3)) { hit = true; break; }
      }
      if (hit) {
        push({
          kind: "arrow-crosses-box",
          severity: "warning",
          stream: "board",
          ids: [e.id, s.el.id],
          labels: [shortLabel(e, bLabels), shortLabel(s.el, bLabels)],
          suggestion: `Reroute arrow ${e.id} (use elbowed:true or intermediate waypoints) so it does not cross "${shortLabel(s.el, bLabels)}" (${s.el.id})`,
        });
      }
    }
  }

  // 7. Literal escaped "\n" in text elements or labels
  const checkEscaped = (els, stream) => {
    for (const e of els) {
      if (e.type !== "text" || typeof e.text !== "string") continue;
      if (e.text.includes("\\n")) {
        push({
          kind: "escaped-newline",
          severity: "warning",
          stream,
          ids: e.containerId ? [e.containerId, e.id] : [e.id],
          labels: [e.text.slice(0, 40)],
          suggestion: `Replace literal "\\n" with actual newline characters in text ${e.id}`,
        });
      }
    }
  };
  checkEscaped(bEls, "board");
  checkEscaped(nEls, "notes");

  /** @type {Record<string, number>} */
  const byKind = {};
  let errors = 0, warnings = 0;
  for (const c of clashes) {
    byKind[c.kind] = (byKind[c.kind] ?? 0) + 1;
    if (c.severity === "error") errors++;
    else warnings++;
  }
  return {
    ok: clashes.length === 0,
    summary: { total: clashes.length, errors, warnings, byKind },
    clashes,
  };
}
