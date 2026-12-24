// @ts-check
// Mentions and notifications (PROTOCOL.md § Mentions and notifications, #13). Core: depends on the Registry port and
// `tenancy`, imports no adapter; the HTTP routes only translate and the room host only hands over what it sequenced.
//
// The server decides, never the client:
//   - who is OFFERED (`mentionable`): only to a member of the board's Unit who may comment on it, and only people
//     who can see the board NOW (the same role rule a hello uses). A guest (a share link, an invite, a direct grant
//     from outside the Unit) is answered an empty list: the Unit's directory is not theirs to read.
//   - who is NOTIFIED (`notify`): the ids a durable comment named are the sender's claim. Each is resolved to a
//     role on the board here; an id that cannot see the board is dropped, and so is the author's own.
//   - who READS what (`list`): a notification whose board the reader can no longer open is left out.
// A notification is written once per (user, board, comment): an edit that names more people notifies only the
// new ones, and a resend or a replayed entry notifies nobody twice.

import { AdminError } from "../admin/boards.js";
import { NOTIFY, TEAMS } from "../../ports/registry.js";

/** What one read shows at most, and the work each does. */
export const LIMITS = Object.freeze({ people: 8, search: 50, grants: 200, mentions: 20, boards: 50 });

const missing = () => new AdminError("not-found", "not found");
const bad = m => new AdminError("bad-request", m);
const boardIdOf = v => (typeof v === "string" && /^[\w-]{1,64}$/.test(v) ? v : null);
const userIdOf = v => (typeof v === "string" && v.length > 0 && v.length <= 200 && !v.includes("\0") && !v.includes("\n") ? v : null);
const recordIdOf = v => (typeof v === "string" && v.length > 0 && v.length <= 64 && !v.includes("\0") ? v : null);
const queryOf = v => { if (v == null) return null; if (typeof v !== "string" || v.length > 100 || v.includes("\0")) throw bad("bad query"); return v.trim() || null; };
/** "google:123" / "dev:ada" → the part a person would read, for a user with no directory entry. */
const plainName = id => String(id).replace(/^[a-z]+:/, "");
const fold = s => String(s).replace(/[A-Z]/g, c => c.toLowerCase());
/** The key `tenancy.rolesFor` answers by (tenancy.js identityKey), for the identities built here (no emailVerified flag). */
const keyOf = id => `${id.user}\n${id.email ?? ""}\n${id.domain ?? ""}`;

/**
 * @param {{
 *   registry: Pick<import("../../ports/registry.js").Registry, "board"|"tenant"|"membersAmong"|"findMembers"|"grants"|"addNotifications"|"notifications"|"markNotificationsRead">,
 *   tenancy: { tenantOf(id: any): Promise<any>, effective(id: any, scope: any, o?: any): Promise<import("./resolver.js").Access>, rolesFor(board: string, ids: any[]): Promise<Map<string, string|null>> },
 *   now?: () => number, log?: { warn(msg: string, f?: object): void },
 * }} deps
 */
export function mentionService({ registry, tenancy, now = Date.now, log = { warn() {} } }) {
  /**
   * The identities a role is read for, from user ids: a Unit member as the directory knows them (their email, the
   * Unit's domain: what makes general access and invites count), anyone else by id alone (board-scope sources only).
   */
  async function identitiesOf(unit, users) {
    const dir = new Map();
    for (let i = 0; i < users.length; i += TEAMS.among) for (const m of await registry.membersAmong(unit.id, users.slice(i, i + TEAMS.among))) dir.set(m.user, m);
    return users.map(user => {
      const m = dir.get(user);
      return m && !m.removed
        ? { user, name: m.name ?? plainName(user), email: m.email ?? null, domain: unit.domains?.[0] ?? null }
        : { user, name: plainName(user), email: null, domain: null };
    });
  }
  /** Those of `users` who can see the board now, as identities (the order given). */
  async function seers(board, unit, users) {
    if (!users.length) return [];
    const ids = await identitiesOf(unit, users);
    const roles = await tenancy.rolesFor(board.id, ids);
    return ids.filter(id => roles.get(keyOf(id)) != null);
  }

  return {
    /**
     * GET /boards/:board/mentionable?q=: the people the picker offers. An unknown board and a board the caller cannot
     * comment on are one `not-found`. `q` matches a name, an email or a user id (ASCII case folded, as the directory does).
     * @param {import("../../ports/idp.js").Identity} identity
     */
    async mentionable(identity, boardId, { q = null } = {}) {
      const term = queryOf(q);
      const id = boardIdOf(boardId);
      const [board, access] = await Promise.all([id ? registry.board(id) : null, tenancy.effective(identity, id ?? "", { uniform: true })]);
      if (!board || board.trashedAt != null || !access.permissions.has("board.comment")) throw missing();
      const unit = await tenancy.tenantOf(identity);
      if (!unit || unit.id !== board.tenant) return { people: [] };   // a guest: the people of the Unit are not theirs to list
      // Candidates: the people named on the board itself, then the Unit's directory search. Bounded reads either way.
      const [grants, found] = await Promise.all([registry.grants(board.id), registry.findMembers(unit.id, { q: term, limit: LIMITS.search })]);
      const users = [...new Set([...grants.slice(0, LIMITS.grants).map(g => g.user), ...found.map(m => m.user)])].filter(u => u !== identity.user && userIdOf(u));
      const hit = p => term == null || [p.name, p.email ?? "", p.user].some(x => fold(x).includes(fold(term)));
      const people = (await seers(board, unit, users)).filter(hit)
        .sort((a, b) => (fold(a.name) + "\n" + a.user < fold(b.name) + "\n" + b.user ? -1 : 1))
        .slice(0, LIMITS.people).map(p => ({ user: p.user, name: p.name }));
      return { people };
    },

    /**
     * A durable comment named people (the room host calls this after the entry landed). Writes one notification per
     * named id that can see the board, never one for the author. Returns the users newly notified.
     * @param {{ tenant: string, board: string, thread: string, comment: string, by: string, name?: string|null, at: number, mentions: unknown }} m
     */
    async notify(m) {
      const boardId = boardIdOf(m?.board), thread = recordIdOf(m?.thread), comment = recordIdOf(m?.comment), by = userIdOf(m?.by);
      if (!boardId || !thread || !comment || !by || !Array.isArray(m.mentions)) return [];
      const users = [...new Set(m.mentions.map(userIdOf).filter(u => u && u !== by))].slice(0, LIMITS.mentions);
      if (!users.length) return [];
      const board = await registry.board(boardId);
      if (!board || board.trashedAt != null) return [];
      const unit = await registry.tenant(board.tenant);
      if (!unit) return [];
      const to = await seers(board, unit, /** @type {string[]} */ (users));
      if (!to.length) return [];
      const at = Number.isSafeInteger(m.at) && m.at >= 0 ? m.at : now();
      return registry.addNotifications(to.map(id => ({ user: id.user, board: board.id, thread, comment, by, name: typeof m.name === "string" ? m.name : null, at })));
    },

    /**
     * GET /notifications: the caller's newest notifications, the ones on boards they can still open, with the board's
     * title. `unread` counts the unread among them.
     * @param {import("../../ports/idp.js").Identity} identity
     */
    async list(identity) {
      const rows = await registry.notifications(identity.user, { limit: NOTIFY.page.default });
      const boards = new Map();
      for (const b of [...new Set(rows.map(r => r.board))].slice(0, LIMITS.boards)) {
        const [board, access] = await Promise.all([registry.board(b), tenancy.effective(identity, b, { uniform: true })]);
        if (board && board.trashedAt == null && access.ladder != null) boards.set(b, board);
      }
      const notifications = rows.filter(r => boards.has(r.board)).map(r => ({
        board: r.board, boardTitle: boards.get(r.board).title ?? "", thread: r.thread, comment: r.comment,
        by: r.by, name: r.name ?? plainName(r.by), at: r.at, read: r.readAt != null,
      }));
      return { notifications, unread: notifications.filter(n => !n.read).length };
    },

    /**
     * POST /notifications/read { items: [{ board, comment }] } or { all: true }: marks the caller's own. Idempotent.
     * @param {import("../../ports/idp.js").Identity} identity
     */
    async markRead(identity, { items, all } = /** @type {any} */ ({})) {
      if (all === true) { await registry.markNotificationsRead(identity.user, { at: now() }); return; }
      if (!Array.isArray(items) || !items.length || items.length > NOTIFY.batch || !items.every(i => i && boardIdOf(i.board) && recordIdOf(i.comment))) throw bad("bad items");
      await registry.markNotificationsRead(identity.user, { items: items.map(i => ({ board: i.board, comment: i.comment })), at: now() });
    },

    /** The room host's hook: never throws (a notification that cannot be written is logged; the comment stands). */
    onMentions(m) {
      return this.notify(m).catch(err => { try { log.warn("mention notification failed", { board: m?.board, err }); } catch {} return []; });
    },
  };
}
