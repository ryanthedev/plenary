// Posters: rendering where the browser can, one upload per design, never over newer work, never a step in the history.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createPosterRefresher, posterScale, renderArtboardPoster } from "../../web/adapters/dom/artboard-poster.js";
import { createAstStore } from "../../web/adapters/dom/artboard-store.js";
import { createAstWriter, createUiArtboard, defaultStarterAst, updateNodeProps } from "../../web/adapters/dom/artboard-edit.js";
import { MAX_CANVAS_PIXELS } from "../../web/adapters/dom/paint.js";
import { artboardOf } from "../../packages/core/artboard.js";
import { localRoom } from "../../web/adapters/transport/local.js";
import { browserClock } from "../../web/adapters/clock/browser.js";
import { createSession } from "../../web/core/session.js";

const starter = defaultStarterAst({ title: "Screen", width: 390, height: 560 });
const until = async (ok, what) => {
  for (let i = 0; i < 1500; i++) { if (ok()) return; await Bun.sleep(2); }
  throw new Error("Timed out waiting for " + what);
};

describe("rendering", () => {
  const saved = new Map();
  const fake = (name, value) => { if (!saved.has(name)) saved.set(name, globalThis[name]); globalThis[name] = value; };
  afterAll(() => { for (const [name, value] of saved) if (value === undefined) delete globalThis[name]; else globalThis[name] = value; });
  let canvas, sources, readBack, draws;
  beforeEach(() => {
    sources = []; draws = true; readBack = async () => new Blob([new Uint8Array([137, 80, 78, 71])]);
    const el = () => ({ attrs: {}, children: [], content: { querySelectorAll: () => [] }, setAttribute(k, v) { this.attrs[k] = v; }, append(...c) { this.children.push(...c); } });
    fake("DOMParser", class { parseFromString() { return { createElement: el }; } });
    fake("XMLSerializer", class { serializeToString(body) { return `<div style="x">${body.children[0].textContent}</div>`; } });
    fake("HTMLCanvasElement", class {});
    fake("Image", class { set src(url) { sources.push(url); queueMicrotask(() => (draws ? this.onload() : this.onerror())); } });
    fake("OffscreenCanvas", class {
      constructor(w, h) { canvas = this; this.width = w; this.height = h; }
      getContext() { return { drawImage: (_, x, y, w, h) => { this.drawn = [x, y, w, h]; } }; }
      convertToBlob(opts) { this.type = opts.type; return readBack(); }
    });
  });

  test("a PNG at twice the size, from an SVG that asks for nothing outside itself", async () => {
    const png = await renderArtboardPoster(starter, { brand: { ink: "#123456" } });
    expect(png).toBeInstanceOf(Uint8Array);
    expect([...png]).toEqual([137, 80, 78, 71]);
    expect([canvas.width, canvas.height, canvas.drawn, canvas.type]).toEqual([780, 1120, [0, 0, 780, 1120], "image/png"]);
    const svg = decodeURIComponent(sources[0].slice(sources[0].indexOf(",") + 1));
    expect(sources[0]).toStartWith("data:image/svg+xml");
    expect(svg).toContain("<foreignObject");
    expect(svg).toContain("--brand-ink");
    expect(svg).not.toMatch(/(?:src|href)=|url\(/);
  });
  test("size, scale and the canvas limits", async () => {
    await renderArtboardPoster(starter, {}, { width: 100, height: 50, scale: 3 });
    expect([canvas.width, canvas.height]).toEqual([300, 150]);
    expect(posterScale(390, 844)).toBe(2);
    for (const [w, h] of [[8000, 300], [300, 8000], [7000, 7000]]) {
      const by = posterScale(w, h);
      expect(Math.max(w * by, h * by)).toBeLessThanOrEqual(8192.001);
      expect(w * by * h * by).toBeLessThanOrEqual(MAX_CANVAS_PIXELS + 1);
    }
  });
  test("no Canvas2D, no Image or a tainted canvas is null; a design that can't be drawn throws", async () => {
    readBack = async () => { throw Object.assign(new Error("tainted"), { name: "SecurityError" }); };
    expect(await renderArtboardPoster(starter, {})).toBeNull();
    readBack = async () => { throw new Error("encoder broke"); };
    await expect(renderArtboardPoster(starter, {})).rejects.toThrow("encoder broke");
    draws = false;
    await expect(renderArtboardPoster(starter, {})).rejects.toThrow("could not draw");
    OffscreenCanvas.prototype.getContext = () => null;
    expect(await renderArtboardPoster(starter, {})).toBeNull();
    globalThis.Image = undefined;
    expect(await renderArtboardPoster(starter, {})).toBeNull();
  });
});

const breathe = async () => { for (let i = 0; i < 8; i++) { await Bun.sleep(1); await crypto.subtle.digest("SHA-1", new Uint8Array(1)); } };
/** Someone editing, someone watching, and a renderer the test holds. */
async function setup({ other = "viewer" } = {}) {
  const room = localRoom({ users: { ada: { user: "ada", role: "owner" }, vi: { user: "vi", role: other } } });
  const join = token => createSession({ join: room.join, token, client: token, board: "b1", clock: browserClock() });
  const ada = join("ada"), vi = join("vi"), blobs = new Map(), uploads = [];
  const ctl = { upload: true };
  ada.uploadBlob = async (key, bytes, type) => { uploads.push([key, type]); if (ctl.upload) blobs.set(key, bytes); return ctl.upload; };
  ada.fetchAstBytes = async key => blobs.get(key);
  room.settle();
  // A clock that only moves when told.
  const timers = new Map(); let now = 0, next = 1;
  const clock = { set: (fn, ms) => (timers.set(next, { fn, at: now + ms }), next++), clear: id => { timers.delete(id); } };
  const advance = ms => { now += ms; for (const [id, t] of [...timers]) if (t.at <= now) { timers.delete(id); t.fn(); } };
  const renders = [], errors = [];
  const render = (doc, tokens) => new Promise((resolve, reject) => {
    renders.push({ doc, tokens, done: (bytes = new TextEncoder().encode("png " + renders.length + JSON.stringify(doc.nodes))) => resolve(bytes), fail: reject });
  });
  const store = createAstStore(ada);
  const posters = createPosterRefresher(ada, { store, clock, render, onError: e => errors.push(e.message) });
  const { id } = await createUiArtboard(ada, { ast: starter, store, onCommit: x => posters.schedule(x) });
  const settle = async () => { for (let i = 0; i < 12; i++) { room.settle(); await Bun.sleep(1); await crypto.subtle.digest("SHA-256", new Uint8Array(1)); } };
  await settle();
  const write = createAstWriter(ada, () => {}, { store, onCommit: x => posters.schedule(x) });
  const el = (s = ada) => s.eds.board.doc.get(id);
  const edit = async text => { const hash = artboardOf(el()).astSha256; await write({ id, base: store.get(hash), hash, nodeId: "heading" }, (d, p) => updateNodeProps(d, "heading", { text }, p)); await settle(); };
  const first = async () => { advance(1200); await until(() => renders.length === 1, "first render"); renders[0].done(); await until(() => el().fileId, "first poster"); await settle(); return el().fileId; };
  return { ada, vi, room, id, el, edit, settle, advance, renders, errors, uploads, blobs, posters, store, ctl, first, timers };
}

describe("refreshing", () => {
  test("creation and a burst of edits make one poster each: SHA-1, uploaded, seen by others, no history", async () => {
    const t = await setup(), undo = () => t.ada.eds.board.undoStack.length;
    t.advance(1199);
    await t.settle();
    expect(t.renders.length).toBe(0);
    const steps = undo(), fileId = await t.first();
    expect(undo()).toBe(steps);
    expect(fileId).toBe(createHash("sha1").update(t.blobs.get(fileId)).digest("hex"));
    expect(t.uploads.filter(([, type]) => type === "image/png")).toEqual([[fileId, "image/png"]]);
    expect(t.ada.eds.board.doc.files[fileId].dataURL).toStartWith("data:image/png;base64,");
    expect(t.el(t.vi).fileId).toBe(fileId);
    for (const text of ["a", "b", "c"]) { await t.edit(text); t.advance(600); }
    await t.settle();
    expect(t.renders.length).toBe(1);
    t.advance(1200);
    await until(() => t.renders.length === 2, "second render");
    expect(t.renders[1].doc.nodes.heading.text).toBe("c");
    expect(t.el().fileId).toBe(fileId);                       // the previous one stays until this is ready
    t.renders[1].done();
    await until(() => t.el().fileId !== fileId, "second poster");
    expect(undo()).toBe(steps + 3);
    // Undo and redo are edits too.
    await t.ada.eds.board.undo();
    await t.settle();
    t.advance(1200);
    await until(() => t.renders.length === 3, "poster of the undo");
    expect(t.renders[2].doc.nodes.heading.text).toBe("b");
    t.renders[2].done();
    await until(() => t.ada.eds.board.doc.files[t.el().fileId] && t.timers.size === 0, "its poster");
    expect(t.ada.eds.board.redoStack.length).toBe(1);
  });

  const late = {
    "a newer edit": t => t.edit("newer"),
    "someone else's edit": async t => {
      const el = t.el(), next = { ...structuredClone(el), version: el.version + 1 };
      next.customData.artboard = { ...next.customData.artboard, astSha256: "f".repeat(64), rev: next.customData.artboard.rev + 1 };
      t.ada.eds.board.doc.apply({ elements: [next] });
    },
    "deletion": t => { t.ada.act("board", ed => ed.deleteIds([t.id])); },
    "a lock": t => { t.ada.act("board", ed => { ed.select([t.id]); ed.toggleLock(); }); },
    "lost permission": t => { t.ada.canWriteStream = () => false; },
    "new tokens": t => { t.ada.act("board", ed => ed.setAppState({ tokens: { brand: "#f00" } }), { settings: true }); },
    "closing": t => t.posters.destroy(),
  };
  for (const [what, happen] of Object.entries(late)) test("a poster that arrives after " + what + " is dropped", async () => {
    const t = await setup(), before = await t.first(), uploaded = t.uploads.filter(u => u[1] === "image/png").length;
    const result = t.posters.refresh(t.id);
    await until(() => t.renders.length === 2, "render");
    await happen(t);
    t.renders[1].done(new Uint8Array([1, 2, 3]));
    expect(await result).toBe("stale");
    expect(t.uploads.filter(u => u[1] === "image/png").length).toBe(uploaded);
    const el = t.ada.eds.board.doc.get(t.id);
    if (el && !el.isDeleted) expect(el.fileId).toBe(before);
  });

  test("a failed render or upload keeps the previous poster and is reported; no canvas is not an error", async () => {
    const t = await setup(), before = await t.first();
    await t.edit("x");
    t.advance(1200);
    await until(() => t.renders.length === 2, "render");
    t.renders[1].fail(new Error("no memory"));
    await until(() => t.errors.length === 1, "report");
    t.ctl.upload = false;
    const refused = t.posters.refresh(t.id);
    await until(() => t.renders.length === 3, "render");
    t.renders[2].done();
    await expect(refused).rejects.toThrow("uploaded");
    t.ctl.upload = true;
    const skipped = t.posters.refresh(t.id);
    await until(() => t.renders.length === 4, "render");
    t.renders[3].done(null);
    expect(await skipped).toBe("unavailable");
    expect(t.errors).toEqual(["no memory"]);
    expect(t.el().fileId).toBe(before);
  });

  test("it waits for a drag to end, and the same picture again changes nothing", async () => {
    const t = await setup(), before = await t.first(), bytes = t.blobs.get(before);
    const again = t.posters.refresh(t.id);
    await until(() => t.renders.length === 2, "render");
    const version = t.el().version;
    t.renders[1].done(bytes);
    expect(await again).toBe("unchanged");
    expect(t.el().version).toBe(version);
    const third = t.posters.refresh(t.id);
    await until(() => t.renders.length === 3, "render");
    t.ada.eds.board.g = { kind: "move" };
    t.renders[2].done(new Uint8Array([9]));
    await t.settle();
    expect(t.el().fileId).toBe(before);
    t.ada.eds.board.g = null;
    t.advance(250);
    expect(await third).toBe("updated");
    expect(t.el().fileId).not.toBe(before);
  });

  test("an edit someone makes at the same time wins over the poster, on both sides", async () => {
    for (let i = 0; i < 6; i++) {
      const t = await setup({ other: "editor" });
      t.advance(1200);
      await until(() => t.renders.length === 1, "render");
      t.vi.act("board", ed => ed.transact(tx => { tx.get(t.id).x = 999; }));       // not delivered yet
      t.renders[0].done();
      await until(() => t.ada.eds.board.doc.files[t.el().fileId], "poster");
      await t.settle();
      for (const s of [t.ada, t.vi]) expect(t.el(s).x).toBe(999);
    }
  });

  test("it waits for our own edits to settle, and one that lost to a move is made again", async () => {
    const t = await setup({ other: "editor" });
    t.advance(1200);
    await until(() => t.renders.length === 1, "render");
    t.ada.act("board", ed => ed.transact(tx => { tx.get(t.id).x = 5; }));          // on its way
    t.renders[0].done();
    await breathe();
    expect(t.el().fileId).toBeFalsy();
    await t.settle();
    t.vi.act("board", ed => ed.transact(tx => { tx.get(t.id).x = 999; }));          // at the same time as the poster
    t.advance(250);
    await until(() => t.el().fileId, "poster");
    await t.settle();
    expect([t.el().x, Boolean(t.el().fileId)]).toEqual([999, false]);
    t.advance(1200);
    await until(() => t.renders.length === 2, "another render");
    t.renders[1].done();
    await until(() => t.el().fileId, "its poster");
    await t.settle();
    for (const s of [t.ada, t.vi]) expect([t.el(s).x, Boolean(t.el(s).fileId)]).toEqual([999, true]);
  });
});
