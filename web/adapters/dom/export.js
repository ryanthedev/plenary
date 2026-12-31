// @ts-check
// Export: the board stream as SVG, PNG, or Excalidraw JSON.
// Pure SVG / print-HTML export lives in packages/core/svg-export.js and is re-exported here;
// PNG painting (Canvas2D) and browser image decoding stay in this DOM adapter.
// Notes, selection, cursors and comments never show: only the board Editor's doc goes in.

import { LIGHT, DARK, exportToExcalidraw } from "../../../packages/core/export.js";
import { toSvg, exportBounds, exportOptions, exportSvg, buildPrintHtml } from "../../../packages/core/svg-export.js";
import { paint, imageCache } from "./paint.js";

const DATA_URL = /^data:image\/(?:png|jpeg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;

export { toSvg, exportBounds, exportOptions, exportSvg, buildPrintHtml };

/**
 * The board as a valid Excalidraw v2 JSON string (`.excalidraw`), with embedded image `files`.
 * @param {any} doc
 * @param {{ page?: string, theme?: string, source?: string }} [opts]
 */
export function exportExcalidraw(doc, { page = "board", theme = "light", source } = {}) {
  const own = /^#[0-9a-f]{6}$/i.test(doc.appState?.viewBackgroundColor ?? "");
  const viewBackgroundColor = page === "white"
    ? "#ffffff"
    : own ? doc.appState.viewBackgroundColor : (theme === "dark" ? DARK.bg : LIGHT.bg);
  return JSON.stringify(exportToExcalidraw(doc, /** @type {any} */ ({ viewBackgroundColor, ...(source ? { source } : {}) })), null, 2);
}

/**
 * The board (or a single frame when `{ frameId }` is set) as PNG pixels: paints into `canvas`
 * (a browser canvas, or anything with width/height/getContext).
 * `loadImage(fileId)` returns a decoded image or null (pictures still loading are skipped).
 * Returns the canvas, sized width·scale × height·scale.
 * @param {any} doc
 * @param {any} canvas
 * @param {{ loadImage?: (fileId: string) => any, page?: string, theme?: string, scale?: number, frameId?: string, padding?: number }} [opts]
 */
export function paintPng(doc, canvas, { loadImage = () => null, ...opts } = {}) {
  const s = exportOptions(doc, opts);
  canvas.width = Math.max(1, Math.round(s.width * s.scale)); canvas.height = Math.max(1, Math.round(s.height * s.scale));
  paint(canvas.getContext("2d"), s.items, { width: s.width, height: s.height, dpr: s.scale, background: s.background, image: loadImage });
  return canvas;
}

/** Decode every picture the board uses, then resolve (so a PNG export doesn't miss any). Browser only. */
export async function loadPictures(files) {
  const map = new Map();
  await Promise.all(Object.values(files ?? {}).map(f => new Promise(res => {
    if (typeof f?.dataURL !== "string" || !DATA_URL.test(f.dataURL)) return res(undefined);
    const img = new Image(); img.onload = () => { map.set(f.id, img); res(undefined); }; img.onerror = () => res(undefined); img.src = f.dataURL;
  })));
  return id => map.get(id) ?? null;
}
export { imageCache };
