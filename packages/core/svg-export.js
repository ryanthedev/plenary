// @ts-check
// Pure SVG & print-HTML export for Plenary boards. Zero DOM, Node, or network dependencies:
// consumes core display lists / Doc and produces sanitized SVG markup or script-free print HTML.

import { exportScene, paintedBox, boardTheme, LIGHT, DARK } from "./export.js";
import { paintElement, project } from "./render.js";
import { ancestorFrames } from "./frame-tree.js";
import { bounds } from "./geometry.js";
import { toSvgBlendMode, clipPathCommands } from "./effects.js";

/** Default font stacks per font class (`hand`, `mono`, `sans`). */
export const FACES = {
  hand: "Excalifont, Virgil, 'Chalkboard SE', 'Comic Sans MS', cursive",
  mono: "'Cascadia Code', Menlo, Consolas, monospace",
  sans: "Helvetica, Arial, sans-serif",
};

const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const num = (v, d = 0) => (Number.isFinite(+v) ? +v : d);
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const DATA_URL = /^data:image\/(?:png|jpeg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;

function findFrame(doc, frameId) {
  if (!doc || typeof frameId !== "string" || !frameId) return null;
  const direct = typeof doc.get === "function" ? doc.get(frameId) : null;
  if (direct && !direct.isDeleted && direct.type === "frame") return direct;
  const list = typeof doc.visible === "function" ? doc.visible() : (Array.isArray(doc.elements) ? doc.elements : []);
  return list.find(el => el && !el.isDeleted && el.type === "frame" && el.id === frameId) ?? null;
}

function frameRect(frame) {
  const x = Math.min(num(frame.x), num(frame.x) + num(frame.width));
  const y = Math.min(num(frame.y), num(frame.y) + num(frame.height));
  const w = Math.abs(num(frame.width));
  const h = Math.abs(num(frame.height));
  return { x, y, w, h };
}

function boxesIntersect(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/**
 * Compute tight export bounds for either the whole board or a single frame (`{ frameId }`).
 * Returns `null` when `frameId` is specified but no matching live frame exists.
 * @param {any} doc
 * @param {{ frameId?: string, theme?: any }} [opts]
 */
export function exportBounds(doc, { frameId, theme = LIGHT } = {}) {
  if (frameId != null) {
    const frame = findFrame(doc, frameId);
    if (!frame) return null;
    const r = frameRect(frame);
    return { ...r, frameId: frame.id, name: frame.name || "Frame" };
  }
  const box = paintedBox(doc, theme) ?? { x: 0, y: 0, w: 0, h: 0 };
  return { x: box.x, y: box.y, w: box.w, h: box.h };
}

/** Collect visible non-frame elements belonging to or overlapping `frame`. */
function elementsInFrame(doc, frame, box) {
  const all = typeof doc.visible === "function" ? doc.visible() : (Array.isArray(doc.elements) ? doc.elements.filter(e => e && !e.isDeleted) : []);
  const includedIds = new Set();
  for (const el of all) {
    if (!el || el.isDeleted) continue;
    if (el.id === frame.id || ancestorFrames(doc, el).some(f => f.id === frame.id)) {
      includedIds.add(el.id);
      continue;
    }
    if (el.type === "frame" || (el.type === "text" && el.containerId)) continue; // resolved in second pass with container
    const eb = bounds(el, doc);
    if (eb && boxesIntersect(eb, box)) includedIds.add(el.id);
  }
  const out = [];
  for (const el of all) {
    if (!el || el.isDeleted) continue;
    if (includedIds.has(el.id) || (el.type === "text" && el.containerId && includedIds.has(el.containerId))) {
      out.push(el);
    }
  }
  return out;
}

// #rrggbbaa → color + opacity, since not every SVG renderer reads 8-digit hex.
function color(c, opacity = 1) {
  if (!HEX.test(c ?? "")) return ["#888888", opacity];
  if (c.length === 9) return [c.slice(0, 7), (parseInt(c.slice(7), 16) / 255) * opacity];
  return [c, opacity];
}
function d(cmds) {
  const f = v => num(v).toFixed(1);
  return cmds.map(c => (c[0] === "Z" ? "Z" : c[0] === "C" ? "C" + [c[3], c[4], c[5], c[6], c[1], c[2]].map(f).join(" ") : c[0] === "Q" ? `Q${f(c[3])} ${f(c[4])} ${f(c[1])} ${f(c[2])}` : `${c[0] === "L" ? "L" : "M"}${f(c[1])} ${f(c[2])}`)).join("");
}

/**
 * Display list → SVG text. `scale`: pixels per unit; the viewBox stays in drawing units.
 *
 * Coordinate contracts:
 * - **Pre-projected items (`clipToViewBox: true`)**: items are already projected into the
 *   `(0, 0, width, height)` export viewport (e.g. from `exportOptions(doc, { frameId })`).
 *   `toSvg` keeps the viewBox at `0 0 width height`, ignores `doc` for viewBox origin/size,
 *   and clips the output to the viewBox.
 * - **World-coordinate items (`clipToViewBox` false/omitted with `{ frameId, doc }`)**: items
 *   are in world coordinates. `toSvg` looks up the frame's world rect via `exportBounds(doc, { frameId })`,
 *   sets the viewBox to that world rect (`x y w h`), and clips to it.
 *
 * @param {any[]} items
 * @param {{ width?: number, height?: number, background?: string, files?: Record<string, any>, scale?: number, faces?: Record<string, string>, frameId?: string, doc?: any, clipToViewBox?: boolean }} [opts]
 */
export function toSvg(items, { width, height, background, files = {}, scale = 1, faces = FACES, frameId, doc, clipToViewBox = false } = {}) {
  let vbX = 0, vbY = 0;
  let cropToFrame = !!clipToViewBox;
  if (!clipToViewBox && frameId != null && doc) {
    const fb = exportBounds(doc, { frameId });
    if (fb) {
      vbX = fb.x;
      vbY = fb.y;
      width = Math.max(1, Math.ceil(fb.w));
      height = Math.max(1, Math.ceil(fb.h));
      cropToFrame = true;
    }
  } else if (frameId != null) {
    cropToFrame = true;
  }
  width = num(width, 800); height = num(height, 600); scale = num(scale, 1) > 0 ? num(scale, 1) : 1;
  const px = v => +(v * scale).toFixed(2), face = k => esc(faces[k] ?? faces.sans);
  const defs = [];
  let clipSeq = 0;
  const addClip = (x, y, w, h, angle = 0, cx = 0, cy = 0) => {
    const id = `pl-clip-${++clipSeq}`;
    const deg = num(angle) * 180 / Math.PI;
    const turn = deg ? ` transform="rotate(${deg.toFixed(2)} ${num(cx).toFixed(1)} ${num(cy).toFixed(1)})"` : "";
    defs.push(`<clipPath id="${id}"><rect x="${num(x).toFixed(1)}" y="${num(y).toFixed(1)}" width="${Math.max(0, num(w)).toFixed(1)}" height="${Math.max(0, num(h)).toFixed(1)}"${turn}/></clipPath>`);
    return id;
  };
  const resolveItemClipShape = it => {
    const cs = it?.clipShape;
    if (!cs) return null;
    if (typeof cs === "string") {
      if (cs === "none") return null;
      const box = it.box ?? it;
      const x = num(box.x), y = num(box.y), w = num(box.w), h = num(box.h);
      return { shape: cs, x, y, w, h, radius: undefined, angle: num(it.angle), cx: num(it.cx, x + w / 2), cy: num(it.cy, y + h / 2) };
    }
    if (typeof cs === "object" && cs.shape && cs.shape !== "none") {
      const x = num(cs.x), y = num(cs.y), w = num(cs.w), h = num(cs.h);
      return {
        shape: cs.shape, x, y, w, h,
        radius: cs.radius,
        cmds: Array.isArray(cs.cmds) && cs.cmds.length ? cs.cmds : null,
        angle: num(cs.angle), cx: num(cs.cx, x + w / 2), cy: num(cs.cy, y + h / 2),
      };
    }
    return null;
  };
  const addShapeClip = cs => {
    const cmds = cs.cmds ?? clipPathCommands(cs.shape, cs.x, cs.y, cs.w, cs.h, cs.radius);
    if (!cmds.length) return null;
    const id = `pl-clip-${++clipSeq}`;
    const deg = num(cs.angle) * 180 / Math.PI;
    const turn = deg ? ` transform="rotate(${deg.toFixed(2)} ${num(cs.cx).toFixed(1)} ${num(cs.cy).toFixed(1)})"` : "";
    defs.push(`<clipPath id="${id}"><path d="${d(cmds).replace(/Z$/, "")}Z"${turn}/></clipPath>`);
    return id;
  };
  const body = [];
  const bgRect = background ? `<rect x="${vbX}" y="${vbY}" width="${width}" height="${height}" fill="${color(background)[0]}"/>` : null;
  for (const it of items) {
    const op = Math.max(0, Math.min(1, num(it.opacity, 1)));
    if (op <= 0) continue;
    let itemClipId = null;
    if (it.clip && typeof it.clip === "object") {
      const cw = num(it.clip.w), ch = num(it.clip.h);
      if (!(cw > 0 && ch > 0)) continue;
      itemClipId = addClip(it.clip.x, it.clip.y, cw, ch, it.clip.angle, it.clip.cx, it.clip.cy);
    }
    let shapeClipId = null;
    const resolvedShape = resolveItemClipShape(it);
    if (resolvedShape) {
      shapeClipId = addShapeClip(resolvedShape);
      if (!shapeClipId) continue;
    }
    const blend = toSvgBlendMode(it.blendMode);
    const seg = [];
    if (it.t === "path") {
      if (!Array.isArray(it.cmds) || !it.cmds.length) continue;
      if (it.fill) {
        let [c, o] = color(it.fill, op);
        const g = it.gradient;
        if (g) {
          const id = "pl-gradient-" + ++clipSeq;
          const stops = g.stops.map(stop => {
            const [ink, alpha] = color(stop.color);
            return `<stop offset="${num(stop.offset)}" stop-color="${ink}" stop-opacity="${alpha}"/>`;
          });
          defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${num(g.from[0])}" y1="${num(g.from[1])}" x2="${num(g.to[0])}" y2="${num(g.to[1])}">${stops.join("")}</linearGradient>`);
          c = `url(#${id})`; o = op;
        }
        const path = d(it.cmds);
        const rule = it.rule ? ` fill-rule="${it.rule === "evenodd" ? "evenodd" : "nonzero"}"` : "";
        seg.push(`<path d="${path}${path.endsWith("Z") ? "" : "Z"}" fill="${c}" fill-opacity="${o.toFixed(3)}"${rule}/>`);
      }
      else { const [c, o] = color(it.stroke, op); seg.push(`<path d="${d(it.cmds)}" fill="none" stroke="${c}" stroke-opacity="${o.toFixed(3)}" stroke-width="${num(it.width, 1)}" stroke-linecap="round" stroke-linejoin="round"${Array.isArray(it.dash) ? ` stroke-dasharray="${it.dash.map(v => num(v)).join(" ")}"` : ""}/>`); }
    } else if (it.t === "image") {
      const url = files?.[it.fileId]?.dataURL;
      if (typeof url !== "string" || !DATA_URL.test(url)) continue;
      const x = num(it.x), y = num(it.y), w = Math.max(0, num(it.w)), h = Math.max(0, num(it.h));
      if (!(w > 0 && h > 0)) continue;
      const deg = num(it.angle) * 180 / Math.PI;
      const turn = deg ? ` transform="rotate(${deg.toFixed(2)} ${num(it.cx).toFixed(1)} ${num(it.cy).toFixed(1)})"` : "";
      if (it.crop && typeof it.crop === "object") {
        const cx0 = Math.max(0, num(it.crop.x, 0)), cy0 = Math.max(0, num(it.crop.y, 0));
        let cw = num(it.crop.width, 0), ch = num(it.crop.height, 0);
        const rawNatW = num(it.crop.naturalWidth, 0) || num(files?.[it.fileId]?.width, 0);
        const rawNatH = num(it.crop.naturalHeight, 0) || num(files?.[it.fileId]?.height, 0);
        const natW = rawNatW > 0 ? rawNatW : (cx0 + cw);
        const natH = rawNatH > 0 ? rawNatH : (cy0 + ch);
        if (cx0 >= natW || cy0 >= natH) continue;
        cw = Math.min(cw, natW - cx0);
        ch = Math.min(ch, natH - cy0);
        if (!(cw > 0 && ch > 0)) continue;
        const scaleX = w / cw, scaleY = h / ch;
        const fullW = natW * scaleX, fullH = natH * scaleY;
        const imgX = x - cx0 * scaleX, imgY = y - cy0 * scaleY;
        const cropClipId = addClip(x, y, w, h);
        seg.push(`<g opacity="${op.toFixed(3)}"${turn}><g clip-path="url(#${cropClipId})"><image href="${url}" x="${imgX.toFixed(1)}" y="${imgY.toFixed(1)}" width="${fullW.toFixed(1)}" height="${fullH.toFixed(1)}" preserveAspectRatio="none"/></g></g>`);
      } else {
        seg.push(`<image href="${url}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" preserveAspectRatio="none" opacity="${op.toFixed(3)}"${turn}/>`);
      }
    } else if (it.t === "video") {
      const x = num(it.x), y = num(it.y), w = Math.max(0, num(it.w)), h = Math.max(0, num(it.h));
      const deg = num(it.angle) * 180 / Math.PI;
      const turn = deg ? ` transform="rotate(${deg.toFixed(2)} ${num(it.cx).toFixed(1)} ${num(it.cy).toFixed(1)})"` : "";
      const cx = x + w / 2, cy = y + h / 2, r = Math.min(24, Math.max(8, Math.min(w, h) * 0.16));
      const p1 = `${(cx - r * 0.32).toFixed(1)},${(cy - r * 0.45).toFixed(1)}`;
      const p2 = `${(cx + r * 0.5).toFixed(1)},${cy.toFixed(1)}`;
      const p3 = `${(cx - r * 0.32).toFixed(1)},${(cy + r * 0.45).toFixed(1)}`;
      seg.push(`<g opacity="${op.toFixed(3)}"${turn}><rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="#18181b" stroke="#52525b" stroke-width="1"/><circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="#ffffff" fill-opacity="0.22"/><polygon points="${p1} ${p2} ${p3}" fill="#ffffff"/></g>`);
    } else if (it.t === "text") {
      let text = String(it.text ?? "");
      if (it.reveal != null && it.reveal < 1) text = text.slice(0, Math.round(text.length * Math.max(0, it.reveal)));
      if (!text) continue;
      const deg = num(it.angle) * 180 / Math.PI;
      if (deg) seg.push(`<g transform="rotate(${deg.toFixed(2)} ${num(it.cx).toFixed(1)} ${num(it.cy).toFixed(1)})">`);
      const size = num(it.size, 16), lines = text.split("\n"), lh = size * num(it.lineHeight, 1.25), [c, o] = color(it.color, op);
      let attrs = `font-family="${face(it.font)}" font-size="${size.toFixed(1)}" fill="${c}" fill-opacity="${o.toFixed(3)}"`;
      if (it.weight) attrs += ` font-weight="${num(it.weight, 400)}"`;
      if (it.italic) attrs += ' font-style="italic"';
      if (it.letterSpacing) attrs += ` letter-spacing="${num(it.letterSpacing)}"`;
      const decs = [];
      if (it.underline) decs.push("underline");
      if (it.strikethrough) decs.push("line-through");
      const decAttr = decs.length ? ` text-decoration="${decs.join(" ")}"` : "";
      if (it.box) {
        const align = it.align === "left" || it.align === "right" ? it.align : "center";
        const vAlign = it.verticalAlign === "top" || it.verticalAlign === "bottom" ? it.verticalAlign : "middle";
        const bx = num(it.box.x), by = num(it.box.y), bw = num(it.box.w), bh = num(it.box.h);
        const ax = align === "left" ? bx : align === "right" ? bx + bw : bx + bw / 2;
        const blockH = lines.length * lh;
        const top = vAlign === "top" ? by : vAlign === "bottom" ? by + bh - blockH : by + (bh - blockH) / 2;
        const anchorAttr = align === "center" ? ' text-anchor="middle"' : align === "right" ? ' text-anchor="end"' : "";
        lines.forEach((l, i) => seg.push(`<text x="${ax.toFixed(1)}" y="${(top + lh * (i + 0.75)).toFixed(1)}" ${attrs}${anchorAttr}${l ? decAttr : ""}>${esc(l)}</text>`));
      } else {
        const align = it.align === "center" || it.align === "right" ? it.align : "left";
        const anchorAttr = align === "center" ? ' text-anchor="middle"' : align === "right" ? ' text-anchor="end"' : "";
        lines.forEach((l, i) => seg.push(`<text x="${num(it.x).toFixed(1)}" y="${(num(it.y) + lh * (i + 0.75)).toFixed(1)}" ${attrs}${anchorAttr}${l ? decAttr : ""}>${esc(l)}</text>`));
      }
      if (deg) seg.push("</g>");
    }
    if (!seg.length) continue;
    if (it.frameClips || shapeClipId || itemClipId || blend) {
      let wrapped = seg.join("");
      if (shapeClipId) wrapped = `<g clip-path="url(#${shapeClipId})">${wrapped}</g>`;
      if (itemClipId) wrapped = `<g clip-path="url(#${itemClipId})">${wrapped}</g>`;
      if (blend) wrapped = `<g style="mix-blend-mode: ${blend}">${wrapped}</g>`;
      for (const clip of (it.frameClips ?? []).slice().reverse()) wrapped = `<g clip-path="url(#${addShapeClip(clip)})">${wrapped}</g>`;
      body.push(wrapped);
    } else {
      body.push(...seg);
    }
  }
  const frameClipId = cropToFrame && body.length ? addClip(vbX, vbY, width, height) : null;
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${px(width)}" height="${px(height)}" viewBox="${vbX} ${vbY} ${width} ${height}">`];
  if (defs.length) out.push(`<defs>${defs.join("")}</defs>`);
  if (bgRect) out.push(bgRect);
  if (frameClipId) {
    out.push(`<g clip-path="url(#${frameClipId})">`);
    out.push(...body);
    out.push("</g>");
  } else {
    out.push(...body);
  }
  out.push("</svg>");
  return out.join("\n");
}

/**
 * What an export paints. `page`: "board" (the board's own page color, ink that reads on it) or "white".
 * `theme`: "light" | "dark" (used for a board with no page color of its own, when page is "board").
 * `frameId`: optional frame element ID to crop tightly to that frame's bounds and contained elements.
 * @param {any} doc
 * @param {{ page?: string, theme?: string, scale?: number, frameId?: string, padding?: number, maxPixels?: number }} [opts]
 */
export function exportOptions(doc, { page = "board", theme = "light", scale = 2, frameId, padding, maxPixels = 8192 } = {}) {
  const own = /^#[0-9a-f]{6}$/i.test(doc.appState?.viewBackgroundColor ?? "");
  const t = page === "white" ? LIGHT : own ? boardTheme(doc.appState) : theme === "dark" ? DARK : LIGHT;
  const background = page === "white" ? "#ffffff" : t.bg;
  if (frameId != null) {
    const frame = findFrame(doc, frameId);
    if (frame) {
      const box = frameRect(frame);
      const pad = Number.isFinite(padding) && padding >= 0 ? padding : 0;
      const view = { x: pad - box.x, y: pad - box.y, scale: 1 };
      const width = Math.max(1, Math.ceil(box.w + pad * 2));
      const height = Math.max(1, Math.ceil(box.h + pad * 2));
      const items = [];
      const P = project(view);
      for (const el of elementsInFrame(doc, frame, box)) {
        paintElement(doc, el, P, view, t, items, { allText: true, exportTarget: el.id === frame.id });
      }
      return {
        items,
        width,
        height,
        scale: Math.min(scale, maxPixels / Math.max(width, height)),
        background,
        files: doc.files,
        clipToViewBox: true,
        frameId: frame.id,
      };
    }
  }
  return exportScene(doc, t, { scale, padding: Number.isFinite(padding) && padding >= 0 ? padding : 32, maxPixels, background });
}

/**
 * The board (or a single frame when `{ frameId }` is set) as an SVG string.
 * @param {any} doc
 * @param {{ page?: string, theme?: string, scale?: number, frameId?: string, padding?: number }} [opts]
 */
export function exportSvg(doc, opts = {}) {
  const s = exportOptions(doc, opts);
  return toSvg(s.items, s);
}

/**
 * Build a self-contained, XSS-safe, script-free print-ready HTML document with `@page` landscape rules
 * and one crisp `<svg>` page per frame (for one-click browser Print / Save as PDF).
 * @param {any} doc
 * @param {{ theme?: string, page?: string, frameIds?: string[] | null, title?: string }} [opts]
 */
export function buildPrintHtml(doc, { theme = "light", page = "board", frameIds = null, title = "Plenary Export" } = {}) {
  const all = typeof doc?.visible === "function" ? doc.visible() : (Array.isArray(doc?.elements) ? doc.elements.filter(e => e && !e.isDeleted) : []);
  const liveFrames = all.filter(el => el && !el.isDeleted && el.type === "frame");

  let selectedFrames;
  if (Array.isArray(frameIds)) {
    const byId = new Map(liveFrames.map(f => [f.id, f]));
    selectedFrames = frameIds.map(id => byId.get(id)).filter(Boolean);
  } else {
    selectedFrames = [...liveFrames].sort((a, b) => (num(a.y) - num(b.y)) || (num(a.x) - num(b.x)));
  }

  const pages = [];
  if (selectedFrames.length > 0) {
    for (const frame of selectedFrames) {
      const svg = exportSvg(doc, { theme, page, scale: 1, frameId: frame.id });
      const label = esc(frame.name || "Frame");
      pages.push(`<section class="print-page" aria-label="${label}">${svg}</section>`);
    }
  } else if (!Array.isArray(frameIds)) {
    const svg = exportSvg(doc, { theme, page, scale: 1 });
    pages.push(`<section class="print-page" aria-label="Board">${svg}</section>`);
  }

  const safeTitle = esc(title || "Plenary Export");
  const bg = page === "white" ? "#ffffff" : (theme === "dark" ? DARK.bg : LIGHT.bg);
  const safeBg = color(bg)[0];

  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; base-uri \'none\'; form-action \'none\';">',
    `<title>${safeTitle}</title>`,
    "<style>",
    "@page { size: landscape; margin: 0; }",
    "* { box-sizing: border-box; }",
    `html, body { margin: 0; padding: 0; background: ${safeBg}; -webkit-print-color-adjust: exact; print-color-adjust: exact; }`,
    ".print-page { width: 100vw; height: 100vh; display: flex; align-items: center; justify-content: center; overflow: hidden; padding: 16px; break-inside: avoid; page-break-inside: avoid; }",
    ".print-page:not(:last-child) { break-after: page; page-break-after: always; }",
    ".print-page svg { max-width: 100%; max-height: 100%; width: auto; height: auto; display: block; }",
    "@media print { .print-page { padding: 0; } }",
    "</style>",
    "</head>",
    "<body>",
    ...pages,
    "</body>",
    "</html>",
  ].join("\n");
}
