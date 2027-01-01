// @ts-check
// Board → display list: what to paint, in screen coordinates, in order.
// Adapters (Herdr, SVG, a browser canvas) only paint these items:
//   { t: "path", cmds, stroke, width, dash?, opacity? }   cmds: ["M",x,y] ["L",x,y] ["Q",x,y,cx,cy]
//   { t: "path", cmds, fill, opacity? }                    (closed polygons)
//   { t: "text", x, y, text, size, color, align, box?, lineHeight, opacity? }
//   { t: "image", fileId, mimeType, x, y, w, h, angle, cx, cy, opacity? }   pixels: doc.files[fileId]
// Colors arrive as #rrggbb or #rrggbbaa; the theme decides what "default ink" is.

import { strokeWidthOf, sketchPad, roughnessOf, DEFAULT_STROKE, isShape, isLinear, isLabel, isMedia, textSize, MIN_PRESSURE, MAX_PRESSURE } from "./model.js";
import { clippingAncestors, clipResolver } from "./frame-tree.js";
import { visibleFill, insideFrames, bbox, bounds, center, hits, hitTest, distToSeg, rotate, resolvedPoints, drawnPoints, inBox, toLocal, toWorld, angleOf, centerOf, outlineDistance, labelBox, labelAnchor, portsOf } from "./geometry.js";
import { spatialIndex } from "./spatial.js";
import { animState } from "./anim.js";
import { mapCommands, flatten, vectorCommands } from "./vector-path.js";
import { radiiOf, roundedRect, linearFill, hexColor, shadowsOf, styleExtent } from "./style.js";
import { standaloneLayout, labelArea, labelLines, nativeTextStyleOf, textWidth } from "./text.js";
import { cornerRadius, roundPolygon, fillLines, arrowheadCmds, fontClass, FONT_FAMILY } from "./style.js";
import { parseLinkCardFromElement, linkCardOpenBadgeRect, textLinkTarget, shapeLinkTarget } from "./link-card.js";
import { parseEmbedFromElement } from "./embed.js";
import { effectsOf, clipPathCommands } from "./effects.js";
import { metaOf, formatMetaBadgeText } from "./metadata.js";
import { hexToRgba, relativeLuminance } from "./color.js";

/** View-independent world-space geometry cache keyed by element object (auto-GC'd on doc edits). */
const geoCache = new WeakMap();
const _f64 = new Float64Array(1);
const _u32 = new Uint32Array(_f64.buffer);
const _ptHash = new Uint32Array(2);
function hashPoints(pts) {
  if (!pts || !pts.length) { _ptHash[0] = 0; _ptHash[1] = 0; return 0; }
  let h1 = 2166136261 >>> 0, h2 = 335903614 >>> 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    _f64[0] = p[0] || 0;
    h1 = Math.imul(h1 ^ _u32[0], 16777619) >>> 0;
    h1 = Math.imul(h1 ^ _u32[1], 16777619) >>> 0;
    h2 = Math.imul(h2 ^ (_u32[0] + i), 2246822519) >>> 0;
    _f64[0] = p[1] || 0;
    h1 = Math.imul(h1 ^ _u32[0], 16777619) >>> 0;
    h1 = Math.imul(h1 ^ _u32[1], 16777619) >>> 0;
    h2 = Math.imul(h2 ^ (_u32[1] ^ (i << 5)), 3266489917) >>> 0;
  }
  _ptHash[0] = h1; _ptHash[1] = h2;
  return pts.length;
}
const radiusKey = el => {
  const r = el.customData?.style?.radii;
  return Array.isArray(r) && r.length === 4 ? r.map(n => Number.isFinite(n) ? n : 0).join(",") : "";
};
function scalarMatch(hit, el) {
  return (
    hit.ver === (el.version ?? 0) &&
    hit.nonce === (el.versionNonce ?? 0) &&
    hit.x === el.x && hit.y === el.y &&
    hit.w === el.width && hit.h === el.height &&
    hit.a === (el.angle ?? 0) &&
    hit.rv === el.roundness?.value && hit.radii === radiusKey(el) &&
    hit.rt === (el.roundness?.type ?? "") &&
    hit.eb === (el.elbowed ? 1 : 0)
  );
}

function cachedOutline(el, stats) {
  const hit = geoCache.get(el);
  if (hit && hit.outline && scalarMatch(hit, el)) {
    if (stats) stats.cacheHits = (stats.cacheHits ?? 0) + 1;
    return hit.outline;
  }
  if (stats) stats.cacheMisses = (stats.cacheMisses ?? 0) + 1;
  const pts = outlinePoints(el);
  geoCache.set(el, {
    ver: el.version ?? 0, nonce: el.versionNonce ?? 0,
    x: el.x, y: el.y, w: el.width, h: el.height,
    a: el.angle ?? 0, rv: el.roundness?.value, radii: radiusKey(el), rt: el.roundness?.type ?? "", eb: el.elbowed ? 1 : 0,
    outline: pts,
  });
  return pts;
}

/** Routes of elbows and bound lines. Apart from geoCache: a route also depends on the document it was worked out in. */
const routeCache = new WeakMap();
// Everything besides the document's revision that a route is worked out from, as the elements are now: a gesture or a
// test may have changed one in place. Compared item by item.
function routeKey(doc, el, out) {
  hashPoints(el.points);
  out.push(doc.rev, el.type, el.version, el.versionNonce, el.x, el.y, el.points?.length, _ptHash[0], _ptHash[1], !!el.roundness, !!el.elbowed);
  for (const b of [el.startBinding, el.endBinding]) {
    const end = b ? doc.get(b.elementId) : null, r = end?.customData?.style?.radii;
    out.push(b?.elementId, b?.gap, b?.side, b?.fixedPoint?.[0], b?.fixedPoint?.[1], end);
    if (end) out.push(end.type, end.version, end.versionNonce, end.x, end.y, end.width, end.height, end.angle, end.roundness?.value, r?.[0], r?.[1], r?.[2], r?.[3]);
  }
  return out;
}

function cachedRoute(doc, el, stats) {
  const key = routeKey(doc, el, []), hit = routeCache.get(el);
  if (hit && hit.doc === doc && hit.key.length === key.length && hit.key.every((v, i) => Object.is(v, key[i]))) {
    if (stats) stats.cacheHits = (stats.cacheHits ?? 0) + 1;
    return hit.pts;
  }
  if (stats) stats.cacheMisses = (stats.cacheMisses ?? 0) + 1;
  const pts = drawnPoints(doc, el);
  routeCache.set(el, { doc, key, pts });
  return pts;
}

function cachedLinear(doc, el, stats) {
  // An elbow goes around other elements, even when neither of its ends is bound to one.
  if (el.type !== "freedraw" && (el.elbowed || el.startBinding?.elementId || el.endBinding?.elementId)) return cachedRoute(doc, el, stats);
  const pLen = hashPoints(el.points);
  const h1 = _ptHash[0], h2 = _ptHash[1];
  const hit = geoCache.get(el);
  if (hit && hit.linear && hit.pLen === pLen && hit.h1 === h1 && hit.h2 === h2 && scalarMatch(hit, el)) {
    if (stats) stats.cacheHits = (stats.cacheHits ?? 0) + 1;
    return hit.linear;
  }
  if (stats) stats.cacheMisses = (stats.cacheMisses ?? 0) + 1;
  const pts = el.type === "freedraw" ? resolvedPoints(doc, el) : drawnPoints(doc, el);
  geoCache.set(el, {
    ver: el.version ?? 0, nonce: el.versionNonce ?? 0,
    x: el.x, y: el.y, w: el.width, h: el.height,
    a: el.angle ?? 0, rv: el.roundness?.value, radii: radiusKey(el), rt: el.roundness?.type ?? "", eb: el.elbowed ? 1 : 0,
    pLen, h1, h2, linear: pts,
  });
  return pts;
}

export function rng(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 10000) / 10000; };
}

const INK = new Set([DEFAULT_STROKE, "#000000", "#000", "black"]);
const LIGHT_LABEL_INK = "#F4F4F5";
const LUMINANCE_THRESHOLD = 0.179;
// Only rewrite dark text to light when we are positive the rendered surface behind it is
// near-black / canvas-dark (contrast against #1e1e1e <= ~1.43:1). Colored fills such as red
// (#ffc9c9, #e03131, #dc2626, #b91c1c, #7f1d1d, #800000) stay above this and keep dark text.
const UNREADABLE_DARK_LUMINANCE = 0.04;

function isInkColor(c) {
  return typeof c === "string" && INK.has(c.toLowerCase());
}

function rawDarkInk(c) {
  return typeof c === "string" && c.toLowerCase() === "black" ? "#000000" : c;
}

function lightInkFor(theme) {
  const fgRgb = hexToRgba(theme?.fg);
  return fgRgb && relativeLuminance(fgRgb) > LUMINANCE_THRESHOLD ? theme.fg : LIGHT_LABEL_INK;
}

function darkInkFor(c, theme) {
  const fgRgb = hexToRgba(theme?.fg);
  if (fgRgb && relativeLuminance(fgRgb) <= LUMINANCE_THRESHOLD) return theme.fg;
  return rawDarkInk(c);
}

function compositeOver(fg, bg, opacity = 1) {
  const a = fg.a * Math.max(0, Math.min(1, opacity));
  if (a >= 1) return { r: fg.r, g: fg.g, b: fg.b };
  if (a <= 0) return bg;
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
  };
}

function elementOpacity(doc, el) {
  const layer = doc.layer(el.customData?.layer);
  return ((el.opacity ?? 100) / 100) * ((layer?.opacity ?? 100) / 100);
}

// Determine how a backdrop element `cand` affects the surface at world point `p`.
// Returns null to skip, "unknown" when pixel colors cannot be determined reliably
// (images, videos, embeds, non-normal blend modes, clipped backdrops, unparseable colors),
// or `{ fg, opacity }` for a known solid surface.
function backdropContribution(doc, cand, p, theme) {
  if (cand.type === "text" || isLinear(cand) || !insideFrames(doc, cand, p)) return null;
  const op = elementOpacity(doc, cand);
  if (op <= 0) return null;
  if (isMedia(cand)) {
    if (!inBox(toLocal(cand, p), bbox(cand), 0)) return null;
    if (cand.type === "image" && typeof doc.files?.[cand.fileId]?.dataURL !== "string") return null;
    return "unknown";
  }
  if (!isShape(cand)) return null;
  if (outlineDistance(cand, p) > 0) return null;
  if (cand.type === "rectangle") {
    if (parseLinkCardFromElement(cand)) {
      const fx = effectsOf(cand);
      if (fx.blendMode !== "normal" || fx.clipShape !== "none") return "unknown";
      const fg = hexToRgba(isDarkTheme(theme) ? "#1C1C20" : "#FFFFFF");
      return fg ? { fg, opacity: op } : "unknown";
    }
    if (parseEmbedFromElement(cand)) return "unknown";
  }
  const gradient = linearFill(cand);
  if (!gradient && cand.fillStyle && cand.fillStyle !== "solid") return null;
  const fillHex = ink(cand.backgroundColor, theme);
  if (!gradient && !fillHex) return null;
  const fx = effectsOf(cand);
  if (fx.blendMode !== "normal" || fx.clipShape !== "none") return "unknown";
  const fg = gradient ? gradientAt(gradient, cand, p) : hexToRgba(fillHex);
  return fg ? { fg, opacity: op } : "unknown";
}

// Sample the same projected axis as the painters at the glyph probe.
function gradientAt({ angle, stops }, el, p) {
  const b = bbox(el), q = toLocal(el, p), c = center(b);
  const u = Math.cos(angle), v = Math.sin(angle);
  const length = Math.abs(u * b.w) + Math.abs(v * b.h);
  const t = 0.5 + ((q.x - c.x) * u + (q.y - c.y) * v) / (length || 1);
  const i = stops.findIndex(s => s.offset >= t);
  if (i <= 0) return hexToRgba(stops[i]?.color ?? stops.at(-1).color);
  const a = stops[i - 1], z = stops[i], f = (t - a.offset) / (z.offset - a.offset);
  const left = hexToRgba(a.color), right = hexToRgba(z.color);
  const mix = key => left[key] * (1 - f) + right[key] * f;
  return { r: mix("r"), g: mix("g"), b: mix("b"), a: mix("a") };
}

function isPotentialBackdrop(cand) {
  if (cand.type === "text" || isLinear(cand)) return false;
  if (linearFill(cand)) return visibleFill(cand);
  if (isMedia(cand)) return true;
  if (!isShape(cand)) return false;
  if (cand.type === "rectangle" && (parseLinkCardFromElement(cand) || parseEmbedFromElement(cand))) return true;
  if (cand.fillStyle && cand.fillStyle !== "solid") return false;
  return !!cand.backgroundColor && cand.backgroundColor !== "transparent";
}

function backdropsBefore(doc, target, x0, y0, x1, y1) {
  // The grid is coarse: leave out what only shares a cell. A unit of slack is for rounding at the edges.
  const out = spatialIndex(doc).querySurfacesBelow(target.id, x0, y0, x1, y1)?.filter(cand => {
    if (!isPotentialBackdrop(cand)) return false;
    const b = bounds(cand);
    return b.x <= x1 + 1 && b.y <= y1 + 1 && b.x + b.w >= x0 - 1 && b.y + b.h >= y0 - 1;
  });
  return out?.length ? out : null;
}

const darkest = (p, q) => ({ r: Math.min(p.r, q.r), g: Math.min(p.g, q.g), b: Math.min(p.b, q.b) });

// True when default ink stays dark over `behind`, wherever it is probed and whatever covers what: no mix of the
// background and these fills can be near-black, because each channel of a mix is at least the lowest of its parts.
// False means "find out", and it is the answer for a surface whose colors are not known here (a picture, a card).
function staysReadable(baseBg, behind, theme) {
  let low = baseBg;
  for (const cand of behind ?? []) {
    const gradient = linearFill(cand);
    if (isMedia(cand) || (cand.type === "rectangle" && (parseLinkCardFromElement(cand) || parseEmbedFromElement(cand)))) return false;
    for (const color of gradient ? gradient.stops.map(s => s.color) : [ink(cand.backgroundColor, theme)]) {
      const fill = hexToRgba(color);
      if (!fill) return false;
      low = darkest(low, fill);
    }
  }
  return relativeLuminance(low) > UNREADABLE_DARK_LUMINANCE;
}

export function ink(c, theme) {
  if (!c || c === "transparent") return null;
  return isInkColor(c) ? theme.fg : c;
}

function labelInk(box, doc, el, theme) {
  const tsColor = nativeTextStyleOf(el).color;
  const raw = (tsColor && tsColor !== "transparent")
    ? tsColor
    : (el.strokeColor && el.strokeColor !== "transparent" ? el.strokeColor : DEFAULT_STROKE);
  if (!isInkColor(raw)) return ink(raw, theme);
  if (!isShape(box) || box.type === "frame") return ink(raw, theme);
  const solid = !box.fillStyle || box.fillStyle === "solid";
  const boxFill = solid ? ink(box.backgroundColor, theme) : null;
  const boxOp = elementOpacity(doc, box);
  const boxFg = boxFill && boxOp > 0 ? hexToRgba(boxFill) : null;
  if (boxFill && boxOp > 0 && (!boxFg || effectsOf(box).blendMode !== "normal")) {
    return rawDarkInk(raw);
  }
  const boxAlpha = boxFg ? boxFg.a * Math.max(0, Math.min(1, boxOp)) : 0;
  if (boxFg && boxAlpha >= 1) {
    return relativeLuminance(boxFg) <= UNREADABLE_DARK_LUMINANCE
      ? lightInkFor(theme)
      : rawDarkInk(raw);
  }
  const baseBg = hexToRgba(theme?.bg);
  if (!baseBg) return rawDarkInk(raw);
  const c = centerOf(box);
  const behind = backdropsBefore(doc, box, c.x, c.y, c.x, c.y);
  // Covered or not, the ink is the same: no need to look at what covers what.
  if (rawDarkInk(raw) === darkInkFor(raw, theme) && staysReadable(boxFg ? darkest(baseBg, boxFg) : baseBg, behind, theme)) return rawDarkInk(raw);
  let surface = baseBg;
  let covered = false;
  if (behind) {
    for (let i = 0; i < behind.length; i++) {
      const contrib = backdropContribution(doc, behind[i], c, theme);
      if (contrib === "unknown") return rawDarkInk(raw);
      if (contrib) { surface = compositeOver(contrib.fg, surface, contrib.opacity); covered = true; }
    }
  }
  if (boxFg && boxAlpha > 0) {
    surface = compositeOver(boxFg, surface, boxOp);
    return relativeLuminance(surface) <= UNREADABLE_DARK_LUMINANCE
      ? lightInkFor(theme)
      : rawDarkInk(raw);
  }
  if (!covered) {
    return relativeLuminance(surface) <= UNREADABLE_DARK_LUMINANCE
      ? lightInkFor(theme)
      : darkInkFor(raw, theme);
  }
  return relativeLuminance(surface) <= UNREADABLE_DARK_LUMINANCE
    ? lightInkFor(theme)
    : rawDarkInk(raw);
}

function standaloneTextInk(doc, el, theme) {
  const tsColor = nativeTextStyleOf(el).color;
  const raw = (tsColor && tsColor !== "transparent") ? tsColor : el.strokeColor;
  if (!isInkColor(raw)) return ink(raw, theme);
  const baseBg = hexToRgba(theme?.bg);
  if (!baseBg) return rawDarkInk(raw);
  const wb = bounds(el);
  const behind = backdropsBefore(doc, el, wb.x, wb.y, wb.x + wb.w, wb.y + wb.h);
  if (!behind) {
    return relativeLuminance(baseBg) <= UNREADABLE_DARK_LUMINANCE
      ? lightInkFor(theme)
      : darkInkFor(raw, theme);
  }
  if (rawDarkInk(raw) === darkInkFor(raw, theme) && staysReadable(baseBg, behind, theme)) return rawDarkInk(raw);
  const b = bbox(el);
  const ang = angleOf(el);
  const rawPts = [
    { x: b.x + b.w * 0.5, y: b.y + b.h * 0.5 },
    { x: b.x + b.w * 0.15, y: b.y + b.h * 0.5 },
    { x: b.x + b.w * 0.85, y: b.y + b.h * 0.5 },
    { x: b.x + b.w * 0.5, y: b.y + b.h * 0.2 },
    { x: b.x + b.w * 0.5, y: b.y + b.h * 0.8 },
  ];
  const pts = ang ? rawPts.map(pt => toWorld(el, pt)) : rawPts;
  let anyCovered = false;
  let allDark = true;
  for (let pi = 0; pi < pts.length; pi++) {
    const p = pts[pi];
    let surface = baseBg;
    for (let i = 0; i < behind.length; i++) {
      const contrib = backdropContribution(doc, behind[i], p, theme);
      if (contrib === "unknown") return rawDarkInk(raw);
      if (contrib) { surface = compositeOver(contrib.fg, surface, contrib.opacity); anyCovered = true; }
    }
    if (relativeLuminance(surface) > UNREADABLE_DARK_LUMINANCE) {
      allDark = false;
    }
  }
  if (allDark) return lightInkFor(theme);
  return anyCovered ? rawDarkInk(raw) : darkInkFor(raw, theme);
}
export function withAlpha(c, a) {
  if (!c || a >= 1) return c;
  const base = c.length === 9 ? c.slice(0, 7) : c.length === 4 ? "#" + [...c.slice(1)].map(x => x + x).join("") : c;
  const prev = c.length === 9 ? parseInt(c.slice(7), 16) / 255 : 1;
  return base + Math.round(Math.max(0, Math.min(1, a * prev)) * 255).toString(16).padStart(2, "0");
}

// Outline of a shape as points (scene coords), rotation included.
export function outlinePoints(el) {
  const pts = localOutline(el);
  return angleOf(el) ? pts.map(([x, y]) => { const w = toWorld(el, { x, y }); return [w.x, w.y]; }) : pts;
}
function localOutline(el) {
  const b = bbox(el);
  if (el.type === "rectangle" || el.type === "frame") {
    const radii = radiiOf(el, b);
    if (radii) return flatten(roundedRect(b, radii))[0];
    const cs = [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]];
    return roundPolygon(cs, el.type === "rectangle" ? cornerRadius(el, Math.min(b.w, b.h)) : 0);
  }
  if (el.type === "diamond") {
    const cs = [[b.x + b.w / 2, b.y], [b.x + b.w, b.y + b.h / 2], [b.x + b.w / 2, b.y + b.h], [b.x, b.y + b.h / 2]];
    return roundPolygon(cs, cornerRadius(el, Math.min(b.w, b.h)) * 0.6);
  }
  const n = 40, cx = b.x + b.w / 2, cy = b.y + b.h / 2, out = [];
  for (let i = 0; i <= n; i++) { const a = (i / n) * Math.PI * 2; out.push([cx + Math.cos(a) * b.w / 2, cy + Math.sin(a) * b.h / 2]); }
  return out;
}

// The first `f` (0..1) of a polyline by length: the "draw on" animation.
export function trim(pts, f) {
  if (f >= 1 || pts.length < 2) return pts;
  if (f <= 0) return [pts[0]];
  let total = 0; for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  let left = total * f; const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (seg >= left) { const k = seg ? left / seg : 0; out.push([pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * k, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * k]); return out; }
    out.push(pts[i]); left -= seg;
  }
  return out;
}

// Two slightly bowed passes per segment: the hand-drawn look. Deterministic per seed.
function sketch(cmds, pts, r, rough, closed) {
  if (pts.length < 2) return;
  if (rough <= 0) { cmds.push(["M", ...pts[0]]); for (let i = 1; i < pts.length; i++) cmds.push(["L", ...pts[i]]); return; }
  const j = () => (r() - 0.5) * 2 * rough;
  const curvy = pts.length > 8;   // ellipses and the like: jitter the whole loop instead of each edge
  for (let pass = 0; pass < 2; pass++) {
    if (curvy) {
      cmds.push(["M", pts[0][0] + j(), pts[0][1] + j()]);
      for (let i = 1; i < pts.length; i++) cmds.push(["L", pts[i][0] + j() * 0.5, pts[i][1] + j() * 0.5]);
      if (closed) cmds.push(["L", pts[1][0] + j(), pts[1][1] + j()]);
      continue;
    }
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], z = pts[i], dx = z[0] - a[0], dy = z[1] - a[1], len = Math.hypot(dx, dy) || 1;
      const bow = (r() - 0.5) * Math.min(len * 0.04, 6) * rough, k = 0.45 + r() * 0.1;
      cmds.push(["M", a[0] + j(), a[1] + j()], ["Q", z[0] + j(), z[1] + j(), a[0] + dx * k - (dy / len) * bow, a[1] + dy * k + (dx / len) * bow]);
    }
  }
}

// Lines and arrows: one pass whose ends sit exactly on their points (so arrowheads meet the
// shaft), each straight run bowed a little; "loose" (roughness 2) adds a second pass.
// Curves arrive as many short steps (curveThrough) and are drawn clean.
function sketchLine(cmds, pts, r, rough, curved) {
  cmds.push(["M", ...pts[0]]);
  if (curved || rough <= 0) { for (let i = 1; i < pts.length; i++) cmds.push(["L", ...pts[i]]); return; }
  const passes = rough >= 1.5 ? 2 : 1;
  for (let pass = 0; pass < passes; pass++) {
    if (pass) cmds.push(["M", ...pts[0]]);
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], z = pts[i], dx = z[0] - a[0], dy = z[1] - a[1], len = Math.hypot(dx, dy) || 1;
      const bow = (r() - 0.5) * Math.min(len * 0.02, 3) * rough * (pass ? 1.6 : 1);
      cmds.push(["Q", z[0], z[1], a[0] + dx / 2 - (dy / len) * bow, a[1] + dy / 2 + (dx / len) * bow]);
    }
  }
}

// The point `d` back along a polyline from its last point: where an arrowhead aims from,
// so a head on a curve follows the curve, not its last tiny step.
export function pointBack(pts, d) {
  let left = d;
  for (let i = pts.length - 1; i > 0; i--) {
    const a = pts[i - 1], z = pts[i], seg = Math.hypot(z[0] - a[0], z[1] - a[1]);
    if (seg >= left) { const k = seg ? left / seg : 0; return [z[0] + (a[0] - z[0]) * k, z[1] + (a[1] - z[1]) * k]; }
    left -= seg;
  }
  return pts[0];
}
const pathLength = pts => { let n = 0; for (let i = 1; i < pts.length; i++) n += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return n; };

function smooth(cmds, pts) {
  cmds.push(["M", ...pts[0]]);
  for (let i = 1; i < pts.length; i++) cmds.push(["Q", (pts[i - 1][0] + pts[i][0]) / 2, (pts[i - 1][1] + pts[i][1]) / 2, pts[i - 1][0], pts[i - 1][1]]);
  cmds.push(["L", ...pts[pts.length - 1]]);
}

// Validate `el.pressures` against the untrimmed point count. Returns clamped pressures when valid & non-uniform, else null.
function validPressures(el, totalPts) {
  const raw = el.pressures;
  if (!Array.isArray(raw) || raw.length !== totalPts || totalPts < 2) return null;
  const out = new Array(totalPts);
  let minP = Infinity, maxP = -Infinity;
  for (let i = 0; i < totalPts; i++) {
    const v = raw[i];
    if (typeof v !== "number" || !Number.isFinite(v)) return null;
    const c = Math.max(MIN_PRESSURE, Math.min(MAX_PRESSURE, v));
    out[i] = c;
    if (c < minP) minP = c;
    if (c > maxP) maxP = c;
  }
  return maxP - minP > 1e-4 ? out : null;
}

// Emit variable-width smooth segments for a pressure-sensitive freedraw stroke, merging adjacent equal-width runs.
function emitVariableFreedraw(out, el, pts, pressures, baseW, stroke, opacity) {
  const widthFor = p => Math.max(0.5, Math.round(baseW * (0.35 + 1.15 * p) * 4) / 4);
  const segs = [];
  if (pts.length === 2) {
    segs.push({ w: widthFor((pressures[0] + pressures[1]) / 2), cmds: [["M", ...pts[0]], ["L", ...pts[1]]] });
  } else {
    const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const m0 = mid(pts[0], pts[1]);
    segs.push({ w: widthFor((pressures[0] + pressures[1]) / 2), cmds: [["M", ...pts[0]], ["L", ...m0]] });
    for (let i = 1; i < pts.length - 1; i++) {
      const mPrev = mid(pts[i - 1], pts[i]), mNext = mid(pts[i], pts[i + 1]);
      segs.push({ w: widthFor(pressures[i]), cmds: [["M", ...mPrev], ["Q", ...mNext, ...pts[i]]] });
    }
    const n = pts.length;
    const mLast = mid(pts[n - 2], pts[n - 1]);
    segs.push({ w: widthFor((pressures[n - 2] + pressures[n - 1]) / 2), cmds: [["M", ...mLast], ["L", ...pts[n - 1]]] });
  }
  let cur = null;
  for (const seg of segs) {
    if (cur && cur.width === seg.w) {
      cur.cmds.push(...seg.cmds.slice(1));
    } else {
      cur = { t: "path", id: el.id, cmds: seg.cmds, stroke, width: seg.w, dash: null, opacity };
      out.push(cur);
    }
  }
}


// Below this zoom shapes and lines are drawn clean, and text smaller than TEXT_MIN px is left out
// (a big board fitted to a pane: hundreds of 2 px labels cost a lot to lay out and say nothing).
export const CLEAN_BELOW = 0.3;
export const TEXT_MIN = 3;

export const project = view => (x, y) => [(x + view.x) * view.scale, (y + view.y) * view.scale];

function validCrop(crop) {
  if (!crop || typeof crop !== "object") return null;
  const x = Number(crop.x), y = Number(crop.y), width = Number(crop.width), height = Number(crop.height);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) return null;
  if (x < 0 || y < 0 || width <= 0 || height <= 0) return null;
  const out = { x, y, width, height };
  if (typeof crop.naturalWidth === "number" && Number.isFinite(crop.naturalWidth) && crop.naturalWidth > 0) out.naturalWidth = crop.naturalWidth;
  if (typeof crop.naturalHeight === "number" && Number.isFinite(crop.naturalHeight) && crop.naturalHeight > 0) out.naturalHeight = crop.naturalHeight;
  return out;
}

// ── linked text ──────────────────────────────────────────────────────────

const LINK_MIN_ALPHA = 0.1;      // fainter links can't be seen, so it can't be clicked
const BLANK_RE = /^[\s\p{Cc}\p{Cf}\u115f\u1160\u2800\u3164\uffa0]$/u;   // characters that draw nothing

// The [start, end) of a line without its blank edges (empty when it is all blank). Two scans from the ends: a regex
// anchored at the end would retry a long inner run of blanks from each of its characters.
function inkRange(line) {
  let start = 0, end = line.length;
  while (start < end) {
    const ch = String.fromCodePoint(line.codePointAt(start));
    if (!BLANK_RE.test(ch)) break;
    start += ch.length;
  }
  while (end > start) {
    const pair = end - 2 >= start ? line.codePointAt(end - 2) : 0;   // above 0xffff: the last two units are one character
    const ch = pair > 0xffff ? String.fromCodePoint(pair) : line[end - 1];
    if (!BLANK_RE.test(ch)) break;
    end -= ch.length;
  }
  return [start, end];
}

// The glyph extents of a left-aligned text item, line by line, in its unrotated screen frame: { x0, x1, y } with `y`
// the baseline, where paint.js draws it. Blank lines and blank edges have no extent; `reveal` cuts the text as paint does.
function glyphLines(it, fontFamily) {
  let text = String(it.text ?? "");
  if (it.reveal != null && it.reveal < 1) text = text.slice(0, Math.round(text.length * Math.max(0, it.reveal)));
  const lh = it.size * it.lineHeight, out = [];
  text.split("\n").forEach((line, i) => {
    const [start, end] = inkRange(line);
    if (start === end) return;
    const width = textWidth(line, it.size, fontFamily, it);
    const x0 = it.x - (it.align === "center" ? width / 2 : it.align === "right" ? width : 0)
      + textWidth(line.slice(0, start), it.size, fontFamily, it);
    out.push({ x0, x1: x0 + textWidth(line.slice(start, end), it.size, fontFamily, it), y: it.y + lh * (i + 0.75) });
  });
  return out;
}

function underlineWidths(size) {
  const width = Math.max(1, size / 14);
  return { width, halo: width + Math.max(2, width / 2) };
}

// Screen-space hit area around the inline ↗ drawn 4–10 px beyond each underline.
const LINK_ACTION_PAD = 14;
const underlineY = (line, size) => line.y + size * 0.25;

// The underline of a linked text item: a line in the text's color on a wider one that contrasts with it, so one of the
// two shows on any backdrop (white ink on white, say). Neither is blended (see paintElement), or a blend could hide both.
function linkUnderline(it, fontFamily, url) {
  const cmds = [], c = { x: it.cx, y: it.cy };
  for (const l of glyphLines(it, fontFamily)) {
    const y = underlineY(l, it.size), a = rotate({ x: l.x0, y }, c, it.angle), b = rotate({ x: l.x1, y }, c, it.angle);
    cmds.push(["M", a.x, a.y], ["L", b.x, b.y]);
  }
  if (!cmds.length) return null;
  const rgba = hexToRgba(it.color), { width, halo } = underlineWidths(it.size);
  const contrast = !rgba || relativeLuminance(rgba) > LUMINANCE_THRESHOLD ? "#000000" : "#ffffff";
  const base = { t: "path", cmds, dash: null, opacity: it.opacity };
  return {
    halo: { ...base, id: it.id + ":link-halo", stroke: withAlpha(contrast, rgba?.a ?? 1), width: halo },
    line: { ...base, id: it.id + ":link", stroke: it.color, width, linkUrl: url },
  };
}

// ── linked shapes ────────────────────────────────────────────────────────

// Screen radius of the ↗ chip on a shape, line or picture with a plain `link` (shapeLinkTarget): smaller only far zoomed out.
const LINK_CHIP_R = 8;
const linkChipRadius = scale => LINK_CHIP_R * Math.max(0.6, Math.min(1, scale));

// Where the chip goes, in the scene: the point of the element's outline furthest up and to the right. On its ink, so the
// chip reads as part of it, and mostly outside it, so it hides none of what the element holds.
function linkChipAnchor(doc, el, stats) {
  if (isLinear(el)) {
    let best = null;
    for (const pt of cachedLinear(doc, el, stats)) if (!best || pt[0] - pt[1] > best[0] - best[1]) best = pt;
    return best;
  }
  const b = bbox(el), cx = b.x + b.w / 2, cy = b.y + b.h / 2, d = Math.hypot(b.w, b.h) || 1;
  const local = el.type === "ellipse" ? { x: cx + (b.w * b.w) / (2 * d), y: cy - (b.h * b.h) / (2 * d) }
    : el.type === "diamond" ? { x: cx + b.w / 4, y: cy - b.h / 4 }
    : { x: b.x + b.w, y: b.y };
  const w = toWorld(el, local);
  return [w.x, w.y];
}

// The chip: a black ↗ on a white disc, which reads on any board in either theme. It is the editor's cue (paintScene's
// `linkChips`), not part of the element: exports do not ask for it, and nothing measures or grabs the element by it.
// Never faded or blended with its shape (see paintElement), so a chip that is painted can be seen; only the eraser's
// preview fades it, with the shape it is about to remove. Its arrow names the link (`indicatorKey`).
function paintLinkChip(doc, el, url, Q, scale, out, stats) {
  const at = linkChipAnchor(doc, el, stats);
  if (!at) return;
  const [x, y] = Q(at[0], at[1]), r = linkChipRadius(scale), k = r / LINK_CHIP_R;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  const ring = [];
  for (let i = 0; i < 16; i++) { const t = (i / 16) * Math.PI * 2; ring.push([i ? "L" : "M", x + r * Math.cos(t), y + r * Math.sin(t)]); }
  const linkChip = { el: el.id, url, x, y, r }, base = { t: "path", id: el.id + ":link-chip", opacity: 1, linkChip };
  /** @type {[string, number, number][]} */
  const strokes = [["M", -2.5, 2.5], ["L", 2.5, -2.5], ["M", -1.5, -2.5], ["L", 2.5, -2.5], ["L", 2.5, 1.5]];
  const arrow = strokes.map(([op, dx, dy]) => [op, x + dx * k, y + dy * k]);
  out.push({ ...base, cmds: ring, fill: "#ffffff" },
    { ...base, cmds: [...ring, ["L", ring[0][1], ring[0][2]]], stroke: "#000000", width: 1, dash: null },
    { ...base, id: el.id + ":link-arrow", cmds: arrow, stroke: "#000000", width: 1.5 * k, dash: null, indicatorKey: "" });
}

// Match the rendered destination and screen geometry, including wipes and shape clips.
const linkChipKey = it => JSON.stringify(["chip", it.id, it.linkChip, it.clip, it.clipShape, ...(it.frameClips ?? [])]);

// The painted arrow of the chip of `el` (its `linkChip` is `{ el, url, x, y, r }`, on screen), or null if it has none now.
function linkChipItem(doc, el, view, time) {
  const items = [];
  paintElement(doc, el, project(view), view, HIT_THEME, items, { time, linkChips: true });
  return items.find(it => it.indicatorKey && it.linkChip) ?? null;
}

// Match the rendered destination and screen geometry, including wipes and shape clips.
function indicatorKey(line, segment) {
  return JSON.stringify([line.id, line.linkUrl, segment, line.width, line.clip, line.clipShape, ...(line.frameClips ?? [])]);
}

// Solid shape and card surfaces are convex. Containment of both endpoints covers
// the entire segment. Use the projected fills, so transparent interiors contribute nothing.
function coversSegment(item, a, b) {
  const inside = p => inClips(item, p) && (item.t === "image"
    ? inBox(rotate(p, { x: item.cx, y: item.cy }, -item.angle), item)
    : inPath(item.cmds, p.x, p.y, 0));
  return inside(a) && inside(b);
}

// Walk the combined streams backwards so only higher surfaces can hide a line.
// Query the existing grid at its start instead of searching every surface for every link.
export function appendLinkIndicators(items, editors = []) {
  if (!items.some(it => it.linkUrl)) return;
  const surfaces = new Map(), marks = [];
  function covered(a, b) {
    if (!surfaces.size) return false;
    if (!editors.length || editors.some(ed => ed.paintTime() != null)) {
      for (const item of surfaces.values()) if (coversSegment(item, a, b)) return true;
      return false;
    }
    return editors.some(ed => {
      const w = ed.toWorld(a);
      return spatialIndex(ed.doc).queryPoint(w.x, w.y).some(el => {
        const item = surfaces.get(el.id);
        return item && coversSegment(item, a, b);
      });
    });
  }
  for (let i = items.length - 1; i >= 0; i--) {
    const line = items[i];
    if (line.opacity >= 1 && (line.t === "image" || (line.t === "path" && line.fill && hexToRgba(line.fill)?.a === 1))) {
      surfaces.set(line.id, line);
    }
    if (!line.linkUrl || !(Math.min(1, line.opacity) * (hexToRgba(line.stroke)?.a ?? 1) >= LINK_MIN_ALPHA)) continue;
    const width = Math.min(2, line.width);
    for (let j = 0; j < line.cmds.length; j += 2) {
      const segment = line.cmds.slice(j, j + 2);
      const [[, ax, ay], [, bx, by]] = segment;
      const angle = Math.atan2(by - ay, bx - ax), c = { x: bx, y: by };
      if (covered({ x: ax, y: ay }, c)) continue;
      const cmds = segment.slice();
      for (const [op, dx, dy] of [["M", 4, -2], ["L", 10, -8], ["M", 5, -8], ["L", 10, -8], ["L", 10, -3]]) {
        const p = rotate({ x: bx + dx, y: by + dy }, c, angle);
        cmds.push([op, p.x, p.y]);
      }
      const id = line.id.slice(0, -":link".length) + ":indicator";
      const base = { t: "path", cmds, opacity: 1, clip: line.clip, clipShape: line.clipShape, ...(line.frameClips ? { frameClips: line.frameClips } : {}) };
      marks.push({ ...base, id, stroke: "#000000", width, indicatorKey: indicatorKey(line, segment) },
        { ...base, id: id + "-halo", stroke: "#ffffff", width: width + 2 });
    }
  }
  for (let i = marks.length - 1; i >= 0; i--) items.push(marks[i]);
}

// Is (x, y) inside a closed path? Curves are flattened; even-odd rule.
function inPath(cmds, x, y, radius) {
  let inside = false;
  for (const pts of flatten(cmds))   for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[j];
    if (radius && distToSeg(x, y, ax, ay, bx, by) <= radius) return false;
    if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

// Does the item's clipping (an animation's wipe, an effect's shape) let screen point `p` through?
function inClips(it, p, radius = 0) {
  const local = f => rotate(p, { x: f.cx ?? 0, y: f.cy ?? 0 }, -(f.angle ?? 0));
  if (it.clip && !inBox(local(it.clip), it.clip, -radius)) return false;
  if (it.frameClips?.some(f => !inPath(f.cmds, p.x, p.y, radius))) return false;
  if (!it.clipShape) return true;
  const c = it.clipShape, q = local(c);
  return inPath(c.cmds ?? clipPathCommands(c.shape, c.x, c.y, c.w, c.h, c.radius), q.x, q.y, radius);
}

// Hit tests need only the ink's alpha. With no `bg` to contrast with, paintElement never searches for backdrops.
const HIT_THEME = { fg: "#000000", bg: null };
const isMoved = a => !!a && !!(a.dx || a.dy || a.rotate || (a.scale ?? 1) !== 1 || (a.scaleX ?? 1) !== 1 || (a.scaleY ?? 1) !== 1);

// The painted text item of standalone text `el` and its glyph line under screen point `p` (scene point `w`), or null where
// it draws nothing that can be seen. Works on the painted item, not the element's box: that box is caller-supplied and may
// be far larger. Text whose box is nowhere near is rejected before anything is laid out.
function textInkAt(doc, el, p, w, view, a, opts) {
  const radius = opts.radius ?? 0;
  if (!isMoved(a) && !inBox(toLocal(el, w), bbox(el), el.fontSize + (opts.linkActions ? LINK_ACTION_PAD : radius) / view.scale)) return null;   // glyphs spill at most a font size past the box
  const items = [];
  paintElement(doc, el, project(view), view, HIT_THEME, items, opts);
  const it = items.find(i => i.t === "text");
  if (!it || !it.color || !(it.size >= TEXT_MIN)) return null;
  const alpha = Math.max(0, Math.min(1, it.opacity)) * (hexToRgba(it.color)?.a ?? 1);   // clamped as paint.js does
  if (!(alpha >= LINK_MIN_ALPHA) || (!radius && !inClips(it, p))) return null;
  const q = rotate(p, { x: it.cx, y: it.cy }, -it.angle);
  const lines = glyphLines(it, el.fontFamily);
  let index = lines.findIndex(l => q.x >= l.x0 - radius && q.x <= l.x1 + radius && q.y >= l.y - it.size - radius && q.y <= l.y + it.size * 0.3 + radius);
  const underline = items.find(i => i.linkUrl);
  const action = index < 0 && opts.linkActions && underline;
  if (action) index = lines.findIndex(l => q.x > l.x1 && q.x <= l.x1 + LINK_ACTION_PAD
    && Math.abs(q.y - underlineY(l, it.size) + 5) <= 7);
  return index >= 0 ? { it, line: lines[index], q, offset: index * 2, underline, action: !!action } : null;
}

// Match the destination and projected surface, including animation and effect masks, to the last canvas paint.
export function cardSurfaceKey(it, size) {
  if (!it.cardUrl || it.opacity !== 1 || (it.blendMode && it.blendMode !== "normal")) return null;
  // A blank expanse of card body is not a recognizable link. Require its projected ↗ in view.
  const arrow = it.cardArrow;
  if (!arrow || !arrow.every(([, x, y]) => x >= 0 && y >= 0 && x <= size.w && y <= size.h && inClips(it, { x, y }))) return null;
  return JSON.stringify(["card", it.id, it.cardUrl, it.cmds, arrow, it.clip, it.clipShape]);
}

export function cardSurfaceAt(doc, el, p, view, time, size) {
  const items = [];
  paintElement(doc, el, project(view), view, HIT_THEME, items, { time });
  const surface = items.find(it => it.cardUrl);
  if (!surface || !inClips(surface, p) || !inPath(surface.cmds, p.x, p.y, 0)) return null;
  return cardSurfaceKey(surface, size);
}

// The scene point that an element in animation state `a` has moved to `w`: where to test its resting geometry.
function restPoint(el, w, a) {
  if (!isMoved(a)) return w;
  const c = center(bbox(el)), sx = (a.scale ?? 1) * (a.scaleX ?? 1), sy = (a.scale ?? 1) * (a.scaleY ?? 1);
  if (!sx || !sy) return null;
  const q = rotate({ x: w.x - a.dx, y: w.y - a.dy }, c, -(a.rotate ?? 0));
  return { x: c.x + (q.x - c.x) / sx, y: c.y + (q.y - c.y) / sy };
}

// Does non-text `el` paint over scene point `w`? Its precise hit, and the parts that `hits` leaves out because they
// aren't for grabbing: a card's or embed's own background, a metadata badge, arrowheads, the patch behind a line's label.
function coversAt(doc, el, w, pad) {
  if (hits(doc, el, w, pad + sketchPad(el))) return true;
  if (isShape(el)) {
    if (outlineDistance(el, w) > pad) return false;
    if (el.type === "rectangle" && (parseLinkCardFromElement(el) || parseEmbedFromElement(el))) return true;
    const meta = metaOf(el), badge = meta && metaBadgeLayout(el, meta);
    return !!badge && inBox(toLocal(el, w), badge, pad);
  }
  if (!isLinear(el) || !(el.startArrowhead || el.endArrowhead)) return false;
  const pts = drawnPoints(doc, el), r = pad + 12 + 3 * strokeWidthOf(el);
  const near = pt => !!pt && Math.hypot(w.x - pt[0], w.y - pt[1]) <= r;
  return (!!el.endArrowhead && near(pts[pts.length - 1])) || (!!el.startArrowhead && near(pts[0]));
}

// Labels can paint above a link even when their host is below it.
function labelCoversAt(doc, el, w, scale, pad) {
  const line = doc.get(el.containerId);
  if (!line) return false;
  if (!isLinear(line)) {
    const b = labelBox(doc, el, line);
    return !!b && inBox(toLocal(line, w), { x: b.x, y: b.y, w: b.width, h: b.height }, pad);
  }
  const m = labelAnchor(doc, line) ?? [0, 0], s = textSize(el.text, el.fontSize, el.lineHeight ?? 1.25, el.fontFamily, nativeTextStyleOf(el));
  return Math.abs(w.x - m[0]) <= s.w / 2 + pad + 5 / scale && Math.abs(w.y - m[1]) <= s.h / 2 + pad + 2 / scale;
}

/**
 * What paints topmost at screen point `p`: `{ el, ink }` (`ink` for standalone text), or null for the bare board.
 * Text covers its glyph lines only. Nothing is painted to find out but text whose box is at `p`.
 * @param {import("./doc.js").Doc} doc
 * @param {{ x: number, y: number }} p
 * @param {{ x: number, y: number, scale: number }} view
 * @param {{ time?: number, radius?: number, linkActions?: boolean }} [opts]
 * @returns {{ el: any, ink: any } | null}
 */
export function topPaintAt(doc, p, view, opts = {}) {
  const w = { x: p.x / view.scale - view.x, y: p.y / view.scale - view.y };
  // The renderer strokes even zero-width paths at 0.5 screen pixels.
  const pad = opts.radius ? (opts.radius + 0.25) / view.scale : 0;
  // The index knows where elements rest; while the timeline plays they may be anywhere.
  const els = opts.time == null ? spatialIndex(doc).queryPoint(w.x, w.y, opts.linkActions ? LINK_ACTION_PAD / view.scale : pad) : doc.visible();
  for (let i = els.length - 1; i >= 0; i--) {
    const el = els[i], a = opts.time == null ? null : animState(el, opts.time);
    if (elementOpacity(doc, el) <= 0 || (a && a.opacity <= 0) || !insideFrames(doc, el, w)) continue;
    if (el.type === "text" && !isLabel(el)) {
      const ink = textInkAt(doc, el, p, w, view, a, opts);
      if (ink) return { el, ink };
      continue;
    }
    const r = restPoint(el, w, a);
    if (!r) continue;
    const scale = a ? Math.abs(a.scale ?? 1) * Math.min(Math.abs(a.scaleX ?? 1), Math.abs(a.scaleY ?? 1)) : 1;
    const localPad = (pad + (el.type === "freedraw" ? 0.5 : 0) / view.scale) / Math.min(1, scale);
    if (isLabel(el) ? labelCoversAt(doc, el, r, view.scale, localPad) : coversAt(doc, el, r, localPad)) return { el, ink: null };
  }
  return null;
}

/**
 * The strict https URL of the linked text that `top` (from topPaintAt) is, and the screen point of its underline below
 * the pointer: that point must show too, as it is what tells the text (blended, say) to be a link. Else null.
 * @param {{ el: any, ink: any } | null} top
 * @returns {{ el: any, url: string, underline: { x: number, y: number }, radius: number, action: boolean, indicatorKey: string } | null}
 */
export function textLinkOf(top) {
  const url = top?.ink ? textLinkTarget(top.el) : null;
  if (!url || !top.ink.underline) return null;
  const { it, line, q } = top.ink;
  // Enclose a one-screen-pixel length of the entire contrasting band in a disk.
  // Its radius is rotation invariant, including at the ends of the line.
  if (!(line.x1 - line.x0 >= 1)) return null;
  const x = Math.max(line.x0 + 0.5, Math.min(line.x1 - 0.5, q.x));
  const radius = Math.hypot(0.5, underlineWidths(it.size).halo / 2);
  const underline = rotate({ x, y: underlineY(line, it.size) }, { x: it.cx, y: it.cy }, it.angle);
  if (!inClips(it, underline, radius)) return null;
  const { underline: path, offset } = top.ink;
  return { el: top.el, url, underline, radius, action: top.ink.action, indicatorKey: indicatorKey(path, path.cmds.slice(offset, offset + 2)) };
}

// Does `el` hide what is under scene point `r` (where it rests)? Only an opaque area does: a filled shape, a card, an
// embed, a metadata badge, a picture. An outline, a line or a drawing crosses what is below and hides none of it.
function hidesAt(el, r) {
  if (isMedia(el)) return inBox(toLocal(el, r), bbox(el), 0);
  if (!isShape(el) || outlineDistance(el, r) > 0) return false;
  if (visibleFill(el)) return true;
  if (el.type === "rectangle" && (parseLinkCardFromElement(el) || parseEmbedFromElement(el))) return true;
  const meta = metaOf(el), badge = meta && metaBadgeLayout(el, meta);
  return !!badge && inBox(toLocal(el, r), badge, 0);
}

/** @typedef {{ el: any, url: string, action: boolean, indicatorKey: string, underline?: { x: number, y: number }, radius?: number }} ShapeLink */

/** @returns {ShapeLink} */
const shapeLink = (el, chip) => ({ el, url: chip.linkChip.url, action: false, indicatorKey: chip.indicatorKey });

/**
 * The link of the ↗ chip painted at screen point `p`: the topmost chip there, unless something above its shape hides it
 * at `p` itself (hidesAt, a standalone text's glyphs, the patch behind a line's label). What merely touches the chip's disc
 * elsewhere does not count, and neither does the shape's own label, whose glyphs lie over the shape and not over its chip.
 * @param {import("./doc.js").Doc} doc
 * @param {{ x: number, y: number }} p
 * @param {{ x: number, y: number, scale: number }} view
 * @param {number} [time]
 * @returns {ShapeLink | null}
 */
export function linkChipAt(doc, p, view, time) {
  const w = { x: p.x / view.scale - view.x, y: p.y / view.scale - view.y };
  const els = time == null ? spatialIndex(doc).queryPoint(w.x, w.y, LINK_CHIP_R / view.scale) : doc.visible();
  let labelOf = null;   // the line whose own label patch is at `p`: it hides every chip there but that line's, below the line too
  for (let i = els.length - 1; i >= 0; i--) {
    const el = els[i], a = time == null ? null : animState(el, time);
    if (elementOpacity(doc, el) <= 0 || (a && a.opacity <= 0) || !insideFrames(doc, el, w)) continue;
    if (el.type === "text" && !isLabel(el)) {
      if (textInkAt(doc, el, p, w, view, a, { time })) return null;
      continue;
    }
    if (shapeLinkTarget(el)) {
      const chip = linkChipItem(doc, el, view, time), c = chip?.linkChip;
      if (c && Math.hypot(p.x - c.x, p.y - c.y) <= c.r && inClips(chip, p)) return labelOf && labelOf !== el.id ? null : shapeLink(el, chip);
    }
    if (labelOf) return null;
    const r = restPoint(el, w, a);
    if (!r) continue;
    if (isLabel(el)) {
      const host = doc.get(el.containerId);
      if (host && isLinear(host) && labelCoversAt(doc, el, r, view.scale, 0)) labelOf = host.id;
    } else if (hidesAt(el, r)) return null;
  }
  return null;
}

/**
 * The element that a person sees and can grab at scene point `w`: geometry's hitTest (the one rule for where an element
 * is, with its fallback to the smallest unfilled shape) applied to what is painted at `time`. An element that is not
 * painted (opacity 0, its own, its layer's or its animation's) is not there and blocks nothing; one that its animation
 * has moved, scaled or turned is where it is painted, not where it rests. With no `time` that is the resting board.
 * @param {import("./doc.js").Doc} doc
 * @param {{ x: number, y: number }} w
 * @param {number} tol
 * @param {number} [time]
 * @returns {any | null}
 */
export function paintedHitTest(doc, w, tol, time) {
  return hitTest(doc, w, tol, {
    anywhere: time != null,
    at: el => {
      const a = time == null ? null : animState(el, time);
      if (elementOpacity(doc, el) <= 0 || (a && a.opacity <= 0)) return null;
      const r = restPoint(el, w, a);
      return r && isMoved(a) ? { ...r, area: Math.abs((a.scale ?? 1) ** 2 * (a.scaleX ?? 1) * (a.scaleY ?? 1)) } : r;
    },
  });
}

/**
 * The plain link of `el`, the shape, line or picture that a person sees at screen point `p` (paintedHitTest), or null.
 * Its strict http(s) URL, and the name of its painted chip (`indicatorKey`): a shape that paints nothing, or too
 * faintly, has no chip and no link.
 * @param {import("./doc.js").Doc} doc
 * @param {any} el
 * @param {{ x: number, y: number }} p
 * @param {{ x: number, y: number, scale: number }} view
 * @param {number} [time]
 * @returns {ShapeLink | null}
 */
export function shapeLinkOf(doc, el, p, view, time) {
  if (!el || !shapeLinkTarget(el)) return null;
  const chip = linkChipItem(doc, el, view, time);
  if (!chip || !inClips(chip, p)) return null;   // a wipe or a clip shape cuts the element at `p`
  return shapeLink(el, chip);
}

// Paint one element into `out`. `P` maps scene → screen. `opts.linkChips`: also the ↗ chip of a linked shape (the editor's).
export function frameClip(frame, P) {
  const b = bbox(frame);
  const cmds = mapCommands(roundedRect(b, radiiOf(frame, b) ?? [0, 0, 0, 0]), !angleOf(frame) ? P : (x, y) => {
    const p = toWorld(frame, { x, y });
    return P(p.x, p.y);
  });
  return { id: frame.id, cmds };
}

/** `clipsOf(el)`: the projected clips of the frames around `el`, when the caller paints many elements and shares them. */
export function paintElement(doc, el, P, view, theme, out, opts = {}, clipsOf = null) {
  const a = opts.time == null ? null : animState(el, opts.time);
  if (a && a.opacity <= 0) return;
  if (a?.clip && (a.clip.w <= 0 || a.clip.h <= 0)) return;
  const layer = doc.layer(el.customData?.layer);
  const opacity = (el.opacity / 100) * ((layer?.opacity ?? 100) / 100) * (a ? a.opacity : 1);
  const progress = a ? a.progress : 1;
  // Animation offsets, non-uniform scale, and rotation apply about the element's center.
  // QNoRot applies scale + translate only (for text/images whose rotation is applied via `angle` in paint.js).
  const sx = a ? (a.scale ?? 1) * (a.scaleX ?? 1) : 1;
  const sy = a ? (a.scale ?? 1) * (a.scaleY ?? 1) : 1;
  const aRot = a?.rotate ?? 0;
  const aScale = Math.max(Math.abs(sx), Math.abs(sy));
  let Q = P, QNoRot = P;
  if (a && (a.dx || a.dy || sx !== 1 || sy !== 1 || aRot)) {
    const b = bbox(el), cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    QNoRot = (x, y) => P(cx + (x - cx) * sx + a.dx, cy + (y - cy) * sy + a.dy);
    if (aRot) {
      const cos = Math.cos(aRot), sin = Math.sin(aRot);
      Q = (x, y) => {
        const lx = (x - cx) * sx, ly = (y - cy) * sy;
        return P(cx + lx * cos - ly * sin + a.dx, cy + lx * sin + ly * cos + a.dy);
      };
    } else {
      Q = QNoRot;
    }
  }
  const glow = a?.glow ?? 0;
  const effects = effectsOf(el);
  const itemBlendMode = effects.blendMode !== "normal" ? effects.blendMode : null;
  let itemClipShape = null;
  if (effects.clipShape !== "none") {
    const shapeTarget = isLabel(el) ? (doc.get(el.containerId) ?? el) : el;
    const shapeBox = isLinear(shapeTarget) ? bounds(shapeTarget, doc) : bbox(shapeTarget);
    const [mx0, my0] = QNoRot(shapeBox.x, shapeBox.y);
    const [mx1, my1] = QNoRot(shapeBox.x + shapeBox.w, shapeBox.y + shapeBox.h);
    const mw = Math.abs(mx1 - mx0), mh = Math.abs(my1 - my0);
    if (!(mw > 0 && mh > 0)) return;
    const elAngle = isLinear(shapeTarget) ? 0 : angleOf(shapeTarget);
    if (isShape(shapeTarget) && elAngle && sx !== sy) {
      // Nonuniform animation scaling on a rotated shape scales after element rotation (`toWorld` -> `Q`).
      // Transform the local clip path in the exact same order (affine invariance preserves Q curves).
      const localCmds = clipPathCommands(effects.clipShape, shapeBox.x, shapeBox.y, shapeBox.w, shapeBox.h, effects.clipRadius);
      if (!localCmds.length) return;
      const mapPt = (px, py) => {
        const w = toWorld(shapeTarget, { x: px, y: py });
        return Q(w.x, w.y);
      };
      const cmds = mapCommands(localCmds, mapPt);
      itemClipShape = { shape: effects.clipShape, x: Math.min(mx0, mx1), y: Math.min(my0, my1), w: mw, h: mh, cmds };
    } else {
      const [mcx, mcy] = QNoRot(shapeBox.x + shapeBox.w / 2, shapeBox.y + shapeBox.h / 2);
      const maskAngle = elAngle + aRot;
      itemClipShape = {
        shape: effects.clipShape,
        x: Math.min(mx0, mx1),
        y: Math.min(my0, my1),
        w: mw,
        h: mh,
        ...(effects.clipRadius != null ? { radius: effects.clipRadius * view.scale * aScale } : {}),
        ...(maskAngle ? { angle: maskAngle, cx: mcx, cy: mcy } : {}),
      };
    }
  }
  let clipRect = null;
  if (a?.clip && !(a.clip.x <= 0 && a.clip.y <= 0 && a.clip.w >= 1 && a.clip.h >= 1)) {
    const clipTarget = isLabel(el) ? (doc.get(el.containerId) ?? el) : el;
    const baseBox = isLinear(clipTarget) ? bounds(clipTarget, doc) : bbox(clipTarget);
    const pad = (isShape(clipTarget) || isLinear(clipTarget)) ? Math.max(2, (clipTarget.strokeWidth ?? 2) * 1.5 + roughnessOf(clipTarget) * 3) : 0;
    const bx = baseBox.x - pad, by = baseBox.y - pad, bw = baseBox.w + pad * 2, bh = baseBox.h + pad * 2;
    const rx0 = bx + a.clip.x * bw, ry0 = by + a.clip.y * bh;
    const rx1 = rx0 + a.clip.w * bw, ry1 = ry0 + a.clip.h * bh;
    const [sx0, sy0] = QNoRot(rx0, ry0);
    const [sx1, sy1] = QNoRot(rx1, ry1);
    const [ccx, ccy] = QNoRot(baseBox.x + baseBox.w / 2, baseBox.y + baseBox.h / 2);
    const clipAngle = (isLinear(clipTarget) ? 0 : angleOf(clipTarget)) + aRot;
    clipRect = {
      x: Math.min(sx0, sx1),
      y: Math.min(sy0, sy1),
      w: Math.abs(sx1 - sx0),
      h: Math.abs(sy1 - sy0),
      ...(clipAngle ? { angle: clipAngle, cx: ccx, cy: ccy } : {}),
    };
  }
  // Zoomed far out the hand-drawn wobble is under a pixel: draw clean (a quarter of the commands).
  const s = view.scale, r = rng(el.seed), rough = s < CLEAN_BELOW ? 0 : roughnessOf(el) * Math.min(1.5, s);
  const stroke = ink(el.strokeColor, theme), fill = ink(el.backgroundColor, theme);
  const width = Math.max(0.5, strokeWidthOf(el) * s), dash = el.strokeStyle === "dashed" ? [8 * s, 6 * s] : el.strokeStyle === "dotted" ? [1.5 * s, 5 * s] : null;
  const startIdx = out.length;
  try {

  if (el.type === "text") {
    // Too small to read in the pane: skip it before wrapping it (and an arrow label's background patch with it).
    if (!opts.allText && el.fontSize * s * aScale < TEXT_MIN) return;
    if (isLabel(el)) {
      const box = doc.get(el.containerId); if (!box) return;
      const ts = nativeTextStyleOf(el);
      const lh = el.lineHeight ?? 1.25;
      const align = el.textAlign === "left" || el.textAlign === "right" ? el.textAlign : "center";
      const verticalAlign = el.verticalAlign === "top" || el.verticalAlign === "bottom" ? el.verticalAlign : "middle";
      const hostBox = bbox(box);
      const text = isShape(box) ? labelLines(el, box, ts).join("\n") : el.text;   // labels wrap to their shape
      let b;
      if (isLinear(box)) {   // a line's label sits halfway along its path (elbows included)
        const m = labelAnchor(doc, box) ?? [0, 0];
        const sz = textSize(text, el.fontSize, lh, el.fontFamily, ts);
        b = { x: m[0] - sz.w / 2, y: m[1] - sz.h / 2, w: sz.w, h: sz.h };
      } else {
        b = labelArea(box);
      }
      const [x0, y0] = QNoRot(b.x, b.y), [x1, y1] = QNoRot(b.x + b.w, b.y + b.h);
      const color = labelInk(box, doc, el, theme);
      if (isLinear(box)) {   // on a line: a patch of background behind the text, like Excalidraw's gap
        const bgW = Math.abs(x1 - x0) + 10, bgH = Math.abs(y1 - y0) + 4;
        const [mx, my] = QNoRot(b.x + b.w / 2, b.y + b.h / 2);
        out.push({ t: "path", id: el.id + ":bg", cmds: [["M", mx - bgW / 2, my - bgH / 2], ["L", mx + bgW / 2, my - bgH / 2], ["L", mx + bgW / 2, my + bgH / 2], ["L", mx - bgW / 2, my + bgH / 2]], fill: theme.bg, opacity });
      }
      const [cx, cy] = isLinear(box) ? QNoRot(b.x + b.w / 2, b.y + b.h / 2) : QNoRot(hostBox.x + hostBox.w / 2, hostBox.y + hostBox.h / 2);
      const scaledSpacing = ts.letterSpacing ? ts.letterSpacing * s * aScale : 0;
      out.push({
        t: "text", id: el.id, font: fontClass(el.fontFamily), angle: (isLinear(box) ? 0 : angleOf(box)) + aRot,
        cx, cy, x: x0, y: y0, text, size: el.fontSize * s * aScale, color,
        align, verticalAlign,
        ...(ts.weight ? { weight: ts.weight } : {}),
        ...(ts.italic ? { italic: true } : {}),
        ...(ts.underline ? { underline: true } : {}),
        ...(ts.strikethrough ? { strikethrough: true } : {}),
        ...(scaledSpacing ? { letterSpacing: scaledSpacing } : {}),
        box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, lineHeight: lh, opacity, reveal: progress,
      });
    } else {
      const { dx, dy, ...layout } = standaloneLayout(el);
      if (layout.letterSpacing) layout.letterSpacing *= s * aScale;
      const [x, y] = QNoRot(el.x + dx, el.y + dy), c = centerOf(el), [cx, cy] = QNoRot(c.x, c.y);
      const color = standaloneTextInk(doc, el, theme);
      const it = { t: "text", id: el.id, font: fontClass(el.fontFamily), angle: angleOf(el) + aRot, cx, cy, x, y, ...layout, size: el.fontSize * s * aScale, color, lineHeight: el.lineHeight ?? 1.25, opacity, reveal: progress };
      // Linked text (`text.link`, strict http(s) only): underline each line, turned with the text, so it reads as clickable.
      const url = color && textLinkTarget(el);
      const underline = url ? linkUnderline(it, el.fontFamily, url) : null;
      if (underline) out.push(underline.halo, it, underline.line);
      else out.push(it);
    }
    return;
  }

  if (el.type === "image") {
    const b = bbox(el), [x0, y0] = QNoRot(b.x, b.y), [x1, y1] = QNoRot(b.x + b.w, b.y + b.h), [cx, cy] = QNoRot(b.x + b.w / 2, b.y + b.h / 2);
    const file = doc.files?.[el.fileId];
    if (file && typeof file.dataURL === "string") {
      const crop = validCrop(el.crop);
      out.push({
        t: "image", id: el.id, fileId: el.fileId, mimeType: file.mimeType,
        x: x0, y: y0, w: x1 - x0, h: y1 - y0,
        angle: angleOf(el) + aRot, cx, cy,
        opacity: opacity * progress,
        ...(crop ? { crop } : {}),
      });
    } else {   // the file hasn't arrived (or was lost): a dashed box where it goes
      const pts = outlinePoints({ ...el, type: "rectangle", roundness: null }).map(p => Q(p[0], p[1]));
      out.push({ t: "path", id: el.id, cmds: pts.map((p, i) => [i ? "L" : "M", ...p]), stroke: theme.dim, width: 1, dash: [6, 4], opacity });
    }
    return;
  }

  if (el.type === "video") {
    const b = bbox(el), [x0, y0] = QNoRot(b.x, b.y), [x1, y1] = QNoRot(b.x + b.w, b.y + b.h), [cx, cy] = QNoRot(b.x + b.w / 2, b.y + b.h / 2);
    const file = doc.files?.[el.fileId];
    const ready = !!(file && (typeof file.dataURL === "string" || typeof file.url === "string" || file.bytes instanceof Uint8Array));
    out.push({
      t: "video",
      id: el.id,
      fileId: el.fileId,
      mimeType: file?.mimeType ?? el.mimeType ?? "video/mp4",
      posterDataUrl: el.posterDataUrl ?? null,
      status: ready ? (el.status ?? "saved") : "pending",
      x: x0, y: y0, w: x1 - x0, h: y1 - y0,
      angle: angleOf(el) + aRot, cx, cy,
      opacity: opacity * progress,
    });
    return;
  }

  if (isShape(el)) {
    const card = el.type === "rectangle" ? parseLinkCardFromElement(el) : null;
    if (card) {
      paintLinkCard(el, card, Q, QNoRot, view, theme, out, { opacity, progress, aRot, aScale, glow, allText: opts.allText });
      return;
    }
    const embed = el.type === "rectangle" ? parseEmbedFromElement(el) : null;
    if (embed) {
      paintEmbedCard(el, embed, Q, QNoRot, view, theme, out, { opacity, progress, aRot, aScale, glow, allText: opts.allText });
      return;
    }
    const outline = cachedOutline(el, opts.stats);
    /** @type {number[][] | null} */
    let projected = null;
    // Projected only when it is drawn: shapes with an exact path (round corners, icons) mostly don't need it.
    const outlinePts = () => projected ??= outline.map(p => Q(p[0], p[1]));
    const frame = el.type === "frame";
    const wire = frame && el.strokeColor === DEFAULT_STROKE && el.strokeWidth === 1 && el.strokeStyle === "solid";
    if (glow > 0 && outlinePts().length >= 2) {
      out.push({ t: "path", id: el.id + ":glow", cmds: outlinePts().map((p, i) => [i ? "L" : "M", ...p]), stroke: theme.accent, width: width + 8 * s * glow, dash: null, opacity: opacity * 0.28 * glow });
    }
    const box = bbox(el), style = el.customData?.style;
    const projectLocal = !angleOf(el) ? Q : (x, y) => {
      const p = toWorld(el, { x, y });
      return Q(p.x, p.y);
    };
    const icon = el.type === "rectangle" && vectorCommands(el.customData?.vectorPath, box);
    const radii = (el.type === "rectangle" || el.type === "frame") && radiiOf(el, box);
    const local = icon || (!rough && radii && roundedRect(box, radii));
    const exact = local && mapCommands(local, projectLocal);
    const rule = icon ? { rule: el.customData.vectorPath.rule === "evenodd" ? "evenodd" : "nonzero" } : {};
    const gradient = linearFill(el);
    if (gradient) {
      const u = Math.cos(gradient.angle), v = Math.sin(gradient.angle);
      const len = Math.abs(u * box.w) + Math.abs(v * box.h);
      const end = t => projectLocal(box.x + (box.w + t * len * u) / 2, box.y + (box.h + t * len * v) / 2);
      Object.assign(gradient, { from: end(-1), to: end(1) });
    }
    const shadows = shadowsOf(el), silhouette = shadows.length ? local || localOutline(el).map((p, j) => [j ? "L" : "M", ...p]) : null;
    for (const shadow of shadows) {
      const count = shadow.blur ? 8 : 1;
      for (let i = count; i > 0; i--) {
        const pad = shadow.spread + shadow.blur * i / count;
        const expand = (x, y) => projectLocal(x + (2 * (x - box.x) / (box.w || 1) - 1) * pad + shadow.x,
          y + (2 * (y - box.y) / (box.h || 1) - 1) * pad + shadow.y);
        const cmds = mapCommands(silhouette, expand);
        out.push({ t: "path", id: el.id + ":shadow", cmds, fill: shadow.color, ...rule, opacity: opacity * shadow.alpha / count });
      }
    }
    if ((gradient || fill) && progress >= 1) {
      const poly = () => outlinePts().slice(0, -1);
      if (gradient || icon || (exact && (!el.fillStyle || el.fillStyle === "solid"))) out.push({ t: "path", id: el.id, cmds: exact || poly().map((p, i) => [i ? "L" : "M", ...p]),
        fill: hexColor(fill) ? fill : gradient?.stops[0].color ?? "#888888", opacity, ...rule, ...(gradient ? { gradient } : {}) });
      else if (!el.fillStyle || el.fillStyle === "solid") out.push({ t: "path", id: el.id, cmds: poly().map((p, i) => [i ? "L" : "M", ...p]), fill, opacity });
      else {   // hachure / cross-hatch / zigzag: lines in the fill color, slightly hand-drawn
        const cmds = [], jj = () => (r() - 0.5) * rough;
        for (const [a, b] of fillLines(el.fillStyle, poly(), width)) cmds.push(["M", a[0] + jj(), a[1] + jj()], ["L", b[0] + jj(), b[1] + jj()]);
        if (cmds.length) out.push({ t: "path", id: el.id, cmds, stroke: fill, width: Math.max(0.5, width / 2), dash: null, opacity });
      }
    }
    if (style?.borders && !icon) {
      const sides = ["top", "right", "bottom", "left"];
      // Split at each side's start, retaining its trailing corner arc.
      const edge = roundedRect(box, radii || [0, 0, 0, 0]);
      const starts = edge.flatMap((c, i) => c[0] === "L" ? [i] : []);
      sides.forEach((side, i) => {
        const border = style.borders[side] ?? style.borders[i];
        if (!hexColor(border?.color) || !Number.isFinite(border.width) || border.width <= 0) return;
        const start = starts[i], [, x, y] = edge[start - 1];
        const cmds = mapCommands([["M", x, y], ...edge.slice(start, starts[i + 1] ?? -1)], projectLocal);
        out.push({ t: "path", id: el.id, cmds, stroke: border.color, width: Math.min(1e6, border.width) * s, opacity });
      });
    } else if (wire) {
      if (!opts.exportTarget) {
        const cmds = [];
        if (rough && radii) sketch(cmds, outlinePts(), r, rough, true);
        else cmds.push(...(exact || outlinePts().map((p, i) => [i ? "L" : "M", ...p])));
        out.push({ t: "path", id: el.id, cmds, stroke: theme.dim, width: 1, dash: null, opacity });
      }
    } else if (stroke && exact && progress >= 1) out.push({ t: "path", id: el.id, cmds: exact, stroke, width, dash, opacity });
    else if (stroke) { const cmds = []; sketch(cmds, trim(outlinePts(), progress), r, rough, progress >= 1); if (cmds.length) out.push({ t: "path", id: el.id, cmds, stroke, width, dash, opacity }); }
    if (frame && !opts.exportTarget) {
      const [x, y] = projectLocal(box.x, box.y);
      out.push({ t: "text", id: el.id + ":name", x, y: y - 18 * Math.min(1, s), text: el.name || "Frame", size: 12 * Math.min(1, s) + 2, color: theme.dim, align: "left", lineHeight: 1.2, opacity });
    }
    const shapeMeta = metaOf(el);
    if (shapeMeta && progress >= 1) {
      paintMetaBadge(el, shapeMeta, Q, QNoRot, view, theme, out, { opacity, progress, aRot, aScale, allText: opts.allText });
    }
    return;
  }

  if (isLinear(el) && stroke) {
    if (progress <= 0) return;
    const rawPts = cachedLinear(doc, el, opts.stats);
    let pts = rawPts.map(p => Q(p[0], p[1]));
    pts = trim(pts, progress);
    const cmds = [];
    if (glow > 0 && pts.length >= 2) {
      out.push({ t: "path", id: el.id + ":glow", cmds: pts.map((p, i) => [i ? "L" : "M", ...p]), stroke: theme.accent, width: width + 8 * s * glow, dash: null, opacity: opacity * 0.28 * glow });
    }
    if (el.type === "freedraw") {
      const baseW = Math.max(1, width * 1.1);
      const pressures = validPressures(el, rawPts.length);
      if (pressures && pts.length >= 2) {
        emitVariableFreedraw(out, el, pts, pressures, baseW, stroke, opacity);
        return;
      }
      if (pts.length === 1) pts = [pts[0], [pts[0][0] + 0.5, pts[0][1] + 0.5]];
      smooth(cmds, pts);
      out.push({ t: "path", id: el.id, cmds, stroke, width: baseW, dash: null, opacity });
      return;
    }
    if (pts.length < 2) return;
    sketchLine(cmds, pts, r, rough, !!el.roundness && !el.elbowed);
    out.push({ t: "path", id: el.id, cmds, stroke, width, dash, opacity });
    if (progress >= 1) {
      const strokes = [], fills = [];
      // Heads grow with the stroke (as in Excalidraw) and never take more than a third of a short line.
      const size = Math.min((12 + 3 * strokeWidthOf(el)) * s, pathLength(pts) / 3);
      for (const [type, line] of [[el.endArrowhead, pts], [el.startArrowhead, [...pts].reverse()]]) {
        if (!type || size < 1) continue;
        const to = line[line.length - 1], h = arrowheadCmds(type, pointBack(line, size), to, size); strokes.push(...h.strokes); fills.push(...h.fills);
      }
      if (fills.length) out.push({ t: "path", id: el.id, cmds: fills, fill: stroke, opacity });
      if (strokes.length) out.push({ t: "path", id: el.id, cmds: strokes, stroke, width, dash: null, opacity });
    }
  }
  } finally {
    // A linked shape that painted something, and not too faintly to be seen, gets its chip on top of it.
    const chipUrl = opts.linkChips && out.length > startIdx && opacity >= LINK_MIN_ALPHA ? shapeLinkTarget(el) : null;
    if (chipUrl) paintLinkChip(doc, el, chipUrl, Q, s, out, opts.stats);
    const frameClips = (el.frameId || isLabel(el)) && (clipsOf ? clipsOf(el) : clippingAncestors(doc, el).map(f => frameClip(f, P)));
    if (frameClips?.length || clipRect || itemBlendMode || itemClipShape || chipUrl) {
      for (let i = startIdx; i < out.length; i++) {
        if (frameClips?.length) out[i].frameClips = frameClips;
        if (clipRect) out[i].clip = clipRect;
        if (itemBlendMode && !out[i].linkChip && !(el.type === "text" && out[i].t === "path" && out[i].id.startsWith(el.id + ":link"))) out[i].blendMode = itemBlendMode;
        if (itemClipShape) out[i].clipShape = itemClipShape;
        if (out[i].indicatorKey === "" && out[i].linkChip) out[i].indicatorKey = linkChipKey(out[i]);
      }
    }
  }
}

// The whole board. `opts.time` (ms) plays the timeline; omit it for the editing view.
export function paintScene(doc, view, theme, opts = {}) {
  const out = [], P = project(view), seen = clipTest(doc, view, opts);
  let candidates;
  if (opts.clip && opts.time === undefined) {
    const s = view.scale, x0 = -view.x, y0 = -view.y, x1 = x0 + opts.clip.w / s, y1 = y0 + opts.clip.h / s, m = 40 / s;
    candidates = spatialIndex(doc).queryRect(x0 - m, y0 - m, x1 + m, y1 + m);
  } else {
    candidates = doc.visible();
  }
  if (opts.stats) opts.stats.visited = (opts.stats.visited ?? 0) + candidates.length;
  const clipsOf = clipResolver(doc, f => {
    if (opts.stats) opts.stats.frameClips = (opts.stats.frameClips ?? 0) + 1;
    return frameClip(f, P);
  });
  for (const el of candidates) if (!seen || seen(el)) paintElement(doc, el, P, view, theme, out, opts, clipsOf);
  return opts.allText ? out : out.filter(it => it.t !== "text" || !(it.size < TEXT_MIN));
}

// Paths grouped into as few drawing calls as possible (each group is one path of one style).
// The display list is in paint order; a path may join an earlier group of its style only if
// nothing drawn after that group overlaps it, so what shows on top never changes. `keyOf(it)`
// names a style; `bboxOf(it)` its screen box. Text and images end no group (text draws above
// every path anyway; an image is its own layer). Returns { layers: [{ key, items, img? }], texts }.
function isIsolatedPath(it) {
  if (it.blendMode && it.blendMode !== "normal") return true;
  if (it.frameClips || it.clip || it.gradient || it.rule) return true;
  if (it.clipShape) {
    if (typeof it.clipShape === "string") return it.clipShape !== "none";
    if (typeof it.clipShape === "object" && it.clipShape.shape && it.clipShape.shape !== "none") return true;
  }
  return false;
}

export function planBatches(items, keyOf, { lookback = 48 } = {}) {
  const layers = [], texts = [];
  for (const it of items) {
    if (it.t === "text") { texts.push(it); continue; }
    if (it.t === "image" || it.t === "video") { const b = imgBox(it); layers.push({ img: it, items: [], box: b, boxes: [b] }); continue; }
    if (it.t !== "path") continue;
    const key = keyOf(it), box = cmdsBox(it.cmds, (it.width ?? 0) / 2 + 1);
    if (isIsolatedPath(it)) {
      layers.push({ key, items: [it], box, boxes: [box], isolated: true });
      continue;
    }
    let into = null;
    for (let i = layers.length - 1, n = 0; i >= 0 && n < lookback; i--, n++) {
      const l = layers[i];
      if (!l.img && !l.isolated && l.key === key) { into = l; break; }
      // Something above the candidates covers this spot: its union box first (cheap), then its pieces.
      if (overlaps(l.box, box) && l.boxes.some(b => overlaps(b, box))) break;
    }
    if (!into) { into = { key, items: [], box: null, boxes: [] }; layers.push(into); }
    into.items.push(it);
    into.boxes.push(box);
    into.box = union(into.box, box);
  }
  return { layers, texts };
}
const imgBox = it => ({ x0: Math.min(it.x, it.x + it.w), y0: Math.min(it.y, it.y + it.h), x1: Math.max(it.x, it.x + it.w), y1: Math.max(it.y, it.y + it.h) });
function cmdsBox(cmds, pad) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const c of cmds) for (let i = 1; i + 1 < c.length; i += 2) {
    const x = c[i], y = c[i + 1];
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad };   // a stroke's width spills past its points
}
const overlaps = (a, b) => !!a && a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const union = (a, b) => (a ? { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) } : b);

// Helpers for overlays (selection, handles, cursors, snap indicators).
export function rectCmds(x, y, w, h) { return [["M", x, y], ["L", x + w, y], ["L", x + w, y + h], ["L", x, y + h], ["L", x, y]]; }

function isDarkTheme(theme) {
  const bg = theme?.bg;
  if (typeof bg !== "string" || !/^#[0-9a-f]{6}/i.test(bg)) return false;
  const r = parseInt(bg.slice(1, 3), 16) / 255;
  const g = parseInt(bg.slice(3, 5), 16) / 255;
  const b = parseInt(bg.slice(5, 7), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.5;
}

function fitCardText(str, maxW, fontSize, fontFamily = FONT_FAMILY.sans) {
  const s = String(str ?? "");
  if (!s || maxW <= 0) return "";
  if (textWidth(s, fontSize, fontFamily) <= maxW) return s;
  let lo = 0, hi = s.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (textWidth(s.slice(0, mid) + "…", fontSize, fontFamily) <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? s.slice(0, lo).trimEnd() + "…" : "…";
}

function cardMapPts(el, pts, Q) {
  const hasAngle = !!angleOf(el);
  return pts.map(([x, y]) => {
    const w = hasAngle ? toWorld(el, { x, y }) : { x, y };
    return Q(w.x, w.y);
  });
}

function cardPolyCmds(el, pts, Q, closed = false) {
  const mapped = cardMapPts(el, pts, Q);
  if (!mapped.length) return [];
  const cmds = mapped.map((p, i) => [i ? "L" : "M", p[0], p[1]]);
  if (closed && mapped.length > 2) cmds.push(["L", mapped[0][0], mapped[0][1]]);
  return cmds;
}

function cardRoundRectPts(x, y, w, h, r, steps = 4) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  const pts = roundPolygon([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], rr, steps);
  return pts.slice(0, -1);
}

function cardCirclePts(cx, cy, r, steps = 14) {
  const pts = [];
  for (let i = 0; i < steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    pts.push([cx + Math.cos(t) * r, cy + Math.sin(t) * r]);
  }
  return pts;
}

/** Shared bounds for painting and hit testing a shape’s metadata badge. */
function metaBadgeLayout(el, shapeMeta) {
  const b = bbox(el);
  if (b.w < 36 || b.h < 22) return;
  const label = formatMetaBadgeText(shapeMeta);
  if (!label) return;

  const padX = Math.min(6, b.w * 0.08);
  const padY = Math.min(5, b.h * 0.12);
  const pillH = Math.min(18, Math.max(12, b.h * 0.24), b.h - padY * 2);
  if (pillH < 12) return;

  let pillY = b.y + b.h - padY - pillH;
  let maxPillW = b.w - padX * 2;
  if (el.type === "ellipse" || el.type === "diamond") {
    const cy = b.y + b.h / 2;
    const rx = b.w / 2;
    const ry = b.h / 2;
    const targetFrac = el.type === "diamond" ? 0.66 : 0.76;
    pillY = Math.max(b.y + padY, Math.min(b.y + b.h - padY - pillH, b.y + b.h * targetFrac - pillH / 2));
    const dy = Math.max(Math.abs(pillY - cy), Math.abs(pillY + pillH - cy));
    if (dy >= ry) return;
    const halfSpan = el.type === "ellipse"
      ? rx * Math.sqrt(Math.max(0, 1 - (dy / ry) ** 2))
      : rx * Math.max(0, 1 - dy / ry);
    maxPillW = Math.max(0, 2 * halfSpan - padX * 2);
  }
  if (maxPillW < 24) return;

  const fontSize = Math.min(10, Math.max(7.5, pillH * 0.62));
  const rawW = textWidth(label, fontSize, FONT_FAMILY.sans) + 10;
  const pillW = Math.min(maxPillW, Math.max(24, rawW));
  const pillX = (el.type === "rectangle" || el.type === "frame") ? b.x + padX : b.x + (b.w - pillW) / 2;
  if (pillX < b.x || pillX + pillW > b.x + b.w || pillY < b.y || pillY + pillH > b.y + b.h) return;

  return { x: pillX, y: pillY, w: pillW, h: pillH, label, fontSize };
}

function paintMetaBadge(el, shapeMeta, Q, QNoRot, view, theme, out, { opacity, progress, aRot, aScale, allText }) {
  const badge = metaBadgeLayout(el, shapeMeta);
  if (!badge) return;
  const { x: pillX, y: pillY, w: pillW, h: pillH, label, fontSize } = badge;
  const b = bbox(el), s = view.scale;
  const dark = isDarkTheme(theme);
  const pillBg = dark ? "#27272FE6" : "#F4F4F5EB";
  const pillBorder = dark ? "#3F3F46" : "#D4D4D8";
  const pillFg = dark ? "#E4E4E7" : "#3F3F46";

  const pillPts = cardRoundRectPts(pillX, pillY, pillW, pillH, Math.min(5, pillH / 2), 3);
  out.push({ t: "path", id: el.id + ":meta:bg", cmds: cardPolyCmds(el, pillPts, Q), fill: pillBg, opacity });
  out.push({ t: "path", id: el.id + ":meta:border", cmds: cardPolyCmds(el, pillPts, Q, true), stroke: pillBorder, width: Math.max(0.5, 0.75 * s), dash: null, opacity });

  if (allText || fontSize * s * aScale >= TEXT_MIN) {
    const innerW = Math.max(0, pillW - 8);
    let fitted = fitCardText(label, innerW, fontSize, FONT_FAMILY.sans);
    if (shapeMeta.runbookUrl && !fitted.endsWith("↗")) {
      const suffix = " ↗";
      const suffixW = textWidth(suffix, fontSize, FONT_FAMILY.sans);
      if (innerW > suffixW + textWidth("…", fontSize, FONT_FAMILY.sans)) {
        const base = label.slice(0, -suffix.length);
        fitted = fitCardText(base, innerW - suffixW, fontSize, FONT_FAMILY.sans) + suffix;
      } else if (innerW >= textWidth("↗", fontSize, FONT_FAMILY.sans)) {
        fitted = "↗";
      }
    }
    const [cx, cy] = QNoRot(b.x + b.w / 2, b.y + b.h / 2);
    const [px0, py0] = QNoRot(pillX, pillY);
    const [px1, py1] = QNoRot(pillX + pillW, pillY + pillH);
    out.push({
      t: "text",
      id: el.id + ":meta:text",
      font: "sans",
      angle: angleOf(el) + aRot,
      cx,
      cy,
      x: px0,
      y: py0,
      text: fitted,
      size: fontSize * s * aScale,
      color: pillFg,
      align: "center",
      box: { x: px0, y: py0, w: px1 - px0, h: py1 - py0 },
      lineHeight: 1.15,
      opacity,
      reveal: progress,
    });
  }
}

/** Crisp vector provider emblem drawn strictly with pure 2D path primitives. */
function paintProviderEmblem(el, provider, ix, iy, size, fg, Q, s, out, opacity) {
  const sw = Math.max(1, 1.6 * s);
  const pt = (fx, fy) => [ix + size * fx, iy + size * fy];
  if (provider === "github") {
    // Crisp git PR / issue branch glyph: left vertical stem with 2 nodes + right curved branch node
    out.push({ t: "path", id: el.id + ":ic", cmds: cardPolyCmds(el, [pt(0.32, 0.30), pt(0.32, 0.70)], Q), stroke: fg, width: sw, dash: null, opacity });
    out.push({ t: "path", id: el.id + ":ic", cmds: cardPolyCmds(el, [pt(0.32, 0.42), pt(0.56, 0.42), pt(0.68, 0.54), pt(0.68, 0.68)], Q), stroke: fg, width: sw, dash: null, opacity });
    for (const [fx, fy] of [[0.32, 0.28], [0.32, 0.72], [0.68, 0.72]]) {
      const [cx, cy] = pt(fx, fy);
      out.push({ t: "path", id: el.id + ":ic", cmds: cardPolyCmds(el, cardCirclePts(cx, cy, size * 0.10, 10), Q), fill: fg, opacity });
    }
    return;
  }
  if (provider === "linear") {
    // Crisp Linear emblem: outer circle + three diagonal parallel stripes
    const [cx, cy] = pt(0.5, 0.5);
    out.push({ t: "path", id: el.id + ":ic", cmds: cardPolyCmds(el, cardCirclePts(cx, cy, size * 0.34, 16), Q, true), stroke: fg, width: sw, dash: null, opacity });
    out.push({ t: "path", id: el.id + ":ic", cmds: cardPolyCmds(el, [pt(0.24, 0.58), pt(0.42, 0.76)], Q), stroke: fg, width: sw, dash: null, opacity });
    out.push({ t: "path", id: el.id + ":ic", cmds: cardPolyCmds(el, [pt(0.22, 0.40), pt(0.60, 0.78)], Q), stroke: fg, width: sw, dash: null, opacity });
    out.push({ t: "path", id: el.id + ":ic", cmds: cardPolyCmds(el, [pt(0.30, 0.28), pt(0.72, 0.70)], Q), stroke: fg, width: sw, dash: null, opacity });
    return;
  }
  if (provider === "ado") {
    // Crisp Azure DevOps folded ribbon emblem
    out.push({
      t: "path", id: el.id + ":ic",
      cmds: cardPolyCmds(el, [
        pt(0.78, 0.22), pt(0.78, 0.72), pt(0.56, 0.84), pt(0.24, 0.72),
        pt(0.24, 0.42), pt(0.42, 0.26), pt(0.78, 0.22),
      ], Q, true),
      stroke: fg, width: sw, dash: null, opacity,
    });
    out.push({
      t: "path", id: el.id + ":ic",
      cmds: cardPolyCmds(el, [pt(0.24, 0.72), pt(0.56, 0.44), pt(0.78, 0.22)], Q),
      stroke: fg, width: sw, dash: null, opacity,
    });
    return;
  }
  // Jira: crisp layered dual-chevron diamond mark
  out.push({ t: "path", id: el.id + ":ic", cmds: cardPolyCmds(el, [pt(0.50, 0.20), pt(0.78, 0.48), pt(0.64, 0.62), pt(0.50, 0.48), pt(0.36, 0.62), pt(0.22, 0.48)], Q), fill: fg, opacity });
  out.push({ t: "path", id: el.id + ":ic", cmds: cardPolyCmds(el, [pt(0.50, 0.54), pt(0.68, 0.72), pt(0.50, 0.84), pt(0.32, 0.72)], Q), fill: fg, opacity });
}

/** Paint a Jira, Linear, Azure DevOps, or GitHub (issue/PR/discussion/file) rich link card with pure vector display-list items. */
function paintLinkCard(el, card, Q, QNoRot, view, theme, out, { opacity, progress, aRot, aScale, glow, allText }) {
  const b = bbox(el);
  const s = view.scale;
  const dark = isDarkTheme(theme);
  const meta = card.meta;
  const accent = dark ? meta.accentDark : meta.accent;
  const surface = dark ? "#1C1C20" : "#FFFFFF";
  const border = dark ? "#2E2E36" : "#E4E4E7";
  const shadow = dark ? "#00000040" : "#00000014";
  const titleColor = dark ? "#F4F4F5" : "#18181B";
  const subColor = dark ? "#A1A1AA" : "#625F57";
  const urlColor = dark ? "#71717A" : "#868E96";
  const badgeBg = dark ? meta.badgeBgDark : meta.badgeBg;
  const pillBg = dark ? meta.pillBgDark : meta.pillBg;
  const pillFg = dark ? meta.pillFgDark : meta.pillFg;
  const openBg = dark ? "#27272E" : "#F4F4F5";
  const openFg = dark ? "#D4D4D8" : "#52525B";

  const radius = Math.min(10, Math.min(b.w, b.h) * 0.18);
  const cardPts = cardRoundRectPts(b.x, b.y, b.w, b.h, radius, 5);

  if (glow > 0) {
    out.push({ t: "path", id: el.id + ":glow", cmds: cardPolyCmds(el, cardPts, Q, true), stroke: theme.accent, width: Math.max(1, s) + 8 * s * glow, dash: null, opacity: opacity * 0.28 * glow });
  }

  // Subtle drop shadow (omitted on very small resized cards to stay strictly inside card bounds)
  if (progress >= 1 && b.w >= 40 && b.h >= 32) {
    const shPts = cardRoundRectPts(b.x, b.y + 2, b.w, b.h, radius, 4);
    out.push({ t: "path", id: el.id + ":shadow", cmds: cardPolyCmds(el, shPts, Q), fill: shadow, opacity });
  }

  // Card surface
  const body = { t: "path", id: el.id, cmds: cardPolyCmds(el, cardPts, Q), fill: surface, opacity, cardUrl: card.url };
  out.push(body);

  // Left provider accent stripe (inset strictly within card bounds)
  const barInsetX = Math.min(1, b.w * 0.15);
  const barW = Math.min(4, Math.max(0, b.w - barInsetX * 2) * 0.08);
  const barInsetY = Math.min(radius * 0.45, b.h * 0.12);
  const barH = b.h - barInsetY * 2;
  const hasBar = barW >= 1 && barH >= 2 && b.x + barInsetX + barW <= b.x + b.w;
  if (hasBar) {
    const barPts = cardRoundRectPts(b.x + barInsetX, b.y + barInsetY, barW, barH, barW / 2, 3);
    out.push({ t: "path", id: el.id + ":accent", cmds: cardPolyCmds(el, barPts, Q), fill: accent, opacity });
  }

  // Card border
  out.push({ t: "path", id: el.id + ":border", cmds: cardPolyCmds(el, cardPts, Q, true), stroke: border, width: Math.max(0.75, 1 * s), dash: null, opacity });

  // Layout metrics in local scene coords — hide inner details gracefully when card is too small
  const padX = Math.min(14, b.w * 0.06);
  const padY = Math.min(12, b.h * 0.12);
  const contentX = b.x + padX + (hasBar ? barW + 4 : 0);
  const openRect = linkCardOpenBadgeRect(el);
  const contentRight = openRect ? openRect.x - 8 : b.x + b.w - padX;
  const contentW = Math.max(0, contentRight - contentX);

  // External-link (`↗`) action button (top-right, only when it fits cleanly inside card bounds)
  if (openRect) {
    const openPts = cardRoundRectPts(openRect.x, openRect.y, openRect.w, openRect.h, Math.min(6, openRect.w * 0.25), 3);
    out.push({ t: "path", id: el.id + ":openbg", cmds: cardPolyCmds(el, openPts, Q), fill: openBg, opacity });
    const ox = openRect.x, oy = openRect.y, ow = openRect.w, oh = openRect.h;
    const arrowSw = Math.max(1, 1.5 * s);
    const shaft = cardPolyCmds(el, [[ox + ow * 0.32, oy + oh * 0.68], [ox + ow * 0.68, oy + oh * 0.32]], Q);
    const head = cardPolyCmds(el, [[ox + ow * 0.42, oy + oh * 0.32], [ox + ow * 0.68, oy + oh * 0.32], [ox + ow * 0.68, oy + oh * 0.58]], Q);
    body.cardArrow = [...shaft, ...head];
    for (const cmds of [shaft, head]) {
      out.push({ t: "path", id: el.id + ":open", cmds, stroke: openFg, width: arrowSw, dash: null, opacity });
    }
  }

  // Provider icon badge (top-left, clamped to available inner box and hidden when too tiny)
  const availIconH = Math.max(0, b.h - padY * 2);
  const iconSize = Math.min(22, Math.max(10, b.h * 0.21), availIconH, contentW);
  const iconX = contentX;
  const iconY = b.y + padY;
  if (iconSize < 10 || iconX + iconSize > contentRight || iconY + iconSize > b.y + b.h - padY) return;

  const iconPts = cardRoundRectPts(iconX, iconY, iconSize, iconSize, Math.min(6, iconSize * 0.27), 3);
  out.push({ t: "path", id: el.id + ":badge", cmds: cardPolyCmds(el, iconPts, Q), fill: badgeBg, opacity });
  paintProviderEmblem(el, card.provider, iconX, iconY, iconSize, meta.badgeFg, Q, s, out, opacity);

  // Rotation center for text items
  const [cx, cy] = QNoRot(b.x + b.w / 2, b.y + b.h / 2);
  const angle = angleOf(el) + aRot;

  // Header row: monospace key pill + subtitle
  const pillFontSize = Math.min(11, Math.max(8, b.h * 0.105));
  const pillLabel = card.provider === "github" ? `${card.kind} ${card.shortKey}`.trim() : card.shortKey;
  const pillPadX = 6;
  const pillH = Math.min(20, iconSize, Math.max(12, iconSize - 2));
  const pillTextW = textWidth(pillLabel, pillFontSize, FONT_FAMILY.mono);
  const pillX = iconX + iconSize + 8;
  const pillW = Math.min(Math.max(0, contentRight - pillX), pillTextW + pillPadX * 2);
  const pillY = iconY + (iconSize - pillH) / 2;

  if (pillW >= 24 && pillX + pillW <= contentRight && pillY >= b.y && pillY + pillH <= b.y + b.h) {
    const pillPts = cardRoundRectPts(pillX, pillY, pillW, pillH, Math.min(5, pillH / 2), 3);
    out.push({ t: "path", id: el.id + ":pill", cmds: cardPolyCmds(el, pillPts, Q), fill: pillBg, opacity });
    if (allText || pillFontSize * s * aScale >= TEXT_MIN) {
      const [px0, py0] = QNoRot(pillX, pillY), [px1, py1] = QNoRot(pillX + pillW, pillY + pillH);
      out.push({
        t: "text", id: el.id + ":key", font: "mono", angle, cx, cy,
        x: px0, y: py0, text: fitCardText(pillLabel, pillW - 6, pillFontSize, FONT_FAMILY.mono),
        size: pillFontSize * s * aScale, color: pillFg, align: "center",
        box: { x: px0, y: py0, w: px1 - px0, h: py1 - py0 }, lineHeight: 1.15, opacity, reveal: progress,
      });
    }
  }

  // Subtitle (repo / workspace / host) to the right of key pill
  const subFontSize = Math.min(11.5, Math.max(8, b.h * 0.11));
  const subX = pillX + pillW + 7;
  const subMaxW = contentRight - subX;
  const subY = iconY + (iconSize - subFontSize * 1.2) / 2;
  if (subMaxW >= 28 && subY >= b.y && subY + subFontSize * 1.2 <= b.y + b.h && (allText || subFontSize * s * aScale >= TEXT_MIN)) {
    const subText = fitCardText(card.subtitle, subMaxW, subFontSize, FONT_FAMILY.sans);
    const [sx0, sy0] = QNoRot(subX, subY);
    out.push({
      t: "text", id: el.id + ":sub", font: "sans", angle, cx, cy,
      x: sx0, y: sy0, text: subText, size: subFontSize * s * aScale,
      color: subColor, align: "left", lineHeight: 1.2, opacity, reveal: progress,
    });
  }

  // Main title line
  const titleFontSize = Math.min(14.5, Math.max(10, b.h * 0.135));
  const titleY = iconY + iconSize + Math.min(12, b.h * 0.10);
  const fullContentW = Math.max(0, b.x + b.w - padX - contentX);
  if (fullContentW >= 24 && titleY + titleFontSize * 1.25 <= b.y + b.h - padY * 0.5 && (allText || titleFontSize * s * aScale >= TEXT_MIN)) {
    const titleText = fitCardText(card.title, fullContentW, titleFontSize, FONT_FAMILY.sans);
    const [tx0, ty0] = QNoRot(contentX, titleY);
    out.push({
      t: "text", id: el.id + ":title", font: "sans", angle, cx, cy,
      x: tx0, y: ty0, text: titleText, size: titleFontSize * s * aScale,
      color: titleColor, align: "left", lineHeight: 1.25, opacity, reveal: progress,
    });
  }

  // Footer display URL line (when card height has room)
  const urlFontSize = Math.min(10.5, Math.max(8, b.h * 0.095));
  const urlY = titleY + titleFontSize * 1.45;
  if (fullContentW >= 24 && urlY + urlFontSize * 1.2 <= b.y + b.h - padY * 0.5 && (allText || urlFontSize * s * aScale >= TEXT_MIN)) {
    const urlText = fitCardText(card.displayUrl, fullContentW, urlFontSize, FONT_FAMILY.mono);
    const [ux0, uy0] = QNoRot(contentX, urlY);
    out.push({
      t: "text", id: el.id + ":url", font: "mono", angle, cx, cy,
      x: ux0, y: uy0, text: urlText, size: urlFontSize * s * aScale,
      color: urlColor, align: "left", lineHeight: 1.2, opacity, reveal: progress,
    });
  }
}

function formatEmbedTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`
    : `${m}:${String(rem).padStart(2, "0")}`;
}

/** Paint a YouTube / direct video / direct image media poster card using pure vector display-list items. */
function paintEmbedCard(el, embed, Q, QNoRot, view, theme, out, { opacity, progress, aRot, aScale, glow, allText }) {
  const b = bbox(el);
  const s = view.scale;
  const meta = embed.meta;

  const surface = "#121216";
  const stageBg = "#18181F";
  const footerBg = "#0C0C10";
  const border = "#2E2E3A";
  const divider = "#252530";
  const shadow = "#00000038";
  const titleColor = "#F4F4F5";
  const hostColor = "#A1A1AA";

  const radius = Math.min(12, Math.min(b.w, b.h) * 0.14);
  const cardPts = cardRoundRectPts(b.x, b.y, b.w, b.h, radius, 5);

  if (glow > 0) {
    out.push({ t: "path", id: el.id + ":glow", cmds: cardPolyCmds(el, cardPts, Q, true), stroke: theme.accent, width: Math.max(1, s) + 8 * s * glow, dash: null, opacity: opacity * 0.28 * glow });
  }

  // Subtle drop shadow
  if (progress >= 1 && b.w >= 40 && b.h >= 32) {
    const shPts = cardRoundRectPts(b.x, b.y + 3, b.w, b.h, radius, 4);
    out.push({ t: "path", id: el.id + ":shadow", cmds: cardPolyCmds(el, shPts, Q), fill: shadow, opacity });
  }

  // Dark cinema surface
  out.push({ t: "path", id: el.id, cmds: cardPolyCmds(el, cardPts, Q), fill: surface, opacity });

  // Inner stage & footer band geometry
  const hasFooter = b.h >= 88 && b.w >= 80;
  const footerH = hasFooter ? Math.min(48, Math.max(30, b.h * 0.22)) : 0;
  const stageH = Math.max(0, b.h - footerH);

  if (stageH >= 16 && b.w >= 24) {
    const inset = Math.min(2, b.w * 0.02);
    const stagePts = cardRoundRectPts(b.x + inset, b.y + inset, b.w - inset * 2, Math.max(1, stageH - inset), Math.max(2, radius - 2), 4);
    out.push({ t: "path", id: el.id + ":stage", cmds: cardPolyCmds(el, stagePts, Q), fill: stageBg, opacity });
  }

  if (hasFooter) {
    const fy = b.y + stageH;
    const footerPts = [[b.x + 1, fy], [b.x + b.w - 1, fy], [b.x + b.w - 1, b.y + b.h - 1], [b.x + 1, b.y + b.h - 1]];
    out.push({ t: "path", id: el.id + ":footer", cmds: cardPolyCmds(el, footerPts, Q), fill: footerBg, opacity });
    out.push({ t: "path", id: el.id + ":divider", cmds: cardPolyCmds(el, [[b.x + 1, fy], [b.x + b.w - 1, fy]], Q), stroke: divider, width: Math.max(0.75, 1 * s), dash: null, opacity });
  }

  // Card border
  out.push({ t: "path", id: el.id + ":border", cmds: cardPolyCmds(el, cardPts, Q, true), stroke: border, width: Math.max(0.75, 1.2 * s), dash: null, opacity });

  // Rotation center for text items
  const [cx, cy] = QNoRot(b.x + b.w / 2, b.y + b.h / 2);
  const angle = angleOf(el) + aRot;

  // Center play-triangle medallion (inside poster stage)
  const medR = Math.min(28, Math.max(10, Math.min(b.w, stageH) * 0.17));
  if (b.w >= 44 && stageH >= 32 && medR >= 10) {
    const mx = b.x + b.w / 2;
    const my = b.y + stageH / 2;
    const ringPts = cardCirclePts(mx, my, medR, 20);
    out.push({ t: "path", id: el.id + ":medallion", cmds: cardPolyCmds(el, ringPts, Q), fill: withAlpha(meta.accent, 0.92), opacity });
    out.push({ t: "path", id: el.id + ":medallion-ring", cmds: cardPolyCmds(el, ringPts, Q, true), stroke: "#FFFFFF55", width: Math.max(0.75, 1.5 * s), dash: null, opacity });
    // Crisp play triangle centered visually in medallion
    const triPts = [
      [mx - medR * 0.28, my - medR * 0.42],
      [mx + medR * 0.48, my],
      [mx - medR * 0.28, my + medR * 0.42],
    ];
    out.push({ t: "path", id: el.id + ":play", cmds: cardPolyCmds(el, triPts, Q), fill: "#FFFFFF", opacity });
  }

  // Top-left provider badge pill ("YouTube" / "Video" / "Image")
  const padX = Math.min(12, b.w * 0.05);
  const padY = Math.min(10, b.h * 0.06);
  const badgeFontSize = Math.min(11, Math.max(8, b.h * 0.055));
  const badgeLabel = meta.name;
  const badgeH = Math.min(22, Math.max(14, badgeFontSize * 1.75));
  const badgeW = Math.min(Math.max(0, b.w - padX * 2), textWidth(badgeLabel, badgeFontSize, FONT_FAMILY.sans) + 14);
  if (badgeW >= 32 && b.y + padY + badgeH <= b.y + stageH - 4) {
    const bx = b.x + padX;
    const by = b.y + padY;
    const badgePts = cardRoundRectPts(bx, by, badgeW, badgeH, Math.min(6, badgeH / 2), 4);
    out.push({ t: "path", id: el.id + ":badge", cmds: cardPolyCmds(el, badgePts, Q), fill: meta.badgeBg, opacity });
    if (allText || badgeFontSize * s * aScale >= TEXT_MIN) {
      const [px0, py0] = QNoRot(bx, by), [px1, py1] = QNoRot(bx + badgeW, by + badgeH);
      out.push({
        t: "text", id: el.id + ":provider", font: "sans", angle, cx, cy,
        x: px0, y: py0, text: fitCardText(badgeLabel, badgeW - 8, badgeFontSize, FONT_FAMILY.sans),
        size: badgeFontSize * s * aScale, color: meta.badgeFg, align: "center",
        box: { x: px0, y: py0, w: px1 - px0, h: py1 - py0 }, lineHeight: 1.15, opacity, reveal: progress,
      });
    }
  }

  // Footer: title + host
  if (hasFooter) {
    const contentX = b.x + padX;
    const contentW = Math.max(0, b.w - padX * 2);
    const titleSize = Math.min(12.5, Math.max(9, footerH * 0.28));
    const hostSize = Math.min(10.5, Math.max(8, footerH * 0.23));
    const titleY = b.y + stageH + Math.max(4, footerH * 0.14);
    if (contentW >= 24 && (allText || titleSize * s * aScale >= TEXT_MIN)) {
      const [tx0, ty0] = QNoRot(contentX, titleY);
      out.push({
        t: "text", id: el.id + ":title", font: "sans", angle, cx, cy,
        x: tx0, y: ty0, text: fitCardText(embed.title, contentW, titleSize, FONT_FAMILY.sans),
        size: titleSize * s * aScale, color: titleColor, align: "left", lineHeight: 1.2, opacity, reveal: progress,
      });
    }
    const hostY = titleY + titleSize * 1.32;
    const hostLabel = embed.startSec ? `${embed.host} · ${formatEmbedTime(embed.startSec)}` : embed.host;
    if (contentW >= 24 && hostY + hostSize * 1.1 <= b.y + b.h - 2 && (allText || hostSize * s * aScale >= TEXT_MIN)) {
      const [hx0, hy0] = QNoRot(contentX, hostY);
      out.push({
        t: "text", id: el.id + ":host", font: "mono", angle, cx, cy,
        x: hx0, y: hy0, text: fitCardText(hostLabel, contentW, hostSize, FONT_FAMILY.mono),
        size: hostSize * s * aScale, color: hostColor, align: "left", lineHeight: 1.15, opacity, reveal: progress,
      });
    }
  }
}

/** Closed screen-space bounding-box path commands for `el` padded outward by `padWorld` (respecting rotation). */
export function outlineBoxCmds(doc, el, view, padWorld) {
  const P = project(view);
  let pts;
  if (angleOf(el)) {
    const b = bbox(el);
    pts = [
      [b.x - padWorld, b.y - padWorld],
      [b.x + b.w + padWorld, b.y - padWorld],
      [b.x + b.w + padWorld, b.y + b.h + padWorld],
      [b.x - padWorld, b.y + b.h + padWorld],
    ].map(([x, y]) => {
      const w = toWorld(el, { x, y });
      return P(w.x, w.y);
    });
  } else {
    const b = bounds(el, doc);
    pts = [
      [b.x - padWorld, b.y - padWorld],
      [b.x + b.w + padWorld, b.y - padWorld],
      [b.x + b.w + padWorld, b.y + b.h + padWorld],
      [b.x - padWorld, b.y + b.h + padWorld],
    ].map(([x, y]) => P(x, y));
  }
  return [...pts.map((p, i) => [i ? "L" : "M", p[0], p[1]]), ["L", pts[0][0], pts[0][1]]];
}

/** World-space outward clearance for hover highlights: keeps a crisp gap outside stroke width & hand-drawn roughness. */
export function hoverPadWorld(el, scale) {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const strokeHalf = (isShape(el) || isLinear(el)) && el.type !== "frame" ? Math.max(0, el.strokeWidth ?? 0) / 2 : 0;
  const roughPx = isShape(el) && el.type !== "frame" && s >= CLEAN_BELOW ? Math.min(4, roughnessOf(el) * 1.5) : 0;
  return (5 + roughPx) / s + strokeHalf;
}

/** Paint a crisp, theme-aware outward hover highlight around any selectable element (respecting rotation). */
export function paintHoverHighlight(doc, el, view, theme, out) {
  if (!el) return;
  const cmds = outlineBoxCmds(doc, el, view, hoverPadWorld(el, view.scale));
  const acc = theme.accent;
  const dark = isDarkTheme(theme);
  out.push({ t: "path", id: "hover:halo", cmds, stroke: withAlpha(acc, dark ? 0.32 : 0.22), width: 4, dash: null });
  out.push({ t: "path", id: "hover:outline", cmds, stroke: withAlpha(acc, dark ? 0.95 : 0.88), width: 1.75, dash: null });
}

// Visual port / anchor snap indicators for line/arrow hover & endpoint drag preview.
export function paintSnapIndicator(doc, snap, view, theme, out) {
  if (!snap?.targetId) return;
  const shape = doc.get(snap.targetId);
  if (!shape) return;
  const P = project(view), acc = theme.accent;
  const circle = (x, y, r, steps = 20) => {
    const c = [];
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * Math.PI * 2;
      c.push([i ? "L" : "M", x + Math.cos(t) * r, y + Math.sin(t) * r]);
    }
    return c;
  };
  const outline = (shape.type === "image" || shape.type === "video"
    ? outlinePoints({ ...shape, type: "rectangle", roundness: null })
    : outlinePoints(shape)).map(([x, y]) => P(x, y));
  out.push({ t: "path", id: "snap:outline", cmds: outline.map((p, i) => [i ? "L" : "M", ...p]), stroke: withAlpha(acc, 0.85), width: 2, dash: null });
  const ports = portsOf(shape);
  let activePoint = null;
  for (const port of ports) {
    if (snap.side != null && snap.side === port.side) {
      activePoint = port.at;
      continue;
    }
    const [px, py] = P(port.at[0], port.at[1]);
    const ring = circle(px, py, 4);
    out.push({ t: "path", id: `snap:port:${port.side}`, cmds: ring.slice(0, 20), fill: theme.bg });
    out.push({ t: "path", id: `snap:port:${port.side}`, cmds: ring, stroke: withAlpha(acc, 0.75), width: 1.5, dash: null });
  }
  if (!activePoint && snap.at) activePoint = snap.at;
  if (!activePoint && snap.lineId != null && snap.endIndex != null) {
    const line = doc.get(snap.lineId);
    if (line) {
      const pts = resolvedPoints(doc, line);
      if (pts.length) activePoint = snap.endIndex < 0 ? pts[pts.length - 1] : pts[snap.endIndex];
    }
  }
  if (activePoint) {
    const [ax, ay] = P(activePoint[0], activePoint[1]);
    const halo = circle(ax, ay, 8.5);
    out.push({ t: "path", id: "snap:halo", cmds: halo.slice(0, 20), fill: withAlpha(acc, 0.22) });
    const core = circle(ax, ay, 5.5);
    out.push({ t: "path", id: "snap:active", cmds: core.slice(0, 20), fill: acc });
    out.push({ t: "path", id: "snap:active", cmds: core, stroke: theme.bg, width: 1.5, dash: null });
  }
}

// `opts.clip` ({ w, h }, screen px): leave out what can't reach the screen. Generous on purpose:
// a rotated shape's corners pass its box (half its size each way), a label rides its container, and
// the index has already left out the lines whose route is off screen. Never while the timeline
// plays (animations move things). Null: draw everything.
function clipTest(doc, view, opts) {
  const c = opts.clip;
  if (!c || opts.time !== undefined) return null;
  const s = view.scale, x0 = -view.x, y0 = -view.y, x1 = x0 + c.w / s, y1 = y0 + c.h / s, m = 40 / s;
  return el => {
    let host = el;
    if (el.type === "text" && el.containerId) { host = doc.get(el.containerId); if (!host) return true; }
    // Lines and arrows (routes, labels along them), frames (their names run past them) and images
    // are few and cheap: always drawn.
    if (isLinear(host) || host.type === "frame" || host.type === "image" || host.type === "video") return true;
    // Half the shape's size each way: room for a rotated corner or a label taller than its shape.
    const b = bbox(host), r = Math.max(b.w, b.h) / 2 + m + styleExtent(host);
    return b.x - r < x1 && b.x + b.w + r > x0 && b.y - r < y1 && b.y + b.h + r > y0;
  };
}
