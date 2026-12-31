// @ts-check
// Blob access (PROTOCOL.md § Blobs): the application service between the Blobs port and the two ways in. Core: it
// knows no HTTP, no socket and no adapter, only the Blobs port (server/blobs/port.js), a key and a clock.
//   url(tenant, board, sha1, verb)   a signed, 5-minute URL for one blob and one verb ("GET" | "PUT"); the gateway asks
//                                    for it after it has checked the connection's role.
//   put(token, bytes)                what `PUT /blobs/<token>` does: verify the token, reserve quota, store.
//   get(token)                       what `GET /blobs/<token>` does: verify the token, read.
//   recount(tenant)                  the tenant's cached usage is stale (the reaper deleted blobs): the next put reads usage() again.
// Both answer `{ ok: true, … }` or `{ ok: false, code }` (never throw for a client's mistake); the HTTP adapter
// (blob-http.js) turns a code into a status. Codes: bad-token, wrong-verb, too-large, bad-length, not-image,
// hash-mismatch, quota, not-found, unavailable.
//
// Token: base64url(payload) "." base64url(HMAC-SHA256(key, "b1." payload)); payload = JSON { tenant, board, sha1, verb,
// user?, exp (ms) }. The key is the deployment's (every gateway verifies every other gateway's URLs). The role is checked
// when the URL is asked for, never here: a URL is a bearer capability for its 5 minutes. Tenant, hash and verb come
// only from the verified payload, so nothing a caller sends can name another tenant's blob.
//
// Quota (per tenant, one count per node): the first put for a tenant reads `blobs.usage(tenant)`; after that the node
// adds what it stores. A put reserves its size before storing and gives it back after, so puts racing on one node
// can never go over the quota together. Other nodes' puts are invisible until this node restarts (PROTOCOL.md § Known
// limits). A blob the tenant already has costs nothing, even at the limit.

import { b64url, unb64url, utf8, fromUtf8 } from "./auth/util.js";
import { isId, isBlobKey, isSha256, PortError } from "./ids.js";
import { quietLogger } from "./log.js";
import { blobKind, videoKind, BLOB_MIME, MAX_BLOB_BYTES, MAX_VIDEO_BLOB_BYTES, MAX_AST_BLOB_BYTES } from "../ports/blobs.js";

export const TYPES = BLOB_MIME;
export const DEFAULT_QUOTA_BYTES = 10 * 1024 ** 3;
export const DEFAULT_CACHE_BYTES = 128 * 1024 * 1024;
export const URL_TTL_MS = 5 * 60_000;
const VERBS = ["GET", "PUT"];
const MAX_TOKEN_CHARS = 1024;

// A PortError from the adapter, as the code a client sees. Anything else is a bug or an outage: logged, "unavailable".
const CODES = { "too-large": "too-large", "hash-mismatch": "hash-mismatch", "not-image": "not-image", "bad-ast": "bad-ast", "bad-entry": "bad-length" };

/**
 * @param {{ blobs: { put: Function, get: Function, usage: Function }, key: Uint8Array, origin?: string,
 *           now?: () => number, quotaBytes?: number, cacheBytes?: number, ttlMs?: number, usageTtlMs?: number, log?: { error(msg: string, fields?: object): void } }} o
 *   usageTtlMs: a tenant's cached usage is read again when it is older than this (other nodes' puts and the reaper's deletes change it; default never, main.js passes the reap interval)
 *   cacheBytes: in-memory LRU read cache bound in total bytes (default 128 MiB; 0 disables)
 *   key: ≥ 32 bytes (derive it from the shared key; never the key itself). origin: where browsers reach this server
 *   (PUBLIC_URL, no trailing slash); "" (the default) makes every URL the path /blobs/<token>, which the client resolves
 *   against the origin it connected to.
 */
export function blobAccess({ blobs, key, origin = "", now = Date.now, quotaBytes = DEFAULT_QUOTA_BYTES, cacheBytes = DEFAULT_CACHE_BYTES, ttlMs = URL_TTL_MS, usageTtlMs = Infinity, log = quietLogger }) {
  if (!blobs || typeof blobs.put !== "function" || typeof blobs.get !== "function" || typeof blobs.usage !== "function") throw new TypeError("blobAccess needs a Blobs port (put, get, usage)");
  if (!(key instanceof Uint8Array) || key.length < 32) throw new TypeError("blobAccess: key must be at least 32 bytes");
  if (typeof origin !== "string") throw new TypeError("blobAccess: origin must be a string");
  if (!Number.isFinite(quotaBytes) || quotaBytes < 0) throw new TypeError("blobAccess: quotaBytes must be a number ≥ 0");
  if (!Number.isSafeInteger(cacheBytes) || cacheBytes < 0) throw new TypeError("blobAccess: cacheBytes must be a non-negative integer");
  const mac = crypto.subtle.importKey("raw", /** @type {BufferSource} */ (key), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

  /** @type {Map<string, { used: number, reserved: number, ready: Promise<void> | null, at: number, seq: number, sinceRead: number, reading: boolean }>} at: when the last read of usage answered; seq: the newest read's number; sinceRead: bytes put while it was in flight */
  const tenants = new Map();

  /** @type {Map<string, { bytes: Uint8Array, type: string, kind: string }>} LRU keyed by `${tenant}/${sha1}`, oldest first */
  const cache = new Map();
  let cacheUsed = 0;
  /** @type {Map<string, Promise<{ ok: true, bytes: Uint8Array, type: string, kind: string } | { ok: false, code: string }>>} single-flight miss fetches keyed by `${tenant}/${sha1}` */
  const inFlight = new Map();
  /** @type {Map<string, number>} per-tenant invalidation generation bumped on recount(tenant) so an in-flight read cannot refill a cleared cache */
  const tenantGen = new Map();

  function cacheGet(k) {
    if (!cacheBytes) return null;
    const hit = cache.get(k);
    if (!hit) return null;
    cache.delete(k);
    cache.set(k, hit);
    return hit;
  }

  function cacheSet(k, entry) {
    const size = entry.bytes.byteLength;
    if (!cacheBytes || size > cacheBytes) return;
    const prev = cache.get(k);
    if (prev) { cacheUsed -= prev.bytes.byteLength; cache.delete(k); }
    while (cacheUsed + size > cacheBytes && cache.size > 0) {
      const oldest = /** @type {string} */ (cache.keys().next().value);
      const old = /** @type {{ bytes: Uint8Array }} */ (cache.get(oldest));
      cacheUsed -= old.bytes.byteLength;
      cache.delete(oldest);
    }
    cache.set(k, entry);
    cacheUsed += size;
  }

  /**
   * The signed claims of a token for `verb`, or { ok: false, code }.
   * @returns {Promise<{ ok: true, tenant: string, board: string, sha1: string, user: string | null } | { ok: false, code: string }>}
   */
  async function verify(token, verb) {
    if (typeof token !== "string" || token.length > MAX_TOKEN_CHARS) return { ok: false, code: "bad-token" };
    const parts = token.split(".");
    if (parts.length !== 2) return { ok: false, code: "bad-token" };
    let claims;
    try {
      const sig = unb64url(parts[1]), body = unb64url(parts[0]);
      // One spelling per token: the last base64 character carries unused bits that atob() ignores, so a token has several
      // spellings that all verify. Refuse all but the canonical one (the HTTP adapter's single-flight keys on the string).
      if (b64url(sig) !== parts[1] || b64url(body) !== parts[0]) return { ok: false, code: "bad-token" };
      if (!(await crypto.subtle.verify("HMAC", await mac, sig, utf8("b1." + parts[0])))) return { ok: false, code: "bad-token" };
      claims = JSON.parse(fromUtf8(body));
    } catch { return { ok: false, code: "bad-token" }; }
    const { tenant, board, sha1, exp } = claims ?? {};
    if (!isId(tenant) || !isId(board) || !isBlobKey(sha1) || !VERBS.includes(claims.verb) || !Number.isFinite(exp) || exp <= now()) return { ok: false, code: "bad-token" };
    if (claims.user !== undefined && (typeof claims.user !== "string" || !claims.user || claims.user.length > 128)) return { ok: false, code: "bad-token" };
    if (claims.verb !== verb) return { ok: false, code: "wrong-verb" };
    return { ok: true, tenant, board, sha1, user: claims.user ?? null };
  }

  /**
   * Read the tenant's usage once (concurrent first puts share one read); a failed read is tried again by the next put.
   * A put does NOT wait for the newest read when a recount supersedes the one it waited on: the count it then checks against is never too low
   * without that wait, because (1) a read never resets the count before it answers, (2) an answer is the count it saw PLUS every byte put while it
   * was in flight, (3) a superseded answer only ever raises the count (Math.max), and (4) every put adds its own bytes. The count may over-state, never under-state.
   */
  function seed(tenant) {
    let st = tenants.get(tenant);
    if (!st) tenants.set(tenant, st = { used: 0, reserved: 0, ready: null, at: 0, seq: 0, sinceRead: 0, reading: false });
    if (st.ready && !st.reading && st.at && now() - st.at >= usageTtlMs) st.ready = null;   // stale: another node (or the reaper) changed what the tenant stores
    if (!st.ready) {
      const seq = ++st.seq; st.sinceRead = 0; st.reading = true;
      st.ready = Promise.resolve(blobs.usage(tenant)).then(n => {
        if (seq === st.seq) { st.used = n + st.sinceRead; st.at = now(); st.reading = false; }
        else st.used = Math.max(st.used, n);
      }, err => {
        if (seq !== st.seq && st.ready) return st.ready;   // superseded: whoever waited on this read follows the current one (its failure, if any, is theirs)
        if (seq === st.seq) { st.ready = null; st.reading = false; }
        throw err;
      });
    }
    return st.ready.then(() => st);
  }

  /** @returns {{ ok: false, code: string }} */
  const unavailable = (what, tenant, err) => { log.error(`blob ${what} failed`, { tenant, code: err?.code, err }); return { ok: false, code: "unavailable" }; };

  /** @returns {Promise<{ ok: true, bytes: Uint8Array, type: string, kind: string } | { ok: false, code: string }>} */
  function fetchBlob(tenant, sha1) {
    const k = `${tenant}/${sha1}`;
    const hit = cacheGet(k);
    if (hit) return Promise.resolve({ ok: true, bytes: hit.bytes, type: hit.type, kind: hit.kind });
    const pending = inFlight.get(k);
    if (pending) return pending;
    const gen = tenantGen.get(tenant) ?? 0;
    /** @type {Promise<{ ok: true, bytes: Uint8Array, type: string, kind: string } | { ok: false, code: string }>} */
    const p = (async () => {
      try {
        const bytes = await blobs.get(tenant, sha1);
        if (!bytes) return /** @type {const} */ ({ ok: false, code: "not-found" });
        const kind = blobKind(bytes);
        if (!kind) return unavailable("get", tenant, new PortError("not-image", "a stored blob is not a supported image, video, or AST"));
        const entry = { bytes, type: TYPES[kind], kind };
        if ((tenantGen.get(tenant) ?? 0) === gen) cacheSet(k, entry);
        return /** @type {{ ok: true, bytes: Uint8Array, type: string, kind: string }} */ ({ ok: true, bytes, type: entry.type, kind });
      } catch (err) { return unavailable("get", tenant, err); }
    })().finally(() => { inFlight.delete(k); });
    inFlight.set(k, p);
    return p;
  }

  return {
    /** The tenant's quota count is stale (blobs were deleted): the next put reads `usage` again, and this tenant's cached read entries on this node are dropped. */
    recount(tenant) {
      tenantGen.set(tenant, (tenantGen.get(tenant) ?? 0) + 1);
      const st = tenants.get(tenant);
      if (st) st.ready = null;
      const prefix = `${tenant}/`;
      for (const [k, entry] of cache) {
        if (k.startsWith(prefix)) {
          cacheUsed -= entry.bytes.byteLength;
          cache.delete(k);
        }
      }
    },

    /** The claims of a token for `verb`, or { ok: false, code }: the HTTP adapter checks it before it reads a body. */
    verify,

    /** True when `token` is a valid GET token whose blob is currently in the in-memory read cache (no I/O, no LRU mutation). */
    async isCached(token) {
      if (!cacheBytes) return false;
      const v = await verify(token, "GET");
      if (!v.ok || "code" in v) return false;
      return cache.has(`${v.tenant}/${v.sha1}`);
    },

    /** Cache lookup for an already-verified (tenant, sha1); updates LRU recency on hit, returns null on miss. */
    peek(tenant, sha1) {
      const hit = cacheGet(`${tenant}/${sha1}`);
      return hit ? { ok: true, bytes: hit.bytes, type: hit.type, kind: hit.kind } : null;
    },

    /** Read for an already-verified (tenant, sha1), sharing an in-flight miss fetch when one is running. */
    getVerified: fetchBlob,

    /** Cache telemetry (used by tests/diagnostics). */
    cacheStats: () => ({ entries: cache.size, bytes: cacheUsed, maxBytes: cacheBytes }),

    /** A signed URL for (tenant, board, sha1, verb); `user` (the requester, a string) rides in the token so the HTTP side can cap one user's uploads. The caller has checked the role. */
    async url(tenant, board, sha1, verb, user = null) {
      if (!isId(tenant) || !isId(board) || !isBlobKey(sha1) || !VERBS.includes(verb)) throw new PortError("bad-id", "bad blob url scope");
      if (user !== null && (typeof user !== "string" || !user || user.length > 128)) throw new PortError("bad-id", "bad blob url user");
      const payload = b64url(utf8(JSON.stringify({ tenant, board, sha1, verb, ...(user !== null ? { user } : {}), exp: now() + ttlMs })));
      return `${origin}/blobs/${payload}.${b64url(await crypto.subtle.sign("HMAC", await mac, utf8("b1." + payload)))}`;
    },

    /** @returns {Promise<{ ok: true, created: boolean } | { ok: false, code: string }>} */
    async put(token, bytes) {
      const v = await verify(token, "PUT");
      if (!v.ok || "code" in v) return "code" in v ? v : { ok: false, code: "bad-token" };
      if (!(bytes instanceof Uint8Array) || !bytes.byteLength) return { ok: false, code: "bad-length" };
      const maxBytes = isSha256(v.sha1) ? MAX_AST_BLOB_BYTES : (videoKind(bytes) ? MAX_VIDEO_BLOB_BYTES : MAX_BLOB_BYTES);
      if (bytes.byteLength > maxBytes) return { ok: false, code: "too-large" };
      let st;
      try { st = await seed(v.tenant); } catch (err) { return unavailable("usage", v.tenant, err); }
      const n = bytes.byteLength;
      if (st.used + st.reserved + n > quotaBytes) {
        // Over, but a blob the tenant already holds costs nothing: look before refusing (rare: only at the limit).
        // Always reads the Blobs port directly, never the in-memory read cache.
        try { if (await blobs.get(v.tenant, v.sha1)) return { ok: true, created: false }; } catch (err) { return unavailable("get", v.tenant, err); }
        return { ok: false, code: "quota" };
      }
      st.reserved += n;
      try {
        const created = await blobs.put(v.tenant, v.sha1, bytes);
        if (created) { st.used += n; st.sinceRead += n; }   // always: a read that started before this write finished may not include it, and a count may over-state (until the next read) but never under-state
        return { ok: true, created: created !== false };
      } catch (err) {
        return CODES[err?.code] ? { ok: false, code: CODES[err.code] } : unavailable("put", v.tenant, err);
      } finally { st.reserved -= n; }
    },

    /** @returns {Promise<{ ok: true, bytes: Uint8Array, type: string, kind: string } | { ok: false, code: string }>} */
    async get(token) {
      const v = await verify(token, "GET");
      if (!v.ok || "code" in v) return "code" in v ? v : { ok: false, code: "bad-token" };
      return fetchBlob(v.tenant, v.sha1);
    },
  };
}
