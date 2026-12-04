import { describe, test, expect } from "bun:test";
import { normalizeColor, hexToRgba, relativeLuminance, blendOver, inkOn } from "../../packages/core/color.js";
import { makeElement, DEFAULT_STROKE } from "../../packages/core/model.js";
import { Doc } from "../../packages/core/doc.js";
import { paintScene } from "../../packages/core/render.js";
import { LIGHT, DARK } from "../../packages/core/export.js";

const VIEW = { x: 0, y: 0, scale: 1 };

function labeledBoxDoc(boxProps = {}, labelProps = {}, layerOpacity = 100) {
  const layerId = layerOpacity < 100 ? "layer-dim" : undefined;
  const layers = layerId ? [{ id: layerId, name: "Dim", visible: true, locked: false, opacity: layerOpacity }] : undefined;
  const box = makeElement("rectangle", {
    id: "box1",
    x: 0,
    y: 0,
    width: 160,
    height: 80,
    fillStyle: "solid",
    boundElements: [{ id: "lbl1", type: "text" }],
    ...(layerId ? { customData: { layer: layerId } } : {}),
    ...boxProps,
  });
  const label = makeElement("text", {
    id: "lbl1",
    containerId: "box1",
    x: 10,
    y: 20,
    width: 140,
    height: 40,
    text: "Hello",
    originalText: "Hello",
    strokeColor: DEFAULT_STROKE,
    ...(layerId ? { customData: { layer: layerId } } : {}),
    ...labelProps,
  });
  return new Doc({ elements: [box, label], ...(layers ? { appState: { herdr: { layers } } } : {}) });
}

function paintedLabelColor(doc, theme) {
  const items = paintScene(doc, VIEW, theme, { allText: true });
  const textItem = items.find(it => it.t === "text" && it.id === "lbl1");
  expect(textItem).toBeDefined();
  return textItem.color;
}

describe("color.js — alpha hex parsing and surface blending", () => {
  test("normalizeColor remains backward-compatible (3/6-digit hex and transparent only)", () => {
    expect(normalizeColor("#ABC")).toBe("#aabbcc");
    expect(normalizeColor("1971C2")).toBe("#1971c2");
    expect(normalizeColor("transparent")).toBe("transparent");
    expect(normalizeColor("#6366F11A")).toBe(null);
    expect(normalizeColor("#fff2")).toBe(null);
  });

  test("hexToRgba parses 3, 4, 6, and 8-digit hex with optional #", () => {
    expect(hexToRgba("#f0a")).toEqual({ r: 255, g: 0, b: 170, a: 1 });
    expect(hexToRgba("#fff0")).toEqual({ r: 255, g: 255, b: 255, a: 0 });
    expect(hexToRgba("#1E1B4B")).toEqual({ r: 30, g: 27, b: 75, a: 1 });
    const tint = hexToRgba("#6366F11A");
    expect(tint?.r).toBe(99);
    expect(tint?.g).toBe(102);
    expect(tint?.b).toBe(241);
    expect(tint?.a).toBeCloseTo(26 / 255, 5);
    expect(hexToRgba("transparent")).toBe(null);
    expect(hexToRgba("#12345")).toBe(null);
  });

  test("blendOver composites translucent fills and opacity over background", () => {
    const darkTint = blendOver("#6366F11A", DARK.bg);
    expect(darkTint).not.toBe(null);
    expect(relativeLuminance(darkTint)).toBeLessThan(0.179);

    const lightTint = blendOver("#6366F11A", LIGHT.bg);
    expect(lightTint).not.toBe(null);
    expect(relativeLuminance(lightTint)).toBeGreaterThan(0.179);

    const zeroOpacity = blendOver("#FDE68A", DARK.bg, 0);
    expect(zeroOpacity).toEqual({ r: 17, g: 17, b: 19 });
  });

  test("inkOn supports optional background blending", () => {
    expect(inkOn("#FDE68A")).toBe("#000000");
    expect(inkOn("#1E1B4B")).toBe("#ffffff");
    expect(inkOn("#6366F11A", DARK.bg)).toBe("#ffffff");
    expect(inkOn("#6366F11A", LIGHT.bg)).toBe("#000000");
    expect(inkOn("#FDE68A", DARK.bg, 0.1)).toBe("#ffffff");
  });
});

describe("paintScene — label ink on filled shapes (#124)", () => {
  test("DARK theme picks light ink for transparent, translucent tint, and dark fills; dark ink for pale fills", () => {
    expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: "transparent" }), DARK)).toBe("#F4F4F5");
    expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: "#6366F11A" }), DARK)).toBe("#F4F4F5");
    expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: "#1E1B4B" }), DARK)).toBe("#F4F4F5");
    expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: "#FDE68A" }), DARK)).toBe("#1e1e1e");
  });

  test("DARK theme accounts for 4-digit alpha hex, zero-alpha hex, box opacity, and layer opacity", () => {
    expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: "#fff2" }), DARK)).toBe("#F4F4F5");
    expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: "#ffffff00" }), DARK)).toBe("#F4F4F5");
    expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: "#FDE68A", opacity: 10 }), DARK)).toBe("#F4F4F5");
    expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: "#FDE68A", opacity: 0 }), DARK)).toBe("#F4F4F5");
    expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: "#FDE68A" }, {}, 10), DARK)).toBe("#F4F4F5");
  });

  test("LIGHT theme picks dark ink for pale fills and translucent tints, and light ink for dark solid fills", () => {
    expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: "transparent" }), LIGHT)).toBe(LIGHT.fg);
    expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: "#6366F11A" }), LIGHT)).toBe("#1e1e1e");
    expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: "#FDE68A" }), LIGHT)).toBe("#1e1e1e");
    expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: "#1E1B4B" }), LIGHT)).toBe("#F4F4F5");
    expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: "#1E1B4B", opacity: 10 }), LIGHT)).toBe("#1e1e1e");
  });

  test("respects non-solid fill styles, explicit non-default label colors, and custom dark themes", () => {
    expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: "#FDE68A", fillStyle: "hachure" }), DARK)).toBe("#F4F4F5");
    expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: "#1E1B4B" }, { strokeColor: "#e03131" }), DARK)).toBe("#e03131");
    const customDark = { fg: "#e2e8f0", bg: "#0f172a", accent: "#818cf8", dim: "#94a3b8" };
    expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: "#1E1B4B" }), customDark)).toBe("#e2e8f0");
  });
});
