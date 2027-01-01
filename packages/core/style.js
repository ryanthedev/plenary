// @ts-check
// Excalidraw's drawing vocabulary, so files from excalidraw.com look the same here:
// rounded corners (roundness), fill styles (hachure, cross-hatch), arrowhead types
// and font families. Pure geometry: everything returns points or path commands.

// Excalidraw's corner radius: type 2 is proportional (25% of the shorter side);
// type 3 ("adaptive", the default for new rectangles there) caps at 32.
export function cornerRadius(el, size) {
  const r = el.roundness;
  if (!r) return 0;
  if ((el.type === "rectangle" || el.type === "frame") && Number.isFinite(r.value)) return Math.max(0, Math.min(size / 2, r.value));
  if (r.type === 2) return size * 0.25;
  return size <= 128 ? size * 0.25 : 32;
}

// A closed polygon with its corners rounded by quadratic curves, as points.
export function roundPolygon(corners, radius, steps = 6) {
  if (radius <= 0) return [...corners, corners[0]];
  const out = [], n = corners.length;
  for (let i = 0; i < n; i++) {
    const v = corners[i], prev = corners[(i + n - 1) % n], next = corners[(i + 1) % n];
    const lp = Math.hypot(prev[0] - v[0], prev[1] - v[1]) || 1, ln = Math.hypot(next[0] - v[0], next[1] - v[1]) || 1;
    const tp = Math.min(0.5, radius / lp), tn = Math.min(0.5, radius / ln);
    const a = [v[0] + (prev[0] - v[0]) * tp, v[1] + (prev[1] - v[1]) * tp], b = [v[0] + (next[0] - v[0]) * tn, v[1] + (next[1] - v[1]) * tn];
    for (let k = 0; k <= steps; k++) {   // quadratic from a to b with v as the control point
      const t = k / steps, u = 1 - t;
      out.push([u * u * a[0] + 2 * u * t * v[0] + t * t * b[0], u * u * a[1] + 2 * u * t * v[1] + t * t * b[1]]);
    }
  }
  out.push(out[0]);
  return out;
}

// Parallel lines filling a polygon (screen points), at `angle` radians, `gap` apart.
// Returns segments [[x1, y1], [x2, y2]].
// Board files come from anywhere: non-finite sizes give no lines, and a huge shape
// (or extreme zoom) widens the gap so there are never more than MAX_HATCH lines.
const MAX_HATCH = 1500;
export function hatchLines(poly, angle, gap) {
  if (poly.length < 3 || !(gap > 0) || !Number.isFinite(angle) || poly.some(p => !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) return [];
  const c = Math.cos(-angle), s = Math.sin(-angle);
  const rot = ([x, y]) => [x * c - y * s, x * s + y * c];
  const back = ([x, y]) => [x * c + y * s, -x * s + y * c];
  const p = poly.map(rot);
  const ys = p.map(q => q[1]), y0 = Math.min(...ys), y1 = Math.max(...ys), out = [];
  // An integer count, not `y += gap`: at huge coordinates adding the gap can leave y unchanged.
  const n = Math.min(MAX_HATCH, Math.floor((y1 - y0) / gap));
  if (!(n > 0)) return out;
  const step = (y1 - y0) / n;
  for (let k = 0; k < n; k++) {
    const y = y0 + (k + 0.5) * step;
    const xs = [];
    for (let i = 0; i < p.length; i++) {
      const a = p[i], b = p[(i + 1) % p.length];
      if ((a[1] <= y && b[1] > y) || (b[1] <= y && a[1] > y)) xs.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
    }
    xs.sort((m, n) => m - n);
    for (let i = 0; i + 1 < xs.length; i += 2) out.push([back([xs[i], y]), back([xs[i + 1], y])]);
  }
  return out;
}

export const HACHURE_ANGLE = (-41 * Math.PI) / 180;   // roughjs / Excalidraw

// Fill-style lines for a shape outline (screen points): hachure, cross-hatch or zigzag.
export function fillLines(style, poly, strokeWidthPx) {
  const gap = Math.max(4, strokeWidthPx * 4);
  if (style === "cross-hatch") return [...hatchLines(poly, HACHURE_ANGLE, gap), ...hatchLines(poly, HACHURE_ANGLE + Math.PI / 2, gap)];
  return hatchLines(poly, HACHURE_ANGLE, gap);   // hachure; zigzag draws as hachure
}

export const ARROWHEADS = ["arrow", "triangle", "triangle_outline", "dot", "circle", "circle_outline", "bar", "diamond", "diamond_outline"];

// An arrowhead at `to`, pointing away from `from`. Returns { strokes, fills } path commands.
export function arrowheadCmds(type, from, to, size) {
  const strokes = [], fills = [];
  const dx = to[0] - from[0], dy = to[1] - from[1], len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len;
  const L = Math.min(size, len), a = Math.atan2(dy, dx);   // callers aim from `size` back along the line
  const at = (back, side) => [to[0] - ux * back - uy * side, to[1] - uy * back + ux * side];
  const poly = (pts, filled) => { const c = pts.map((p, i) => [i ? "L" : "M", p[0], p[1]]); if (filled) fills.push(...c); else strokes.push(...c, ["L", pts[0][0], pts[0][1]]); };
  switch (type) {
    case "triangle": case "triangle_outline": {
      const w = L * Math.tan(0.45);
      poly([to, at(L, w), at(L, -w)], type === "triangle");
      break;
    }
    case "dot": case "circle": case "circle_outline": {
      const r = L * 0.3, c = at(r, 0), pts = [];
      for (let i = 0; i < 16; i++) { const t = (i / 16) * Math.PI * 2; pts.push([c[0] + Math.cos(t) * r, c[1] + Math.sin(t) * r]); }
      poly(pts, type !== "circle_outline");
      break;
    }
    case "bar": strokes.push(["M", ...at(0, L * 0.45)], ["L", ...at(0, -L * 0.45)]); break;
    case "diamond": case "diamond_outline": {
      const w = L * 0.3;
      poly([to, at(L * 0.5, w), at(L, 0), at(L * 0.5, -w)], type === "diamond");
      break;
    }
    default:   // "arrow": one stroke wing, tip, wing, so the tip is a clean join
      strokes.push(["M", to[0] - Math.cos(a - 0.45) * L, to[1] - Math.sin(a - 0.45) * L], ["L", to[0], to[1]], ["L", to[0] - Math.cos(a + 0.45) * L, to[1] - Math.sin(a + 0.45) * L]);
  }
  return { strokes, fills };
}

// Excalidraw font families → a face class the adapters map to real fonts.
// 1 Virgil, 5 Excalifont, 8 Comic Shanns: hand; 3 Cascadia: mono; 2 Helvetica, 6 Nunito, 7 Lilita: sans.
export function fontClass(fontFamily) {
  if (fontFamily === 1 || fontFamily === 5 || fontFamily === 8) return "hand";
  if (fontFamily === 3) return "mono";
  return "sans";
}
export const FONT_FAMILY = { hand: 5, sans: 2, mono: 3 };

const finiteStyle = (n) => (Number.isFinite(n) ? Math.max(-1e6, Math.min(1e6, n)) : 0);
export const hexColor = (c) => typeof c === "string" && /^#(?:[a-f\d]{3}|[a-f\d]{6}|[a-f\d]{8})$/i.test(c);
export function radiiOf(el, { w, h }) {
  const radii = el.customData?.style?.radii;
  const value = el.roundness?.value;
  if (!(Array.isArray(radii) && radii.length === 4) && !Number.isFinite(value)) return null;
  const r = (Array.isArray(radii) && radii.length === 4 ? radii : Array(4).fill(value)).map((n) =>
    Math.max(0, finiteStyle(n)),
  );
  let scale = 1;
  for (let i = 0; i < 4; i++) {
    const sum = r[i] + r[(i + 1) % 4];
    if (sum) scale = Math.min(scale, (i % 2 ? h : w) / sum);
  }
  return r.map((n) => n * scale);
}

/** Clockwise from the top edge. Each pair of commands describes a side and its next corner. */
export function roundedRect({ x, y, w, h }, radii) {
  const [a, b, c, d] = radii;
  const X = x + w,
    Y = y + h,
    k = 1 - 0.5522847;
  /** @type {any[][]} */
  const out = [["M", x + a, y], ["L", X - b, y]];
  if (b) out.push(["C", X, y + b, X - k * b, y, X, y + k * b]);
  out.push(["L", X, Y - c]);
  if (c) out.push(["C", X - c, Y, X, Y - k * c, X - k * c, Y]);
  out.push(["L", x + d, Y]);
  if (d) out.push(["C", x, Y - d, x + k * d, Y, x, Y - k * d]);
  out.push(["L", x, y + a]);
  if (a) out.push(["C", x + a, y, x, y + k * a, x + k * a, y]);
  out.push(["Z"]);
  return out;
}

export function linearFill(el) {
  const f = el.customData?.style?.fill;
  if (!Array.isArray(f?.stops) || (f.type && f.type !== "linear")) return null;
  const stops = [];
  for (const stop of f.stops.slice(0, 256)) {
    const color = stop?.color ?? stop?.[1],
      offset = stop?.offset ?? stop?.[0] ?? stop?.at;
    if (hexColor(color) && Number.isFinite(offset))
      stops.push({ color, offset: Math.max(0, Math.min(1, offset)) });
  }
  return stops.length >= 2
    ? { angle: (finiteStyle(f.angle) * Math.PI) / 180, stops: stops.sort((a, b) => a.offset - b.offset) }
    : null;
}

export function shadowsOf(el) {
  const shadows = el.customData?.style?.shadows;
  if (!Array.isArray(shadows)) return [];
  return shadows
    .slice(0, 4)
    .filter((v) => hexColor(v?.color))
    .map((v) => ({
      color: v.color,
      x: finiteStyle(v.x ?? v.offsetX ?? v.dx),
      y: finiteStyle(v.y ?? v.offsetY ?? v.dy),
      blur: Math.max(0, finiteStyle(v.blur)),
      spread: Math.max(0, finiteStyle(v.spread)),
      alpha: Number.isFinite(v.opacity) ? Math.max(0, Math.min(1, v.opacity)) : 0.25,
    }));
}

const SIDE_NAMES = ["top", "right", "bottom", "left"];

/** How far shadows and side borders reach past the box. Runs for every indexed element, so it allocates nothing. */
export function styleExtent(el) {
  const style = el.customData?.style;
  if (!style) return 0;
  let extent = 0;
  if (Array.isArray(style.shadows)) {
    for (let i = 0; i < 4 && i < style.shadows.length; i++) {
      const v = style.shadows[i];
      if (!hexColor(v?.color)) continue;
      const x = finiteStyle(v.x ?? v.offsetX ?? v.dx), y = finiteStyle(v.y ?? v.offsetY ?? v.dy);
      const grow = Math.max(0, finiteStyle(v.blur)) + Math.max(0, finiteStyle(v.spread));
      extent = Math.max(extent, Math.hypot(x, y) + Math.SQRT2 * grow);
    }
  }
  if (style.borders) {
    for (let i = 0; i < 4; i++) {
      extent = Math.max(extent, finiteStyle((style.borders[SIDE_NAMES[i]] ?? style.borders[i])?.width) / 2);
    }
  }
  return extent;
}
