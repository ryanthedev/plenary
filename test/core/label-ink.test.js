import { describe, test, expect } from "bun:test";
import { normalizeColor, hexToRgba, relativeLuminance, blendOver, inkOn } from "../../packages/core/color.js";
import { makeElement, DEFAULT_STROKE } from "../../packages/core/model.js";
import { Doc } from "../../packages/core/doc.js";
import { paintScene } from "../../packages/core/render.js";
import { LIGHT, DARK, boardTheme } from "../../packages/core/export.js";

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

  test("keeps dark text on red and mid-tone colored boxes in DARK and LIGHT themes (only flips when positively unreadable)", () => {
    for (const red of ["#ffc9c9", "#ff0000", "#e03131", "#dc2626", "#c92a2a", "#b91c1c", "#991b1b", "#7f1d1d", "#800000"]) {
      expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: red }), DARK)).toBe("#1e1e1e");
      expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: red }), LIGHT)).toBe("#1e1e1e");
    }
    // Other saturated colors also keep dark text instead of flipping on the 0.179 tie-breaker
    for (const c of ["#1971c2", "#9c36b5", "#2f9e44"]) {
      expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: c }), DARK)).toBe("#1e1e1e");
      expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: c }), LIGHT)).toBe("#1e1e1e");
    }
    // Preserves explicit #000000 and normalizes CSS "black"
    expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: "#dc2626" }, { strokeColor: "#000000" }), DARK)).toBe("#000000");
    expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: "#dc2626" }, { strokeColor: "black" }), DARK)).toBe("#000000");
    // Semi-transparent red still readable at 50% opacity, flips when nearly invisible at 25%
    expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: "#e03131", opacity: 50 }), DARK)).toBe("#1e1e1e");
    expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: "#e03131", opacity: 25 }), DARK)).toBe("#F4F4F5");
  });

  test("does not flip bound labels when background behind a transparent box is colored or uncertain", () => {
    // Transparent box sitting over a red backdrop box
    const redBg = makeElement("rectangle", { id: "bg1", x: 0, y: 0, width: 300, height: 200, backgroundColor: "#dc2626", fillStyle: "solid", customData: { z: 0 } });
    const inner = makeElement("rectangle", { id: "box1", x: 40, y: 40, width: 160, height: 80, backgroundColor: "transparent", boundElements: [{ id: "lbl1", type: "text" }], customData: { z: 1 } });
    const label = makeElement("text", { id: "lbl1", containerId: "box1", x: 50, y: 60, width: 140, height: 40, text: "Hello", originalText: "Hello", strokeColor: DEFAULT_STROKE, customData: { z: 2 } });
    expect(paintedLabelColor(new Doc({ elements: [redBg, inner, label] }), DARK)).toBe("#1e1e1e");

    // Non-normal blendMode makes rendered color uncertain -> keep dark text
    expect(paintedLabelColor(labeledBoxDoc({ backgroundColor: "#1E1B4B", customData: { effects: { blendMode: "screen" } } }), DARK)).toBe("#1e1e1e");
  });
});

function paintedTextColor(doc, id, theme) {
  const items = paintScene(doc, VIEW, theme, { allText: true });
  const textItem = items.find(it => it.t === "text" && it.id === id);
  expect(textItem).toBeDefined();
  return textItem.color;
}

describe("paintScene — standalone text ink only flips when positively on an unreadable dark surface", () => {
  test("flips standalone dark text on bare DARK canvas, keeps LIGHT.fg on bare LIGHT canvas", () => {
    const txt = makeElement("text", { id: "t1", x: 20, y: 20, width: 80, height: 25, text: "Bare", originalText: "Bare", strokeColor: DEFAULT_STROKE });
    const doc = new Doc({ elements: [txt] });
    expect(paintedTextColor(doc, "t1", DARK)).toBe("#F4F4F5");
    expect(paintedTextColor(doc, "t1", LIGHT)).toBe(LIGHT.fg);
  });

  test("keeps standalone dark text dark when placed over a red box in DARK mode", () => {
    for (const red of ["#ffc9c9", "#ff0000", "#e03131", "#dc2626", "#b91c1c", "#7f1d1d"]) {
      const box = makeElement("rectangle", { id: "b1", x: 0, y: 0, width: 200, height: 100, backgroundColor: red, fillStyle: "solid", customData: { z: 0 } });
      const txt = makeElement("text", { id: "t1", x: 30, y: 35, width: 100, height: 25, text: "Dark", originalText: "Dark", strokeColor: DEFAULT_STROKE, customData: { z: 1 } });
      expect(paintedTextColor(new Doc({ elements: [box, txt] }), "t1", DARK)).toBe("#1e1e1e");
    }
    // Explicit #000000 on red box stays #000000
    const box = makeElement("rectangle", { id: "b1", x: 0, y: 0, width: 200, height: 100, backgroundColor: "#e03131", fillStyle: "solid", customData: { z: 0 } });
    const txt = makeElement("text", { id: "t1", x: 30, y: 35, width: 100, height: 25, text: "Black", originalText: "Black", strokeColor: "#000000", customData: { z: 1 } });
    expect(paintedTextColor(new Doc({ elements: [box, txt] }), "t1", DARK)).toBe("#000000");
  });

  test("keeps standalone dark text dark when partially overlapping a red box or sitting over unknown media", () => {
    // Partially extending past the right edge of a red box
    const box = makeElement("rectangle", { id: "b1", x: 0, y: 0, width: 100, height: 80, backgroundColor: "#dc2626", fillStyle: "solid", customData: { z: 0 } });
    const partial = makeElement("text", { id: "t1", x: 20, y: 30, width: 140, height: 25, text: "Overflowing", originalText: "Overflowing", strokeColor: DEFAULT_STROKE, customData: { z: 1 } });
    expect(paintedTextColor(new Doc({ elements: [box, partial] }), "t1", DARK)).toBe("#1e1e1e");

    // Over an image (pixel luminance is unknown -> do not flip)
    const img = makeElement("image", { id: "img1", x: 0, y: 0, width: 200, height: 100, fileId: "f1", customData: { z: 0 } });
    const overImg = makeElement("text", { id: "t2", x: 30, y: 35, width: 80, height: 25, text: "Caption", originalText: "Caption", strokeColor: DEFAULT_STROKE, customData: { z: 1 } });
    const imgDoc = new Doc({ elements: [img, overImg], files: { f1: { id: "f1", mimeType: "image/png", dataURL: "data:image/png;base64,AAAA" } } });
    expect(paintedTextColor(imgDoc, "t2", DARK)).toBe("#1e1e1e");
  });

  test("still flips standalone dark text when positively over a dark/transparent backdrop in DARK mode", () => {
    // Transparent box on dark canvas -> flips
    const transBox = makeElement("rectangle", { id: "b1", x: 0, y: 0, width: 200, height: 100, backgroundColor: "transparent", customData: { z: 0 } });
    const t1 = makeElement("text", { id: "t1", x: 30, y: 35, width: 80, height: 25, text: "OnDark", originalText: "OnDark", strokeColor: DEFAULT_STROKE, customData: { z: 1 } });
    expect(paintedTextColor(new Doc({ elements: [transBox, t1] }), "t1", DARK)).toBe("#F4F4F5");

    // Translucent 10% tint box on dark canvas -> flips
    const tintBox = makeElement("rectangle", { id: "b2", x: 0, y: 0, width: 200, height: 100, backgroundColor: "#6366F11A", fillStyle: "solid", customData: { z: 0 } });
    const t2 = makeElement("text", { id: "t2", x: 30, y: 35, width: 80, height: 25, text: "OnTint", originalText: "OnTint", strokeColor: DEFAULT_STROKE, customData: { z: 1 } });
    expect(paintedTextColor(new Doc({ elements: [tintBox, t2] }), "t2", DARK)).toBe("#F4F4F5");

    // Near-black box (#1E1B4B) -> flips
    const darkBox = makeElement("rectangle", { id: "b3", x: 0, y: 0, width: 200, height: 100, backgroundColor: "#1E1B4B", fillStyle: "solid", customData: { z: 0 } });
    const t3 = makeElement("text", { id: "t3", x: 30, y: 35, width: 80, height: 25, text: "OnNavy", originalText: "OnNavy", strokeColor: DEFAULT_STROKE, customData: { z: 1 } });
    expect(paintedTextColor(new Doc({ elements: [darkBox, t3] }), "t3", DARK)).toBe("#F4F4F5");

    // Nearby red box that does NOT overlap the text -> still flips on bare DARK canvas, keeps LIGHT.fg on LIGHT
    const nearbyRed = makeElement("rectangle", { id: "b4", x: 0, y: 0, width: 50, height: 50, backgroundColor: "#dc2626", fillStyle: "solid", customData: { z: 0 } });
    const beside = makeElement("text", { id: "t4", x: 56, y: 10, width: 80, height: 25, text: "Beside", originalText: "Beside", strokeColor: DEFAULT_STROKE, customData: { z: 1 } });
    expect(paintedTextColor(new Doc({ elements: [nearbyRed, beside] }), "t4", DARK)).toBe("#F4F4F5");
    expect(paintedTextColor(new Doc({ elements: [nearbyRed, beside] }), "t4", LIGHT)).toBe(LIGHT.fg);

    // Red box painted AFTER (above) the text is not a backdrop -> still flips on bare DARK canvas
    const underText = makeElement("text", { id: "t5", x: 30, y: 35, width: 80, height: 25, text: "Behind", originalText: "Behind", strokeColor: DEFAULT_STROKE, customData: { z: 0 } });
    const aboveRed = makeElement("rectangle", { id: "b5", x: 0, y: 0, width: 200, height: 100, backgroundColor: "#dc2626", fillStyle: "solid", customData: { z: 1 } });
    expect(paintedTextColor(new Doc({ elements: [underText, aboveRed] }), "t5", DARK)).toBe("#F4F4F5");
  });

  test("handles rotated text on rotated red box and mid-tone red board themes", () => {
    const rotBox = makeElement("rectangle", { id: "rb1", x: 0, y: 0, width: 200, height: 100, angle: Math.PI / 6, backgroundColor: "#dc2626", fillStyle: "solid", customData: { z: 0 } });
    const rotTxt = makeElement("text", { id: "rt1", x: 40, y: 35, width: 100, height: 25, angle: Math.PI / 6, text: "Tilted", originalText: "Tilted", strokeColor: DEFAULT_STROKE, customData: { z: 1 } });
    expect(paintedTextColor(new Doc({ elements: [rotBox, rotTxt] }), "rt1", DARK)).toBe("#1e1e1e");

    const redBoard = boardTheme({ viewBackgroundColor: "#dc2626" });
    const bare = makeElement("text", { id: "tb1", x: 10, y: 10, width: 80, height: 25, text: "RedPage", originalText: "RedPage", strokeColor: DEFAULT_STROKE });
    expect(paintedTextColor(new Doc({ elements: [bare] }), "tb1", redBoard)).toBe("#1e1e1e");
  });
});
