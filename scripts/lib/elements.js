// @ts-check
// Board elements as callers write them: validation, normalizing, patching, inverses and op-sized chunks.

import { isSha1, MAX_OP_BYTES, utf8Bytes } from "../../packages/protocol/envelope.js";
import { BASE_LAYER, clone, makeElement, touch } from "../../packages/core/model.js";
import { TEXT_CONTAINERS } from "../../packages/core/excalidraw.js";
import { getEasing, getPreset } from "../../packages/core/anim.js";
import { prototypeLink, safeHttpUrl } from "../../packages/core/link-card.js";
import { normalizeEffects } from "../../packages/core/effects.js";
import { normalizeShapeMeta } from "../../packages/core/metadata.js";
import { PlenaryError } from "./errors.js";
import { assertBoolean, assertFiniteNum, assertId, assertPlainJsonObject, assertString, isPlainObject } from "./validate.js";

/** Maximum UTF-8 JSON byte size of a single outgoing element op (half of MAX_OP_BYTES = 1 MB). */
export const MAX_CHUNK_BYTES = 512 * 1024;
const OP_WRAPPER_BYTES = utf8Bytes('{"elements":[]}');
export const MAX_ANIM_MS = 3_600_000;
const ALLOWED_ELEMENT_TYPES = new Set([
  "rectangle", "ellipse", "diamond", "frame", "arrow", "line", "freedraw", "text", "image", "video",
]);
const BOXY_TYPES = new Set(["rectangle", "ellipse", "diamond", "frame"]);
const MEDIA_TYPES = new Set(["image", "video"]);
const LINEAR_TYPES = new Set(["arrow", "line", "freedraw"]);
const ALLOWED_CUSTOM_DATA_KEYS = new Set([
  "style", "frame", "autoLayout", "layoutChild", "vectorPath", "artboard", "effects", "provenance", "meta",
]);
const VIDEO_MIMES = new Set(["video/mp4", "video/webm", "video/quicktime"]);
const POSTER_DATA_URL_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_POSTER_DATA_URL_CHARS = 65536;
export const BINDING_SIDES = new Set(["top", "right", "bottom", "left"]);

/**
 * Validate an element `link`; `null` clears it. On standalone text it must be a strict `http(s)://` URL and is returned
 * normalized. Shapes, frames and standalone text also accept same-board prototype targets.
 * @param {{ type: string, containerId?: string | null }} el
 * @param {unknown} val
 * @param {string} [name]
 * @returns {string | null}
 */
function assertLink(el, val, name = "link") {
  const raw = assertString(val, name, { allowNull: true });
  if (raw === null || prototypeLink({ ...el, link: raw })) return raw;
  // Preserve stored intranet HTTP links on shapes and labels. Openers still require safeHttpUrl.
  if ((el.type !== "text" || el.containerId) && /^https?:\/\/[^\s]+$/i.test(raw)) return raw;
  const url = safeHttpUrl(raw);
  if (!url) {
    throw new PlenaryError(`${name} must be a strict http:// or https:// URL or a supported same-board target (#frame=<id>, #view=<id>, #back)`, { code: "bad-request" });
  }
  return el.type === "text" && !el.containerId ? url : raw;
}

function assertPoints(val, name = "points") {
  if (!Array.isArray(val) || val.length === 0) {
    throw new PlenaryError(`${name} must be a non-empty array of [x, y] pairs`, { code: "bad-request" });
  }
  return val.map((pt, idx) => {
    if (!Array.isArray(pt) || pt.length !== 2 || typeof pt[0] !== "number" || typeof pt[1] !== "number"
      || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
      throw new PlenaryError(`${name}[${idx}] must be a [finiteNumber, finiteNumber] pair`, { code: "bad-request" });
    }
    return [pt[0], pt[1]];
  });
}

function assertGroupIds(val, name = "groupIds") {
  if (!Array.isArray(val)) {
    throw new PlenaryError(`${name} must be an array of valid ids`, { code: "bad-request" });
  }
  return val.map((item, idx) => assertId(item, `${name}[${idx}]`));
}

/**
 * Validate a single allowlisted `customData` key (`style`, `frame`, `autoLayout`, `layoutChild`,
 * `vectorPath`, `artboard`, `effects`, `provenance`, `meta`).
 */
function validateCustomDataKey(key, val) {
  const plain = assertPlainJsonObject(val, `customData.${key}`);
  if (key === "effects") {
    return { ...normalizeEffects(plain) };
  }
  if (key === "meta") {
    const norm = normalizeShapeMeta(plain);
    if (!norm) {
      throw new PlenaryError("customData.meta must contain valid shape metadata", { code: "bad-request" });
    }
    return norm;
  }
  return plain;
}

function assertVideoMimeType(val, name = "mimeType") {
  if (typeof val !== "string" || !VIDEO_MIMES.has(val)) {
    throw new PlenaryError(`${name} must be one of: ${[...VIDEO_MIMES].join(", ")}`, { code: "bad-request" });
  }
  return val;
}

function assertPosterDataUrl(val, name = "posterDataUrl") {
  if (val === null) return null;
  if (typeof val !== "string" || val.length > MAX_POSTER_DATA_URL_CHARS || !POSTER_DATA_URL_RE.test(val)) {
    throw new PlenaryError(`${name} must be null or a base64 PNG, JPEG, or WebP data URL (<= ${MAX_POSTER_DATA_URL_CHARS} chars)`, { code: "bad-request" });
  }
  return val;
}

export function assertSpot(val, name = "spot") {
  if (!isPlainObject(val)) {
    throw new PlenaryError(`${name} must be an object { x, y } with values from 0 to 1`, { code: "bad-request" });
  }
  const keys = Object.keys(val);
  if (keys.length !== 2 || !Object.prototype.hasOwnProperty.call(val, "x") || !Object.prototype.hasOwnProperty.call(val, "y")) {
    throw new PlenaryError(`${name} must have exactly keys x and y`, { code: "bad-request" });
  }
  const x = assertFiniteNum(val.x, `${name}.x`);
  const y = assertFiniteNum(val.y, `${name}.y`);
  if (x < 0 || x > 1 || y < 0 || y > 1) {
    throw new PlenaryError(`${name}.x and ${name}.y must be between 0 and 1`, { code: "bad-request" });
  }
  return { x, y };
}

function assertRoundness(val, name = "roundness") {
  if (val === null) return null;
  if (val && typeof val === "object" && !Array.isArray(val)
    && typeof val.type === "number" && Number.isFinite(val.type)) {
    return {
      type: val.type,
      ...(val.value !== undefined ? { value: assertFiniteNum(val.value, `${name}.value`) } : {}),
    };
  }
  throw new PlenaryError(`${name} must be null or { type: number }`, { code: "bad-request" });
}

/**
 * Validate an animation spec `{ preset, start, duration, easing?, loop? }`.
 * When `allowNull` is true, `null` is returned as-is (used to clear an animation).
 */
export function validateAnim(val, { allowNull = false } = {}) {
  if (allowNull && val === null) return null;
  if (!val || typeof val !== "object" || Array.isArray(val)) {
    throw new PlenaryError(
      allowNull ? "anim must be an object { preset, start, duration, easing?, loop? } or null" : "anim must be an object { preset, start, duration, easing?, loop? }",
      { code: "bad-request" },
    );
  }
  if (typeof val.preset !== "string" || !getPreset(val.preset)) {
    throw new PlenaryError(`invalid anim.preset: ${String(val.preset)}`, { code: "bad-request" });
  }
  const presetMeta = getPreset(val.preset);
  const start = val.start !== undefined ? assertFiniteNum(val.start, "anim.start") : 0;
  if (start < 0 || start > MAX_ANIM_MS) {
    throw new PlenaryError(`anim.start must be in [0, ${MAX_ANIM_MS}]`, { code: "bad-request" });
  }
  const duration = val.duration !== undefined ? assertFiniteNum(val.duration, "anim.duration") : (presetMeta?.duration ?? 600);
  if (duration <= 0 || duration > MAX_ANIM_MS) {
    throw new PlenaryError(`anim.duration must be in (0, ${MAX_ANIM_MS}]`, { code: "bad-request" });
  }
  /** @type {{ preset: string, start: number, duration: number, easing?: string, loop?: boolean }} */
  const out = { preset: val.preset, start, duration };
  if (val.easing !== undefined) {
    if (typeof val.easing !== "string" || !getEasing(val.easing)) {
      throw new PlenaryError(`invalid anim.easing: ${String(val.easing)}`, { code: "bad-request" });
    }
    out.easing = val.easing;
  }
  if (val.loop !== undefined) {
    out.loop = assertBoolean(val.loop, "anim.loop");
  }
  return out;
}

/** Validate an arrow/line endpoint binding `{ elementId, focus?, gap?, fixedPoint?: [fx, fy], side? }` or `null`. */
export function validateBinding(val, name = "binding") {
  if (val === null) return null;
  if (!val || typeof val !== "object" || Array.isArray(val)) {
    throw new PlenaryError(`${name} must be null or an object { elementId, focus?, gap?, fixedPoint? }`, { code: "bad-request" });
  }
  const elementId = assertId(val.elementId, `${name}.elementId`);
  const focus = val.focus !== undefined ? assertFiniteNum(val.focus, `${name}.focus`) : 0;
  if (focus < -100 || focus > 100) {
    throw new PlenaryError(`${name}.focus must be in [-100, 100]`, { code: "bad-request" });
  }
  const gap = val.gap !== undefined ? assertFiniteNum(val.gap, `${name}.gap`) : 6;
  if (gap < 0 || gap > 1000) {
    throw new PlenaryError(`${name}.gap must be in [0, 1000]`, { code: "bad-request" });
  }
  /** @type {{ elementId: string, focus: number, gap: number, fixedPoint?: [number, number] | null, side?: string }} */
  const out = { elementId, focus, gap };
  if (val.fixedPoint !== undefined) {
    if (val.fixedPoint === null) {
      out.fixedPoint = null;
    } else if (Array.isArray(val.fixedPoint) && val.fixedPoint.length === 2
      && typeof val.fixedPoint[0] === "number" && Number.isFinite(val.fixedPoint[0])
      && typeof val.fixedPoint[1] === "number" && Number.isFinite(val.fixedPoint[1])) {
      out.fixedPoint = [val.fixedPoint[0], val.fixedPoint[1]];
    } else {
      throw new PlenaryError(`${name}.fixedPoint must be null or [finiteNumber, finiteNumber]`, { code: "bad-request" });
    }
  }
  if (val.side !== undefined) {
    if (typeof val.side !== "string" || !BINDING_SIDES.has(val.side)) {
      throw new PlenaryError(`${name}.side must be one of: top, right, bottom, left`, { code: "bad-request" });
    }
    out.side = val.side;
  }
  return out;
}

/** Validate a crop rectangle `{ x, y, width, height, naturalWidth?, naturalHeight? }` or `null`. */
export function validateCrop(val, name = "crop") {
  if (val === null) return null;
  if (!val || typeof val !== "object" || Array.isArray(val)) {
    throw new PlenaryError(`${name} must be null or an object { x, y, width, height, naturalWidth?, naturalHeight? }`, { code: "bad-request" });
  }
  const x = assertFiniteNum(val.x, `${name}.x`);
  const y = assertFiniteNum(val.y, `${name}.y`);
  const width = assertFiniteNum(val.width, `${name}.width`);
  const height = assertFiniteNum(val.height, `${name}.height`);
  if (x < 0 || y < 0) {
    throw new PlenaryError(`${name}.x and ${name}.y must be non-negative`, { code: "bad-request" });
  }
  if (width <= 0 || height <= 0) {
    throw new PlenaryError(`${name}.width and ${name}.height must be positive`, { code: "bad-request" });
  }
  /** @type {{ x: number, y: number, width: number, height: number, naturalWidth?: number, naturalHeight?: number }} */
  const out = { x, y, width, height };
  if (val.naturalWidth !== undefined) {
    const nw = assertFiniteNum(val.naturalWidth, `${name}.naturalWidth`);
    if (nw <= 0) throw new PlenaryError(`${name}.naturalWidth must be positive`, { code: "bad-request" });
    out.naturalWidth = nw;
  }
  if (val.naturalHeight !== undefined) {
    const nh = assertFiniteNum(val.naturalHeight, `${name}.naturalHeight`);
    if (nh <= 0) throw new PlenaryError(`${name}.naturalHeight must be positive`, { code: "bad-request" });
    out.naturalHeight = nh;
  }
  return out;
}

/**
 * Chunk an array of elements into op-sized batches whose UTF-8 JSON `{ elements }` payload
 * is strictly `<= maxBytes` (default 512 KB, well under `MAX_OP_BYTES = 1 MB`).
 * Rejects any single element that alone exceeds `maxBytes` with `PlenaryError(..., { code: "too-large" })`.
 * @param {any[]} elements
 * @param {number} [maxBytes]
 * @returns {any[][]}
 */
export function chunkElementsForOps(elements, maxBytes = MAX_CHUNK_BYTES) {
  if (!Array.isArray(elements)) {
    throw new PlenaryError("elements must be an array", { code: "bad-request" });
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < OP_WRAPPER_BYTES + 2 || maxBytes > MAX_OP_BYTES) {
    throw new PlenaryError(`maxBytes must be an integer in [${OP_WRAPPER_BYTES + 2}, ${MAX_OP_BYTES}]`, { code: "bad-request" });
  }
  if (elements.length === 0) return [];

  /** @type {any[][]} */
  const chunks = [];
  /** @type {any[]} */
  let current = [];
  let currentBytes = OP_WRAPPER_BYTES;

  for (const el of elements) {
    const elBytes = utf8Bytes(JSON.stringify(el));
    const singleOpBytes = OP_WRAPPER_BYTES + elBytes;
    if (singleOpBytes > maxBytes) {
      throw new PlenaryError(
        `element ${el?.id ?? "(unnamed)"} exceeds max op size (${singleOpBytes} > ${maxBytes} bytes)`,
        { code: "too-large", details: { id: el?.id ?? null, bytes: singleOpBytes, maxBytes } },
      );
    }
    const extra = (current.length > 0 ? 1 : 0) + elBytes;
    if (current.length > 0 && currentBytes + extra > maxBytes) {
      chunks.push(current);
      current = [el];
      currentBytes = singleOpBytes;
    } else {
      current.push(el);
      currentBytes += extra;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/**
 * Validate and normalize a caller-supplied element spec into a complete Plenary element.
 * Copies only allowlisted fields per element type and strips protocol-internal fields
 * (`isDeleted`, `version`, `versionNonce`, `customData`, `boundElements`, etc.).
 */
export function normalizeElement(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new PlenaryError("each element must be an object", { code: "bad-request" });
  }
  let type = "rectangle";
  if (raw.type !== undefined) {
    if (typeof raw.type !== "string" || !ALLOWED_ELEMENT_TYPES.has(raw.type)) {
      throw new PlenaryError(`unsupported element type: ${String(raw.type)}`, { code: "bad-request" });
    }
    type = raw.type;
  }

  /** @type {Record<string, any>} */
  const fields = {};

  // Optional caller-supplied id (validated against MAX_ID_CHARS)
  if (raw.id !== undefined) {
    fields.id = assertId(raw.id, "id");
  }

  // Common numeric fields
  for (const k of ["x", "y", "width", "height", "angle", "strokeWidth", "roughness", "opacity"]) {
    if (raw[k] !== undefined) fields[k] = assertFiniteNum(raw[k], k);
  }
  // Common string fields
  for (const k of ["strokeColor", "backgroundColor", "fillStyle", "strokeStyle"]) {
    if (raw[k] !== undefined) fields[k] = assertString(raw[k], k);
  }
  if (raw.link !== undefined) fields.link = assertLink({ type, containerId: raw.containerId }, raw.link);
  if (raw.locked !== undefined) fields.locked = assertBoolean(raw.locked, "locked");
  if (raw.roundness !== undefined) fields.roundness = assertRoundness(raw.roundness, "roundness");
  if (raw.frameId !== undefined) {
    fields.frameId = raw.frameId === null ? null : assertId(raw.frameId, "frameId");
  }
  if (raw.groupIds !== undefined) {
    fields.groupIds = assertGroupIds(raw.groupIds, "groupIds");
  }
  if (raw.crop !== undefined) fields.crop = validateCrop(raw.crop, "crop");

  // Allowlisted customData keys (unknown keys like evil: true are stripped) + top-level shortcuts
  /** @type {Record<string, any>} */
  const customData = { layer: BASE_LAYER, z: 0 };
  if (raw.customData !== undefined && isPlainObject(raw.customData)) {
    for (const k of ALLOWED_CUSTOM_DATA_KEYS) {
      if (Object.prototype.hasOwnProperty.call(raw.customData, k) && raw.customData[k] !== undefined) {
        customData[k] = validateCustomDataKey(k, raw.customData[k]);
      }
    }
  }
  if (raw.layer !== undefined) customData.layer = assertId(raw.layer, "layer");
  if (raw.z !== undefined) customData.z = assertFiniteNum(raw.z, "z");
  if (raw.anim !== undefined) customData.anim = validateAnim(raw.anim);
  fields.customData = customData;

  // Type-specific allowlisted fields
  if (type === "text") {
    if (raw.text !== undefined) fields.text = assertString(raw.text, "text");
    if (raw.originalText !== undefined) fields.originalText = assertString(raw.originalText, "originalText");
    else if (fields.text !== undefined) fields.originalText = fields.text;
    if (raw.fontSize !== undefined) fields.fontSize = assertFiniteNum(raw.fontSize, "fontSize");
    if (raw.lineHeight !== undefined) fields.lineHeight = assertFiniteNum(raw.lineHeight, "lineHeight");
    if (raw.fontFamily !== undefined) {
      if (typeof raw.fontFamily === "number" && Number.isFinite(raw.fontFamily)) fields.fontFamily = raw.fontFamily;
      else if (typeof raw.fontFamily === "string" && raw.fontFamily.length) fields.fontFamily = raw.fontFamily;
      else throw new PlenaryError("fontFamily must be a finite number or non-empty string", { code: "bad-request" });
    }
    if (raw.textAlign !== undefined) fields.textAlign = assertString(raw.textAlign, "textAlign");
    if (raw.verticalAlign !== undefined) fields.verticalAlign = assertString(raw.verticalAlign, "verticalAlign");
    if (raw.autoResize !== undefined) fields.autoResize = assertBoolean(raw.autoResize, "autoResize");
    if (raw.containerId !== undefined) {
      fields.containerId = raw.containerId === null ? null : assertId(raw.containerId, "containerId");
      if (fields.containerId !== null) {
        if (fields.textAlign === undefined) fields.textAlign = "center";
        if (fields.verticalAlign === undefined) fields.verticalAlign = "middle";
      }
    }
  }

  if (type === "frame" && raw.name !== undefined) {
    fields.name = assertString(raw.name, "name", { allowNull: true });
  }

  if (LINEAR_TYPES.has(type)) {
    if (raw.points !== undefined) fields.points = assertPoints(raw.points, "points");
    if (type === "arrow" || type === "line") {
      if (raw.startArrowhead !== undefined) fields.startArrowhead = assertString(raw.startArrowhead, "startArrowhead", { allowNull: true });
      if (raw.endArrowhead !== undefined) fields.endArrowhead = assertString(raw.endArrowhead, "endArrowhead", { allowNull: true });
      if (raw.elbowed !== undefined) fields.elbowed = assertBoolean(raw.elbowed, "elbowed");
      if (raw.startBinding !== undefined) fields.startBinding = validateBinding(raw.startBinding, "startBinding");
      if (raw.endBinding !== undefined) fields.endBinding = validateBinding(raw.endBinding, "endBinding");
    }
    if (type === "freedraw") {
      if (raw.pressures !== undefined) {
        if (!Array.isArray(raw.pressures) || !raw.pressures.every(p => typeof p === "number" && Number.isFinite(p))) {
          throw new PlenaryError("pressures must be an array of finite numbers", { code: "bad-request" });
        }
        fields.pressures = [...raw.pressures];
      }
      if (raw.simulatePressure !== undefined) fields.simulatePressure = assertBoolean(raw.simulatePressure, "simulatePressure");
    }
  }

  if (MEDIA_TYPES.has(type)) {
    if (!isSha1(raw.fileId)) {
      throw new PlenaryError(`${type} element requires fileId (40 lowercase hex characters)`, { code: "bad-request" });
    }
    fields.fileId = raw.fileId;
    if (type === "video") {
      if (raw.mimeType !== undefined) fields.mimeType = assertVideoMimeType(raw.mimeType, "mimeType");
      if (raw.loop !== undefined) fields.loop = assertBoolean(raw.loop, "loop");
      if (raw.muted !== undefined) fields.muted = assertBoolean(raw.muted, "muted");
      if (raw.autoplay !== undefined) fields.autoplay = assertBoolean(raw.autoplay, "autoplay");
      if (raw.posterDataUrl !== undefined) fields.posterDataUrl = assertPosterDataUrl(raw.posterDataUrl, "posterDataUrl");
    }
    if (fields.width === undefined) fields.width = 320;
    if (fields.height === undefined) fields.height = 240;
  }

  if (BOXY_TYPES.has(type)) {
    if (fields.width === undefined) fields.width = 160;
    if (fields.height === undefined) fields.height = 80;
  }

  return makeElement(type, fields);
}

/**
 * Validate `containerId` on newly added text elements and reconcile `boundElements` on their target containers.
 * Targets may reside either in the same `built` batch or already live on `doc`.
 * Returns the full list of elements to commit (the `built` elements plus any touched existing containers from `doc`).
 * @param {any[]} built
 * @param {{ get: (id: string) => any } | null | undefined} doc
 * @returns {any[]}
 */
export function reconcileAddedContainers(built, doc) {
  /** @type {Map<string, any>} */
  const batchById = new Map(built.map(el => [el.id, el]));

  // Pass 1: validate all text containerId references before mutating any element.
  for (const el of built) {
    if (el.type !== "text" || !el.containerId) continue;
    const containerId = el.containerId;
    const host = batchById.get(containerId) ?? doc?.get(containerId) ?? null;
    if (!host) {
      throw new PlenaryError(
        `containerId "${containerId}" on text element "${el.id}" references a missing or deleted element`,
        { code: "bad-request", details: { id: el.id, containerId } },
      );
    }
    if (host.id === el.id || !TEXT_CONTAINERS.has(host.type)) {
      throw new PlenaryError(
        `containerId "${containerId}" on text element "${el.id}" cannot host bound text (unsupported type: ${host.type})`,
        { code: "bad-request", details: { id: el.id, containerId, containerType: host.type } },
      );
    }
  }

  // Pass 2: reconcile boundElements on both in-batch containers and existing doc containers.
  /** @type {Map<string, any>} */
  const updatedHosts = new Map();
  for (const el of built) {
    if (el.type !== "text" || !el.containerId) continue;
    const containerId = el.containerId;
    const batchHost = batchById.get(containerId);
    let host = batchHost ?? updatedHosts.get(containerId);
    if (!host) {
      host = clone(doc?.get(containerId));
      updatedHosts.set(containerId, host);
    }
    const refs = Array.isArray(host.boundElements) ? host.boundElements : [];
    if (!refs.some(b => b && b.id === el.id && b.type === "text")) {
      host.boundElements = [...refs, { id: el.id, type: "text" }];
    }
  }

  if (updatedHosts.size === 0) return built;
  const touchedHosts = [...updatedHosts.values()].map(h => touch(h));
  return [...built, ...touchedHosts];
}

/**
 * Validate and apply a caller-supplied patch onto a cloned existing element.
 * Strips protocol-internal fields (`isDeleted`, `version`, `versionNonce`, `customData`, `boundElements`, `fileId`, `type`).
 * Throws `bad-request` if any field is invalid, incompatible with the element's type, or if no mutable field is present.
 */
export function applyElementPatch(existing, rawPatch) {
  const next = clone(existing);
  let mutated = false;

  // Common numeric fields
  for (const k of ["x", "y", "width", "height", "angle", "strokeWidth", "roughness", "opacity"]) {
    if (rawPatch[k] !== undefined) {
      next[k] = assertFiniteNum(rawPatch[k], k);
      mutated = true;
    }
  }
  // Common string fields
  for (const k of ["strokeColor", "backgroundColor", "fillStyle", "strokeStyle"]) {
    if (rawPatch[k] !== undefined) {
      next[k] = assertString(rawPatch[k], k);
      mutated = true;
    }
  }
  if (rawPatch.link !== undefined) {
    next.link = assertLink(next, rawPatch.link);
    mutated = true;
  }
  if (rawPatch.locked !== undefined) {
    next.locked = assertBoolean(rawPatch.locked, "locked");
    mutated = true;
  }
  if (rawPatch.roundness !== undefined) {
    next.roundness = assertRoundness(rawPatch.roundness, "roundness");
    mutated = true;
  }
  if (rawPatch.frameId !== undefined) {
    next.frameId = rawPatch.frameId === null ? null : assertId(rawPatch.frameId, "frameId");
    mutated = true;
  }
  if (rawPatch.groupIds !== undefined) {
    next.groupIds = assertGroupIds(rawPatch.groupIds, "groupIds");
    mutated = true;
  }
  if (rawPatch.crop !== undefined) {
    next.crop = validateCrop(rawPatch.crop, "crop");
    mutated = true;
  }

  // Allowlisted customData object patch (merges per key; null removes that key; untouched keys survive)
  if (rawPatch.customData !== undefined) {
    if (!isPlainObject(rawPatch.customData)) {
      throw new PlenaryError("customData must be a plain object", { code: "bad-request" });
    }
    next.customData = { layer: BASE_LAYER, z: 0, ...(next.customData ?? {}) };
    for (const k of ALLOWED_CUSTOM_DATA_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(rawPatch.customData, k)) continue;
      const val = rawPatch.customData[k];
      if (val === undefined) continue;
      if (val === null) {
        delete next.customData[k];
      } else {
        next.customData[k] = validateCustomDataKey(k, val);
      }
      mutated = true;
    }
  }

  // Allowlisted customData shortcuts (preserve existing customData keys like linkCard)
  if (rawPatch.layer !== undefined || rawPatch.z !== undefined || rawPatch.anim !== undefined) {
    next.customData = { layer: BASE_LAYER, z: 0, ...(next.customData ?? {}) };
    if (rawPatch.layer !== undefined) {
      next.customData.layer = assertId(rawPatch.layer, "layer");
      mutated = true;
    }
    if (rawPatch.z !== undefined) {
      next.customData.z = assertFiniteNum(rawPatch.z, "z");
      mutated = true;
    }
    if (rawPatch.anim !== undefined) {
      const anim = validateAnim(rawPatch.anim, { allowNull: true });
      if (anim === null) delete next.customData.anim;
      else next.customData.anim = anim;
      mutated = true;
    }
  }

  // Type-specific fields
  const textKeys = ["text", "originalText", "fontSize", "lineHeight", "fontFamily", "textAlign", "verticalAlign", "autoResize"];
  if (textKeys.some(k => rawPatch[k] !== undefined)) {
    if (existing.type !== "text") {
      throw new PlenaryError(`text fields cannot be patched on element ${existing.id} of type ${existing.type}`, { code: "bad-request" });
    }
    if (rawPatch.text !== undefined) {
      next.text = assertString(rawPatch.text, "text");
      if (rawPatch.originalText === undefined) next.originalText = next.text;
      mutated = true;
    }
    if (rawPatch.originalText !== undefined) {
      next.originalText = assertString(rawPatch.originalText, "originalText");
      mutated = true;
    }
    if (rawPatch.fontSize !== undefined) { next.fontSize = assertFiniteNum(rawPatch.fontSize, "fontSize"); mutated = true; }
    if (rawPatch.lineHeight !== undefined) { next.lineHeight = assertFiniteNum(rawPatch.lineHeight, "lineHeight"); mutated = true; }
    if (rawPatch.fontFamily !== undefined) {
      if (typeof rawPatch.fontFamily === "number" && Number.isFinite(rawPatch.fontFamily)) next.fontFamily = rawPatch.fontFamily;
      else if (typeof rawPatch.fontFamily === "string" && rawPatch.fontFamily.length) next.fontFamily = rawPatch.fontFamily;
      else throw new PlenaryError("fontFamily must be a finite number or non-empty string", { code: "bad-request" });
      mutated = true;
    }
    if (rawPatch.textAlign !== undefined) { next.textAlign = assertString(rawPatch.textAlign, "textAlign"); mutated = true; }
    if (rawPatch.verticalAlign !== undefined) { next.verticalAlign = assertString(rawPatch.verticalAlign, "verticalAlign"); mutated = true; }
    if (rawPatch.autoResize !== undefined) { next.autoResize = assertBoolean(rawPatch.autoResize, "autoResize"); mutated = true; }
  }

  if (rawPatch.name !== undefined) {
    if (existing.type !== "frame") {
      throw new PlenaryError(`name can only be patched on frame elements (got ${existing.type})`, { code: "bad-request" });
    }
    next.name = assertString(rawPatch.name, "name", { allowNull: true });
    mutated = true;
  }

  if (rawPatch.points !== undefined) {
    if (!LINEAR_TYPES.has(existing.type)) {
      throw new PlenaryError(`points can only be patched on linear elements (got ${existing.type})`, { code: "bad-request" });
    }
    next.points = assertPoints(rawPatch.points, "points");
    mutated = true;
  }

  const arrowKeys = ["startArrowhead", "endArrowhead", "elbowed", "startBinding", "endBinding"];
  if (arrowKeys.some(k => rawPatch[k] !== undefined)) {
    if (existing.type !== "arrow" && existing.type !== "line") {
      throw new PlenaryError(`arrow/line fields cannot be patched on element ${existing.id} of type ${existing.type}`, { code: "bad-request" });
    }
    if (rawPatch.startArrowhead !== undefined) { next.startArrowhead = assertString(rawPatch.startArrowhead, "startArrowhead", { allowNull: true }); mutated = true; }
    if (rawPatch.endArrowhead !== undefined) { next.endArrowhead = assertString(rawPatch.endArrowhead, "endArrowhead", { allowNull: true }); mutated = true; }
    if (rawPatch.elbowed !== undefined) { next.elbowed = assertBoolean(rawPatch.elbowed, "elbowed"); mutated = true; }
    if (rawPatch.startBinding !== undefined) { next.startBinding = validateBinding(rawPatch.startBinding, "startBinding"); mutated = true; }
    if (rawPatch.endBinding !== undefined) { next.endBinding = validateBinding(rawPatch.endBinding, "endBinding"); mutated = true; }
  }

  if (rawPatch.pressures !== undefined || rawPatch.simulatePressure !== undefined) {
    if (existing.type !== "freedraw") {
      throw new PlenaryError(`freedraw fields cannot be patched on element ${existing.id} of type ${existing.type}`, { code: "bad-request" });
    }
    if (rawPatch.pressures !== undefined) {
      if (!Array.isArray(rawPatch.pressures) || !rawPatch.pressures.every(p => typeof p === "number" && Number.isFinite(p))) {
        throw new PlenaryError("pressures must be an array of finite numbers", { code: "bad-request" });
      }
      next.pressures = [...rawPatch.pressures];
      mutated = true;
    }
    if (rawPatch.simulatePressure !== undefined) {
      next.simulatePressure = assertBoolean(rawPatch.simulatePressure, "simulatePressure");
      mutated = true;
    }
  }

  const videoKeys = ["mimeType", "loop", "muted", "autoplay", "posterDataUrl"];
  if (videoKeys.some(k => rawPatch[k] !== undefined)) {
    if (existing.type !== "video") {
      throw new PlenaryError(`video fields cannot be patched on element ${existing.id} of type ${existing.type}`, { code: "bad-request" });
    }
    if (rawPatch.mimeType !== undefined) { next.mimeType = assertVideoMimeType(rawPatch.mimeType, "mimeType"); mutated = true; }
    if (rawPatch.loop !== undefined) { next.loop = assertBoolean(rawPatch.loop, "loop"); mutated = true; }
    if (rawPatch.muted !== undefined) { next.muted = assertBoolean(rawPatch.muted, "muted"); mutated = true; }
    if (rawPatch.autoplay !== undefined) { next.autoplay = assertBoolean(rawPatch.autoplay, "autoplay"); mutated = true; }
    if (rawPatch.posterDataUrl !== undefined) { next.posterDataUrl = assertPosterDataUrl(rawPatch.posterDataUrl, "posterDataUrl"); mutated = true; }
  }

  if (!mutated) {
    throw new PlenaryError(`update for ${existing.id} must include at least one patchable field`, { code: "bad-request" });
  }

  return touch(next);
}

/**
 * Build an LWW-winning inverse element that reverts `nextEl` back to `prevEl` (or deletes `nextEl` if newly created).
 * @param {any | null} prevEl
 * @param {any} nextEl
 */
export function buildInverseElement(prevEl, nextEl) {
  const nextVersion = Math.max(prevEl?.version ?? 0, nextEl?.version ?? 0) + 1;
  if (!prevEl) {
    const del = clone(nextEl);
    del.isDeleted = true;
    del.version = nextVersion;
    del.versionNonce = (Math.random() * 2e9) | 0;
    del.updated = Date.now();
    return del;
  }
  const restored = clone(prevEl);
  restored.version = nextVersion;
  restored.versionNonce = (Math.random() * 2e9) | 0;
  restored.updated = Date.now();
  return restored;
}
