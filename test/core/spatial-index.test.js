import { describe, test, expect } from "bun:test";
import { Doc } from "../../packages/core/doc.js";
import { clone, makeElement } from "../../packages/core/model.js";
import { SpatialIndex, spatialIndex } from "../../packages/core/spatial.js";
import { bindingAt, drawnPoints, hits, hitTest, labelBox } from "../../packages/core/geometry.js";
import { largestLabelBox, labelSurelyFits } from "../../packages/core/text.js";

const STAMP = { version: 1, versionNonce: 1, updated: 1, seed: 1 };
const shape = (id, x, y, fields = {}) => makeElement("rectangle", { ...STAMP, id, x, y, width: 100, height: 60, ...fields });
const label = (id, containerId, text, fields = {}) => makeElement("text", { ...STAMP, id, containerId, text, fontSize: 16, width: 40, height: 20, ...fields });
const arrow = (id, from, to, fields = {}) => makeElement("arrow", {
  ...STAMP, id, width: 10, height: 10, points: [[0, 0], [10, 10]], endArrowhead: "arrow",
  startBinding: from ? { elementId: from, focus: 0, gap: 6 } : null, endBinding: to ? { elementId: to, focus: 0, gap: 6 } : null, ...fields,
});
const edit = (doc, id, patch) => {
  const el = Object.assign(clone(doc.get(id)), patch);
  el.version++;
  doc.apply({ elements: [el] });
};
const idsAt = (index, x0, y0, x1, y1) => index.queryRect(x0, y0, x1, y1).map(e => e.id);
const sortedEntries = map => [...map].map(([id, list]) => [id, [...list].sort((a, b) => a - b)]).sort(([a], [b]) => (a < b ? -1 : 1));

/** The same board as a new document: no route, obstacle or index that `doc` has cached can answer for it. */
const rebuilt = doc => new Doc(structuredClone(doc.toScene()));

/** A patched index must answer everything one built for a new document would. */
function expectFresh(doc) {
  const patched = spatialIndex(doc), fresh = new SpatialIndex(rebuilt(doc));
  expect([...patched.elCells]).toEqual([...fresh.elCells]);
  expect([...patched.always].sort((a, b) => a - b)).toEqual(fresh.always);
  expect(sortedEntries(patched.boundArrows)).toEqual(sortedEntries(fresh.boundArrows));
  for (let x = -1500; x < 3000; x += 450) for (let y = -1500; y < 3000; y += 450) {
    expect(idsAt(patched, x, y, x + 300, y + 300)).toEqual(idsAt(fresh, x, y, x + 300, y + 300));
  }
}

describe("bound arrows in the grid", () => {
  test("an arrow is found anywhere along its route, and nowhere else", () => {
    const doc = new Doc({ elements: [shape("a", 0, 0), shape("b", 2400, 0), arrow("ab", "a", "b")] });
    const index = spatialIndex(doc);
    expect(index.always).toEqual([]);
    expect(idsAt(index, 1100, 0, 1300, 60)).toEqual(["ab"]);          // both ends are off this screen
    expect(idsAt(index, 1100, 3000, 1300, 3060)).toEqual([]);
    expect(idsAt(index, 0, 0, 100, 60)).toEqual(["a", "ab"]);          // in paint order
  });

  test("boundArrows lists each arrow under both ends, and follows rebinding, unbinding and deletion", () => {
    const doc = new Doc({ elements: [shape("a", 0, 0), shape("b", 600, 0), shape("c", 0, 900), arrow("ab", "a", "b"), arrow("aa", "a", "a")] });
    const at = id => doc.visible().findIndex(e => e.id === id);
    const index = spatialIndex(doc);
    expect(index.boundArrows.get("a")).toEqual([at("ab"), at("aa")]);
    expect(index.boundArrows.get("b")).toEqual([at("ab")]);

    edit(doc, "ab", { endBinding: { elementId: "c", focus: 0, gap: 6 } });
    expect(spatialIndex(doc)).toBe(index);                              // patched, not rebuilt
    expect(index.boundArrows.has("b")).toBe(false);
    expect(index.boundArrows.get("c")).toEqual([at("ab")]);
    expect(idsAt(index, 0, 400, 100, 500)).toContain("ab");
    expectFresh(doc);

    edit(doc, "ab", { startBinding: null, endBinding: null });
    expect(spatialIndex(doc).boundArrows.has("c")).toBe(false);
    expectFresh(doc);

    edit(doc, "aa", { isDeleted: true });
    expect(spatialIndex(doc).boundArrows.size).toBe(0);
    expectFresh(doc);
  });

  test("moving an end moves the arrow; deleting it falls back to the stored points", () => {
    const doc = new Doc({ elements: [shape("a", 0, 0), shape("b", 600, 0), arrow("ab", "a", "b")] });
    spatialIndex(doc);
    edit(doc, "b", { x: 0, y: 2400 });
    expect(idsAt(spatialIndex(doc), 0, 1200, 100, 1300)).toEqual(["ab"]);
    expect(idsAt(spatialIndex(doc), 500, 0, 560, 60)).toEqual([]);
    expectFresh(doc);
    edit(doc, "b", { isDeleted: true });
    expectFresh(doc);
  });

  test("an elbow is found again after a shape moves into its way", () => {
    const doc = new Doc({ elements: [shape("a", 0, 0), shape("b", 1400, 0), shape("wall", 600, 2000, { width: 120, height: 1400 }), arrow("ab", "a", "b", { elbowed: true })] });
    spatialIndex(doc);
    const before = drawnPoints(doc, doc.get("ab"));
    edit(doc, "wall", { y: -700 });
    const route = drawnPoints(doc, doc.get("ab"));
    expect(route).not.toEqual(before);
    for (const [x, y] of route) expect(idsAt(spatialIndex(doc), x, y, x, y)).toContain("ab");
    expectFresh(doc);
  });

  test("several edits replayed at once leave no trace of the steps between them", () => {
    const wall = { width: 120, height: 1400 };
    const doc = new Doc({ elements: [shape("a", 0, 0), shape("b", 1400, 0), shape("wall", 600, 2000, wall), arrow("bound", "a", "b", { elbowed: true }),
      arrow("free", null, null, { elbowed: true, x: 0, y: 200, points: [[0, 0], [1400, 0]] })] });
    spatialIndex(doc);
    edit(doc, "wall", { y: -700 });
    edit(doc, "bound", { strokeWidth: 4 });
    edit(doc, "b", { x: 1500 });
    edit(doc, "wall", { y: 2000 });
    const live = doc.visible().map(e => e.version);
    spatialIndex(doc);
    expect(doc.visible().map(e => e.version)).toEqual(live);
    expect(doc.visible().every(e => e === doc.get(e.id))).toBe(true);
    const fresh = rebuilt(doc);
    for (const id of ["bound", "free"]) expect(drawnPoints(doc, doc.get(id))).toEqual(drawnPoints(fresh, fresh.get(id)));
    expectFresh(doc);
  });

  test("an element that becomes a line, or stops being one, is looked for in the right place", () => {
    const doc = new Doc({ elements: [shape("a", 0, 0), arrow("ab", "a", null), shape("top", 0, 0)] });
    const index = spatialIndex(doc), below = () => index.querySurfacesBelow("top", 0, 0, 50, 50)?.map(e => e.id);
    expect(below()).toEqual(["a"]);
    edit(doc, "ab", { type: "rectangle", width: 50, height: 50 });
    expect(spatialIndex(doc)).toBe(index);
    expect(below()).toEqual(["a", "ab"]);
    expectFresh(doc);
    edit(doc, "ab", { type: "arrow" });
    spatialIndex(doc);
    expect(below()).toEqual(["a"]);
    expectFresh(doc);
  });

  test("lines with huge or broken coordinates are always visited, until they are mended", () => {
    const doc = new Doc({ elements: [shape("a", 0, 0), shape("far", 9e6, 9e6), arrow("huge", "a", "far"), arrow("nan", "a", null, { points: [[0, 0], [NaN, 5]] }), shape("inf", Infinity, 0)] });
    const index = spatialIndex(doc);
    for (const id of ["huge", "nan", "inf"]) expect(idsAt(index, 5000, 5000, 5100, 5100)).toContain(id);
    edit(doc, "far", { x: 300, y: 0 });
    expect(idsAt(spatialIndex(doc), 5000, 5000, 5100, 5100)).not.toContain("huge");
    expectFresh(doc);
  });

  test("patched indexes equal fresh ones over a long run of random edits", () => {
    let seed = 11;
    const rnd = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const ids = Array.from({ length: 24 }, (_, i) => `s${i}`), pick = () => ids[rnd(ids.length)];
    const elements = ids.map(id => shape(id, rnd(2400) - 600, rnd(2400) - 600));
    ids.slice(0, 8).forEach((id, i) => elements.push(label(`l${i}`, id, "word ".repeat(rnd(12)))));
    for (let i = 0; i < 14; i++) elements.push(arrow(`r${i}`, pick(), pick(), { elbowed: i % 3 === 0 }));
    const doc = new Doc({ elements });
    spatialIndex(doc);
    for (let step = 0; step < 60; step++) {
      const kind = rnd(5);
      if (kind < 2) edit(doc, pick(), { x: rnd(2400) - 600, y: rnd(2400) - 600 });
      else if (kind === 2) edit(doc, `r${rnd(14)}`, { endBinding: rnd(4) ? { elementId: pick(), focus: 0, gap: 6 } : null, elbowed: !rnd(3) });
      else if (kind === 3) edit(doc, `l${rnd(8)}`, { text: "word ".repeat(rnd(30)) });
      else edit(doc, pick(), { width: 20 + rnd(500), angle: rnd(3) ? 0 : 0.7 });
      if (step % 4 === 3) expectFresh(doc);
    }
  });
});

describe("labels", () => {
  test("a label that overflows its shape is found where it is drawn", () => {
    const text = "a long label that wraps into many more lines than the shape has room for ".repeat(6);
    for (const fields of [{}, { angle: Math.PI / 2 }, { width: -100, x: 100 }]) {
      const doc = new Doc({ elements: [shape("a", 0, 0, fields), label("l", "a", text)] });
      const box = labelBox(doc, doc.get("l"), doc.get("a"));
      expect(box.height).toBeGreaterThan(600);
      const end = fields.angle ? [50 - box.height / 2 + 5, 30] : [50, box.y + 5];
      expect(idsAt(spatialIndex(doc), end[0], end[1], end[0] + 1, end[1] + 1)).toContain("l");
    }
  });

  test("labels skip measuring only when they certainly fit", () => {
    const host = shape("a", 0, 0);
    expect(labelSurelyFits(label("l", "a", "Hello"), host)).toBe(true);
    expect(labelSurelyFits(label("l", "a", "Hello you"), host)).toBe(false);            // 9 × 16 × 0.95 > 84
    for (const [why, l, h] of [
      ["wraps by itself", label("l", "a", "a\nb"), host],
      ["wide glyphs", label("l", "a", "漢字"), host],
      ["tall lines", label("l", "a", "Hi", { lineHeight: 4 }), host],
      ["letter spacing", label("l", "a", "Hi", { customData: { textStyle: { letterSpacing: 40 } } }), host],
      ["rotated host", label("l", "a", "Hi"), shape("a", 0, 0, { angle: 0.3 })],
      ["flat host", label("l", "a", "Hi"), shape("a", 0, 0, { height: 20 })],
      ["less room in a diamond", label("l", "a", "Hello"), makeElement("diamond", { ...STAMP, id: "a", width: 100, height: 60 })],
    ]) expect([why, labelSurelyFits(l, h)]).toEqual([why, false]);
  });

  test("the quick bounds hold the exact label box", () => {
    for (const type of ["rectangle", "ellipse", "diamond"]) for (const [width, height] of [[100, 60], [30, 200], [300, 20], [-80, -90]])
      for (const text of ["Hi", "WWWW", "some words to wrap", "unbreakablelongword", "a\n\nb", "Node 12345", "  spaced  out ", "camelCase(and_seams)", "漢字 😀😀😀"]) for (const fontFamily of [1, 2, 3]) {
        const host = makeElement(type, { ...STAMP, id: "a", x: 10, y: 20, width, height }), l = label("l", "a", text, { fontFamily });
        const exact = labelBox(new Doc({ elements: [host, l] }), l, host), most = largestLabelBox(l, host);
        expect(most.x).toBeLessThanOrEqual(exact.x + 1e-9);
        expect(most.y).toBeLessThanOrEqual(exact.y + 1e-9);
        expect(most.x + most.width).toBeGreaterThanOrEqual(exact.x + exact.width - 1e-9);
        expect(most.y + most.height).toBeGreaterThanOrEqual(exact.y + exact.height - 1e-9);
      }
  });
});

describe("what hit testing finds", () => {
  const elements = [];
  for (let i = 0; i < 40; i++) elements.push(shape(`s${i}`, (i % 8) * 240, Math.floor(i / 8) * 200, { backgroundColor: i % 2 ? "#a5d8ff" : "transparent" }));
  for (let i = 0; i < 30; i++) elements.push(arrow(`r${i}`, `s${i}`, `s${(i * 7 + 3) % 40}`, { elbowed: i % 4 === 0 }));
  const doc = new Doc({ elements });

  test("hitTest agrees with a scan of every element, on and off bound arrows", () => {
    const scan = p => doc.visible().findLast(el => hits(doc, el, p, 6))?.id;
    let arrows = 0;
    for (const el of doc.visible().filter(e => e.type === "arrow")) {
      const pts = drawnPoints(doc, el);
      for (let i = 1; i < pts.length; i++) {
        const p = { x: (pts[i - 1][0] + pts[i][0]) / 2, y: (pts[i - 1][1] + pts[i][1]) / 2 }, found = scan(p);
        expect(hitTest(doc, p, 6)?.id).toBe(found);
        if (found?.startsWith("r")) arrows++;
      }
    }
    expect(arrows).toBeGreaterThan(20);
  });

  test("bindingAt still finds the shape under an arrow's end", () => {
    expect(bindingAt(doc, { x: 242, y: 30 })?.binding.elementId).toBe("s1");
  });
});

describe("querySurfacesBelow", () => {
  test("gives surfaces below in paint order, without lines and text, with the oversized ones", () => {
    const doc = new Doc({ elements: [
      shape("sheet", -50000, -50000, { width: 100000, height: 100000 }), shape("a", 0, 0), shape("b", 20, 0), arrow("ab", "a", "b"),
      makeElement("text", { ...STAMP, id: "t", x: 10, y: 10, width: 20, height: 20, text: "t" }), shape("above", 0, 0), shape("away", 3000, 0),
    ] });
    const index = spatialIndex(doc);
    expect(index.querySurfacesBelow("t", 10, 10, 30, 30).map(e => e.id)).toEqual(["sheet", "a", "b"]);
    expect(index.querySurfacesBelow("t", -9e5, -9e5, 9e5, 9e5).map(e => e.id)).toEqual(["sheet", "a", "b"]);
    expect(index.querySurfacesBelow("sheet", 0, 0, 10, 10)).toBeNull();
    expect(index.querySurfacesBelow("nobody", 0, 0, 10, 10)).toBeNull();
  });
});
