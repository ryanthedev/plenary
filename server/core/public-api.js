// @ts-check
import { createBoard, listBoards, liveAdmin } from "./admin/boards.js";
import { HOME, WEBHOOK_DELIVERIES_MAX } from "../ports/registry.js";
import { submitInverse, capturePostAiAst, resolveRevertOps } from "./ai-revert.js";
import { opProblem } from "../../packages/protocol/envelope.js";
import { isId } from "./ids.js";
import { WEBHOOK_EVENTS, generateWebhookSecret, validateWebhookUrl } from "./webhooks.js";

export const ALLOWED_API_SCOPES = Object.freeze([
  "*",
  "boards:read",
  "boards:write",
  "ai-runs:read",
  "ai-runs:write",
  "webhooks:read",
  "webhooks:write",
  "tokens:read",
  "tokens:write",
]);

const BOT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const MAX_TOKEN_NAME_LEN = 100;

/** @typedef {Pick<import("../ports/registry.js").ApiPrincipal,"tenant"|"user"> & {boardScope?:string|null,scopes?:readonly string[],session?:Identity}} Principal */
/** @typedef {import("../ports/registry.js").Registry} Registry */
/** @typedef {import("../ports/idp.js").Identity} Identity */

export class PublicError extends Error {
  /** @param {number} status @param {string} code */
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

/** @param {unknown} body */
function journalInput(body) {
  if (
    !body ||
    typeof body !== "object" ||
    !("summary" in body) ||
    typeof body.summary !== "string" ||
    !("inverseOps" in body) ||
    !Array.isArray(body.inverseOps) ||
    !body.inverseOps.length
  )
    return null;
  const triggerThreadId = "triggerThreadId" in body ? body.triggerThreadId : null;
  if (triggerThreadId != null && (typeof triggerThreadId !== "string" || !triggerThreadId || triggerThreadId.length > 64))
    return null;
  const inverseOps = [];
  for (const item of body.inverseOps) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const { stream, op } = item;
    if (opProblem({ stream, op, id: "check:1", sentAt: 0 })) return null;
    inverseOps.push({ stream, op });
  }
  return {
    summary: body.summary,
    triggerThreadId: typeof triggerThreadId === "string" ? triggerThreadId : null,
    inverseOps,
  };
}

/**
 * @param {{registry:Registry,tenancy:ReturnType<typeof import("./auth/tenancy.js").tenancy>,
 * spaces:ReturnType<typeof import("./auth/spaces.js").spaceService>,
 * bus:import("../ports/bus.js").Bus,open:(tenant:string,board:string)=>Promise<unknown>,
 * secrets:Awaited<ReturnType<typeof import("./webhooks.js").webhookSecrets>>|null,
 * delivery?:import("../ports/webhook-delivery.js").WebhookDeliveryPort|null,
 * store?:Pick<import("../ports/store.js").Store,"getCheckpoint"|"read"|"blobPend">|null,
 * blobs?:Pick<import("../ports/blobs.js").Blobs,"get"|"put">|null,
 * devIdentity:(user:string)=>Promise<Identity|null>,signal:AbortSignal}} deps
 */
export function publicServices({ registry, tenancy, spaces, bus, open, secrets, delivery = null, store = null, blobs = null, devIdentity, signal }) {
  /** @param {Principal} p @returns {Promise<Identity>} */
  async function identity(p) {
    if (p.session) return p.session;
    const row = await registry.memberState(p.tenant, p.user);
    if (row?.removed) throw new PublicError(403, "forbidden");
    const dev = await devIdentity(p.user);
    if (dev) return dev;
    // As in access.js, the directory records Unit members only. Its rows lack
    // the original hosted-domain claim, so represent membership by the primary domain.
    const domain = row ? (await registry.tenant(p.tenant))?.domain ?? null : null;
    return { user: p.user, name: row?.name ?? null, email: row?.email ?? null, domain };
  }
  /** @param {Principal} p @param {string} board */
  async function access(p, board) {
    const b = await registry.board(board);
    if (!b || b.tenant !== p.tenant || b.trashedAt != null || (p.boardScope != null && p.boardScope !== board)) return null;
    const role = await tenancy.role(await identity(p), board);
    return role ? { ...b, role } : null;
  }
  /** @param {Principal} p @param {string} board */
  async function editor(p, board) {
    const b = await access(p, board);
    if (!b) throw new PublicError(404, "not-found");
    if (b.role !== "editor" && b.role !== "owner") throw new PublicError(403, "forbidden");
    return b.role;
  }
  return {
    /** @param {string} token */
    verifyApiToken: (token) => registry.verifyApiToken(token),
    /** @param {Principal} p */
    async admin(p) {
      return liveAdmin(registry, await registry.tenant(p.tenant), await identity(p));
    },
    boards: {
      get: access,
      /** @param {Principal} p */
      async list(p) {
        if (p.boardScope != null) {
          const b = await access(p, p.boardScope);
          return b ? [b] : [];
        }
        const caller = await identity(p);
        const { boards } = await listBoards({ caller, tenant: p.tenant }, { registry });
        const direct = await registry.boardsForUser(p.user, caller.email, { at: Date.now() });
        const ids = [...new Set([...boards, ...direct].filter((b) => b.tenant === p.tenant).map((b) => b.id))];
        const result = [];
        for (let i = 0; i < ids.length; i += HOME.batch) {
          const live = await tenancy.accessMany(caller, ids.slice(i, i + HOME.batch));
          for (const { board, access } of live.values()) {
            if (board.tenant === p.tenant && access.ladder) result.push({ ...board, role: access.ladder });
          }
        }
        return result.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
      },
      /** @param {Principal} p @param {{title:string,space?:string}} input */
      async create(p, input) {
        const caller = await identity(p),
          tenant = p.tenant;
        const unit = await registry.tenant(tenant);
        if (!unit) throw new PublicError(403, "forbidden");
        if (unit.domain === null && (await liveAdmin(registry, unit, caller)))
          return createBoard({ caller, tenant, ...input }, { registry });
        const board = await spaces.createBoard(caller, { ...input, tenant });
        await registry.appendAudit({
          tenant,
          board: board.id,
          actor: p.user,
          action: "board.create",
          target: board.id,
          detail: { title: board.title },
          at: Date.now(),
        });
        return board;
      },
    },
    webhooks: {
      /** @param {Principal} p */
      async list(p) {
        return (await registry.listWebhooks(p.tenant)).map(({ id, url, events, active, createdAt }) => ({
          id,
          url,
          events,
          active,
          createdAt,
        }));
      },
      /** @param {Principal} p @param {{url:string,events:import("./webhooks.js").WebhookEventType[],secret:string,active:boolean}} input */
      async create(p, { secret, ...input }) {
        if (!secrets) throw new PublicError(503, "webhook-key-unset");
        const secretEnc = await secrets.seal(p.tenant, input.url, secret);
        const row = await registry.createWebhook({ ...input, tenant: p.tenant, createdBy: p.user, secretEnc });
        return { ...input, secret, id: row.id, createdAt: row.createdAt };
      },
      /** @param {Principal} p @param {string} id @param {unknown} body */
      async update(p, id, body) {
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          throw new PublicError(400, "bad-request");
        }
        const b = /** @type {Record<string, unknown>} */ (body);
        const hasUrl = b.url !== undefined;
        const hasEvents = b.events !== undefined;
        const hasActive = b.active !== undefined;
        const hasRotate = b.rotateSecret !== undefined;
        if (!hasUrl && !hasEvents && !hasActive && !hasRotate) {
          throw new PublicError(400, "bad-request");
        }
        if (hasActive && typeof b.active !== "boolean") {
          throw new PublicError(400, "bad-request");
        }
        if (hasRotate && typeof b.rotateSecret !== "boolean") {
          throw new PublicError(400, "bad-request");
        }
        /** @type {string | undefined} */
        let nextUrl;
        if (hasUrl) {
          const check = validateWebhookUrl(/** @type {string} */ (b.url));
          if (!check.ok) throw new PublicError(400, check.code ?? "bad-url");
          nextUrl = check.url;
        }
        /** @type {import("./webhooks.js").WebhookEventType[] | undefined} */
        let nextEvents;
        if (hasEvents) {
          if (!Array.isArray(b.events) || b.events.length === 0) {
            throw new PublicError(400, "bad-events");
          }
          nextEvents = [];
          for (const ev of b.events) {
            if (typeof ev !== "string" || !/** @type {readonly string[]} */ (WEBHOOK_EVENTS).includes(ev)) {
              throw new PublicError(400, "bad-events");
            }
            if (!nextEvents.includes(/** @type {import("./webhooks.js").WebhookEventType} */ (ev))) {
              nextEvents.push(/** @type {import("./webhooks.js").WebhookEventType} */ (ev));
            }
          }
        }
        const existing = (await registry.listWebhooks(p.tenant)).find(h => h.id === id);
        if (!existing) return null;

        const rotate = b.rotateSecret === true;
        const effectiveUrl = nextUrl ?? existing.url;
        const urlChanged = hasUrl && effectiveUrl !== existing.url;
        /** @type {string | undefined} */
        let nextSecretEnc;
        /** @type {string | undefined} */
        let revealedSecret;
        if (rotate || urlChanged) {
          if (!secrets) throw new PublicError(503, "webhook-key-unset");
          const plain = rotate ? generateWebhookSecret() : await secrets.open(existing);
          nextSecretEnc = await secrets.seal(p.tenant, effectiveUrl, plain);
          if (rotate) revealedSecret = plain;
        }

        const updated = await registry.updateWebhook(p.tenant, id, {
          ...(hasUrl ? { url: effectiveUrl } : {}),
          ...(hasEvents ? { events: nextEvents } : {}),
          ...(hasActive ? { active: /** @type {boolean} */ (b.active) } : {}),
          ...(nextSecretEnc !== undefined ? { secretEnc: nextSecretEnc } : {}),
        });
        if (!updated) return null;
        return {
          id: updated.id,
          url: updated.url,
          events: updated.events,
          active: updated.active,
          createdAt: updated.createdAt,
          ...(revealedSecret !== undefined ? { secret: revealedSecret } : {}),
        };
      },
      /** @param {Principal} p @param {string} id */
      async test(p, id) {
        if (!secrets) throw new PublicError(503, "webhook-key-unset");
        if (!delivery) throw new PublicError(503, "unavailable");
        const hook = (await registry.listWebhooks(p.tenant)).find(h => h.id === id);
        if (!hook) return null;
        const secret = await secrets.open(hook);
        /** @type {import("../ports/webhook-delivery.js").WebhookEvent} */
        const event = {
          id: crypto.randomUUID(),
          type: "webhook.test",
          timestamp: Date.now(),
          data: { webhookId: hook.id, tenant: p.tenant, test: true },
        };
        let recorded = false;
        const started = Date.now();
        const result = await delivery.deliver({ ...hook, secret }, event, {
          onAttempt: async (attempt) => {
            recorded = true;
            if (typeof registry.recordWebhookDelivery === "function") {
              await registry.recordWebhookDelivery({
                tenant: p.tenant,
                webhookId: hook.id,
                event: event.type,
                status: attempt.status,
                ok: attempt.ok,
                error: attempt.error,
                durationMs: attempt.durationMs,
                createdAt: attempt.createdAt,
              }).catch(() => {});
            }
          },
        });
        const durationMs = result.durationMs ?? Math.max(0, Date.now() - started);
        if (!recorded && typeof registry.recordWebhookDelivery === "function") {
          await registry.recordWebhookDelivery({
            tenant: p.tenant,
            webhookId: hook.id,
            event: event.type,
            status: result.status || null,
            ok: Boolean(result.ok),
            error: result.ok ? null : (result.error ?? "delivery-failed"),
            durationMs,
            createdAt: result.deliveredAt ?? Date.now(),
          }).catch(() => {});
        }
        return {
          ok: Boolean(result.ok),
          status: result.status || null,
          durationMs,
          attempts: result.attempts ?? 1,
          error: result.ok ? null : (result.error ?? "delivery-failed"),
        };
      },
      /** @param {Principal} p @param {string} id @param {{ limit?: number }} [opts] */
      async deliveries(p, id, { limit = WEBHOOK_DELIVERIES_MAX } = {}) {
        const hook = (await registry.listWebhooks(p.tenant)).find(h => h.id === id);
        if (!hook) return null;
        const rows = await registry.listWebhookDeliveries(p.tenant, id, { limit });
        return rows.map(({ id: did, webhookId, event, status, ok, error, durationMs, createdAt }) => ({
          id: did,
          webhookId,
          event,
          status,
          ok,
          error,
          durationMs,
          createdAt,
        }));
      },
      /** @param {Principal} p @param {string} id */
      remove: (p, id) => registry.deleteWebhook(p.tenant, id),
    },
    tokens: {
      /**
       * Resolve an authenticated session to a tenant-scoped principal for `/api/v1/tokens*` (or `/api/v1/webhooks*`).
       * @param {Identity} session
       * @param {string|null} [requestedTenant]
       * @returns {Promise<Principal>}
       */
      async forSession(session, requestedTenant = null) {
        const list = typeof tenancy.tenantsFor === "function" ? await tenancy.tenantsFor(session) : [];
        let unit = null;
        if (requestedTenant) {
          if (!isId(requestedTenant)) throw new PublicError(400, "bad-id");
          unit = list.find(t => t.id === requestedTenant) ?? null;
          if (!unit) {
            const single = await tenancy.tenantOf(session);
            if (single?.id === requestedTenant) unit = single;
          }
          if (!unit) {
            const dirRow = await registry.memberState(requestedTenant, session.user);
            if (dirRow && !dirRow.removed) unit = await registry.tenant(requestedTenant);
          }
          if (!unit) throw new PublicError(403, "forbidden");
        } else {
          unit = await tenancy.tenantOf(session) ?? list[0] ?? null;
          if (!unit) throw new PublicError(403, "forbidden");
        }
        const row = await registry.memberState(unit.id, session.user);
        if (row?.removed) throw new PublicError(403, "forbidden");
        return { session, user: session.user, tenant: unit.id, boardScope: null };
      },
      /** @param {Principal} p @param {{ user?: string|null }} [opts] */
      async list(p, { user = null } = {}) {
        const isAdmin = await liveAdmin(registry, await registry.tenant(p.tenant), await identity(p));
        if (!isAdmin) {
          if (user != null && user !== p.user) throw new PublicError(403, "forbidden");
          return registry.listApiTokens(p.tenant, { user: p.user });
        }
        return registry.listApiTokens(p.tenant, user != null ? { user } : {});
      },
      /** @param {Principal} p @param {unknown} body */
      async create(p, body) {
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          throw new PublicError(400, "bad-request");
        }
        const b = /** @type {Record<string, unknown>} */ (body);
        const rawName = typeof b.name === "string" ? b.name.trim() : "";
        if (!rawName || rawName.length > MAX_TOKEN_NAME_LEN || /\p{Cc}/u.test(rawName)) {
          throw new PublicError(400, "bad-name");
        }
        if (!Array.isArray(b.scopes) || b.scopes.length === 0 || b.scopes.length > ALLOWED_API_SCOPES.length) {
          throw new PublicError(400, "bad-scopes");
        }
        /** @type {string[]} */
        const scopes = [];
        for (const s of b.scopes) {
          if (typeof s !== "string" || !ALLOWED_API_SCOPES.includes(s)) {
            throw new PublicError(400, "bad-scopes");
          }
          if (!scopes.includes(s)) scopes.push(s);
        }
        let boardScope = null;
        if (b.boardScope !== undefined && b.boardScope !== null) {
          if (typeof b.boardScope !== "string" || !isId(b.boardScope)) {
            throw new PublicError(400, "bad-board-scope");
          }
          boardScope = b.boardScope;
        }
        let botId = null;
        if (b.botId !== undefined && b.botId !== null) {
          if (typeof b.botId !== "string" || !BOT_ID_RE.test(b.botId)) {
            throw new PublicError(400, "bad-bot-id");
          }
          botId = b.botId;
        }
        let expiresAt = null;
        if (b.expiresAt !== undefined && b.expiresAt !== null) {
          if (typeof b.expiresAt !== "number" || !Number.isSafeInteger(b.expiresAt) || b.expiresAt <= Date.now()) {
            throw new PublicError(400, "bad-expires-at");
          }
          expiresAt = b.expiresAt;
        }
        const isAdmin = await liveAdmin(registry, await registry.tenant(p.tenant), await identity(p));
        if (botId != null && !isAdmin) {
          throw new PublicError(403, "forbidden");
        }
        if (!p.session && Array.isArray(p.scopes) && !p.scopes.includes("*")) {
          for (const s of scopes) {
            if (!p.scopes.includes(s)) {
              throw new PublicError(403, "insufficient-scope");
            }
          }
        }
        if (boardScope != null) {
          const brd = await registry.board(boardScope);
          if (!brd || brd.tenant !== p.tenant || brd.trashedAt != null) {
            throw new PublicError(404, "not-found");
          }
          if (!isAdmin && !(await access(p, boardScope))) {
            throw new PublicError(404, "not-found");
          }
        }
        const targetUser = botId != null ? `bot:${botId}` : p.user;
        const created = await registry.createApiToken({
          tenant: p.tenant,
          user: targetUser,
          name: rawName,
          scopes,
          boardScope,
          expiresAt,
        });
        return {
          token: created.token,
          id: created.id,
          name: rawName,
          user: targetUser,
          tenant: p.tenant,
          boardScope,
          scopes,
          createdAt: created.createdAt,
          lastUsedAt: null,
          revokedAt: null,
        };
      },
      /** @param {Principal} p @param {string} id */
      async revoke(p, id) {
        const isAdmin = await liveAdmin(registry, await registry.tenant(p.tenant), await identity(p));
        if (!isAdmin) {
          const all = await registry.listApiTokens(p.tenant);
          const found = all.find(t => t.id === id);
          if (!found) return false;
          if (found.user !== p.user) throw new PublicError(403, "forbidden");
        }
        return registry.revokeApiToken(p.tenant, id);
      },
    },
    runs: {
      /** @param {Principal} p */
      async aiAvailable(p) {
        const hooks = await registry.listWebhooks(p.tenant);
        return hooks.some(h => h.active && h.events.includes("comment.added"));
      },
      /** @param {Identity} session @param {string} board */
      async forSession(session, board) {
        const b = await registry.board(board);
        if (!b) throw new PublicError(404, "not-found");
        return { session, user: session.user, tenant: b.tenant, boardScope: board };
      },
      /** @param {Principal} p @param {string} board @param {number} limit @param {number} offset */
      async list(p, board, limit, offset) {
        if (!(await access(p, board))) throw new PublicError(404, "not-found");
        const items = await registry.listAiRuns({ tenant: p.tenant, board, limit, offset });
        return items.map((r) => ({
          ...r,
          inverseOps: r.inverseOps.map(({ stream, op }) => ({ stream, op })),
        }));
      },
      /** @param {Principal} p @param {string} board @param {unknown} body */
      async create(p, board, body) {
        await editor(p, board);
        const input = journalInput(body);
        if (!input) throw new PublicError(400, "bad-op");
        const inverseOps = await capturePostAiAst(store, p.tenant, board, input.inverseOps);
        const created = await registry.createAiRun({ ...input, inverseOps, tenant: p.tenant, board, actor: p.user });
        return {
          ...created,
          inverseOps: created.inverseOps.map(({ stream, op }) => ({ stream, op })),
        };
      },
      /** @param {Principal} p @param {string} board @param {string} id */
      async revert(p, board, id) {
        await editor(p, board);
        const run = await registry.getAiRun({ tenant: p.tenant, board, id });
        if (!run) throw new PublicError(404, "not-found");
        if (run.revertedAt != null) return run.revertedAt;
        let resolvedOps;
        try {
          resolvedOps = await resolveRevertOps({ store, blobs, tenant: p.tenant, board, inverseOps: run.inverseOps });
        } catch (err) {
          if (err?.code === "merge-unavailable") throw new PublicError(409, "merge-unavailable");
          throw err;
        }
        await submitInverse(bus, open, { ...run, inverseOps: resolvedOps }, p.user, () => editor(p, board), signal);
        const at = await registry.markAiRunReverted(run);
        if (at == null) throw new PublicError(404, "not-found");
        return at;
      },
    },
  };
}
