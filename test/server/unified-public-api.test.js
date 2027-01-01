// End-to-end verification of Slices B–E:
// - Self-service API token lifecycle (user & admin bot:* minting, list, revoke)
// - Unified pl_... auth across /ws, /boards/*, /api/v1/*, and signed /blobs/* transfers
// - Scope & boardScope intersection + no privilege leakage in cached/batched role rechecks
// - IP rate limiting on /api/v1/* before verifyApiToken (401 -> 429)
// - Webhook CRUD (PATCH + URL reseal + secret rotation), /test ping, /deliveries log, session admin auth
// - Session/dev auth on POST /api/v1/boards/:id/ai-runs & 3-way merge UIArtboard revert across restart
// - Compose & Helm parity checks
import { test, expect, afterAll } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { start } from "../../server/main.js";
import { sessions } from "../../server/adapters/driven/auth/session.js";
import { authPort } from "../../server/ports/auth.js";
import { roleCache, identityKey } from "../../server/core/auth/tenancy.js";
import { memoryRegistry } from "../../server/adapters/driven/auth/registry.js";
import { createServer } from "../../server/adapters/driving/server.js";
import { publicApiRoutes } from "../../server/adapters/driving/public-api-http.js";
import { verifyWebhookSignature } from "../../server/core/webhooks.js";
import { makeElement } from "../../packages/core/model.js";
import { rig, sock } from "./rig.js";
import { cleanup, tempDir } from "./helpers.js";

afterAll(cleanup);

const envOf = (extra = {}) => ({
  PLENARY_DATA_DIR: tempDir(),
  PORT: "0",
  LOG_LEVEL: "error",
  COOKIE_KEY: "k".repeat(40),
  PLENARY_DEV_TOKENS: JSON.stringify({
    ann: { name: "ann", role: "owner" },
    joe: { name: "joe", role: "viewer" },
    ed: { name: "ed", role: "editor" },
  }),
  ...extra,
});

const api = (app, token, method, path, body) =>
  fetch(app.server.url + path, {
    method,
    headers: {
      ...(token ? { authorization: "Bearer " + token } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

const PLAST1_PREFIX = new Uint8Array([0x50, 0x4c, 0x41, 0x53, 0x54, 0x31, 0x00]);
async function makeAstBlob(doc) {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(doc));
  const bytes = new Uint8Array(PLAST1_PREFIX.length + jsonBytes.byteLength);
  bytes.set(PLAST1_PREFIX, 0);
  bytes.set(jsonBytes, PLAST1_PREFIX.length);
  const hash = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  return { sha256: hash, bytes };
}

function sampleAst({ title = "Initial Title", subtitle = "Initial Subtitle" } = {}) {
  return {
    schema: "ui-ast-v1",
    rootId: "root",
    width: 800,
    height: 600,
    components: {},
    nodes: {
      root: { id: "root", type: "artboard", parentId: null, orderKey: "a0", name: "Root", props: { tag: "div" } },
      nTitle: { id: "nTitle", type: "text", parentId: "root", orderKey: "a0", name: "Title", text: title, props: { tag: "h1" } },
      nSub: { id: "nSub", type: "text", parentId: "root", orderKey: "a1", name: "Subtitle", text: subtitle, props: { tag: "p" } },
    },
  };
}

test("Slice B: self-service token lifecycle, bot minting, unified pl_... auth across /ws, /boards/*, /api/v1/*, /blobs/*", async () => {
  const env = envOf();
  const app = await start(env);
  try {
    const board = app.devBoard;
    const { tenant } = await app.registry.board(board);
    await app.registry.addTenantAdmin(tenant, "dev:ann");
    // Ensure dev:joe is a tenant member (non-admin) via directory touch
    await app.registry.touchMember(tenant, { user: "dev:joe", name: "joe", email: null });

    const issuer = await sessions({ key: env.COOKIE_KEY });
    const annSession = await issuer.issue({ user: "dev:ann", name: "ann", email: null, domain: null });
    const joeSession = await issuer.issue({ user: "dev:joe", name: "joe", email: null, domain: null });

    // Ordinary user (joe) cannot mint bot:* or list another user's tokens
    expect((await api(app, joeSession, "POST", "/api/v1/tokens", { name: "Bot", scopes: ["boards:read"], botId: "ci" })).status).toBe(403);
    expect((await api(app, joeSession, "GET", `/api/v1/tokens?tenant=${tenant}&user=dev:ann`)).status).toBe(403);

    // Validation errors on bad name, bad scopes, bad botId
    expect((await api(app, annSession, "POST", "/api/v1/tokens", { name: "", scopes: ["boards:read"] })).status).toBe(400);
    expect((await api(app, annSession, "POST", "/api/v1/tokens", { name: "Bad", scopes: ["unknown:scope"] })).status).toBe(400);
    expect((await api(app, annSession, "POST", "/api/v1/tokens", { name: "BadBot", scopes: ["boards:read"], botId: "bad:id" })).status).toBe(400);

    // Ordinary user mints their own token
    const joeMintRes = await api(app, joeSession, "POST", "/api/v1/tokens", {
      tenant, name: "Joe Read", scopes: ["boards:read"],
    });
    expect(joeMintRes.status).toBe(201);
    const joeTok = await joeMintRes.json();
    expect(joeTok.token).toMatch(/^pl_/);
    expect(joeTok.user).toBe("dev:joe");

    // Admin mints full token, read-only token, board-scoped token, and bot:<botId> token
    const botRes = await api(app, annSession, "POST", "/api/v1/tokens", {
      tenant, name: "CI Bot", scopes: ["boards:read", "boards:write", "ai-runs:write"], botId: "ci-1",
    });
    expect(botRes.status).toBe(201);
    const botTok = await botRes.json();
    expect(botTok.user).toBe("bot:ci-1");
    // Minting bot:* does NOT grant implicit board access
    expect((await api(app, botTok.token, "GET", `/api/v1/boards/${board}`)).status).toBe(404);
    await app.registry.setGrant(board, "bot:ci-1", "editor");
    expect((await api(app, botTok.token, "GET", `/api/v1/boards/${board}`)).status).toBe(200);

    // Admin lists all tenant tokens and filters by user; plaintext secrets never returned
    const allList = await (await api(app, annSession, "GET", `/api/v1/tokens?tenant=${tenant}`)).json();
    expect(allList.tokens.length).toBe(2);
    expect(JSON.stringify(allList)).not.toContain(joeTok.token);
    expect(JSON.stringify(allList)).not.toContain(botTok.token);
    const botList = await (await api(app, annSession, "GET", `/api/v1/tokens?tenant=${tenant}&user=bot:ci-1`)).json();
    expect(botList.tokens.map(t => t.id)).toEqual([botTok.id]);
    expect(botList.tokens[0].lastUsedAt).toBeNumber();

    // Ordinary user cannot revoke another user's token
    expect((await api(app, joeSession, "DELETE", `/api/v1/tokens/${botTok.id}?tenant=${tenant}`)).status).toBe(403);

    // Board-scoped admin token cannot administer /api/v1/tokens
    const scopedAdminRes = await api(app, annSession, "POST", "/api/v1/tokens", {
      tenant, name: "Scoped", scopes: ["*"], boardScope: board,
    });
    const scopedAdmin = await scopedAdminRes.json();
    expect((await api(app, scopedAdmin.token, "GET", "/api/v1/tokens")).status).toBe(403);

    // Unified auth: single pl_... token works on /boards, /ws hello, and signed /blobs/* PUT + GET
    const writeRes = await api(app, annSession, "POST", "/api/v1/tokens", {
      tenant, name: "Ann Write", scopes: ["boards:read", "boards:write"],
    });
    const annWrite = await writeRes.json();
    const readRes = await api(app, annSession, "POST", "/api/v1/tokens", {
      tenant, name: "Ann Read", scopes: ["boards:read"],
    });
    const annRead = await readRes.json();

    // /boards GET honors scope and caps role (boards:read -> viewer, boards:write -> editor)
    const boardsRead = await (await api(app, annRead.token, "GET", "/boards")).json();
    expect(boardsRead.boards.find(b => b.id === board)?.role).toBe("viewer");
    const boardsWrite = await (await api(app, annWrite.token, "GET", "/boards")).json();
    expect(boardsWrite.boards.find(b => b.id === board)?.role).toBe("editor");

    // Unrelated admin routes reject pl_... tokens
    expect((await api(app, annWrite.token, "GET", "/admin/audit")).status).toBe(403);
    expect((await api(app, annWrite.token, "GET", "/tenants")).status).toBe(403);

    // /ws hello with boards:read token gets viewer; boards:write token gets editor and can PUT + GET signed blob
    const wsRead = await sock(app.server.wsUrl);
    wsRead.send({ t: "hello", v: 1, token: annRead.token, client: "c-read", board, since: 0 });
    const wRead = await wsRead.next(m => m.t === "welcome", "read welcome", 2500);
    expect(wRead.role).toBe("viewer");

    const wsWrite = await sock(app.server.wsUrl);
    wsWrite.send({ t: "hello", v: 1, token: annWrite.token, client: "c-write", board, since: 0 });
    const wWrite = await wsWrite.next(m => m.t === "welcome", "write welcome", 2500);
    expect(wWrite.role).toBe("editor");

    // Request signed PUT blob URL via /ws using pl_... token, upload AST blob, then GET via viewer token
    const ast = await makeAstBlob(sampleAst());
    wsWrite.send({ t: "blob", sha1: ast.sha256, put: true });
    const putUrlMsg = await wsWrite.next(m => m.t === "blob" && m.sha1 === ast.sha256, "put blob url", 2500);
    const putRes = await fetch(app.server.url + putUrlMsg.url, {
      method: "PUT",
      headers: { "content-length": String(ast.bytes.byteLength) },
      body: ast.bytes,
    });
    expect(putRes.status).toBe(201);
    // Verb restriction: PUT URL cannot be used with GET
    expect((await fetch(app.server.url + putUrlMsg.url, { method: "GET" })).status).toBe(405);

    wsRead.send({ t: "blob", sha1: ast.sha256 });
    const getUrlMsg = await wsRead.next(m => m.t === "blob" && m.sha1 === ast.sha256, "get blob url", 2500);
    const getRes = await fetch(app.server.url + getUrlMsg.url);
    expect(getRes.status).toBe(200);
    expect(new Uint8Array(await getRes.arrayBuffer())).toEqual(ast.bytes);

    await wsRead.close();
    await wsWrite.close();

    // Revoke token -> immediate rejection on /api/v1/*, /boards, and /ws
    expect((await api(app, annSession, "DELETE", `/api/v1/tokens/${annRead.id}?tenant=${tenant}`)).status).toBe(200);
    expect((await api(app, annRead.token, "GET", "/api/v1/boards")).status).toBe(401);
    expect((await api(app, annRead.token, "GET", "/boards")).status).toBe(401);
    const wsRevoked = await sock(app.server.wsUrl);
    wsRevoked.send({ t: "hello", v: 1, token: annRead.token, client: "c-rev", board, since: 0 });
    await wsRevoked.whenClosed(2500);
    expect(wsRevoked.msgs.some(m => m.t === "welcome")).toBe(false);
  } finally {
    await app.stop();
  }
}, 15000);

test("Slice B: no privilege leakage between session and differently scoped tokens during cached/batched role rechecks", async () => {
  const reg = memoryRegistry();
  const t = await reg.createTenant({ name: "Org", domain: "org.test" });
  const sp = await reg.createSpace({ tenant: t.id, name: "S", owner: "dev:ann" });
  const b1 = await reg.createBoard({ tenant: t.id, space: sp.id, title: "B1", owner: "dev:ann" });
  const b2 = await reg.createBoard({ tenant: t.id, space: sp.id, title: "B2", owner: "dev:ann" });
  const rc = roleCache({ registry: reg });
  const auth = authPort({
    tenancy: rc,
    apiTokens: {
      verify: async () => null,
      check: async (id, board) => {
        const tok = id.apiToken;
        if (tok.boardScope != null && tok.boardScope !== board) return false;
        const brd = await reg.board(board);
        return Boolean(brd && brd.tenant === tok.tenant);
      },
    },
  });

  const sessionId = { user: "dev:ann", name: "ann", email: null, domain: "org.test" };
  const readTok = { ...sessionId, apiToken: { tokenId: "at-r", tenant: t.id, boardScope: null, scopes: ["boards:read"] } };
  const writeTok = { ...sessionId, apiToken: { tokenId: "at-w", tenant: t.id, boardScope: null, scopes: ["boards:write"] } };
  const otherBoardTok = { ...sessionId, apiToken: { tokenId: "at-b2", tenant: t.id, boardScope: b2.id, scopes: ["*"] } };
  const webhooksOnlyTok = { ...sessionId, apiToken: { tokenId: "at-wh", tenant: t.id, boardScope: null, scopes: ["webhooks:read"] } };

  // Warm cache with full session (owner), then check scoped tokens — must NOT inherit owner!
  expect(await auth.role(sessionId, b1.id)).toBe("owner");
  expect(await auth.role(readTok, b1.id)).toBe("viewer");
  expect(await auth.role(writeTok, b1.id)).toBe("editor");
  expect(await auth.role(otherBoardTok, b1.id)).toBeNull();
  expect(await auth.role(webhooksOnlyTok, b1.id)).toBeNull();

  // Batched rolesFor with all five identities of the SAME user simultaneously
  const batch = await auth.rolesFor(b1.id, [sessionId, readTok, writeTok, otherBoardTok, webhooksOnlyTok]);
  expect(batch.size).toBe(5);
  expect(batch.get(identityKey(sessionId))).toBe("owner");
  expect(batch.get(identityKey(readTok))).toBe("viewer");
  expect(batch.get(identityKey(writeTok))).toBe("editor");
  expect(batch.get(identityKey(otherBoardTok))).toBeNull();
  expect(batch.get(identityKey(webhooksOnlyTok))).toBeNull();
});

test("Slice B: server apiLimiter throttles /api/v1/* invalid-token floods (401 -> 429) before verifyApiToken", async () => {
  let verifyCalls = 0;
  const apiHandler = publicApiRoutes({
    verifyApiToken: async () => { verifyCalls++; return null; },
    boards: { list: () => [], create: () => ({ id: "b", title: "t" }), get: () => null },
    webhooks: { list: () => [], create: () => ({ id: "w", url: "https://a.test", events: ["board.changed"] }), remove: () => false },
  });
  const r = await rig();
  const srv = createServer({
    auth: {},
    registry: {},
    store: r.store,
    bus: r.bus,
    port: 0,
    static: false,
    trustProxy: true,
    rateLimit: { apiBurst: 3, apiRefillPerSec: 0.01 },
    http: (req, url) => apiHandler.handle(req, url),
  });
  try {
    const reqs = [];
    for (let i = 0; i < 6; i++) {
      reqs.push(await fetch(srv.url + "/api/v1/boards", {
        headers: { authorization: "Bearer pl_invalid", "x-forwarded-for": "198.51.100.42" },
      }));
    }
    expect(reqs.slice(0, 3).map(r => r.status)).toEqual([401, 401, 401]);
    expect(reqs.slice(3).map(r => r.status)).toEqual([429, 429, 429]);
    // Registry verifyApiToken was NEVER called for the 429-throttled requests!
    expect(verifyCalls).toBe(3);

    // Different trusted-proxy client IP has its own bucket
    const otherIp = await fetch(srv.url + "/api/v1/boards", {
      headers: { authorization: "Bearer pl_invalid", "x-forwarded-for": "198.51.100.99" },
    });
    expect(otherIp.status).toBe(401);
    expect(verifyCalls).toBe(4);
  } finally {
    await srv.stop();
  }
});

test("Slice C: session admin webhook CRUD, PATCH URL reseal & rotateSecret, /test ping, and /deliveries history", async () => {
  const received = [];
  let failNext = false;
  const env = envOf();
  const app = await start(env, {
    adapters: { webhookLookup: async () => [{ address: "93.184.216.34" }] },
    fetch: async (url, init) => {
      received.push({ url, ...init });
      if (failNext) {
        failNext = false;
        return new Response("err", { status: 502 });
      }
      return new Response("ok", { status: 200 });
    },
  });
  try {
    const board = app.devBoard;
    const { tenant } = await app.registry.board(board);
    await app.registry.addTenantAdmin(tenant, "dev:ann");
    await app.registry.touchMember(tenant, { user: "dev:joe", name: "joe", email: null });

    const issuer = await sessions({ key: env.COOKIE_KEY });
    const annSession = await issuer.issue({ user: "dev:ann", name: "ann", email: null, domain: null });
    const joeSession = await issuer.issue({ user: "dev:joe", name: "joe", email: null, domain: null });

    // Non-admin session rejected
    expect((await api(app, joeSession, "GET", `/api/v1/webhooks?tenant=${tenant}`)).status).toBe(403);

    // Admin session creates webhook
    const createdRes = await api(app, annSession, "POST", "/api/v1/webhooks", {
      tenant,
      url: "https://hooks.example.org/v1",
      events: ["board.changed"],
    });
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()).webhook;
    expect(created.secret).toMatch(/^whsec_/);

    // PATCH URL without rotating secret: must reseal secret under new URL and NOT reveal secret
    const patchUrlRes = await api(app, annSession, "PATCH", `/api/v1/webhooks/${created.id}?tenant=${tenant}`, {
      url: "https://hooks.example.net/v2",
      active: false,
    });
    expect(patchUrlRes.status).toBe(200);
    const patched = (await patchUrlRes.json()).webhook;
    expect(patched.url).toBe("https://hooks.example.net/v2");
    expect(patched.active).toBe(false);
    expect(patched.events).toEqual(["board.changed"]); // omitted field preserved
    expect(patched.secret).toBeUndefined();

    // Test ping verifies original secret still works after URL reseal
    const ping1 = await api(app, annSession, "POST", `/api/v1/webhooks/${created.id}/test?tenant=${tenant}`, {});
    expect(ping1.status).toBe(200);
    const p1Body = await ping1.json();
    expect(p1Body.delivery).toMatchObject({ ok: true, status: 200 });
    expect(typeof p1Body.delivery.durationMs).toBe("number");
    expect(await verifyWebhookSignature(created.secret, received[0].body, received[0].headers["x-plenary-signature"])).toBe(true);
    expect(JSON.parse(received[0].body).type).toBe("webhook.test");

    // PATCH rotateSecret reveals new secret once and signs subsequent deliveries with it
    const rotRes = await api(app, annSession, "PATCH", `/api/v1/webhooks/${created.id}?tenant=${tenant}`, {
      rotateSecret: true,
      active: true,
    });
    expect(rotRes.status).toBe(200);
    const rotated = (await rotRes.json()).webhook;
    expect(rotated.secret).toMatch(/^whsec_/);
    expect(rotated.secret).not.toBe(created.secret);

    // Failed attempt (502 -> retry -> 200) records both attempts in deliveries log
    failNext = true;
    const ping2 = await api(app, annSession, "POST", `/api/v1/webhooks/${created.id}/test?tenant=${tenant}`, {});
    expect(ping2.status).toBe(200);
    expect((await ping2.json()).delivery).toMatchObject({ ok: true, status: 200, attempts: 2 });
    const lastSent = received[received.length - 1];
    expect(await verifyWebhookSignature(rotated.secret, lastSent.body, lastSent.headers["x-plenary-signature"])).toBe(true);

    // GET deliveries returns newest-first log without secrets or signatures
    const delRes = await api(app, annSession, "GET", `/api/v1/webhooks/${created.id}/deliveries?tenant=${tenant}`);
    expect(delRes.status).toBe(200);
    const delText = await delRes.text();
    expect(delText).not.toContain(created.secret);
    expect(delText).not.toContain(rotated.secret);
    expect(delText).not.toContain("v1=");
    const { deliveries } = JSON.parse(delText);
    expect(deliveries.length).toBe(3);
    expect(deliveries.some(d => d.status === 502 && d.ok === false && d.error === "upstream-5xx")).toBe(true);
    expect(deliveries.filter(d => d.status === 200 && d.ok === true).length).toBe(2);

    // SSRF rejection on PATCH
    expect((await api(app, annSession, "PATCH", `/api/v1/webhooks/${created.id}?tenant=${tenant}`, { url: "https://127.0.0.1/bad" })).status).toBe(400);
  } finally {
    await app.stop();
  }
}, 15000);

test("Slice D: session/dev POST ai-runs and 3-way merge UIArtboard revert preserving subsequent human edits across restart", async () => {
  const env = envOf();
  let app = await start(env);
  try {
    const board = app.devBoard;
    const { tenant } = await app.registry.board(board);
    const path = `/api/v1/boards/${board}/ai-runs`;

    // Viewer dev token rejected (403) on POST ai-runs; editor dev token accepted (201)
    const simpleEl = makeElement("rectangle", { id: "r1", x: 10 });
    expect((await api(app, "joe", "POST", path, { summary: "nope", inverseOps: [{ stream: "board", op: { elements: [simpleEl] } }] })).status).toBe(403);
    const edCreate = await api(app, "ed", "POST", path, { summary: "by-ed", inverseOps: [{ stream: "board", op: { elements: [simpleEl] } }] });
    expect(edCreate.status).toBe(201);
    const edRun = (await edCreate.json()).run;
    expect(edRun.actor).toBe("dev:ed");
    expect(edRun.tenant).toBe(tenant);

    // Prepare 3 UIArtboard AST versions:
    // 1. preAI: Title="Initial Title", Subtitle="Initial Subtitle"
    // 2. postAI: AI changes Title="AI Title", Subtitle stays "Initial Subtitle"
    // 3. live (after human edit): Title="AI Title", Subtitle="Human Edited Subtitle"
    const preAiBlob = await makeAstBlob(sampleAst({ title: "Initial Title", subtitle: "Initial Subtitle" }));
    const postAiBlob = await makeAstBlob(sampleAst({ title: "AI Title", subtitle: "Initial Subtitle" }));
    const liveBlob = await makeAstBlob(sampleAst({ title: "AI Title", subtitle: "Human Edited Subtitle" }));

    await app.server.blobs.put(tenant, preAiBlob.sha256, preAiBlob.bytes);
    await app.server.blobs.put(tenant, postAiBlob.sha256, postAiBlob.bytes);
    await app.server.blobs.put(tenant, liveBlob.sha256, liveBlob.bytes);

    // Connect as editor on /ws and commit preAI -> postAI artboard
    const s = await sock(app.server.wsUrl);
    s.send({ t: "hello", v: 1, token: "ann", client: "ann", board, since: 0 });
    await s.next(m => m.t === "welcome", "welcome", 2500);

    const artPre = makeElement("rectangle", {
      id: "ab-1", x: 100, y: 100, width: 800, height: 600, version: 1, versionNonce: 1,
      customData: { artboard: { schema: "ui-ast-v1", astSha256: preAiBlob.sha256 }, extraMeta: "keep-me" },
    });
    const artPost = {
      ...artPre, version: 2, versionNonce: 2,
      customData: { artboard: { schema: "ui-ast-v1", astSha256: postAiBlob.sha256 }, extraMeta: "keep-me" },
    };
    s.send({ t: "op", id: "ann:1", sentAt: 0, stream: "board", op: { elements: [artPre] } });
    await s.next(m => m.t === "ack" && m.id === "ann:1", "ack pre", 2500);
    s.send({ t: "op", id: "ann:2", sentAt: 1, stream: "board", op: { elements: [artPost] } });
    await s.next(m => m.t === "ack" && m.id === "ann:2", "ack post", 2500);

    // Record AI run via session Bearer token (with inverseOp pointing to preAiBlob, WITHOUT client sending postAiSha)
    const issuer = await sessions({ key: env.COOKIE_KEY });
    const annSession = await issuer.issue({ user: "dev:ann", name: "ann", email: null, domain: null });
    const invEl = { ...artPre, version: 3, versionNonce: 3 };
    const runRes = await api(app, annSession, "POST", path, {
      summary: "AI updated title",
      inverseOps: [{ stream: "board", op: { elements: [invEl] } }],
    });
    expect(runRes.status).toBe(201);
    const { run } = await runRes.json();

    // Subsequent human edit: updates Subtitle in AST AND moves artboard to x=250
    const artHuman = {
      ...artPost, x: 250, version: 4, versionNonce: 4,
      customData: { artboard: { schema: "ui-ast-v1", astSha256: liveBlob.sha256 }, extraMeta: "human-meta" },
    };
    s.send({ t: "op", id: "ann:3", sentAt: 2, stream: "board", op: { elements: [artHuman] } });
    await s.next(m => m.t === "ack" && m.id === "ann:3", "ack human", 2500);
    await s.close();

    // Restart server to verify post-AI AST hash survives restart!
    await app.stop();
    app = await start(env);

    const s2 = await sock(app.server.wsUrl);
    s2.send({ t: "hello", v: 1, token: "ann", client: "ann2", board, since: 0 });
    await s2.next(m => m.t === "welcome", "welcome2", 2500);

    // Revert the AI run
    const revRes = await api(app, annSession, "POST", `${path}/${run.id}/revert`, {});
    expect(revRes.status).toBe(200);
    const revBody = await revRes.json();
    expect(revBody.revertedAt).toBeGreaterThan(0);

    const entriesMsg = await s2.next(m => m.t === "entries" && m.entries?.some(e => e.op?.elements?.[0]?.id === "ab-1"), "merged revert entry", 2500);
    const mergedEl = entriesMsg.entries[0].op.elements[0];
    // Human element metadata & position preserved!
    expect(mergedEl.x).toBe(250);
    expect(mergedEl.customData.extraMeta).toBe("human-meta");
    expect(mergedEl.version).toBe(5);
    const mergedSha = mergedEl.customData.artboard.astSha256;
    expect(mergedSha).not.toBe(preAiBlob.sha256);
    expect(mergedSha).not.toBe(postAiBlob.sha256);
    expect(mergedSha).not.toBe(liveBlob.sha256);

    // Inspect merged AST blob: AI's Title change is undone, human's Subtitle edit is preserved!
    const mergedBytes = await app.server.blobs.get(tenant, mergedSha);
    expect(mergedBytes).toBeInstanceOf(Uint8Array);
    const mergedDoc = JSON.parse(new TextDecoder().decode(mergedBytes.subarray(PLAST1_PREFIX.length)));
    expect(mergedDoc.nodes.nTitle.text).toBe("Initial Title");
    expect(mergedDoc.nodes.nSub.text).toBe("Human Edited Subtitle");

    // Repeated revert is idempotent
    const rev2 = await api(app, annSession, "POST", `${path}/${run.id}/revert`, {});
    expect(rev2.status).toBe(200);
    expect(await rev2.json()).toEqual(revBody);
    await s2.close();

    // Missing blob fails explicitly (409) without overwriting newer edits or marking revertedAt
    const missingPre = await makeAstBlob(sampleAst({ title: "Missing Pre" }));
    const missingPost = await makeAstBlob(sampleAst({ title: "Missing Post" }));
    const live2 = await makeAstBlob(sampleAst({ title: "Human Live 2" }));
    await app.server.blobs.put(tenant, live2.sha256, live2.bytes);
    const s3 = await sock(app.server.wsUrl);
    s3.send({ t: "hello", v: 1, token: "ann", client: "ann3", board, since: 0 });
    await s3.next(m => m.t === "welcome", "welcome3", 2500);
    const ab2Post = makeElement("rectangle", {
      id: "ab-2", version: 2, versionNonce: 2,
      customData: { artboard: { schema: "ui-ast-v1", astSha256: missingPost.sha256 } },
    });
    s3.send({ t: "op", id: "ann3:1", sentAt: 0, stream: "board", op: { elements: [ab2Post] } });
    await s3.next(m => m.t === "ack" && m.id === "ann3:1", "ack ab2 post", 2500);
    const run2 = (await (await api(app, annSession, "POST", path, {
      summary: "missing blobs",
      inverseOps: [{ stream: "board", op: { elements: [{ ...ab2Post, version: 3, customData: { artboard: { schema: "ui-ast-v1", astSha256: missingPre.sha256 } } }] } }],
    })).json()).run;
    s3.send({ t: "op", id: "ann3:2", sentAt: 1, stream: "board", op: { elements: [{ ...ab2Post, version: 4, customData: { artboard: { schema: "ui-ast-v1", astSha256: live2.sha256 } } }] } });
    await s3.next(m => m.t === "ack" && m.id === "ann3:2", "ack ab2 live", 2500);
    await s3.close();

    const failRev = await api(app, annSession, "POST", `${path}/${run2.id}/revert`, {});
    expect(failRev.status).toBe(409);
    expect((await failRev.json()).error.code).toBe("merge-unavailable");
    expect((await app.registry.getAiRun({ tenant, board, id: run2.id })).revertedAt).toBeNull();

    // AI-created artboard (inverse is tombstone delete):
    // 1) Untouched -> cleanly deleted on revert
    // 2) Subsequently edited by human -> fails explicitly with 409 merge-unavailable without marking reverted
    const abCreated1 = makeElement("image", {
      id: "ab-created-1", version: 1, versionNonce: 1,
      customData: { artboard: { kind: "ui-ast-v1", astSha256: postAiBlob.sha256, rev: 1, width: 800, height: 600 } },
    });
    const abCreated2 = makeElement("image", {
      id: "ab-created-2", version: 1, versionNonce: 1,
      customData: { artboard: { kind: "ui-ast-v1", astSha256: postAiBlob.sha256, rev: 1, width: 800, height: 600 } },
    });
    const s4 = await sock(app.server.wsUrl);
    s4.send({ t: "hello", v: 1, token: "ann", client: "ann4", board, since: 0 });
    await s4.next(m => m.t === "welcome", "welcome4", 2500);
    s4.send({ t: "op", id: "ann4:1", sentAt: 0, stream: "board", op: { elements: [abCreated1, abCreated2] } });
    await s4.next(m => m.t === "ack" && m.id === "ann4:1", "ack ab created", 2500);

    const runCreated1 = (await (await api(app, annSession, "POST", path, {
      summary: "AI created untouched artboard",
      inverseOps: [{ stream: "board", op: { elements: [{ ...abCreated1, isDeleted: true, version: 2, versionNonce: 2 }] } }],
    })).json()).run;
    const runCreated2 = (await (await api(app, annSession, "POST", path, {
      summary: "AI created edited artboard",
      inverseOps: [{ stream: "board", op: { elements: [{ ...abCreated2, isDeleted: true, version: 2, versionNonce: 2 }] } }],
    })).json()).run;

    // Human edits abCreated2 before revert
    s4.send({
      t: "op", id: "ann4:2", sentAt: 1, stream: "board",
      op: { elements: [{ ...abCreated2, version: 2, versionNonce: 9, customData: { artboard: { kind: "ui-ast-v1", astSha256: liveBlob.sha256, rev: 2, width: 800, height: 600 } } }] },
    });
    await s4.next(m => m.t === "ack" && m.id === "ann4:2", "ack abCreated2 human edit", 2500);
    await s4.close();

    // Untouched AI-created artboard reverts cleanly (isDeleted: true)
    const okCreatedRev = await api(app, annSession, "POST", `${path}/${runCreated1.id}/revert`, {});
    expect(okCreatedRev.status).toBe(200);
    expect((await app.registry.getAiRun({ tenant, board, id: runCreated1.id })).revertedAt).toBeGreaterThan(0);

    // Human-edited AI-created artboard fails explicitly with 409 merge-unavailable (not silently marked reverted)
    const failCreatedRev = await api(app, annSession, "POST", `${path}/${runCreated2.id}/revert`, {});
    expect(failCreatedRev.status).toBe(409);
    expect((await failCreatedRev.json()).error.code).toBe("merge-unavailable");
    expect((await app.registry.getAiRun({ tenant, board, id: runCreated2.id })).revertedAt).toBeNull();

    // Race window: human edits artboard AFTER AI commit (v2) and BEFORE POST /ai-runs (invEl v3).
    // capturePostAiAst must still capture the v2 post-AI hash from store history, not the v3 human hash.
    const abRacePre = makeElement("image", {
      id: "ab-race", x: 10, y: 10, version: 1, versionNonce: 1,
      customData: { artboard: { kind: "ui-ast-v1", astSha256: preAiBlob.sha256, rev: 1, width: 800, height: 600 } },
    });
    const abRacePost = { ...abRacePre, version: 2, versionNonce: 2, customData: { artboard: { kind: "ui-ast-v1", astSha256: postAiBlob.sha256, rev: 2, width: 800, height: 600 } } };
    const abRaceHuman = { ...abRacePost, version: 3, versionNonce: 3, customData: { artboard: { kind: "ui-ast-v1", astSha256: liveBlob.sha256, rev: 3, width: 800, height: 600 } } };
    const s5 = await sock(app.server.wsUrl);
    s5.send({ t: "hello", v: 1, token: "ann", client: "ann5", board, since: 0 });
    await s5.next(m => m.t === "welcome", "welcome5", 2500);
    s5.send({ t: "op", id: "ann5:1", sentAt: 0, stream: "board", op: { elements: [abRacePre] } });
    await s5.next(m => m.t === "ack" && m.id === "ann5:1", "ack race pre", 2500);
    s5.send({ t: "op", id: "ann5:2", sentAt: 1, stream: "board", op: { elements: [abRacePost] } });
    await s5.next(m => m.t === "ack" && m.id === "ann5:2", "ack race post", 2500);
    // Human commits BEFORE POST /ai-runs!
    s5.send({ t: "op", id: "ann5:3", sentAt: 2, stream: "board", op: { elements: [abRaceHuman] } });
    await s5.next(m => m.t === "ack" && m.id === "ann5:3", "ack race human", 2500);

    const runRace = (await (await api(app, annSession, "POST", path, {
      summary: "AI edit with pre-journal human race",
      inverseOps: [{ stream: "board", op: { elements: [{ ...abRacePre, version: 3, versionNonce: 4 }] } }],
    })).json()).run;
    const raceRev = await api(app, annSession, "POST", `${path}/${runRace.id}/revert`, {});
    expect(raceRev.status).toBe(200);
    const raceEntries = await s5.next(
      m => m.t === "entries" && m.entries?.some(e => e.op?.elements?.[0]?.id === "ab-race" && e.op.elements[0].version === 4),
      "race merged revert entry",
      2500,
    );
    await s5.close();
    const raceEl = raceEntries.entries.find(e => e.op?.elements?.[0]?.id === "ab-race").op.elements[0];
    expect(raceEl.customData.artboard.rev).toBe(4);
    const raceMergedBytes = await app.server.blobs.get(tenant, raceEl.customData.artboard.astSha256);
    const raceMergedDoc = JSON.parse(new TextDecoder().decode(raceMergedBytes.subarray(PLAST1_PREFIX.length)));
    expect(raceMergedDoc.nodes.nTitle.text).toBe("Initial Title");
    expect(raceMergedDoc.nodes.nSub.text).toBe("Human Edited Subtitle");
  } finally {
    await app.stop();
  }
}, 20000);

test("Slice B: expiring pl_ token closes live /ws socket on expiry and tokens:write cannot escalate scopes", async () => {
  const env = envOf();
  const app = await start(env);
  try {
    const board = app.devBoard;
    const { tenant } = await app.registry.board(board);
    await app.registry.addTenantAdmin(tenant, "dev:ann");
    const issuer = await sessions({ key: env.COOKIE_KEY });
    const annSession = await issuer.issue({ user: "dev:ann", name: "ann", email: null, domain: null });

    // Mint a tokens:write-only admin API token; verify it CANNOT mint "*" or "boards:write"
    const narrowRes = await api(app, annSession, "POST", "/api/v1/tokens", {
      tenant, name: "Narrow Admin", scopes: ["tokens:write"],
    });
    expect(narrowRes.status).toBe(201);
    const narrowTok = (await narrowRes.json()).token;

    const escalateStar = await api(app, narrowTok, "POST", "/api/v1/tokens", {
      name: "Escalate Star", scopes: ["*"],
    });
    expect(escalateStar.status).toBe(403);
    expect((await escalateStar.json()).error.code).toBe("insufficient-scope");

    const escalateBoards = await api(app, narrowTok, "POST", "/api/v1/tokens", {
      name: "Escalate Boards", scopes: ["boards:write"],
    });
    expect(escalateBoards.status).toBe(403);

    const sameScope = await api(app, narrowTok, "POST", "/api/v1/tokens", {
      name: "Same Scope", scopes: ["tokens:write"],
    });
    expect(sameScope.status).toBe(201);

    // Mint a short-lived pl_ token (expires in 250ms), open /ws BEFORE expiry, verify gateway closes it upon expiry
    const expRes = await api(app, annSession, "POST", "/api/v1/tokens", {
      tenant, name: "Short Lived", scopes: ["boards:read"], expiresAt: Date.now() + 250,
    });
    expect(expRes.status).toBe(201);
    const shortTok = (await expRes.json()).token;

    const ws = await sock(app.server.wsUrl);
    ws.send({ t: "hello", v: 1, token: shortTok, client: "c-exp", board, since: 0 });
    const welcome = await ws.next(m => m.t === "welcome", "short-lived welcome", 2500);
    expect(welcome.role).toBe("viewer");

    // Socket must be closed by the gateway's expiry timer shortly after expiry
    const closed = await ws.whenClosed(2500);
    expect(closed.code).toBe(1008);
    expect(ws.msgs.some(m => m.t === "error" && m.code === "auth")).toBe(true);
  } finally {
    await app.stop();
  }
}, 15000);

test("Slice E: Compose, Helm, and enterprise docs parity checks", () => {
  const root = join(import.meta.dir, "../..");
  const compose = readFileSync(join(root, "deploy/compose.yml"), "utf8");
  const ent = readFileSync(join(root, "deploy/docker-compose.enterprise.yml"), "utf8");
  const cluster = readFileSync(join(root, "deploy/cluster.compose.yml"), "utf8");
  const values = readFileSync(join(root, "deploy/helm/plenary/values.yaml"), "utf8");
  const helpers = readFileSync(join(root, "deploy/helm/plenary/templates/_helpers.tpl"), "utf8");
  const deploy = readFileSync(join(root, "deploy/helm/plenary/templates/deployment.yaml"), "utf8");
  const secret = readFileSync(join(root, "deploy/helm/plenary/templates/secret.yaml"), "utf8");
  const docs = readFileSync(join(root, "docs/enterprise-hosting.md"), "utf8");

  // All 3 Compose variants pass PLENARY_SANDBOX_ORIGIN, WEBHOOK_EGRESS_PROXY (no empty default), and PLENARY_TRUST_PROXY
  for (const text of [compose, ent, cluster]) {
    expect(text).toContain("PLENARY_SANDBOX_ORIGIN:");
    expect(text).toMatch(/^\s+WEBHOOK_EGRESS_PROXY:\s*$/m);
    expect(text).toContain("PLENARY_TRUST_PROXY:");
  }
  // compose.yml passes PUBLIC_URL and OIDC_*
  for (const k of ["PUBLIC_URL:", "OIDC_ISSUER_URL:", "OIDC_CLIENT_ID:", "OIDC_CLIENT_SECRET:", "OIDC_REDIRECT_URI:"]) {
    expect(compose).toContain(k);
  }
  // Helm passes sandboxOrigin, trustProxy, and webhookEgressProxy in Secret (not Deployment env), and allows simultaneous OIDC + Google
  expect(values).toContain("sandboxOrigin:");
  expect(values).toContain("trustProxy:");
  expect(values).toContain("webhookEgressProxy:");
  expect(deploy).toContain("PLENARY_SANDBOX_ORIGIN");
  expect(deploy).toContain("PLENARY_TRUST_PROXY");
  expect(deploy).not.toContain("WEBHOOK_EGRESS_PROXY");
  expect(secret).toContain("WEBHOOK_EGRESS_PROXY");
  expect(helpers).not.toContain("Cannot configure both Generic OIDC");

  // Enterprise docs cover all required operational topics
  for (const term of [
    "PLENARY_SANDBOX_ORIGIN",
    "PLENARY_TRUST_PROXY",
    "WEBHOOK_EGRESS_PROXY",
    "webhook.key",
    "/api/v1/tokens",
    "/api/v1/webhooks",
    "PATCH /api/v1/webhooks/:id",
    "POST /api/v1/webhooks/:id/test",
    "GET /api/v1/webhooks/:id/deliveries",
    "plenary_owner",
    "reg_webhook_deliveries",
  ]) {
    expect(docs).toContain(term);
  }
});
