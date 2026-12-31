// @ts-check
// The Blobs port (PROTOCOL.md § Blobs): what every Blobs adapter (disk.js, s3.js) checks before storing.
//   put(tenant, sha1, bytes)   idempotent; refuses > 10 MB (images) / > 50 MB (videos), a hash mismatch, and anything that isn't PNG/JPEG/GIF/WebP/MP4/WebM/QuickTime
//   get(tenant, sha1)          bytes, or null
//   usage(tenant)             the total bytes the tenant's blobs take (the quota's starting point)
//   quarantine(tenant, sha1)  moves the blob out of reach (get answers null; usage still counts it) without destroying it; idempotent (an absent blob is not an error)
//   restore(tenant, sha1)     puts a quarantined blob back, unless the tenant has the blob again (then the quarantined copy is dropped); idempotent
//   delete(tenant, sha1)      removes the blob for good, quarantined copy included; idempotent
//             (only the blob reaper, server/blob-reaper.js, calls these three: PROTOCOL.md § Blobs, "References and purge")
// Optional `deadlineMs`: the longest one of these calls may take (an adapter that can hang bounds its calls); the reaper requires it to be well below its claim.
// Shared port pieces, no adapter code: adapters never import each other.
//
// Errors are PortError codes: bad-id (tenant or sha1), bad-entry (not bytes, or empty), too-large, hash-mismatch, not-image.
// put answers true when it stored the blob now and false when the tenant already had it; the first bytes for a hash are kept.
// Blobs are per tenant: the same sha1 under two tenants is two blobs. An infrastructure failure rejects (never null).

/** The method names every Blobs adapter has (test/server/adapter-surface.test.js). */
export const BLOBS_METHODS = Object.freeze(["put", "get", "usage", "quarantine", "restore", "delete"]);

/**
 * @typedef {{
 *   put(tenant: string, sha1: string, bytes: Uint8Array): Promise<boolean>,
 *   get(tenant: string, sha1: string): Promise<null | Uint8Array>,
 *   usage(tenant: string): Promise<number>,
 *   quarantine(tenant: string, sha1: string): Promise<void>,
 *   restore(tenant: string, sha1: string): Promise<void>,
 *   delete(tenant: string, sha1: string): Promise<void>,
 * }} Blobs
 */

import { isSha1, isSha256, PortError } from "../core/ids.js";
import { BLOB_PENDING_MS } from "../../packages/protocol/envelope.js";

export const MAX_BLOB_BYTES = 10 * 1024 * 1024;
export const MAX_VIDEO_BLOB_BYTES = 50 * 1024 * 1024;
export const MAX_AST_BLOB_BYTES = 1024 * 1024;
export const MAX_AST_DEPTH = 32;
/** Where quarantined blobs live, outside every tenant's own folder or key prefix (get never finds them; usage() adds them in): `<QUARANTINE>/<tenant>/<sha1>`. */
export const QUARANTINE = ".quarantine";
export { BLOB_PENDING_MS };   // how long a pending reference protects an upload (defined in the protocol package: clients use it too)
/** How long a hash stays condemned before the reaper may delete it: well past the signed URL's 5 minutes and the pending window. */
export const BLOB_GRACE_MS = 60 * 60_000;

export const BLOB_MIME = {
  png: "image/png",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  ast: "application/octet-stream",
};

const MP4_BRANDS = new Set([
  "isom", "iso2", "iso3", "iso4", "iso5", "iso6", "iso8",
  "mp41", "mp42", "mp71", "mmp4", "avc1", "M4V ", "m4v ", "dash",
  "msdh", "msix", "MSNV", "XAVC", "f4v ", "3gp4", "3gp5", "3gp6", "3g2a",
]);

/** "png" | "jpeg" | "gif" | "webp" | null, from the first bytes. SVG (and everything else) is null. */
export function imageKind(b) {
  if (!(b instanceof Uint8Array) || b.length < 12) return null;
  const at = (i, ...sig) => sig.every((x, k) => b[i + k] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "png";
  if (at(0, 0xff, 0xd8, 0xff)) return "jpeg";
  if (at(0, 0x47, 0x49, 0x46, 0x38) && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return "gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "webp";
  return null;
}

/** "mp4" | "webm" | "mov" | null, from the container header bytes. */
export function videoKind(b) {
  if (!(b instanceof Uint8Array) || b.length < 12) return null;
  const at = (i, ...sig) => sig.every((x, k) => b[i + k] === x);
  // WebM / EBML header: 0x1A 0x45 0xDF 0xA3
  if (at(0, 0x1a, 0x45, 0xdf, 0xa3)) return "webm";
  // ISO Base Media File Format: bytes 4..7 = "ftyp", bytes 8..11 = major brand
  if (at(4, 0x66, 0x74, 0x79, 0x70)) {
    const brand = String.fromCharCode(b[8], b[9], b[10], b[11]);
    if (brand === "qt  ") return "mov";
    if (MP4_BRANDS.has(brand)) return "mp4";
  }
  return null;
}

const PLAST1_PREFIX = [0x50, 0x4c, 0x41, 0x53, 0x54, 0x31, 0x00]; // "PLAST1\0"

/** "ast" | null, from the PLAST1\0 binary prefix. */
export function astKind(b) {
  if (!(b instanceof Uint8Array) || b.length < PLAST1_PREFIX.length) return null;
  for (let i = 0; i < PLAST1_PREFIX.length; i++) if (b[i] !== PLAST1_PREFIX[i]) return null;
  return "ast";
}

/** Image, video, or AST kind, or null. */
export function blobKind(b) {
  return imageKind(b) ?? videoKind(b) ?? astKind(b);
}

/** Iterative JSON nesting depth check before JSON.parse so extremely deep input never overflows the stack. */
function jsonDeeperThan(text, max) {
  let depth = 0, inStr = false, esc = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (c === 0x5c) esc = true;
      else if (c === 0x22) inStr = false;
    } else {
      if (c === 0x22) inStr = true;
      else if (c === 0x7b || c === 0x5b) { if (++depth > max) return true; }
      else if (c === 0x7d || c === 0x5d) { if (depth > 0) depth--; }
    }
  }
  return false;
}

const utf8Fatal = new TextDecoder("utf-8", { fatal: true });

/**
 * Parse a single HTTP byte-range header per RFC 9110 §14.1.2.
 * Returns:
 * - `null` when absent or syntactically invalid (e.g. `bytes=5-2` where start > end): caller serves 200 full body.
 * - `{ unsatisfiable: true }` when `start >= totalBytes`: caller serves 416.
 * - `{ start, end }` (inclusive) when satisfiable: caller serves 206.
 */
export function parseByteRange(rangeHeader, totalBytes) {
  if (typeof rangeHeader !== "string" || !Number.isFinite(totalBytes) || totalBytes <= 0) return null;
  const rm = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim());
  if (!rm) return null;
  const start = Number(rm[1]);
  if (!Number.isSafeInteger(start) || start < 0) return null;
  if (rm[2] !== "") {
    const rawEnd = Number(rm[2]);
    if (!Number.isSafeInteger(rawEnd) || start > rawEnd) return null; // RFC 9110: invalid range-spec is ignored (200)
    if (start >= totalBytes) return { unsatisfiable: true };
    return { start, end: Math.min(rawEnd, totalBytes - 1) };
  }
  if (start >= totalBytes) return { unsatisfiable: true };
  return { start, end: totalBytes - 1 };
}

const sha1Hex = bytes => new Bun.CryptoHasher("sha1").update(bytes).digest("hex");
const sha256Hex = bytes => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

/**
 * The checks every Blobs adapter runs before storing (disk.js, s3.js): size, hash, and type bound to key length.
 * 40-hex keys store only PNG/JPEG/GIF/WebP/MP4/WebM/QuickTime (checked against SHA-1).
 * 64-hex keys store only PLAST1\0 + valid UTF-8 JSON <= 32 levels deep (checked against SHA-256).
 * @returns {Uint8Array} the bytes as a Uint8Array
 */
export function checkBlob(sha1, bytes) {
  const is256 = isSha256(sha1);
  if (!is256 && !isSha1(sha1)) throw new PortError("bad-id", "a blob id is a lowercase 40- or 64-hex hash");
  const b = bytes instanceof Uint8Array ? bytes : bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : null;
  if (!b) throw new PortError("bad-entry", "blob bytes must be a Uint8Array");
  if (!b.byteLength) throw new PortError("bad-entry", "an empty blob");
  if (is256) {
    if (b.byteLength > MAX_AST_BLOB_BYTES) throw new PortError("too-large", `an AST blob is limited to ${MAX_AST_BLOB_BYTES} bytes`);
    if (sha256Hex(b) !== sha1) throw new PortError("hash-mismatch", "the bytes don't match the SHA-256");
    if (!astKind(b)) throw new PortError("not-image", "64-hex blob keys store only PLAST1 AST blobs");
    let text;
    try { text = utf8Fatal.decode(b.subarray(PLAST1_PREFIX.length)); }
    catch { throw new PortError("bad-ast", "PLAST1 body must be valid UTF-8"); }
    if (jsonDeeperThan(text, MAX_AST_DEPTH)) throw new PortError("bad-ast", `PLAST1 JSON nests at most ${MAX_AST_DEPTH} levels deep`);
    try { JSON.parse(text); }
    catch { throw new PortError("bad-ast", "PLAST1 body must be valid JSON"); }
    return b;
  }
  const vKind = videoKind(b);
  const maxBytes = vKind ? MAX_VIDEO_BLOB_BYTES : MAX_BLOB_BYTES;
  if (b.byteLength > maxBytes) throw new PortError("too-large", `a blob is limited to ${maxBytes} bytes`);
  if (sha1Hex(b) !== sha1) throw new PortError("hash-mismatch", "the bytes don't match the SHA-1");
  if (!vKind && !imageKind(b)) throw new PortError("not-image", "only PNG, JPEG, GIF, WebP, MP4, WebM and QuickTime are stored");
  return b;
}
