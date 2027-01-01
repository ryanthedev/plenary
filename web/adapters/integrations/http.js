// @ts-check
// Bearer-authenticated HTTP adapter for API tokens and webhooks (implements web/ports/integrations.js).
// Zero runtime imports: fetch, origin and the session token are injected by the composition root.
// Nothing is logged or kept: an issued token or webhook secret only passes through to the caller.

/** Structured error for an HTTP failure, a malformed answer (`malformed`) or no answer (`network`, status 0). */
export class IntegrationsHttpError extends Error {
  /** @param {number} status @param {string} code @param {string} message @param {number | null} [retryAfterSec] */
  constructor(status, code, message, retryAfterSec = null) {
    super(message);
    this.name = "IntegrationsHttpError";
    this.status = status;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}

const enc = v => encodeURIComponent(String(v));

/** @param {Record<string, string | number | null | undefined>} params */
function query(params) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) sp.set(k, String(v));
  return `?${sp}`;
}

/**
 * @param {{ origin?: string, token: string, fetch: typeof globalThis.fetch }} o
 * @returns {import("../../ports/integrations.js").IntegrationsPort}
 */
export function httpIntegrations({ origin = "", token, fetch }) {
  if (typeof fetch !== "function") throw new TypeError("httpIntegrations: fetch is required");
  if (typeof token !== "string" || !token) throw new TypeError("httpIntegrations: token is required");
  const base = `${origin.replace(/\/+$/, "")}/api/v1`;

  /** @param {string} method @param {string} path @param {Record<string, unknown>} [body] */
  async function request(method, path, body) {
    /** @type {Record<string, string>} */
    const headers = { Authorization: `Bearer ${token}` };
    /** @type {RequestInit} */
    const init = { method, headers, cache: "no-store", redirect: "error" };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    let res, text;
    try {
      res = await fetch(`${base}${path}`, init);
      text = await res.text();
    } catch {
      throw new IntegrationsHttpError(0, "network", "Could not reach the server");
    }
    let data = null;
    try { data = JSON.parse(text); } catch { data = null; }
    if (!res.ok) {
      const e = data?.error;
      const code = typeof e?.code === "string" && e.code ? e.code : "http-error";
      const message = typeof e?.message === "string" && e.message ? e.message : `HTTP ${res.status}`;
      throw new IntegrationsHttpError(res.status, code, message, Number.isFinite(e?.retryAfterSec) ? e.retryAfterSec : null);
    }
    if (!data || typeof data !== "object") throw malformed(res.status);
    return data;
  }

  const malformed = (status = 200) => new IntegrationsHttpError(status, "malformed", "Unexpected answer from the server");
  const listOf = v => { if (!Array.isArray(v)) throw malformed(); return v; };
  const recordOf = v => { if (!v || typeof v !== "object" || Array.isArray(v)) throw malformed(); return v; };
  /** The plaintext is shown once, so an answer without it is an error, never an empty box. */
  const issued = (v, key) => { if (typeof recordOf(v)[key] !== "string" || !v[key]) throw malformed(); return v; };

  return {
    async listTokens({ tenant, user }) {
      return listOf((await request("GET", `/tokens${query({ tenant, user })}`)).tokens);
    },
    async createToken({ tenant, name, scopes, boardScope, botId }) {
      return issued(await request("POST", "/tokens", {
        tenant, name, scopes,
        ...(boardScope ? { boardScope } : {}),
        ...(botId ? { botId } : {}),
      }), "token");
    },
    async revokeToken({ tenant, id }) {
      await request("DELETE", `/tokens/${enc(id)}${query({ tenant })}`);
    },
    async listWebhooks({ tenant }) {
      return listOf((await request("GET", `/webhooks${query({ tenant })}`)).webhooks);
    },
    async createWebhook({ tenant, url, events, active }) {
      return issued((await request("POST", "/webhooks", { tenant, url, events, active })).webhook, "secret");
    },
    async updateWebhook({ tenant, id, url, events, active }) {
      return recordOf((await request("PATCH", `/webhooks/${enc(id)}`, { tenant, url, events, active })).webhook);
    },
    async deleteWebhook({ tenant, id }) {
      await request("DELETE", `/webhooks/${enc(id)}${query({ tenant })}`);
    },
    async testWebhook({ tenant, id }) {
      return recordOf((await request("POST", `/webhooks/${enc(id)}/test${query({ tenant })}`)).delivery);
    },
    async listDeliveries({ tenant, id, limit }) {
      return listOf((await request("GET", `/webhooks/${enc(id)}/deliveries${query({ tenant, limit })}`)).deliveries);
    },
  };
}
