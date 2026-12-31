// @ts-check
import { mint, tokenHash } from "../../../ports/registry.js";

/** @typedef {import("../../../ports/registry.js").Registry} Registry */
/** @typedef {Pick<Registry, "createWebhook"|"listWebhooks"|"deleteWebhook"|"createApiToken"|"verifyApiToken"|"revokeApiToken"|"createAiRun"|"listAiRuns"|"getAiRun"|"markAiRunReverted">} PublicRegistry */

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
      const rows = await query(`SELECT * FROM ${hooks} WHERE tenant=? ORDER BY id`, [tenant]);
      return rows.map((r) => ({
        id: r.id,
        tenant,
        url: r.url,
        events: JSON.parse(r.events_json),
        secretEnc: r.secret_enc,
        active: !!Number(r.active),
        createdBy: r.created_by,
        createdAt: Number(r.created_at),
      }));
    },
    async deleteWebhook(tenant, id) {
      return !!(await query(`DELETE FROM ${hooks} WHERE tenant=? AND id=? RETURNING id`, [tenant, id])).length;
    },
    async createApiToken({ tenant, user, name = "", scopes, boardScope = null, expiresAt = null }) {
      const token = mint.bearer(),
        id = mint.apiToken();
      await query(
        `INSERT INTO ${tokens} (id,tenant,"user",name,token_hash,scopes_json,board_scope,expires_at,created_at)
        VALUES (?,?,?,?,?,?,?,?,?)`,
        [id, tenant, user, name, await tokenHash(token), JSON.stringify(scopes), boardScope, expiresAt, now()],
      );
      return { id, token };
    },
    async verifyApiToken(token) {
      const [r] = await query(`SELECT * FROM ${tokens} WHERE token_hash=? AND revoked_at IS NULL`, [await tokenHash(token)]);
      if (!r || (r.expires_at != null && Number(r.expires_at) <= now())) return null;
      return { tokenId: r.id, tenant: r.tenant, user: r.user, scopes: JSON.parse(r.scopes_json), boardScope: r.board_scope };
    },
    async revokeApiToken(tenant, id) {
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
