// @ts-check
const validId = id => typeof id === "string" && /^[a-z0-9-]{1,64}$/.test(id);
const timestamp = at => Number.isSafeInteger(at) && at >= 0;
const invalid = () => ({ error: "Invalid AI run response" });

/**
 * @param {{ fetch: typeof globalThis.fetch, token: string, base?: string, timeoutMs?: number, timers?: { set(fn: () => void, ms: number): any, clear(h: any): void } }} options
 * @returns {import("../../ports/ai-runs.js").AiRunsPort}
 */
export function httpAiRuns({ fetch, token, base = "", timeoutMs = 10000, timers = null }) {
  async function request(board, runId = null) {
    const ctl = new AbortController();
    let timer;
    const timeout = new Promise(resolve => {
      const expire = () => { ctl.abort(); resolve({ error: "Request timed out" }); };
      timer = timers ? timers.set(expire, timeoutMs) : setTimeout(expire, timeoutMs);
    });
    try { return await Promise.race([send(board, runId, ctl.signal), timeout]); }
    finally { if (timers) timers.clear(timer); else clearTimeout(timer); }
  }
  async function send(board, runId, signal) {
    if (!validId(board) || (runId !== null && !validId(runId))) return { error: "Invalid id" };
    const path = base + "/api/v1/boards/" + board + "/ai-runs";
    try {
      const res = await fetch(path + (runId ? "/" + runId + "/revert" : "?limit=1000"), {
        method: runId ? "POST" : "GET", credentials: "omit", cache: "no-store", redirect: "error",
        headers: { authorization: "Bearer " + token }, signal,
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        const reason = body?.error?.message;
        return { error: typeof reason === "string" && reason ? reason : "HTTP " + res.status };
      }
      return { body };
    } catch { return { error: "Could not reach the server" }; }
  }
  return {
    async list(board) {
      const { body, error } = await request(board);
      if (error) return { error };
      if (!Array.isArray(body?.runs) || typeof body.aiAvailable !== "boolean") return invalid();
      const runs = [];
      for (const row of body.runs.slice(0, 1000)) {
        if (!validId(row?.id) || !(row.revertedAt == null || timestamp(row.revertedAt))) return invalid();
        runs.push({ id: row.id, revertedAt: row.revertedAt ?? null });
      }
      return { runs, aiAvailable: body.aiAvailable };
    },
    async revert(board, id) {
      if (!validId(id)) return { error: "Invalid id" };
      const { body, error } = await request(board, id);
      if (error) return { error };
      return timestamp(body?.revertedAt) ? { revertedAt: body.revertedAt } : invalid();
    },
  };
}
