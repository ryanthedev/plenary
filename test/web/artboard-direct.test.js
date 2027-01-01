import { expect, test } from "bun:test";
import { redlines, insertion, drill, parentNodeId } from "../../web/adapters/dom/artboard-direct.js";
import { reorderNode } from "../../web/adapters/dom/artboard-edit.js";
import { getOrderedChildren } from "../../packages/core/ui-ast.js";
const rect = (x, y, width = 20, height = 20) => ({ x, y, width, height });
test("gaps and four insets", () => {
  expect(redlines(rect(0, 0), rect(35.2, 0)).map((l) => l.px)).toEqual([15]);
  expect(redlines(rect(2, 4), rect(0, 0, 40, 50)).map((l) => l.px)).toEqual([2, 18, 4, 26]);
});
const nodes = { r: { id: "r", parentId: null, type: "artboard", orderKey: "a0" } };
for (const [i, id] of ["a", "b", "c"].entries()) nodes[id] = { id, type: "box", parentId: "r", orderKey: "a" + i };
const ast = { schema: "ui-ast-v1", width: 100, height: 100, rootId: "r", components: {}, nodes };
test("one level at a time, deep click and parent/Escape", () => {
  const tree = { ...ast, nodes: { ...nodes, b: { ...nodes.b, parentId: "a" }, c: { ...nodes.c, parentId: "b" } } };
  expect(drill(tree, "c", null, false, false)).toBeNull();
  expect(drill(tree, "c", null, true, false)).toBe("a");
  expect(drill(tree, "c", "a", true, false)).toBe("b");
  expect(drill(tree, "c", null, false, true)).toBe("c");
  expect(parentNodeId(tree, "c")).toBe("b");
  expect(parentNodeId(tree, "a")).toBeNull();
});
for (const direction of ["row", "column", "row-reverse", "column-reverse", "grid", "wrap"])
  test(direction, () => {
    const reverse = direction.endsWith("reverse"),
      vertical = direction.startsWith("column");
    const layout = direction === "grid" ? { display: "grid" } : { display: "flex", direction, wrap: true };
    const boxes = ["a", "b", "c"].map((nodeId, i) => {
      const v = (reverse ? 2 - i : i) * 30;
      return { nodeId, rect: vertical ? rect(0, v) : rect(v, direction === "wrap" && i === 2 ? 40 : 0) };
    });
    const v = reverse ? 1 : 79;
    const result = insertion(
      ast,
      "r",
      "a",
      layout,
      boxes,
      vertical ? { x: 10, y: v } : { x: v, y: direction === "wrap" ? 50 : 10 },
    );
    const next = reorderNode(ast, "a", result.index, "p");
    expect(getOrderedChildren(next.nodes, "r").map((n) => n.id)).toEqual(["b", "c", "a"]);
  });

import { previewDrag, toggleFlex } from "../../web/adapters/dom/artboard-direct.js";
import { projection } from "../../web/adapters/dom/artboard-overlay.js";
test("absolute drag and resize project through rotation and zoom to the positioned ancestor", () => {
  const nested = {
    ...ast,
    nodes: { ...nodes, b: { ...nodes.b, parentId: "a", layout: { position: "absolute", left: 80, top: 30 } } },
  };
  const row = { nodeId: "b", rect: rect(80, 30) };
  const hit = {
    ast: nested,
    row,
    rows: [{ nodeId: "r", rect: rect(0, 0, 100, 100) }, { nodeId: "a", rect: rect(20, 20) }, row],
  };
  const view = projection(
    { x: 100, y: 200, width: 100, height: 100, angle: Math.PI / 2 },
    { x: 50, y: 10, scale: 2 },
  );
  const start = view.design(view.screen({ x: 90, y: 40 })),
    end = view.design(view.screen({ x: 96, y: 50 }));
  const move = previewDrag(hit, start, end, false).transform(nested, "peer");
  expect(move.nodes.b.layout.left).toBeCloseTo(86);
  expect(move.nodes.b.layout.top).toBeCloseTo(40);
  const size = previewDrag(hit, start, end, true).transform(nested, "peer");
  expect(size.nodes.b.layout.width).toBeCloseTo(26);
  expect(size.nodes.b.layout.height).toBeCloseTo(30);
});
test("no-op visual slot skips hidden, deleted and absolute children", () => {
  const d = structuredClone(ast);
  d.nodes.b.visible = false;
  d.nodes.c.layout = { position: "absolute" };
  d.nodes.d = { ...d.nodes.a, id: "d", orderKey: "a3", isDeleted: true };
  expect(insertion(d, "r", "a", { display: "flex" }, [], { x: 20, y: 10 })).toBeNull();
});
test("leaf wrap preserves identity", () => {
  const d = structuredClone(ast);
  d.nodes.a.type = "text";
  const next = toggleFlex(d, "a", "p");
  expect(next.nodes[next.nodes.a.parentId]).toMatchObject({ type: "box", layout: { display: "flex" } });
});

// ── several nodes at once, arrows, handles, clipboard ──
import { handleAt, handleCursor, handlesFor, handlePoint, resizeRect, HANDLES } from "../../web/adapters/dom/artboard-direct.js";
import { copyNodes, deleteNodes, duplicateNodes, makeComponent, nudgeNodes, parseClip, pasteNodes, pasteTarget, replayShifts, shiftNodes, wrapNodes } from "../../web/adapters/dom/artboard-author.js";
import { assertValidUiAst } from "../../packages/core/ui-ast.js";
import { artboardOf } from "../../packages/core/artboard.js";
import { UI_ARTBOARD_PRESETS } from "../../web/core/ribbon.js";
import { blankAst, defaultStarterAst, fitArtboard } from "../../web/adapters/dom/artboard-edit.js";

const order = (d, id = "r") => getOrderedChildren(d.nodes, id).map((n) => n.id);
const fresh = (d, base = ast) => Object.values(d.nodes).filter((n) => !Object.hasOwn(base.nodes, n.id));
const free = (left, top, width = 20, height = 20) => ({ position: "absolute", left, top, width, height });
/** a and b absolute, c in the flow */
const loose = () => ({ ...ast, nodes: { ...nodes, a: { ...nodes.a, layout: free(10, 10) }, b: { ...nodes.b, layout: free(50, 12) } } });
const rects = new Map([["r", rect(0, 0, 100, 100)], ["a", rect(10, 10)], ["b", rect(50, 12)]]);

test("delete and duplicate act on every selected node and nothing else", () => {
  const gone = deleteNodes(ast, ["a", "c"], "p");
  expect([gone.nodes.a.isDeleted, gone.nodes.b.isDeleted, gone.nodes.c.isDeleted]).toEqual([true, undefined, true]);
  const twice = duplicateNodes(ast, ["a", "b"], "p");
  expect(order(twice)).toHaveLength(5);
  expect(fresh(twice)).toHaveLength(2);
  expect(() => assertValidUiAst(twice)).not.toThrow();
});
test("auto layout and group wrap siblings in order; absolute ones keep their place", () => {
  const auto = wrapNodes(ast, ["c", "a"], { auto: true, rects }, "p"), [box] = fresh(auto);
  expect([box.name, box.layout.display, order(auto, box.id), order(auto)]).toEqual(["Auto layout", "flex", ["a", "c"], [box.id, "b"]]);
  const row = wrapNodes(loose(), ["b", "a"], { auto: true, rects }, "p"), [frame] = fresh(row);
  expect(frame.layout).toMatchObject({ position: "absolute", left: 10, top: 10, direction: "row", gap: 20 });
  expect([order(row, frame.id), row.nodes.a.layout.position]).toEqual([["a", "b"], undefined]);
  const group = wrapNodes(loose(), ["a", "b"], { auto: false, rects }, "p"), [g] = fresh(group);
  expect(g.layout).toMatchObject({ left: 10, top: 10, width: 60, height: 22 });
  expect([group.nodes.b.layout.left, group.nodes.b.layout.top]).toEqual([40, 2]);
});
test("arrows: absolute nodes move by pixels, flow nodes one place, blocks together and never past the end", () => {
  const moved = nudgeNodes(loose(), ["a", "b", "c"], 10, -1, rects, "p");
  expect([moved.nodes.a.layout.left, moved.nodes.a.layout.top, moved.nodes.b.layout.left]).toEqual([20, 9, 60]);
  expect(order(moved)).toEqual(["a", "b", "c"]);
  expect(order(shiftNodes(ast, ["a"], 1, "p"))).toEqual(["b", "a", "c"]);
  expect(order(shiftNodes(ast, ["b", "c"], -1, "p"))).toEqual(["b", "c", "a"]);
  expect(order(shiftNodes(ast, ["a"], -1, "p"))).toEqual(["a", "b", "c"]);
});
test("replayed arrow presses: one blocked at an end doesn't cancel the next; back to the start is no edit", () => {
  const after = (ids, steps) => order(replayShifts(ast, ids, steps, "p"));
  expect(after(["c"], [1, -1])).toEqual(["a", "c", "b"]);
  expect(after(["a"], [-1, -1, 1])).toEqual(["b", "a", "c"]);
  expect(after(["b"], [1, 1, 1, -1, -1])).toEqual(["b", "a", "c"]);
  expect(after(["a", "b"], [-1, 1])).toEqual(["c", "a", "b"]);
  for (const steps of [[1, -1], [1, 1], [-1, 1, 1, -1]]) {
    const single = steps.reduce((d, step) => shiftNodes(d, ["b"], step, "p", { flow: true }), ast);
    expect(after(["b"], steps)).toEqual(order(single));
  }
  expect(replayShifts(ast, ["b"], [1, -1], "p")).toBe(ast);
  expect(replayShifts(ast, ["c"], [1], "p")).toBe(ast);
  expect(replayShifts(ast, [], [1], "p")).toBe(ast);
});
test("eight handles: each keeps the opposite edge; Shift keeps the proportions; cursors turn with the artboard", () => {
  const r = rect(100, 100, 80, 40), ends = (x) => ({ w: x.x, n: x.y, e: x.x + x.width, s: x.y + x.height });
  const opposite = { n: "s", s: "n", e: "w", w: "e" };
  expect(HANDLES).toHaveLength(8);
  for (const dir of HANDLES) {
    expect(handleAt(r, handlePoint(r, dir), 1)).toBe(dir);
    const next = resizeRect(r, dir, 7, 5);
    for (const side of dir) expect(ends(next)[opposite[side]]).toBe(ends(r)[opposite[side]]);
    if (dir.length === 1) expect(dir === "n" || dir === "s" ? next.width : next.height).toBe(dir === "n" || dir === "s" ? 80 : 40);
    const locked = resizeRect(r, dir, 20, 10, true);
    expect(locked.width / locked.height).toBeCloseTo(2, 1);
  }
  expect(resizeRect(r, "e", -500, 0).width).toBe(1);
  expect(handlesFor(rect(0, 0, 10, 10), 1)).toEqual(["nw", "ne", "se", "sw"]);
  expect([handleCursor("e"), handleCursor("nw"), handleCursor("n"), handleCursor("sw"), handleCursor("e", Math.PI / 2)])
    .toEqual(["ew-resize", "nwse-resize", "ns-resize", "nesw-resize", "ns-resize"]);
});
test("a west handle moves an absolute node's left edge; an east one on a flow node only gives it a width", () => {
  const d = loose(), hit = (id) => ({ ast: d, row: { nodeId: id, rect: rects.get(id) ?? rect(0, 40) }, rows: [...rects].map(([nodeId, r]) => ({ nodeId, rect: r })) });
  const west = previewDrag(hit("b"), { x: 50, y: 20 }, { x: 40, y: 20 }, "w").transform(d, "p");
  expect(west.nodes.b.layout).toMatchObject({ left: 40, width: 30 });
  const flow = previewDrag(hit("c"), { x: 20, y: 50 }, { x: 35, y: 50 }, "e").transform(d, "p");
  expect(flow.nodes.c.layout).toEqual({ width: 35 });
});
/** Where a laid-out node ends up: where its parent puts it, plus its offset. */
const settled = (layout, natural) => ({ x: natural.x + (layout.left ?? 0), y: natural.y + (layout.top ?? 0), width: natural.width, height: natural.height });
test("resizing in the flow keeps the opposite edge, from every handle, wherever the parent puts the node", () => {
  const was = rect(100, 100, 80, 40), ends = (x) => ({ w: x.x, n: x.y, e: x.x + x.width, s: x.y + x.height });
  const opposite = { n: "s", s: "n", e: "w", w: "e" };
  const hit = { ast, row: { nodeId: "b", rect: was }, rows: [{ nodeId: "r", rect: rect(0, 0, 400, 300) }, { nodeId: "b", rect: was }] };
  // A parent that lays out from its start, its middle and its end.
  for (const pull of [0, 0.5, 1]) for (const dir of HANDLES) {
    const preview = previewDrag(hit, { x: 0, y: 0 }, { x: dir.includes("w") ? -30 : 30, y: dir.includes("n") ? -10 : 10 }, dir);
    const { layout: size } = preview.unplaced(ast, "p").nodes.b;
    const width = size.width ?? 80, height = size.height ?? 40;
    const natural = { x: 100 - (width - 80) * pull, y: 100 - (height - 40) * pull, width, height };
    const next = preview.transform(ast, "p", new Map([["r", rect(0, 0, 400, 300)], ["b", natural]]));
    expect(() => assertValidUiAst(next)).not.toThrow();
    const got = settled(next.nodes.b.layout, natural);
    for (const side of dir) expect(ends(got)[opposite[side]]).toBeCloseTo(ends(was)[opposite[side]], 1);
    expect(got).toEqual(preview.rect);
  }
  const west = previewDrag(hit, { x: 0, y: 0 }, { x: -30, y: 0 }, "w");
  expect(west.transform(ast, "p").nodes.b.layout).toEqual({ width: 110, position: "relative", left: -30 });
  // Again, from there: the offset is replaced, not added to.
  const again = west.transform(ast, "p"), moved = rect(70, 100, 110, 40);
  const back = previewDrag({ ast: again, row: { nodeId: "b", rect: moved }, rows: [{ nodeId: "b", rect: moved }] }, { x: 0, y: 0 }, { x: 30, y: 0 }, "w").transform(again, "p");
  expect(back.nodes.b.layout).toEqual({ width: 80, position: "relative" });
});
test("an offset given to a flow node doesn't carry its absolute children away", () => {
  const d = { ...ast, nodes: { ...nodes, t: { id: "t", type: "text", parentId: "b", orderKey: "a0", text: "x", layout: { position: "absolute", left: 130, top: 110 } } } };
  const was = rect(100, 100, 80, 40), rows = [["r", rect(0, 0, 400, 300)], ["b", was], ["t", rect(130, 110, 10, 10)]].map(([nodeId, r]) => ({ nodeId, rect: r }));
  const next = previewDrag({ ast: d, row: rows[1] && { nodeId: "b", rect: was }, rows }, { x: 0, y: 0 }, { x: -30, y: 0 }, "w").transform(d, "p");
  expect(next.nodes.t.layout).toMatchObject({ left: 60, top: 10 });       // 130 - 70, 110 - 100
});
test("copy and paste: fresh ids, valid order, the right container, and a payload that isn't ours is refused", () => {
  const d = { ...ast, nodes: { ...nodes, t: { id: "t", type: "text", parentId: "a", orderKey: "a0", text: "Hello" } } };
  const clip = copyNodes(d, ["a", "t"]);
  expect([clip.roots, clip.text]).toEqual([["a"], "Hello"]);
  const where = pasteTarget(d, "b");
  const next = pasteNodes(d, parseClip(clip.json), where.parent, where.index, "p");
  expect(where.parent).toBe("b");
  expect(fresh(next, d).map((n) => n.type).sort()).toEqual(["box", "text"]);
  expect(() => assertValidUiAst(next)).not.toThrow();
  expect(pasteTarget(d, "a", ["a"])).toEqual({ parent: "r", index: 1 });
  expect(pasteTarget(d, "a")).toEqual({ parent: "a", index: 1 });   // the same id, copied from another artboard
  expect(JSON.parse(copyNodes(d, ["a"], "el-1").json).source).toBe("el-1");
  expect(pasteTarget(d, null).parent).toBe("r");
  for (const bad of ["{}", "nope", JSON.stringify({ kind: "plenary-ui-ast", version: 1, roots: ["x"], nodes: {}, components: {} })]) expect(() => parseClip(bad)).toThrow();
  const evil = { ...JSON.parse(clip.json) };
  evil.nodes.a.type = "script";
  expect(() => pasteNodes(d, parseClip(JSON.stringify(evil)), "r", 0, "p")).toThrow();
});
test("a pasted instance brings its component, renamed when this artboard has another by that id", () => {
  const made = makeComponent(ast, "a", "Chip", "p"), clip = parseClip(copyNodes(made, ["a"]).json);
  expect(made.nodes.a.type).toBe("instance");
  const into = pasteNodes(ast, clip, "r", 0, "p");
  expect(Object.keys(into.components)).toEqual(Object.keys(made.components));
  const other = structuredClone(made), [id] = Object.keys(other.components);
  other.components[id].name = "Different";
  const both = pasteNodes(other, clip, "r", 0, "p");
  expect(Object.keys(both.components).sort()).toEqual([id, id + "-2"].sort());
  expect(both.components[id].name).toBe("Different");
  expect(fresh(both, other)[0].componentId).toBe(id + "-2");
});
test("presets have their sizes; blank is only a root, the starter has something to edit; a design fits its artboard", () => {
  expect(UI_ARTBOARD_PRESETS.map((p) => [p.id, p.width, p.height])).toEqual([["mobile", 390, 844], ["tablet", 834, 1194], ["desktop", 1440, 900], ["card", 420, 620]]);
  for (const { width, height } of UI_ARTBOARD_PRESETS) {
    const blank = blankAst({ width, height }), starter = defaultStarterAst({ width, height });
    for (const d of [blank, starter]) { expect(() => assertValidUiAst(d)).not.toThrow(); expect([d.width, d.height]).toEqual([width, height]); }
    expect([Object.keys(blank.nodes).length, Boolean(starter.nodes.heading)]).toEqual([1, true]);
  }
  const fitted = fitArtboard(blankAst({ width: 390, height: 844 }), { width: 500, height: 600 }, "p");
  expect([fitted.width, fitted.height]).toEqual([500, 600]);
  expect(artboardOf({})).toBeNull();
});
