// A spot on an element (packages/core/geometry.js spotOf / spotAt; PROTOCOL.md § Records, "spot"): the same place on
// the element through move, resize and rotate.
import { test, expect } from "bun:test";
import { makeElement } from "../../packages/core/model.js";
import { Doc } from "../../packages/core/doc.js";
import { spotOf, spotAt, rotateAbout, rotate, centerOf, distToSeg, drawnPoints, outlineDistance } from "../../packages/core/geometry.js";

const near = (p, q) => { expect(p.x).toBeCloseTo(q.x, 6); expect(p.y).toBeCloseTo(q.y, 6); };
const box = (o = {}) => makeElement("image", { id: "shot", fileId: "a".repeat(40), x: 100, y: 200, width: 400, height: 300, ...o });

test("a tap on a picture is given back exactly, rotated or not", () => {
  for (const angle of [0, 0.7, Math.PI, 5]) for (const f of [[0, 0], [0.1, 0.9], [1, 1]]) {
    const el = box({ angle }), p = rotate({ x: 100 + f[0] * 400, y: 200 + f[1] * 300 }, centerOf(el), angle), s = spotOf(el, p);
    near(s, { x: f[0], y: f[1] }); near(spotAt(el, s), p);
  }
});

test("the spot follows a move, a resize and a turn", () => {
  const s = spotOf(box(), { x: 200, y: 275 });
  expect(s).toEqual({ x: 0.25, y: 0.25 });
  near(spotAt(box({ x: 0, y: 0 }), s), { x: 100, y: 75 });
  near(spotAt(box({ width: 800, height: 100 }), s), { x: 300, y: 225 });
  const el = box(), orig = box(), c = { x: 0, y: 0 };
  rotateAbout(el, orig, c, 1.1);                                       // as in a group, about another point
  near(spotAt(el, s), rotate({ x: 200, y: 275 }, c, 1.1));
});

test("a point off the element is clamped onto it; an element with no size never gives NaN", () => {
  expect(spotOf(box(), { x: 90, y: 900 })).toEqual({ x: 0, y: 1 });
  const flat = box({ width: 0, height: 0 }), s = spotOf(flat, { x: 1, y: 1 });
  expect(s).toEqual({ x: 0, y: 0 }); expect(spotAt(flat, s)).toEqual({ x: 100, y: 200 });
  const dot = makeElement("freedraw", { x: 5, y: 6, points: [[0, 0]] });
  expect(spotOf(dot, { x: 9, y: 9 })).toEqual({ x: 0, y: 0 }); expect(spotAt(dot, { x: 1, y: 0 })).toEqual({ x: 5, y: 6 });
});

test("on a line, arrow or pen stroke the spot stays on the line, turned or stretched", () => {
  for (const type of ["line", "arrow", "freedraw"]) {
    const el = makeElement(type, { x: 0, y: 0, points: [[0, 0], [100, 0], [100, 100]] });
    const s = spotOf(el, { x: 97, y: 50 });
    expect(s).toEqual({ x: 0.75, y: 0 }); near(spotAt(el, s), { x: 100, y: 50 });
    const turned = structuredClone(el), c = centerOf(el);
    rotateAbout(turned, el, c, 0.8);
    near(spotAt(turned, s), rotate({ x: 100, y: 50 }, c, 0.8));
    near(spotAt({ ...el, points: [[0, 0], [300, 0], [300, 300]] }, s), { x: 300, y: 150 });
  }
});

test("a bound arrow's spot is on the arrow as drawn, after its shape moved without it", () => {
  const a = makeElement("rectangle", { id: "a", x: 0, y: 0, width: 100, height: 100 }), b = makeElement("rectangle", { id: "b", x: 400, y: 0, width: 100, height: 100 });
  const arrow = makeElement("arrow", { id: "r", x: 100, y: 50, points: [[0, 0], [300, 0]], startBinding: { elementId: "a", gap: 6 }, endBinding: { elementId: "b", gap: 6 } });
  const docWith = els => new Doc({ elements: els }), doc = docWith([a, b, arrow]);
  const s = spotOf(doc.get("r"), { x: 250, y: 52 }, doc);
  near(s, { x: 0.5, y: 0 });
  const moved = docWith([a, { ...b, y: 600 }, arrow]), p = spotAt(moved.get("r"), s, moved), pts = drawnPoints(moved, moved.get("r"));
  expect(distToSeg(p.x, p.y, ...pts[0], ...pts[1])).toBeLessThan(1e-6);
  expect(p.y).toBeGreaterThan(200);
});

test("a point just off an ellipse or a diamond is clamped to its outline, not to its box", () => {
  for (const type of ["ellipse", "diamond"]) for (const angle of [0, 0.6]) {
    const el = makeElement(type, { x: 100, y: 200, width: 400, height: 300, angle });
    const corner = rotate({ x: 110, y: 210 }, centerOf(el), angle), on = spotAt(el, spotOf(el, corner));
    expect(Math.abs(outlineDistance(el, on))).toBeLessThan(0.5);
    const inside = rotate({ x: 290, y: 300 }, centerOf(el), angle);
    near(spotAt(el, spotOf(el, inside)), inside);
  }
});
