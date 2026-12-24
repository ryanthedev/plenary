// Embeds (#23, PROTOCOL.md § Embeds), end to end through the real entry: the server started by its own start function
// (server/main.js), its HTTP routes, the embed page, oEmbed, the gateway and real sockets.
import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { start, embedFrameAncestors } from "../../server/main.js";
import { sock } from "./rig.js";
import { sleep } from "./helpers.js";

const made = [];
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const TOKENS = JSON.stringify({ "dev-ada": { name: "ada", role: "owner" }, "dev-kim": { name: "kim", role: "viewer" } });
const rect = (id, n = 1, extra = {}) => ({ id, type: "rectangle", version: n, versionNonce: n, x: 0, y: 0, width: 10, height: 10, isDeleted: false, ...extra });
const H = "a".repeat(40);

async function boot(env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "plenary-embed-")); made.push(dir);
  const lines = [];
  const app = await start({ PLENARY_DATA_DIR: dir, PORT: "0", LOG_LEVEL: "debug", PLENARY_DEV_TOKENS: TOKENS, ...env }, { write: l => lines.push(l) });
  const base = String(app.server.url).replace(/\/$/, ""), board = app.devBoard;
  const api = (method, path, tok, body) => fetch(base + path, { method, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const join_ = async (token, o = {}) => { const s = await sock(base.replace("http", "ws") + "/ws"); s.send({ t: "hello", v: 1, token, board, since: 0, client: "c", ...o }); return s; };
  const mint = async (body = {}) => (await (await api("POST", `/boards/${board}/embeds`, "dev-ada", body)).json()).embed;
  const tokenOf = embed => new URL(embed.url).searchParams.get("token");
  /** The minted URL names the public origin (PUBLIC_URL; here the default); the test's server listens on its own port. */
  const local = u => u.replace(new URL(u).origin, base);
  return { app, base, board, api, join: join_, mint, tokenOf, local, lines };
}

test("embed: minted through the share permission path; the embed page is the one framable page; oEmbed answers only for this server and a good token", async () => {
  const { app, base, board, api, mint, tokenOf, local, lines } = await boot({ PLENARY_EMBED_FRAME_ANCESTORS: "https://wiki.example.com, https://*.acme.test" });
  try {
    const title = '<img src=x onerror=alert(1)>"</script>';
    await app.registry.updateBoard(board, { title });
    expect((await app.registry.board(board)).title).toBe(title);

    // Minting: `members.manage` (the share-link path). A viewer, a stranger to the route and an anonymous caller are refused.
    expect((await api("POST", `/boards/${board}/embeds`, "dev-kim", {})).status).toBe(403);
    expect((await api("GET", `/boards/${board}/embeds`, "dev-kim")).status).toBe(403);
    expect((await api("POST", `/boards/${board}/embeds`, null, {})).status).toBe(401);
    const res = await api("POST", `/boards/${board}/embeds`, "dev-ada", {});
    expect(res.status).toBe(201);
    const { embed } = await res.json();
    const token = tokenOf(embed);
    expect([typeof embed.id, typeof embed.expiresAt, embed.url.includes(`/embed/${board}?token=`)]).toEqual(["string", "number", true]);
    expect(embed.expiresAt).toBeGreaterThan(Date.now());                                       // an embed always has an end date
    expect(embed.expiresAt).toBeLessThanOrEqual(Date.now() + 365 * 86_400_000);
    expect(embed.html).toContain('referrerpolicy="no-referrer"');
    expect(embed.html).toContain('sandbox="allow-scripts allow-same-origin"');
    expect((await api("POST", `/boards/${board}/embeds`, "dev-ada", { expiresAt: Date.now() + 400 * 86_400_000 })).status).toBe(400);   // never past 365 days
    expect((await api("POST", `/boards/${board}/embeds`, "dev-ada", { expiresAt: null })).status).toBe(201);                             // "never" is not offered: null = the default end date
    expect((await (await api("GET", `/boards/${board}/embeds`, "dev-ada")).json()).embeds.map(e => e.id)).toContain(embed.id);

    // An embed is not a share link: not in the link lists, not redeemable (the answer of a link that does not exist), not revocable as one.
    expect((await (await api("GET", `/boards/${board}/links`, "dev-ada")).json()).links.map(l => l.id)).not.toContain(embed.id);
    expect(JSON.stringify(await (await api("GET", `/boards/${board}/share`, "dev-ada")).json())).not.toContain(embed.id);
    const unknown = await api("GET", "/links/lnk_nope", "dev-kim"), asLink = await api("GET", `/links/${embed.id}`, "dev-kim");
    expect([asLink.status, await asLink.text()]).toEqual([unknown.status, await unknown.text()]);
    expect((await api("POST", `/links/${embed.id}/guest`, null, {})).status).not.toBe(200);

    // The embed page: framable by the operator's allow-list only, no-store, no Referer, the title escaped everywhere.
    const page = await fetch(local(embed.url)), pub = new URL(embed.url).origin;
    expect(page.status).toBe(200);
    const csp = page.headers.get("content-security-policy");
    expect(csp).toContain("frame-ancestors https://wiki.example.com https://*.acme.test");
    expect(csp).toContain("script-src 'self';");
    expect(page.headers.get("x-frame-options")).toBe(null);
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    expect(page.headers.get("cache-control")).toBe("no-store");
    const html = await page.text();
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;&quot;&lt;/script&gt;");
    expect(html.match(/<script\b/g).length).toBe(2);
    expect(html).toContain('<script type="module" src="/embed.js"></script>');
    const js = await fetch(base + "/embed.js");
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toContain("javascript");

    // Every other page stays unframeable: the app, the embed script, the embed route's refusals, oEmbed, the API.
    for (const [path, status] of [["/", 200], ["/embed.js", 200], [`/embed/${board}`, 401], [`/embed/${board}?token=${token}x`, 401], [`/oembed?url=${encodeURIComponent(embed.url)}`, 200], ["/boards", 401], ["/health", 200]]) {
      const r = await fetch(base + path);
      expect([path, r.status]).toEqual([path, status]);
      expect([path, r.headers.get("x-frame-options")]).toEqual([path, "DENY"]);
      expect(r.headers.get("content-security-policy") ?? "").not.toContain("wiki.example.com");
    }
    // The token never arrives in a credential header: a good one there is a missing one.
    expect((await fetch(`${base}/embed/${board}`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);

    // oEmbed: this server's URLs only; the title escaped in the iframe snippet; one answer for missing and forbidden.
    const oe = await (await fetch(`${base}/oembed?url=${encodeURIComponent(embed.url)}&maxwidth=500`)).json();
    expect(oe).toMatchObject({ version: "1.0", type: "rich", title, width: 500 });
    expect(oe.html.startsWith("<iframe ")).toBe(true);
    expect(oe.html).not.toContain("<img");
    expect((await fetch(`${base}/oembed?url=${encodeURIComponent(embed.url.replace(pub, "https://evil.example"))}`)).status).toBe(400);
    const ask = async u => { const r = await fetch(`${base}/oembed?url=${encodeURIComponent(u)}`); return [r.status, await r.text()]; };
    const gone = await ask(`${pub}/embed/no-such-board-1`);
    expect(gone).toEqual([404, JSON.stringify({ error: "not-found" })]);
    expect(await ask(`${pub}/embed/${board}`)).toEqual(gone);                                 // a real board, no token
    expect(await ask(`${pub}/embed/${board}?token=${token}x`)).toEqual(gone);                 // a real board, a bad token
    expect(await ask(`${pub}/b/${board}`)).toEqual(gone);                                     // the board's own page: nothing said
    expect(await ask(`${pub}/embed/no-such-board-1?token=${token}`)).toEqual(gone);           // a good token for another board

    // The HTTP API takes no embed token: every route answers as to nobody.
    for (const [m, p] of [["GET", "/boards"], ["GET", `/boards/${board}/share`], ["GET", `/boards/${board}/links`], ["GET", `/boards/${board}/embeds`], ["POST", `/boards/${board}/embeds`], ["GET", `/boards/${board}/audit`], ["GET", `/boards/${board}/versions`], ["GET", "/tenants"], ["GET", "/admin/audit"], ["GET", "/home"], ["POST", "/boards"]]) {
      const r = await api(m, p, token, m === "POST" ? {} : undefined);
      expect([m, p, r.status]).toEqual([m, p, 401]);
    }
    expect(lines.join("\n")).not.toContain(token);                                             // never logged
    expect(lines.join("\n")).not.toContain(token.split(".")[1]);
  } finally { await app.stop(); }
}, 40_000);

test("embed: the live connection is read-only on its one board, hears the drawing live and nothing about people, and a revoke closes it", async () => {
  const { app, base, board, api, join, mint, tokenOf, local, lines } = await boot();
  try {
    const embed = await mint(), token = tokenOf(embed);
    const ada = await join("dev-ada", { client: "ada" });
    expect(await ada.next(m => m.t === "welcome")).toMatchObject({ role: "owner" });
    ada.send({ t: "op", id: "ada:1", sentAt: 0, stream: "board", op: { elements: [rect("before")] } });
    await ada.next(m => m.t === "ack" && m.id === "ada:1");

    const e = await join(token, { client: "emb", snap: "http", role: "owner", scope: "admin" });   // whatever it asks for
    const welcome = await e.next(m => m.t === "welcome");
    expect(welcome).toMatchObject({ role: "embed", room: { board } });
    expect(welcome.can).toBeUndefined();
    expect(welcome.snapshot).toBeUndefined();                                                   // no HTTP snapshot ticket
    expect(welcome.user.startsWith("embed:")).toBe(true);
    const seen = () => e.msgs.filter(m => m.t === "entries").flatMap(m => m.entries);
    const sawEl = id => e.msgs.some(m => (m.t === "snapshot" && m.streams?.board?.elements?.some(x => x.id === id)) || (m.t === "entries" && m.entries.some(x => x.op?.elements?.some(y => y.id === id))));
    await e.next(() => sawEl("before"), "the catch-up");

    // Live: the owner draws, annotates and comments; the embed hears the drawing, with no author and no notes or comments.
    ada.send({ t: "op", id: "ada:2", sentAt: 0, stream: "board", op: { elements: [rect("live-one")] } });
    ada.send({ t: "op", id: "ada:3", sentAt: 0, stream: "notes", op: { elements: [rect("note-one", 1, { type: "text", text: "PRIVATE-NOTE" })] } });
    ada.send({ t: "op", id: "ada:4", sentAt: 0, stream: "records", op: { do: "thread", id: "th1", text: "PRIVATE-COMMENT", anchor: { point: { x: 1, y: 2 } } } });
    ada.send({ t: "op", id: "ada:5", sentAt: 0, stream: "board", op: { elements: [rect("live-two")] } });
    ada.send({ t: "presence", k: "cursor", x: 5, y: 6 });
    await e.next(() => sawEl("live-two"), "the live update");
    expect(sawEl("live-one")).toBe(true);
    const seqs = seen().map(x => x.seq);
    expect(seqs).toEqual(seqs.map((_, i) => seqs[0] + i));                                      // gapless: the Replica applies them in order
    for (const x of seen()) { expect(x.by).toBe(""); expect(x.id).toBe(`embed:${x.seq}`); expect(x.stream).toBe("board"); expect(x.name).toBeUndefined(); }
    await sleep(300);
    const wire = e.raw.join("\n");
    for (const secret of ["PRIVATE-NOTE", "PRIVATE-COMMENT", "note-one", "dev:ada", '"ada"', "ada:"]) expect([secret, wire.includes(secret)]).toEqual([secret, false]);
    expect(e.msgs.filter(m => m.t === "presence" || m.t === "here")).toEqual([]);              // no cursors, no member list, no counts

    // Every write is refused, and nothing the embed sends reaches anybody.
    const refusal = async (id, stream, op) => { e.send({ t: "op", id, sentAt: 0, stream, op }); return (await e.next(m => m.t === "error" && m.id === id)).code; };
    expect(await refusal("emb:1", "board", { elements: [rect("mine")] })).toBe("forbidden");
    expect(await refusal("emb:2", "notes", { elements: [rect("mine-note")] })).toBe("forbidden");
    expect(await refusal("emb:3", "records", { do: "thread", id: "th2", text: "hi", anchor: { point: { x: 1, y: 2 } } })).toBe("forbidden");
    expect(await refusal("emb:4", "records", { do: "react", id: "th1", emoji: "👍", on: true })).toBe("forbidden");
    expect(await refusal("emb:5", "board", { appState: { herdr: { locked: true } }, appBase: {} })).not.toBe(undefined);
    const adaHeard = ada.msgs.length;
    e.send({ t: "presence", k: "cursor", x: 1, y: 2 }); e.send({ t: "presence", k: "emote", emoji: "🎉" });
    const blobAnswer = async m => { const n = e.msgs.length; e.send(m); return e.next(x => e.msgs.indexOf(x) >= n && (x.t === "blob" || x.t === "error"), "a blob answer"); };
    expect(await blobAnswer({ t: "blob", sha1: H, put: true })).toMatchObject({ t: "error", code: "forbidden" });   // no upload
    expect(await blobAnswer({ t: "blob", sha1: H })).toMatchObject({ t: "error", code: "forbidden" });              // not a picture of this board
    // A picture a live element of this board shows is the embed's to read; once that element is deleted it is not.
    const P = "b".repeat(40), img = n => rect("pic", n, { type: "image", fileId: P, ...(n > 1 ? { isDeleted: true } : {}) });
    ada.send({ t: "op", id: "ada:6", sentAt: 0, stream: "board", op: { elements: [img(1)] } });
    await e.next(() => sawEl("pic"), "the picture element");
    const shown = await blobAnswer({ t: "blob", sha1: P });
    expect([shown.t, shown.code]).not.toEqual(["error", "forbidden"]);
    ada.send({ t: "op", id: "ada:7", sentAt: 0, stream: "board", op: { elements: [img(2)] } });
    await e.next(m => m.t === "entries" && m.entries.some(x => x.op?.elements?.some(y => y.id === "pic" && y.isDeleted)), "the deletion");
    expect(e.msgs.filter(m => m.t === "entries").flatMap(m => m.entries).flatMap(x => x.op.elements ?? []).find(y => y.id === "pic" && y.isDeleted)).toEqual({ id: "pic", type: "image", version: 2, versionNonce: 2, isDeleted: true });
    expect(await blobAnswer({ t: "blob", sha1: P })).toMatchObject({ t: "error", code: "forbidden" });
    await sleep(300);
    expect(ada.msgs.slice(adaHeard).filter(m => m.t === "presence" || m.t === "emotes")).toEqual([]);
    expect(JSON.stringify(ada.msgs.filter(m => m.t === "here"))).not.toContain("embed:");      // an embed is nobody on the board
    expect(ada.msgs.some(m => m.t === "entries" && JSON.stringify(m).includes("mine"))).toBe(false);

    // One board only: the token opens no other board, and a second hello is refused like anyone's.
    const home = await app.registry.board(board);
    const other = (await app.registry.createBoard({ tenant: home.tenant, title: "other", memberRole: null, space: home.space, owner: "dev:ada" })).id;
    const o = await sock(base.replace("http", "ws") + "/ws"); o.send({ t: "hello", v: 1, token, board: other, since: 0, client: "c" });
    await o.whenClosed(); expect(o.msgs.find(m => m.t === "error")?.code).toBe("auth"); expect(o.msgs.some(m => m.t === "welcome")).toBe(false);
    const { embed: otherEmbed } = await (await api("POST", `/boards/${other}/embeds`, "dev-ada", {})).json();
    const x = await join(tokenOf(otherEmbed)); await x.whenClosed(); expect(x.msgs.find(m => m.t === "error")?.code).toBe("auth");   // another board's embed token, this board

    // Revoking ends the open connection, and the token opens nothing afterwards. A share-link revoke does not reach an embed.
    expect((await api("DELETE", `/boards/${board}/links/${embed.id}`, "dev-ada")).status).toBe(403);
    expect((await api("DELETE", `/boards/${board}/embeds/${embed.id}`, "dev-kim")).status).toBe(403);
    expect(e.closed).toBe(null);
    const t0 = Date.now();
    expect((await api("DELETE", `/boards/${board}/embeds/${embed.id}`, "dev-ada")).status).toBe(204);
    expect((await e.whenClosed(10_000)).code).toBe(1008);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect((await api("DELETE", `/boards/${board}/embeds/${embed.id}`, "dev-ada")).status).toBe(204);              // idempotent
    const again = await join(token); await again.whenClosed(); expect(again.msgs.find(m => m.t === "error")?.code).toBe("auth");
    expect((await fetch(local(embed.url))).status).toBe(404);
    expect((await fetch(`${base}/oembed?url=${encodeURIComponent(embed.url)}`)).status).toBe(404);
    expect((await (await api("GET", `/boards/${board}/embeds`, "dev-ada")).json()).embeds.map(v => v.id)).not.toContain(embed.id);
    expect((await api("GET", `/boards/${board}/audit`, "dev-ada")).status).toBe(200);
    expect(JSON.stringify(await (await api("GET", `/boards/${board}/audit`, "dev-ada")).json())).toContain("embed.revoke");

    // A board in Trash: its embeds stop too.
    const live = await mint(), liveTok = tokenOf(live);
    const l = await join(liveTok); await l.next(m => m.t === "welcome");
    expect((await api("DELETE", `/boards/${board}`, "dev-ada")).status).toBeLessThan(300);
    expect((await l.whenClosed(10_000)).code).toBe(1008);
    expect((await fetch(local(live.url))).status).toBe(404);
    for (const t of [token, liveTok, tokenOf(otherEmbed)]) expect(lines.join("\n")).not.toContain(t);
    ada.close();
  } finally { await app.stop(); }
}, 60_000);

test("PLENARY_EMBED_FRAME_ANCESTORS: unset is 'self' only; a bad entry refuses the start", async () => {
  expect(embedFrameAncestors(undefined)).toBe(null);
  expect(embedFrameAncestors(" ")).toBe(null);
  expect(embedFrameAncestors("https://a.example, 'self', https:")).toEqual(["https://a.example", "'self'", "https:"]);
  for (const bad of ["http://a.example", "*", "https://a.example; script-src *", "a.example", "https://a.example,nope", "https://ok.example,http://a.example"]) expect(() => embedFrameAncestors(bad)).toThrow("PLENARY_EMBED_FRAME_ANCESTORS");
  const dir = mkdtempSync(join(tmpdir(), "plenary-embed-")); made.push(dir);
  await expect(start({ PLENARY_DATA_DIR: dir, PORT: "0", LOG_LEVEL: "error", PLENARY_DEV_TOKENS: TOKENS, PLENARY_EMBED_FRAME_ANCESTORS: "*" })).rejects.toThrow("PLENARY_EMBED_FRAME_ANCESTORS");
  const { app, mint, local } = await boot();
  try {
    const page = await fetch(local((await mint()).url));
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'self'");
    expect(page.headers.get("content-security-policy")).not.toContain("https:");
  } finally { await app.stop(); }
}, 40_000);
