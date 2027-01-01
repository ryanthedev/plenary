// @ts-check
// Driving HTTP adapter for the versioned Public REST API (#27):
//   GET    /api/v1/boards
//   POST   /api/v1/boards
//   GET    /api/v1/boards/:id
//   GET/POST /api/v1/boards/:id/ai-runs
//   POST   /api/v1/boards/:id/ai-runs/:runId/revert
//   GET    /api/v1/webhooks
//   POST   /api/v1/webhooks
//   DELETE /api/v1/webhooks/:id
//
// Enforces scoped Bearer token auth, per-token token-bucket rate limiting
// (429 + Retry-After), and consistent JSON error envelopes.

import {
  createRateLimiter,
  generateWebhookSecret,
  validateWebhookSubscription,
} from "../../core/webhooks.js";
import { PublicError } from "../../core/public-api.js";
import { AdminError } from "../../core/admin/boards.js";
import { isId } from "../../core/ids.js";

const DEFAULT_MAX_BODY_BYTES = 64 * 1024;
const DEFAULT_RATE_CAPACITY = 60;
const DEFAULT_RATE_REFILL_PER_SEC = 1;
const MAX_BOARD_TITLE_LENGTH = 200;

/**
 * @typedef {{
 *   tokenId?: string,
 *   boardScope?: string|null,
 *   tenant: string,
 *   user: string,
 *   scopes?: readonly string[],
 *   session?: import("../../ports/idp.js").Identity,
 * }} ApiTokenPrincipal
 */

/**
 * @typedef {{
 *   id: string,
 *   title: string,
 *   tenant?: string,
 *   space?: string | null,
 *   createdAt?: number | string,
 *   updatedAt?: number | string,
 * }} ApiBoardRecord
 */

/**
 * @typedef {{
 *   id: string,
 *   url: string,
 *   events: readonly import("../../core/webhooks.js").WebhookEventType[],
 *   secret?: string,
 *   active?: boolean,
 *   createdAt?: number | string,
 * }} ApiWebhookRecord
 */

/**
 * @param {number} status
 * @param {object} body
 * @param {Record<string, string>} [extraHeaders]
 * @returns {Response}
 */
function json(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...extraHeaders,
    },
  });
}

/**
 * @param {number} status
 * @param {string} code
 * @param {string} message
 * @param {Record<string, string>} [extraHeaders]
 * @param {Record<string, any>} [extraFields]
 * @returns {Response}
 */
function errorResponse(status, code, message, extraHeaders = {}, extraFields = {}) {
  return json(status, { error: { code, message, ...extraFields } }, extraHeaders);
}

/**
 * Extract a Bearer token from the Authorization header, or null.
 * @param {Request} req
 * @returns {string | null}
 */
function extractBearerToken(req) {
  const raw = req.headers.get("authorization");
  if (!raw) return null;
  const m = /^Bearer\s+(\S+)$/i.exec(raw.trim());
  return m ? m[1] : null;
}

/**
 * Check whether the principal holds `requiredScope` (or wildcard `"*"`).
 * @param {ApiTokenPrincipal} principal
 * @param {string} requiredScope
 * @returns {boolean}
 */
function hasScope(principal, requiredScope) {
  if (!Array.isArray(principal?.scopes)) return false;
  return principal.scopes.includes("*") || principal.scopes.includes(requiredScope);
}

/**
 * Strip `secret` from a webhook record for safe listing.
 * @param {ApiWebhookRecord} sub
 */
function publicWebhookView(sub) {
  return {
    id: sub.id,
    url: sub.url,
    events: [...sub.events],
    active: sub.active !== false,
    ...(sub.createdAt !== undefined ? { createdAt: sub.createdAt } : {}),
  };
}

/**
 * Read and parse a JSON request body within `maxBytes`.
 * @param {Request} req
 * @param {number} maxBytes
 * @returns {Promise<{ ok: boolean, value?: any, status?: number, code?: string, message?: string }>}
 */
async function readJsonBody(req, maxBytes) {
  const lenHeader = req.headers.get("content-length");
  if (lenHeader && /^\d+$/.test(lenHeader) && Number(lenHeader) > maxBytes) {
    return { ok: false, status: 413, code: "payload-too-large", message: "request body exceeds size limit" };
  }
  const reader = req.body?.getReader();
  const decoder = new TextDecoder();
  let text = "", size = 0;
  while (reader) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return { ok:false,status:413,code:"payload-too-large",message:"request body exceeds size limit" };
    }
    text += decoder.decode(chunk.value,{stream:true});
  }
  text += decoder.decode();
  if (!text.trim()) {
    return { ok: false, status: 400, code: "bad-json", message: "request body must be valid JSON" };
  }
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, status: 400, code: "bad-json", message: "request body must be valid JSON" };
  }
}

/**
 * Build the driving HTTP route handler for `/api/v1/*`.
 *
 * @param {{
 *   verifySession?: (token: string) => Promise<import("../../ports/idp.js").Identity | null>,
 *   verifyApiToken: (token: string) => Promise<ApiTokenPrincipal | null> | ApiTokenPrincipal | null,
 *   boards: {
 *     list(principal: ApiTokenPrincipal): Promise<readonly ApiBoardRecord[]> | readonly ApiBoardRecord[],
 *     create(principal: ApiTokenPrincipal, input: { title: string, space?: string }): Promise<ApiBoardRecord> | ApiBoardRecord,
 *     get(principal: ApiTokenPrincipal, boardId: string): Promise<ApiBoardRecord | null> | ApiBoardRecord | null,
 *   },
 *   webhooks: {
 *     list(principal: ApiTokenPrincipal): Promise<readonly ApiWebhookRecord[]> | readonly ApiWebhookRecord[],
 *     create(principal: ApiTokenPrincipal, input: { url: string, events: import("../../core/webhooks.js").WebhookEventType[], secret: string, active: boolean }): Promise<ApiWebhookRecord> | ApiWebhookRecord,
 *     update?(principal: ApiTokenPrincipal, webhookId: string, patch: unknown): Promise<ApiWebhookRecord | null> | ApiWebhookRecord | null,
 *     test?(principal: ApiTokenPrincipal, webhookId: string): Promise<{ ok: boolean, status: number|null, durationMs: number, attempts: number, error: string|null } | null>,
 *     deliveries?(principal: ApiTokenPrincipal, webhookId: string, opts?: { limit?: number }): Promise<readonly Record<string, unknown>[] | null>,
 *     remove(principal: ApiTokenPrincipal, webhookId: string): Promise<boolean> | boolean,
 *   },
 *   admin?:(principal:ApiTokenPrincipal)=>Promise<boolean>,
 *   runs?:ReturnType<typeof import("../../core/public-api.js").publicServices>["runs"],
 *   tokens?:ReturnType<typeof import("../../core/public-api.js").publicServices>["tokens"],
 *   rateLimit?: { capacity?: number, refillPerSec?: number },
 *   clock?: () => number,
 *   maxBodyBytes?: number,
 * }} opts
 */
export function publicApiRoutes({
  verifyApiToken, verifySession, admin, runs, tokens,
  boards,
  webhooks,
  rateLimit = {},
  clock = () => Date.now(),
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
}) {
  const limiter = createRateLimiter({
    capacity: rateLimit.capacity ?? DEFAULT_RATE_CAPACITY,
    refillPerSec: rateLimit.refillPerSec ?? DEFAULT_RATE_REFILL_PER_SEC,
    clock,
  });

  /**
   * Handle an incoming request if it targets `/api/v1/*`, otherwise return `undefined`.
   * @param {Request} req
   * @param {URL} [parsedUrl]
   * @returns {Promise<Response | undefined>}
   */
  async function route(req, parsedUrl) {
    const url = parsedUrl ?? new URL(req.url);
    const path = url.pathname;
    if (!path.startsWith("/api/v1/")) return undefined;

    const token = extractBearerToken(req);
    if (!token) {
      return errorResponse(401, "unauthorized", "missing or malformed Bearer token", {
        "www-authenticate": 'Bearer realm="plenary-api"',
      });
    }

    const journal = /^\/api\/v1\/boards\/([^/]+)\/ai-runs(?:\/([^/]+)\/revert)?$/.exec(path);
    const isTokenRoute = path === "/api/v1/tokens" || /^\/api\/v1\/tokens\/[^/]+$/.test(path);
    const isWebhookRoute = path === "/api/v1/webhooks" || path.startsWith("/api/v1/webhooks/");
    const principal = await verifyApiToken(token);
    const sessionRoute = (Boolean(journal) && Boolean(runs) && (journal[2] ? req.method === "POST" : (req.method === "GET" || req.method === "POST")))
      || (isTokenRoute && Boolean(tokens))
      || (isWebhookRoute && Boolean(tokens));
    const session = !principal && sessionRoute ? await verifySession?.(token) : null;
    if (!principal && !session) {
      return errorResponse(401, "unauthorized", "invalid or expired API token", {
        "www-authenticate": 'Bearer realm="plenary-api"',
      });
    }

    const rateKey = session ? `user:${session.user}` : principal.tokenId ? `id:${principal.tokenId}` : `tok:${token}`;
    const rl = limiter.consume(rateKey, 1);
    /** @type {Record<string, string>} */
    const rateHeaders = {
      "x-ratelimit-limit": String(rl.limit),
      "x-ratelimit-remaining": String(rl.remaining),
      "x-ratelimit-reset": String(Math.ceil(rl.resetAtMs / 1000)),
    };

    if (!rl.allowed) {
      return errorResponse(
        429,
        "rate-limited",
        "API rate limit exceeded; retry later",
        { ...rateHeaders, "retry-after": String(rl.retryAfterSec) },
        { retryAfterSec: rl.retryAfterSec },
      );
    }

    const scoped = principal?.boardScope != null;
    if (isWebhookRoute && !session) {
      if (scoped || (admin && !(await admin(principal))))
        return errorResponse(403, "forbidden", "tenant admin required", rateHeaders);
    }
    if (scoped && path === "/api/v1/boards" && req.method === "POST")
      return errorResponse(403,"forbidden","board token cannot create boards",rateHeaders);
    const target = /^\/api\/v1\/boards\/([^/]+)/.exec(path);
    if (target && scoped && decodeURIComponent(target[1]) !== principal.boardScope)
      return errorResponse(404,"not-found","board not found",rateHeaders);

    if (runs && journal) {
      const board = decodeURIComponent(journal[1]), id = journal[2] && decodeURIComponent(journal[2]);
      if (!isId(board) || (id && !isId(id))) return errorResponse(400,"bad-id","invalid id",rateHeaders);
      const read = req.method === "GET" && !id;
      if (!read && req.method !== "POST") return errorResponse(405,"method-not-allowed","method not allowed",rateHeaders);
      const scope = read ? "ai-runs:read" : "ai-runs:write";
      if (!session && !hasScope(principal,scope)) return errorResponse(403,"insufficient-scope","missing required scope: "+scope,rateHeaders);
      const caller = session ? await runs.forSession(session, board) : principal;
      if (read) {
        const limit = Number(url.searchParams.get("limit") ?? 50);
        const offset = Number(url.searchParams.get("offset") ?? 0);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000 || !Number.isSafeInteger(offset) || offset < 0)
          return errorResponse(400,"bad-page","invalid limit or offset",rateHeaders);
        const items = await runs.list(caller, board, limit, offset);
        if (!session) return json(200, { runs: items }, rateHeaders);
        return json(200, {
          runs: items.map(({ inverseOps: _inverseOps, ...meta }) => meta),
          aiAvailable: await runs.aiAvailable(caller),
        }, rateHeaders);
      }
      if (id) return json(200,{revertedAt:await runs.revert(caller,board,id)},rateHeaders);
      const body = await readJsonBody(req,maxBodyBytes);
      if (!body.ok) return errorResponse(body.status,body.code,body.message,rateHeaders);
      return json(201,{run:await runs.create(caller,board,body.value)},rateHeaders);
    }

    // ---- /api/v1/tokens and /api/v1/tokens/:id ----
    if (tokens && isTokenRoute) {
      const tokenMatch = /^\/api\/v1\/tokens\/([^/]+)$/.exec(path);
      if (!tokenMatch && req.method !== "GET" && req.method !== "POST") {
        return errorResponse(405, "method-not-allowed", "method not allowed", { ...rateHeaders, allow: "GET, POST" });
      }
      if (tokenMatch && req.method !== "DELETE") {
        return errorResponse(405, "method-not-allowed", "method not allowed", { ...rateHeaders, allow: "DELETE" });
      }
      if (!session) {
        if (scoped || (admin && !(await admin(principal)))) {
          return errorResponse(403, "forbidden", "tenant admin required", rateHeaders);
        }
        const reqScope = req.method === "GET" ? "tokens:read" : "tokens:write";
        if (!hasScope(principal, reqScope)) {
          return errorResponse(403, "insufficient-scope", "missing required scope: " + reqScope, rateHeaders);
        }
      }
      if (!tokenMatch && req.method === "GET") {
        const requestedTenant = url.searchParams.get("tenant") || null;
        const caller = session ? await tokens.forSession(session, requestedTenant) : principal;
        if (!session && requestedTenant && requestedTenant !== principal.tenant) {
          return errorResponse(403, "forbidden", "cross-tenant access denied", rateHeaders);
        }
        const filterUser = url.searchParams.get("user") || null;
        const items = await tokens.list(caller, { user: filterUser });
        return json(200, { tokens: items }, rateHeaders);
      }
      if (!tokenMatch && req.method === "POST") {
        const parsed = await readJsonBody(req, maxBodyBytes);
        if (!parsed.ok) return errorResponse(parsed.status, parsed.code, parsed.message, rateHeaders);
        const body = parsed.value;
        const requestedTenant = body && typeof body === "object" && typeof body.tenant === "string" ? body.tenant : null;
        const caller = session ? await tokens.forSession(session, requestedTenant) : principal;
        if (!session && requestedTenant && requestedTenant !== principal.tenant) {
          return errorResponse(403, "forbidden", "cross-tenant access denied", rateHeaders);
        }
        const created = await tokens.create(caller, body);
        return json(201, created, rateHeaders);
      }
      if (tokenMatch && req.method === "DELETE") {
        const tokenId = decodeURIComponent(tokenMatch[1]);
        if (!isId(tokenId)) {
          return errorResponse(400, "bad-id", "invalid token id", rateHeaders);
        }
        const requestedTenant = url.searchParams.get("tenant") || null;
        const caller = session ? await tokens.forSession(session, requestedTenant) : principal;
        if (!session && requestedTenant && requestedTenant !== principal.tenant) {
          return errorResponse(403, "forbidden", "cross-tenant access denied", rateHeaders);
        }
        const removed = await tokens.revoke(caller, tokenId);
        if (!removed) {
          return errorResponse(404, "not-found", "token not found", rateHeaders);
        }
        return json(200, { deleted: true, id: tokenId }, rateHeaders);
      }
    }

    // ---- /api/v1/boards ----
    if (path === "/api/v1/boards") {
      if (req.method === "GET") {
        if (!hasScope(principal, "boards:read")) {
          return errorResponse(403, "insufficient-scope", "missing required scope: boards:read", rateHeaders);
        }
        const items = await boards.list(principal);
        return json(200, { boards: items }, rateHeaders);
      }
      if (req.method === "POST") {
        if (!hasScope(principal, "boards:write")) {
          return errorResponse(403, "insufficient-scope", "missing required scope: boards:write", rateHeaders);
        }
        const parsed = await readJsonBody(req, maxBodyBytes);
        if (!parsed.ok) return errorResponse(parsed.status, parsed.code, parsed.message, rateHeaders);
        const body = parsed.value;
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          return errorResponse(400, "bad-request", "body must be a JSON object", rateHeaders);
        }
        const title = typeof body.title === "string" ? body.title.trim() : "";
        if (!title || title.length > MAX_BOARD_TITLE_LENGTH) {
          return errorResponse(400, "bad-title", `title must be 1-${MAX_BOARD_TITLE_LENGTH} characters`, rateHeaders);
        }
        const space = typeof body.space === "string" && body.space.trim() ? body.space.trim() : undefined;
        const created = await boards.create(principal, { title, ...(space ? { space } : {}) });
        return json(201, { board: created }, rateHeaders);
      }
      return errorResponse(405, "method-not-allowed", "method not allowed", { ...rateHeaders, allow: "GET, POST" });
    }

    // ---- /api/v1/boards/:id ----
    const boardMatch = /^\/api\/v1\/boards\/([^/]+)$/.exec(path);
    if (boardMatch) {
      if (req.method !== "GET") {
        return errorResponse(405, "method-not-allowed", "method not allowed", { ...rateHeaders, allow: "GET" });
      }
      if (!hasScope(principal, "boards:read")) {
        return errorResponse(403, "insufficient-scope", "missing required scope: boards:read", rateHeaders);
      }
      const boardId = decodeURIComponent(boardMatch[1]);
      if (!isId(boardId)) {
        return errorResponse(400, "bad-id", "invalid board id", rateHeaders);
      }
      const board = await boards.get(principal, boardId);
      if (!board) {
        return errorResponse(404, "not-found", "board not found", rateHeaders);
      }
      return json(200, { board }, rateHeaders);
    }

    /** Resolve tenant-admin caller for /api/v1/webhooks* (session or API token). */
    const webhookCaller = async (requestedTenant = null) => {
      if (session) {
        const caller = await tokens.forSession(session, requestedTenant);
        if (admin && !(await admin(caller))) throw new PublicError(403, "forbidden");
        return caller;
      }
      if (requestedTenant && requestedTenant !== principal.tenant) throw new PublicError(403, "forbidden");
      return principal;
    };

    // ---- /api/v1/webhooks ----
    if (path === "/api/v1/webhooks") {
      if (req.method === "GET") {
        if (!session && !hasScope(principal, "webhooks:read")) {
          return errorResponse(403, "insufficient-scope", "missing required scope: webhooks:read", rateHeaders);
        }
        const caller = await webhookCaller(url.searchParams.get("tenant") || null);
        const items = await webhooks.list(caller);
        return json(200, { webhooks: items.map(publicWebhookView) }, rateHeaders);
      }
      if (req.method === "POST") {
        if (!session && !hasScope(principal, "webhooks:write")) {
          return errorResponse(403, "insufficient-scope", "missing required scope: webhooks:write", rateHeaders);
        }
        const parsed = await readJsonBody(req, maxBodyBytes);
        if (!parsed.ok) return errorResponse(parsed.status, parsed.code, parsed.message, rateHeaders);
        const requestedTenant = parsed.value && typeof parsed.value === "object" && typeof parsed.value.tenant === "string" ? parsed.value.tenant : null;
        const caller = await webhookCaller(requestedTenant);
        const check = validateWebhookSubscription(parsed.value);
        if (!check.ok) {
          return errorResponse(400, check.code, check.message, rateHeaders);
        }
        const secret = check.value.secret ?? generateWebhookSecret();
        const created = await webhooks.create(caller, {
          url: check.value.url,
          events: check.value.events,
          secret,
          active: check.value.active,
        });
        return json(
          201,
          {
            webhook: {
              ...publicWebhookView(created),
              secret: created.secret,
            },
          },
          rateHeaders,
        );
      }
      return errorResponse(405, "method-not-allowed", "method not allowed", { ...rateHeaders, allow: "GET, POST" });
    }

    // ---- /api/v1/webhooks/:id/test ----
    const webhookTestMatch = /^\/api\/v1\/webhooks\/([^/]+)\/test$/.exec(path);
    if (webhookTestMatch && typeof webhooks.test === "function") {
      if (req.method !== "POST") {
        return errorResponse(405, "method-not-allowed", "method not allowed", { ...rateHeaders, allow: "POST" });
      }
      if (!session && !hasScope(principal, "webhooks:write")) {
        return errorResponse(403, "insufficient-scope", "missing required scope: webhooks:write", rateHeaders);
      }
      const webhookId = decodeURIComponent(webhookTestMatch[1]);
      if (!isId(webhookId)) {
        return errorResponse(400, "bad-id", "invalid webhook id", rateHeaders);
      }
      const caller = await webhookCaller(url.searchParams.get("tenant") || null);
      const outcome = await webhooks.test(caller, webhookId);
      if (!outcome) {
        return errorResponse(404, "not-found", "webhook not found", rateHeaders);
      }
      return json(200, { delivery: outcome }, rateHeaders);
    }

    // ---- /api/v1/webhooks/:id/deliveries ----
    const webhookDeliveriesMatch = /^\/api\/v1\/webhooks\/([^/]+)\/deliveries$/.exec(path);
    if (webhookDeliveriesMatch && typeof webhooks.deliveries === "function") {
      if (req.method !== "GET") {
        return errorResponse(405, "method-not-allowed", "method not allowed", { ...rateHeaders, allow: "GET" });
      }
      if (!session && !hasScope(principal, "webhooks:read")) {
        return errorResponse(403, "insufficient-scope", "missing required scope: webhooks:read", rateHeaders);
      }
      const webhookId = decodeURIComponent(webhookDeliveriesMatch[1]);
      if (!isId(webhookId)) {
        return errorResponse(400, "bad-id", "invalid webhook id", rateHeaders);
      }
      const rawLimit = url.searchParams.get("limit");
      const limit = rawLimit == null ? 50 : Number(rawLimit);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
        return errorResponse(400, "bad-page", "limit must be an integer between 1 and 50", rateHeaders);
      }
      const caller = await webhookCaller(url.searchParams.get("tenant") || null);
      const items = await webhooks.deliveries(caller, webhookId, { limit });
      if (!items) {
        return errorResponse(404, "not-found", "webhook not found", rateHeaders);
      }
      return json(200, { deliveries: items }, rateHeaders);
    }

    // ---- /api/v1/webhooks/:id ----
    const webhookMatch = /^\/api\/v1\/webhooks\/([^/]+)$/.exec(path);
    if (webhookMatch) {
      if (req.method === "PATCH" && typeof webhooks.update === "function") {
        if (!session && !hasScope(principal, "webhooks:write")) {
          return errorResponse(403, "insufficient-scope", "missing required scope: webhooks:write", rateHeaders);
        }
        const webhookId = decodeURIComponent(webhookMatch[1]);
        if (!isId(webhookId)) {
          return errorResponse(400, "bad-id", "invalid webhook id", rateHeaders);
        }
        const parsed = await readJsonBody(req, maxBodyBytes);
        if (!parsed.ok) return errorResponse(parsed.status, parsed.code, parsed.message, rateHeaders);
        const requestedTenant = parsed.value && typeof parsed.value === "object" && typeof parsed.value.tenant === "string"
          ? parsed.value.tenant
          : (url.searchParams.get("tenant") || null);
        const caller = await webhookCaller(requestedTenant);
        const updated = await webhooks.update(caller, webhookId, parsed.value);
        if (!updated) {
          return errorResponse(404, "not-found", "webhook not found", rateHeaders);
        }
        return json(
          200,
          {
            webhook: {
              ...publicWebhookView(updated),
              ...(updated.secret !== undefined ? { secret: updated.secret } : {}),
            },
          },
          rateHeaders,
        );
      }
      if (req.method !== "DELETE") {
        return errorResponse(405, "method-not-allowed", "method not allowed", { ...rateHeaders, allow: "PATCH, DELETE" });
      }
      if (!session && !hasScope(principal, "webhooks:write")) {
        return errorResponse(403, "insufficient-scope", "missing required scope: webhooks:write", rateHeaders);
      }
      const webhookId = decodeURIComponent(webhookMatch[1]);
      if (!isId(webhookId)) {
        return errorResponse(400, "bad-id", "invalid webhook id", rateHeaders);
      }
      const caller = await webhookCaller(url.searchParams.get("tenant") || null);
      const removed = await webhooks.remove(caller, webhookId);
      if (!removed) {
        return errorResponse(404, "not-found", "webhook not found", rateHeaders);
      }
      return json(200, { deleted: true, id: webhookId }, rateHeaders);
    }

    return errorResponse(404, "not-found", "unknown API v1 route", rateHeaders);
  }

  /** @param {Request} req @param {URL} [url] */
  async function handle(req,url) {
    try { return await route(req,url); }
    catch (err) {
      if (err instanceof PublicError) return errorResponse(err.status,err.code,err.message);
      if (err instanceof AdminError) return errorResponse(err.code === "bad-request" ? 400 : 403,err.code,err.message);
      if (err instanceof URIError) return errorResponse(400,"bad-id","invalid id");
      return errorResponse(503,"unavailable","API unavailable");
    }
  }
  return { handle, limiter };
}
