// @ts-check
// The board's data: a superset of the .excalidraw file format (version 2).
// Everything herdr-draw adds lives where Excalidraw keeps foreign data, so the
// file still opens there: per element in `customData` ({ layer, z, anim }),
// per board in `appState.herdr` ({ layers, timeline }).
//
// No imports from Herdr, the DOM or Node: this module runs everywhere.

import { textWidth } from "./text.js";

export const DEFAULT_STROKE = "#1e1e1e";
export const BASE_LAYER = "base";
export const MIN_PRESSURE = 0.1;
export const MAX_PRESSURE = 1.0;
export const clampPressure = v => (typeof v === "number" && Number.isFinite(v) ? Math.max(MIN_PRESSURE, Math.min(MAX_PRESSURE, v)) : 0.5);

export const SHAPES = ["rectangle", "ellipse", "diamond", "frame"];
export const LINEAR = ["arrow", "line", "freedraw"];
export const isShape = el => SHAPES.includes(el.type);
// Wire elements may omit or misstate the width. Keep paint, hit and grid extents consistent.
export const strokeWidthOf = el => Number.isFinite(el.strokeWidth) ? Math.max(0, el.strokeWidth) : 1;
// Bound untrusted sketch offsets before either painting or indexing.
export const roughnessOf = el => Number.isFinite(el.roughness) ? Math.min(100, Math.max(0, el.roughness)) : 1;
// sketch's largest control offset is three times roughness. Its zoom factor never exceeds zoom.
export const sketchPad = el => (isShape(el) || el.type === "arrow" || el.type === "line") ? 3 * roughnessOf(el) : 0;
export const isLinear = el => LINEAR.includes(el.type);
export const isLabel = el => el.type === "text" && !!el.containerId;
// Images and videos are media boxes like shapes, but take no label, fill or stroke: their bytes are in the board's `files`.
export const isImage = el => el.type === "image";
export const isVideo = el => el.type === "video";
export const isMedia = el => isImage(el) || isVideo(el);
// A box that keeps `angle` and resizes by its corners: shapes, images and videos.
export const isBoxy = el => isShape(el) || isMedia(el);

let counter = 0;
export function newId() {
  counter = (counter + 1) % 1679616;
  return Date.now().toString(36) + counter.toString(36).padStart(4, "0") + Math.floor(Math.random() * 1296).toString(36);
}
export const randomInt = () => Math.floor(Math.random() * 2 ** 31);
/** The nonce of a derived change (an artboard's poster): the highest there is, so it loses a version tie to any edit. */
export const YIELD_NONCE = 2 ** 31 - 1;

export function emptyScene() {
  return {
    type: "excalidraw", version: 2, source: "herdr-draw", elements: [],
    appState: { viewBackgroundColor: "#ffffff", herdr: { layers: [defaultLayer()], timeline: { duration: 4000 } } },
    files: {},
  };
}

export function defaultLayer(n = 1, id = BASE_LAYER) {
  return { id, name: `Layer ${n}`, visible: true, locked: false, opacity: 100 };
}

export function makeElement(type, fields = {}) {
  const base = {
    id: newId(), type, x: 0, y: 0, width: 0, height: 0, angle: 0,
    strokeColor: DEFAULT_STROKE, backgroundColor: "transparent", fillStyle: "solid",
    strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100,
    groupIds: [], frameId: null, roundness: null, seed: randomInt(), version: 1, versionNonce: randomInt(),
    isDeleted: false, boundElements: null, updated: Date.now(), link: null, locked: false,
    customData: { layer: BASE_LAYER, z: 0 },
  };
  if (type === "arrow" || type === "line") Object.assign(base, { points: [[0, 0]], lastCommittedPoint: null, startBinding: null, endBinding: null, startArrowhead: null, endArrowhead: type === "arrow" ? "arrow" : null });
  if (type === "freedraw") Object.assign(base, { points: [[0, 0]], pressures: [], simulatePressure: true, lastCommittedPoint: null });
  if (type === "text") {
    const bound = !!fields.containerId;
    Object.assign(base, {
      text: "", originalText: "", fontSize: 28, fontFamily: 1,
      textAlign: bound ? "center" : "left",
      verticalAlign: bound ? "middle" : "top",
      containerId: null, lineHeight: 1.25, autoResize: true,
    });
  }
  if (type === "frame") Object.assign(base, { name: null, strokeWidth: 1 });
  if (type === "image") Object.assign(base, { fileId: null, status: "saved", scale: [1, 1], crop: null, strokeColor: "transparent", roughness: 0 });
  if (type === "video") Object.assign(base, { fileId: null, mimeType: "video/mp4", status: "saved", scale: [1, 1], posterDataUrl: null, loop: false, muted: true, autoplay: false, strokeColor: "transparent", roughness: 0 });
  const el = Object.assign(base, fields);
  el.customData = { ...base.customData, ...(fields.customData ?? {}) };
  return el;
}

/** Fast JSON-equivalent deep clone (avoids JSON.stringify + JSON.parse overhead and temporary strings). */
export function clone(v) {
  if (v === null || typeof v !== "object") {
    return typeof v === "number" && !Number.isFinite(v) ? null : v;
  }
  if (Array.isArray(v)) {
    const len = v.length;
    const out = new Array(len);
    for (let i = 0; i < len; i++) {
      const item = v[i];
      if (item === undefined || typeof item === "function" || typeof item === "symbol") out[i] = null;
      else out[i] = clone(item);
    }
    return out;
  }
  if (typeof v.toJSON === "function") return clone(v.toJSON());
  const out = {};
  for (const k in v) {
    if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
    const val = v[k];
    if (val === undefined || typeof val === "function" || typeof val === "symbol") continue;
    if (k === "__proto__") Object.defineProperty(out, k, { value: clone(val), enumerable: true, writable: true, configurable: true });
    else out[k] = clone(val);
  }
  return out;
}

// Every change to an element bumps its version: that is how two copies of a
// board decide which edit wins (Excalidraw's own reconcile rule).
export function touch(el) {
  el.version = (el.version ?? 0) + 1;
  el.versionNonce = randomInt();
  el.updated = Date.now();
  return el;
}

export const layerOf = el => el.customData?.layer ?? BASE_LAYER;
export const zOf = el => el.customData?.z ?? 0;

export function layersOf(appState) {
  const l = appState?.herdr?.layers;
  return Array.isArray(l) && l.length ? l : [defaultLayer()];
}

// Text size estimate: there is no text measuring that works in every adapter.
export function textSize(text, fontSize, lineHeight = 1.25, fontFamily = 2, style = null) {
  const lines = String(text ?? "").split("\n");
  return { w: Math.max(fontSize * 0.5, ...lines.map(l => textWidth(l, fontSize, fontFamily, style))), h: lines.length * fontSize * lineHeight };
}

/** Pure UTF-8 byte length of a string (no TextEncoder dependency). */
export function utf8Bytes(str) {
  let n = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
      const d = str.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) { n += 4; i++; } else n += 3;
    } else n += 3;
  }
  return n;
}
