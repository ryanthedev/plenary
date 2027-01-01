// @ts-check
// A picture from a file or an address as the data URI a design may hold. A design is one blob of at most 1 MB, so a
// bigger picture is made smaller, and one the design format doesn't take (SVG, AVIF, BMP…) is redrawn.
import { isValidImageSrc } from "../../../packages/core/ui-ast.js";

/** The most one picture may take of a design, before base64. */
export const MAX_DESIGN_IMAGE_BYTES = 360 * 1024;
/** The most that is read from a file or an address. */
export const MAX_IMAGE_SOURCE_BYTES = 15 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const SIDES = [1600, 1200, 900, 640, 420];

/** What the bytes are, whatever their name or header says. @param {Uint8Array} b @returns {"image/png" | "image/jpeg" | "image/gif" | "image/webp" | null} */
export function sniffImage(b) {
  /** @param {number} at @param {string} text */
  const ascii = (at, text) => [...text].every((c, i) => b[at + i] === c.charCodeAt(0));
  if (b[0] === 0x89 && ascii(1, "PNG")) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (ascii(0, "GIF8")) return "image/gif";
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "image/webp";
  return null;
}

/** @param {string} type @param {Uint8Array} bytes */
function dataUri(type, bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const src = `data:${type};base64,${btoa(text)}`;
  if (!isValidImageSrc(src)) throw new Error("That picture can't be stored in a design");
  return src;
}

/** Draw a picture again, small enough for a design. Needs a browser. @param {Blob} blob @returns {Promise<Blob>} */
async function redraw(blob) {
  if (typeof Image !== "function" || typeof document === "undefined") throw new Error("This picture needs converting, which this browser can't do");
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    try { await img.decode(); } catch { throw new Error("Unsupported picture. Use PNG, JPEG, WebP or GIF."); }
    const width = img.naturalWidth || 300, height = img.naturalHeight || 150;
    for (const side of SIDES) {
      const scale = Math.min(1, side / Math.max(width, height)), canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("This picture needs converting, which this browser can't do");
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      /** @type {Blob | null} */
      const out = await new Promise(resolve => canvas.toBlob(resolve, "image/webp", 0.85));
      if (out && out.size <= MAX_DESIGN_IMAGE_BYTES) return out;
    }
    throw new Error("That picture is too large for a design, even made smaller");
  } finally { URL.revokeObjectURL(url); }
}

/** @param {Response} res @param {string} host @returns {Promise<Uint8Array<ArrayBuffer>>} */
async function boundedBody(res, host) {
  const tooLarge = () => new Error(`The picture at ${host} is larger than ${MAX_IMAGE_SOURCE_BYTES / 1024 / 1024} MB`);
  if (Number(res.headers.get("content-length")) > MAX_IMAGE_SOURCE_BYTES) throw tooLarge();
  if (!res.body) throw new Error(`${host} sent nothing`);
  const reader = res.body.getReader(), parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_IMAGE_SOURCE_BYTES) { await reader.cancel(); throw tooLarge(); }
    parts.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const part of parts) { bytes.set(part, at); at += part.byteLength; }
  return bytes;
}

/**
 * @param {{ fetch?: (url: string, init: RequestInit) => Promise<Response>, convert?: (blob: Blob) => Promise<Blob>, note?: (text: string) => void }} [deps]
 *   note: told when the stored picture isn't the original
 * @returns {(source: File | Blob | string) => Promise<string>}
 */
export function createImageImporter({ fetch: get = (url, init) => globalThis.fetch(url, init), convert = redraw, note = () => {} } = {}) {
  /** @param {string} text @returns {Promise<Blob>} */
  async function download(text) {
    let url;
    try { url = new URL(text); } catch { throw new Error("Enter a full https:// address, or upload a file"); }
    const local = url.protocol === "http:" && /^(localhost|127\.0\.0\.1)$/.test(url.hostname);
    if (!["https:", "data:", "blob:"].includes(url.protocol) && !local) throw new Error("Picture addresses must start with https://");
    const host = url.host || "That address";
    /** @type {Response} */
    let res;
    try {
      res = await get(url.href, { credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new Error(`${host} can't be read from this page (offline, or blocked by that site or by this app's security policy). Download the picture and upload it instead.`);
    }
    if (!res.ok) throw new Error(`${host} answered ${res.status}. The picture was not added.`);
    const bytes = await boundedBody(res, host);
    return new Blob([bytes], { type: (res.headers.get("content-type") ?? "").split(";")[0].trim() });
  }

  return async source => {
    if (typeof source === "string") {
      const text = source.trim();
      if (!text) throw new Error("Enter an address, or upload a file");
      // Within the limit it is already what a design stores.
      if (text.startsWith("data:") && isValidImageSrc(text) && text.length <= MAX_DESIGN_IMAGE_BYTES * 4 / 3) return text;
      source = await download(text);
    }
    if (!source.size) throw new Error("That picture is empty");
    if (source.size > MAX_IMAGE_SOURCE_BYTES) throw new Error(`Pictures are limited to ${MAX_IMAGE_SOURCE_BYTES / 1024 / 1024} MB`);
    const bytes = new Uint8Array(await source.arrayBuffer()), type = sniffImage(bytes);
    if (type && bytes.length <= MAX_DESIGN_IMAGE_BYTES) return dataUri(type, bytes);
    if (!type && !/^image\//.test(source.type)) throw new Error("That isn't a picture. Use PNG, JPEG, WebP or GIF.");
    if (type === "image/gif") throw new Error(`GIFs are limited to ${MAX_DESIGN_IMAGE_BYTES / 1024} KB in a design: shrinking one would stop its animation`);
    const out = await convert(type ? new Blob([bytes], { type }) : source);
    const made = new Uint8Array(await out.arrayBuffer()), madeType = sniffImage(made);
    if (!madeType || made.length > MAX_DESIGN_IMAGE_BYTES) throw new Error("That picture couldn't be converted for a design");
    note(type ? "The picture was made smaller to fit the design" : "The picture was converted to fit the design");
    return dataUri(madeType, made);
  };
}
