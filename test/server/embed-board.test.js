// Issue #23: Embed boards elsewhere — read-only embed tokens, /embed/:board CSP & live WS shell,
// /oembed 1.0 JSON endpoint, and OpenGraph / Twitter / Slack unfurl meta tags.
import { describe, test, expect } from "bun:test";
import { createEmbedTokens, canEmbedTokenPerform, EMBED_SCOPE, EMBED_ROLE, embedVerifier, resolveEmbedRole, liveEmbedBoard, isEmbedIdentity } from "../../server/core/auth/embed-token.js";
import { embedView, embedFileIndex } from "../../server/core/embed-view.js";
import { authPort } from "../../server/ports/auth.js";
import { tenancy } from "../../server/core/auth/tenancy.js";
import { memoryRegistry } from "../../server/adapters/driven/auth/registry.js";
import { Replica } from "../../packages/protocol/replica.js";
import { mkBoard } from "../auth/fixtures.js";
import {
  embedRoutes,
  buildFrameAncestorsDirective,
  buildEmbedCsp,
  renderUnfurlMetaTags,
} from "../../server/adapters/driving/embed-http.js";
import { b64url, utf8 } from "../../server/core/auth/util.js";

const TEST_KEY = new Uint8Array(32).map((_, i) => (i * 13 + 7) & 0xff);
const OTHER_KEY = new Uint8Array(32).map((_, i) => (i * 29 + 3) & 0xff);

describe("Issue #23 — Read-only HMAC embed tokens (server/auth/embed-token.js)", () => {
  test("mints and verifies strictly scoped read-only tokens bound to a single board and tenant", async () => {
    let clock = 1_700_000_000_000;
    const revoked = new Set();
    const tokens = createEmbedTokens({
      key: TEST_KEY,
      now: () => clock,
      isRevoked: claims => revoked.has(claims.jti),
    });

    const { token, claims } = await tokens.mint({
      board: "board-alpha",
      tenant: "acme",
      ttlMs: 60_000,
      issuedBy: "google:owner1",
    });

    expect(claims.scope).toBe(EMBED_SCOPE);
    expect(claims.role).toBe(EMBED_ROLE);
    expect(claims.board).toBe("board-alpha");
    expect(claims.tenant).toBe("acme");

    const v = await tokens.verify(token, { board: "board-alpha" });
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.claims.scope).toBe("embed");
      expect(v.claims.role).toBe("viewer");
      expect(canEmbedTokenPerform(v.claims, "read", "board-alpha")).toBe(true);
      expect(canEmbedTokenPerform(v.claims, "view", "board-alpha")).toBe(true);
      expect(canEmbedTokenPerform(v.claims, "subscribe", "board-alpha")).toBe(true);
      // Never allowed to write, annotate, comment, delete, or access another board
      for (const action of ["write", "edit", "annotate", "comment", "delete", "share", "admin"]) {
        expect(canEmbedTokenPerform(v.claims, action, "board-alpha")).toBe(false);
      }
      expect(canEmbedTokenPerform(v.claims, "read", "board-beta")).toBe(false);
    }

    // Wrong board rejected
    expect(await tokens.verify(token, { board: "board-beta" })).toEqual({ ok: false, code: "wrong-board" });

    // Revocation enforced
    revoked.add(claims.jti);
    expect(await tokens.verify(token, { board: "board-alpha" })).toEqual({ ok: false, code: "revoked" });
    revoked.delete(claims.jti);

    // Expiry enforced
    clock += 60_000;
    expect(await tokens.verify(token, { board: "board-alpha" })).toEqual({ ok: false, code: "expired" });
  });

  test("rejects tampered tokens, escalated role/scope, and cross-key signatures", async () => {
    const tokens = createEmbedTokens({ key: TEST_KEY, now: () => 1_700_000_000_000 });
    const otherTokens = createEmbedTokens({ key: OTHER_KEY, now: () => 1_700_000_000_000 });

    const { token } = await tokens.mint({ board: "board-1", tenant: "t1", ttlMs: 60_000 });
    const [body, sig] = token.split(".");

    // Cross-key rejected
    expect(await otherTokens.verify(token)).toEqual({ ok: false, code: "bad-token" });

    // Tampered payload rejected
    const forgedPayload = b64url(utf8(JSON.stringify({
      v: 1, jti: "abcd1234", board: "board-1", tenant: "t1", scope: "embed", role: "editor", iat: 1, exp: 9_999_999_999_999,
    })));
    expect(await tokens.verify(`${forgedPayload}.${sig}`)).toEqual({ ok: false, code: "bad-token" });

    // Even if signed with the right key, non-viewer role or non-embed scope is rejected as bad-scope
    const rawKey = await crypto.subtle.importKey("raw", TEST_KEY, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const forgedSig = b64url(await crypto.subtle.sign("HMAC", rawKey, utf8("emb1." + forgedPayload)));
    expect(await tokens.verify(`${forgedPayload}.${forgedSig}`)).toEqual({ ok: false, code: "bad-scope" });

    // Malformed tokens rejected without throwing
    for (const bad of ["", null, undefined, "abc", `${body}.`, `.${sig}`, "a.b.c"]) {
      expect(await tokens.verify(bad)).toEqual({ ok: false, code: "bad-token" });
    }
  });
});

describe("Issue #23 — /embed/:board, /oembed, CSP frame-ancestors, and OG unfurl tags (server/embed-http.js)", () => {
  const boards = new Map([
    ["roadmap-q4", {
      id: "roadmap-q4",
      tenant: "acme",
      title: 'Q4 Roadmap <2026> & "Launch"',
      description: "Live architecture & launch plan",
      imageUrl: "https://cdn.plenary.app/previews/roadmap-q4.png",
      embedPolicy: {
        frameAncestors: ["'self'", "https://notion.so", "https://*.acme.com", "http://insecure.example", "https://evil.com; script-src *"],
      },
    }],
    ["private-board", {
      id: "private-board",
      tenant: "acme",
      title: "Private Board",
      embedPolicy: null,
    }],
  ]);

  function makeRoutes(logEntries = []) {
    const tokens = createEmbedTokens({ key: TEST_KEY, now: () => 1_700_000_000_000 });
    const log = {
      debug(msg, f) { logEntries.push({ level: "debug", msg, f }); },
      info(msg, f) { logEntries.push({ level: "info", msg, f }); },
      warn(msg, f) { logEntries.push({ level: "warn", msg, f }); },
      error(msg, f) { logEntries.push({ level: "error", msg, f }); },
    };
    const routes = embedRoutes({
      tokens,
      publicUrl: "https://boards.plenary.app",
      resolveBoard: async id => boards.get(id) ?? null,
      log,
    });
    return { tokens, routes };
  }

  test("buildFrameAncestorsDirective & buildEmbedCsp sanitize origins and default safely to 'self'", () => {
    expect(buildFrameAncestorsDirective(null)).toBe("frame-ancestors 'self'");
    expect(buildFrameAncestorsDirective([])).toBe("frame-ancestors 'self'");
    expect(buildFrameAncestorsDirective(["'none'", "https://notion.so"])).toBe("frame-ancestors 'none'");
    expect(buildFrameAncestorsDirective([
      "'self'",
      "https://notion.so",
      "https://*.acme.com",
      "http://insecure.example",
      "https://evil.com; script-src *",
    ])).toBe("frame-ancestors 'self' https://notion.so https://*.acme.com");

    const csp = buildEmbedCsp(["https://notion.so"]);
    expect(csp).toContain("frame-ancestors https://notion.so");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
  });

  test("GET /embed/:board verifies read-only token, sets tenant frame-ancestors CSP, passes token via WS hello, and never logs token", async () => {
    const logs = [];
    const { tokens, routes } = makeRoutes(logs);
    const { token } = await tokens.mint({ board: "roadmap-q4", tenant: "acme", ttlMs: 60_000 });

    const reqUrl = new URL(`https://boards.plenary.app/embed/roadmap-q4?token=${encodeURIComponent(token)}`);
    const res = await routes.handle(new Request(reqUrl), reqUrl);
    expect(res).toBeDefined();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'self' https://notion.so https://*.acme.com");
    expect(res.headers.get("content-security-policy")).not.toContain("insecure.example");
    expect(res.headers.get("content-security-policy")).not.toContain("evil.com");

    const html = await res.text();
    expect(html).toContain('data-plenary-embed="readonly"');
    // No inline script (CSP `script-src 'self'`): the page hands `{ board, token }` to /embed.js in a JSON block, and
    // web/embed.js sends the token in `hello` and drops it from the address bar (test/web/embed-page.test.js,
    // test/server/embed-live.test.js through the started server).
    expect(res.headers.get("content-security-policy")).toContain("script-src 'self';");
    expect(res.headers.get("content-security-policy")).not.toContain("unsafe-inline'; style");
    expect([...html.matchAll(/<script\b([^>]*)>/g)].map(m => m[1].trim())).toEqual(['type="application/json" id="plenary-embed-config"', 'type="module" src="/embed.js"']);
    expect(JSON.parse(/id="plenary-embed-config">([^<]*)</.exec(html)[1])).toEqual({ board: "roadmap-q4", token });
    expect(html).toContain('<meta name="referrer" content="no-referrer">');
    // Escaped title in HTML and OG tags
    expect(html).toContain("&lt;2026&gt;");
    expect(html).not.toContain("<2026>");
    expect(html).toContain('property="og:title"');
    expect(html).toContain('property="og:description"');
    expect(html).toContain('type="application/json+oembed"');

    // Default frame-ancestors is 'self' when board has no embedPolicy
    const { token: privTok } = await tokens.mint({ board: "private-board", tenant: "acme", ttlMs: 60_000 });
    const privUrl = new URL(`https://boards.plenary.app/embed/private-board?token=${encodeURIComponent(privTok)}`);
    const privRes = await routes.handle(new Request(privUrl), privUrl);
    expect(privRes.status).toBe(200);
    expect(privRes.headers.get("content-security-policy")).toContain("frame-ancestors 'self'");

    // Wrong board returns 403 and NEVER logs the token
    const wrongUrl = new URL(`https://boards.plenary.app/embed/private-board?token=${encodeURIComponent(token)}`);
    const wrongRes = await routes.handle(new Request(wrongUrl), wrongUrl);
    expect(wrongRes.status).toBe(403);
    expect(await wrongRes.json()).toEqual({ error: "wrong-board" });
    expect(JSON.stringify(logs)).not.toContain(token);

    // Missing token returns 401
    const noTokUrl = new URL("https://boards.plenary.app/embed/roadmap-q4");
    const noTokRes = await routes.handle(new Request(noTokUrl), noTokUrl);
    expect(noTokRes.status).toBe(401);

    // A credential header is never read (CLAUDE.md: tokens never travel in one): a good token there is still a missing token.
    const hdrRes = await routes.handle(new Request(noTokUrl, { headers: { authorization: `Bearer ${token}` } }), noTokUrl);
    expect(hdrRes.status).toBe(401);
  });

  test("GET /oembed returns standard oEmbed 1.0 JSON response and validates format/origin/board", async () => {
    const { tokens, routes } = makeRoutes();
    const { token } = await tokens.mint({ board: "roadmap-q4", tenant: "acme", ttlMs: 60_000 });
    const target = `https://boards.plenary.app/embed/roadmap-q4?token=${encodeURIComponent(token)}`;
    const oembedUrl = new URL(`https://boards.plenary.app/oembed?url=${encodeURIComponent(target)}&format=json&maxwidth=640&maxheight=360`);

    const res = await routes.handle(new Request(oembedUrl), oembedUrl);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const body = await res.json();
    expect(body).toMatchObject({
      version: "1.0",
      type: "rich",
      provider_name: "Plenary",
      provider_url: "https://boards.plenary.app",
      title: 'Q4 Roadmap <2026> & "Launch"',
      width: 640,
      height: 360,
    });
    expect(body.html).toContain("<iframe ");
    expect(body.html).toContain('sandbox="allow-scripts allow-same-origin"');
    expect(body.html).toContain('width="640"');
    expect(body.html).toContain('height="360"');
    expect(body.html).toContain("&lt;2026&gt;");

    // Unsupported format -> 501
    const xmlUrl = new URL(`https://boards.plenary.app/oembed?url=${encodeURIComponent(target)}&format=xml`);
    expect((await routes.handle(new Request(xmlUrl), xmlUrl)).status).toBe(501);

    // Untrusted origin -> 400
    const evilUrl = new URL(`https://boards.plenary.app/oembed?url=${encodeURIComponent("https://evil.example/embed/roadmap-q4")}`);
    expect((await routes.handle(new Request(evilUrl), evilUrl)).status).toBe(400);

    // Missing and forbidden are one answer: no token, a token for another board, a bad token, an unknown board.
    const ask = async t => { const u = new URL(`https://boards.plenary.app/oembed?url=${encodeURIComponent(t)}`); const r = await routes.handle(new Request(u), u); return [r.status, await r.text()]; };
    const { token: other } = await tokens.mint({ board: "private-board", tenant: "acme", ttlMs: 60_000 });
    const gone = await ask("https://boards.plenary.app/embed/no-such-board?token=" + encodeURIComponent((await tokens.mint({ board: "no-such-board", tenant: "acme", ttlMs: 60_000 })).token));
    expect(gone).toEqual([404, JSON.stringify({ error: "not-found" })]);
    expect(await ask("https://boards.plenary.app/embed/roadmap-q4")).toEqual(gone);                                               // exists, no token
    expect(await ask(`https://boards.plenary.app/embed/roadmap-q4?token=${encodeURIComponent(other)}`)).toEqual(gone);           // exists, another board's token
    expect(await ask(`https://boards.plenary.app/embed/roadmap-q4?token=${encodeURIComponent(token)}x`)).toEqual(gone);          // exists, bad signature
    expect(await ask("https://boards.plenary.app/embed/no-such-board")).toEqual(gone);                                            // missing, no token

    // Unknown board -> 404
    const missingUrl = new URL(`https://boards.plenary.app/oembed?url=${encodeURIComponent("https://boards.plenary.app/b/does-not-exist")}`);
    expect((await routes.handle(new Request(missingUrl), missingUrl)).status).toBe(404);
  });

  test("renderUnfurlMetaTags generates escaped OpenGraph, Twitter, and oEmbed discovery tags", () => {
    const tags = renderUnfurlMetaTags({
      title: 'Design "Review" <script>',
      description: "Live board updates",
      url: "https://boards.plenary.app/embed/roadmap-q4",
      oembedUrl: "https://boards.plenary.app/oembed?url=https%3A%2F%2Fboards.plenary.app%2Fembed%2Froadmap-q4&format=json",
      imageUrl: "https://cdn.plenary.app/thumb.png",
    });
    expect(tags).toContain('<meta property="og:type" content="website">');
    expect(tags).toContain('<meta property="og:title" content="Design &quot;Review&quot; &lt;script&gt;">');
    expect(tags).toContain('<meta property="og:description" content="Live board updates">');
    expect(tags).toContain('<meta property="og:url" content="https://boards.plenary.app/embed/roadmap-q4">');
    expect(tags).toContain('<meta property="og:image" content="https://cdn.plenary.app/thumb.png">');
    expect(tags).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(tags).toContain('<link rel="alternate" type="application/json+oembed" href="https://boards.plenary.app/oembed?url=https%3A%2F%2Fboards.plenary.app%2Fembed%2Froadmap-q4&amp;format=json"');
  });
});

describe("Issue #23 — the embed role on the live connection (embedVerifier, resolveEmbedRole, authPort) and the embed view", () => {
  async function world() {
    let t = 1_700_000_000_000;
    const now = () => t;
    const registry = memoryRegistry({ now });
    const tenant = await registry.createTenant({ domain: "acme.test" });
    const board = await mkBoard(registry, { tenant: tenant.id, title: "plan", memberRole: null });
    const other = await mkBoard(registry, { tenant: tenant.id, title: "other", memberRole: null });
    const tokens = createEmbedTokens({ key: TEST_KEY, now });
    const row = await registry.createLink({ board: board.id, role: "viewer", expiresAt: t + 60_000, embed: true, by: "dev:owner" });
    const { token } = await tokens.mint({ board: board.id, tenant: tenant.id, ttlMs: 60_000, jti: row.id });
    return { registry, tenant, board, other, tokens, row, token, now, advance: ms => { t += ms; } };
  }

  test("a verified embed token is an identity with no name, email or domain, its own user id per connection, and `viewer` on its one board until the row ends", async () => {
    const w = await world(), deps = { registry: w.registry, now: w.now };
    const v = embedVerifier(w.tokens);
    const a = await v.verify(w.token), b = await v.verify(w.token);
    expect(a).toMatchObject({ name: null, email: null, domain: null, embed: { board: w.board.id, tenant: w.tenant.id, link: w.row.id } });
    expect(a.user.startsWith(`embed:${w.row.id}:`)).toBe(true);
    expect(a.user).not.toBe(b.user);
    expect(isEmbedIdentity(a)).toBe(true);
    expect(isEmbedIdentity({ user: "dev:owner", embed: a.embed })).toBe(false);
    expect(await v.verify(w.token + "x")).toBe(null);
    expect(await v.verify("dev-owner")).toBe(null);
    expect(await resolveEmbedRole(a, w.board.id, deps)).toBe("viewer");
    expect(await resolveEmbedRole(a, w.other.id, deps)).toBe(null);                              // another board of the same tenant
    expect(await resolveEmbedRole({ ...a, embed: { ...a.embed, board: w.other.id } }, w.other.id, deps)).toBe(null);   // the row is for another board
    expect(await resolveEmbedRole({ ...a, embed: { ...a.embed, tenant: "t-else" } }, w.board.id, deps)).toBe(null);

    // A share link's id never works as an embed, and an embed row's role column never raises the role.
    const share = await w.registry.createLink({ board: w.board.id, role: "editor", by: "dev:owner" });
    expect(await resolveEmbedRole({ ...a, embed: { ...a.embed, link: share.id } }, w.board.id, deps)).toBe(null);
    const loud = await w.registry.createLink({ board: w.board.id, role: "editor", expiresAt: w.now() + 60_000, embed: true, by: "dev:owner" });
    expect(await resolveEmbedRole({ ...a, embed: { ...a.embed, link: loud.id } }, w.board.id, deps)).toBe("viewer");

    // The end date: the row's, read on every check.
    w.advance(59_999); expect(await resolveEmbedRole(a, w.board.id, deps)).toBe("viewer");
    w.advance(1); expect(await resolveEmbedRole(a, w.board.id, deps)).toBe(null);
    expect(await v.verify(w.token)).toBe(null);                                                  // and the token's own
  });

  test("revoked or in Trash: no role; an embed row gives nobody a role through tenancy and can't be redeemed", async () => {
    const w = await world(), deps = { registry: w.registry, now: w.now };
    const id = await embedVerifier(w.tokens).verify(w.token);
    const t = tenancy({ registry: w.registry, now: w.now });
    await w.registry.addLinkUse(w.row.id, "dev:stranger");                                       // even with a use forged into the Registry
    expect(await t.role({ user: "dev:stranger" }, w.board.id)).toBe(null);
    expect(await t.redeemLink({ user: "dev:stranger" }, w.row.id)).toBe(null);
    expect(await liveEmbedBoard(id.embed, w.board.id, deps)).toMatchObject({ id: w.board.id });
    await w.registry.revokeLink(w.row.id);
    expect(await resolveEmbedRole(id, w.board.id, deps)).toBe(null);
    expect(await liveEmbedBoard(id.embed, w.board.id, deps)).toBe(null);
  });

  test("authPort: an embed identity is answered by the embed resolver only (never tenancy), with no share or move, and by nobody when embeds are off", async () => {
    const asked = [];
    const tenancyStub = { role: async id => { asked.push(id.user); return "owner"; }, access: async id => { asked.push(id.user); return { role: "owner", share: true, move: true }; }, rolesFor: async (_b, ids) => new Map(ids.map(i => [`${i.user}\n\n`, "owner"])) };
    const embed = { verify: async t => (t === "E" ? { user: "embed:row1:x", name: null, email: null, domain: null, embed: { board: "b1", tenant: "t1", link: "row1" } } : null), role: async (_id, b) => (b === "b1" ? "viewer" : null) };
    const auth = authPort({ sessions: { verify: async () => null }, dev: { verify: async t => (t === "D" ? { user: "dev:a" } : null) }, embed, tenancy: tenancyStub });
    const id = await auth.verify("E");
    expect(await auth.role(id, "b1")).toBe("viewer");
    expect(await auth.role(id, "b2")).toBe(null);
    expect(await auth.access(id, "b1")).toEqual({ role: "viewer", share: false, move: false });
    const roles = await auth.rolesFor("b1", [id, { user: "dev:a" }, { ...id, user: "embed:row1:y" }]);
    expect([...roles]).toEqual([["dev:a\n\n", "owner"], ["embed:row1:x\n\n", "viewer"], ["embed:row1:y\n\n", "viewer"]]);
    expect(asked).toEqual([]);
    const off = authPort({ sessions: { verify: async () => null }, dev: { verify: async () => null }, tenancy: tenancyStub });
    expect(await off.role(id, "b1")).toBe(null);
    expect(await off.access(id, "b1")).toEqual({ role: null, share: false, move: false });
    expect(asked).toEqual([]);
  });

  test("embedView: the board stream only, no authors, names, notes, records or muted user ids; seqs stay gapless and a Replica applies them", () => {
    const el = (id, extra = {}) => ({ id, type: "rectangle", version: 1, versionNonce: 1, x: 0, y: 0, width: 1, height: 1, isDeleted: false, ...extra });
    const files = embedFileIndex();
    const snap = embedView({ t: "snapshot", seq: 4, streams: { board: { elements: [el("a", { type: "image", fileId: "c".repeat(40) })], appState: { herdr: { moderation: { locked: true, mutedUsers: ["google:123"] } } } }, notes: { elements: [el("n", { text: "private" })] } },
      appSeq: { board: { herdr: 2 }, notes: { herdr: 3 } }, records: { threads: [{ id: "t", by: "google:123", text: "private" }] }, noteAuthor: [["n", "google:123"]] }, files);
    const text = JSON.stringify(snap);
    for (const s of ["private", "google:123", '"n"']) expect([s, text.includes(s)]).toEqual([s, false]);
    expect(snap.streams.board.elements.map(e => e.id)).toEqual(["a"]);
    expect(snap.streams.board.appState.herdr.moderation).toEqual({ locked: true, mutedUsers: [] });
    expect(snap.streams.notes.elements).toEqual([]);
    expect(snap.appSeq).toEqual({ board: { herdr: 2 } });
    expect(files.has("c".repeat(40))).toBe(true);

    const live = embedView({ t: "entries", entries: [
      { seq: 5, id: "google:123/web:1", by: "google:123", name: "Ada L", at: 9, rv: 1, stream: "board", op: { elements: [el("b")] } },
      { seq: 6, id: "google:123/web:2", by: "google:123", name: "Ada L", at: 9, rv: 1, stream: "notes", op: { elements: [el("n2", { text: "private" })] } },
      { seq: 7, id: "google:123/web:3", by: "google:123", name: "Ada L", at: 9, rv: 1, stream: "records", op: { do: "thread", id: "t2", text: "private" } },
    ] }, files);
    expect(live.entries).toEqual([
      { seq: 5, id: "embed:5", by: "", at: 9, rv: 1, stream: "board", op: { elements: [el("b")] } },
      { seq: 6, id: "embed:6", by: "", at: 9, rv: 1, stream: "board", op: { elements: [] } },
      { seq: 7, id: "embed:7", by: "", at: 9, rv: 1, stream: "board", op: { elements: [] } },
    ]);
    // A deleted element is a bare tombstone (what it held is not an embed's to read), and its picture stops being this board's:
    // unless another live element still shows it, and whatever order the frames are read in.
    const C = "c".repeat(40), D = "d".repeat(40);
    const gone = embedView({ t: "entries", entries: [{ seq: 8, id: "u/web:4", by: "u", stream: "board", op: { elements: [
      el("a", { type: "image", fileId: C, version: 2, isDeleted: true, link: "https://private.example" }), el("txt", { type: "text", text: "deleted words", version: 3, isDeleted: true }),
      el("p1", { type: "image", fileId: D }), el("p2", { type: "image", fileId: D })] } }] }, files);
    expect(gone.entries[0].op.elements.slice(0, 2)).toEqual([{ id: "a", type: "image", version: 2, versionNonce: 1, isDeleted: true }, { id: "txt", type: "text", version: 3, versionNonce: 1, isDeleted: true }]);
    expect(JSON.stringify(gone)).not.toContain("deleted words");
    expect([files.has(C), files.has(D)]).toEqual([false, true]);
    embedView(snap.t === "snapshot" ? { t: "snapshot", seq: 4, streams: { board: { elements: [el("a", { type: "image", fileId: C })] } } } : null, files);   // the old snapshot read again (a catch-up scan)
    expect(files.has(C)).toBe(false);
    embedView({ t: "entries", entries: [{ seq: 9, id: "u/web:5", by: "u", stream: "board", op: { elements: [el("p1", { type: "image", fileId: D, version: 2, isDeleted: true })] } }] }, files);
    expect(files.has(D)).toBe(true);                                                             // p2 still shows it
    embedView({ t: "entries", entries: [{ seq: 10, id: "u/web:6", by: "u", stream: "board", op: { elements: [el("p2", { type: "image", fileId: D, version: 2, isDeleted: true })] } }] }, files);
    expect(files.has(D)).toBe(false);
    // Equal versions: the lower versionNonce stands, as on the board, in either order of arrival.
    for (const order of [[0, 1], [1, 0]]) {
      const idx = embedFileIndex(), pair = [el("q", { type: "image", fileId: C, version: 4, versionNonce: 9 }), el("q", { type: "image", fileId: C, version: 4, versionNonce: 2, isDeleted: true })];
      for (const i of order) idx.note(pair[i]);
      expect([order, idx.has(C)]).toEqual([order, false]);
    }
    const snapGone = embedView({ t: "snapshot", seq: 10, streams: { board: { elements: [el("txt", { type: "text", text: "deleted words", version: 3, isDeleted: true })] } } });
    expect(JSON.stringify(snapGone)).not.toContain("deleted words");

    const hb = { t: "hb" };
    expect(embedView(hb)).toBe(hb);

    const r = new Replica({ client: "embed", now: () => 0, random: () => 0.5 });
    r.outgoing({ token: "x", board: "b1" });
    r.receive({ t: "welcome", seq: 7, role: "embed", user: "embed:row:x", horizon: 0, rv: 1, room: { board: "b1", epoch: 1 } });
    r.receive(snap); r.receive(live);
    expect(r.applied).toBe(7);
    expect([...r.streams.board.byId.keys()].sort()).toEqual(["a", "b"]);
  });
});
