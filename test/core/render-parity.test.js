import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { Doc } from "../../packages/core/doc.js";
import { clone, makeElement } from "../../packages/core/model.js";
import { frameClip, paintElement, paintScene } from "../../packages/core/render.js";
import { ancestorFrames, clippingAncestors, clipResolver } from "../../packages/core/frame-tree.js";
import { inkBoard, THEMES } from "./fixtures/ink-board.js";

const STAMP = { version: 1, versionNonce: 1, updated: 1, seed: 1 };
const VIEW = { x: 0, y: 0, scale: 1 }, CLIP = { w: 1280, h: 800 };
const P = (x, y) => [x, y];
const shape = (id, x, y, fields = {}) => makeElement("rectangle", { ...STAMP, id, x, y, width: 100, height: 60, ...fields });
const arrow = (id, from, to, fields = {}) => makeElement("arrow", {
  ...STAMP, id, width: 10, height: 10, points: [[0, 0], [10, 10]], endArrowhead: "arrow",
  startBinding: { elementId: from, focus: 0, gap: 6 }, endBinding: { elementId: to, focus: 0, gap: 6 }, ...fields,
});
const edit = (doc, id, patch) => {
  const el = Object.assign(clone(doc.get(id)), patch);
  el.version++;
  doc.apply({ elements: [el] });
};
/** The same document with new element objects, so that no cache keyed on them can answer. */
const uncached = doc => new Doc({ elements: clone([...doc.byId.values()]) });
const expectUncachedParity = (doc, view = VIEW, opts = { clip: CLIP }) => expect(paintScene(doc, view, THEMES.light, opts)).toEqual(paintScene(uncached(doc), view, THEMES.light, opts));

describe("text ink", () => {
  const { elements, texts } = inkBoard();
  const expected = JSON.parse(readFileSync(new URL("./fixtures/text-ink-3f726f3.json", import.meta.url), "utf8")).inks;
  for (const theme of /** @type {const} */ (["light", "dark"])) {
    test(`over dark, translucent, clipped and overlapping surfaces is what it was before, ${theme}`, () => {
      const items = paintScene(new Doc({ elements }), VIEW, THEMES[theme]);
      const colors = new Map(items.filter(it => it.t === "text").map(it => [it.id, it.color]));
      expect(Object.fromEntries(Object.entries(texts).map(([scene, ids]) => [scene, ids.map(id => colors.get(id)).join(" ")]))).toEqual(expected[theme]);
    });
  }
});

describe("nested clips", () => {
  const frame = (id, frameId, x, size, clipsContent = true) => makeElement("frame", { ...STAMP, id, frameId, x, y: 0, width: size, height: size, customData: { frame: { clipsContent } } });
  const board = () => new Doc({ elements: [
    frame("outer", null, 0, 600), frame("open", "outer", 20, 500, false), frame("inner", "open", 40, 400),
    shape("a", 50, 50, { frameId: "inner" }), shape("b", 60, 90, { frameId: "inner" }), shape("host", 70, 150, { frameId: "inner" }),
    makeElement("text", { ...STAMP, id: "label", containerId: "host", text: "Hi", width: 20, height: 20, frameId: "outer" }), shape("free", 700, 0),
  ] });
  const clipIds = (items, id) => items.find(it => it.id === id).frameClips?.map(c => c.id);

  test("run outermost first, labels follow their host, and each frame is projected once per paint", () => {
    const stats = {}, items = paintScene(board(), VIEW, THEMES.light, { clip: CLIP, stats });
    for (const id of ["a", "b", "host", "label"]) expect(clipIds(items, id)).toEqual(["outer", "inner"]);
    expect(clipIds(items, "free")).toBeUndefined();
    expect(stats.frameClips).toBe(2);
  });

  test("match clips worked out element by element through viewport and frame edits", () => {
    const doc = board();
    const check = view => {
      const project = (x, y) => [(x + view.x) * view.scale, (y + view.y) * view.scale];
      for (const it of paintScene(doc, view, THEMES.light, { clip: CLIP })) {
        const el = doc.get(it.id);
        if (el) expect(it.frameClips ?? []).toEqual(clippingAncestors(doc, el).map(f => frameClip(f, project)));
      }
      expectUncachedParity(doc, view);
    };
    for (const view of [VIEW, { x: -30, y: 12, scale: 1.5 }, { x: 40, y: 0, scale: 0.5 }]) check(view);
    edit(doc, "inner", { x: 30, width: 300, angle: 0.4 });
    check(VIEW);
    edit(doc, "open", { customData: { frame: { clipsContent: true } } });
    check(VIEW);
    edit(doc, "b", { frameId: "outer" });
    check({ x: -5, y: 5, scale: 1.1 });
  });

  test("elements in no frame share one frozen list; hosts are looked up first, and cycles end", () => {
    const doc = new Doc({ elements: [shape("x", 0, 0), shape("y", 0, 0), frame("f", null, 0, 50),
      shape("host", 0, 0, { frameId: "f" }), makeElement("text", { ...STAMP, id: "label", containerId: "host", text: "Hi" }), frame("c1", "c2", 0, 50), frame("c2", "c1", 0, 50), shape("in", 0, 0, { frameId: "c1" })] });
    expect(ancestorFrames(doc, doc.get("x"))).toBe(ancestorFrames(doc, doc.get("y")));
    expect(Object.isFrozen(clippingAncestors(doc, doc.get("x")))).toBe(true);
    expect(ancestorFrames(doc, doc.get("label")).map(f => f.id)).toEqual(["f"]);
    const clipsOf = clipResolver(doc, f => f.id);
    for (const el of doc.visible()) expect(clipsOf(el)).toEqual(clippingAncestors(doc, el).map(f => f.id));
  });
});

describe("bound arrows", () => {
  const paintsLikeNew = (doc, ids) => {
    for (const id of ids) {
      const warm = [], cold = [], fresh = uncached(doc);
      paintElement(doc, doc.get(id), P, VIEW, THEMES.light, warm);
      paintElement(fresh, fresh.get(id), P, VIEW, THEMES.light, cold);
      expect(warm).toEqual(cold);
      expect(warm).toEqual(paintScene(doc, VIEW, THEMES.light).filter(it => it.id === id || it.id.startsWith(id + ":")));
    }
  };
  const board = () => new Doc({ elements: [shape("a", 0, 0), shape("b", 500, 300), shape("wall", 250, 600, { height: 500 }), arrow("straight", "a", "b"), arrow("elbow", "a", "b", { elbowed: true })] });

  test("a warm paint reuses every route, and any change to what a route depends on redoes it", () => {
    const doc = board();
    const misses = () => { const stats = {}; paintScene(doc, VIEW, THEMES.light, { clip: CLIP, stats }); return stats.cacheMisses ?? 0; };
    expect(misses()).toBeGreaterThan(0);
    expect(misses()).toBe(0);
    for (const [id, patch] of /** @type {[string, any][]} */ ([
      ["b", { x: 420 }], ["b", { width: 160, angle: 0.3 }], ["straight", { endBinding: { elementId: "a", focus: 0, gap: 12 } }],
      ["straight", { roundness: { type: 2 } }], ["wall", { y: 0 }], ["b", { isDeleted: true }],
    ])) {
      edit(doc, id, patch);
      expectUncachedParity(doc);
      expect(misses()).toBe(0);
    }
  });

  test("an elbow with two free ends is routed anew around what moves into its way", () => {
    const free = { ...arrow("free", "a", "b", { elbowed: true, x: 50, y: 400, points: [[0, 0], [600, 0]] }), startBinding: null, endBinding: null };
    const doc = new Doc({ elements: [shape("wall", 300, 1200, { height: 300 }), free] });
    const route = () => JSON.stringify(paintScene(doc, VIEW, THEMES.light, { clip: CLIP }).filter(it => it.id === "free"));
    const straight = route();
    edit(doc, "wall", { y: 250 });
    expect(route()).not.toBe(straight);
    expectUncachedParity(doc);
    paintsLikeNew(doc, ["free"]);
    edit(doc, "wall", { y: 1200 });
    expect(route()).toBe(straight);
  });

  test("a shape changed in place moves its arrows, and a direct paintElement gives what the scene gives", () => {
    const doc = board();
    paintScene(doc, VIEW, THEMES.light);
    doc.get("b").x += 60;
    paintsLikeNew(doc, ["straight", "elbow"]);
  });

  test("two documents that share an arrow don't share its route", () => {
    const shared = arrow("r", "a", "b");
    const one = new Doc({ elements: [shape("a", 0, 0), shape("b", 500, 0), shared] }), two = new Doc({ elements: [shape("a", 0, 0), shape("b", 0, 500), shared] });
    for (const doc of [one, two, one]) expectUncachedParity(doc);
  });

  test("animation still plays on bound arrows", () => {
    const doc = board();
    edit(doc, "straight", { customData: { animate: { order: 1, duration: 1000 } } });
    for (const time of [0, 200, 5000]) expectUncachedParity(doc, VIEW, { time });
  });

  test("warm paints leave out arrows that are off screen", () => {
    const elements = [];
    for (let i = 0; i < 2000; i += 2) {
      const x = (i % 50) * 200, y = Math.floor(i / 50) * 200;
      elements.push(shape(`s${i}`, x, y), shape(`s${i + 1}`, x + 180, y + 90), arrow(`r${i}`, `s${i}`, `s${i + 1}`));
    }
    const doc = new Doc({ elements });
    paintScene(doc, VIEW, THEMES.light, { clip: CLIP });
    const stats = {}, items = paintScene(doc, { x: -400, y: -400, scale: 1 }, THEMES.light, { clip: CLIP, stats });
    expect(stats.visited).toBeLessThan(150);                       // 1,000 arrows alone, when each was always visited
    expect(items.some(it => it.id.startsWith("r"))).toBe(true);
    expectUncachedParity(doc, { x: -400, y: -400, scale: 1 });
  });
});
