// The live artboard runtime: in-place updates, the shared AST store, the writer's bounds and history.
import { afterAll, describe, expect, test } from "bun:test";
import { createArtboardOverlay, designTokens, normalizeTokens } from "../../web/adapters/dom/artboard-overlay.js";
import { astHash, decodeAst, encodeAst } from "../../web/adapters/dom/artboard-blob.js";
import { createAstStore } from "../../web/adapters/dom/artboard-store.js";
import { createAstWriter, createTextWriter, createUiArtboard, deleteNode, insertNode, setInstanceOverride, updateNodeProps, updateNodeStyle } from "../../web/adapters/dom/artboard-edit.js";
import { previewDrag } from "../../web/adapters/dom/artboard-direct.js";
import { encodeAstBlob } from "../../scripts/plenary-client.js";
import { extractCssTokens } from "../../scripts/artboard-rasterizer.js";
import { artboardOf } from "../../packages/core/artboard.js";
import { Editor } from "../../packages/core/editor.js";
import { makeElement } from "../../packages/core/model.js";
import { localRoom } from "../../web/adapters/transport/local.js";
import { browserClock } from "../../web/adapters/clock/browser.js";
import { memoryStore } from "../../web/adapters/storage/memory.js";
import { createSession } from "../../web/core/session.js";
import { mountApp } from "../../web/adapters/dom/app.js";
import { installPage, restoreGlobals, stub } from "./stub-page.js";

afterAll(restoreGlobals);

const ast = (text = "one", extra = {}) => ({
  schema: "ui-ast-v1", width: 400, height: 300, rootId: "root", components: {},
  nodes: {
    root: { id: "root", type: "artboard", parentId: null, orderKey: "a0", name: "Screen" },
    a: { id: "a", type: "text", parentId: "root", orderKey: "a0", text },
    b: { id: "b", type: "text", parentId: "root", orderKey: "a1", text: "two" },
    ...extra,
  },
});
const hashOf = async doc => astHash(encodeAst(doc));
/** Let pending work run. Hashing waits its turn behind the code under test, so a busy machine waits longer. */
const breathe = async ms => { await Bun.sleep(ms); await crypto.subtle.digest("SHA-256", new Uint8Array(1)); };
const until = async (ok, what = "condition") => {
  for (let i = 0; i < 1500; i++) { if (ok()) return; await Bun.sleep(2); }
  throw new Error("Timed out waiting for " + what);
};

// ── a page whose iframes are driven by hand ──
/** Styles that count every write. */
function countedStyle(count) {
  return new Proxy({}, { set(t, k, v) { count.writes++; t[k] = v; return true; } });
}
function fakePage() {
  const win = new EventTarget(), count = { writes: 0 }, frames = [];
  const layer = { style: {}, removed: false, appendChild() {}, remove() { layer.removed = true; } };
  const doc = {
    defaultView: win, querySelector: () => null,
    createElement(tag) {
      if (tag === "div") return layer;
      const frame = { style: countedStyle(count), removed: false, sent: [], setAttribute() {}, remove() { frame.removed = true; },
        contentWindow: { postMessage(_, __, [port]) { frame.port = port; port.onmessage = e => frame.sent.push(e.data); } } };
      frame.connect = () => win.dispatchEvent(Object.assign(new Event("message"), { source: frame.contentWindow, data: { nonce: frame.src.split("#")[1] } }));
      frame.reply = (render, width) => frame.port.postMessage({ render, layoutTable: [
        { nodeId: "root", parentId: null, type: "artboard", isText: false, rect: { x: 0, y: 0, width: 400, height: 300 } },
        { nodeId: "a", parentId: "root", type: "text", isText: true, rect: { x: 0, y: 0, width, height: 20 } },
      ] });
      frames.push(frame);
      return frame;
    },
  };
  return { doc, frames, layer, count };
}
async function liveOverlay({ count = 1, load } = {}) {
  const blobs = new Map(), calls = [];
  const put = async doc => { const bytes = encodeAst(doc), hash = await astHash(bytes); blobs.set(hash, bytes); return hash; };
  const first = await put(ast());
  const els = Array.from({ length: count }, (_, i) => makeElement("image", { id: "d" + i, x: i * 450, y: 0, width: 400, height: 300,
    customData: { artboard: { kind: "ui-ast-v1", astSha256: first, rev: 1, width: 400, height: 300 } } }));
  const board = new Editor({ scene: { elements: els } });
  board.size = { w: 1400, h: 800 };
  board.sel = new Set();
  const session = {
    eds: { board, notes: { paintAt: () => null } }, paintedEditors: () => [board], canWriteStream: () => true, readOnly: false,
    fetchAstBytes: async hash => { calls.push(hash); if (load) await load(hash); const b = blobs.get(hash); if (!b) throw new Error("missing"); return b; },
  };
  const page = fakePage(), errors = [];
  let invalidated = 0;
  const store = createAstStore(session, { onError: hash => errors.push(hash) });
  const overlay = createArtboardOverlay({ append() {} }, session, () => { invalidated++; }, page.doc, { store });
  const sync = (coarse = false) => overlay.sync(board.displayList({ accent: "#00f", bg: "#fff", ink: "#000" }), coarse, "d0");
  const point = async (id, doc) => {
    const el = board.doc.get(id), astSha256 = typeof doc === "string" ? doc : await put(doc);
    board.doc.apply({ elements: [{ ...el, version: el.version + 1, customData: { artboard: { ...artboardOf(el), astSha256, rev: artboardOf(el).rev + 1 } } }] });
    return astSha256;
  };
  return { board, session, page, store, overlay, sync, point, put, blobs, calls, errors, first, invalidated: () => invalidated };
}
async function shown(live, width = 100) {
  live.sync();
  const [frame] = live.page.frames;
  frame.connect();
  await until(() => frame.sent.length === 1, "first render");
  frame.reply(1, width);
  await until(() => live.overlay.nodeRectOf("board", "d0", "a"), "first layout");
  live.sync();
  expect(frame.style.visibility).toBe("visible");
  return frame;
}

describe("in-place updates", () => {
  test("an edit, tokens and a return to the first design keep the iframe, the port, the pixels and the layout", async () => {
    const live = await liveOverlay(), frame = await shown(live);
    const port = frame.port;
    await live.point("d0", ast("changed"));
    for (let i = 0; i < 3; i++) { expect(live.sync().foreground).not.toBeNull(); expect(frame.style.visibility).toBe("visible"); }
    await until(() => frame.sent.length === 2, "second render");
    expect(Object.keys(frame.sent[1]).sort()).toEqual(["css", "html"]);
    expect(frame.sent[1].html).toContain("changed");
    live.sync();
    expect(frame.style.visibility).toBe("visible");
    expect(live.overlay.nodeRectOf("board", "d0", "a").width).toBe(100);
    expect(live.overlay.lookup("d0", "a")).toBeUndefined();              // not laid out yet: unknown, not gone
    frame.reply(1, 999);                                                 // an answer for the design already replaced
    await Bun.sleep(8);
    expect(live.overlay.nodeRectOf("board", "d0", "a").width).toBe(100);
    frame.reply(2, 120);
    await until(() => live.overlay.nodeRectOf("board", "d0", "a").width === 120, "new layout");
    expect(live.overlay.lookup("d0", "a").ast.nodes.a.text).toBe("changed");

    for (let i = 0; i < 5; i++) {                                        // continuous token updates
      live.board.doc.apply({ appState: { tokens: { "--brand": "#00000" + i } } });
      live.sync();
      expect(frame.style.visibility).toBe("visible");
    }
    await until(() => frame.sent.length === 7, "token renders");
    expect(frame.sent[6].css).toContain("--brand: #000004");
    frame.reply(7, 130);
    await until(() => live.overlay.nodeRectOf("board", "d0", "a").width === 130, "token layout");

    const fetched = live.calls.length;
    await live.point("d0", live.first);                                  // as undo does
    live.sync();
    await until(() => frame.sent.length === 8, "undo render");
    expect(frame.sent[7].html).toContain("one");
    expect(live.calls.length).toBe(fetched);                             // from the cache
    expect(live.page.frames).toHaveLength(1);
    expect(frame.port).toBe(port);
    live.overlay.destroy();
  });

  test("a slow design that has been replaced never renders, and one that fails leaves the last good one up", async () => {
    let release;
    const gate = new Promise(r => { release = r; });
    let slow = "";
    const live = await liveOverlay({ load: hash => (hash === slow ? gate : null) }), frame = await shown(live);
    slow = await live.point("d0", ast("slow"));
    live.sync();
    await live.point("d0", ast("quick"));
    live.sync();
    await until(() => frame.sent.length === 2, "quick render");
    release();
    await until(() => live.store.has(slow), "slow design");
    live.sync();
    await Bun.sleep(8);
    expect(frame.sent).toHaveLength(2);
    expect(frame.sent[1].html).toContain("quick");
    frame.reply(2, 140);
    await until(() => live.overlay.nodeRectOf("board", "d0", "a").width === 140, "quick layout");

    await live.point("d0", "f".repeat(64));
    for (let i = 0; i < 5; i++) { live.sync(); await Bun.sleep(3); }
    expect(live.errors).toEqual(["f".repeat(64)]);
    expect(live.calls.filter(h => h === "f".repeat(64))).toHaveLength(1);
    expect(frame.style.visibility).toBe("visible");
    expect(frame.removed).toBe(false);
    live.overlay.destroy();
  });

  test("the answer for a design that a newer one is replacing changes nothing; it counts only if the newer one fails", async () => {
    for (const fails of [false, true]) {
      let release, slow = "";
      const gate = new Promise(r => { release = r; });
      const live = await liveOverlay({ load: hash => (hash === slow ? gate : null) }), frame = await shown(live, 100);
      await live.point("d0", ast("second"));
      live.sync();
      await until(() => frame.sent.length === 2, "second render");
      slow = fails ? "e".repeat(64) : await live.put(ast("third"));
      await live.point("d0", slow);
      live.sync();
      frame.reply(2, 222);                                       // for the second, while the third is still loading
      await breathe(8);
      const width = () => live.overlay.nodeRectOf("board", "d0", "a").width;
      expect(width()).toBe(100);
      expect(frame.style.visibility).toBe("visible");
      release();
      if (fails) await until(() => width() === 222, "the last answer there is");
      else {
        await until(() => frame.sent.length === 3, "third render");
        frame.reply(3, 333);
        await until(() => width() === 333, "third layout");
      }
      expect(live.page.frames).toHaveLength(1);
      live.overlay.destroy();
    }
  });

  test("measuring an unsaved design uses a hidden sandbox of its own and takes it down; only for people who edit", async () => {
    const live = await liveOverlay(), frame = await shown(live);
    const measured = live.overlay.measure(ast("draft")), probe = live.page.frames[1];
    probe.connect();
    await until(() => probe.sent.length === 1, "the draft");
    expect([probe.style.visibility, probe.style.pointerEvents, Object.keys(probe.sent[0]).sort()]).toEqual(["hidden", "none", ["css", "html"]]);
    probe.reply(1, 77);
    expect((await measured).get("a").width).toBe(77);
    expect([probe.removed, frame.removed, frame.sent.length, frame.style.visibility]).toEqual([true, false, 1, "visible"]);
    const closing = live.overlay.measure(ast("draft"));
    live.overlay.destroy();
    await expect(closing).rejects.toThrow("closed");
    expect(live.page.frames[2].removed).toBe(true);
    const viewer = await liveOverlay();
    viewer.session.canWriteStream = () => false;
    await expect(viewer.overlay.measure(ast())).rejects.toThrow("write access");
    expect(viewer.page.frames).toHaveLength(0);
    // A saved design's layout, for the comments on it, is for everyone who reads the board: hidden, at the artboard's size.
    const layout = viewer.overlay.layout(ast(), { width: 50, height: 60 }), hidden = viewer.page.frames[0];
    hidden.connect();
    await until(() => hidden.sent.length === 1, "the saved design");
    expect([hidden.style.visibility, hidden.style.width, hidden.style.height]).toEqual(["hidden", "50px", "60px"]);
    hidden.reply(1, 77);
    expect((await layout).find(r => r.nodeId === "a").rect.width).toBe(77);
    expect([hidden.removed, viewer.overlay.hasLive()]).toEqual([true, false]);
  });

  test("an unchanged sync writes no style, arms no timer and serializes nothing", async () => {
    const live = await liveOverlay({ count: 2 });
    live.board.doc.apply({ appState: { tokens: { color: { brand: "#123456" } } } });
    await shown(live);
    live.sync();
    const writes = live.page.count.writes, { stringify } = JSON, { setTimeout: arm } = globalThis;
    let serialized = 0, timers = 0;
    JSON.stringify = (...a) => { serialized++; return stringify(...a); };
    globalThis.setTimeout = (...a) => { timers++; return arm(...a); };
    try { for (let i = 0; i < 10; i++) live.sync(); }
    finally { JSON.stringify = stringify; globalThis.setTimeout = arm; }
    expect([live.page.count.writes - writes, serialized, timers]).toEqual([0, 0, 0]);
    live.overlay.destroy();
  });

  test("hasLive follows the frames; destroy takes down frames, ports and listeners for good", async () => {
    const live = await liveOverlay();
    expect(live.overlay.hasLive()).toBe(false);
    const frame = await shown(live);
    expect(live.overlay.hasLive()).toBe(true);
    const target = live.overlay.lookup("d0", "a");
    live.overlay.destroy();
    expect([live.overlay.hasLive(), frame.removed, live.page.layer.removed]).toEqual([false, true, true]);
    expect(live.overlay.outline(target, "#00f", 1)).toBeNull();          // the entry is gone: no throw
    const before = live.invalidated();
    frame.reply(1, 50);
    await Bun.sleep(8);
    expect(live.invalidated()).toBe(before);
    expect(live.sync().foreground).toBeNull();
    expect(live.page.frames).toHaveLength(1);
  });

  test("drag preview declines the root and a container that has no rectangle", () => {
    const doc = ast("one", { c: { id: "c", type: "box", parentId: "root", orderKey: "a2", layout: { position: "absolute", left: 1, top: 1 } } });
    const row = nodeId => ({ nodeId, parentId: null, rect: { x: 0, y: 0, width: 10, height: 10 } });
    const drag = id => previewDrag({ ast: doc, rows: [row(id)], row: row(id) }, { x: 1, y: 1 }, { x: 9, y: 9 }, false);
    expect(drag("root")).toBeNull();
    expect(drag("c")).toBeNull();
  });
});

describe("tokens and bytes", () => {
  test("nested tokens flatten as the server's posters do; designMd and unsafe values are left out", () => {
    const board = { designMd: "# not CSS", "--ok": " #123456 ", color: { brand: { base: "#abcdef" }, "on brand": "white" }, plain: "4px",
      bad: "url(https://x)", "--worse": "red;}", n: 4, list: ["#fff"], ["__proto__x"]: "1px" };
    expect({ ...designTokens(board) }).toEqual(extractCssTokens(board));
    expect(designTokens(board)["--color-brand-base"]).toBe("#abcdef");
    expect(designTokens(board)["--designMd"]).toBeUndefined();
    expect(normalizeTokens(board)).toBe(normalizeTokens(board));
    for (const empty of [undefined, null, "x", []]) expect(designTokens(empty)).toEqual({});
  });

  test("one design has one hash: key order doesn't matter and the bytes are encodeAstBlob's", async () => {
    const doc = ast(), shuffled = Object.fromEntries(Object.entries(doc).reverse());
    shuffled.nodes = Object.fromEntries(Object.entries(doc.nodes).reverse().map(([k, n]) => [k, Object.fromEntries(Object.entries(n).reverse())]));
    const bytes = encodeAst(shuffled), blob = encodeAstBlob(doc);
    expect(bytes).toEqual(blob.bytes);
    expect(await astHash(bytes)).toBe(await hashOf(doc));
    expect(await astHash(bytes)).toBe(blob.sha256);
    expect(new TextDecoder().decode(bytes.slice(0, 7))).toBe("PLAST1\0");
    expect(await hashOf({ ...doc, tokensRef: undefined })).toBe(await hashOf(doc));
  });

  test("a blob written before canonical bytes still decodes; a changed one doesn't", async () => {
    const legacy = new TextEncoder().encode("PLAST1\0" + JSON.stringify(ast())), hash = await astHash(legacy);
    expect(hash).not.toBe(await hashOf(ast()));
    expect((await decodeAst(hash, legacy)).nodes.a.text).toBe("one");
    await expect(decodeAst(hash, encodeAst(ast("other")))).rejects.toThrow("hash mismatch");
  });
});

describe("the AST store", () => {
  test("loads once for many callers, stays bounded and keeps what was used last", async () => {
    const blobs = new Map(), calls = [];
    const hashes = [];
    for (let i = 0; i < 4; i++) { const b = encodeAst(ast("t" + i)), h = await astHash(b); blobs.set(h, b); hashes.push(h); }
    const store = createAstStore({ fetchAstBytes: async h => { calls.push(h); return blobs.get(h); } }, { limit: 3 });
    const [x, y] = await Promise.all([store.load(hashes[0]), store.load(hashes[0])]);
    expect(x).toBe(y);
    expect(calls).toHaveLength(1);
    await store.load(hashes[1]); await store.load(hashes[2]);
    store.get(hashes[0]);
    await store.load(hashes[3]);
    expect([store.size, store.has(hashes[0]), store.has(hashes[1])]).toEqual([3, true, false]);
  });

  test("a list of more designs than fit settles: no load drops a design the board uses", async () => {
    const blobs = new Map(), hashes = [], calls = [];
    for (let i = 0; i < 7; i++) { const b = encodeAst(ast("d" + i)), h = await astHash(b); blobs.set(h, b); hashes.push(h); }
    const used = new Set(hashes.slice(0, 5));
    const store = createAstStore({ fetchAstBytes: async h => { calls.push(h); return blobs.get(h); } }, { limit: 3, inUse: () => used });
    await store.load(hashes[6]);                                 // an old revision: nothing points at it any more
    const list = async () => { for (const h of used) if (!store.get(h) && store.admits()) store.load(h); await breathe(6); };
    for (let i = 0; i < 6; i++) await list();
    expect([calls.length, store.size, store.has(hashes[6])]).toEqual([4, 3, false]);
    await store.load(hashes[4]);                                 // the one somebody selects still loads
    for (let i = 0; i < 6; i++) await list();
    expect([calls.length, store.size, store.has(hashes[4])]).toEqual([5, 3, true]);
  });

  test("a design read once is kept only while there is room; many callers share one fetch", async () => {
    const blobs = new Map(), hashes = [], calls = [];
    for (let i = 0; i < 3; i++) { const b = encodeAst(ast("r" + i)), h = await astHash(b); blobs.set(h, b); hashes.push(h); }
    const store = createAstStore({ fetchAstBytes: async h => { calls.push(h); return blobs.get(h); } }, { limit: 2, inUse: () => new Set(hashes) });
    await store.read(hashes[0]); await store.read(hashes[1]);
    const [x, y] = await Promise.all([store.read(hashes[2]), store.read(hashes[2])]);
    expect(x).toBe(y);
    expect([calls.length, store.size, ...hashes.map(h => store.has(h))]).toEqual([3, 2, true, true, false]);
  });

  test("a failed hash is reported once and asked for once, until someone insists or the link returns", async () => {
    const calls = [], errors = [];
    let status;
    const store = createAstStore({ fetchAstBytes: async h => { calls.push(h); throw new Error("gone"); }, onStatus: fn => { status = fn; return () => { status = null; }; } },
      { failedLimit: 2, onError: h => errors.push(h) });
    for (let i = 0; i < 3; i++) await expect(store.load("h1")).rejects.toThrow("gone");
    expect([calls.length, errors.length]).toEqual([1, 1]);
    await expect(store.load("h1", { retry: true })).rejects.toThrow("gone");
    expect([calls.length, errors.length]).toEqual([2, 1]);
    await expect(store.load("h2")).rejects.toThrow();
    await expect(store.load("h3")).rejects.toThrow();
    expect(store.failed.size).toBe(2);
    status("live");
    expect(store.failed.size).toBe(0);
    store.destroy();
    expect(status).toBeNull();
  });
});

// ── two people in one room ──
async function room2(doc = ast()) {
  const room = localRoom({ users: { ada: { user: "ada", role: "owner" }, bo: { user: "bo", role: "editor" } } });
  const blobs = new Map(), uploads = [], fetches = [], errors = [];
  const users = ["ada", "bo"].map(token => {
    const s = createSession({ join: room.join, token, client: token, board: "b1", clock: browserClock() });
    s.fetchAstBytes = async key => { fetches.push(key); return blobs.get(key); };
    s.uploadBlob = async (key, bytes) => { uploads.push(key); blobs.set(key, bytes); return true; };
    return s;
  });
  room.settle();
  const stores = users.map(s => createAstStore(s));
  const writers = users.map((s, i) => createAstWriter(s, (_, e) => errors.push(e.message), { store: stores[i] }));
  const { id } = await createUiArtboard(users[0], { ast: doc, store: stores[0] });
  room.settle();
  const pointer = (i = 0) => artboardOf(users[i].connection.element("board", id));
  const settle = async () => { for (let i = 0; i < 12; i++) { room.settle(); await breathe(3); } };
  const now = async (i = 0) => decodeAst(pointer(i).astSha256, blobs.get(pointer(i).astSha256));
  const edit = async (i, transform, nodeId) => writers[i]({ id, base: await now(i), hash: pointer(i).astSha256, nodeId }, transform);
  const close = () => { for (const s of users) s.connection.close(); };
  return { room, users, writers, stores, blobs, uploads, fetches, errors, id, pointer, settle, now, edit, close };
}

describe("the writer", () => {
  test("an AST is in the store before its pointer is committed, and replay neither uploads nor fetches", async () => {
    const r = await room2(), { users: [ada], stores: [store] } = r;
    let atCommit = null;
    const act = ada.act;
    ada.act = (stream, fn, o) => act(stream, ed => {
      const set = ed.setArtboardPointer.bind(ed);
      ed.setArtboardPointer = (id, next, replay) => { atCommit = store.has(next.astSha256); return set(id, next, replay); };
      try { return fn(ed); } finally { delete ed.setArtboardPointer; }
    }, o);
    const before = r.pointer().astSha256;
    await r.edit(0, (d, p) => updateNodeProps(d, "a", { text: "new" }, p), "a");
    expect(atCommit).toBe(true);
    await r.settle();
    const after = r.pointer().astSha256, uploads = r.uploads.length, fetches = r.fetches.length;
    await ada.eds.board.undo(); await r.settle();
    expect(r.pointer().astSha256).toBe(before);
    await ada.eds.board.redo(); await r.settle();
    expect(r.pointer().astSha256).toBe(after);
    expect([r.uploads.length, r.fetches.length]).toEqual([uploads, fetches]);
    expect(r.errors).toEqual([]);
    r.close();
  });

  test("undoing an insertion leaves a human tombstone that a concurrent edit cannot bring back; redo does", async () => {
    for (const concurrent of ["before the undo", "after the undo"]) {
      const r = await room2();
      await r.edit(0, (d, p) => insertNode(d, "root", { type: "text", text: "added" }, 2, p), "root");
      await r.settle();
      const inserted = Object.keys((await r.now()).nodes).find(id => !["root", "a", "b"].includes(id));
      const stale = { base: await r.now(1), hash: r.pointer(1).astSha256 };
      const edit = () => r.writers[1]({ id: r.id, ...stale, nodeId: "a" }, (d, p) => updateNodeProps(updateNodeProps(d, inserted, { text: "theirs" }, p), "a", { text: "kept" }, p));
      if (concurrent === "before the undo") { await edit(); await r.settle(); }
      await r.users[0].eds.board.undo();
      if (concurrent === "after the undo") await edit();
      await r.settle();
      for (const i of [0, 1]) {
        const { nodes } = await r.now(i);
        expect(nodes[inserted].isDeleted).toBe(true);
        expect(nodes.a.text).toBe("kept");
        expect(nodes[inserted].provenance).toMatchObject({ lastEditedBy: "human" });
        expect(nodes[inserted].provenance.lamport).toBeGreaterThan(stale.base.nodes[inserted].provenance.lamport);
      }
      await r.users[0].eds.board.redo();
      await r.settle();
      expect((await r.now()).nodes[inserted].isDeleted ?? false).toBe(false);
      await r.users[0].eds.board.undo();
      await r.settle();
      expect((await r.now(1)).nodes[inserted].isDeleted).toBe(true);
      expect(r.errors).toEqual([]);
      r.close();
    }
  });

  test("an artboard deleted after an edit is forgotten: nothing is written for it again", async () => {
    const r = await room2();
    await r.edit(0, (d, p) => updateNodeProps(d, "a", { text: "mine" }, p), "a");
    await r.settle();
    r.users[1].act("board", ed => ed.deleteIds([r.id]));
    await r.settle();
    const uploads = r.uploads.length;
    r.users[1].act("board", ed => ed.transact(tx => { tx.add(makeElement("rectangle", { x: 0, y: 0, width: 5, height: 5 })); }));
    await r.settle();
    expect([r.uploads.length, r.errors, r.users[0].eds.board.doc.get(r.id)?.isDeleted ?? true]).toEqual([uploads, [], true]);
    await expect(r.writers[0]({ id: r.id, base: null, hash: "", nodeId: "a" }, d => d)).rejects.toThrow("no longer editable");
    r.close();
  });
  test("destroy stops following the room; the text writer has it too", async () => {
    const r = await room2();
    let listeners = 0;
    const heard = r.users[0].onHeard;
    r.users[0].onHeard = fn => { listeners++; const stop = heard(fn); return () => { listeners--; stop(); }; };
    const writer = createAstWriter(r.users[0], () => {}), text = createTextWriter(r.users[0], () => {});
    expect([listeners, typeof writer, typeof text]).toEqual([2, "function", "function"]);
    writer.destroy(); text.destroy();
    expect(listeners).toBe(0);
    r.close();
  });

  test("instance overrides merge key by key instead of dropping their siblings", () => {
    const doc = ast("one", { i: { id: "i", type: "instance", componentId: "card", parentId: "root", orderKey: "a2",
      overrides: { t: { text: "kept", style: { color: "#111111", typography: { size: 20, weight: 600 } }, layout: { gap: 4 } } } } });
    doc.components = { card: { id: "card", rootId: "t", nodes: { t: { id: "t", type: "text", parentId: null, orderKey: "a0", text: "x" } } } };
    const { t } = setInstanceOverride(doc, "i", "t", { style: { typography: { size: 30 } }, layout: { padding: 2 } }, "me").nodes.i.overrides;
    expect(t).toEqual({ text: "kept", style: { color: "#111111", typography: { size: 30, weight: 600 } }, layout: { gap: 4, padding: 2 } });
  });
});

describe("a replay that is refused", () => {
  function editor() {
    const ed = new Editor({ scene: { elements: [makeElement("image", { id: "d", x: 0, y: 0, width: 10, height: 10,
      customData: { artboard: { kind: "ui-ast-v1", astSha256: "a".repeat(64), rev: 1, width: 10, height: 10 } } }), makeElement("rectangle", { id: "r", x: 50, y: 0, width: 5, height: 5 })] } });
    const calls = [];
    const step = name => ed.setArtboardPointer("d", { ...artboardOf(ed.doc.get("d")), rev: artboardOf(ed.doc.get("d")).rev + 1 },
      undo => new Promise((resolve, reject) => calls.push({ name, undo, resolve, reject: () => reject(new Error(name + " refused")) })));
    const move = x => ed.transact(tx => { tx.get("r").x = x; });
    const names = stack => stack.map(m => { const v = m.values().next().value; return v?.replayAst ? "ast" : "move"; });
    return { ed, calls, step, move, state: () => [names(ed.undoStack), names(ed.redoStack)] };
  }

  test("undo puts the step back below an edit made meanwhile", async () => {
    const t = editor();
    t.step("one");
    const undone = t.ed.undo();
    t.move(60);
    t.calls[0].reject();
    await undone;
    expect(t.state()).toEqual([["ast", "move"], []]);
    expect(t.ed.flash).toContain("refused");
    t.ed.undo();
    expect(t.ed.doc.get("r").x).toBe(50);
    expect(t.state()).toEqual([["ast"], ["move"]]);
  });

  test("a refused redo comes back once, and not at all after a new edit has cleared redo", async () => {
    for (const edited of [false, true]) {
      const t = editor();
      t.step("one");
      const undone = t.ed.undo(); t.calls[0].resolve(); await undone;
      expect(t.state()).toEqual([[], ["ast"]]);
      const redone = t.ed.redo();
      if (edited) t.move(60);
      t.calls[1].reject();
      await redone;
      expect(t.state()).toEqual(edited ? [["move"], []] : [[], ["ast"]]);
    }
  });

  test("undo and redo in flight together settle to one entry, where the last success left the design", async () => {
    const t = editor();
    t.step("one");
    const a = t.ed.undo(), b = t.ed.redo();
    t.calls[0].resolve(); t.calls[1].reject();
    await Promise.all([a, b]);
    expect(t.state()).toEqual([[], ["ast"]]);
  });
});

// ── the real page ──
async function app() {
  const page = installPage();
  page.doc.defaultView = globalThis;
  for (const el of page.doc.body.all()) el.ownerDocument = page.doc;
  const attrs = { writes: 0 }, set = page.doc.body.setAttribute;
  page.doc.body.setAttribute = function (k, v) { if (k === "data-design-chrome") attrs.writes++; return set.call(this, k, v); };
  const net = localRoom({ board: "b", users: { o: { user: "o", role: "owner" } }, clock: true }), blobs = new Map();
  let refuse = false;
  const { S } = mountApp({
    startSession: ({ mine, onChange }) => {
      const s = createSession({ join: () => net.join(), token: "o", board: "b", client: "o", user: "o", mine, onChange, clock: net.clock });
      s.uploadBlob = async (h, b) => (refuse ? false : (blobs.set(h, b), true));
      s.fetchAstBytes = async h => blobs.get(h);
      return s;
    },
    net: { kind: "local", put() {}, onFile() {} }, board: "b", me: { user: "o", name: "o", role: null }, prefs: memoryStore(), theme: "light", clock: net.clock,
  });
  const step = (n = 1) => { for (let i = 0; i < n; i++) { while (net.step()); net.advance(16); while (net.step()); const q = stub.frames; stub.frames = []; for (const fn of q) fn(); } };
  step(4);
  return { page, S, step, attrs, blobs, refuse: on => { refuse = on; } };
}

test("the page writes data-design-chrome only when it changes, and ignores pointer moves over nothing", async () => {
  const { S, step, attrs, page } = await app();
  await createUiArtboard(S, {});
  step(30);
  const writes = attrs.writes;
  step(40);
  expect(attrs.writes).toBe(writes);
  expect(page.doc.body.attrs["data-design-chrome"]).toBe("open");
  S.eds.board.select([]);
  step(40);
  expect([attrs.writes, page.doc.body.attrs["data-design-chrome"]]).toEqual([writes + 1, "closed"]);
  let painted = 0;
  const list = S.displayList;
  S.displayList = (...a) => { painted++; return list(...a); };
  for (let i = 0; i < 10; i++) { page.board.fire("pointermove", { clientX: 900 + i, clientY: 700, pointerId: 1, buttons: 0, pointerType: "mouse" }); step(); }
  expect(painted).toBeLessThanOrEqual(1);
  S.connection.close();
});

// ── editing, permissions and Inspect through the page ──
const all = (page, key, value) => page.doc.body.all().filter(e => e.attrs?.[key] !== undefined && (value === undefined || e.attrs[key] === value));
async function editing(opts = {}) {
  const t = await app();
  const { id } = await createUiArtboard(t.S, opts);
  t.step(20);
  t.S.eds.board.select([id]);
  t.step(20);
  const settle = async () => { for (let i = 0; i < 12; i++) { t.step(2); await breathe(2); } };
  await settle();
  const pointer = () => artboardOf(t.S.eds.board.doc.get(id)), design = () => decodeAst(pointer().astSha256, t.blobs.get(pointer().astSha256));
  const pick = async node => { all(t.page, "data-node-id", node)[0].fire("click", {}); await settle(); };
  const press = async (key, mods = {}) => { t.page.doc.fire("keydown", { key, target: t.page.doc.body, ...mods }); await settle(); };
  return { ...t, id, settle, pointer, design, pick, press };
}

test("keys act on the node picked in the Outline, not on the artboard; each is one undo step", async () => {
  const t = await editing(), B = t.S.eds.board, x = B.doc.get(t.id).x;
  t.S.active = "notes";
  await t.pick("heading");
  expect(t.S.active).toBe("board");                            // the dock's selection makes the board the active stream
  const undo = B.undoStack.length;
  await t.press("ArrowDown");
  const order = d => ["heading", "card"].sort((a, b) => (d.nodes[a].orderKey < d.nodes[b].orderKey ? -1 : 1));
  expect(order(await t.design())).toEqual(["card", "heading"]);
  await t.press("ArrowUp");
  expect(order(await t.design())).toEqual(["heading", "card"]);
  expect(B.doc.get(t.id).x).toBe(x);
  await t.press("d", { metaKey: true });
  expect(Object.values((await t.design()).nodes).filter(n => n.type === "text" && n.parentId === "root")).toHaveLength(2);
  expect(B.doc.live()).toHaveLength(1);
  await t.pick("card");
  await t.press("k", { metaKey: true, altKey: true });
  expect((await t.design()).nodes.card.type).toBe("instance");
  await t.press("Backspace");
  expect((await t.design()).nodes.card.isDeleted).toBe(true);
  expect(B.doc.live()).toHaveLength(1);
  expect(B.undoStack.length).toBeGreaterThan(undo + 2);
  t.S.connection.close();
});

/** Saves that wait at their upload until released. */
function heldUploads(t) {
  const upload = t.S.uploadBlob, waiting = [];
  t.S.uploadBlob = (...a) => new Promise(done => waiting.push((ok = true) => done(ok && upload(...a))));
  const next = async ok => { await until(() => waiting.length, "an upload"); waiting.shift()(ok); await t.settle(); };
  return { waiting, next };
}
const pinned = () => ast("one", { a: { id: "a", type: "text", parentId: "root", orderKey: "a0", text: "one", layout: { position: "absolute", left: 10, top: 20 } } });

test("arrow presses while a nudge is being saved join it: one edit, one undo step", async () => {
  const t = await editing({ ast: pinned() }), B = t.S.eds.board;
  await t.pick("a");
  const before = t.pointer(), undo = B.undoStack.length, up = heldUploads(t);
  await t.press("ArrowRight");
  await until(() => up.waiting.length === 1, "the first upload");   // hashed and uploading: no longer merely waiting
  await t.press("ArrowRight");
  await t.press("ArrowDown", { shiftKey: true });
  expect([up.waiting.length, t.pointer().rev]).toEqual([1, before.rev]);
  await up.next();
  await t.press("ArrowRight");                                      // and during the upload that takes those along
  await up.next();
  expect(t.pointer().rev).toBe(before.rev);
  await up.next();
  expect((await t.design()).nodes.a.layout).toMatchObject({ left: 13, top: 30 });
  expect([t.pointer().rev, B.undoStack.length, up.waiting.length]).toEqual([before.rev + 1, undo + 1, 0]);
  const moved = t.pointer().astSha256;
  B.undo(); await t.settle();
  expect(t.pointer().astSha256).toBe(before.astSha256);
  B.redo(); await t.settle();
  expect(t.pointer().astSha256).toBe(moved);
  await t.press("ArrowRight");                                      // a press after the save is an edit of its own
  await up.next();
  expect((await t.design()).nodes.a.layout.left).toBe(14);
  expect(B.undoStack.length).toBe(undo + 2);
  t.S.connection.close();
});

test("arrow presses during a save: back to the start is no edit, and a failed save drops them all", async () => {
  const t = await editing({ ast: pinned() }), B = t.S.eds.board;
  await t.pick("a");
  const before = t.pointer(), undo = B.undoStack.length, up = heldUploads(t);
  await t.press("ArrowRight");
  await until(() => up.waiting.length, "the upload");
  await t.press("ArrowLeft");
  await up.next();
  expect([t.pointer(), B.undoStack.length, up.waiting.length]).toEqual([before, undo, 0]);
  await t.press("ArrowRight");
  await until(() => up.waiting.length, "the upload");
  await t.press("ArrowRight");
  await up.next(false);
  expect([t.pointer(), B.undoStack.length, up.waiting.length]).toEqual([before, undo, 0]);
  await t.press("ArrowRight");                                      // nothing of the failed nudge is left over
  await up.next();
  expect((await t.design()).nodes.a.layout.left).toBe(11);
  t.S.connection.close();
});

test("arrow presses while a reorder in the flow is being saved move the node on, in the same edit", async () => {
  const flow = ast("one", { c: { id: "c", type: "text", parentId: "root", orderKey: "a2", text: "three" } });
  const f = await editing({ ast: flow }), held = heldUploads(f), rev = f.pointer().rev;
  await f.pick("a");
  await f.press("ArrowDown");
  await until(() => held.waiting.length, "the upload");
  await f.press("ArrowDown");
  await held.next(); await held.next();
  const { nodes } = await f.design();
  expect(["a", "b", "c"].sort((x, y) => (nodes[x].orderKey < nodes[y].orderKey ? -1 : 1))).toEqual(["b", "c", "a"]);
  expect(f.pointer().rev).toBe(rev + 1);
  f.S.connection.close();
});

test("an arrow press the end of the flow blocks doesn't cancel the one back, while both are being saved", async () => {
  const flow = ast("one", { c: { id: "c", type: "text", parentId: "root", orderKey: "a2", text: "three" } });
  const t = await editing({ ast: flow }), B = t.S.eds.board, up = heldUploads(t), before = t.pointer(), undo = B.undoStack.length;
  const order = async () => { const { nodes } = await t.design(); return ["a", "b", "c"].sort((x, y) => (nodes[x].orderKey < nodes[y].orderKey ? -1 : 1)); };
  await t.pick("b");
  await t.press("ArrowDown");                                       // a, c, b: at the end
  await until(() => up.waiting.length, "the upload");
  await t.press("ArrowDown");                                       // blocked
  await t.press("ArrowUp");                                         // a, b, c
  await t.press("ArrowUp");                                         // b, a, c
  await up.next(); await up.next();
  expect(await order()).toEqual(["b", "a", "c"]);
  expect([t.pointer().rev, B.undoStack.length, up.waiting.length]).toEqual([before.rev + 1, undo + 1, 0]);
  B.undo(); await t.settle();
  expect(t.pointer().astSha256).toBe(before.astSha256);
  const now = t.pointer().rev;
  await t.press("ArrowDown");
  await until(() => up.waiting.length, "the upload");
  await t.press("ArrowUp");                                         // back where it was: nothing to save
  await up.next();
  expect([t.pointer().rev, t.pointer().astSha256, up.waiting.length]).toEqual([now, before.astSha256, 0]);
  t.S.connection.close();
});

test("copy, cut and paste of a node never reach the board's own clipboard", async () => {
  const t = await editing(), data = new Map();
  const clip = { setData: (k, v) => { data.set(k, v); }, getData: k => data.get(k) ?? "", get types() { return [...data.keys()]; }, files: [] };
  const fire = async type => { t.page.doc.fire(type, { clipboardData: clip, target: t.page.doc.body }); await t.settle(); };
  await t.pick("card");
  await fire("copy");
  expect([...data.keys()].sort()).toEqual(["application/x-plenary-ui-ast+json", "text/plain"]);
  await fire("paste");
  const cards = async () => Object.values((await t.design()).nodes).filter(n => n.name === "Card" && !n.isDeleted);
  expect((await cards())).toHaveLength(2);
  expect(new Set((await cards()).map(n => n.orderKey)).size).toBe(2);
  await t.pick("card");
  await fire("cut");
  expect((await cards())).toHaveLength(1);
  expect((await t.design()).nodes.card.isDeleted).toBe(true);
  expect(t.S.eds.board.doc.live()).toHaveLength(1);
  t.S.connection.close();
});

for (const what of ["a locked artboard", "a locked node", "a read-only board"]) test(what + " refuses every key and a paste", async () => {
  const t = await editing(), data = new Map();
  const clip = { setData: (k, v) => { data.set(k, v); }, getData: k => data.get(k) ?? "", get types() { return [...data.keys()]; }, files: [] };
  if (what === "a locked node") { all(t.page, "data-outline-lock", "card")[0].click(); await t.settle(); }
  await t.pick("card");
  t.page.doc.fire("copy", { clipboardData: clip, target: t.page.doc.body });
  if (what === "a locked artboard") t.S.act("board", ed => ed.toggleLock());
  if (what === "a read-only board") { t.S.canWriteStream = () => false; t.S.eds.board.readOnly = true; }
  await t.settle();
  const rev = t.pointer().rev, hash = t.pointer().astSha256;
  for (const [key, mods] of [["ArrowDown"], ["Backspace"], ["d", { metaKey: true }], ["g", { metaKey: true }], ["A", { shiftKey: true }], ["k", { metaKey: true, altKey: true }]]) await t.press(key, mods);
  t.page.doc.fire("cut", { clipboardData: clip, target: t.page.doc.body });
  // A locked node may sit next to new ones: only what would change it is refused.
  if (what !== "a locked node") t.page.doc.fire("paste", { clipboardData: clip, target: t.page.doc.body });
  await t.settle();
  expect([t.pointer().rev, t.pointer().astSha256]).toEqual([rev, hash]);
  expect(t.S.eds.board.doc.live()).toHaveLength(1);
  t.S.connection.close();
});

test("resizing the artboard resizes design and pointer with it; undo and redo take all three along", async () => {
  const t = await editing();
  const sizes = async () => { const e = t.S.eds.board.doc.get(t.id), p = t.pointer(), d = await t.design(); return [e.width, e.height, p.width, p.height, d.width, d.height]; };
  t.S.act("board", ed => ed.transact(tx => { tx.get(t.id).width = 500; }));
  await t.settle();
  expect(await sizes()).toEqual([500, 640, 500, 640, 500, 640]);
  t.S.act("board", ed => ed.undo());
  await t.settle();
  expect(await sizes()).toEqual([390, 640, 390, 640, 390, 640]);
  t.S.act("board", ed => ed.redo());
  await t.settle();
  expect(await sizes()).toEqual([500, 640, 500, 640, 500, 640]);
  t.S.connection.close();
});

test("a resize whose design can't be saved goes back, geometry and history; so does its undo", async () => {
  const t = await editing(), B = t.S.eds.board;
  const sizes = async () => { const e = B.doc.get(t.id), p = t.pointer(), d = await t.design(); return [e.width, p.width, d.width]; };
  const steps = () => [B.undoStack.length, B.redoStack.length], resize = width => t.S.act("board", ed => ed.transact(tx => { tx.get(t.id).width = width; }));
  const before = steps();
  t.refuse(true);
  resize(500);
  await t.settle();
  expect(await sizes()).toEqual([390, 390, 390]);
  expect(t.S.connection.element("board", t.id).width).toBe(390);
  expect(steps()).toEqual([before[0], 1]);                       // as if undone
  resize(500); resize(600);                                      // two at once: both go back
  await t.settle();
  expect(await sizes()).toEqual([390, 390, 390]);
  t.refuse(false);
  resize(500);
  await t.settle();
  expect(await sizes()).toEqual([500, 500, 500]);
  t.refuse(true);
  const then = steps();
  t.S.act("board", ed => ed.undo());
  await t.settle();
  t.refuse(false);
  // The old design's blob is known, but a resize is written anew: refused, so still 500 and still there to undo.
  expect(await sizes()).toEqual([500, 500, 500]);
  expect(steps()).toEqual(then);
  t.S.act("board", ed => ed.undo());
  await t.settle();
  expect(await sizes()).toEqual([390, 390, 390]);
  t.S.connection.close();
});

test("a locked artboard can't be duplicated, deleted or restacked from the keyboard", async () => {
  const t = await editing(), B = t.S.eds.board;
  for (const lock of ["element", "layer"]) {
    if (lock === "element") t.S.act("board", ed => ed.toggleLock());
    else { t.S.act("board", ed => ed.toggleLock()); t.S.act("board", ed => ed.updateLayer(ed.doc.layers[0].id, { locked: true }), { settings: true }); }
    await t.settle();
    B.select([t.id]);
    const was = JSON.stringify(t.S.connection.element("board", t.id));
    for (const [key, mods] of [["d", { metaKey: true }], ["Backspace"], ["Delete"], ["]", { metaKey: true }]]) await t.press(key, mods);
    expect(B.doc.live()).toHaveLength(1);
    expect(JSON.stringify(t.S.connection.element("board", t.id))).toBe(was);
  }
  t.S.connection.close();
});

test("nodes pasted into another artboard that uses the same ids go into the selected container", async () => {
  const t = await editing(), data = new Map();
  const clip = { setData: (k, v) => { data.set(k, v); }, getData: k => data.get(k) ?? "", get types() { return [...data.keys()]; }, files: [] };
  const fire = async type => { t.page.doc.fire(type, { clipboardData: clip, target: t.page.doc.body }); await t.settle(); };
  await t.pick("card");
  await fire("copy");
  const { id: other } = await createUiArtboard(t.S, { x: 2000 });
  await t.settle();
  const inCard = async id => { const p = artboardOf(t.S.eds.board.doc.get(id)); return Object.values((await decodeAst(p.astSha256, t.blobs.get(p.astSha256))).nodes).filter(n => n.parentId === "card" && n.name === "Card").length; };
  const row = all(t.page, "data-element-id", other)[0];
  row.fire("click", {});
  await t.settle();
  all(t.page, "data-element-id", other)[0].fire("keydown", { key: "ArrowRight" });
  await t.settle();
  const cards = all(t.page, "data-node-id", "card");
  cards[cards.length - 1].fire("click", {});
  await t.settle();
  if (!t.S.eds.board.sel.has(other)) { cards[0].fire("click", {}); await t.settle(); }
  expect([...t.S.eds.board.sel]).toEqual([other]);
  await fire("paste");
  expect([await inCard(other), await inCard(t.id)]).toEqual([1, 0]);
  t.S.connection.close();
});

test("an artboard whose creation or deletion is undone gets the poster it was waiting for", async () => {
  const t = await editing(), B = t.S.eds.board, names = ["Image", "DOMParser", "XMLSerializer", "OffscreenCanvas", "HTMLCanvasElement"], saved = names.map(n => globalThis[n]);
  try {
    const el = () => ({ content: { querySelectorAll: () => [] }, setAttribute() {}, append() {} });
    globalThis.DOMParser = class { parseFromString() { return { createElement: el }; } };
    globalThis.XMLSerializer = class { serializeToString() { return "<div></div>"; } };
    globalThis.HTMLCanvasElement = class {};
    globalThis.Image = class { set src(_) { queueMicrotask(() => this.onload()); } };
    globalThis.OffscreenCanvas = class { getContext() { return { drawImage() {} }; } async convertToBlob() { return new Blob([new Uint8Array([1, 2, 3])]); } };
    const { id } = await createUiArtboard(t.S, { x: 2000 });
    await t.settle();
    t.S.act("board", ed => ed.undo());
    t.step(100); await t.settle();
    expect(B.doc.get(id)).toBeFalsy();
    t.S.act("board", ed => ed.redo());
    expect(B.doc.get(id).fileId).toBeFalsy();
    for (let i = 0; i < 10 && !B.doc.get(id).fileId; i++) { t.step(20); await t.settle(); }
    expect(B.doc.get(id).fileId).toMatch(/^[0-9a-f]{40}$/);
  } finally { names.forEach((n, i) => { if (saved[i] === undefined) delete globalThis[n]; else globalThis[n] = saved[i]; }); }
  t.S.connection.close();
});

test("Shift+U makes a Mobile starter; the Frame bar makes any size, blank or not", async () => {
  const t = await app(), settle = async () => { for (let i = 0; i < 12; i++) { t.step(2); await breathe(2); } };
  const boards = () => t.S.eds.board.doc.live().map(e => artboardOf(e)).filter(Boolean);
  t.page.doc.fire("keydown", { key: "U", shiftKey: true, target: t.page.doc.body });
  await settle();
  expect(boards().map(p => [p.width, p.height])).toEqual([[390, 844]]);
  t.S.setTool("frame");
  await settle();
  all(t.page, "data-artboard-content", "blank")[0].click();
  await settle();
  const bar = all(t.page, "data-frame-presets")[0];
  bar.all().find(e => e.attrs?.["data-ui-artboard-preset"] === "card").click();
  await settle();
  const made = boards().find(p => p.width === 420);
  expect(made.height).toBe(620);
  expect(Object.keys((await decodeAst(made.astSha256, t.blobs.get(made.astSha256))).nodes)).toHaveLength(1);
  t.S.connection.close();
});
