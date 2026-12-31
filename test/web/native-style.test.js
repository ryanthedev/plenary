import { test, expect } from "bun:test";
import { paint } from "../../web/adapters/dom/paint.js";
import { exportSvg, exportOptions } from "../../web/adapters/dom/export.js";
import { Doc } from "../../packages/core/doc.js";
import { makeElement } from "../../packages/core/model.js";

test("canvas and SVG preserve cubics, closure, gradient, aligned wrapping and reject injected style", () => {
  const bad = 'red" onload="alert(1)';
  const style = {
    radii: [3, 4, 5, 6],
    shadows: [{ color: "#111", blur: 8 }],
    borders: { top: { color: bad, width: Infinity } },
    fill: {
      angle: NaN,
      stops: [
        { offset: 0, color: "#fff" },
        { offset: 1, color: "#123" },
        { offset: 0.3, color: bad },
      ],
    },
  };
  const doc = new Doc({
    elements: [
      makeElement("rectangle", { width: 100, height: 60, roughness: 0, customData: { style } }),
      makeElement("text", {
        text: "hello hello hello",
        width: 60,
        height: 100,
        textAlign: "right",
        verticalAlign: "bottom",
        autoResize: false,
        customData: { style: { weight: 700, italic: true, letterSpacing: 2, maxLines: 1 } },
      }),
    ],
  });
  const svg = exportSvg(doc);
  expect(svg).toContain("linearGradient");
  expect(svg).toMatch(/M[^M"]+C[^M"]+Z"/);
  expect(svg).toContain('text-anchor="end"');
  expect(svg).toContain("…");
  expect(svg).not.toMatch(/onload|NaN|Infinity/);
  const calls = [];
  const ctx = new Proxy(
    { createLinearGradient: () => ({ addColorStop() {} }), measureText: () => ({ width: 5 }) },
    {
      get: (o, k) => o[k] ?? ((...a) => calls.push([k, ...a])),
      set: (o, k, v) => {
        calls.push([k, v]);
        return true;
      },
    },
  );
  const scene = exportOptions(doc);
  paint(ctx, scene.items, scene);
  const names = calls.map((a) => a[0]);
  expect(names).toContain("bezierCurveTo");
  expect(names).toContain("closePath");
  expect(names).not.toContain("filter");
  expect(names).not.toContain("shadowBlur");
  const letters = calls.filter((a) => a[0] === "fillText");
  expect(letters[1][2] - letters[0][2]).toBe(7);
});

test("vector closure does not become a second move and evenodd reaches both painters", () => {
  const doc = new Doc({
    elements: [
      makeElement("rectangle", {
        width: 20,
        height: 20,
        strokeColor: "transparent",
        backgroundColor: "#fff",
        customData: { vectorPath: { vb: [0, 0, 10, 10], d: "M0 0C2 1 3 4 5 6Z", rule: "evenodd" } },
      }),
    ],
  });
  const scene = exportOptions(doc, { padding: 0, scale: 1 });
  expect(exportSvg(doc, { padding: 0, scale: 1 })).toContain(
    'd="M0.0 0.0C4.0 2.0 6.0 8.0 10.0 12.0Z" fill="#fff" fill-opacity="1.000" fill-rule="evenodd"',
  );
  const calls = [];
  paint(
    new Proxy(
      {},
      {
        get:
          (o, k) =>
          (...args) =>
            calls.push([k, ...args]),
      },
    ),
    scene.items,
    scene,
  );
  expect(calls.filter((c) => ["moveTo", "bezierCurveTo", "closePath", "fill"].includes(c[0]))).toEqual([
    ["moveTo", 0, 0],
    ["bezierCurveTo", 4, 2, 6, 8, 10, 12],
    ["closePath"],
    ["fill", "evenodd"],
  ]);
});
