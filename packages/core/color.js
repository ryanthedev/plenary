// @ts-check
// Color math for the color picker, free of Herdr so it's tested headless: parsing what a person
// types, hex ↔ RGB ↔ HSV (the picker's hue strip and shade square), and the recent-colors list.
//
// Colors are stored the way Excalidraw stores them: "#rrggbb" in lower case, or "transparent".

export const RECENT_COLORS_MAX = 8;

// What a person typed (or a file held) as a stored color, or null if it isn't one.
// Takes #rgb, #rrggbb, either without the #, any case, and "transparent".
export function normalizeColor(input) {
  const s = String(input ?? "").trim().toLowerCase();
  if (s === "transparent") return s;
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/.exec(s);
  if (!m) return null;
  const h = m[1].length === 3 ? [...m[1]].map(c => c + c).join("") : m[1];
  return "#" + h;
}

export function hexToRgb(hex) {
  const c = normalizeColor(hex);
  if (!c || c === "transparent") return null;
  const n = parseInt(c.slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

const HEX6_RE = /^#[0-9a-f]{6}$/i;

// Parse #rgb, #rgba, #rrggbb, or #rrggbbaa (optional leading #, any case) into { r, g, b, a } with a in [0, 1].
export function hexToRgba(hex) {
  if (typeof hex === "string" && hex.length === 7 && HEX6_RE.test(hex)) {   // what nearly every color is
    const n = parseInt(hex.slice(1), 16);
    return { r: n >> 16, g: (n >> 8) & 255, b: n & 255, a: 1 };
  }
  const s = String(hex ?? "").trim().toLowerCase();
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s);
  if (!m) return null;
  const h = m[1].length <= 4 ? [...m[1]].map(c => c + c).join("") : m[1];
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
    a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
  };
}

// WCAG relative luminance in [0, 1] for an sRGB triple ({ r, g, b } in 0..255).
export function relativeLuminance({ r, g, b }) {
  const lin = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

// Composite a (possibly translucent) hex color over an opaque background hex color,
// multiplying the foreground's alpha by `opacity` (in [0, 1]).
export function blendOver(fgHex, bgHex, opacity = 1) {
  const fg = hexToRgba(fgHex);
  if (!fg) return null;
  const alpha = fg.a * clamp01(opacity);
  if (alpha >= 1) return { r: fg.r, g: fg.g, b: fg.b };
  const bg = hexToRgba(bgHex);
  if (!bg) return { r: fg.r, g: fg.g, b: fg.b };
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

export function rgbToHex({ r, g, b }) {
  const p = v => Math.max(0, Math.min(255, Math.round(Number(v) || 0))).toString(16).padStart(2, "0");
  return `#${p(r)}${p(g)}${p(b)}`;
}

// h in degrees [0, 360), s and v in [0, 1].
export function rgbToHsv({ r, g, b }) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h, s: max ? d / max : 0, v: max };
}

export function hsvToRgb({ h, s, v }) {
  h = (((Number(h) || 0) % 360) + 360) % 360;
  s = clamp01(s); v = clamp01(v);
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}

export const hexToHsv = hex => { const rgb = hexToRgb(hex); return rgb ? rgbToHsv(rgb) : null; };
export const hsvToHex = hsv => rgbToHex(hsvToRgb(hsv));

// Newest first, unique, at most RECENT_COLORS_MAX; anything that isn't a color is ignored.
export function pushRecentColor(list, color, max = RECENT_COLORS_MAX) {
  const c = normalizeColor(color);
  const clean = (Array.isArray(list) ? list : []).map(normalizeColor).filter(Boolean);
  if (!c) return clean.slice(0, max);
  return [c, ...clean.filter(x => x !== c)].slice(0, max);
}

// Black or white, whichever reads better on `hex` (for a check mark or a label on a swatch).
// When `bg` is supplied, blends `hex`'s alpha (and `opacity`) over `bg` first.
export function inkOn(hex, bg = null, opacity = 1) {
  const rgb = bg ? blendOver(hex, bg, opacity) : hexToRgba(hex);
  if (!rgb) return "#000000";
  return relativeLuminance(rgb) > 0.179 ? "#000000" : "#ffffff";
}

function clamp01(v) { v = Number(v); return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0; }

// The picker's grid: `cols` hues around the wheel (one gray column first), each from light to dark
// in `rows` steps. Rows top to bottom: tints (paler), the pure hue, shades (darker).
export function swatchGrid(cols = 12, rows = 5) {
  const steps = Array.from({ length: rows }, (_, i) => (rows === 1 ? 0.5 : i / (rows - 1)));   // 0 light → 1 dark
  const tone = (h, k, gray) => {
    if (gray) return hsvToHex({ h: 0, s: 0, v: 0.95 - k * 0.85 });
    // Light half: from a pale tint to full saturation; dark half: full saturation getting darker.
    return k <= 0.5 ? hsvToHex({ h, s: 0.15 + (k / 0.5) * 0.7, v: 1 }) : hsvToHex({ h, s: 0.85, v: 1 - (k - 0.5) * 1.3 });
  };
  return steps.map(k => [tone(0, k, true), ...Array.from({ length: cols }, (_, c) => tone((c * 360) / cols, k, false))]);
}

// ── what the Properties panel's Stroke and Fill rows and their picker show ────────────────────
// Pure, so the adapter only draws: every color compared through normalizeColor (a board file
// may hold "#ABC" or upper case), every list deduped, `active` marking the current color.

let GRID = null;
const pickerGrid = () => (GRID ??= swatchGrid(12, 5));   // 5 rows × 13, built once
const uniqColors = list => [...new Set((Array.isArray(list) ? list : []).map(normalizeColor).filter(Boolean))];

// A Stroke or Fill row: the fixed swatches, then the person's saved colors not already among
// them, and `custom`: the current color when it is in neither (so the row still shows it).
export function colorRow(fixed, saved, current) {
  const cur = normalizeColor(current), mark = c => ({ color: c, active: c === cur });
  const fx = uniqColors(fixed), own = uniqColors(saved).filter(c => !fx.includes(c));
  const custom = cur && !fx.includes(cur) && !own.includes(cur) ? cur : null;
  return { fixed: fx.map(mark), saved: own.map(mark), custom };
}

// The picker under a row, for kind "stroke" | "fill": the grid, the recent colors (no "none"
// for strokes), every saved color (each removable), whether "save" can add the current color
// (not "none", not already one click away in the row), and whether "none" is current (fill).
export function pickerModel({ kind, fixed, saved, recent, current }) {
  const cur = normalizeColor(current), mark = c => ({ color: c, active: c === cur });
  const own = uniqColors(saved), inRow = new Set([...uniqColors(fixed), ...own]);
  return {
    grid: pickerGrid().map(row => row.map(mark)),
    recent: uniqColors(recent).filter(c => kind === "fill" || c !== "transparent").map(mark),
    saved: own.map(mark),
    canSave: !!cur && cur !== "transparent" && !inRow.has(cur),
    none: kind === "fill" ? { active: cur === "transparent" } : null,
    hex: cur && cur !== "transparent" ? cur : "",
  };
}

// What a person typed in the picker's hex field: { color } or { error } (short, for the panel).
export function parseColorInput(text) {
  const c = normalizeColor(text);
  return c ? { color: c } : { error: `"${String(text ?? "").trim().slice(0, 12)}" isn't a color: try #1971c2` };
}
