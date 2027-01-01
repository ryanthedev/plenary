import { test, expect } from "bun:test";
import { makeElement } from "../../packages/core/model.js";
import { Editor } from "../../packages/core/editor.js";
import { bbox, hitTest } from "../../packages/core/geometry.js";
import { ancestorFrames, clippingAncestors } from "../../packages/core/frame-tree.js";
import { findContainingFrame } from "../../packages/core/containers.js";
import { paintScene } from "../../packages/core/render.js";
import { LIGHT } from "../../packages/core/export.js";

const frame = (id, width, extra = {}) =>
  makeElement("frame", { id, width, height: width, customData: { frame: { clipsContent: true } }, ...extra });
test("nested clips follow hosts, terminate on cycles and exclude rotated corners", () => {
  const outer = frame("a", 200),
    inner = frame("b", 100, { angle: Math.PI / 4, frameId: "a" });
  const child = makeElement("rectangle", {
    id: "c",
    frameId: "b",
    width: 100,
    height: 100,
    backgroundColor: "#abcdef",
    customData: { z: 4 },
  });
  const { doc } = new Editor({ scene: { elements: [outer, inner, child] } });
  expect(findContainingFrame(doc, child).id).toBe("b");
  expect(findContainingFrame(doc, outer)).toBeNull();
  expect(clippingAncestors(doc, { type: "text", containerId: "c" }).map((f) => f.id)).toEqual(["a", "b"]);
  expect(hitTest(doc, { x: 9, y: 9 }, 0)?.id).not.toBe("c");
  expect(hitTest(doc, { x: 50, y: 50 }, 0)?.id).toBe("c");
  const items = paintScene(doc, { x: 0, y: 0, scale: 1 }, LIGHT);
  expect(items.find((i) => i.id === "c").frameClips.map((f) => f.id)).toEqual(["a", "b"]);
  expect(items.find((i) => i.id === "b:name").frameClips.map((f) => f.id)).toEqual(["a"]);
  doc.get("a").frameId = "b";
  expect(ancestorFrames(doc, child)).toHaveLength(2);
});

test("wire interiors pass through, filled frames hit and frame drops undo", () => {
  const ed = new Editor({
    scene: { elements: [frame("a", 300), frame("b", 50, { x: 400, y: 100, backgroundColor: "#abcdff" })] },
  });
  expect(hitTest(ed.doc, { x: 100, y: 100 })).toBeNull();
  expect(hitTest(ed.doc, { x: 425, y: 125 }).id).toBe("b");
  ed.view = { x: 0, y: 0, scale: 1 };
  ed.pointerDown({ x: 425, y: 125 });
  ed.pointerMove({ x: 125, y: 125 });
  ed.pointerUp({ x: 125, y: 125 });
  expect(ed.doc.get("b").frameId).toBe("a");
  ed.select(["a"]);
  expect(JSON.parse(ed.copy()).elements).toHaveLength(2);
  ed.undo();
  expect(ed.doc.get("b").frameId).toBeNull();
});

test("gradient frames contrast with default ink and receive interior hits only while visible", () => {
  const f = frame("dark", 200);
  f.customData.style = {
    fill: {
      angle: 0,
      stops: [
        { offset: 0, color: "#000000" },
        { offset: 1, color: "#111111" },
      ],
    },
  };
  const text = makeElement("text", {
    id: "label",
    text: "Note",
    x: 20,
    y: 20,
    width: 60,
    height: 30,
    customData: { z: 5 },
  });
  const { doc } = new Editor({ scene: { elements: [f, text] } });
  expect(hitTest(doc, { x: 120, y: 120 })?.id).toBe("dark");
  const items = paintScene(doc, { x: 0, y: 0, scale: 1 }, LIGHT);
  expect(items.find((i) => i.id === "label").color.toLowerCase()).toMatch(/^#f/);
  doc.get("dark").opacity = 0;
  expect(hitTest(doc, { x: 120, y: 120 })).toBeNull();
});

test("wrapped text keeps its visible box, dark backdrop and parent through a drag", () => {
  const f = frame("panel", 180, { backgroundColor: "#111111" });
  const label = makeElement("text", {
    id: "caption", frameId: f.id, text: "word ".repeat(20).trim(),
    x: 30, y: 30, width: 100, height: 20, autoResize: false,
    fontSize: 16, fontFamily: 3, customData: { z: 1, style: { maxLines: 3, letterSpacing: 1 } },
  });
  const ed = new Editor({ scene: { elements: [f, label] } });
  ed.view = { x: 0, y: 0, scale: 1 };
  expect(bbox(label)).toEqual({ x: 30, y: 30, w: 100, h: 60 });
  expect(findContainingFrame(ed.doc, label)?.id).toBe(f.id);
  const item = paintScene(ed.doc, ed.view, LIGHT).find(i => i.id === label.id);
  expect([item.cx, item.cy]).toEqual([80, 60]);
  expect(item.color.toLowerCase()).toMatch(/^#f/);
  ed.pointerDown({ x: 45, y: 40 });
  ed.pointerMove({ x: 65, y: 60 });
  ed.pointerUp({ x: 65, y: 60 });
  expect(ed.doc.get(label.id)).toMatchObject({ x: 50, y: 50, frameId: f.id });
});

test("default frame retains the original wire and title display list", () => {
  const f = makeElement("frame", { id: "f", width: 200, height: 100 });
  const { doc } = new Editor({ scene: { elements: [f] } });
  const paint = () => paintScene(doc, { x: 0, y: 0, scale: 1 }, LIGHT);
  expect(paint()).toEqual([
    { t: "path", id: "f", cmds: [["M", 0, 0], ["L", 200, 0], ["L", 200, 100], ["L", 0, 100], ["L", 0, 0]],
      stroke: LIGHT.dim, width: 1, dash: null, opacity: 1 },
    { t: "text", id: "f:name", x: 0, y: -18, text: "Frame", size: 14, color: LIGHT.dim, align: "left", lineHeight: 1.2, opacity: 1 },
  ]);
  doc.get("f").customData.meta = { owner: "Team" };
  expect(paint().slice(2).map(i => i.id)).toEqual(["f:meta:bg", "f:meta:border", "f:meta:text"]);
});

test("cut removes the editable nested selection once and undo restores the tree", () => {
  const outer = frame("outer", 300);
  const inner = frame("inner", 200, { frameId: outer.id });
  const child = makeElement("rectangle", { id: "child", frameId: inner.id, width: 50, height: 50 });
  const ed = new Editor({ scene: { elements: [outer, inner, child] } });
  ed.select([outer.id, inner.id]);
  ed.key("x", { ctrl: true });
  expect(JSON.parse(ed.clipboard).elements).toHaveLength(3);
  expect(ed.doc.live()).toHaveLength(0);
  ed.undo();
  expect(ancestorFrames(ed.doc, ed.doc.get(child.id)).map(f => f.id)).toEqual(["inner", "outer"]);
});

test("rotated fixed-width text includes all bottom-aligned lines without a style override", () => {
  const text = makeElement("text", {
    text: "word word word", x: 40, y: 80, width: 50, height: 20, autoResize: false,
    fontSize: 16, fontFamily: 3, verticalAlign: "bottom", angle: Math.PI / 2,
  });
  const { doc } = new Editor({ scene: { elements: [text] } });
  expect(bbox(text)).toEqual({ x: 40, y: 40, w: 50, h: 60 });
  expect(hitTest(doc, { x: 85, y: 60 }, 0)?.id).toBe(text.id);
  expect(hitTest(doc, { x: 45, y: 60 }, 0)?.id).toBe(text.id);
});
