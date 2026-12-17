// @ts-check
import { describe, test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGuestTokens, resolveGuestRole, isGuestIdentity } from "../server/core/auth/guest-token.js";
import { start } from "../server/main.js";

const TEST_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef";

function extractCookie(res, name) {
  const list = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get("set-cookie") ?? ""];
  for (const h of list) {
    const first = h.split(";")[0];
    if (first.startsWith(name + "=")) return first;
  }
  return null;
}

function wsConnect(url, helloMsg) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const msgs = [];
    const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new Error("ws timeout")); }, 5000);
    ws.onopen = () => ws.send(JSON.stringify(helloMsg));
    ws.onmessage = ev => {
      const m = JSON.parse(String(ev.data));
      msgs.push(m);
      if (m.t === "welcome" || m.t === "error") {
        clearTimeout(timer);
        resolve({ ws, msg: m, msgs });
      }
    };
    ws.onerror = err => { clearTimeout(timer); reject(err); };
  });
}

describe("guest-token core", () => {
  test("mints, verifies, and rejects tampered/expired tokens", async () => {
    let nowMs = 1_700_000_000_000;
    const gt = await createGuestTokens({ key: TEST_KEY, ttlSec: 60, now: () => nowMs });
    const minted = await gt.mint({ board: "b-testboard1", tenant: "t-testtenant1", role: "editor", playground: true });
    expect(minted.token.startsWith("gst1.")).toBe(true);
    expect(minted.user.startsWith("guest:")).toBe(true);

    const verified = await gt.verify(minted.token);
    expect(verified).not.toBeNull();
    expect(isGuestIdentity(verified)).toBe(true);
    expect(verified?.guest?.board).toBe("b-testboard1");
    expect(verified?.guest?.role).toBe("editor");
    expect(verified?.guest?.playground).toBe(true);

    // Tampered signature rejected
    expect(await gt.verify(minted.token.slice(0, -2) + "xx")).toBeNull();
    // Expired token rejected
    nowMs += 61_000;
    expect(await gt.verify(minted.token)).toBeNull();
  });

  test("resolveGuestRole enforces board scope and live link revocation", async () => {
    const gt = await createGuestTokens({ key: TEST_KEY });
    let linkState = { id: "l-1", board: "b-1", role: "annotator", revoked: false, allowAnonymous: true, expiresAt: null };
    const fakeRegistry = /** @type {any} */ ({
      board: async id => (id === "b-1" ? { id: "b-1", tenant: "t-1", trashedAt: null } : null),
      link: async id => (id === "l-1" ? linkState : null),
    });

    const minted = await gt.mint({ board: "b-1", tenant: "t-1", role: "annotator", linkId: "l-1" });
    const session = await gt.verify(minted.token);
    expect(await resolveGuestRole(session, "b-1", { registry: fakeRegistry })).toBe("annotator");
    expect(await resolveGuestRole(session, "b-other", { registry: fakeRegistry })).toBeNull();

    // Revoking link immediately invalidates role
    linkState = { ...linkState, revoked: true };
    expect(await resolveGuestRole(session, "b-1", { registry: fakeRegistry })).toBeNull();
  });
});

describe("public playground & anonymous share links (e2e)", () => {
  test("playground flow, guest isolation, blob put refusal, and rate limit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "plenary-pg-"));
    let app;
    try {
      app = await start({
        PORT: "0",
        HOST: "127.0.0.1",
        PLENARY_DATA_DIR: dir,
        COOKIE_KEY: TEST_KEY,
        PLENARY_PLAYGROUND: "1",
        PLENARY_RATE_LIMIT: "1",
        PLENARY_DEV_TOKENS: JSON.stringify({ "dev-ada": { name: "ada", role: "owner" } }),
      });
      const base = `http://127.0.0.1:${app.server.port}`;
      expect(app.playground?.board).toBeTruthy();

      // 1. /auth/providers advertises playground
      const provRes = await fetch(`${base}/auth/providers`);
      expect(provRes.status).toBe(200);
      const prov = await provRes.json();
      expect(prov.playground?.url).toBe("/playground");
      expect(prov.playground?.board).toBe(app.playground.board);

      // 2. GET /playground redirects with one-time #code + cookie
      const pgRes = await fetch(`${base}/playground`, { redirect: "manual" });
      expect(pgRes.status).toBe(302);
      const loc = pgRes.headers.get("location") ?? "";
      expect(loc).toContain(`board=${encodeURIComponent(app.playground.board)}`);
      const code = new URL(loc).hash.replace(/^#code=/, "");
      const xchgCookie = extractCookie(pgRes, "__Host-plen_xchg");
      expect(xchgCookie).toBeTruthy();

      // 3. POST /auth/exchange mints gst1. token
      const exRes = await fetch(`${base}/auth/exchange`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: new URL(loc).origin,
          cookie: xchgCookie,
        },
        body: JSON.stringify({ code }),
      });
      expect(exRes.status).toBe(200);
      const ex = await exRes.json();
      expect(ex.token.startsWith("gst1.")).toBe(true);
      expect(ex.user.startsWith("guest:")).toBe(true);

      // 4. Guest token cannot call /home (HTTP API stays authenticated-only)
      const homeRes = await fetch(`${base}/home`, { headers: { authorization: `Bearer ${ex.token}` } });
      expect(homeRes.status).toBe(401);

      // 5. Guest token connects to playground board over WS as editor, cannot upload blobs
      const wsUrl = `ws://127.0.0.1:${app.server.port}/ws`;
      const { ws, msg } = await wsConnect(wsUrl, { t: "hello", v: 1, board: app.playground.board, token: ex.token, client: "c-pg-1" });
      expect(msg.t).toBe("welcome");
      expect(msg.role).toBe("editor");

      const blobErr = await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("blob timeout")), 3000);
        ws.onmessage = ev => {
          const m = JSON.parse(String(ev.data));
          if (m.t === "error" && m.sha1) { clearTimeout(t); resolve(m); }
        };
        ws.send(JSON.stringify({ t: "blob", sha1: "a".repeat(40), put: true }));
      });
      expect(/** @type {any} */ (blobErr).code).toBe("forbidden");
      ws.close();

      // 6. Guest token is refused on the separate dev board
      const { ws: ws2, msg: msg2 } = await wsConnect(wsUrl, { t: "hello", v: 1, board: app.devBoard, token: ex.token, client: "c-pg-2" });
      expect(msg2.t).toBe("error");
      expect(msg2.code).toBe("auth");
      ws2.close();

      // 7. Anonymous share link on devBoard (both open and passcode-protected)
      const mkAnon = await fetch(`${base}/boards/${app.devBoard}/links`, {
        method: "POST",
        headers: { authorization: "Bearer dev-ada", "content-type": "application/json" },
        body: JSON.stringify({ role: "annotator", allowAnonymous: true }),
      });
      expect(mkAnon.status).toBe(201);
      const { link: anonLink } = await mkAnon.json();
      expect(anonLink.allowAnonymous).toBe(true);

      const openAnon = await fetch(`${base}/links/${anonLink.id}`, { redirect: "manual" });
      expect(openAnon.status).toBe(302);
      const anonLoc = openAnon.headers.get("location") ?? "";
      const anonCode = new URL(anonLoc).hash.replace(/^#code=/, "");
      const anonCookie = extractCookie(openAnon, "__Host-plen_xchg");
      const anonEx = await (await fetch(`${base}/auth/exchange`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: new URL(anonLoc).origin, cookie: anonCookie },
        body: JSON.stringify({ code: anonCode }),
      })).json();
      expect(anonEx.token.startsWith("gst1.")).toBe(true);

      const { ws: ws3, msg: msg3 } = await wsConnect(wsUrl, { t: "hello", v: 1, board: app.devBoard, token: anonEx.token, client: "c-anon-1" });
      expect(msg3.t).toBe("welcome");
      expect(msg3.role).toBe("annotator");
      ws3.close();

      // Passcode-protected anonymous share link
      const mkPass = await fetch(`${base}/boards/${app.devBoard}/links`, {
        method: "POST",
        headers: { authorization: "Bearer dev-ada", "content-type": "application/json" },
        body: JSON.stringify({ role: "viewer", allowAnonymous: true, passcode: "secret99" }),
      });
      expect(mkPass.status).toBe(201);
      const { link: passLink } = await mkPass.json();

      const promptPage = await fetch(`${base}/links/${passLink.id}`, { redirect: "manual" });
      expect(promptPage.status).toBe(200);
      expect(await promptPage.text()).toContain("Passcode required");

      const wrongPass = await fetch(`${base}/links/${passLink.id}/guest`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ passcode: "wrong" }),
      });
      expect(wrongPass.status).toBe(403);

      const rightPass = await fetch(`${base}/links/${passLink.id}/guest`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ passcode: "secret99" }),
      });
      expect(rightPass.status).toBe(200);
      const rightData = await rightPass.json();
      expect(rightData.board).toBe(app.devBoard);
      expect(rightData.url).toContain("#code=");

      // Rate limit check on /playground (burst is 8)
      let hit429 = false;
      for (let i = 0; i < 12; i++) {
        const r = await fetch(`${base}/playground`, { redirect: "manual" });
        if (r.status === 429) { hit429 = true; break; }
      }
      expect(hit429).toBe(true);
    } finally {
      if (app) await app.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
