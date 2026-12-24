// The embed page's root (web/embed.js; PROTOCOL.md § Embeds) against a server started by its own start function: the
// page the server renders is parsed, its script is started in a stub window with a real socket, and the drawing arrives live.
import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { start } from "../../server/main.js";
import { sock } from "../server/rig.js";
import { until } from "../server/helpers.js";
import { startEmbed, readConfig, dropToken, BADGE } from "../../web/embed.js";

const made = [];
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const rect = (id, n = 1) => ({ id, type: "rectangle", version: n, versionNonce: n, x: 0, y: 0, width: 10, height: 10, isDeleted: false });

/** A window with just what web/embed.js touches. The canvas context records the calls made on it. */
function stubWindow(href, html) {
  const calls = [];
  const ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : k === "measureText" ? s => ({ width: String(s).length * 7 }) : (...a) => { calls.push([k, ...a]); }), set: (t, k, v) => { t[k] = v; return true; } });
  const el = id => ({ id, textContent: "", dataset: {}, style: {}, clientWidth: 400, clientHeight: 300, width: 0, height: 0, getContext: () => ctx });
  const els = { "plenary-embed-badge": el("plenary-embed-badge"), "plenary-embed-canvas": el("plenary-embed-canvas") };
  const cfg = /<script type="application\/json" id="plenary-embed-config">([^<]*)<\/script>/.exec(html);
  if (cfg) els["plenary-embed-config"] = { textContent: cfg[1] };
  const frames = [], sockets = [], replaced = [];
  const WS = class extends WebSocket { constructor(u, ...r) { super(u, ...r); sockets.push({ url: String(u), ws: this }); } };
  const win = {
    document: { getElementById: id => els[id] ?? null, body: { style: {} } },
    location: new URL(href), history: { replaceState: (_s, _t, u) => { replaced.push(u); } },
    WebSocket: WS, fetch: (i, o) => fetch(i, o), devicePixelRatio: 1,
    requestAnimationFrame: fn => { frames.push(fn); return frames.length; }, addEventListener() {},
  };
  return { win, els, calls, sockets, replaced, frame: () => { for (const fn of frames.splice(0)) fn(0); } };
}

test("the embed page connects with the token in hello only, shows the drawing, repaints on a live change and says when it was revoked", async () => {
  const dir = mkdtempSync(join(tmpdir(), "plenary-embed-page-")); made.push(dir);
  const app = await start({ PLENARY_DATA_DIR: dir, PORT: "0", LOG_LEVEL: "error", PLENARY_DEV_TOKENS: JSON.stringify({ "dev-ada": { name: "ada", role: "owner" } }) });
  let handle = null;
  try {
    const base = String(app.server.url).replace(/\/$/, ""), board = app.devBoard;
    const api = (method, path, body) => fetch(base + path, { method, headers: { authorization: "Bearer dev-ada", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const { embed } = await (await api("POST", `/boards/${board}/embeds`, {})).json();
    const url = embed.url.replace(new URL(embed.url).origin, base), token = new URL(url).searchParams.get("token");
    const ada = await sock(base.replace("http", "ws") + "/ws");
    ada.send({ t: "hello", v: 1, token: "dev-ada", board, since: 0, client: "ada" });
    await ada.next(m => m.t === "welcome");
    ada.send({ t: "op", id: "ada:1", sentAt: 0, stream: "board", op: { elements: [rect("first")] } });
    await ada.next(m => m.t === "ack" && m.id === "ada:1");

    const page = stubWindow(url, await (await fetch(url)).text());
    expect(readConfig(page.win.document)).toEqual({ board, token });
    handle = startEmbed(page.win);
    expect(handle).not.toBe(null);
    expect(page.replaced).toEqual([`/embed/${board}`]);                                       // the token is gone from the address bar before anything connects
    await until(() => handle.editor.doc.byId.has("first"), "the board's drawing");
    await until(() => page.els["plenary-embed-badge"].textContent === BADGE.live, "the live badge");
    expect(page.sockets.length).toBe(1);
    expect(page.sockets[0].url).not.toContain(token);                                         // never in the socket's URL
    expect(page.sockets[0].url.startsWith(base.replace("http", "ws") + "/ws")).toBe(true);
    expect(handle.link.role).toBe("embed");
    expect(handle.editor.readOnly).toBe(true);
    page.frame();
    expect(page.els["plenary-embed-canvas"].width).toBe(400);
    const painted = page.calls.length;
    expect(painted).toBeGreaterThan(0);

    // Live: the owner draws; the embedded board has it and paints again without a reload.
    ada.send({ t: "op", id: "ada:2", sentAt: 0, stream: "board", op: { elements: [rect("second")] } });
    await until(() => handle.editor.doc.byId.has("second"), "the live update");
    page.frame();
    expect(page.calls.length).toBeGreaterThan(painted);

    // Revoked: the socket is closed by the server and the page says so (and does not keep reconnecting as live).
    expect((await api("DELETE", `/boards/${board}/embeds/${embed.id}`)).status).toBe(204);
    await until(() => page.els["plenary-embed-badge"].textContent === BADGE.refused, "the refused badge", 15_000);
    ada.close();
  } finally { handle?.link.close(); await app.stop(); }
}, 40_000);

test("readConfig and dropToken: a page without a config starts nothing; only `token` leaves the address", () => {
  const none = stubWindow("https://x.test/embed/b1?token=abc&theme=dark", "<html></html>");
  expect(readConfig(none.win.document)).toBe(null);
  expect(startEmbed(none.win)).toBe(null);
  expect(none.replaced).toEqual(["/embed/b1?theme=dark"]);
  expect(none.els["plenary-embed-badge"].textContent).toBe(BADGE.refused);
  expect(none.sockets).toEqual([]);
  const clean = stubWindow("https://x.test/embed/b1", "");
  dropToken(clean.win);
  expect(clean.replaced).toEqual([]);
  expect(readConfig({ getElementById: () => ({ textContent: '{"board":1,"token":"t"}' }) })).toBe(null);
});
