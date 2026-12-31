import { test, expect } from "bun:test";
import { Doc } from "../../packages/core/doc.js";
import { makeElement } from "../../packages/core/model.js";
import { paintScene } from "../../packages/core/render.js";
import { paintedBox, LIGHT, exportToExcalidraw } from "../../packages/core/export.js";
import { parseExcalidraw } from "../../packages/core/excalidraw.js";
import { ICONS } from "../../packages/core/icon-registry.js";
import { parsePath } from "../../packages/core/vector-path.js";

test("explicit radii fit adjacent sides, invalidate the outline cache and use cubic controls", () => {
  const el = makeElement("rectangle", { width: 100, height: 40, roughness: 0, roundness: { type: 2, value: 7 } });
  const doc = new Doc({ elements: [el] }),
    stats = {};
  const paint = () => paintScene(doc, { x: 0, y: 0, scale: 1 }, LIGHT, { stats })[0].cmds;
  expect(paint()[0]).toEqual(["M", 7, 0]);
  paint();
  el.roundness.value = 10;
  expect(paint()[2][3]).toBeCloseTo(90 + 5.522847, 6);
  el.customData.style = { radii: [40, 0, 0, 40] };
  expect(paint()[0][1]).toBe(20);
  el.customData.style.radii[0] = 0;
  expect(paint().at(-1)).toEqual(["Z"]);
  expect(stats.cacheHits).toBe(1);
  expect(stats.cacheMisses).toBe(4);
});

test("registry, shorthand, arcs, malformed data, shadows and interchange", () => {
  for (const d of Object.values(ICONS)) expect(parsePath(d)).toBeTruthy();
  const d = "M1 1h3v2l1 1c1 1 1 2 3 4s1 2 3 4q1 2 3 4t2 2a3 4 0 1 0 4 3z";
  expect(parsePath(d).at(-1)).toEqual(["Z"]);
  for (const bad of ["M0", "M0 0ZZ1", "M1 1A1 1 2 3 4 5 6", d.repeat(1000)]) expect(parsePath(bad)).toBeNull();
  const style = {
    radii: [1, 2, 3, 4],
    shadows: Array(5).fill({ x: 80, blur: 10, color: "#000000" }),
    fill: {
      type: "linear",
      angle: 40,
      stops: [
        { offset: 0, color: "#abcdef" },
        { offset: 1, color: "#fedcba" },
      ],
    },
  };
  const vectorPath = { vb: [0, 0, 24, 24], d, rule: "evenodd" };
  const el = makeElement("rectangle", { width: 100, height: 100, customData: { style, vectorPath } });
  const doc = new Doc({ elements: [el] });
  expect(parseExcalidraw(exportToExcalidraw(doc)).elements[0].customData).toMatchObject({ style, vectorPath });
  expect(paintScene(doc, { x: 0, y: 0, scale: 1 }, LIGHT).filter((i) => i.id.endsWith(":shadow"))).toHaveLength(
    32,
  );
  expect(paintedBox(doc, LIGHT).w).toBeGreaterThan(150);
});

test("oversized vectors fall back to the ordinary rectangle and shadow-only viewport intersections paint", () => {
  const el = makeElement("rectangle", { x: -400, width: 50, height: 40, roughness: 0 });
  const view = { x: 0, y: 0, scale: 1 };
  const doc = new Doc({ elements: [el] });
  const plain = paintScene(doc, view, LIGHT);
  el.customData.vectorPath = { d: "M0 0L1 1".repeat(5000), vb: [0, 0, 24, 24] };
  expect(paintScene(doc, view, LIGHT)).toEqual(plain);
  el.customData.style = { shadows: [{ color: "#111111", x: 370, blur: 10 }] };
  expect(paintScene(doc, view, LIGHT, { clip: { w: 100, h: 100 } }).some((i) => i.id.endsWith(":shadow"))).toBe(
    true,
  );
  expect(parsePath("M1 1a2 2 0 011 1")).toEqual(parsePath("M1 1a2 2 0 0 1 1 1"));
});

test("rounded rectangles retain patterned fills under their cubic outline", () => {
  for (const fillStyle of ["hachure", "cross-hatch", "zigzag"]) {
    const el = makeElement("rectangle", {
      width: 120, height: 80, roughness: 0, roundness: { type: 2, value: 12 },
      backgroundColor: "#abc123", fillStyle,
    });
    const [pattern, outline] = paintScene(new Doc({ elements: [el] }), { x: 0, y: 0, scale: 1 }, LIGHT);
    expect(pattern.stroke).toBe("#abc123");
    expect(pattern.fill).toBeUndefined();
    expect(pattern.cmds.filter(c => c[0] === "M").length).toBeGreaterThan(1);
    expect(outline.cmds.filter(c => c[0] === "C")).toHaveLength(4);
  }
});
