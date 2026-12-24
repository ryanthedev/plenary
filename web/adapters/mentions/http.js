// @ts-check
// Mentions adapter over fetch: implements web/ports/mentions.js against PROTOCOL.md § Mentions and notifications.
// Imports nothing (fetch and timers are injected). Bodies are checked here because the page renders them: ids and
// strings are capped, anything else is dropped. Names and titles are other people's words: the page renders text only.

const ID_RE = /^[\w-]{1,64}$/;
const isId = v => typeof v === "string" && ID_RE.test(v);
const isUser = v => typeof v === "string" && v.length > 0 && v.length <= 200;
const isRecord = v => typeof v === "string" && v.length > 0 && v.length <= 64;
const str = (v, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");

/** @returns {{ people: import("../../ports/mentions.js").MentionPerson[] } | null} */
export function normalizePeople(b) {
  if (!b || typeof b !== "object" || !Array.isArray(b.people)) return null;
  return { people: b.people.slice(0, 8).filter(p => p && typeof p === "object" && isUser(p.user)).map(p => ({ user: p.user, name: str(p.name) })) };
}
/** @returns {{ notifications: import("../../ports/mentions.js").MentionNotification[], unread: number } | null} */
export function normalizeNotifications(b) {
  if (!b || typeof b !== "object" || !Array.isArray(b.notifications)) return null;
  const notifications = b.notifications.slice(0, 100)
    .filter(n => n && typeof n === "object" && isId(n.board) && isRecord(n.thread) && isRecord(n.comment) && isUser(n.by) && Number.isFinite(n.at))
    .map(n => ({ board: n.board, boardTitle: str(n.boardTitle), thread: n.thread, comment: n.comment, by: n.by, name: str(n.name), at: n.at, read: n.read === true }));
  return { notifications, unread: notifications.filter(n => !n.read).length };
}

/** @returns {import("../../ports/mentions.js").MentionsPort} */
export function httpMentions({ fetch, token, base = "", timeoutMs = 10_000, timers = null }) {
  if (typeof fetch !== "function") throw new TypeError("httpMentions: fetch is required");
  const set = timers ? timers.set : (fn, t) => setTimeout(fn, t);
  const clear = timers ? timers.clear : h => clearTimeout(h);
  const STATUS = { 400: "invalid", 401: "auth", 403: "forbidden", 404: "notfound", 422: "invalid" };
  /** One request: `{ body }` (null for 204) or `{ error }`. Never throws. */
  async function ask(path, method = "GET", json) {
    const ctl = typeof AbortController === "function" ? new AbortController() : null;
    let timer = null;
    const timeout = new Promise(resolve => { timer = set(() => { try { ctl?.abort(); } catch {} resolve({ error: "unavailable" }); }, timeoutMs); });
    const run = (async () => {
      let res;
      try {
        res = await fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, ...(json !== undefined ? { "content-type": "application/json" } : {}) },
          ...(json !== undefined ? { body: JSON.stringify(json) } : {}), credentials: "omit", cache: "no-store", redirect: "error", signal: ctl?.signal });
      } catch { return { error: "network" }; }
      if (STATUS[res?.status]) return { error: STATUS[res.status] };
      if (res?.status === 204) return { body: null };
      if (res?.status !== 200) return { error: "unavailable" };
      try { return { body: JSON.parse(await res.text()) }; } catch { return { error: "unavailable" }; }
    })().catch(() => ({ error: "unavailable" }));
    try { return await Promise.race([run, timeout]); } finally { clear(timer); }
  }
  const bad = () => ({ error: "unavailable" });
  return {
    async people(board, q = null) {
      if (!isId(board)) return { error: "notfound" };
      const term = typeof q === "string" ? q.trim().slice(0, 100) : "";
      const r = await ask(`/boards/${encodeURIComponent(board)}/mentionable${term ? `?q=${encodeURIComponent(term)}` : ""}`);
      return r.error ? r : normalizePeople(r.body) ?? bad();
    },
    async list() {
      const r = await ask("/notifications");
      return r.error ? r : normalizeNotifications(r.body) ?? bad();
    },
    async markRead(o) {
      const items = Array.isArray(o?.items) ? o.items.filter(i => i && isId(i.board) && isRecord(i.comment)).slice(0, 100).map(i => ({ board: i.board, comment: i.comment })) : null;
      if (o?.all !== true && !items?.length) return { error: "invalid" };
      const r = await ask("/notifications/read", "POST", o?.all === true ? { all: true } : { items });
      return r.error ? r : { ok: true };
    },
  };
}
