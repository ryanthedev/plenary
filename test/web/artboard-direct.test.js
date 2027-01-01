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
