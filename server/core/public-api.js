// @ts-check
import { createBoard, listBoards, liveAdmin } from "./admin/boards.js";
import { HOME } from "../ports/registry.js";
import { submitInverse } from "./ai-revert.js";
import { opProblem } from "../../packages/protocol/envelope.js";

/** @typedef {Pick<import("../ports/registry.js").ApiPrincipal,"tenant"|"user"> & {boardScope?:string|null,session?:Identity}} Principal */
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
 * devIdentity:(user:string)=>Promise<Identity|null>,signal:AbortSignal}} deps
 */
export function publicServices({ registry, tenancy, spaces, bus, open, secrets, devIdentity, signal }) {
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
      /** @param {Principal} p @param {string} id */
      remove: (p, id) => registry.deleteWebhook(p.tenant, id),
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
        return registry.listAiRuns({ tenant: p.tenant, board, limit, offset });
      },
      /** @param {Principal} p @param {string} board @param {unknown} body */
      async create(p, board, body) {
        await editor(p, board);
        const input = journalInput(body);
        if (!input) throw new PublicError(400, "bad-op");
        return registry.createAiRun({ ...input, tenant: p.tenant, board, actor: p.user });
      },
      /** @param {Principal} p @param {string} board @param {string} id */
      async revert(p, board, id) {
        await editor(p, board);
        const run = await registry.getAiRun({ tenant: p.tenant, board, id });
        if (!run) throw new PublicError(404, "not-found");
        if (run.revertedAt != null) return run.revertedAt;
        await submitInverse(bus, open, run, p.user, () => editor(p, board), signal);
        const at = await registry.markAiRunReverted(run);
        if (at == null) throw new PublicError(404, "not-found");
        return at;
      },
    },
  };
}
