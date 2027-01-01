// @ts-check
// Argument validators with no knowledge of boards' content. Each throws a `PlenaryError` (`bad-request`).

import { MAX_ID_CHARS } from "../../packages/protocol/envelope.js";
import { clone } from "../../packages/core/model.js";
import { PlenaryError } from "./errors.js";

const BOARD_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function isPlainObject(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** Validate a board ID (alphanumeric, `_`, `-`, 1..64 chars; rejects `.` and `..`). */
export function assertBoardId(board) {
  if (typeof board !== "string" || !BOARD_ID_RE.test(board.trim())) {
    throw new PlenaryError("board id must match /^[A-Za-z0-9_-]{1,64}$/", { code: "bad-request" });
  }
  return board.trim();
}

export function assertFiniteNum(val, name) {
  if (typeof val !== "number" || !Number.isFinite(val)) {
    throw new PlenaryError(`${name} must be a finite number`, { code: "bad-request" });
  }
  return val;
}

export function assertNonNegInt(val, name) {
  if (typeof val !== "number" || !Number.isSafeInteger(val) || val < 0) {
    throw new PlenaryError(`${name} must be a non-negative integer`, { code: "bad-request" });
  }
  return val;
}

export function assertString(val, name, { allowNull = false } = {}) {
  if (allowNull && val === null) return null;
  if (typeof val !== "string") {
    throw new PlenaryError(`${name} must be a string`, { code: "bad-request" });
  }
  return val;
}

export function assertId(val, name = "id") {
  const id = assertString(val, name);
  if (!id.length || id.length > MAX_ID_CHARS) {
    throw new PlenaryError(`${name} must be 1..${MAX_ID_CHARS} characters`, { code: "bad-request" });
  }
  return id;
}

export function assertPathId(val, name = "id", maxLen = 128) {
  const raw = assertString(val, name).trim();
  if (!raw.length || raw.length > maxLen || raw === "." || raw === ".." || /[/\\?#\0\r\n]/.test(raw)) {
    throw new PlenaryError(`${name} must be a valid identifier (1..${maxLen} chars, no path separators)`, { code: "bad-request" });
  }
  return raw;
}

export function assertEmail(val, name = "email") {
  const raw = assertString(val, name).trim().toLowerCase();
  if (!raw.length || raw.length > 320 || /[\p{Cc}\p{Cf}]/u.test(raw) || !EMAIL_RE.test(raw)) {
    throw new PlenaryError(`${name} must be a valid email address`, { code: "bad-request" });
  }
  return raw;
}

export function assertBoolean(val, name) {
  if (typeof val !== "boolean") {
    throw new PlenaryError(`${name} must be a boolean`, { code: "bad-request" });
  }
  return val;
}

/** @param {unknown} val @param {string} name */
export function assertStringList(val, name) {
  if (!Array.isArray(val) || val.length === 0 || !val.every(v => typeof v === "string")) {
    throw new PlenaryError(`${name} must be a non-empty array of strings`, { code: "bad-request" });
  }
  return val;
}

/** @param {unknown} limit @param {number} max */
export function assertPageLimit(limit, max) {
  if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > max) {
    throw new PlenaryError(`limit must be an integer between 1 and ${max}`, { code: "bad-request" });
  }
}

/**
 * Validate that `val` is a plain JSON object (no non-finite numbers, no functions/symbols,
 * no prototype-pollution keys) and return a clean deep clone.
 */
export function assertPlainJsonObject(val, name) {
  if (!isPlainObject(val)) {
    throw new PlenaryError(`${name} must be a plain JSON object`, { code: "bad-request" });
  }
  /** @type {Array<{ node: any, depth: number }>} */
  const stack = [{ node: val, depth: 1 }];
  while (stack.length) {
    const { node, depth } = /** @type {{ node: any, depth: number }} */ (stack.pop());
    if (depth > 48) {
      throw new PlenaryError(`${name} is nested too deeply`, { code: "bad-request" });
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const item = node[i];
        if (item === null || typeof item === "string" || typeof item === "boolean") continue;
        if (typeof item === "number") {
          if (!Number.isFinite(item)) throw new PlenaryError(`${name} contains a non-finite number`, { code: "bad-request" });
          continue;
        }
        if (Array.isArray(item) || isPlainObject(item)) {
          stack.push({ node: item, depth: depth + 1 });
          continue;
        }
        throw new PlenaryError(`${name} must contain only plain JSON values`, { code: "bad-request" });
      }
    } else {
      for (const k of Object.getOwnPropertyNames(node)) {
        if (k === "__proto__" || k === "constructor" || k === "prototype") {
          throw new PlenaryError(`${name} may not contain key ${JSON.stringify(k)}`, { code: "bad-request" });
        }
        const item = node[k];
        if (item === null || typeof item === "string" || typeof item === "boolean") continue;
        if (typeof item === "number") {
          if (!Number.isFinite(item)) throw new PlenaryError(`${name} contains a non-finite number`, { code: "bad-request" });
          continue;
        }
        if (Array.isArray(item) || isPlainObject(item)) {
          stack.push({ node: item, depth: depth + 1 });
          continue;
        }
        throw new PlenaryError(`${name} must contain only plain JSON values`, { code: "bad-request" });
      }
    }
  }
  return clone(val);
}
