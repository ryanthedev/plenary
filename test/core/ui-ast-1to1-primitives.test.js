import { describe, test, expect } from "bun:test";
import { ICONS } from "../../packages/core/icon-registry.js";
import { NODE_TYPES, validateUiAst } from "../../packages/core/ui-ast.js";
import { emitHtmlCss, emitReactTailwind } from "../../packages/core/ui-ast-emit.js";

const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";

describe("ui-ast-v1 1:1 visual fidelity primitives", () => {
  test("validates and emits glassmorphism, radial/conic gradients, wallpaper backgroundImage, bento grid spans, typography, and native controls", () => {
    const doc = {
      schema: "ui-ast-v1",
      version: 1,
      width: 640,
      height: 480,
      rootId: "root",
      components: {},
      nodes: {
        root: {
          id: "root",
          type: "artboard",
          parentId: null,
          orderKey: "a0",
          layout: { display: "grid", columns: 2, gap: 16, padding: 20, width: 640, height: 480 },
          style: {
            backgroundImage: SAMPLE_PNG_DATA_URL,
            backgroundSize: "cover",
            backgroundPosition: "center",
            fill: "radial-gradient(circle at 20% 20%, #FFF7ED 0%, #E7D5C0 100%)",
          },
        },
        card: {
          id: "card",
          type: "box",
          parentId: "root",
          orderKey: "a0",
          layout: { display: "flex", direction: "column", gap: 10, padding: 16, colSpan: 2, flexShrink: 0, aspectRatio: "16 / 9" },
          style: {
            fill: "rgba(255, 249, 240, 0.82)",
            backdropBlur: 18,
            backdropSaturate: 1.4,
            filter: { brightness: 1.02 },
            mixBlendMode: "normal",
            outline: { width: 1, style: "solid", color: "rgba(120,88,60,0.22)", offset: 2 },
            transform: { rotate: 0, scale: 1 },
            radius: 16,
          },
        },
        metric: {
          id: "metric",
          type: "text",
          parentId: "card",
          orderKey: "a0",
          text: "95% · Empty soon",
          style: {
            color: "#3B2F26",
            typography: {
              fontFamily: "Georgia, serif",
              fontStyle: "italic",
              size: 14,
              weight: 600,
              tabularNums: true,
              whiteSpace: "nowrap",
              textShadow: { x: 0, y: 1, blur: 2, color: "rgba(0,0,0,0.08)" },
            },
          },
        },
        meter: {
          id: "meter",
          type: "progress",
          parentId: "card",
          orderKey: "a1",
          props: { value: 95, max: 100, height: 8, radius: 999, trackColor: "#E6D9C7", barColor: "#B83B2A", label: "Waste Drawer" },
        },
        dimmer: {
          id: "dimmer",
          type: "slider",
          parentId: "card",
          orderKey: "a2",
          props: { value: 65, min: 0, max: 100, trackColor: "#E6D9C7", fillColor: "#C45D35", thumbColor: "#FFF9F0", thumbBorder: "#5A4636" },
        },
        toggle: {
          id: "toggle",
          type: "switch",
          parentId: "card",
          orderKey: "a3",
          props: { checked: true, activeColor: "#3A8F5E", inactiveColor: "#D6C8B6", thumbColor: "#FFFFFF", label: "All Lights" },
        },
        modeSel: {
          id: "modeSel",
          type: "select",
          parentId: "card",
          orderKey: "a4",
          layout: { padding: { top: 6, right: 12, bottom: 6, left: 12 } },
          props: { value: "Cool", options: ["Cool", "Heat", "Auto"], chevronColor: "#5A4636", label: "Thermostat Mode" },
          style: { fill: "#FFFFFF", border: { width: 1, style: "solid", color: "#D6C8B6" }, radius: 999 },
        },
        catIcon: {
          id: "catIcon",
          type: "icon",
          parentId: "card",
          orderKey: "a5",
          props: {
            size: 22,
            paths: [
              { d: ICONS.cat, stroke: "#B4532A", fill: "#F9E5D3", strokeWidth: 1.8 },
              { d: "M9 14h.01 M15 14h.01", stroke: "#3B2F26", strokeWidth: 2.2, opacity: 0.9 },
            ],
          },
        },
        conicSwatch: {
          id: "conicSwatch",
          type: "box",
          parentId: "root",
          orderKey: "a1",
          layout: { width: 48, height: 48, justifySelf: "center" },
          style: {
            fill: { type: "conic-gradient", angle: 0, position: "center", stops: [{ color: "#FFAA33", position: "0deg" }, { color: "#7DD3FC", position: "180deg" }, { color: "#FFAA33", position: "360deg" }] },
            radius: 999,
          },
        },
      },
    };

    const res = validateUiAst(doc);
    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);

    const { html, css } = emitHtmlCss(doc);
    expect(css).toContain("backdrop-filter: blur(18px) saturate(1.4);");
    expect(css).toContain("-webkit-backdrop-filter: blur(18px) saturate(1.4);");
    expect(css).toContain("grid-column: span 2 / span 2;");
    expect(css).toContain("font-variant-numeric: tabular-nums;");
    expect(css).toContain("font-style: italic;");
    expect(css).toContain("radial-gradient(circle at 20% 20%, #FFF7ED 0%, #E7D5C0 100%)");
    expect(css).toContain("conic-gradient(from 0deg at center, #FFAA33 0deg, #7DD3FC 180deg, #FFAA33 360deg)");
    expect(css).toContain('background-image: url("' + SAMPLE_PNG_DATA_URL + '");');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain("width:95%");
    expect(html).toContain('role="slider"');
    expect(html).toContain('role="switch" aria-checked="true"');
    expect(html).toContain('role="combobox"');
    expect(html).toContain('stroke="#B4532A"');

    const react = emitReactTailwind(doc, { componentName: "HomeJarvisCard" });
    expect(react.jsx).toContain("backdrop-blur-[18px]");
    expect(react.jsx).toContain("col-span-2");
    expect(react.jsx).toContain("tabular-nums");
    expect(react.jsx).toContain('role="progressbar"');
    expect(react.jsx).toContain('role="slider"');
    expect(react.jsx).toContain('role="switch"');
    expect(react.jsx).toContain('role="combobox"');
  });

  test("rejects unsafe external URLs in backgroundImage and unsafe CSS in gradients", () => {
    const base = (style) => ({
      schema: "ui-ast-v1",
      version: 1,
      width: 200,
      height: 200,
      rootId: "root",
      nodes: { root: { id: "root", type: "artboard", parentId: null, orderKey: "a0", style } },
    });
    expect(validateUiAst(base({ backgroundImage: "https://evil.example/a.png" })).ok).toBe(false);
    expect(validateUiAst(base({ fill: "radial-gradient(url(https://evil.example/x), #fff)" })).ok).toBe(false);
    expect(validateUiAst(base({ backdropBlur: -5 })).ok).toBe(false);
    expect(validateUiAst(base({ mixBlendMode: "expression(1)" })).ok).toBe(false);
  });

  test("exposes expanded Lucide icon set (130+ icons) and 17 node types", () => {
    expect(Object.keys(ICONS).length).toBeGreaterThanOrEqual(130);
    for (const name of ["cat", "paw-print", "battery-charging", "thermometer", "wifi", "cast", "sliders-horizontal", "pipette"]) {
      expect(typeof ICONS[name]).toBe("string");
    }
    for (const t of ["progress", "slider", "switch", "select"]) {
      expect(NODE_TYPES).toContain(t);
    }
  });
});
