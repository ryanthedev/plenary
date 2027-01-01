// @ts-check
// JSON requests to the Plenary server: the Admin API and `/api/v1`.

import { PlenaryError } from "./errors.js";
import { isPlainObject } from "./validate.js";

/**
 * The JSON request function for one server. It sends `authToken` unless a call brings its own `bearerToken`.
 * @param {{ baseUrl: string, authToken: string, timeoutMs: number }} opts
 */
export function createRequestJson({ baseUrl, authToken, timeoutMs }) {
  /**
   * @param {string} method
   * @param {string} path
   * @param {{ query?: Record<string, any>, body?: any, bearerToken?: string, signal?: AbortSignal }} [opts]
   */
  async function requestJson(method, path, { query, body, bearerToken, signal } = {}) {
    if (signal?.aborted) {
      throw new PlenaryError("request cancelled", { code: "cancelled" });
    }
    const target = new URL(baseUrl + path);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== "") target.searchParams.set(k, String(v));
      }
    }
    const headers = { authorization: `Bearer ${bearerToken ?? authToken}` };
    const timeoutSig = AbortSignal.timeout(timeoutMs);
    const combinedSignal = signal ? AbortSignal.any([timeoutSig, signal]) : timeoutSig;
    const init = { method, headers, signal: combinedSignal };
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch(target.href, init);
    } catch (err) {
      if (signal?.aborted) {
        throw new PlenaryError("request cancelled", { code: "cancelled" });
      }
      // A runtime may quote a header it refuses, and that one holds the token.
      const why = String(err?.message ?? err).replaceAll(bearerToken ?? authToken, "<redacted>");
      throw new PlenaryError(`HTTP ${method} ${path} failed: ${why}`, { code: "network-error" });
    }
    const text = await res.text();
    let parsed = null;
    if (text) {
      try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
    }
    if (!res.ok) {
      // The Admin API answers { error, message? }; /api/v1 answers { error: { code, message } }.
      const nested = isPlainObject(parsed?.error) ? parsed.error : null;
      const rawCode = nested ? nested.code : parsed?.error;
      const code = typeof rawCode === "string" ? rawCode : `http-${res.status}`;
      const message = nested ? nested.message : parsed?.message;
      const msg = typeof message === "string"
        ? `${code}: ${message}`
        : `HTTP ${res.status} ${method} ${path} (${code})`;
      throw new PlenaryError(msg, { code, status: res.status, details: parsed });
    }
    return parsed;
  }
  return requestJson;
}
