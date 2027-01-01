// @ts-check
import { assertValidUiAst, canonicalJson } from "./ui-ast.js";

/** @typedef {{kind:"ui-ast-v1",astSha256:string,rev:number,width:number,height:number,title?:string}} Artboard */
/** @param {unknown} element @returns {Artboard | null} */
export function artboardOf(element) {
  if (!element || typeof element !== "object" || !("type" in element) || element.type !== "image"
      || !("customData" in element)) return null;
  const data = element.customData;
  if (!data || typeof data !== "object" || !("artboard" in data)) return null;
  return isPointer(data.artboard) ? data.artboard : null;
}

/** @param {unknown} a @returns {a is Artboard} */
function isPointer(a) {
  if (!a || typeof a !== "object" || !("kind" in a) || a.kind !== "ui-ast-v1"
      || !("astSha256" in a) || typeof a.astSha256 !== "string" || !/^[a-f0-9]{64}$/.test(a.astSha256)
      || !("rev" in a) || typeof a.rev !== "number" || !Number.isSafeInteger(a.rev) || a.rev < 0
      || !("width" in a) || typeof a.width !== "number" || !Number.isFinite(a.width) || a.width <= 0
      || !("height" in a) || typeof a.height !== "number" || !Number.isFinite(a.height) || a.height <= 0
      || ("title" in a && typeof a.title !== "string")) return false;
  return true;
}

export const PLAST1_PREFIX = new Uint8Array([0x50, 0x4c, 0x41, 0x53, 0x54, 0x31, 0]); // PLAST1\0

/** @param {unknown} ast */
export function encodeAstBytes(ast) {
  assertValidUiAst(ast);
  // JSON serialization drops cleared properties and escapes lone surrogates.
  const text = canonicalJson(JSON.parse(JSON.stringify(ast)));
  // Three bytes per UTF-16 unit also covers four-byte surrogate pairs.
  const bytes = new Uint8Array(PLAST1_PREFIX.length + text.length * 3);
  bytes.set(PLAST1_PREFIX);
  let i = PLAST1_PREFIX.length;
  for (const char of text) {
    const cp = char.codePointAt(0);
    if (cp < 0x80) {
      bytes[i++] = cp;
    } else if (cp < 0x800) {
      bytes[i++] = 0xc0 | (cp >> 6);
      bytes[i++] = 0x80 | (cp & 63);
    } else if (cp < 0x10000) {
      bytes[i++] = 0xe0 | (cp >> 12);
      bytes[i++] = 0x80 | ((cp >> 6) & 63);
      bytes[i++] = 0x80 | (cp & 63);
    } else {
      bytes[i++] = 0xf0 | (cp >> 18);
      bytes[i++] = 0x80 | ((cp >> 12) & 63);
      bytes[i++] = 0x80 | ((cp >> 6) & 63);
      bytes[i++] = 0x80 | (cp & 63);
    }
  }
  return bytes.slice(0, i);
}

/** @param {Uint8Array} bytes */
function decodeUtf8(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length;) {
    const first = bytes[i++];
    if (first < 0x80) {
      text += String.fromCharCode(first);
      continue;
    }
    if (first < 0xc2 || first > 0xf4) throw new Error("Invalid PLAST1 UTF-8 leading byte");
    const count = first < 0xe0 ? 1 : first < 0xf0 ? 2 : 3;
    let cp = first & (0x3f >> count);
    for (let j = 0; j < count; j++) {
      if (i === bytes.length) throw new Error("Truncated PLAST1 UTF-8 sequence");
      const next = bytes[i++];
      if ((next & 0xc0) !== 0x80) throw new Error("Invalid PLAST1 UTF-8 continuation byte");
      cp = (cp << 6) | (next & 63);
    }
    if ((count === 2 && cp < 0x800) || (count === 3 && cp < 0x10000)
        || (cp >= 0xd800 && cp <= 0xdfff) || cp > 0x10ffff) {
      throw new Error("Invalid PLAST1 UTF-8 code point");
    }
    text += String.fromCodePoint(cp);
  }
  return text;
}

/** @param {unknown} bytes @returns {import("./ui-ast.js").UiAstDocument} */
export function decodeAstBytes(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError("Expected PLAST1 bytes as Uint8Array");
  if (!PLAST1_PREFIX.every((byte, i) => bytes[i] === byte)) throw new Error("Missing PLAST1 prefix");
  const text = decodeUtf8(bytes.subarray(PLAST1_PREFIX.length));
  let ast;
  try {
    ast = JSON.parse(text);
  } catch (cause) {
    throw new Error("Invalid PLAST1 JSON", { cause });
  }
  assertValidUiAst(ast);
  return ast;
}
