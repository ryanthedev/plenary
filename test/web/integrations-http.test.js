// The integrations HTTP adapter: exact requests, tenant scoping, and error shapes.
import { describe, test, expect } from "bun:test";
import { httpIntegrations, IntegrationsHttpError } from "../../web/adapters/integrations/http.js";

function setup(status = 200, body = {}) {
  const calls = [];
  const fetch = /** @type {any} */ (async (url, init) => { calls.push({ url, ...init, body: init.body && JSON.parse(init.body) }); return new Response(typeof body === "string" ? body : JSON.stringify(body), { status }); });
  return { calls, api: httpIntegrations({ origin: "https://p.test/", token: "sess", fetch }) };
}
const failure = p => p.then(() => { throw new Error("expected a rejection"); }, e => e);

describe("httpIntegrations", () => {
  test("token calls name the tenant, and send the session only in the Authorization header", async () => {
    const { api, calls } = setup(200, { tokens: [], token: "pl_x", id: "k" });
    await api.listTokens({ tenant: "t1", user: "google:1&x" });
    await api.listTokens({ tenant: "t1" });
    await api.createToken({ tenant: "t1", name: "n", scopes: ["*"], boardScope: null });
    await api.createToken({ tenant: "t1", name: "n", scopes: ["*"], boardScope: "b1", botId: "ci" });
    await api.revokeToken({ tenant: "t1", id: "a/b" });
    expect(calls.map(c => [c.method, c.url, c.body])).toEqual([
      ["GET", "https://p.test/api/v1/tokens?tenant=t1&user=google%3A1%26x", undefined],
      ["GET", "https://p.test/api/v1/tokens?tenant=t1", undefined],
      ["POST", "https://p.test/api/v1/tokens", { tenant: "t1", name: "n", scopes: ["*"] }],
      ["POST", "https://p.test/api/v1/tokens", { tenant: "t1", name: "n", scopes: ["*"], boardScope: "b1", botId: "ci" }],
      ["DELETE", "https://p.test/api/v1/tokens/a%2Fb?tenant=t1", undefined],
    ]);
    for (const c of calls) { expect(c.headers.Authorization).toBe("Bearer sess"); expect(c.cache).toBe("no-store"); expect(c.redirect).toBe("error"); expect(c.url).not.toContain("sess"); }
  });

  test("webhook calls", async () => {
    const { api, calls } = setup(200, { webhooks: [], webhook: { id: "w", secret: "s" }, delivery: { ok: true }, deliveries: [] });
    await api.listWebhooks({ tenant: "t1" });
    await api.createWebhook({ tenant: "t1", url: "https://x.test/", events: ["board.changed"], active: false });
    await api.updateWebhook({ tenant: "t1", id: "w", active: true });
    await api.testWebhook({ tenant: "t1", id: "w" });
    await api.listDeliveries({ tenant: "t1", id: "w", limit: 20 });
    await api.deleteWebhook({ tenant: "t1", id: "w" });
    expect(calls.map(c => [c.method, c.url.replace("https://p.test/api/v1", ""), c.body])).toEqual([
      ["GET", "/webhooks?tenant=t1", undefined],
      ["POST", "/webhooks", { tenant: "t1", url: "https://x.test/", events: ["board.changed"], active: false }],
      ["PATCH", "/webhooks/w", { tenant: "t1", active: true }],
      ["POST", "/webhooks/w/test?tenant=t1", undefined],
      ["GET", "/webhooks/w/deliveries?tenant=t1&limit=20", undefined],
      ["DELETE", "/webhooks/w?tenant=t1", undefined],
    ]);
  });

  test("server errors, malformed answers and network failures are structured", async () => {
    const limited = await failure(setup(429, { error: { code: "rate-limited", message: "slow", retryAfterSec: 3 } }).api.listWebhooks({ tenant: "t" }));
    expect(limited).toBeInstanceOf(IntegrationsHttpError);
    expect(limited).toMatchObject({ status: 429, code: "rate-limited", message: "slow", retryAfterSec: 3 });
    expect(await failure(setup(502, "<html>").api.listWebhooks({ tenant: "t" }))).toMatchObject({ status: 502, code: "http-error" });
    expect(await failure(setup(200, "<html>").api.listWebhooks({ tenant: "t" }))).toMatchObject({ code: "malformed" });
    expect(await failure(setup(200, {}).api.listTokens({ tenant: "t" }))).toMatchObject({ code: "malformed" });
    expect(await failure(setup(201, { id: "k" }).api.createToken({ tenant: "t", name: "n", scopes: ["*"] }))).toMatchObject({ code: "malformed" });
    const down = httpIntegrations({ token: "sess", fetch: /** @type {any} */ (async () => { throw new Error("sess leaked"); }) });
    const e = await failure(down.listTokens({ tenant: "t" }));
    expect(e).toMatchObject({ status: 0, code: "network" });
    expect(e.message).not.toContain("sess");
  });
});
