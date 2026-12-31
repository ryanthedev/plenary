import { test, expect } from "bun:test";
import { makeElement, touch } from "../../packages/core/model.js";
import { solveAutoLayout } from "../../packages/core/auto-layout.js";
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
