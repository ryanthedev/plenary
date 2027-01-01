// @ts-check
import { timingSafeEqual } from "node:crypto";
import { mint, tokenHash, WEBHOOK_DELIVERIES_MAX } from "../../../ports/registry.js";

/** @typedef {import("../../../ports/registry.js").Registry} Registry */
/** @typedef {Pick<Registry, "createWebhook"|"listWebhooks"|"updateWebhook"|"deleteWebhook"|"recordWebhookDelivery"|"listWebhookDeliveries"|"createApiToken"|"listApiTokens"|"verifyApiToken"|"revokeApiToken"|"createAiRun"|"listAiRuns"|"getAiRun"|"markAiRunReverted">} PublicRegistry */

/** @param {string} a @param {string} b */
function equalHash(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** @param {Record<string,string>} r */
function webhookRow(r) {
  return {
    id: r.id,
    tenant: r.tenant,
    url: r.url,
    events: JSON.parse(r.events_json),
    secretEnc: r.secret_enc,
    active: !!Number(r.active),
    createdBy: r.created_by,
    createdAt: Number(r.created_at),
  };
}

/** @param {Record<string,string>} r */
function deliveryRow(r) {
  return {
    id: r.id,
    tenant: r.tenant,
    webhookId: r.webhook_id,
    event: r.event,
    status: r.status == null ? null : Number(r.status),
    ok: !!Number(r.ok),
    error: r.error == null ? null : r.error,
    durationMs: Number(r.duration_ms),
    createdAt: Number(r.created_at),
  };
}

/** @param {Record<string,string>} r */
function tokenMetaRow(r) {
  return {
    id: r.id,
    name: r.name,
    user: r.user,
    tenant: r.tenant,
    boardScope: r.board_scope == null ? null : r.board_scope,
    scopes: JSON.parse(r.scopes_json),
    createdAt: Number(r.created_at),
    lastUsedAt: r.last_used_at == null ? null : Number(r.last_used_at),
    revokedAt: r.revoked_at == null ? null : Number(r.revoked_at),
  };
}

/** @param {Record<string,string>} r */
function run(r) {
  return {
    id: r.id,
    tenant: r.tenant,
    board: r.board,
    actor: r.actor,
    triggerThreadId: r.trigger_thread_id,
    summary: r.summary,
    inverseOps: JSON.parse(r.inverse_ops_json),
    createdAt: Number(r.created_at),
    revertedAt: r.reverted_at == null ? null : Number(r.reverted_at),
  };
}

/**
 * Same single-statement writes on both engines. Prefix is a validated quoted schema or empty.
 * @param {string} prefix
 * @param {()=>number} now
 * @param {(sql:string, args:(string|number|null)[])=>Promise<Record<string,string>[]>} query
 * @returns {PublicRegistry}
 */
export function publicTables(prefix, now, query) {
  const hooks = prefix + "reg_webhooks",
    deliveries = prefix + "reg_webhook_deliveries",
    tokens = prefix + "reg_api_tokens",
    runs = prefix + "reg_board_ai_runs";
  const where = "tenant=? AND board=? AND id=?";
  return {
    async createWebhook(input) {
      const { tenant, url, events, secretEnc, active, createdBy } = input;
      const id = mint.webhook(),
        createdAt = now();
      await query(
        `INSERT INTO ${hooks} (id,tenant,url,events_json,secret_enc,active,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)`,
        [id, tenant, url, JSON.stringify(events), secretEnc, Number(active), createdBy, createdAt],
      );
      return { ...input, id, createdAt };
    },
    async listWebhooks(tenant) {
      if (typeof tenant !== "string" || tenant.includes("\0")) return [];
      const rows = await query(`SELECT * FROM ${hooks} WHERE tenant=? ORDER BY id`, [tenant]);
      return rows.map(webhookRow);
    },
    async updateWebhook(tenant, id, patch = {}) {
      if (typeof tenant !== "string" || typeof id !== "string" || tenant.includes("\0") || id.includes("\0")) return null;
      const hasUrl = patch.url !== undefined;
      const hasEvents = patch.events !== undefined;
      const hasActive = patch.active !== undefined;
      const hasSecret = patch.secretEnc !== undefined;
      if (!hasUrl && !hasEvents && !hasActive && !hasSecret) {
        const [r] = await query(`SELECT * FROM ${hooks} WHERE tenant=? AND id=?`, [tenant, id]);
        return r ? webhookRow(r) : null;
      }
      const [r] = await query(
        `UPDATE ${hooks} SET
          url = CASE WHEN ?=1 THEN ? ELSE url END,
          events_json = CASE WHEN ?=1 THEN ? ELSE events_json END,
          active = CASE WHEN ?=1 THEN ? ELSE active END,
          secret_enc = CASE WHEN ?=1 THEN ? ELSE secret_enc END
        WHERE tenant=? AND id=? RETURNING *`,
        [
          hasUrl ? 1 : 0,
          hasUrl ? patch.url : "",
          hasEvents ? 1 : 0,
          hasEvents ? JSON.stringify(patch.events) : "[]",
          hasActive ? 1 : 0,
          hasActive ? Number(Boolean(patch.active)) : 0,
          hasSecret ? 1 : 0,
          hasSecret ? patch.secretEnc : "",
          tenant,
          id,
        ],
      );
      return r ? webhookRow(r) : null;
    },
    async deleteWebhook(tenant, id) {
      if (typeof tenant !== "string" || typeof id !== "string" || tenant.includes("\0") || id.includes("\0")) return false;
      return !!(await query(`DELETE FROM ${hooks} WHERE tenant=? AND id=? RETURNING id`, [tenant, id])).length;
    },
    async recordWebhookDelivery({ tenant, webhookId, event, status = null, ok, error = null, durationMs = 0, createdAt }) {
      const id = mint.webhookDelivery();
      const ts = Number.isFinite(createdAt) ? Math.floor(createdAt) : now();
      const st = status == null ? null : Math.floor(Number(status));
      const okFlag = Boolean(ok);
      const errText = error == null ? null : String(error);
      const dur = Math.max(0, Math.floor(Number(durationMs) || 0));
      const rows = await query(
        `INSERT INTO ${deliveries} (id,tenant,webhook_id,event,status,ok,error,duration_ms,created_at)
        SELECT ?,tenant,id,?,?,?,?,?,? FROM ${hooks} WHERE id=? AND tenant=? RETURNING id`,
        [id, String(event), st, Number(okFlag), errText, dur, ts, webhookId, tenant],
      );
      if (!rows.length) throw Error("registry: no such webhook");
      await query(
        `DELETE FROM ${deliveries} WHERE tenant=? AND webhook_id=? AND id NOT IN (
          SELECT id FROM ${deliveries} WHERE tenant=? AND webhook_id=? ORDER BY created_at DESC, id DESC LIMIT ?
        )`,
        [tenant, webhookId, tenant, webhookId, WEBHOOK_DELIVERIES_MAX],
      );
      return { id, tenant, webhookId, event: String(event), status: st, ok: okFlag, error: errText, durationMs: dur, createdAt: ts };
    },
    async listWebhookDeliveries(tenant, webhookId, { limit = WEBHOOK_DELIVERIES_MAX } = {}) {
      if (typeof tenant !== "string" || typeof webhookId !== "string" || tenant.includes("\0") || webhookId.includes("\0")) return [];
      const cap = Math.min(WEBHOOK_DELIVERIES_MAX, Math.max(1, Math.floor(Number(limit) || WEBHOOK_DELIVERIES_MAX)));
      const rows = await query(
        `SELECT * FROM ${deliveries} WHERE tenant=? AND webhook_id=? ORDER BY created_at DESC, id DESC LIMIT ?`,
        [tenant, webhookId, cap],
      );
      return rows.map(deliveryRow);
    },
    async createApiToken({ tenant, user, name = "", scopes, boardScope = null, expiresAt = null }) {
      const token = mint.bearer(),
        id = mint.apiToken(),
        createdAt = now();
      await query(
        `INSERT INTO ${tokens} (id,tenant,"user",name,token_hash,scopes_json,board_scope,expires_at,created_at,last_used_at)
        VALUES (?,?,?,?,?,?,?,?,?,NULL)`,
        [id, tenant, user, String(name), await tokenHash(token), JSON.stringify(scopes), boardScope, expiresAt, createdAt],
      );
      return { id, token, createdAt };
    },
    async listApiTokens(tenant, { user = null } = {}) {
      if (typeof tenant !== "string" || tenant.includes("\0")) return [];
      if (user != null && (typeof user !== "string" || user.includes("\0"))) return [];
      const rows = user != null
        ? await query(
          `SELECT id,name,"user",tenant,board_scope,scopes_json,created_at,last_used_at,revoked_at FROM ${tokens} WHERE tenant=? AND "user"=? ORDER BY created_at DESC, id DESC`,
          [tenant, user],
        )
        : await query(
          `SELECT id,name,"user",tenant,board_scope,scopes_json,created_at,last_used_at,revoked_at FROM ${tokens} WHERE tenant=? ORDER BY created_at DESC, id DESC`,
          [tenant],
        );
      return rows.map(tokenMetaRow);
    },
    async verifyApiToken(token) {
      if (typeof token !== "string" || !token || token.includes("\0")) return null;
      const hash = await tokenHash(token);
      const t = now();
      const [r] = await query(
        `UPDATE ${tokens} SET last_used_at=? WHERE token_hash=? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?) RETURNING *`,
        [t, hash, t],
      );
      if (!r || !equalHash(r.token_hash, hash)) return null;
      return {
        tokenId: r.id,
        tenant: r.tenant,
        user: r.user,
        scopes: JSON.parse(r.scopes_json),
        boardScope: r.board_scope,
        expiresAt: r.expires_at == null ? null : Number(r.expires_at),
      };
    },
    async revokeApiToken(tenant, id) {
      if (typeof tenant !== "string" || typeof id !== "string" || tenant.includes("\0") || id.includes("\0")) return false;
      return !!(
        await query(`UPDATE ${tokens} SET revoked_at=? WHERE tenant=? AND id=? AND revoked_at IS NULL RETURNING id`, [
          now(),
          tenant,
          id,
        ])
      ).length;
    },
    async createAiRun({ tenant, board, actor, triggerThreadId = null, summary, inverseOps }) {
      const id = mint.aiRun(),
        createdAt = now();
      const rows = await query(
        `INSERT INTO ${runs} (id,tenant,board,actor,trigger_thread_id,summary,inverse_ops_json,created_at)
        SELECT ?,tenant,id,?,?,?,?,? FROM ${prefix}reg_boards WHERE id=? AND tenant=? AND trashed_at IS NULL RETURNING id`,
        [id, actor, triggerThreadId, summary, JSON.stringify(inverseOps), createdAt, board, tenant],
      );
      if (!rows.length) throw Error("registry: no such board");
      return { id, tenant, board, actor, triggerThreadId, summary, inverseOps, createdAt, revertedAt: null };
    },
    async listAiRuns({ tenant, board, limit = 50, offset = 0 }) {
      return (
        await query(`SELECT * FROM ${runs} WHERE tenant=? AND board=? ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?`, [
          tenant,
          board,
          limit,
          offset,
        ])
      ).map(run);
    },
    async getAiRun({ tenant, board, id }) {
      const [r] = await query(`SELECT * FROM ${runs} WHERE ${where}`, [tenant, board, id]);
      return r ? run(r) : null;
    },
    async markAiRunReverted({ tenant, board, id }) {
      const [r] = await query(
        `UPDATE ${runs} SET reverted_at=COALESCE(reverted_at,?) WHERE ${where} RETURNING reverted_at`,
        [now(), tenant, board, id],
      );
      return r ? Number(r.reverted_at) : null;
    },
  };
}
