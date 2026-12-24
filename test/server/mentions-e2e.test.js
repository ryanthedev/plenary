// @mentions and notifications through the real entry (#13): the server started by its own start function
// (server/main.js `start`), a real socket for the comments, real HTTP for the picker's list and the notifications.
// The server decides who may be offered and who is told: the client's `mentions` are only a claim.
import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { start } from "../../server/main.js";
import { sock } from "./rig.js";
import { until } from "./helpers.js";

const made = [];
const tempDir = () => { const d = mkdtempSync(join(tmpdir(), "plenary-mentions-")); made.push(d); return d; };
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

// ada, bo, cy: members of the Unit acme.test. zed: a member of nothing. gus: a guest (no domain) named on the board.
const TOKENS = {
  "tok-ada": { name: "ada", role: "viewer", domain: "acme.test", email: "ada@acme.test" },
  "tok-bo": { name: "bo", role: "viewer", domain: "acme.test", email: "bo@acme.test" },
  "tok-cy": { name: "cy", role: "viewer", domain: "acme.test", email: "cy@acme.test" },
  "tok-zed": { name: "zed", role: "viewer", domain: "other.test", email: "zed@other.test" },
  "tok-gus": { name: "gus", role: "viewer" },
};
const point = { point: { x: 1, y: 2 } };

async function world() {
  const app = await start({ PLENARY_DATA_DIR: tempDir(), PORT: "0", LOG_LEVEL: "error", PLENARY_DEV_TOKENS: JSON.stringify(TOKENS) });
  const r = app.registry;
  const unit = await r.createTenant({ domain: "acme.test" });
  const space = await r.createSpace({ tenant: unit.id, name: "All hands", generalRole: "commenter" });   // every member may comment
  const board = await r.createBoard({ tenant: unit.id, title: "Q3 plan", memberRole: null, space: space.id });
  const other = await r.createBoard({ tenant: unit.id, title: "Roadmap", memberRole: null, space: space.id });
  for (const n of ["ada", "bo", "cy"]) await r.touchMember(unit.id, { user: `dev:${n}`, name: n === "bo" ? "Bo Burnham" : n === "cy" ? "Cy Young" : "Ada L", email: `${n}@acme.test` });
  await r.setGrant(board.id, "dev:gus", "commenter");   // a guest, named on this board only
  const http = (who, path, init = {}) => fetch(app.server.url + path, { ...init, headers: { ...(who ? { authorization: `Bearer tok-${who}` } : {}), ...(init.body ? { "content-type": "application/json" } : {}) } });
  const get = async (who, path) => { const res = await http(who, path); return { status: res.status, body: res.status === 204 ? null : await res.json() }; };
  const post = async (who, path, body) => (await http(who, path, { method: "POST", body: JSON.stringify(body) })).status;
  const socks = [];
  const join_ = async (who, b = board.id) => {
    const s = await sock(app.server.wsUrl); socks.push(s);
    s.send({ t: "hello", v: 1, token: `tok-${who}`, board: b, since: 0, client: who });
    await s.next(m => m.t === "welcome");
    let n = 0;
    return { s, async op(op) { const id = `${who}:${++n}`; s.send({ t: "op", id, sentAt: 0, stream: "records", op }); return s.next(m => (m.t === "ack" || m.t === "error" || m.t === "refused") && m.id === id); } };
  };
  const notes = async who => (await get(who, "/notifications")).body;
  return { app, r, unit, board, other, get, post, join: join_, notes, async stop() { for (const s of socks) s.close?.(); await app.stop(); } };
}

test("a mention notifies each named person who can see the board, once: never the author, never an id that cannot see it; an edit tells only the new person; read is marked once", async () => {
  const w = await world();
  try {
    const ada = await w.join("ada");
    expect((await ada.op({ do: "thread", id: "t1", anchor: point, text: "hi @Bo Burnham and others", mentions: ["dev:bo", "dev:zed", "dev:ada", "google:ghost", "dev:gus"] })).t).toBe("ack");
    await until(async () => (await w.notes("bo")).unread === 1, "bo's notification");
    const first = await w.notes("bo");
    expect(first).toEqual({ unread: 1, notifications: [{ board: w.board.id, boardTitle: "Q3 plan", thread: "t1", comment: "t1", by: "dev:ada", name: "ada", at: expect.any(Number), read: false }] });
    expect((await w.notes("gus")).notifications.map(n => n.comment)).toEqual(["t1"]);     // a guest named on the board sees it: told
    // The server dropped the rest: the author, a person with no role on the board, an id nobody has.
    expect(await w.notes("ada")).toEqual({ unread: 0, notifications: [] });
    expect(await w.notes("zed")).toEqual({ unread: 0, notifications: [] });
    expect(await w.r.notifications("dev:zed")).toEqual([]);
    expect(await w.r.notifications("google:ghost")).toEqual([]);
    expect(await w.r.notifications("dev:ada")).toEqual([]);

    // A reply in the thread: the notification names the thread it is in.
    expect((await ada.op({ do: "reply", id: "c2", thread: "t1", text: "@Bo Burnham again", mentions: ["dev:bo"] })).t).toBe("ack");
    await until(async () => (await w.notes("bo")).unread === 2, "bo's second notification");
    expect((await w.notes("bo")).notifications.map(n => [n.thread, n.comment])).toEqual([["t1", "c2"], ["t1", "t1"]]);

    // An edit that adds cy: cy is told, bo is not told again (still two, and the first keeps its time).
    expect((await ada.op({ do: "edit", id: "t1", text: "hi @Bo Burnham and @Cy Young", mentions: ["dev:bo", "dev:cy"] })).t).toBe("ack");
    await until(async () => (await w.notes("cy")).unread === 1, "cy's notification");
    const again = await w.notes("bo");
    expect(again.notifications.length).toBe(2);
    expect(again.notifications[1].at).toBe(first.notifications[0].at);

    // Mark read: one, then all; idempotent; only one's own.
    expect(await w.post("bo", "/notifications/read", { items: [{ board: w.board.id, comment: "t1" }] })).toBe(204);
    expect((await w.notes("bo")).notifications.map(n => [n.comment, n.read])).toEqual([["c2", false], ["t1", true]]);
    expect(await w.post("bo", "/notifications/read", { all: true })).toBe(204);
    expect(await w.post("bo", "/notifications/read", { all: true })).toBe(204);
    expect((await w.notes("bo")).unread).toBe(0);
    expect((await w.notes("cy")).unread).toBe(1);                                          // bo's "all" is bo's
    expect(await w.post("bo", "/notifications/read", { items: [] })).toBe(400);
    expect(await w.post("bo", "/notifications/read", { items: [{ board: w.board.id }] })).toBe(400);
    expect(await w.post(null, "/notifications/read", { all: true })).toBe(401);
    expect((await w.get(null, "/notifications")).status).toBe(401);

    // A mention in a comment that does not stand (a reply to a thread whose first comment was deleted) tells nobody.
    expect((await ada.op({ do: "delete", id: "t1" })).t).toBe("ack");
    expect((await ada.op({ do: "reply", id: "c3", thread: "t1", text: "@Cy Young", mentions: ["dev:cy"] })).t).toBe("ack");
    expect((await ada.op({ do: "thread", id: "t9", anchor: point, text: "marker @Cy Young", mentions: ["dev:cy"] })).t).toBe("ack");
    await until(async () => (await w.notes("cy")).notifications.some(n => n.comment === "t9"), "cy's marker notification");
    expect((await w.notes("cy")).notifications.map(n => n.comment)).toEqual(["t9", "t1"]);

    // Access lost after the fact: the notification is no longer shown to that person.
    await w.r.setGrant(w.board.id, "dev:gus", null);
    expect(await w.notes("gus")).toEqual({ unread: 0, notifications: [] });
  } finally { await w.stop(); }
}, 20000);

test("the picker's list comes from the server: only people who can see the board, only to a Unit member who may comment; a guest and an outsider get no names", async () => {
  const w = await world();
  try {
    const path = `/boards/${w.board.id}/mentionable`;
    // ada: bo and cy (general access), gus (named on the board); never herself, never zed.
    expect((await w.get("ada", path)).body).toEqual({ people: [{ user: "dev:bo", name: "Bo Burnham" }, { user: "dev:cy", name: "Cy Young" }, { user: "dev:gus", name: "gus" }] });
    expect((await w.get("ada", path + "?q=bur")).body).toEqual({ people: [{ user: "dev:bo", name: "Bo Burnham" }] });
    expect((await w.get("ada", path + "?q=zzz")).body).toEqual({ people: [] });
    // A board only its owner can open: nobody else is offered, however many members the Unit has.
    const priv = await w.r.createBoard({ tenant: w.unit.id, title: "Private", memberRole: null, space: (await w.r.createSpace({ tenant: w.unit.id, name: "Closed", generalRole: null })).id });
    await w.r.setGrant(priv.id, "dev:ada", "owner");
    expect((await w.get("ada", `/boards/${priv.id}/mentionable`)).body).toEqual({ people: [] });
    expect((await w.get("bo", `/boards/${priv.id}/mentionable`)).status).toBe(404);
    // gus may comment here but is a guest: no names. zed has no role: the same answer as an unknown board.
    expect(await w.get("gus", path)).toEqual({ status: 200, body: { people: [] } });
    expect(await w.get("zed", path)).toEqual({ status: 404, body: { error: "not-found" } });
    expect((await w.get("ada", "/boards/b-nope000000000000/mentionable")).status).toBe(404);
    expect((await w.get(null, path)).status).toBe(401);
    expect((await w.get("ada", path + "?q=" + "x".repeat(101))).status).toBe(400);
    expect((await w.get("ada", path + "?limit=9")).status).toBe(400);
    // A share-link viewer: can read the board, cannot comment, gets no names.
    const link = await w.r.createLink({ board: w.board.id, role: "viewer", by: "dev:ada" });
    await w.r.addLinkUse(link.id, "dev:zed");
    expect((await w.get("zed", path)).status).toBe(404);
    // …and a mention of someone who can only SEE the board (a link viewer) does reach them: seeing is the rule for being told.
    const ada = await w.join("ada");
    expect((await ada.op({ do: "thread", id: "t1", anchor: point, text: "@zed", mentions: ["dev:zed"] })).t).toBe("ack");
    await until(async () => (await w.notes("zed")).unread === 1, "zed's notification");
  } finally { await w.stop(); }
}, 20000);
