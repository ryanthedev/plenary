// @ts-check
// Blob uploads to signed URLs, and the image kinds a board accepts.

import { PlenaryError } from "./errors.js";
import { abortable } from "./abort.js";

export const IMAGE_KINDS = new Set(["png", "jpeg", "gif", "webp"]);

/** The blob upload function. @param {{ timeoutMs: number }} opts */
export function createPutBlob({ timeoutMs }) {
  /**
   * PUT a blob to its signed URL. When someone else is uploading the same bytes right now the server answers 409
   * `in-flight`: wait for them, then ask again. Blob requests NEVER carry the bearer token.
   * @param {string} signedUrl
   * @param {Uint8Array} bytes
   * @param {{ mimeType: string, label: string, signal?: AbortSignal }} opts
   */
  async function putBlob(signedUrl, bytes, { mimeType, label, signal }) {
    const timeoutSig = AbortSignal.timeout(timeoutMs);
    const combinedSignal = signal ? AbortSignal.any([timeoutSig, signal]) : timeoutSig;
    try {
      for (let wait = 25; ; wait = Math.min(wait * 2, 400)) {
        const res = await fetch(signedUrl, {
          method: "PUT",
          headers: {
            "content-type": mimeType,
            "content-length": String(bytes.byteLength),
          },
          body: /** @type {BodyInit} */ (bytes),
          signal: combinedSignal,
        });
        if (res.ok) return res;
        let parsed = null;
        try { parsed = await res.json(); } catch { /* ignore */ }
        const code = typeof parsed?.error === "string" ? parsed.error : `http-${res.status}`;
        if (res.status !== 409 || code !== "in-flight") {
          throw new PlenaryError(`${label} PUT failed (${res.status} ${code})`, { code, status: res.status, details: parsed });
        }
        await abortable(new Promise(resolve => { setTimeout(() => resolve(undefined), wait); }), combinedSignal);
      }
    } catch (err) {
      if (signal?.aborted) throw new PlenaryError("request cancelled", { code: "cancelled" });
      if (timeoutSig.aborted) throw new PlenaryError(`${label} PUT timed out after ${timeoutMs}ms`, { code: "timeout" });
      if (err instanceof PlenaryError) throw err;
      throw new PlenaryError(`${label} PUT failed: ${err?.message ?? err}`, { code: "network-error" });
    }
  }
  return putBlob;
}
