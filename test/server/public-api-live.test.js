import { test, expect, afterAll } from "bun:test";
import { sessions } from "../../server/adapters/driven/auth/session.js";
import { start } from "../../server/main.js";
import { sock } from "./rig.js";
import { cleanup, tempDir, until } from "./helpers.js";
import { verifyWebhookSignature } from "../../server/core/webhooks.js";
import { makeElement } from "../../packages/core/model.js";

afterAll(cleanup);

const environment = () => ({
  PLENARY_DATA_DIR: tempDir(),
  PORT: "0",
  LOG_LEVEL: "error",
  COOKIE_KEY: "k".repeat(40),
  PLENARY_DEV_TOKENS: JSON.stringify({ ann: { name: "ann", role: "owner" }, joe: { name: "joe", role: "viewer" } }),
});
const request = (app, token, path, body) =>
  fetch(app.server.url + "/api/v1/" + path, {
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
  });
async function join(app) {
  const s = await sock(app.server.wsUrl);
  s.send({ t: "hello", v: 1, token: "ann", client: "ann", board: app.devBoard, since: 0 });
  await s.next((m) => m.t === "welcome", "welcome", 2500);
  return s;
}
async function setup(app) {
  const board = app.devBoard;
  const { tenant } = await app.registry.board(board);
  await app.registry.addTenantAdmin(tenant, "dev:ann");
  const mint = async (user, options = {}) =>
    (await app.registry.createApiToken({ tenant, user, scopes: ["*"], ...options })).token;
  return { tenant, board, mint, token: await mint("dev:ann"), viewer: await mint("dev:joe") };
}
const subscription = { url: "https://hooks.example.org/path", events: ["comment.added", "board.changed"] };

test("live public API enforces tenant, board and admin boundaries and persists local webhook key without COOKIE_KEY", async () => {
  const env = { ...environment(), COOKIE_KEY: undefined };
  let app = await start(env);
  try {
    const { token, mint, viewer, board, tenant } = await setup(app);
    const scoped = await mint("dev:ann", { boardScope: board });
    expect((await (await request(app, scoped, "boards")).json()).boards.map((b) => b.id)).toEqual([board]);
    expect((await request(app, scoped, "boards/other")).status).toBe(404);
    expect((await request(app, scoped, "boards", { title: "extra" })).status).toBe(403);
    expect((await request(app, scoped, "webhooks")).status).toBe(403);
    expect((await request(app, viewer, "webhooks")).status).toBe(403);
    // Single-node without COOKIE_KEY persists a local 0600 webhook encryption key under PLENARY_DATA_DIR.
    const hookRes = await request(app, token, "webhooks", subscription);
    expect(hookRes.status).toBe(201);
    const hook = (await hookRes.json()).webhook;
    expect(hook.secret).toMatch(/^whsec_/);
    const created = await request(app, token, "boards", { title: "extra" });
    expect(created.status).toBe(201);
    const extra = (await created.json()).board;
    expect(extra.tenant).toBe(tenant);
    expect((await request(app, scoped, "boards/" + extra.id)).status).toBe(404);
    expect((await (await request(app, token, "boards")).json()).boards.some((b) => b.id === extra.id)).toBe(true);
    expect((await (await fetch(app.server.url + "/health")).json()).http).toBeDefined();
    const path = "boards/" + board + "/ai-runs";
    expect(
      (await request(app, token, path, { summary: "oops", inverseOps: [{ stream: "board", op: { elements: [{}] } }] }))
        .status,
    ).toBe(400);
    expect((await request(app, token, path, { summary: "x".repeat(65536) })).status).toBe(413);
    expect((await request(app, await mint("dev:ann", { scopes: ["boards:read"] }), path)).status).toBe(403);
    // Restart without COOKIE_KEY: persisted webhook key must still decrypt the webhook for signed delivery.
    await app.stop();
    const delivered = [];
    app = await start(env, {
      adapters: { webhookLookup: async () => [{ address: "93.184.216.34" }] },
      fetch: async (_url, init) => {
        delivered.push(init);
        return new Response("ok", { status: 200 });
      },
    });
    const testPing = await request(app, token, `webhooks/${hook.id}/test`, {});
    expect(testPing.status).toBe(200);
    expect((await testPing.json()).delivery.ok).toBe(true);
    expect(delivered.length).toBe(1);
    expect(await verifyWebhookSignature(hook.secret, delivered[0].body, delivered[0].headers["x-plenary-signature"])).toBe(true);
  } finally {
    await app.stop();
  }
});

test("real commits sign human comments, suppress bot loops and coalesce board events", async () => {
  const sent = [];
  const app = await start(environment(), {
    adapters: { webhookLookup: async () => [{ address: "93.184.216.34" }] },
    fetch: async (url, init) => {
      sent.push({ url, ...init, event: JSON.parse(init.body) });
      return new Response("ok");
    },
  });
  try {
    const { token, board, tenant, mint } = await setup(app);
    const result = await request(app, token, "webhooks", subscription);
    expect(result.status).toBe(201);
    const { secret } = (await result.json()).webhook;
    expect(JSON.stringify(await app.registry.listWebhooks(tenant))).not.toContain(secret);
    expect(await (await request(app, token, "webhooks")).text()).not.toContain(secret);
    const s = await join(app);
    const anchor = { point: { x: 1, y: 2 } };
    s.send({ t: "op", id: "ann:1", stream: "records", sentAt: 0, op: { do: "thread", id: "first", text: "hello", anchor } });
    await s.next((m) => m.t === "ack", "human ack", 2500);
    s.send({ t: "op", id: "ann:2", stream: "records", sentAt: 1, op: { do: "resolve", id: "first" } });
    await s.next((m) => m.t === "ack" && m.id === "ann:2", "resolve ack", 2500);
    await app.registry.setGrant(board, "bot:one", "editor");
    const bot = await mint("bot:one", { boardScope: board });
    const path = "boards/" + board + "/ai-runs";
    const created = await request(app, bot, path, {
      summary: "bot",
      inverseOps: [{ stream: "records", op: { do: "thread", id: "second", text: "bot", anchor } }],
    });
    expect(created.status).toBe(201);
    const { run } = await created.json();
    expect((await request(app, bot, path + "/" + run.id + "/revert", {})).status).toBe(200);
    await s.next((m) => m.entries?.some((e) => e.by === "bot:one"), "bot comment", 2500);
    await until(() => sent.some((s) => s.event.type === "board.changed"), "debounce", 4500);
    expect(sent.map((s) => s.event.type)).toEqual(["comment.added", "board.changed"]);
    expect(sent[0].event.data).toEqual({
      boardId: board,
      threadId: "first",
      commentId: "first",
      text: "hello",
      anchor,
      actorType: "human",
      seq: 1,
    });
    expect(await verifyWebhookSignature(secret, sent[0].body, sent[0].headers["x-plenary-signature"])).toBe(true);
    await s.close();
  } finally {
    await app.stop();
  }
  expect(app.dispatcher.stats().pending).toBe(0);
}, 15000);

test("AI journal survives restart and sequenced revert is visible and idempotent", async () => {
  const env = environment();
  let app = await start(env);
  try {
    const { board, token, viewer } = await setup(app);
    const path = "boards/" + board + "/ai-runs";
    const el = makeElement("rectangle", { id: "rect", x: 0, y: 0, width: 20, height: 20 });
    const inverseOps = [{ stream: "board", op: { elements: [{ ...el, version: 2, x: 22 }] } }];
    const res = await request(app, token, path, { summary: "move", inverseOps });
    expect(res.status).toBe(201);
    const { run } = await res.json();
    await app.stop();
    app = await start(env);
    expect((await (await request(app, viewer, path + "?limit=1")).json()).runs).toEqual([run]);
    const revert = path + "/" + run.id + "/revert";
    expect((await request(app, viewer, revert, {})).status).toBe(403);
    const s = await join(app);
    const reply = await request(app, token, revert, {});
    expect(reply.status).toBe(200);
    const at = await reply.json();
    expect(at.revertedAt).toBeGreaterThan(0);
    const msg = await s.next((m) => m.t === "entries", "revert", 2500);
    expect(msg.entries[0].op.elements[0].x).toBe(22);
    expect(await (await request(app, token, revert, {})).json()).toEqual(at);
    expect(await app.store.lastSeq(run.tenant, board)).toBe(1);
    await s.close();
  } finally {
    await app.stop();
  }
  expect(app.dispatcher.stats().pending).toBe(0);
}, 15000);

test("partial remote revert leaves the journal open and a retry deduplicates the first op", async () => {
  const { remoteRooms } = await import("../../server/core/room-host.js");
  const { Replica } = await import("../../packages/protocol/replica.js");
  const app = await start(environment());
  const remote = remoteRooms({ bus: app.bus, node: "another-gateway", timeoutMs: 10000 });
  try {
    const { board, token, tenant } = await setup(app);
    const s = await join(app);
    const path = "boards/" + board + "/ai-runs";
    const rect = makeElement("rectangle", { id: "r", x: 15 });
    const inverseOps = ["r", "new"].map((id) => ({ stream: "board", op: { elements: [{ ...rect, id, version: 2 }] } }));
    const { run } = await (await request(app, token, path, { summary: "inverse", inverseOps })).json();
    s.send({ t: "op", id: "ann:1", sentAt: 0, stream: "board", op: { elements: [{ ...rect, version: 3, x: 30 }] } });
    await s.next((m) => m.t === "ack", "human edit", 2500);
    const host = app.server.rooms;
    app.server.rooms = remote;
    const publish = app.bus.publish;
    app.bus.publish = async (subject, m) => {
      if (m.msg?.t === "op" && m.msg.id.endsWith(":2")) throw Error("interrupted");
      return publish(subject, m);
    };
    const revert = path + "/" + run.id + "/revert";
    expect((await request(app, token, revert, {})).status).toBe(503);
    expect((await app.registry.getAiRun(run)).revertedAt).toBeNull();
    expect(await app.store.lastSeq(tenant, board)).toBe(2);
    app.bus.publish = publish;
    expect((await request(app, token, revert, {})).status).toBe(200);
    expect(await app.store.lastSeq(tenant, board)).toBe(3);
    await s.next((m) => m.entries?.some((e) => e.seq === 3), "complete revert", 2500);
    const replica = new Replica({ client: "ann" });
    for (const m of s.msgs) replica.receive(m);
    expect(replica.streams.board.get("r").x).toBe(30);
    expect(replica.streams.board.get("new").x).toBe(15);
    app.server.rooms = host;
    await s.close();
  } finally {
    await remote.close();
    await app.stop();
  }
}, 15000);

test("proxy configuration is validated before startup and redacted in child logs", async () => {
  const lines = [];
  const deps = { write: (line) => lines.push(line) };
  const refusal = await start({ ...environment(), WEBHOOK_EGRESS_PROXY: "socks://bad" }, deps).then(
    async app => { await app.stop(); return null; },
    err => err,
  );
  expect(refusal).toBeInstanceOf(Error);
  expect(refusal.message).toContain("WEBHOOK_EGRESS_PROXY");
  const proxy = "https://relayuser:private%2Fpassword@relay.example.org";
  const app = await start({ ...environment(), WEBHOOK_EGRESS_PROXY: proxy }, deps);
  try {
    app.log.child({ proxy }).error("private/password", { user: "relayuser", proxy });
    expect(lines.join("")).toContain("***");
    expect(lines.join("")).not.toMatch(/relayuser|private%2Fpassword|private\/password/);
  } finally {
    await app.stop();
  }
});

test("a live grant is required even with all scopes and API tokens authenticate /ws with live permissions", async () => {
  const app = await start(environment());
  try {
    const { board, mint, token } = await setup(app);
    const bot = await mint("bot:reader", { boardScope: board });
    const path = "boards/" + board;
    expect((await request(app, bot, path)).status).toBe(404);
    // Un-granted bot token is refused on /ws too
    const sDenied = await sock(app.server.wsUrl);
    sDenied.send({ t: "hello", v: 1, token: bot, client: "bot-denied", board, since: 0 });
    await sDenied.whenClosed(2500);
    expect(sDenied.msgs.some(m => m.t === "welcome")).toBe(false);

    await app.registry.setGrant(board, "bot:reader", "editor");
    expect((await request(app, bot, path)).status).toBe(200);
    await app.registry.setGrant(board, "bot:reader", "viewer");
    const input = { summary: "s", inverseOps: [{ stream: "board", op: { elements: [makeElement("rectangle")] } }] };
    expect((await request(app, bot, path + "/ai-runs", input)).status).toBe(403);
    await app.registry.setGrant(board, "bot:reader", null);
    expect((await request(app, bot, path + "/ai-runs")).status).toBe(404);

    // Granted pl_... token authenticates /ws hello and receives welcome with its intersected role.
    const s = await sock(app.server.wsUrl);
    s.send({ t: "hello", v: 1, token, client: "api-ws", board, since: 0 });
    const w = await s.next(m => m.t === "welcome", "api token welcome", 2500);
    expect(w.role).toBe("owner");
    await s.close();
  } finally { await app.stop(); }
});

test("Workspace membership supplies live board and AI permissions only in the token tenant", async () => {
  const app = await start(environment());
  try {
    const r = app.registry;
    const { id: tenant } = await r.createTenant({ domain: "workspace.example" });
    const { id: space } = await r.createSpace({ tenant, name: "General" });
    const { id } = await r.createBoard({ tenant, space, memberRole: "editor" });
    const user = "google:123";
    const { token } = await r.createApiToken({ tenant, user, scopes: ["*"] });
    const board = "boards/" + id;
    const runs = board + "/ai-runs";
    const other = await r.createTenant({ domain: "elsewhere.example" });
    await r.touchMember(other.id, { user, email: "member@elsewhere.example" });
    expect((await request(app, token, board)).status).toBe(404);
    expect((await request(app, token, "boards", { title: "Outside" })).status).toBe(403);

    await r.touchMember(tenant, { user, email: "member@workspace.example" });
    expect((await (await request(app, token, "boards")).json()).boards.map(b => b.id)).toEqual([id]);
    expect((await (await request(app, token, board)).json()).board.role).toBe("editor");
    expect((await request(app, token, "webhooks")).status).toBe(403);
    const input = { summary: "edit", inverseOps: [{ stream: "board", op: { elements: [makeElement("rectangle")] } }] };
    const created = await request(app, token, runs, input);
    expect(created.status).toBe(201);
    const { run } = await created.json();
    expect((await (await request(app, token, runs)).json()).runs).toEqual([run]);
    expect((await request(app, token, runs + "/" + run.id + "/revert", {})).status).toBe(200);
    await r.removeMember({ tenant, user, by: "google:admin" });
    expect((await request(app, token, board)).status).toBe(403);
    expect((await request(app, token, runs, input)).status).toBe(403);

    const creator = "google:456";
    await r.touchMember(tenant, { user: creator, email: "creator@workspace.example" });
    const key = await r.createApiToken({ tenant, user: creator, scopes: ["*"] });
    expect((await request(app, key.token, "boards", { title: "Personal" })).status).toBe(201);
    await r.addTenantAdmin(tenant, "email:creator@workspace.example");
    expect((await request(app, key.token, "webhooks")).status).toBe(200);
  } finally {
    await app.stop();
  }
});

test("session journal reads and sequenced revert use the current board role", async () => {
  const env = environment(), app = await start(env);
  try {
    const { board, token } = await setup(app);
    const issuer = await sessions({ key: env.COOKIE_KEY });
    const user = "google:123";
    const session = await issuer.issue({ user, name: "Mo", domain: null, email: null });
    const path = "boards/" + board + "/ai-runs";
    expect((await request(app, session, "webhooks")).status).toBe(403);
    expect((await request(app, session, path, {})).status).toBe(404);
    expect((await fetch(app.server.url + "/api/v1/" + path, { headers: { cookie: "session=" + session } })).status).toBe(401);
    const el = makeElement("rectangle", { id: "undo", x: 32, y: 2, width: 40, height: 50 });
    const { run } = await (await request(app, token, path, {
      summary: "restore", inverseOps: [{ stream: "board", op: { elements: [el] } }],
    })).json();
    const revert = path + "/" + run.id + "/revert";
    for (const role of ["annotator", "commenter", "viewer"]) {
      await app.registry.setGrant(board, user, role);
      expect((await request(app, session, revert, {})).status).toBe(403);
    }
    expect((await (await request(app, session, path)).json()).aiAvailable).toBe(false);
    expect((await request(app, token, "webhooks", subscription)).status).toBe(201);
    const list = await (await request(app, session, path)).json();
    expect(list.aiAvailable).toBe(true);
    expect(list.runs[0].id).toBe(run.id);
    expect(list.runs[0]).not.toHaveProperty("inverseOps");
    const joe = await request(app, "joe", path);
    expect(joe.status).toBe(200);
    const sameUser = await issuer.issue({ user: "dev:joe", name: "joe", domain: null, email: null });
    expect((await request(app, sameUser, path)).headers.get("x-ratelimit-remaining")).toBe("58");
    await app.registry.setGrant(board, user, "editor");
    const s = await join(app);
    const result = await request(app, session, revert, {});
    expect(result.status).toBe(200);
    const at = await result.json();
    expect(at.revertedAt).toBeGreaterThan(0);
    const msg = await s.next(m => m.t === "entries", "session revert", 2500);
    expect(msg.entries[0].op.elements[0].x).toBe(32);
    expect(await (await request(app, session, revert, {})).json()).toEqual(at);
    await s.close();
  } finally {
    await app.stop();
  }
});
