import { describe, test, expect } from "bun:test";
import { rasterizeArtboard, inspectRasterImage } from "../../scripts/artboard-rasterizer.js";
import { compareRasterImages } from "../../scripts/artboard-diff.js";

function makeBoxAst(bgColor, barColor, value) {
  return {
    schema: "ui-ast-v1",
    version: 1,
    width: 320,
    height: 180,
    rootId: "root",
    components: {},
    nodes: {
      root: {
        id: "root",
        type: "artboard",
        parentId: null,
        orderKey: "a0",
        layout: { display: "flex", direction: "column", gap: 12, padding: 20, width: 320, height: 180 },
        style: { fill: bgColor },
      },
      title: {
        id: "title",
        type: "text",
        parentId: "root",
        orderKey: "a0",
        text: "Under Stairs",
        style: { color: "#2B2118", typography: { size: 18, weight: 700 } },
      },
      bar: {
        id: "bar",
        type: "progress",
        parentId: "root",
        orderKey: "a1",
        props: { value, max: 100, height: 12, radius: 999, trackColor: "#E5D8C5", barColor },
      },
    },
  };
}

describe("compareRasterImages (air-gapped pixel-diff engine)", () => {
  test("scores identical renders at 100% and detects exact visual/palette deltas on changed renders", async () => {
    const refRender = await rasterizeArtboard({ ast: makeBoxAst("#F8EDE0", "#B83B2A", 95), scale: 1 });
    const sameDiff = await compareRasterImages({
      artboardPngBytes: refRender.bytes,
      referenceBytes: refRender.bytes,
    });
    expect(sameDiff.matchScore).toBe(100);
    expect(sameDiff.diffPixelPct).toBe(0);
    expect(sameDiff.mae).toBe(0);
    expect(inspectRasterImage(sameDiff.compositePngBytes)?.format).toBe("png");

    const altRender = await rasterizeArtboard({ ast: makeBoxAst("#1E293B", "#22C55E", 30), scale: 1 });
    const changedDiff = await compareRasterImages({
      artboardPngBytes: altRender.bytes,
      referenceBytes: refRender.bytes,
    });
    expect(changedDiff.matchScore).toBeLessThan(60);
    expect(changedDiff.diffPixelPct).toBeGreaterThan(80);
    expect(changedDiff.palette.referenceTop.length).toBeGreaterThan(0);
    expect(changedDiff.palette.artboardTop.length).toBeGreaterThan(0);
    expect(changedDiff.quadrants.topLeft.diffPixelPct).toBeGreaterThan(50);
    expect(changedDiff.compositeWidth).toBe(320 * 3 + 16);
  }, 30_000);
});
