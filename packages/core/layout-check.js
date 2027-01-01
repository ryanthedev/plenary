// @ts-check
// Deterministic spatial clash, occlusion, text-overflow, arrow-crossing, and escaped-newline
// detector for Plenary boards and notes. Pure geometry: zero DOM, Node, or network imports.

import { isShape, isMedia, isLinear, isLabel, DEFAULT_STROKE } from "./model.js";
import { bbox, resolvedPoints, segmentsIntersect } from "./geometry.js";
import { labelHostHeight, fitLabelFontSize, textWidth } from "./text.js";
import { hexToRgba, relativeLuminance } from "./color.js";

const round1 = n => Math.round(n * 10) / 10;
const ALLOWED_MODES = new Set(["diagram", "ui-mock", "auto"]);
const DEFAULT_INKS = new Set([DEFAULT_STROKE, "#000000", "#000", "black"]);
const LIGHT_LABEL_INK = "#F4F4F5";
const UNREADABLE_DARK_LUMINANCE = 0.04;
const TOUCH_TARGET_MIN_PX = 44;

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

/**
 * Index boxes for the question "is there one at this point?": sorted by left edge, each with the furthest right edge up
 * to it, so a lookup stops as soon as nothing further left can reach the point.
 * @param {{ x: number, y: number, w: number, h: number }[]} boxes
 * @returns {(x: number, y: number) => boolean}
 */
function boxLookup(boxes) {
  const sorted = boxes.filter(b => Number.isFinite(b.x) && !Number.isNaN(b.w)).sort((a, b) => a.x - b.x);
  const reach = [];
  for (const b of sorted) reach.push(Math.max(reach[reach.length - 1] ?? -Infinity, b.x + b.w));
  return (x, y) => {
    let lo = 0, hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid].x <= x) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo - 1; i >= 0 && reach[i] >= x; i--) {
      const b = sorted[i];
      if (x <= b.x + b.w && y >= b.y && y <= b.y + b.h) return true;
    }
    return false;
  };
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
 * Deterministically inspect a Plenary board (and optional notes stream) for layout clashes.
 *
 * Modes (`opts.mode`):
 * - `"diagram"` (default): flags every overlapping non-frame shape pair, note occlusions,
 *   frame partial overlaps, bound-label overflow, arrow-through-box crossings, and escaped newlines.
 * - `"ui-mock"`: builds a containment tree (smallest larger-area enclosing box within 2 px) so
 *   intentional ancestor/descendant nesting is valid, while flagging partial collisions (including
 *   shapes straddling a frame edge), overlapping siblings with the same parent, standalone text
 *   overflow (`axis: "x" | "y" | "both"`), WCAG 2.1 AA contrast failures (< 4.5:1 normal, < 3:1 for
 *   `fontSize >= 24`, accounting for `render.js` dark-surface ink adaptation), and mobile touch
 *   targets under 44x44 px inside mobile-sized frames (short side 320-480, long side 568-1000).
 * - `"auto"`: resolves to `"ui-mock"` only when at least one non-frame shape strictly encloses
 *   another (encloses within 2 px tolerance with strictly larger area) and no live arrow has a
 *   `startBinding` or `endBinding`; otherwise resolves to `"diagram"`.
 *
 * @param {any} boardInput  Doc, `{ elements }`, or Element[] for the `board` stream
 * @param {any} [notesInput]  Doc, `{ elements }`, or Element[] for the `notes` stream
 * @param {{ minOverlapPx?: number, maxClashes?: number, mode?: "diagram" | "ui-mock" | "auto" }} [opts]
 */
export function checkBoardLayout(boardInput, notesInput = null, { minOverlapPx = 4, maxClashes = 100, mode = "diagram" } = {}) {
  if (!ALLOWED_MODES.has(mode)) {
    throw new TypeError(`Invalid checkBoardLayout mode "${String(mode)}"; allowed modes are "diagram", "ui-mock", "auto"`);
  }

  const bEls = liveElements(boardInput);
  const nEls = liveElements(notesInput);
  const bLabels = labelsByContainer(bEls);
  const nLabels = labelsByContainer(nEls);

  const bById = new Map(bEls.map(e => [e.id, e]));
  const docShim = { get: id => bById.get(id) ?? null, visible: () => bEls };   // elbows route around what is visible

  const boardShapes = bEls.filter(e => (isShape(e) && e.type !== "frame") || isMedia(e)).map(e => ({ el: e, box: bbox(e) }));
  const boardFrames = bEls.filter(e => e.type === "frame").map(e => ({ el: e, box: bbox(e) }));
  const noteShapes = nEls.filter(e => isShape(e) && e.type !== "frame").map(e => ({ el: e, box: bbox(e) }));

  const boxArea = b => Math.max(0, b.w) * Math.max(0, b.h);
  const strictlyEncloses = (outer, inner) => encloses(outer, inner, 2) && boxArea(outer) > boxArea(inner);

  let effectiveMode = mode;
  if (mode === "auto") {
    const hasBoundArrow = bEls.some(e => e.type === "arrow" && Boolean(e.startBinding?.elementId || e.endBinding?.elementId));
    let hasStrictNesting = false;
    if (!hasBoundArrow) {
      const nonFrameShapes = boardShapes.filter(s => isShape(s.el) && s.el.type !== "frame");
      for (let i = 0; i < nonFrameShapes.length && !hasStrictNesting; i++) {
        for (let j = i + 1; j < nonFrameShapes.length; j++) {
          if (strictlyEncloses(nonFrameShapes[i].box, nonFrameShapes[j].box) || strictlyEncloses(nonFrameShapes[j].box, nonFrameShapes[i].box)) {
            hasStrictNesting = true;
            break;
          }
        }
      }
    }
    effectiveMode = hasStrictNesting && !hasBoundArrow ? "ui-mock" : "diagram";
  }

  /** @type {Array<Record<string, any>>} */
  const clashes = [];
  const push = c => { if (clashes.length < maxClashes) clashes.push(c); };

  // Build containment tree for ui-mock mode over live board frames, shapes, and media.
  const allContainers = [...boardFrames, ...boardShapes];
  /** @type {Map<string, { el: any, box: { x: number, y: number, w: number, h: number } }>} */
  const containerById = new Map(allContainers.map(c => [c.el.id, c]));
  /** @type {Map<string, string | null>} */
  const parentOf = new Map();
  if (effectiveMode === "ui-mock") {
    for (const child of allContainers) {
      const cArea = boxArea(child.box);
      let best = null;
      let bestArea = Infinity;
      for (const cand of allContainers) {
        if (cand.el.id === child.el.id) continue;
        const pArea = boxArea(cand.box);
        if (pArea <= cArea) continue;
        if (!encloses(cand.box, child.box, 2)) continue;
        if (pArea < bestArea) {
          bestArea = pArea;
          best = cand;
        }
      }
      parentOf.set(child.el.id, best ? best.el.id : null);
    }
  }

  const isAncestor = (ancId, descId) => {
    let cur = parentOf.get(descId) ?? null;
    while (cur) {
      if (cur === ancId) return true;
      cur = parentOf.get(cur) ?? null;
    }
    return false;
  };

  // 1. Shape-to-shape overlaps on the board stream
  for (let i = 0; i < boardShapes.length; i++) {
    for (let j = i + 1; j < boardShapes.length; j++) {
      const a = boardShapes[i], b = boardShapes[j];
      const ov = boxOverlap(a.box, b.box, minOverlapPx);
      if (!ov) continue;
      if (effectiveMode === "ui-mock" && (isAncestor(a.el.id, b.el.id) || isAncestor(b.el.id, a.el.id))) {
        continue;
      }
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

  // 1b. In ui-mock mode, shapes straddling a frame edge report shape-overlap
  if (effectiveMode === "ui-mock") {
    for (const f of boardFrames) {
      for (const s of boardShapes) {
        const ov = boxOverlap(f.box, s.box, minOverlapPx);
        if (!ov) continue;
        if (isAncestor(f.el.id, s.el.id) || isAncestor(s.el.id, f.el.id)) continue;
        const pushVec = minimalPush(f.box, s.box, 24);
        push({
          kind: "shape-overlap",
          severity: "error",
          stream: "board",
          ids: [f.el.id, s.el.id],
          labels: [shortLabel(f.el, bLabels), shortLabel(s.el, bLabels)],
          overlap: ov,
          suggestion: `Keep "${shortLabel(s.el, bLabels)}" (${s.el.id}) fully inside or outside frame "${shortLabel(f.el, bLabels)}" (${f.el.id}) (shift by dx=${pushVec.dx}, dy=${pushVec.dy})`,
        });
      }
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
    let lineBox = null;
    if (effectiveMode === "ui-mock") {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of pts) {
        if (p[0] < minX) minX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] > maxY) maxY = p[1];
      }
      lineBox = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
    }
    for (const s of boardShapes) {
      if (s.el.id === skipStart || s.el.id === skipEnd) continue;
      if (lineBox && encloses(s.box, lineBox, 2)) continue;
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

  // 8. UI-mock-specific checks: standalone text overflow, contrast, mobile touch targets
  if (effectiveMode === "ui-mock") {
    const pointInBox = (px, py, box) => px >= box.x && px <= box.x + box.w && py >= box.y && py <= box.y + box.h;
    const smallestContainerAt = (px, py) => {
      let best = null;
      let bestArea = Infinity;
      for (const c of allContainers) {
        if (!pointInBox(px, py, c.box)) continue;
        const a = boxArea(c.box);
        if (a < bestArea) {
          bestArea = a;
          best = c;
        }
      }
      return best;
    };
    /** @type {Map<any, { w: number, h: number, fontSize: number }>} both checks below need every text's size */
    const measures = new Map();
    const measureStandaloneText = el => {
      const known = measures.get(el);
      if (known) return known;
      const lines = String(el.text ?? "").split("\n");
      const fontSize = Number.isFinite(el.fontSize) && el.fontSize > 0 ? el.fontSize : 20;
      const fontFamily = el.fontFamily ?? 2;
      const lineHeight = Number.isFinite(el.lineHeight) && el.lineHeight > 0 ? el.lineHeight : 1.25;
      let maxW = 0;
      for (const line of lines) {
        const w = textWidth(line, fontSize, fontFamily);
        if (w > maxW) maxW = w;
      }
      const measured = { w: maxW, h: lines.length * fontSize * lineHeight, fontSize };
      measures.set(el, measured);
      return measured;
    };
    const standaloneContainer = (el, measured) => {
      const tx = Number.isFinite(el.x) ? el.x : 0;
      const ty = Number.isFinite(el.y) ? el.y : 0;
      return smallestContainerAt(tx, ty) ?? smallestContainerAt(tx + measured.w / 2, ty + measured.h / 2);
    };

    // 8a. Standalone text overflow
    for (const e of bEls) {
      if (e.type !== "text" || e.containerId || typeof e.text !== "string" || !e.text.length) continue;
      const measured = measureStandaloneText(e);
      const container = standaloneContainer(e, measured);
      if (!container) continue;
      const tx = Number.isFinite(e.x) ? e.x : 0;
      const ty = Number.isFinite(e.y) ? e.y : 0;
      const overX = (tx + measured.w) > (container.box.x + container.box.w + 2) || tx < (container.box.x - 2);
      const overY = (ty + measured.h) > (container.box.y + container.box.h + 2) || ty < (container.box.y - 2);
      if (overX || overY) {
        const axis = overX && overY ? "both" : overX ? "x" : "y";
        push({
          kind: "text-overflow",
          severity: "warning",
          stream: "board",
          ids: [container.el.id, e.id],
          labels: [shortLabel(container.el, bLabels), shortLabel(e, bLabels)],
          axis,
          measuredWidth: round1(measured.w),
          measuredHeight: round1(measured.h),
          containerWidth: round1(container.box.w),
          containerHeight: round1(container.box.h),
          suggestion: `Standalone text "${shortLabel(e, bLabels)}" (${e.id}) overflows "${shortLabel(container.el, bLabels)}" (${container.el.id}) on ${axis}`,
        });
      }
    }

    // 8b. WCAG 2.1 AA contrast check (standalone text & bound labels)
    const rawBoardBg = boardInput?.appState?.viewBackgroundColor;
    const parsedBoardBg = typeof rawBoardBg === "string" ? hexToRgba(rawBoardBg) : null;
    const boardBg = parsedBoardBg ? { r: parsedBoardBg.r, g: parsedBoardBg.g, b: parsedBoardBg.b } : { r: 255, g: 255, b: 255 };

    const composite = (fg, bg, opacity = 1) => {
      const a = fg.a * Math.max(0, Math.min(1, opacity));
      if (a >= 1) return { r: fg.r, g: fg.g, b: fg.b };
      if (a <= 0) return bg;
      return {
        r: fg.r * a + bg.r * (1 - a),
        g: fg.g * a + bg.g * (1 - a),
        b: fg.b * a + bg.b * (1 - a),
      };
    };

    const ancestorChain = startId => {
      const chain = [];
      let cur = startId;
      while (cur) {
        const node = containerById.get(cur);
        if (!node) break;
        chain.push(node);
        cur = parentOf.get(cur) ?? null;
      }
      chain.reverse(); // outermost -> innermost
      return chain;
    };

    const isDefaultInk = c => !c || (typeof c === "string" && DEFAULT_INKS.has(c.toLowerCase()));
    const rawDarkInk = c => (!c ? DEFAULT_STROKE : c.toLowerCase() === "black" ? "#000000" : c);

    const isOverMedia = boxLookup(boardShapes.filter(s => isMedia(s.el)).map(s => s.box));
    for (const e of bEls) {
      if (e.type !== "text" || typeof e.text !== "string" || !e.text.trim()) continue;
      let startContainer = null;
      if (e.containerId) {
        startContainer = containerById.get(e.containerId) ?? null;
      } else {
        const measured = measureStandaloneText(e);
        startContainer = standaloneContainer(e, measured);
      }

      const chain = startContainer ? ancestorChain(startContainer.el.id) : [];
      // Skip text sitting over images or video
      if (chain.some(n => isMedia(n.el))) continue;
      if (!e.containerId) {
        const measured = measureStandaloneText(e);
        const tx = Number.isFinite(e.x) ? e.x : 0;
        const ty = Number.isFinite(e.y) ? e.y : 0;
        if (isOverMedia(tx, ty) || isOverMedia(tx + measured.w / 2, ty + measured.h / 2)) continue;
      }

      // Blend enclosing solid fills from outermost down to the board background
      let surface = boardBg;
      for (const node of chain) {
        const el = node.el;
        if (el.type === "frame") continue;
        if (el.fillStyle && el.fillStyle !== "solid") continue;
        if (!el.backgroundColor || el.backgroundColor === "transparent") continue;
        const fg = hexToRgba(el.backgroundColor);
        if (!fg) continue;
        const op = (el.opacity ?? 100) / 100;
        surface = composite(fg, surface, op);
      }

      // Resolve painted ink matching packages/core/render.js dark-surface adaptation
      const surfaceLum = relativeLuminance(surface);
      let paintedHex;
      if (isDefaultInk(e.strokeColor)) {
        paintedHex = surfaceLum <= UNREADABLE_DARK_LUMINANCE ? LIGHT_LABEL_INK : rawDarkInk(e.strokeColor);
      } else {
        paintedHex = e.strokeColor;
      }
      const inkRgba = hexToRgba(paintedHex);
      if (!inkRgba) continue;
      const textOp = (e.opacity ?? 100) / 100;
      const inkRgb = composite(inkRgba, surface, textOp);
      const inkLum = relativeLuminance(inkRgb);

      const ratio = (Math.max(inkLum, surfaceLum) + 0.05) / (Math.min(inkLum, surfaceLum) + 0.05);
      const fontSize = Number.isFinite(e.fontSize) && e.fontSize > 0 ? e.fontSize : 20;
      const requiredRatio = fontSize >= 24 ? 3 : 4.5;
      if (ratio < requiredRatio) {
        const measuredRatio = Math.round(ratio * 100) / 100;
        push({
          kind: "contrast",
          severity: "warning",
          stream: "board",
          ids: e.containerId ? [e.containerId, e.id] : [e.id],
          labels: [shortLabel(e, bLabels)],
          ratio: measuredRatio,
          requiredRatio,
          suggestion: `Increase contrast of "${shortLabel(e, bLabels)}" (${e.id}): measured ${measuredRatio}:1, requires at least ${requiredRatio}:1`,
        });
      }
    }

    // 8c. Mobile touch targets (< 44x44 px) inside mobile-sized frames
    const isMobileFrame = box => {
      const shortSide = Math.min(box.w, box.h);
      const longSide = Math.max(box.w, box.h);
      return shortSide >= 320 && shortSide <= 480 && longSide >= 568 && longSide <= 1000;
    };
    const enclosingMobileFrame = id => {
      let cur = parentOf.get(id) ?? null;
      while (cur) {
        const node = containerById.get(cur);
        if (node && node.el.type === "frame" && isMobileFrame(node.box)) return node;
        cur = parentOf.get(cur) ?? null;
      }
      return null;
    };

    for (const s of boardShapes) {
      if (!isShape(s.el) || s.el.type === "frame") continue;
      const interactive = bLabels.has(s.el.id) || (typeof s.el.link === "string" && s.el.link.trim().length > 0);
      if (!interactive) continue;
      if (s.box.w >= TOUCH_TARGET_MIN_PX && s.box.h >= TOUCH_TARGET_MIN_PX) continue;
      const mobileFrame = enclosingMobileFrame(s.el.id);
      if (!mobileFrame) continue;
      push({
        kind: "touch-target",
        severity: "warning",
        stream: "board",
        ids: [s.el.id, mobileFrame.el.id],
        labels: [shortLabel(s.el, bLabels)],
        width: round1(s.box.w),
        height: round1(s.box.h),
        minSize: TOUCH_TARGET_MIN_PX,
        suggestion: `Grow touch target "${shortLabel(s.el, bLabels)}" (${s.el.id}) from ${Math.round(s.box.w)}x${Math.round(s.box.h)} to at least 44x44 px inside mobile frame "${shortLabel(mobileFrame.el, bLabels)}"`,
      });
    }
  }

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
