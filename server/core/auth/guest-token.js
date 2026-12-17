// @ts-check
// HMAC-signed scoped guest tokens for anonymous share links and the public playground.
// Pure WebCrypto core (zero bare package imports).
//
// Format: gst1.<payload>.<mac>
//   payload = base64url(JSON { v: 1, u, n, b, t, r, l, p, nd, iat, exp })
//   mac     = base64url(HMAC-SHA256(key, "gst1." + payload))
//
// Security invariants:
//   - Strictly scoped to one `{ board, tenant }` and one link/playground source.
//   - Identity user always has the `guest:` prefix and `email: null`, `domain: null`.
//   - Role is restricted to LINK_ROLES (never "owner"); guests never hold `share`, `move`, or admin powers.
//   - Domain-separated HMAC prefix `"gst1."` never verifies as `s1.`, `x1.`, `snap1.`, `blob1.`, or `emb1.`.

import { b64url, unb64url, utf8, fromUtf8, randomId, LINK_ROLES } from "./util.js";
import { isId } from "../ids.js";

export const GUEST_TOKEN_PREFIX = "gst1.";
export const GUEST_USER_PREFIX = "guest:";
export const DEFAULT_GUEST_TTL_SEC = 2 * 3600;
export const MAX_GUEST_TTL_SEC = 24 * 3600;
const MAX_TOKEN_CHARS = 2048;

/**
 * @typedef {{
 *   board: string,
 *   tenant: string,
 *   role: "viewer" | "commenter" | "annotator" | "editor",
 *   linkId: string | null,
 *   playground: boolean,
 *   noDownload: boolean,
 * }} GuestScope
 */

/**
 * @typedef {import("../../ports/idp.js").Session & { guest?: GuestScope }} GuestSession
 */

/** True when an identity represents an ephemeral anonymous guest. */
export function isGuestIdentity(identity) {
  return Boolean(identity && typeof identity.user === "string" && identity.user.startsWith(GUEST_USER_PREFIX));
}

/** Generate a friendly ephemeral guest identity (`guest:<id>`, `Guest ####`). */
export function newGuestIdentity(name = null) {
  const id = randomId(12);
  const num = (parseInt(id.slice(0, 4), 36) % 9000) + 1000;
  const cleanName = typeof name === "string" && name.trim()
    ? name.trim().slice(0, 40)
    : `Guest ${num}`;
  return { user: `${GUEST_USER_PREFIX}${id}`, name: cleanName, email: null, domain: null };
}

/**
 * Create a mint/verify service for HMAC-SHA256 scoped guest tokens.
 * @param {{ key: Uint8Array | string, ttlSec?: number, now?: () => number }} opts
 */
export async function createGuestTokens({ key, ttlSec = DEFAULT_GUEST_TTL_SEC, now = Date.now }) {
  const raw = typeof key === "string" ? utf8(key) : key;
  if (!(raw instanceof Uint8Array) || raw.length < 32) {
    throw new TypeError("guest-token: key must be at least 32 bytes");
  }
  if (!Number.isInteger(ttlSec) || ttlSec <= 0 || ttlSec > MAX_GUEST_TTL_SEC) {
    throw new TypeError(`guest-token: ttlSec must be an integer in [1, ${MAX_GUEST_TTL_SEC}]`);
  }
  const macKey = await crypto.subtle.importKey(
    "raw",
    /** @type {BufferSource} */ (raw),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );

  return {
    /**
     * Mint a signed guest token scoped strictly to one board.
     * @param {{
     *   board: string,
     *   tenant: string,
     *   role: string,
     *   linkId?: string | null,
     *   playground?: boolean,
     *   noDownload?: boolean,
     *   user?: string,
     *   name?: string | null,
     *   ttlSec?: number,
     * }} input
     */
    async mint({ board, tenant, role, linkId = null, playground = false, noDownload = false, user, name = null, ttlSec: overrideTtl }) {
      if (!isId(board)) throw new TypeError("guest-token: invalid board id");
      if (!isId(tenant)) throw new TypeError("guest-token: invalid tenant id");
      if (!LINK_ROLES.includes(/** @type {any} */ (role))) throw new TypeError("guest-token: invalid role");
      if (linkId !== null && (typeof linkId !== "string" || !linkId || linkId.length > 128)) {
        throw new TypeError("guest-token: invalid linkId");
      }
      if (!playground && !linkId) {
        throw new TypeError("guest-token: must be bound to a linkId or playground");
      }
      const ttl = overrideTtl ?? ttlSec;
      if (!Number.isInteger(ttl) || ttl <= 0 || ttl > MAX_GUEST_TTL_SEC) {
        throw new TypeError(`guest-token: ttlSec must be an integer in [1, ${MAX_GUEST_TTL_SEC}]`);
      }
      const gen = newGuestIdentity(name);
      const sub = typeof user === "string" && user.startsWith(GUEST_USER_PREFIX) && user.length <= 80 ? user : gen.user;
      const displayName = typeof name === "string" && name.trim() ? name.trim().slice(0, 40) : gen.name;
      const iat = Math.floor(now() / 1000);
      const exp = iat + ttl;
      const payload = b64url(utf8(JSON.stringify({
        v: 1,
        u: sub,
        n: displayName,
        b: board,
        t: tenant,
        r: role,
        l: linkId,
        p: Boolean(playground),
        nd: Boolean(noDownload),
        iat,
        exp,
      })));
      const mac = b64url(await crypto.subtle.sign("HMAC", macKey, utf8(GUEST_TOKEN_PREFIX + payload)));
      return {
        token: `${GUEST_TOKEN_PREFIX}${payload}.${mac}`,
        user: sub,
        name: displayName,
        exp,
      };
    },

    /**
     * Verify a `gst1.` guest token offline. Returns a GuestSession or null (never throws).
     * @param {unknown} token
     * @returns {Promise<GuestSession | null>}
     */
    async verify(token) {
      if (typeof token !== "string" || token.length > MAX_TOKEN_CHARS || !token.startsWith(GUEST_TOKEN_PREFIX)) {
        return null;
      }
      const parts = token.split(".");
      if (parts.length !== 3 || parts[0] !== "gst1") return null;
      try {
        const bodyBytes = unb64url(parts[1]);
        const sigBytes = unb64url(parts[2]);
        if (b64url(bodyBytes) !== parts[1] || b64url(sigBytes) !== parts[2]) return null;
        const ok = await crypto.subtle.verify("HMAC", macKey, sigBytes, utf8(GUEST_TOKEN_PREFIX + parts[1]));
        if (!ok) return null;
        const c = JSON.parse(fromUtf8(bodyBytes));
        if (!c || typeof c !== "object" || c.v !== 1) return null;
        if (typeof c.u !== "string" || !c.u.startsWith(GUEST_USER_PREFIX) || c.u.length > 80) return null;
        if (!isId(c.b) || !isId(c.t)) return null;
        if (!LINK_ROLES.includes(c.r)) return null;
        if (c.l !== null && (typeof c.l !== "string" || !c.l || c.l.length > 128)) return null;
        if (!c.p && !c.l) return null;
        if (!Number.isInteger(c.exp) || Math.floor(now() / 1000) >= c.exp) return null;
        return {
          user: c.u,
          name: typeof c.n === "string" && c.n ? c.n.slice(0, 60) : "Guest",
          email: null,
          domain: null,
          exp: c.exp,
          guest: {
            board: c.b,
            tenant: c.t,
            role: c.r,
            linkId: c.l ?? null,
            playground: Boolean(c.p),
            noDownload: Boolean(c.nd),
          },
        };
      } catch {
        return null;
      }
    },
  };
}

/**
 * Resolve a guest identity's live role on `boardId` against current registry state.
 * Enforces board scoping, trashed-board checks, and live link revocation/expiry.
 * @param {GuestSession | null | undefined} identity
 * @param {string} boardId
 * @param {{ registry: import("../../ports/registry.js").Registry, playgroundBoard?: string | null, now?: () => number }} deps
 * @returns {Promise<"viewer" | "commenter" | "annotator" | "editor" | null>}
 */
export async function resolveGuestRole(identity, boardId, { registry, playgroundBoard = null, now = Date.now }) {
  const g = identity?.guest;
  if (!g || typeof boardId !== "string" || g.board !== boardId) return null;
  if (!LINK_ROLES.includes(g.role)) return null;
  const board = await registry.board(boardId);
  if (!board || board.trashedAt != null || board.tenant !== g.tenant) return null;
  if (g.playground) {
    if (!playgroundBoard || playgroundBoard !== boardId) return null;
    return g.role;
  }
  if (!g.linkId) return null;
  const link = await registry.link(g.linkId);
  if (!link || link.revoked || !link.allowAnonymous || link.board !== boardId) return null;
  if (link.expiresAt != null && now() >= link.expiresAt) return null;
  return LINK_ROLES.includes(/** @type {any} */ (link.role)) ? /** @type {any} */ (link.role) : null;
}
