// @ts-check
// The Auth port (PROTOCOL.md § Auth), and `authPort`, its one implementation: a composition over injected Verifier
// adapters (session.js, dev.js) and tenancy.js, importing no adapter. The only thing the gateway imports from
// server/auth. The Identity and Verifier types it uses live in idp-port.js.
//   verify(token) → Promise<{ user, name, email, domain, exp? } | null>   (a Session, idp-port.js; returned as the
//     verifier gave it, so `exp` reaches the gateway, which closes the connection then; dev tokens have none)
//   role(identity, board) → Promise<role | null>
//   access?(identity, board) → Promise<{ role: role | null, share: boolean, move: boolean }>   a hello's whole answer from one read: `share` = the identity holds members.manage here (the welcome's `can.share`), `move` = it holds `move` as a Unit member (`can.move`)
// The gateway awaits both (plus the board lookup) before it forwards a hello; the room sees only {user, role, client}.
// If § Auth changes shape, this file is the one to change.
//
// `verify` accepts a server session token (session.js) or, only when configured, a dev token (dev.js). It never
// accepts a Google ID token and never touches the network.
//
// Refusal vs outage (p5-fix): `null` means REFUSED (the gateway answers `auth`): a malformed, forged, expired or
// unknown token, a bad signature, an unknown board, no role. Infrastructure failures (a Registry that throws, a
// verifier that fails) are NOT refusals: they propagate, and the gateway answers `unavailable`. So verifiers and
// tenancy.role return null for "not mine / invalid" and let genuine failures escape; nothing here catches.

/**
 * The Auth port, as the gateway sees it.
 * @typedef {import("./idp.js").Identity} Identity
 * @typedef {import("./idp.js").Session} Session
 * @typedef {import("./idp.js").Verifier} Verifier
 * @typedef {{
 *   verify(token: unknown): Promise<Session|null>,
 *   role(id: Identity, board: string): Promise<string|null>,
 *   access?(id: Identity, board: string): Promise<{ role: string|null, share: boolean, move: boolean }>,
 *   rolesFor?(board: string, ids: Identity[]): Promise<Map<string, string|null>>,
 *   invalidate?(board: string, user?: string): void,
 * }} Auth
 */

/**
 * Intersect a live board role with an API token's scopes.
 * - `"*"`: keep live role unchanged
 * - `"boards:write"`: cap at permitted editing rights (`owner` -> `editor`, lower roles unchanged)
 * - `"boards:read"`: cap at `"viewer"`
 * - anything else: `null` (no board access)
 * @param {readonly string[]} scopes
 * @param {string|null} liveRole
 * @returns {string|null}
 */
export function capApiTokenRole(scopes, liveRole) {
  if (!liveRole || !Array.isArray(scopes)) return null;
  if (scopes.includes("*")) return liveRole;
  if (scopes.includes("boards:write")) return liveRole === "owner" ? "editor" : liveRole;
  if (scopes.includes("boards:read")) return "viewer";
  return null;
}

/** @param {any} id */
const apiIdentityKey = id => {
  const base = `${id.user}\n${id.email ?? ""}\n${id.domain ?? ""}${id.emailVerified === false ? "\n0" : ""}`;
  if (!id.apiToken) return base;
  const t = id.apiToken;
  return `${base}\napi:${t.tokenId}:${t.tenant}:${t.boardScope ?? ""}:${[...t.scopes].sort().join(",")}`;
};

/** @param {any} id */
const stripApiToken = id => {
  const { apiToken: _a, ...rest } = id;
  return rest;
};

/**
 * @typedef {{ tokenId: string, tenant: string, boardScope: string|null, scopes: readonly string[], expiresAt?: number|null }} ApiTokenClaims
 */

/**
 * @param {{ sessions?: Verifier, dev?: Verifier,
 *   guest?: {
 *     verify(token: unknown): Promise<(Session & { guest?: any })|null>,
 *     role(id: Identity & { guest?: any }, board: string): Promise<string|null>,
 *   } | null,
 *   apiTokens?: {
 *     verify(token: unknown): Promise<(Session & { apiToken?: ApiTokenClaims })|null>,
 *     check(id: Identity & { apiToken?: ApiTokenClaims }, board: string): Promise<boolean>,
 *   } | null,
 *   tenancy: {
 *     role(id: Identity, board: string): Promise<string|null>,
 *     access?(id: Identity, board: string): Promise<{ role: string|null, share: boolean, move: boolean }>,
 *     rolesFor?(board: string, ids: Identity[]): Promise<Map<string, string|null>>,
 *     invalidate?(board: string, user?: string): void,
 *   } }} deps
 * @returns {Auth}
 */
export function authPort({ sessions, dev, guest = null, apiTokens = null, tenancy }) {
  const verifiers = [sessions, guest, apiTokens, dev].filter(Boolean);
  const isGuest = id => Boolean(guest && id && typeof id === "object" && /** @type {any} */ (id).guest);
  const isApiToken = id => Boolean(apiTokens && id && typeof id === "object" && /** @type {any} */ (id).apiToken);
  return {
    async verify(token) {
      if (typeof token !== "string" || !token) return null;
      for (const v of verifiers) {
        const id = await v.verify(token);
        if (id) return id;
      }
      return null;
    },
    // null on refusal (bad identity, unknown board, no role); a Registry error rejects (→ `unavailable`).
    async role(identity, board) {
      if (isGuest(identity)) return guest.role(/** @type {any} */ (identity), board);
      if (isApiToken(identity)) {
        if (!(await apiTokens.check(/** @type {any} */ (identity), board))) return null;
        const live = await tenancy.role(stripApiToken(identity), board);
        return capApiTokenRole(/** @type {any} */ (identity).apiToken.scopes, live);
      }
      return tenancy.role(identity, board);
    },
    // The role plus `share`, from the same read (no second Registry read for the flag).
    async access(identity, board) {
      if (isGuest(identity)) return { role: await guest.role(/** @type {any} */ (identity), board), share: false, move: false };
      if (isApiToken(identity)) {
        if (!(await apiTokens.check(/** @type {any} */ (identity), board))) return { role: null, share: false, move: false };
        const base = stripApiToken(identity);
        const live = typeof tenancy.access === "function" ? await tenancy.access(base, board) : { role: await tenancy.role(base, board), share: false, move: false };
        const scopes = /** @type {any} */ (identity).apiToken.scopes;
        const role = capApiTokenRole(scopes, live.role);
        const full = Array.isArray(scopes) && scopes.includes("*");
        return { role, share: Boolean(role && full && live.share), move: Boolean(role && full && live.move) };
      }
      return typeof tenancy.access === "function" ? tenancy.access(identity, board) : { role: await tenancy.role(identity, board), share: false, move: false };
    },
    // p5-load: the batch (Map user → role|null, fresh) and the cache's invalidation, when the tenancy has them.
    ...(typeof tenancy.rolesFor === "function" ? {
      rolesFor: async (board, identities) => {
        const normal = [];
        const guests = [];
        const apiIds = [];
        for (const id of identities ?? []) {
          if (isGuest(id)) guests.push(id);
          else if (isApiToken(id)) apiIds.push(id);
          else normal.push(id);
        }
        const validApi = [];
        const invalidApi = [];
        for (const id of apiIds) {
          if (await apiTokens.check(/** @type {any} */ (id), board)) validApi.push(id);
          else invalidApi.push(id);
        }
        const baseList = [...normal, ...validApi.map(stripApiToken)];
        const baseOut = baseList.length ? await tenancy.rolesFor(board, baseList) : new Map();
        const out = new Map();
        for (const id of normal) {
          const k = apiIdentityKey(id);
          out.set(k, baseOut.get(k) ?? null);
        }
        for (const id of invalidApi) {
          out.set(apiIdentityKey(id), null);
        }
        for (const id of validApi) {
          const baseKey = apiIdentityKey(stripApiToken(id));
          const live = baseOut.get(baseKey) ?? null;
          out.set(apiIdentityKey(id), capApiTokenRole(/** @type {any} */ (id).apiToken.scopes, live));
        }
        for (const g of guests) {
          const k = `${g.user}\n\n`;
          out.set(k, await guest.role(/** @type {any} */ (g), board));
        }
        return out;
      },
    } : {}),
    ...(typeof tenancy.invalidate === "function" ? { invalidate: (board, user) => tenancy.invalidate(board, user) } : {}),
  };
}
