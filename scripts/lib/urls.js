// @ts-check
// Server URLs: defaults, normalizing, the WebSocket address, and redaction for error messages.

import { PlenaryError } from "./errors.js";

export const DEFAULT_PLENARY_URL = "https://p5y.omni.ooo";

/** Redact credentials, query strings, and fragments from a URL before placing it in an error message. */
export function redactUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl));
    u.username = "";
    u.password = "";
    u.search = "";
    u.hash = "";
    return u.href;
  } catch {
    return String(rawUrl).replace(/\/\/[^/@\s]+@/g, "//<redacted>@");
  }
}

/** Normalize base HTTP(S) URL (strips query, hash, and trailing slashes). */
export function normalizeBaseUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new PlenaryError("PLENARY_URL (or --url) is required", { code: "config-error" });
  }
  let u;
  try { u = new URL(rawUrl.trim()); }
  catch { throw new PlenaryError(`invalid PLENARY_URL: ${redactUrl(rawUrl)}`, { code: "config-error" }); }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new PlenaryError(`PLENARY_URL must use http:// or https:// (got ${u.protocol})`, { code: "config-error" });
  }
  u.search = "";
  u.hash = "";
  return u.href.replace(/\/+$/, "");
}

/** Derive the Protocol v1.1 WebSocket URL (`/ws`) from an HTTP(S) base URL. */
export function toWsUrl(baseUrl) {
  const u = new URL(normalizeBaseUrl(baseUrl));
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  u.pathname = u.pathname.replace(/\/+$/, "") + "/ws";
  u.search = "";
  u.hash = "";
  return u.href;
}
