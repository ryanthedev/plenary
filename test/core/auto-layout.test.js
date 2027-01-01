import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { clone, makeElement, touch } from "../../packages/core/model.js";
import { Doc } from "../../packages/core/doc.js";
import { layoutScene, runLayoutEdits } from "./fixtures/layout-edits.js";
import { layoutChanges, solveAutoLayout } from "../../packages/core/auto-layout.js";
import { Editor } from "../../packages/core/editor.js";

const frame = (dir = "row") =>
  makeElement("frame", {
    id: "f",
    width: 120,
    height: 100,
    customData: { autoLayout: { dir, gap: 5, pad: [1, 2, 3, 4], align: "center" } },
  });
const box = (id, sizing = {}) =>
  makeElement("rectangle", { id, frameId: "f", width: 20, height: 10, customData: { layoutChild: { sizing } } });
for (const [dir, a, b] of [
  ["row", [4, 44, 20, 10], [29, 1, 89, 96]],
  ["column", [51, 1, 20, 10], [4, 16, 114, 81]],
])
  test(dir + " deterministic order, padding, both fill axes and exclusions", () => {
    const absolute = box("0");
    absolute.customData.layoutChild.pos = "absolute";
    const result = solveAutoLayout(frame(dir), [
      box("b", { w: "fill", h: "fill" }),
      absolute,
      makeElement("line"),
      makeElement("text", { containerId: "a" }),
      box("a"),
    ]);
    expect(result.size).toBe(3);
    expect(Object.values(result.get("a"))).toEqual(a);
    expect(Object.values(result.get("b"))).toEqual(b);
  });

test("hug uses natural fill size, nested descendants translate and leaving a frame closes the gap", () => {
  const f = frame(),
    inner = frame();
  inner.id = "z";
  inner.frameId = "f";
  inner.customData.layoutChild = { sizing: { w: "hug", h: "hug" } };
  const leaf = box("leaf", { w: "fill", h: "fill" });
  leaf.frameId = "z";
  const ed = new Editor({ scene: { elements: [f, box("a"), inner, leaf] } });
  ed.transact((tx) => {
    tx.get("a").width = 30;
  });
  expect(ed.doc.get("z").width).toBe(26);
  expect(ed.doc.get("leaf").x).toBe(43);
  expect(ed.settleAutoLayout(new Set(["f"]))).toEqual([]);
  ed.transact((tx) => {
    tx.get("a").frameId = null;
  });
  expect(ed.doc.get("leaf").x).toBe(8);
  ed.undo();
  expect(ed.doc.get("leaf").x).toBe(43);
  ed.deleteIds(["a"]);
  expect(ed.doc.get("leaf").x).toBe(8);
});

test("one batch, remote color survives undo, concurrent editors converge silently", () => {
  const scene = { elements: [frame(), box("a"), box("b")] };
  const ops = [],
    other = [];
  const a = new Editor({ scene, onOp: (op) => ops.push(op) }),
    b = new Editor({ scene: structuredClone(scene), onOp: (op) => other.push(op) });
  a.transact((tx) => {
    tx.get("a").width = 24;
  });
  b.transact((tx) => {
    tx.get("f").customData.autoLayout.gap = 22;
  });
  expect(ops[0].elements.map((e) => e.id)).toContain("b");
  expect(a.undoStack[0].has("b")).toBe(false);
  a.receive(other[0]);
  b.receive(ops[0]);
  expect(ops.length + other.length).toBe(2);
  expect(a.doc.live()).toEqual(b.doc.live());
  a.receive({ elements: [touch({ ...a.doc.get("b"), strokeColor: "#ff0000" })] });
  a.undo();
  expect(a.doc.get("b").strokeColor).toBe("#ff0000");
  expect(a.doc.get("b").x).toBe(46);
  a.markup = true;
  expect(a.settleAutoLayout(new Set(["f"]))).toEqual([]);
});

test("cyclic and self-referencing layout frames do not move themselves", () => {
  const a = frame(),
    b = frame(),
    c = frame();
  b.id = "b";
  c.id = "c";
  a.frameId = "b";
  b.frameId = "f";
  c.frameId = "c";
  const ed = new Editor({ scene: { elements: [a, b, c] } });
  expect(ed.settleAutoLayout(new Set(["f", "b", "c"]))).toEqual([]);
});

test("the editor lays nested frames out as it did before, through resizing, reparenting, deleting and undoing", () => {
  const { boxes } = JSON.parse(readFileSync(new URL("./fixtures/layout-edits-3f726f3.json", import.meta.url), "utf8"));
  const now = runLayoutEdits(new Editor({ scene: layoutScene() }));
  expect(now).toEqual(boxes);
  expect(new Set(Object.values(now)).size).toBeGreaterThan(6);
});

test("layoutChanges on a document edited in place equals one on a new document, and changes neither", () => {
  const doc = new Doc(layoutScene());
  const edit = (id, patch) => {
    const el = { ...clone(doc.get(id)), ...patch };
    el.version++;
    const before = new Map([[id, doc.get(id)]]);
    doc.apply({ elements: [el] });
    const kept = JSON.stringify([...doc.byId.values()]);
    const warm = layoutChanges(doc, new Set([id]), before);
    expect(JSON.stringify([...doc.byId.values()])).toBe(kept);
    expect(warm).toEqual(layoutChanges(new Doc({ elements: clone([...doc.byId.values()]) }), new Set([id]), before));
    doc.apply({ elements: warm.map((e) => ({ ...e, version: e.version + 1 })) });
    return warm.map((e) => e.id);
  };
  expect(edit("c", { width: 80 })).toContain("deep");
  expect(edit("b", { frameId: "deep" })).toContain("b");
  expect(edit("b", { frameId: "side" })).toContain("side");
  expect(edit("deep", { frameId: "page" })).toContain("deep");
  expect(edit("a", { isDeleted: true })).toContain("row");
  edit("b", { frameId: null });
  edit("c", { frameId: "page", width: 200 });
  expect(layoutChanges(doc, new Set(["b"]), null)).toEqual([]);
});
